"""2D 概念图程序化自检（无人工目视能力时唯一可用手段）。

用法:
  python tools/img_stat.py <图片...>            # 逐张打印指标
  python tools/img_stat.py --json out.json <目录或图片...>

指标定义（全部可复核，不谈"观感"）：
  尺寸/文件大小     真实像素尺寸、字节数（抓 0 字节/异常分辨率）
  背景色           取四边各 3px 环带的像素中位数，作为"背景"定义
  bg_uniformity    边缘环带像素的标准差（越小=背景越干净、越适合重建）
  nonbg_ratio      与背景色欧氏距离 > 24 的像素占比（主体覆盖度）
  center_ratio     中央 40% 矩形内 nonbg 像素占全部 nonbg 的比例（判断是否居中）
  border_touch     四边 2px 内是否存在 nonbg（判断主体是否被裁切）
  edge_density     全图 Sobel 边缘率（判断背景是否有杂纹/文字）
  mean_lum / over / under   平均亮度、过曝(>250)占比、欠曝(<5)占比
  hue_hist         色相直方图（12 桶，仅统计 nonbg 且饱和 >0.15 的像素）→ 配色一致性
  gray_hist        灰度直方图 8 桶

角色 A-Pose 专用（--figure）：
  按主体包围盒竖直切成 10 带，每带统计：
    span  = 该带 nonbg 像素的横向最大跨度 / 主体总高
    runs  = 该带内水平方向上连通的段数中位数（1=实心躯干；3=躯干+两臂分开）
  判据：
    arm_span_ratio = 上臂带(第 2~4 带)最大跨度 / 髋部带(第 6 带)跨度
      T-Pose 手臂平伸 → >1.7；A-Pose 手臂贴身 → 1.0~1.45
    shoulder_gap_ratio = 上臂带内出现 3 段的带数 / 总带数（A-Pose 手臂下垂时臂与躯干间
      通常有窄缝；纯 T-Pose 也有缝，所以只作辅助）
  输出同时给"左右臂是否越过躯干中轴两侧对称"（symmetry）。
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image

BG_DIST = 24.0


def _sobel(gray: np.ndarray) -> np.ndarray:
    g = gray.astype(np.float32)
    gx = np.zeros_like(g)
    gy = np.zeros_like(g)
    gx[:, 1:-1] = g[:, 2:] - g[:, :-2]
    gy[1:-1, :] = g[2:, :] - g[:-2, :]
    return np.sqrt(gx * gx + gy * gy)


def _runs(row_mask: np.ndarray) -> int:
    """一行布尔数组里连续 True 的段数。"""
    if not row_mask.any():
        return 0
    d = np.diff(np.concatenate(([0], row_mask.astype(np.int8), [0])))
    return int((d == 1).sum())


def _hue_bucket(rgb: np.ndarray) -> np.ndarray:
    r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
    mx = rgb.max(axis=-1)
    mn = rgb.min(axis=-1)
    diff = mx - mn
    sat = np.where(mx > 0, diff / np.maximum(mx, 1e-6), 0)
    h = np.zeros_like(r)
    m = diff > 1e-6
    idx_r = m & (mx == r)
    idx_g = m & (mx == g) & ~idx_r
    idx_b = m & ~idx_r & ~idx_g
    h[idx_r] = ((g[idx_r] - b[idx_r]) / diff[idx_r]) % 6
    h[idx_g] = ((b[idx_g] - r[idx_g]) / diff[idx_g]) + 2
    h[idx_b] = ((r[idx_b] - g[idx_b]) / diff[idx_b]) + 4
    hue = h * 60.0
    return hue, sat


def analyse(path: Path, figure: bool = False) -> dict:
    im = Image.open(path)
    im.load()
    W, H = im.size
    rgb = np.asarray(im.convert("RGB"), dtype=np.float32)
    gray = rgb @ np.array([0.299, 0.587, 0.114], dtype=np.float32)

    ring = np.concatenate([
        rgb[0:3, :, :].reshape(-1, 3), rgb[-3:, :, :].reshape(-1, 3),
        rgb[:, 0:3, :].reshape(-1, 3), rgb[:, -3:, :].reshape(-1, 3),
    ])
    bg = np.median(ring, axis=0)
    bg_std = float(ring.std(axis=0).mean())

    dist = np.sqrt(((rgb - bg) ** 2).sum(axis=-1))
    mask = dist > BG_DIST

    ys, xs = np.nonzero(mask)
    if len(xs) == 0:
        return {"file": path.name, "size": [W, H], "bytes": path.stat().st_size,
                "error": "全图与背景同色（无主体）"}

    x0, x1, y0, y1 = int(xs.min()), int(xs.max()), int(ys.min()), int(ys.max())
    cx0, cx1 = int(W * 0.30), int(W * 0.70)
    cy0, cy1 = int(H * 0.30), int(H * 0.70)
    center_n = int(mask[cy0:cy1, cx0:cx1].sum())

    border_touch = {
        "top": bool(mask[0:2, :].any()), "bottom": bool(mask[-2:, :].any()),
        "left": bool(mask[:, 0:2].any()), "right": bool(mask[:, -2:].any()),
    }

    sob = _sobel(gray)
    edge_density = float((sob > 40).mean())

    hue, sat = _hue_bucket(rgb)
    sel = mask & (sat > 0.15)
    hue_hist = []
    if sel.any():
        hb = (hue[sel] // 30).astype(int) % 12
        counts = np.bincount(hb, minlength=12)
        hue_hist = [int(c) for c in counts]

    gb = np.clip((gray // 32).astype(int), 0, 7)
    gray_hist = [int(c) for c in np.bincount(gb.ravel(), minlength=8)]

    out = {
        "file": path.name, "size": [W, H], "bytes": path.stat().st_size,
        "mean_lum": round(float(gray.mean()), 1),
        "over250": round(float((gray > 250).mean()), 4),
        "under5": round(float((gray < 5).mean()), 4),
        "bg_rgb": [round(float(v), 1) for v in bg],
        "bg_uniformity": round(bg_std, 2),
        "nonbg_ratio": round(float(mask.mean()), 4),
        "center_ratio": round(center_n / max(1, len(xs)), 3),
        "border_touch": border_touch,
        "edge_density": round(edge_density, 4),
        "bbox": [x0, y0, x1, y1],
        "bbox_fill": round(float(mask[y0:y1 + 1, x0:x1 + 1].mean()), 3),
        "hue_hist_12": hue_hist,
        "gray_hist_8": gray_hist,
    }

    if figure:
        bh = max(1, y1 - y0 + 1)
        bw = max(1, x1 - x0 + 1)
        bands = []
        for i in range(10):
            by0 = y0 + int(bh * i / 10)
            by1 = y0 + int(bh * (i + 1) / 10)
            sub = mask[by0:max(by1, by0 + 1), :]
            if not sub.any():
                bands.append({"band": i, "span": 0.0, "runs": 0})
                continue
            cols = np.nonzero(sub.any(axis=0))[0]
            span = (cols.max() - cols.min() + 1) / bh
            rs = [_runs(sub[r, :]) for r in range(sub.shape[0])]
            bands.append({"band": i, "span": round(float(span), 3),
                          "runs": int(np.median(rs))})
        spans = [b["span"] for b in bands]
        arm_span = max(spans[1:5]) if len(spans) >= 5 else 0.0
        hip_span = spans[5] if len(spans) > 5 else 1e-6
        out["bands"] = bands
        out["arm_span_ratio"] = round(float(arm_span) / max(float(hip_span), 1e-6), 3)
        out["max_span_ratio"] = round(max(spans) / max(float(hip_span), 1e-6), 3)
        out["three_run_bands"] = int(sum(1 for b in bands[1:7] if b["runs"] >= 3))
        # 左右对称性：主体 bbox 中心 与 每带水平重心 的偏移
        asym = []
        for i, b in enumerate(bands):
            by0 = y0 + int(bh * i / 10)
            by1 = y0 + int(bh * (i + 1) / 10)
            sub = mask[by0:max(by1, by0 + 1), :]
            if not sub.any():
                asym.append(0.0)
                continue
            cx = np.nonzero(sub.any(axis=0))[0]
            asym.append(round(float(((cx.max() + cx.min()) / 2 - (x0 + x1) / 2) / bw), 3))
        out["band_center_offset"] = asym

    return out


def main() -> int:
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    as_json = "--json" in sys.argv
    figure = "--figure" in sys.argv
    targets: list[Path] = []
    for a in args:
        p = Path(a)
        if p.is_dir():
            targets += sorted(p.glob("*.png"))
        elif p.exists():
            targets.append(p)
    if not targets:
        print(__doc__)
        return 2
    rows = [analyse(p, figure=figure) for p in targets]
    if as_json:
        print(json.dumps(rows, ensure_ascii=False, indent=1))
    else:
        for r in rows:
            print(json.dumps(r, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
