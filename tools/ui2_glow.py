#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""预烘外发光贴图（glow companion texture）· 零生图配额。

为什么需要它（见 assets/ui2/_tune/floater_visibility_report.md）：
  * `vinyl_frag`（黑胶碎片）本体亮度只有 40/255，配 `stage` 背景时 ΔL=9.1 —— 会在画面里消失。
  * `deadtree`（枯树剪影）本体 21/255，虽然 ΔL 28~51 够看，但**细枝干笔画只有 7.7px**，
    billboard 缩放 + mipmap 会把细枝吃掉，需要一圈光晕兜住轮廓。
  * 关键：**不能给 sprite 材质设 blending:Additive** —— 加法混合对接近黑的贴图是反效果
    （黑像素加到背景上等于没加），本体反而更看不见。正确做法是**单独一层光晕**垫在本体后面。

做法（严格不改原图）：
  1. 读**已交付**的 RGBA 成品，只取 alpha 通道；
  2. 膨胀（可分离 max filter）→ 模糊（可分离 box blur ×2，近似高斯）；
  3. 光晕 alpha = 模糊结果 **减去** 原 alpha —— 所以光晕只存在于本**外侧**，
     不会把本体再提亮一遍（若叠在加法混合下也不会与本体重叠双亮）；
  4. 用 tokens 里的强调色着色（琥珀 #ffc46b / 薄荷 #58e6d9）。

验收（lead 给定，本脚本自己算并写进报告）：
  光晕环的**合成后亮度** ≥ 背景「漂浮物漂移带」亮度 + 25。

用法：
  python tools/ui2_glow.py                 # 生成全部需要 glow 的项
  python tools/ui2_glow.py --only deadtree
