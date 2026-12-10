"""给 AI 概念图打分排序，挑最适合喂 image-to-3D 的那张。

image-to-3D 对输入图的要求（本项目实测 + 经验）：
  1) 单主体、纯白底 —— 主体外不能有别的物体/阴影/文字
  2) 主体**完整**不贴边 —— 贴边会被裁掉，重建时少一块
  3) 构图居中 —— 相机光心对准主体，重建的朝向才可信
  4) 比例接近目标（石碑竖长 / 岛扁宽）
  5) 有色彩层次但不要整体发黑（发黑会让贴图很脏）
  6) 青色发光占比足够（否则"发光描边"进不了贴图）

用法：
  <python> tools/gen3d_pick.py stele assets/concept/stele_ai_*.png
  <python> tools/gen3d_pick.py island assets/concept/island_ai_*.png
"""
from __future__ import annotations

import glob
import sys
from pathlib import Path

import numpy as np
from PIL import Image

PROFILES = {
    "stele": {"aspect": (0.35, 0.70), "cov": (0.15, 0.60), "cyan_min": 0.012, "dark_max": 0.45},
    "island": {"aspect": (1.15, 2.80), "cov": (0.18, 0.62), "cyan_min": 0.010, "dark_max": 0.45},
}


def stats(path: Path) -> dict:
    img = Image.open(path).convert("RGB")
    a = np.asarray(img, dtype=np.int16)
    h, w = a.shape[:2]
    white = (a.min(axis=2) > 238) & ((a.max(axis=2) - a.min(axis=2)) < 12)
    subj = ~white
    if not subj.any():
        return {"file": path.name, "coverage": 0.0, "bad": "全白"}
    ys, xs = np.where(subj)
    x0, y0, x1, y1 = int(xs.min()), int(ys.min()), int(xs.max()), int(ys.max())
    bw, bh = x1 - x0 + 1, y1 - y0 + 1
    px = a[subj]
    cyan = ((a[:, :, 2] > a[:, :, 0] + 45) & (a[:, :, 1] > a[:, :, 0] + 25)).mean()
    return {
        "file": path.name,
        "coverage": float(subj.mean()),
        "bbox": [x0, y0, x1, y1],
        "aspect": bw / bh,
        "margin_norm": min(x0, y0, w - 1 - x1, h - 1 - y1) / min(w, h),
        "center_off": abs((x0 + x1) / 2 / w - 0.5) + abs((y0 + y1) / 2 / h - 0.5),
        "mean_lum": float(px.mean()),
        "dark_frac": float((px.max(axis=1) < 64).mean()),
        "cyan_frac": float(cyan),
        "size": [w, h],
    }


def score(s: dict, kind: str) -> float:
    """罚分越小越好。"""
    prof = PROFILES[kind]
    p = 0.0
    if "bad" in s:
        return 999.0
    lo, hi = prof["aspect"]
    if s["aspect"] < lo:
        p += (lo - s["aspect"]) / lo * 60
    elif s["aspect"] > hi:
        p += (s["aspect"] - hi) / hi * 60
    lo, hi = prof["cov"]
    if s["coverage"] < lo:
        p += (lo - s["coverage"]) / lo * 40
    elif s["coverage"] > hi:
        p += (s["coverage"] - hi) / hi * 40
    # 贴边重罚（最重要的可用性因素）
    if s["margin_norm"] < 0.02:
        p += 100
    p += max(0.0, 0.035 - s["margin_norm"]) * 1500
    p += s["center_off"] * 220
    if s["cyan_frac"] < prof["cyan_min"]:
        p += (prof["cyan_min"] - s["cyan_frac"]) / prof["cyan_min"] * 30
    if s["dark_frac"] > prof["dark_max"]:
        p += (s["dark_frac"] - prof["dark_max"]) * 120
    if s["mean_lum"] < 55:
        p += (55 - s["mean_lum"]) * 1.5
    return round(p, 2)


def main() -> int:
    if len(sys.argv) < 3:
        print(__doc__)
        return 2
    kind = sys.argv[1]
    files = []
    for pat in sys.argv[2:]:
        files.extend(glob.glob(pat))
    files = sorted(set(files))
    if not files:
        print("没有匹配的文件")
        return 1
    rows = []
    for f in files:
        s = stats(Path(f))
        s["score"] = score(s, kind)
        rows.append(s)
    rows.sort(key=lambda r: r["score"])
    for i, r in enumerate(rows):
        flag = "★ 推荐" if i == 0 else ""
        print(f"{i + 1}. {r['file']:<34} score={r['score']:<7} aspect={r.get('aspect', 0):.2f} "
              f"cov={r.get('coverage', 0):.2f} margin={r.get('margin_norm', 0):.3f} "
              f"cyan={r.get('cyan_frac', 0):.3f} dark={r.get('dark_frac', 0):.3f} {flag}")
    print("\n明细:")
    for r in rows:
        print(r)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
