"""【已弃用 - 请用 view_corr2.py】

本文件把主体 bbox 非等比拉成 256x256，会抹掉长宽比差异，导致相关系数的正负号都可能翻。
实测：同一对新三视图，本文件给 40vs42=-0.18，等比口径给 +0.60（与 gen3d 复算 +0.5991 一致）。
且本文件里写死的 0.90 阈值是**错误**的：用等比对已知失败的旧三张校准，最差一对只有 0.8419，
会低于 0.90 被误判为合格。正确做法见 tools/view_corr2.py + tools/calibrate_view_threshold.py。
"""多视图一致性 / 视角差异的**跨图**判据。

为什么要这个：
  单图几何判据（island_view_check.py）能判断"这张像不像俯视"，
  但判断不了"这两张是不是同一个视角的近似重复"。
  gen3d 实测发现 40/41/42 两两相关系数高达 0.9138~0.9743，
  而正常的三视角互相关只有 0.53~0.87。

判据：
  * 把每张图裁到主体 bbox → 缩放到统一尺寸 → 灰度 → 归一化 → 算 Pearson r
  * 多视图"应该"是低相关的（不同角度看到的东西不同）
  * 判定阈值（保守）：
      r >= 0.95  → 几乎同视角（不可作多视图）
      0.90<=r<0.95 → 高度相似（不建议当多视图）
      0.70<=r<0.90 → 可见的相似但视角有差异（可作多视图，需人眼确认）
      r < 0.70   → 明显不同视角

用法: python tools/view_corr.py a.png b.png [c.png ...]
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image

BG_DIST = 26.0
N = 256


def norm_gray(p: Path) -> np.ndarray:
    im = Image.open(p).convert("RGB")
    arr = np.asarray(im, dtype=np.float32)
    d = np.sqrt(((arr - 255.0) ** 2).sum(axis=-1))
    mk = d > BG_DIST
    ys, xs = np.nonzero(mk)
    crop = im.crop((int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1))
    crop = crop.resize((N, N), Image.LANCZOS).convert("L")
    g = np.asarray(crop, dtype=np.float64)
    g = (g - g.mean()) / (g.std() or 1.0)
    return g


def corr(a: np.ndarray, b: np.ndarray) -> float:
    return round(float((a * b).mean()), 4)


def badge(r: float) -> str:
    if r >= 0.95:
        return "几乎同视角(不可作多视图)"
    if r >= 0.90:
        return "高度相似(不建议作多视图)"
    if r >= 0.70:
        return "视角有差异(可用,需人眼确认)"
    return "明显不同视角"


def main() -> int:
    paths = [Path(a) for a in sys.argv[1:]]
    paths = [p for p in paths if p.exists()]
    if len(paths) < 2:
        print(__doc__)
        return 2
    errs = [norm_gray(p) for p in paths]
    out = {"files": [p.name for p in paths], "pairs": []}
    for i in range(len(paths)):
        for j in range(i + 1, len(paths)):
            r = corr(errs[i], errs[j])
            out["pairs"].append({"a": paths[i].name, "b": paths[j].name,
                                 "pearson_r": r, "verdict": badge(r)})
    print(json.dumps(out, ensure_ascii=False, indent=1))
    bad = [p for p in out["pairs"] if p["pearson_r"] >= 0.90]
    print(f"\n可疑重复对（r>=0.90）: {len(bad)}")
    for b in bad:
        print(f"  {b['a']} vs {b['b']}  r={b['pearson_r']}  {b['verdict']}")
    return 0 if not bad else 1


if __name__ == "__main__":
    raise SystemExit(main())