"""
from __future__ import annotations

import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import cutout_alpha as C  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
OUT = os.path.join(ROOT, "assets", "ui2")

# 只做 lead 裁决的两个（其余漂浮物本体亮度 123~188，不需要）
SPECS = {
    "ui2_obj_deadtree_v1": {
        "color": [255, 196, 107],       # 琥珀 --c-amber-300 #ffc46b
        "color_name": "amber #ffc46b",
        "dilate": 5, "blur": 9, "passes": 2, "strength": 1.0,
        "why": "细枝干笔画仅 7.7px，缩放下会淡掉；琥珀暖光在冷调背景上把它拎出来",
    },
    "ui2_obj_vinyl_frag_v1": {
        "color": [88, 230, 217],        # 薄荷 --c-mint-300 #58e6d9
        "color_name": "mint #58e6d9",
        "dilate": 5, "blur": 10, "passes": 2, "strength": 1.0,
        "why": "本体 40/255，配 stage 时 ΔL 仅 9.1 会消失；冷色光晕与黑胶沟槽高光同族",
    },
}

# 背景「漂移带」亮度（y 30%~75%），来源 assets/ui2/_tune/floater_contrast.json
BAND_JSON = os.path.join(OUT, "_tune", "floater_contrast.json")
MIN_GAIN = 25.0     # 光晕环合成亮度必须 ≥ 背景带 + 25


def luma(r, g, b):
    return 0.299 * r + 0.587 * g + 0.114 * b


def dilate_max(a, w, h, r):
    """可分离 max filter（半径 r）。"""
    tmp = bytearray(w * h)
    for y in range(h):
        base = y * w
        for x in range(w):
            v = 0
            x0 = x - r if x - r > 0 else 0
            x1 = x + r if x + r < w - 1 else w - 1
            for xx in range(x0, x1 + 1):
                t = a[base + xx]
                if t > v:
                    v = t
            tmp[base + x] = v
    out = bytearray(w * h)
    for y in range(h):
        y0 = y - r if y - r > 0 else 0
        y1 = y + r if y + r < h - 1 else h - 1
        for x in range(w):
            v = 0
            for yy in range(y0, y1 + 1):
                t = tmp[yy * w + x]
                if t > v:
                    v = t
            out[y * w + x] = v
    return out


def box_blur(a, w, h, r, passes=1):
    """可分离 box blur（多次近似高斯）。"""
    cur = bytearray(a)
    for _ in range(passes):
        tmp = bytearray(w * h)
        for y in range(h):
            base = y * w
            acc = 0
            cnt = 0
            # 滑动窗口
            for x in range(-r, w + r):
                if x + r < w:
                    acc += cur[base + x + r]
                    cnt += 1
                if x - r - 1 >= 0:
                    acc -= cur[base + x - r - 1]
                    cnt -= 1
                if 0 <= x < w:
                    tmp[base + x] = acc // cnt if cnt else 0
        nxt = bytearray(w * h)
        for x in range(w):
            acc = 0
            cnt = 0
            for y in range(-r, h + r):
                if y + r < h:
                    acc += tmp[(y + r) * w + x]
                    cnt += 1
                if y - r - 1 >= 0:
                    acc -= tmp[(y - r - 1) * w + x]
                    cnt -= 1
                if 0 <= y < h:
                    nxt[y * w + x] = acc // cnt if cnt else 0
        cur = nxt
    return cur


def build_glow(name, spec):
    src = os.path.join(OUT, name + ".png")
    if not os.path.exists(src):
        return None, "源文件不存在：%s" % src
    # 只需要 alpha 通道；cutout_alpha.read_png 只返回 RGB，所以这里用 PIL 读 RGBA
    from PIL import Image
    with Image.open(src) as im:
        im = im.convert("RGBA")
        w, h = im.size
        px = im.load()
        a = bytearray(w * h)
        for y in range(h):
            for x in range(w):
                a[y * w + x] = px[x, y][3]
    d = dilate_max(a, w, h, spec["dilate"])
    b = box_blur(d, w, h, spec["blur"], spec["passes"])
    # 光晕 = 模糊后的外扩区 - 原 alpha（只留本外侧，不覆盖本体）
    glow = bytearray(w * h)
    for i in range(w * h):
        v = int(b[i] * spec["strength"]) - a[i]
        glow[i] = 0 if v < 0 else (255 if v > 255 else v)

    r_, g_, b_ = spec["color"]
    out_rgba = bytearray(w * h * 4)
    ring_px = 0
    ring_alpha_sum = 0
    for i in range(w * h):
        ga = glow[i]
        out_rgba[4 * i] = r_
        out_rgba[4 * i + 1] = g_
        out_rgba[4 * i + 2] = b_
        out_rgba[4 * i + 3] = ga
        if ga >= 64:
            ring_px += 1
            ring_alpha_sum += ga
    dst = os.path.join(OUT, name + "_glow.png")
    C.write_png_rgba_pil(dst, w, h, out_rgba)
    return {
        "file": "assets/ui2/%s_glow.png" % name,
        "size": [w, h],
        "bytes": os.path.getsize(dst),
        "color": spec["color"], "color_name": spec["color_name"],
        "params": {k: spec[k] for k in ("dilate", "blur", "passes", "strength")},
        "why": spec["why"],
        "ring_px_alpha_ge64": ring_px,
        "ring_cover_pct": round(ring_px / float(w * h) * 100, 2),
        "ring_alpha_mean": round(ring_alpha_sum / float(ring_px), 1) if ring_px else 0.0,
        "source_untouched": True,
        "source_file": "assets/ui2/%s.png" % name,
    }, None


def main() -> int:
    argv = sys.argv[1:]
    only = argv[argv.index("--only") + 1] if "--only" in argv else None

    band = {}
    if os.path.exists(BAND_JSON):
        d = json.load(open(BAND_JSON, encoding="utf-8"))
        for k, v in d.get("backgrounds", {}).items():
            band[k] = v
    body_luma = {}
    if os.path.exists(BAND_JSON):
        d = json.load(open(BAND_JSON, encoding="utf-8"))
        for k, v in d.get("floaters", {}).items():
            body_luma[k] = v.get("mean")

    report = {"_meta": {
        "title": "漂浮物外发光贴图（companion glow）· 零生图配额",
        "generated_at": "",
        "how": ("从已交付成品的 alpha 掩膜：膨胀(separable max) → 模糊(separable box ×2 ≈ 高斯) → "
                "**减去原 alpha**，所以光晕只在本外侧，本体像素一个没动"),
        "why_not_additive": ("不要给 sprite 材质设 blending:Additive：加法混合对接近黑的贴图是反效果"
                             "（黑像素加到背景上等于没加），本体反而更看不见。必须用独立光晕层。"),
        "acceptance": "光晕环合成亮度 ≥ 背景漂移带亮度 + %.0f" % MIN_GAIN,
        "usage": ("引擎画两张：先画 <name>_glow.png（additive 或普通 alpha 混合都行，它在后面），"
                  "再画 <name>.png 本体；几何位置相同，光晕略大是贴图自带的。"),
    }, "items": {}}

    import time
    report["_meta"]["generated_at"] = time.strftime("%Y-%m-%dT%H:%M:%S%z")

    for name, spec in SPECS.items():
        if only and only not in name:
            continue
        info, err = build_glow(name, spec)
        if err:
            print("[跳过] %-28s %s" % (name, err))
            continue
        lr, lg, lb = spec["color"]
        l_color = luma(lr, lg, lb)
        a_mean = info["ring_alpha_mean"] / 255.0
        margins = {}
        for bk, bv in band.items():
            bg_l = bv["zone_mean"]
            # 环像素合成后亮度（按平均 alpha 与背景混合）
            comp = a_mean * l_color + (1.0 - a_mean) * bg_l
            margins[bk] = {"bgBandLuma": bg_l,
                           "ringCompositedLuma": round(comp, 1),
                           "gain": round(comp - bg_l, 1),
                           "pass": (comp - bg_l) >= MIN_GAIN}
        info["color_luma"] = round(l_color, 1)
        info["margins_vs_backgrounds"] = margins
        info["min_gain"] = round(min(m["gain"] for m in margins.values()), 1) if margins else None
        info["all_pass"] = all(m["pass"] for m in margins.values()) if margins else None
        info["body_luma_before"] = body_luma.get(name.replace("ui2_obj_", "").replace("_v1", ""))
        report["items"][name] = info
        print("[生成] %-28s %-9s 环像素 %5d (%.1f%%) 环alpha均值 %.0f 环本色L=%.0f 最小增益 %+.1f %s"
              % (name, "%dx%d" % tuple(info["size"]), info["ring_px_alpha_ge64"],
                 info["ring_cover_pct"], info["ring_alpha_mean"], l_color,
                 info["min_gain"], "OK" if info["all_pass"] else "FAIL"))

    rp = os.path.join(OUT, "_glow_report.json")
    with open(rp, "w", encoding="utf-8") as f:
        json.dump(report, f, ensure_ascii=False, indent=1)
    print("\n→ %s" % rp)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
