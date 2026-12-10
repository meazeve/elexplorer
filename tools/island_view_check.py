"""浮空岛三视图的**视角顺序**保守复核（纯像素判据，不看图）。

要区分的是：哪张是「正俯视(plan)」、哪张是「侧视(side)」、哪张是「3/4 透视」。

判据依据（都是几何必然，不是猜测）：
  * 俯视看一个圆盘 → 剪影近圆：左右对称高、**上下对称也高**；
    宽度沿 y 呈**钟形**（顶部窄→中间最宽→底部窄）；质心在 bbox 中部。
  * 侧视看一座岛 → 顶部是宽平盘、下方岩层收束成尖：
    上下对称**低**；宽度沿 y **单调收窄**；质心**偏上**；宽高比大（扁）。
  * 3/4 透视 → 介于两者之间：上下对称中等，宽度剖面先增后减但衰减更缓，
    且因为透视，盘的「厚度」方向会有额外投影。

输出每张图的：
  aspect            w/h
  fill              主体占 bbox 面积比
  sym_lr / sym_tb   左右 / 上下 镜像 IoU（越高越对称）
  width_profile     10 个纵向带的宽度（归一化到 bbox 宽）
  taper             width 与 y 的 Spearman 相关（负=向下收窄）
  centroid_y        质心所在相对高度（0=顶, 1=底）
  bell_score        宽度剖面的"钟形度"：中间带比两端宽多少
  hole_ratio        bbox 内被主体包围的空白（内部空洞）占比
  solidity          主体面积 / 其凸包面积

用法: python tools/island_view_check.py assets/concept/40_*.png assets/concept/41_*.png ...
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

BG_DIST = 26.0


def mask_of(p: Path) -> tuple[np.ndarray, tuple[int, int]]:
    im = Image.open(p).convert("RGB")
    arr = np.asarray(im, dtype=np.float32)
    d = np.sqrt(((arr - 255.0) ** 2).sum(axis=-1))
    return d > BG_DIST, im.size


def hole_ratio(mask: np.ndarray) -> tuple[float, float]:
    """被主体完全包围的空白 / bbox 面积；并顺带给 solidity。"""
    ys, xs = np.nonzero(mask)
    if len(xs) == 0:
        return 0.0, 0.0
    y0, y1, x0, x1 = ys.min(), ys.max(), xs.min(), xs.max()
    sub = mask[y0:y1 + 1, x0:x1 + 1]
    # 用 floodfill 从四角把"外部背景"染成 128，剩下的背景即内部空洞
    h, w = sub.shape
    img = Image.fromarray((sub.astype(np.uint8) * 255), mode="L")
    for seed in [(0, 0), (w - 1, 0), (0, h - 1), (w - 1, h - 1)]:
        if img.getpixel(seed) == 0:
            ImageDraw.floodfill(img, seed, 128)
    filled = np.asarray(img)
    holes = (filled == 0)          # 仍是 0 的 = 没被外部连通 = 内部空洞
    hr = float(holes.sum()) / float(sub.size)
    # 凸包近似：用"按行填充首末非零"粗估实心面积，再除以 bbox 面积作为 solidity
    solid_rows = np.zeros_like(sub)
    for r in range(h):
        nz = np.nonzero(sub[r])[0]
        if len(nz):
            solid_rows[r, nz.min():nz.max() + 1] = True
    sol = float(sub.sum()) / max(1.0, float(solid_rows.sum()))
    return round(hr, 4), round(sol, 3)


def symmetry(mask: np.ndarray, axis: int) -> float:
    """axis=1 -> 左右镜像；axis=0 -> 上下镜像。返回 IoU。"""
    ys, xs = np.nonzero(mask)
    if len(xs) == 0:
        return 0.0
    sub = mask[ys.min():ys.max() + 1, xs.min():xs.max() + 1]
    mir = sub[:, ::-1] if axis == 1 else sub[::-1, :]
    inter = np.logical_and(sub, mir).sum()
    union = np.logical_or(sub, mir).sum()
    return round(float(inter) / max(1, union), 3)


def profile(mask: np.ndarray, n: int = 10) -> list[float]:
    ys, xs = np.nonzero(mask)
    if len(xs) == 0:
        return [0.0] * n
    y0, y1, x0, x1 = ys.min(), ys.max(), xs.min(), xs.max()
    sub = mask[y0:y1 + 1, x0:x1 + 1]
    bw = x1 - x0 + 1
    out = []
    h = sub.shape[0]
    for i in range(n):
        a, b = int(h * i / n), max(int(h * (i + 1) / n), int(h * i / n) + 1)
        band = sub[a:b, :]
        cols = np.nonzero(band.any(axis=0))[0]
        out.append(round(float((cols.max() - cols.min() + 1) / bw), 3) if len(cols) else 0.0)
    return out


def spearman(x: list[float], y: list[float]) -> float:
    n = len(x)
    rx = np.argsort(np.argsort(x)).astype(float)
    ry = np.argsort(np.argsort(y)).astype(float)
    rx = (rx - rx.mean()) / (rx.std() or 1)
    ry = (ry - ry.mean()) / (ry.std() or 1)
    return round(float((rx * ry).mean()), 3)


def analyse(p: Path) -> dict:
    mask, size = mask_of(p)
    W, H = size
    ys, xs = np.nonzero(mask)
    y0, y1, x0, x1 = ys.min(), ys.max(), xs.min(), xs.max()
    bh, bw = y1 - y0 + 1, x1 - x0 + 1
    sub = mask[y0:y1 + 1, x0:x1 + 1]
    hr, sol = hole_ratio(mask)
    prof = profile(mask)
    cy = float(ys.mean() - y0) / bh
    taper = spearman(list(range(len(prof))), prof)
    mid = max(prof[3:7]) if any(prof[3:7]) else 0.0
    ends = max(prof[0], prof[-1]) or 1e-6
    bell = round(mid / ends, 3)
    return {
        "file": p.name, "canvas": [W, H],
        "bbox": [int(x0), int(y0), int(x1), int(y1)],
        "subject_wh": [int(bw), int(bh)],
        "aspect_w_over_h": round(bw / bh, 3),
        "fill_in_bbox": round(float(sub.mean()), 3),
        "sym_lr": symmetry(mask, 1),
        "sym_tb": symmetry(mask, 0),
        "width_profile_10": prof,
        "taper_corr": taper,
        "centroid_y": round(cy, 3),
        "bell_score": bell,
        "hole_ratio": hr,
        "solidity": sol,
    }


def verdict(r: dict) -> tuple[str, str]:
    """保守判据：只有在证据指向同一结论时才给判定，否则判"无法区分"。"""
    reasons = []
    tb, taper, cy, bell = r["sym_tb"], r["taper_corr"], r["centroid_y"], r["bell_score"]
    plan_votes = 0
    side_votes = 0
    if tb >= 0.85:
        plan_votes += 1
        reasons.append(f"上下对称高({tb})→圆盘俯视特征")
    if tb <= 0.70:
        side_votes += 1
        reasons.append(f"上下对称低({tb})→有明确上下之分，非俯视")
    if taper <= -0.75:
        side_votes += 1
        reasons.append(f"宽度向下单调收窄(corr={taper})→顶部宽盘+底部收尖")
    if taper >= -0.30:
        plan_votes += 1
        reasons.append(f"宽度沿纵向无明显收窄(corr={taper})→非侧视")
    if bell >= 1.15:
        plan_votes += 1
        reasons.append(f"宽度剖面中间明显更宽(bell={bell})→圆的投影")
    if cy <= 0.45:
        side_votes += 1
        reasons.append(f"质心偏上(cy={cy})→上方是厚重的盘")
    if plan_votes >= 2 and side_votes == 0:
        return "TOP(俯视)", "; ".join(reasons)
    if side_votes >= 2 and plan_votes == 0:
        return "SIDE(侧视)", "; ".join(reasons)
    if plan_votes == 0 and side_votes == 0:
        return "UNKNOWN", "; ".join(reasons) or "证据不足"
    return "AMBIGUOUS/3-4", "; ".join(reasons)


def main() -> int:
    rows = []
    for a in sys.argv[1:]:
        p = Path(a)
        if not p.exists():
            print("missing", p)
            continue
        r = analyse(p)
        v, why = verdict(r)
        r["verdict"] = v
        r["verdict_reason"] = why
        rows.append(r)
    for r in rows:
        print(json.dumps(r, ensure_ascii=False))
    print("\n=== 判定汇总 ===")
    for r in rows:
        print(f"{r['file']:32s} aspect={r['aspect_w_over_h']:.3f} "
              f"sym_lr={r['sym_lr']:.2f} sym_tb={r['sym_tb']:.2f} "
              f"taper={r['taper_corr']:+.2f} cy={r['centroid_y']:.2f} "
              f"bell={r['bell_score']:.2f} hole={r['hole_ratio']:.3f} -> {r['verdict']}")
        print(f"    profile={r['width_profile_10']}")
        print(f"    理由: {r['verdict_reason']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
