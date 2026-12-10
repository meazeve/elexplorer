# -*- coding: utf-8 -*-
"""把 batch6 产出的真·俯视 / 真·侧视接成正式的 41 / 42。

背景：
  最初的 40/41/42 是从**同一张 turnaround sheet** 裁的，实测三张跨图相关 0.96~0.99
  —— 是同一个 3/4 视角的三个副本，不是三个视角。
  重裁救不了（sheet 里没有正俯视）。

  后来单独生成"强制正俯视 / 强制正侧立面"的候选（batch6），被打断但**文件已落盘**：
    _island_top_7003.png   sym_tb=0.869 taper=+0.152 bell=1.613 cy=0.522 -> TOP(俯视)
    _island_side_7101.png  aspect=1.993 taper=-1.000 sym_tb=0.32 cy=0.34 -> SIDE(侧视)
  与 40 的跨图相关：0 个 >=0.90 的可疑对（40 vs 42 = -0.1834，明显不同视角）。

  所以：40 保留（3/4 hero），41/42 换成这两张真视角图。
  ⚠️ 代价：41/42 与 40 不再是"同一张 sheet 裁出的几何同源"，而是**同设定、分别生成**。
     这一点必须写进 manifest 与报告，不能含糊。
"""
from __future__ import annotations

import json

import numpy as np
from PIL import Image
from pathlib import Path

CONCEPT = Path("assets/concept")
WIP = CONCEPT / "_wip"
BG_DIST = 26.0


def whiten(arr: np.ndarray, bg: np.ndarray, tol: float = 30.0, soft: float = 55.0) -> np.ndarray:
    d = np.sqrt(((arr - bg) ** 2).sum(axis=-1))
    w = np.clip((d - tol) / max(1e-6, soft - tol), 0.0, 1.0)
    return arr * w[..., None] + 255.0 * (1.0 - w[..., None])


def finalize(src: Path, dst: Path, pad: float = 0.07) -> dict:
    im = Image.open(src).convert("RGB")
    arr = np.asarray(im, dtype=np.float32)
    ring = np.concatenate([
        arr[0:3, :, :].reshape(-1, 3), arr[-3:, :, :].reshape(-1, 3),
        arr[:, 0:3, :].reshape(-1, 3), arr[:, -3:, :].reshape(-1, 3),
    ])
    bg = np.median(ring, axis=0)
    arr = whiten(arr, bg)
    d = np.sqrt(((arr - 255.0) ** 2).sum(axis=-1))
    mk = d > BG_DIST
    ys, xs = np.nonzero(mk)
    x0, x1, y0, y1 = int(xs.min()), int(xs.max()), int(ys.min()), int(ys.max())
    tile = arr[y0:y1 + 1, x0:x1 + 1]
    th, tw = tile.shape[:2]
    side = int(max(tw, th) * (1 + 2 * pad))
    canvas = np.full((side, side, 3), 255.0, dtype=np.float32)
    oy, ox = (side - th) // 2, (side - tw) // 2
    canvas[oy:oy + th, ox:ox + tw] = tile
    Image.fromarray(np.clip(canvas, 0, 255).astype(np.uint8)).save(dst)

    d2 = np.sqrt(((canvas - 255.0) ** 2).sum(axis=-1))
    m2 = d2 > BG_DIST
    yy, xx = np.nonzero(m2)
    fm = {"l": float(xx.min()) / side, "r": float(side - 1 - xx.max()) / side,
          "t": float(yy.min()) / side, "b": float(side - 1 - yy.max()) / side}
    ring2 = np.concatenate([
        canvas[0:3, :, :].reshape(-1, 3), canvas[-3:, :, :].reshape(-1, 3),
        canvas[:, 0:3, :].reshape(-1, 3), canvas[:, -3:, :].reshape(-1, 3),
    ])
    return {"file": dst.name, "from": src.name, "size": [side, side],
            "bytes": dst.stat().st_size,
            "final_margins": {k: round(v, 3) for k, v in fm.items()},
            "margins_ok": min(fm.values()) >= 0.04,
            "bg_median": [round(float(v), 1) for v in np.median(ring2, axis=0)]}


def main() -> int:
    jobs = [
        (WIP / "_island_top_7003.png", CONCEPT / "41_island_platform_top.png"),
        (WIP / "_island_side_7101.png", CONCEPT / "42_island_platform_side.png"),
    ]
    rows = []
    for s, d in jobs:
        if not s.exists():
            print("缺源图:", s)
            return 1
        rows.append(finalize(s, d))
    print(json.dumps(rows, ensure_ascii=False, indent=1))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
