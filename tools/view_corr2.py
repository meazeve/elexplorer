"""跨图相关性：给两种口径，并说明为什么数值会不同。

起因（真实协作冲突）：
  gen3d 独立复算了 40/41/42 的相关性，结论方向和我一致（都从 0.96~0.99 大幅下降），
  但**绝对值和正负号差异很大**：
     对比      我(art2d)    gen3d
     40 vs 41   -0.16      +0.24
     40 vs 42   -0.18      +0.60
     41 vs 42   +0.51      +0.16
  这种量级+符号的差异必须查清，否则报告里的数字不可复现。

根因（已定位）：我的第一版把<b>主体 bbox 强行缩放成 256x256</b>，
  而三张图的长宽比差异很大（40=0.94 竖、41=1.33 横、42=1.99 很扁）。
  非等比缩放会把"扁的东西"和"竖的东西"拉成同样形状，
  于是旋转/长宽比差异被抹掉，相关性由像素明暗的偶然对齐决定 —— 符号都会翻。

修正：同时给两种口径
  mode="stretch"  非等比缩放到 N x N（旧行为，保留以便对照，但不推荐）
  mode="aspect"   等比缩放 + 居中贴到 N x N 灰底（推荐，保留几何比例）
并额外给"仅掩膜"的 IoU（完全不受明暗/配色影响，只看形状）。

用法: python tools/view_corr2.py a.png b.png [c.png ...]
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image

BG_DIST = 26.0
N = 256


def load(p: Path):
    im = Image.open(p).convert("RGB")
    arr = np.asarray(im, dtype=np.float32)
    ring = np.concatenate([
        arr[0:3, :, :].reshape(-1, 3), arr[-3:, :, :].reshape(-1, 3),
        arr[:, 0:3, :].reshape(-1, 3), arr[:, -3:, :].reshape(-1, 3),
    ])
    bg = np.median(ring, axis=0)
    mask = np.sqrt(((arr - bg) ** 2).sum(axis=-1)) > BG_DIST
    ys, xs = np.nonzero(mask)
    box = (int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1)
    return im.crop(box), mask[box[1]:box[3], box[0]:box[2]]


def norm_stretch(crop: Image.Image) -> np.ndarray:
    g = np.asarray(crop.resize((N, N), Image.LANCZOS).convert("L"), dtype=np.float64)
    return (g - g.mean()) / (g.std() or 1.0)


def norm_aspect(crop: Image.Image) -> np.ndarray:
    w, h = crop.size
    s = N / max(w, h)
    nw, nh = max(1, int(round(w * s))), max(1, int(round(h * s)))
    small = crop.resize((nw, nh), Image.LANCZOS).convert("L")
    canvas = Image.new("L", (N, N), 128)          # 灰底 = 中性，不引入明暗偏置
    canvas.paste(small, ((N - nw) // 2, (N - nh) // 2))
    g = np.asarray(canvas, dtype=np.float64)
    # 只在"内容区"内标准化，避免灰底拉偏均值
    m = g != 128
    if m.sum() < 100:
        return (g - g.mean()) / (g.std() or 1.0)
    return np.where(m, (g - g[m].mean()) / (g[m].std() or 1.0), 0.0)


def mask_aspect(m: np.ndarray) -> np.ndarray:
    h, w = m.shape
    s = N / max(w, h)
    img = Image.fromarray((m.astype(np.uint8) * 255)).resize(
        (max(1, int(round(w * s))), max(1, int(round(h * s)))), Image.NEAREST)
    canvas = Image.new("L", (N, N), 0)
    canvas.paste(img, ((N - img.size[0]) // 2, (N - img.size[1]) // 2))
    return np.asarray(canvas) > 127


def main() -> int:
    paths = [Path(a) for a in sys.argv[1:]]
    paths = [p for p in paths if p.exists()]
    if len(paths) < 2:
        print(__doc__)
        return 2
    crops, masks = zip(*[load(p) for p in paths])
    st = [norm_stretch(c) for c in crops]
    asp = [norm_aspect(c) for c in crops]
    msk = [mask_aspect(m) for m in masks]

    print("每张图的长宽比（说明为什么非等比缩放会出问题）：")
    for p, c in zip(paths, crops):
        print(f"  {p.name:34s} {c.size[0]}x{c.size[1]}  aspect={c.size[0]/c.size[1]:.3f}")

    rows = []
    for i in range(len(paths)):
        for j in range(i + 1, len(paths)):
            r_st = float((st[i] * st[j]).mean())
            r_as = float((asp[i] * asp[j]).mean())
            inter = np.logical_and(msk[i], msk[j]).sum()
            union = np.logical_or(msk[i], msk[j]).sum()
            iou = float(inter) / max(1, union)
            rows.append({"a": paths[i].name, "b": paths[j].name,
                         "r_stretch(旧,不推荐)": round(r_st, 4),
                         "r_aspect(推荐)": round(r_as, 4),
                         "mask_iou": round(iou, 4)})
    print()
    print(json.dumps(rows, ensure_ascii=False, indent=1))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
