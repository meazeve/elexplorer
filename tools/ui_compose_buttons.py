#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""把 3 张「宽幅单按钮」合成 1024×1024 的三行 sheet，并直接产出 3 张宽幅单图。

背景（实测依据）：
  在 1024×1024 方形画布上要求"三栏横向按钮"，模型稳定画成**竖直长条**
  （bbox 宽高比 0.34；改提示词为三行堆叠后反而更高 882px）。
  而把画布改成 1024×256 宽幅、一张图只画一个按钮，同一模型给出的
  bbox 宽高比是 3.79 / 5.22 / 4.54 —— 也就是说**问题在画布长宽比，不在 seed**。

所以本脚本不做"再换 seed 重试"，而是换画布重出 + 本地合成：
  1. 三张宽幅图各自抠透明、按内容 bbox 裁切、等比归一到统一宽度
  2. 竖排合成为 1024×1024 的 sheet（每行高 341px）
  3. 同时把 3 张宽幅单图写到 assets/ui/slices/（宽高比原样保留，不方化）

用法: python tools/ui_compose_buttons.py
"""
from __future__ import annotations

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import cutout_alpha as C  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
UI = os.path.join(ROOT, "assets", "ui")
AUX = os.path.join(UI, "raw", "aux")
SLICES = os.path.join(UI, "slices")

# (源文件, 输出切片名, 中文标签)
ITEMS = [
    ("ui_btn_primary_wide.png", "primary", "主按钮"),
    ("ui_btn_secondary_wide.png", "secondary", "次按钮"),
    ("ui_btn_disabled_wide.png", "disabled", "禁用"),
]
SHEET = os.path.join(UI, "raw", "ui_button_tristate_v1.png")
SHEET_W, SHEET_H = 1024, 1024
TARGET_W = 880          # 按钮在 sheet 里的统一显示宽度
ROW_H = SHEET_H // 3


def load_cut(path):
    """读图 → 抠透明 → 按内容 bbox 裁切（留 6% 边）。返回 (w,h,rgba)。"""
    w, h, rgb = C.read_png_pil(path)
    rgba, st = C.cutout(w, h, rgb, tol=None)
    x0, y0, x1, y1 = st["bbox_alpha"]
    pad = int(max(x1 - x0, y1 - y0) * 0.06)
    x0 = max(0, x0 - pad)
    y0 = max(0, y0 - pad)
    x1 = min(w - 1, x1 + pad)
    y1 = min(h - 1, y1 + pad)
    cw, ch = x1 - x0 + 1, y1 - y0 + 1
    out = bytearray(cw * ch * 4)
    for y in range(ch):
        s = ((y0 + y) * w + x0) * 4
        d = (y * cw) * 4
        out[d:d + cw * 4] = rgba[s:s + cw * 4]
    return cw, ch, out, st


def resize_rgba(src_w, src_h, src, tw, th):
    """最近邻+预乘的简单缩放（按钮是纯色块，最近邻足够，且不会糊边）。"""
    out = bytearray(tw * th * 4)
    for y in range(th):
        sy = min(src_h - 1, y * src_h // th)
        for x in range(tw):
            sx = min(src_w - 1, x * src_w // tw)
            s = (sy * src_w + sx) * 4
            d = (y * tw + x) * 4
            out[d:d + 4] = src[s:s + 4]
    return out


def blit(dst, dst_w, dst_h, src, sw, sh, ox, oy):
    """把 src 贴到 dst 的 (ox,oy)，alpha 覆盖（不做混合，纯覆盖足够：层间不重叠）。"""
    for y in range(sh):
        dy = oy + y
        if dy < 0 or dy >= dst_h:
            continue
        row_d = (dy * dst_w + ox) * 4
        row_s = (y * sw) * 4
        dst[row_d:row_d + sw * 4] = src[row_s:row_s + sw * 4]


def main() -> int:
    os.makedirs(SLICES, exist_ok=True)
    sheet = bytearray(SHEET_W * SHEET_H * 4)
    report = []
    for idx, (fname, slug, label) in enumerate(ITEMS):
        p = os.path.join(AUX, fname)
        if not os.path.exists(p):
            print("[失败] 缺源文件 %s" % fname, file=sys.stderr)
            return 1
        cw, ch, cimg, st = load_cut(p)
        # 1) 宽幅单图：等比缩到 TARGET_W 宽
        tw = TARGET_W
        th = max(1, int(round(ch * (TARGET_W / float(cw)))))
        wide = resize_rgba(cw, ch, cimg, tw, th)
        sp = os.path.join(SLICES, "ui_button_tristate_v1__%s.png" % slug)
        C.write_png_rgba_pil(sp, tw, th, wide)
        # 2) 贴进 sheet 对应行（水平居中、垂直居中）
        ox = (SHEET_W - tw) // 2
        oy = idx * ROW_H + (ROW_H - th) // 2
        blit(sheet, SHEET_W, SHEET_H, wide, tw, th, ox, oy)
        report.append({"slug": slug, "label": label, "slice": os.path.relpath(sp, ROOT),
                       "slice_size": [tw, th], "aspect": round(tw / float(th), 2),
                       "hard_edge_ratio": st["hard_edge_ratio_after_feather"],
                       "lost_content_px": st["lost_content_px"]})
        print("[%s] 源 %dx%d → 单图 %dx%d (宽高比 %.2f) 硬边率=%.4f"
              % (label, cw, ch, tw, th, tw / float(th), st["hard_edge_ratio_after_feather"]))

    C.write_png_rgba_pil(SHEET, SHEET_W, SHEET_H, sheet)
    print("\nsheet → %s (%dx%d)" % (os.path.relpath(SHEET, ROOT), SHEET_W, SHEET_H))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
