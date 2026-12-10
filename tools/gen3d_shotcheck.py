"""预览截图代理校验（本模型看不了图，用像素统计替代肉眼）+ 拼图。

针对"游戏同款深色背景"的截图：
  - coverage        主体占画面比例（太小 = 相机没框住 / 模型没加载）
  - obj_mean_lum    主体平均亮度（太低 = 发黑，太高 = 曝光过度丢材质）
  - dark_frac       主体里接近纯黑的像素比例（>0.35 是"一坨黑"）
  - blown_frac      过曝白像素比例
  - cyan_frac       青色发光像素占主体比例（发光描边/环纹有没有进贴图）
  - glow_score      cyan_frac × 青色像素平均亮度（发光层次强度）
  - edge_density    主体内梯度能量（太低 = 糊成一坨，没有刻痕/岩石细节）
  - lum_std         主体亮度标准差（材质层次）
  - distinct_colors 量化后的颜色数（材质丰富度）

用法：
  <python> tools/gen3d_shotcheck.py models/generated/preview_*.png
  <python> tools/gen3d_shotcheck.py --sheet models/generated/preview_stele_front.png ... -o models/generated/preview_sheet_stele.png
"""
from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

BG_DELTA = 26.0      # 与背景色差异阈值


def analyze(path: Path) -> dict:
    img = Image.open(path).convert("RGB")
    a = np.asarray(img, dtype=np.float32)
    h, w = a.shape[:2]
    # 背景色：取四角 12×12 的中位数
    corners = np.concatenate([
        a[0:12, 0:12].reshape(-1, 3), a[0:12, -12:].reshape(-1, 3),
        a[-12:, 0:12].reshape(-1, 3), a[-12:, -12:].reshape(-1, 3),
    ])
    bg = np.median(corners, axis=0)
    dist = np.linalg.norm(a - bg, axis=2)
    subj = dist > BG_DELTA
    res = {"file": path.name, "size": [w, h], "bg": [int(v) for v in bg]}
    if not subj.any():
        res["error"] = "主体为空（模型没渲染出来？）"
        return res
    px = a[subj]
    lum = px @ np.array([0.2126, 0.7152, 0.0722])
    gray = a @ np.array([0.2126, 0.7152, 0.0722])
    gy, gx = np.gradient(gray)
    edge = np.sqrt(gx ** 2 + gy ** 2)
    cyan_mask = (a[:, :, 2] > a[:, :, 0] + 40) & (a[:, :, 1] > a[:, :, 0] + 18) & subj
    cyan_lum = float((a[cyan_mask] @ np.array([0.2126, 0.7152, 0.0722])).mean()) if cyan_mask.any() else 0.0
    # 颜色丰富度：把颜色量化到 5 位/通道后统计唯一值
    q = (px // 24).astype(np.int32)
    uniq = len(np.unique(q[:, 0] * 10000 + q[:, 1] * 100 + q[:, 2]))
    res.update({
        "coverage": round(float(subj.mean()), 4),
        "obj_mean_lum": round(float(lum.mean()), 1),
        "lum_std": round(float(lum.std()), 1),
        "dark_frac": round(float((px.max(axis=1) < 32).mean()), 4),
        "blown_frac": round(float((px.min(axis=1) > 246).mean()), 4),
        "cyan_frac": round(float(cyan_mask.sum() / subj.sum()), 4),
        "glow_score": round(float(cyan_mask.sum() / subj.sum()) * cyan_lum / 255.0 * 100, 2),
        "edge_density": round(float(edge[subj].mean()), 2),
        "distinct_colors": int(uniq),
    })
    # 主体 bbox（判断是否被裁切）
    ys, xs = np.where(subj)
    res["bbox_xyxy"] = [int(xs.min()), int(ys.min()), int(xs.max()), int(ys.max())]
    res["touches_edge"] = bool(xs.min() <= 1 or ys.min() <= 1 or xs.max() >= w - 2 or ys.max() >= h - 2)
    return res


def make_sheet(paths, out, cols=3, cell=420):
    paths = [Path(p) for p in paths if Path(p).exists()]
    if not paths:
        return None
    rows = (len(paths) + cols - 1) // cols
    pad, label_h = 8, 20
    W = cols * (cell + pad) + pad
    H = rows * (cell + label_h + pad) + pad
    sheet = Image.new("RGB", (W, H), (18, 22, 36))
    d = ImageDraw.Draw(sheet)
    for i, p in enumerate(paths):
        r, c = divmod(i, cols)
        x = pad + c * (cell + pad)
        y = pad + r * (cell + label_h + pad)
        im = Image.open(p).convert("RGB")
        im.thumbnail((cell, cell), Image.Resampling.LANCZOS)
        ox = x + (cell - im.width) // 2
        oy = y + label_h + (cell - im.height) // 2
        sheet.paste(im, (ox, oy))
        d.text((x + 2, y + 4), p.name, fill=(150, 200, 255))
    out.parent.mkdir(parents=True, exist_ok=True)
    sheet.save(out)
    print(f"拼图已保存 {out}  ({W}×{H})")
    return out


def main() -> int:
    args = sys.argv[1:]
    if not args:
        print(__doc__)
        return 2
    if args[0] == "--sheet":
        out = None
        if "-o" in args:
            i = args.index("-o")
            out = Path(args[i + 1])
            del args[i:i + 2]
        files = [a for a in args[1:] if not a.startswith("-")]
        if out is None:
            out = Path("models/generated/preview_sheet.png")
        make_sheet(files, out)
        return 0
    for a in args:
        p = Path(a)
        if not p.exists():
            print(f"缺失 {p}")
            continue
        try:
            print(analyze(p))
        except Exception as exc:  # noqa: BLE001
            print(f"{p}: 失败 {exc}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
