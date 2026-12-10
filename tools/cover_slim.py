#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""封面瘦身实验台：在「体积 / 视觉差异」之间找保守的甜点，而不是一味压小。

口径说明（为什么这样算差异）
--------------------------
原图 2048×3072 是制作尺寸；`assets/cover/cover.html` 的舞台是 **1024×1536 CSS px**，
导出时用 deviceScaleFactor=2 得到 2048×3072。所以在 1× 屏上玩家看到的就是 1024×1536，
在 2× 屏上看到 2048×3072 的像素。

因此差异算两次，各自回答一个不同的问题：
  · **display_1024**：把原图与候选都缩到 1024×1536 再比 —— **这是"眼睛最终看到什么"**
  · **full_2048**：把候选放大回 2048×3072 与原图比 —— **这是"丢了多少信息"**

指标
----
  mean_abs     全通道平均绝对差（0~255 标度）。经验：<2 基本不可见；2~4 需仔细看；
               4~8 平滑渐变处可能出现条带；>8 一眼能看出。
  p99 / max    绝对差的分位数与最大值，用来抓局部崩坏。
  local8_max   8×8 块内平均差的最大值 —— 抓"某一小块坏了"（条带、色块）比全局均值敏感。
  frac>8       绝对差 >8 的像素占比，即"明显可见差异"的面积占比。

用法:
  python tools/cover_slim.py --probe            # 只跑实验矩阵，导出报告，不写成品
  python tools/cover_slim.py --pick <方案名>     # 按选中的方案生成 *_opt 成品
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
DISPLAY = (1024, 1536)          # cover.html 的 CSS 舞台尺寸
REPORT = os.path.join(COVER, "_slim_experiment.json")


# ---------------------------------------------------------------- 度量

def diff_metrics(ref: np.ndarray, cand: np.ndarray) -> dict:
    """ref/cand 同尺寸 uint8 RGB。返回差异指标。"""
    d = np.abs(ref.astype(np.int16) - cand.astype(np.int16))
    mean_abs = float(d.mean())
    p99 = float(np.percentile(d, 99))
    mx = int(d.max())
    pix = d.max(axis=2)                       # 每像素的最大通道差
    frac8 = float((pix > 8).mean())
    # 8×8 块内平均差的最大值（局部崩坏探测）
    h, w = pix.shape
    bh, bw = h // 8, w // 8
    if bh and bw:
        blk = pix[:bh * 8, :bw * 8].reshape(bh, 8, bw, 8).mean(axis=(1, 3))
        local8 = float(blk.max())
    else:
        local8 = float(pix.max())
    return {"mean_abs": round(mean_abs, 3), "p99": round(p99, 1), "max": mx,
            "local8_max": round(local8, 3), "frac_gt8": round(frac8, 5)}


def load_rgb(path):
    with Image.open(path) as im:
        return im.convert("RGB")


def to_np(im: Image.Image) -> np.ndarray:
    return np.asarray(im, dtype=np.uint8)


# ---------------------------------------------------------------- 候选编码

def enc_png24(im: Image.Image) -> bytes:
    buf = io.BytesIO()
    im.save(buf, "PNG", optimize=True, compress_level=9)
    return buf.getvalue()


def enc_png8(im: Image.Image, colors=256, dither=Image.FLOYDSTEINBERG) -> bytes:
    """调色板量化（PNG8）。渐变多的图容易出条带，所以必须看 local8_max。"""
    q = im.convert("RGB").quantize(colors=colors, method=Image.MEDIANCUT,
                                   dither=dither)
    buf = io.BytesIO()
    q.save(buf, "PNG", optimize=True)
    return buf.getvalue()


def enc_webp(im: Image.Image, lossless=False, quality=95) -> bytes:
    buf = io.BytesIO()
    if lossless:
        im.save(buf, "WEBP", lossless=True, quality=100, method=6)
    else:
        im.save(buf, "WEBP", quality=quality, method=6)
    return buf.getvalue()


