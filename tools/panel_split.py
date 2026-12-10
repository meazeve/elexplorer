"""三视图/三栏构图检测 + 裁切。

为什么需要：三视三栏无法靠"模型说成功了"来判定。用像素判定：
  1) 估计背景色（四边环带中位数）
  2) 生成 non-bg 掩码，按列统计覆盖率
  3) 找出"空列"（覆盖率 < 阈值）形成的竖直间隙 -> 分栏
  4) 只保留宽度 > 总宽 12% 的内容段，得到主体栏
  5) 输出每栏 bbox / 覆盖率 / 是否贴边

用法:
  python tools/panel_split.py <sheet.png> [--crop out_dir] [--expect 3]
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image

BG_DIST = 26.0


def load_mask(path: Path):
    im = Image.open(path).convert("RGB")
    rgb = np.asarray(im, dtype=np.float32)
    ring = np.concatenate([
        rgb[0:3, :, :].reshape(-1, 3), rgb[-3:, :, :].reshape(-1, 3),
        rgb[:, 0:3, :].reshape(-1, 3), rgb[:, -3:, :].reshape(-1, 3),
    ])
    bg = np.median(ring, axis=0)
    dist = np.sqrt(((rgb - bg) ** 2).sum(axis=-1))
    mask = dist > BG_DIST
    return im, rgb, bg, mask


def find_dividers(mask: np.ndarray, thresh: float = 0.65,
                  min_gap: int = 60) -> list[int]:
    """检测竖直分隔线。分隔线=整列几乎全是 non-bg 像素（贯穿全高）。

    比"按空列切"可靠：人物头部/脚下有空白，空列法会把一栏切成两栏；
    而分隔线是贯穿全高的实线，覆盖率接近 1。
    """
    H, W = mask.shape
    col = mask.mean(axis=0)
    hit = col > thresh
    xs = np.nonzero(hit)[0]
    if len(xs) == 0:
        return []
    groups: list[list[int]] = [[xs[0]]]
    for x in xs[1:]:
        if x - groups[-1][-1] <= 3:
            groups[-1].append(x)
        else:
            groups.append([x])
    centers = [int(sum(g) / len(g)) for g in groups if 0 < sum(g) / len(g) < W - 1]
    merged: list[int] = []
    for c in centers:
        if merged and c - merged[-1] < min_gap:
            merged[-1] = (merged[-1] + c) // 2
        else:
            merged.append(c)
    return merged


def panels_by_dividers(path: Path, dividers: list[int], pad: int = 0) -> dict:
    """按分隔线把画布切成 len(dividers)+1 栏，返回每栏内主体的 bbox。

    每条 panel 额外给出 "cell": [a, b] —— 该栏的合法裁切范围（到分隔线为止）。
    裁切时必须钳制在 cell 内，否则加边距会把分隔线本身裁进来
    （表现为最终图上下留白算成 0，因为分隔线贯穿全高）。
    """
    im, rgb, bg, mask = load_mask(path)
    W, H = im.size
    edges = [0] + sorted(dividers) + [W]
    ring = np.concatenate([
        rgb[0:3, :, :].reshape(-1, 3), rgb[-3:, :, :].reshape(-1, 3),
        rgb[:, 0:3, :].reshape(-1, 3), rgb[:, -3:, :].reshape(-1, 3),
    ])
    panels = []
    for k in range(len(edges) - 1):
        a, b = edges[k] + pad, edges[k + 1] - 1 - pad
        if b - a < 40:
            continue
        sub = mask[:, a:b + 1]
        cols = np.nonzero(sub.any(axis=0))[0]
        ys = np.nonzero(sub.any(axis=1))[0]
        cell = [int(edges[k] + pad + 4), int(edges[k + 1] - 1 - pad - 4)]
        if len(cols) == 0 or len(ys) == 0:
            panels.append({"x0": a, "x1": b, "y0": 0, "y1": H - 1, "cell": cell,
                           "margin_l": a / W, "margin_r": (W - 1 - b) / W,
                           "margin_t": 0.0, "margin_b": 0.0, "fill": 0.0})
            continue
        x0, x1 = a + int(cols.min()), a + int(cols.max())
        y0, y1 = int(ys.min()), int(ys.max())
        panels.append({"x0": x0, "x1": x1, "y0": y0, "y1": y1, "cell": cell,
                       "margin_l": x0 / W, "margin_r": (W - 1 - x1) / W,
                       "margin_t": y0 / H, "margin_b": (H - 1 - y1) / H,
                       "fill": float(mask[y0:y1 + 1, x0:x1 + 1].mean())})
    return {"size": [W, H], "bg": [round(float(v), 1) for v in bg],
            "bg_std": round(float(ring.std(axis=0).mean()), 2),
            "dividers": [int(d) for d in dividers], "panels": panels}


def segments(col_cov: np.ndarray, min_w_frac: float) -> list[tuple[int, int]]:
    w = len(col_cov)
    occupied = col_cov > 0.004
    segs: list[tuple[int, int]] = []
    start = None
    for i, occ in enumerate(occupied):
        if occ and start is None:
            start = i
        elif not occ and start is not None:
            segs.append((start, i - 1))
            start = None
    if start is not None:
        segs.append((start, w - 1))
    min_w = max(8, int(w * min_w_frac))
    return [(a, b) for a, b in segs if (b - a + 1) >= min_w]


def analyse(path: Path, min_w_frac: float = 0.12) -> dict:
    im, rgb, bg, mask = load_mask(path)
    W, H = im.size
    col_cov = mask.mean(axis=0)
    segs = segments(col_cov, min_w_frac)
    out = {"file": path.name, "size": [W, H], "bg": [round(float(v), 1) for v in bg],
           "n_panels": len(segs), "panels": []}
    for a, b in segs:
        sub = mask[:, a:b + 1]
        ys = np.nonzero(sub.any(axis=1))[0]
        out["panels"].append({
            "x": [int(a), int(b)], "w": int(b - a + 1),
            "y": [int(ys.min()), int(ys.max())] if len(ys) else [0, 0],
            "fill": round(float(sub.mean()), 3),
        })
    return out


def crop_panels(path: Path, out_paths: list[Path], pad: int = 24,
                min_w_frac: float = 0.12, square: bool = True) -> list[dict]:
    """按检测到的栏位裁切。

    修正记录：早先版本用"最大边居中"从**原图**重新取框，会把相邻栏一起框进来
    （表现为裁剪后 bg_uniformity 暴涨、左右两侧 border_touch 同时为真）。
    现在改为：先精确裁出该栏 bbox±pad，再贴到背景色正方形画布中央。
    """
    im, rgb, bg, mask = load_mask(path)
    W, H = im.size
    segs = segments(mask.mean(axis=0), min_w_frac)
    res = []
    for i, (a, b) in enumerate(segs):
        if i >= len(out_paths):
            break
        sub = mask[:, a:b + 1]
        ys = np.nonzero(sub.any(axis=1))[0]
        y0, y1 = (int(ys.min()), int(ys.max())) if len(ys) else (0, H - 1)
        x0, x1 = max(0, a - pad), min(W - 1, b + pad)
        y0, y1 = max(0, y0 - pad), min(H - 1, y1 + pad)
        tile = im.crop((x0, y0, x1 + 1, y1 + 1))
        if square:
            side = max(tile.size)
            canvas = Image.new("RGB", (side, side), tuple(int(v) for v in bg))
            canvas.paste(tile, ((side - tile.size[0]) // 2, (side - tile.size[1]) // 2))
            out_im = canvas
        else:
            out_im = tile
        out_im.save(out_paths[i])
        res.append({"out": out_paths[i].name,
                    "src_box": [x0, y0, x1, y1], "size": list(out_im.size)})
    return res


def main() -> int:
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    if not args:
        print(__doc__)
        return 2
    p = Path(args[0])
    info = analyse(p)
    print(json.dumps(info, ensure_ascii=False, indent=1))
    if "--crop" in sys.argv:
        out_dir = Path(sys.argv[sys.argv.index("--crop") + 1])
        out_dir.mkdir(parents=True, exist_ok=True)
        names = (sys.argv[sys.argv.index("--names") + 1].split(",")
                 if "--names" in sys.argv else
                 [f"{p.stem}_{i}.png" for i in range(len(info["panels"]))])
        paths = [out_dir / n for n in names]
        print(json.dumps(crop_panels(p, paths), ensure_ascii=False, indent=1))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
