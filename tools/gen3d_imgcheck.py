"""图像代理校验（本模型不支持读图，用像素统计代替肉眼）。

检查项：
  1. 主体覆盖率 / 剪影 bbox / 长宽比
  2. 剪影内部"白色空洞"（渲染破面 / 面片漏画）—— 从边界 flood fill，剩余未填充的
     白像素就是内部洞，洞面积过大说明模型有破面
  3. 平均亮度、过暗比例（发黑风险）
  4. 青色发光像素比例（发光描边是否存在）
  5. 与期望 bbox 长宽比的偏差（判断相机/朝向是否离谱）

用法：
  <python> tools/gen3d_imgcheck.py <img> [img2 ...] [--expect-ratio 0.5]
"""
from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
from PIL import Image


def flood_bg(mask_white: np.ndarray) -> np.ndarray:
    """从四边界 flood fill 白像素，返回"外部背景"掩码。"""
    h, w = mask_white.shape
    outside = np.zeros_like(mask_white, dtype=bool)
    stack = []
    for x in range(w):
        if mask_white[0, x]:
            stack.append((0, x))
        if mask_white[h - 1, x]:
            stack.append((h - 1, x))
    for y in range(h):
        if mask_white[y, 0]:
            stack.append((y, 0))
        if mask_white[y, w - 1]:
            stack.append((y, w - 1))
    while stack:
        y, x = stack.pop()
        if outside[y, x] or not mask_white[y, x]:
            continue
        outside[y, x] = True
        if y > 0:
            stack.append((y - 1, x))
        if y < h - 1:
            stack.append((y + 1, x))
        if x > 0:
            stack.append((y, x - 1))
        if x < w - 1:
            stack.append((y, x + 1))
    return outside


def check(path: Path, expect_ratio: float | None = None) -> dict:
    img = Image.open(path).convert("RGB")
    a = np.asarray(img, dtype=np.int16)
    h, w = a.shape[:2]
    # 非白（主体）掩码：任一通道明显小于白，或明显带色
    white = (a.min(axis=2) > 238) & ((a.max(axis=2) - a.min(axis=2)) < 12)
    subject = ~white
    cov = float(subject.mean())

    out = flood_bg(white)
    holes = white & ~out
    hole_frac = float(holes.sum() / max(1, subject.sum()))

    res = {
        "file": path.name,
        "size": [w, h],
        "coverage": round(cov, 4),
        "hole_px": int(holes.sum()),
        "hole_vs_subject": round(hole_frac, 4),
    }
    if subject.any():
        ys, xs = np.where(subject)
        bw = int(xs.max() - xs.min() + 1)
        bh = int(ys.max() - ys.min() + 1)
        sub = a[subject]
        lum = float(sub.mean())
        dark = float((sub.max(axis=1) < 64).mean())
        # 青色：蓝显著高于红，且绿介于两者之间偏高
        cyan = ((a[:, :, 2] > a[:, :, 0] + 45) & (a[:, :, 1] > a[:, :, 0] + 25)).mean()
        res.update({
            "bbox_xyxy": [int(xs.min()), int(ys.min()), int(xs.max()), int(ys.max())],
            "bbox_wh": [bw, bh],
            "aspect_w_over_h": round(bw / bh, 3),
            "mean_lum": round(lum, 1),
            "dark_frac": round(dark, 4),
            "cyan_frac": round(float(cyan), 4),
            "fill_of_bbox": round(float(subject.sum()) / (bw * bh), 3),
        })
        # 光照方向合理性：主体上半部应比下半部亮（法线若翻，会反过来）
        y0, y1 = int(ys.min()), int(ys.max())
        cut = y0 + (y1 - y0) // 2
        upper = a[subject & (np.arange(h)[:, None] <= cut)]
        lower = a[subject & (np.arange(h)[:, None] > cut)]
        if len(upper) and len(lower):
            res["lum_upper"] = round(float(upper.mean()), 1)
            res["lum_lower"] = round(float(lower.mean()), 1)
            res["lum_grad_top_minus_bottom"] = round(float(upper.mean() - lower.mean()), 1)
        if expect_ratio:
            res["expect_ratio"] = expect_ratio
            res["ratio_dev"] = round(abs(bw / bh - expect_ratio) / expect_ratio, 3)
    return res


def main() -> int:
    args = [a for a in sys.argv[1:]]
    ratio = None
    if "--expect-ratio" in args:
        i = args.index("--expect-ratio")
        ratio = float(args[i + 1])
        del args[i:i + 2]
    if not args:
        print(__doc__)
        return 2
    for a in args:
        p = Path(a)
        if not p.exists():
            print(f"缺失 {p}")
            continue
        try:
            print(check(p, ratio))
        except Exception as exc:  # noqa: BLE001
            print(f"{p}: 失败 {exc}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