def build_candidates(src_im: Image.Image):
    """生成一组候选：不同分辨率 × 不同编码。"""
    cands = []
    W, H = src_im.size
    for scale_name, size in (("full", (W, H)),
                             ("r1620", (1620, 2430)),
                             ("r1536", (1536, 2304)),
                             ("r1280", (1280, 1920)),
                             ("r1024", (1024, 1536))):
        im = src_im if size == (W, H) else src_im.resize(size, Image.LANCZOS)
        cands.append(("%s/png24" % scale_name, size, im, enc_png24(im), "png"))
        cands.append(("%s/png8-256" % scale_name, size, im, enc_png8(im), "png"))
        cands.append(("%s/webp-lossless" % scale_name, size, im, enc_webp(im, True), "webp"))
        for qv in (96, 92):
            cands.append(("%s/webp-q%d" % (scale_name, qv), size, im,
                          enc_webp(im, False, qv), "webp"))
    return cands


def evaluate(src_im: Image.Image, cand_bytes: bytes, fmt: str, size) -> dict:
    """把候选解码回来，算 display_1024 与 full_2048 两套差异。"""
    im = Image.open(io.BytesIO(cand_bytes)).convert("RGB")
    if im.size != size:                        # 编码器可能改尺寸，兜底
        im = im.resize(size, Image.LANCZOS)
    ref_np = to_np(src_im)
    # (1) 显示尺寸：两者都缩到 DISPLAY
    ref_d = src_im.resize(DISPLAY, Image.LANCZOS)
    cand_d = im.resize(DISPLAY, Image.LANCZOS)
    m_disp = diff_metrics(to_np(ref_d), to_np(cand_d))
    # (2) 全尺寸：候选放大回原尺寸
    if im.size == src_im.size:
        m_full = diff_metrics(ref_np, to_np(im))
    else:
        cand_u = im.resize(src_im.size, Image.LANCZOS)
        m_full = diff_metrics(ref_np, to_np(cand_u))
    return {"bytes": len(cand_bytes), "format": fmt, "size": list(size),
            "display_1024": m_disp, "full_2048": m_full}


def main() -> int:
    mode = "probe"
    pick = None
    if "--pick" in sys.argv:
        mode = "pick"
        pick = sys.argv[sys.argv.index("--pick") + 1]

    if mode == "probe":
        out = {"display_size": list(DISPLAY),
               "note": ("原图 2048x3072；cover.html 舞台 1024x1536 CSS px，导出倍数 2x。"
                        "差异分别按『显示尺寸』与『全尺寸』两种口径给。"),
               "covers": {}}
        for k, path in SRC.items():
            src_im = load_rgb(path)
            src_bytes = os.path.getsize(path)
            print("=== cover_%s  原图 %dx%d / %.2f MB ===" %
                  (k, src_im.size[0], src_im.size[1], src_bytes / 1048576.0))
            rows = []
            for name, size, im, data, fmt in build_candidates(src_im):
                ev = evaluate(src_im, data, fmt, size)
                ev["name"] = name
                ev["mb"] = round(ev["bytes"] / 1048576.0, 3)
                rows.append(ev)
                print("  %-22s %-11s %7.2f MB  disp:mean=%.2f local8=%.1f  full:mean=%.2f local8=%.1f"
                      % (name, "%dx%d" % size, ev["mb"],
                         ev["display_1024"]["mean_abs"], ev["display_1024"]["local8_max"],
                         ev["full_2048"]["mean_abs"], ev["full_2048"]["local8_max"]))
            out["covers"][k] = {"src_bytes": src_bytes, "src_size": list(src_im.size),
                                "candidates": rows}
        with open(REPORT, "w", encoding="utf-8") as f:
            json.dump(out, f, ensure_ascii=False, indent=1)
        print("\n实验报告 → %s" % REPORT)
        return 0

    # 生成成品
    raise SystemExit("--pick 用法见文档，先用 --probe 看矩阵")


if __name__ == "__main__":
    raise SystemExit(main())
