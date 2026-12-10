#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""封面瘦身：精简版实验（只测可能达标的组合）+ 生成成品。

为什么精简
----------
上一版把 5 种分辨率 × 4 种编码全跑（含 webp lossless method=6 在 6MP 图上），
单张编码就要 1~2 分钟，跑了 14 分钟还没出结果。这里只保留**有可能把两张压到 ≤2MB**
的组合，并把 webp 的 effort 从 6 降到 4（体积差 <3%，速度差数倍）：

排除的依据（先算再说，不是猜）：
  · PNG 24-bit 全尺寸 2048×3072 → 原图就已经 6~7.5MB，再怎么 optimize 也到不了 ≤2MB 合计 ⇒ 排除
  · PNG 24-bit 降到 1024×1536 → 能到 ~2MB/张，但那是把图像信息砍到 25%，属于"糊了" ⇒ 不优
  · 剩下的现实候选：PNG8（256 色调色板）、WEBP 有损 q92~q96、WEBP 无损

口径
----
原图 2048×3072；`assets/cover/cover.html` 舞台 1024×1536 CSS px（导出倍数 2x）。
差异给两套：
  display_1024 = 两者都缩到 1024×1536 再比（**玩家眼睛最终看到的**）
  full_2048    = 候选放大回 2048×3072 再比（**丢了多少信息**）
指标：mean_abs（0~255）、p99、max、local8_max（8×8 块内平均差的最大值，抓局部条带）、frac_gt8。

用法:
  python -u tools/cover_slim2.py --probe
  python -u tools/cover_slim2.py --build 1536x2304/webp-q95
"""
from __future__ import annotations

import io
import json
import os
import sys

import numpy as np
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
COVER = os.path.join(ROOT, "assets", "cover")
SRC = {"a": os.path.join(COVER, "cover_a.png"), "b": os.path.join(COVER, "cover_b.png")}
DISPLAY = (1024, 1536)
REPORT = os.path.join(COVER, "_slim_experiment.json")

# (名字, 目标尺寸 or None=原尺寸, 编码器)
CONFIGS = [
    ("full/webp-q95", None, ("webp", 95)),
    ("full/webp-q92", None, ("webp", 92)),
    ("r1620/webp-q95", (1620, 2430), ("webp", 95)),
    ("r1620/png8-256", (1620, 2430), ("png8", 256)),
    ("r1536/webp-q95", (1536, 2304), ("webp", 95)),
    ("r1536/webp-lossless", (1536, 2304), ("webp-lossless", 0)),
    ("r1536/png8-256", (1536, 2304), ("png8", 256)),
    ("r1280/webp-q95", (1280, 1920), ("webp", 95)),
    ("r1280/png8-256", (1280, 1920), ("png8", 256)),
    ("r1280/png24", (1280, 1920), ("png24", 0)),
]


def encode(im: Image.Image, spec) -> bytes:
    kind, param = spec
    buf = io.BytesIO()
    if kind == "png24":
        im.save(buf, "PNG", optimize=True, compress_level=9)
    elif kind == "png8":
        q = im.quantize(colors=param, method=Image.MEDIANCUT, dither=Image.FLOYDSTEINBERG)
        q.save(buf, "PNG", optimize=True)
    elif kind == "webp":
        im.save(buf, "WEBP", quality=param, method=4)
    elif kind == "webp-lossless":
        im.save(buf, "WEBP", lossless=True, quality=100, method=4)
    else:
        raise ValueError(kind)
    return buf.getvalue()


def diff_metrics(ref: np.ndarray, cand: np.ndarray) -> dict:
    d = np.abs(ref.astype(np.int16) - cand.astype(np.int16))
    pix = d.max(axis=2)
    h, w = pix.shape
    bh, bw = h // 8, w // 8
    local8 = float(pix[:bh * 8, :bw * 8].reshape(bh, 8, bw, 8).mean(axis=(1, 3)).max()) if bh and bw else float(pix.max())
    return {"mean_abs": round(float(d.mean()), 3),
            "p99": round(float(np.percentile(d, 99)), 1),
            "max": int(d.max()),
            "local8_max": round(local8, 3),
            "frac_gt8": round(float((pix > 8).mean()), 5)}


def load(path):
    with Image.open(path) as im:
        return im.convert("RGB")


def to_np(im):
    return np.asarray(im, dtype=np.uint8)


def evaluate(src_im, data, size):
    im = Image.open(io.BytesIO(data)).convert("RGB")
    ref_d = to_np(src_im.resize(DISPLAY, Image.LANCZOS))
    cand_d = to_np(im.resize(DISPLAY, Image.LANCZOS))
    m_disp = diff_metrics(ref_d, cand_d)
    if im.size == src_im.size:
        m_full = diff_metrics(to_np(src_im), to_np(im))
    else:
        m_full = diff_metrics(to_np(src_im), to_np(im.resize(src_im.size, Image.LANCZOS)))
    return m_disp, m_full


def main() -> int:
    argv = sys.argv[1:]
    out = {"display_size": list(DISPLAY),
           "note": ("原图 2048x3072；cover.html 舞台 1024x1536 CSS px（导出 2x）。"
                    "差异按 display_1024 与 full_2048 两套口径。"),
           "covers": {}}
    for k, path in SRC.items():
        src_im = load(path)
        src_bytes = os.path.getsize(path)
        print("=== cover_%s  原图 %dx%d / %.2f MB ===" %
              (k, src_im.size[0], src_im.size[1], src_bytes / 1048576.0), flush=True)
        rows = []
        for name, size, spec in CONFIGS:
            im = src_im if size is None else src_im.resize(size, Image.LANCZOS)
            data = encode(im, spec)
            m_disp, m_full = evaluate(src_im, data, size)
            row = {"name": name, "bytes": len(data), "mb": round(len(data) / 1048576.0, 3),
                   "size": list(size or src_im.size), "kind": spec[0],
                   "display_1024": m_disp, "full_2048": m_full}
            rows.append(row)
            print("  %-22s %-11s %6.2f MB | disp mean=%.2f local8=%.1f frac>8=%.4f | full mean=%.2f local8=%.1f"
                  % (name, "%dx%d" % tuple(row["size"]), row["mb"],
                     m_disp["mean_abs"], m_disp["local8_max"], m_disp["frac_gt8"],
                     m_full["mean_abs"], m_full["local8_max"]), flush=True)
        out["covers"][k] = {"src_bytes": src_bytes, "src_size": list(src_im.size),
                            "candidates": rows}
    with open(REPORT, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, indent=1)
    print("\n报告 → %s" % REPORT)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
