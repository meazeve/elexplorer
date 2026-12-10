"""通用收尾：背景压白 + 保证留白 + 可选保持长宽比。

用在：
  * 53_newnpc_concept.png ← _wip/_npc_34_v1.png（3/4 视角概念稿）
  * 60/61/62_outfit_*.png ← 已是成品，但统一压一遍背景到 >=250

为什么单独做：make_final_2d 只处理"三栏 sheet 裁切"；
单张图（概念稿、换装）需要的是"直接替换背景 + 加边距"，而且换装必须保持 2:3 竖构图，
不能像角色三视图那样改成方图（gen3d 的材质重绘吃竖构图）。

用法:
  python tools/finalize_img.py <src> <dst> [--keep-aspect] [--pad 0.07]
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image

BG_DIST = 26.0


def whiten(arr: np.ndarray, bg: np.ndarray, tol: float = 30.0, soft: float = 55.0) -> np.ndarray:
    d = np.sqrt(((arr - bg) ** 2).sum(axis=-1))
    w = np.clip((d - tol) / max(1e-6, soft - tol), 0.0, 1.0)
    return arr * w[..., None] + 255.0 * (1.0 - w[..., None])


def main() -> int:
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    src, dst = Path(args[0]), Path(args[1])
    keep_aspect = "--keep-aspect" in sys.argv
    pad = 0.07
    if "--pad" in sys.argv:
        pad = float(sys.argv[sys.argv.index("--pad") + 1])

    im = Image.open(src).convert("RGB")
    arr = np.asarray(im, dtype=np.float32)
    ring = np.concatenate([
        arr[0:3, :, :].reshape(-1, 3), arr[-3:, :, :].reshape(-1, 3),
        arr[:, 0:3, :].reshape(-1, 3), arr[:, -3:, :].reshape(-1, 3),
    ])
    bg = np.median(ring, axis=0)
    arr = whiten(arr, bg)

    dist = np.sqrt(((arr - 255.0) ** 2).sum(axis=-1))
    mk = dist > BG_DIST
    ys, xs = np.nonzero(mk)
    x0, x1, y0, y1 = int(xs.min()), int(xs.max()), int(ys.min()), int(ys.max())
    tile = arr[y0:y1 + 1, x0:x1 + 1]
    th, tw = tile.shape[:2]

    if keep_aspect:
        # 保持原图长宽比，只整体缩放主体 + 四周 padding
        ratio = im.size[0] / im.size[1]
        if tw / th > ratio:
            nw = int(tw * (1 + 2 * pad))
            nh = int(nw / ratio)
        else:
            nh = int(th * (1 + 2 * pad))
            nw = int(nh * ratio)
    else:
        side = int(max(tw, th) * (1 + 2 * pad))
        nw = nh = side

    canvas = np.full((nh, nw, 3), 255.0, dtype=np.float32)
    oy, ox = (nh - th) // 2, (nw - tw) // 2
    canvas[oy:oy + th, ox:ox + tw] = tile
    Image.fromarray(np.clip(canvas, 0, 255).astype(np.uint8)).save(dst)

    d2 = np.sqrt(((canvas - 255.0) ** 2).sum(axis=-1))
    m2 = d2 > BG_DIST
    ys2, xs2 = np.nonzero(m2)
    ring2 = np.concatenate([
        canvas[0:3, :, :].reshape(-1, 3), canvas[-3:, :, :].reshape(-1, 3),
        canvas[:, 0:3, :].reshape(-1, 3), canvas[:, -3:, :].reshape(-1, 3),
    ])
    fm = {"l": float(xs2.min()) / nw, "r": float(nw - 1 - xs2.max()) / nw,
          "t": float(ys2.min()) / nh, "b": float(nh - 1 - ys2.max()) / nh}
    print(json.dumps({
        "file": dst.name, "from": src.name, "size": [nw, nh],
        "bytes": dst.stat().st_size,
        "src_bg": [round(float(v), 1) for v in bg],
        "final_margins": {k: round(v, 3) for k, v in fm.items()},
        "margins_ok": min(fm.values()) >= 0.05,
        "bg_median": [round(float(v), 1) for v in np.median(ring2, axis=0)],
    }, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
