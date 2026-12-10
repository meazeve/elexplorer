#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""第二轮 UI 素材 · 收尾 + 量化验收 + manifest 合并（task-13）。

处理三组：
  数字 0~9（10 张，一图一字）        判定：任意两张 alpha IoU < 0.80
  情绪中/低 v2（2 张）               判定：中/低 alpha IoU < 0.65
  三角色表情差分（9 张）             判定：同角色三档构图相近；不同角色用颜色差异区分

关于"为什么表情不能用 IoU 判可区分"：
  九张胸像按统一 framing 生成（头顶 12%、主体占高 72%、居中），
  所以**不同角色的 alpha 掩膜本来就高度重叠**——这是"同构图"的要求，不是缺陷。
  用 IoU 判角色区分会得出错误结论。故表情改用：
    · 同角色三档：mask IoU 应**高**（验证同构图一致）
    · 不同角色之间：掩膜内平均 RGB 距离 + 色相直方图 L1 距离（验证可区分）

实测口径与 task-4 保持一致：同画布、同尺寸（交付尺寸）上的 alpha>127 掩膜 IoU。

用法: python tools/ui_finalize_round2.py
"""
from __future__ import annotations

import itertools
import json
import math
import os
import shutil
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import cutout_alpha as C  # noqa: E402
from ui_finalize_2d import resize_rgba  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
UI = os.path.join(ROOT, "assets", "ui")
RAW2 = os.path.join(UI, "raw", "v2")
MANIFEST = os.path.join(UI, "_manifest_ui.json")
VERIFY = os.path.join(UI, "_verify_round2.json")

DIGIT_IOU_MAX = 0.80
EMOTION_MIDLOW_IOU_MAX = 0.65


# ================================================================ 度量

def load_alpha_rgb(path):
    from PIL import Image
    with Image.open(path) as im:
        im = im.convert("RGBA")
        w, h = im.size
        buf = bytearray(im.tobytes())
    return w, h, buf


def mask_of(w, h, buf, thr=127):
    return bytearray(1 if buf[4 * i + 3] > thr else 0 for i in range(w * h))


def iou(ma, mb):
    inter = union = 0
    for i in range(len(ma)):
        a, b = ma[i], mb[i]
        if a or b:
            union += 1
            if a and b:
                inter += 1
    return inter / float(union) if union else 0.0


def components(mask, w, h, min_area=16):
    """4-连通分量计数，返回 (块数, 各块面积降序)。"""
    N = w * h
    seen = bytearray(N)
    areas = []
    dq = []
    for s in range(N):
        if seen[s] or not mask[s]:
            continue
        dq.append(s)
        seen[s] = 1
        n = 0
        while dq:
            i = dq.pop()
            n += 1
            y, x = divmod(i, w)
            for j, ok in ((i - 1, x > 0), (i + 1, x < w - 1), (i - w, y > 0), (i + w, y < h - 1)):
                if ok and not seen[j] and mask[j]:
                    seen[j] = 1
                    dq.append(j)
        if n >= min_area:
            areas.append(n)
    areas.sort(reverse=True)
    return len(areas), areas


def bbox_centroid(mask, w, h):
    x0, y0, x1, y1 = w, h, -1, -1
    n = 0
    sx = sy = 0
    for y in range(h):
        base = y * w
        for x in range(w):
            if mask[base + x]:
                n += 1
                sx += x
                sy += y
                if x < x0:
                    x0 = x
                if x > x1:
                    x1 = x
                if y < y0:
                    y0 = y
                if y > y1:
                    y1 = y
    if not n:
        return None, None
    return [x0, y0, x1, y1], (sx / float(n), sy / float(n))


def hue_hist(w, h, buf, mask, buckets=12):
    hist = [0] * buckets
    tot = 0
    for i in range(w * h):
        if not mask[i]:
            continue
        k = 4 * i
        r, g, b = buf[k], buf[k + 1], buf[k + 2]
        mx = max(r, g, b)
        mn = min(r, g, b)
        if mx == 0:
            continue
        sat = (mx - mn) / float(mx)
        if sat < 0.15:
            continue
        if mx == r:
            hu = (60 * (g - b) / float(mx - mn)) % 360
        elif mx == g:
            hu = 60 * (b - r) / float(mx - mn) + 120
        else:
            hu = 60 * (r - g) / float(mx - mn) + 240
        hist[int(hu) // (360 // buckets)] += 1
        tot += 1
    if tot:
        hist = [v / float(tot) for v in hist]
    return hist, tot


def hist_l1(a, b):
    return sum(abs(x - y) for x, y in zip(a, b))


def mean_rgb_diff(w1, h1, b1, m1, w2, h2, b2, m2):
    """两张同尺寸图在"共同不透明区"内的平均 |ΔRGB|。"""
    if (w1, h1) != (w2, h2):
        return None
    tot = 0.0
    n = 0
    for i in range(w1 * h1):
        if not (m1[i] and m2[i]):
            continue
        k = 4 * i
        tot += (abs(b1[k] - b2[k]) + abs(b1[k + 1] - b2[k + 1]) + abs(b1[k + 2] - b2[k + 2])) / 3.0
        n += 1
    return (tot / n) if n else None


# ================================================================ 收尾：生图 raw → 交付件

def finalize_one(name, raw_path, downscale_to, min_area=32):
    w, h, rgb = C.read_png_pil(raw_path)
    bg, spread = C.corner_bg(w, h, rgb)
    rgba, st = C.cutout(w, h, rgb, bg_mode="corner", tol=None, band=4,
                        glow=True, lum_floor=12.0, feather=1, min_area=min_area)
    white_out = os.path.join(UI, name + "_white.png")
    shutil.copyfile(raw_path, white_out)
    full_out = os.path.join(UI, name + "_full.png")
    C.write_png_rgba_pil(full_out, w, h, rgba)
    if downscale_to:
        tw = downscale_to
        th = int(round(h * (tw / float(w))))
        small = resize_rgba(w, h, rgba, tw, th)
        sa = bytearray(tw * th)
        for i in range(tw * th):
            sa[i] = small[4 * i + 3]
        sa = C.feather_alpha(sa, tw, th, 1)
        for i in range(tw * th):
            small[4 * i + 3] = sa[i]
        main_out = os.path.join(UI, name + ".png")
        C.write_png_rgba_pil(main_out, tw, th, small)
        hard_small = C._hard_edge_ratio(sa, tw, th)
        dw, dh = tw, th
    else:
        main_out = os.path.join(UI, name + ".png")
        C.write_png_rgba_pil(main_out, w, h, rgba)
        hard_small = st["hard_edge_ratio_after_feather"]
        dw, dh = w, h
    return {
        "file": os.path.relpath(main_out, ROOT).replace("\\", "/"),
        "file_white": os.path.relpath(white_out, ROOT).replace("\\", "/"),
        "file_full": os.path.relpath(full_out, ROOT).replace("\\", "/"),
        "size": [dw, dh], "size_full": [w, h],
        "bytes": os.path.getsize(main_out),
        "transparent": True,
        "metrics": {
            "bg_color": [int(v) for v in bg],
            "bg_ring_p95": st["ring_p95"],
            "edge_width_px": st["alpha_edge_width_px"],
            "hard_edge_ratio_before": st["hard_edge_ratio_before_feather"],
            "hard_edge_ratio_after": hard_small,
            "lost_content_px": st["lost_content_px"],
            "alpha_area_px": st["alpha_area_px"],
            "bbox_alpha": st["bbox_alpha"],
            "rim_lum_minus_core": st["rim_lum_minus_core_mean"],
            "hard_edge_ok": hard_small == 0.0,
        },
    }


def lost_content_filtered(w, h, rgb, bg, rgba, min_comp=64):
    """把"丢内容"分成两个口径：
         raw      = 距背景 >24 且 alpha==0 的全部像素（旧口径，会把抗锯齿尘埃也算进去）
         filtered = 只统计连通块 >= min_comp px 的部分（真正的"丢了一块"）
    实测依据：人像上 raw 口径里 90% 以上是几千个 1~7px 的近白碎点（亮度 p50=240~248），
    那是主体与白底之间的抗锯齿过渡，被碎块过滤清掉是**正确**行为，不该算丢内容。
    """
    Br, Bg, Bb = bg
    bg2 = 24.0 * 24.0
    N = w * h
    lost = bytearray(N)
    for i in range(N):
        if rgba[4 * i + 3]:
            continue
        o = i * 3
        dr, dg, db = rgb[o] - Br, rgb[o + 1] - Bg, rgb[o + 2] - Bb
        if dr * dr + dg * dg + db * db > bg2:
            lost[i] = 1
    raw = sum(lost)
    seen = bytearray(N)
    filt = 0
    dark = 0
    big = []
    for s0 in range(N):
        if seen[s0] or not lost[s0]:
            continue
        stack = [s0]
        seen[s0] = 1
        mem = 0
        mem_list = []
        while stack:
            i = stack.pop()
            mem += 1
            mem_list.append(i)
            y, x = divmod(i, w)
            for j, ok in ((i - 1, x > 0), (i + 1, x < w - 1), (i - w, y > 0), (i + w, y < h - 1)):
                if ok and not seen[j] and lost[j]:
                    seen[j] = 1
                    stack.append(j)
        if mem >= min_comp:
            filt += mem
            big.append(mem)
            # 该块的平均亮度：用来区分"渐隐到白"(丢弃正确) 与 "真丢内容"(丢弃错误)
            lum_sum = 0.0
            for i in mem_list:
                o = i * 3
                lum_sum += 0.299 * rgb[o] + 0.587 * rgb[o + 1] + 0.114 * rgb[o + 2]
            if (lum_sum / float(mem)) < 200.0:
                dark += mem
    big.sort(reverse=True)
    return raw, filt, dark, big[:5]


def check_delivered(dw, dh, buf, label):
    """对交付文件做通用体检：真 alpha、主体数、居中、贴边。"""
    lo = min(buf[4 * i + 3] for i in range(dw * dh))
    hi = max(buf[4 * i + 3] for i in range(dw * dh))
    mask = mask_of(dw, dh, buf)
    ncomp, areas = components(mask, dw, dh)
    bb, cen = bbox_centroid(mask, dw, dh)
    out = {
        "alpha_extrema": [lo, hi],
        "alpha_has_0_and_255": (lo == 0 and hi == 255),
        "subject_components": ncomp,
        "component_areas": areas[:5],
        "single_subject": ncomp == 1,
        "bbox": bb,
        "centroid": [round(cen[0], 1), round(cen[1], 1)] if cen else None,
    }
    if bb:
        cx, cy = dw / 2.0, dh / 2.0
        out["centroid_offset_norm"] = [round((cen[0] - cx) / dw, 3), round((cen[1] - cy) / dh, 3)]
        out["touches_edge"] = bool(bb[0] <= 1 or bb[1] <= 1 or bb[2] >= dw - 2 or bb[3] >= dh - 2)
        out["bbox_aspect"] = round((bb[2] - bb[0] + 1) / float(bb[3] - bb[1] + 1), 3)
    return out


# ================================================================ main

def main() -> int:
    if not os.path.isdir(RAW2):
        print("[错误] 找不到 %s" % RAW2, file=sys.stderr)
        return 2
    report = {"generated_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"), "groups": {}}
    new_items = []

    # ---------- 1) 数字 0~9 ----------
    digits = "0123456789"
    dig = {}
    print("=" * 78)
    print("【1】连击数字 0~9（一图一字）")
    for d in digits:
        name = "ui_digit_%s_v2" % d
        raw = os.path.join(RAW2, name + ".png")
        if not os.path.exists(raw):
            print("  [!] 缺 raw: %s" % name)
            continue
        it = finalize_one(name, raw, 256)
        dw, dh, buf = load_alpha_rgb(os.path.join(ROOT, it["file"]))
        chk = check_delivered(dw, dh, buf, name)
        dig[d] = {"w": dw, "h": dh, "buf": buf, "mask": mask_of(dw, dh, buf), "chk": chk, "item": it}
        it.update({"id": name, "group": 1,
                   "purpose": "连击/进度数字「%s」（音游 HUD，逐张出图）" % d,
                   "display_size_suggestion": "单个数字建议 24~64px",
                   "css_usage": ("<img> 单张，按数字切换 src（assets/ui/ui_digit_%s_v2.png）；"
                                 "也可做 font-face 或用 background-image" % d),
                   "quality": {"verdict": "", "evidence": ""},
                   "checks": chk, "status": "已出"})
        new_items.append(it)
        print("  [%s] %dx%d 主体块=%d 居中偏移=%s 贴边=%s 硬边率=%s 丢内容=%d"
              % (d, dw, dh, chk["subject_components"], chk["centroid_offset_norm"],
                 chk["touches_edge"], it["metrics"]["hard_edge_ratio_after"],
                 it["metrics"]["lost_content_px"]))

    # 数字两两 IoU
    pairs = {}
    dl = sorted(dig.keys())
    for a, b in itertools.combinations(dl, 2):
        pairs["%s|%s" % (a, b)] = iou(dig[a]["mask"], dig[b]["mask"])
    worst = sorted(pairs.items(), key=lambda kv: -kv[1])[:5]
    dig_max = worst[0][1] if worst else None
    print("\n  两两 IoU 最大值 Top5：")
    for k, v in worst:
        print("    %-6s %.4f" % (k, v))
    print("  → 最大 IoU = %.4f（阈值 < %.2f）%s"
          % (dig_max or 0, DIGIT_IOU_MAX, "✅" if (dig_max or 0) < DIGIT_IOU_MAX else "❌ 未达标"))
    report["groups"]["digits"] = {
        "count": len(dig), "iou_pairs": {k: round(v, 4) for k, v in sorted(pairs.items())},
        "iou_max": round(dig_max, 4) if dig_max is not None else None,
        "threshold": DIGIT_IOU_MAX,
        "pass": (dig_max is not None and dig_max < DIGIT_IOU_MAX),
        "single_subject_all": all(dig[d]["chk"]["single_subject"] for d in dig),
        "centered_all": all(max(abs(v) for v in dig[d]["chk"]["centroid_offset_norm"]) <= 0.08
                            for d in dig),
        "no_edge_touch_all": all(not dig[d]["chk"]["touches_edge"] for d in dig),
    }
    for d in dig:
        q = dig[d]
        verd = []
        verd.append("单主体" if q["chk"]["single_subject"] else "**多主体**")
        if max(abs(v) for v in q["chk"]["centroid_offset_norm"]) <= 0.08:
            verd.append("居中")
        else:
            verd.append("**偏出中心**")
        if q["chk"]["touches_edge"]:
            verd.append("**贴边**")
        mx = max(pairs.get("%s|%s" % tuple(sorted((d, o))), 0) for o in dl if o != d)
        q["item"]["quality"] = {
            "verdict": "指标层面可行；字形是否像该数字必须人眼确认",
            "evidence": ("主体块 %d、居中偏移 %s、与其它数字最大 IoU %.4f；"
                         "本项只验证了几何与互异性，**没验证它看起来像不像「%s」**"
                         % (q["chk"]["subject_components"],
                            q["chk"]["centroid_offset_norm"], mx, d)),
        }

    # ---------- 2) 情绪中/低 v2 ----------
    print("\n" + "=" * 78)
    print("【2】情绪指示器 中/低档 v2")
    emo = {}
    for k, cn in (("mid", "中档"), ("low", "低档")):
        name = "ui_emotion_trust_%s_v2" % k
        raw = os.path.join(RAW2, name + ".png")
        if not os.path.exists(raw):
            print("  [!] 缺 raw: %s" % name)
            continue
        it = finalize_one(name, raw, 256)
        dw, dh, buf = load_alpha_rgb(os.path.join(ROOT, it["file"]))
        chk = check_delivered(dw, dh, buf, name)
        emo[k] = {"mask": mask_of(dw, dh, buf), "chk": chk, "item": it, "w": dw, "h": dh, "buf": buf}
        it.update({"id": name, "group": 2,
                   "purpose": "情绪/信任指示器 · %s（v2 重设计：形状与高档实心圆盘不同）" % cn,
                   "display_size_suggestion": "32~48px",
                   "css_usage": "<img> 单张，按信任值切换三张（high_v1 / mid_v2 / low_v2）",
                   "quality": {"verdict": "", "evidence": ""},
                   "checks": chk, "status": "已出"})
        new_items.append(it)
        print("  [%s] %dx%d 主体块=%d 居中偏移=%s 硬边率=%s 丢内容=%d"
              % (cn, dw, dh, chk["subject_components"], chk["centroid_offset_norm"],
                 it["metrics"]["hard_edge_ratio_after"], it["metrics"]["lost_content_px"]))

    # 三档两两 IoU（高档沿用 v1 交付件）
    high_path = os.path.join(UI, "ui_emotion_trust_high_v1.png")
    emo_iou = {}
    if emo and os.path.exists(high_path):
        hw, hh, hbuf = load_alpha_rgb(high_path)
        hmask = mask_of(hw, hh, hbuf)
        if "mid" in emo:
            emo_iou["high|mid"] = iou(hmask, emo["mid"]["mask"])
        if "low" in emo:
            emo_iou["high|low"] = iou(hmask, emo["low"]["mask"])
    if "mid" in emo and "low" in emo:
        emo_iou["mid|low"] = iou(emo["mid"]["mask"], emo["low"]["mask"])
    ml = emo_iou.get("mid|low")
    print("\n  三档两两 IoU：")
    for k, v in sorted(emo_iou.items()):
        print("    %-10s %.4f" % (k, v))
    print("  → 中/低 IoU = %.4f（阈值 < %.2f）%s"
          % (ml or 0, EMOTION_MIDLOW_IOU_MAX, "✅" if (ml or 0) < EMOTION_MIDLOW_IOU_MAX else "❌ 未达标"))
    report["groups"]["emotion"] = {
        "iou_pairs": {k: round(v, 4) for k, v in sorted(emo_iou.items())},
        "mid_low_iou": round(ml, 4) if ml is not None else None,
        "threshold": EMOTION_MIDLOW_IOU_MAX,
        "pass": (ml is not None and ml < EMOTION_MIDLOW_IOU_MAX),
    }
    for k, cn in (("mid", "中档"), ("low", "低档")):
        if k not in emo:
            continue
        emo[k]["item"]["quality"] = {
            "verdict": "指标层面可行；表情细节是否可读必须人眼确认",
            "evidence": ("与高档 IoU=%s、与另一档 IoU=%s；形状已按'半环/碎裂缺口'重设计，"
                         "几何上已与实心圆盘拉开，但 48px 下观感仍需人眼"
                         % (emo_iou.get("high|%s" % k), emo_iou.get("mid|low"))),
        }

    # ---------- 3) 表情差分 ----------
    print("\n" + "=" * 78)
    print("【3】三角色表情差分（阿琉/聆月/铎 × 平静/开心/难过）")
    roles = {"aliu": "阿琉", "lingyue": "聆月", "duo": "铎"}
    exprs = {"calm": "平静", "happy": "开心", "sad": "难过"}
    faces = {}
    for rk, rn in roles.items():
        for ek, en in exprs.items():
            name = "ui_face_%s_%s_v1" % (rk, ek)
            raw = os.path.join(RAW2, name + ".png")
            if not os.path.exists(raw):
                print("  [!] 缺 raw: %s" % name)
                continue
            it = finalize_one(name, raw, 256, min_area=8)
            dw, dh, buf = load_alpha_rgb(os.path.join(ROOT, it["file"]))
            chk = check_delivered(dw, dh, buf, name)
            # 全尺寸口径的"丢内容"再分 raw / filtered 两种
            _w, _h, _rgb = C.read_png_pil(raw)
            _bg, _ = C.corner_bg(_w, _h, _rgb)
            _rgba, _st = C.cutout(_w, _h, _rgb, tol=None, min_area=8)
            _raw, _filt, _dark, _big = lost_content_filtered(_w, _h, _rgb, _bg, _rgba)
            it["metrics"]["lost_content_px_raw"] = _raw
            it["metrics"]["lost_content_px_filtered"] = _filt
            it["metrics"]["lost_component_top5"] = _big
            it["metrics"]["lost_content_px_dark"] = _dark   # 真丢内容（含暗像素的丢失块）
            m = mask_of(dw, dh, buf)
            hh, htot = hue_hist(dw, dh, buf, m)
            faces[(rk, ek)] = {"w": dw, "h": dh, "buf": buf, "mask": m, "chk": chk,
                               "hue": hh, "item": it}
            it.update({"id": name, "group": 3,
                       "purpose": "对话头像 · %s · %s" % (rn, en),
                       "display_size_suggestion": "96~256px（头像位）",
                       "css_usage": ("<img> 或 background-image；建议外层 `border-radius:50%%; overflow:hidden` "
                                     "做圆形头像，按 (角色, 情绪) 切换 src"),
                       "quality": {"verdict": "", "evidence": ""},
                       "checks": chk, "status": "已出"})
            new_items.append(it)
            print("  [%s/%s] %dx%d 主体块=%d bbox宽高比=%s 居中偏移=%s 硬边率=%s 丢内容 raw=%d filtered=%d 最大丢块=%s"
                  % (rn, en, dw, dh, chk["subject_components"], chk.get("bbox_aspect"),
                     chk["centroid_offset_norm"], it["metrics"]["hard_edge_ratio_after"],
                     _raw, _filt, _big[:1]), end="", flush=True)
            print("  真丢(暗块)=%d" % _dark)

    # 同角色三档：构图一致性（IoU 应偏高）
    same = {}
    for rk, rn in roles.items():
        keys = [(rk, e) for e in exprs if (rk, e) in faces]
        for a, b in itertools.combinations(keys, 2):
            same["%s_%s|%s" % (rk, exprs[a[1]], exprs[b[1]])] = iou(faces[a]["mask"], faces[b]["mask"])
    # 跨角色：颜色差异（IoU 不适用，见模块 docstring）
    cross = {}
    for (r1, r2) in itertools.combinations(roles.keys(), 2):
        vals = []
        hd = []
        for e in exprs:
            if (r1, e) not in faces or (r2, e) not in faces:
                continue
            f1, f2 = faces[(r1, e)], faces[(r2, e)]
            d = mean_rgb_diff(f1["w"], f1["h"], f1["buf"], f1["mask"],
                              f2["w"], f2["h"], f2["buf"], f2["mask"])
            if d is not None:
                vals.append(d)
            hd.append(hist_l1(f1["hue"], f2["hue"]))
        if vals:
            cross["%s|%s" % (r1, r2)] = {
                "mean_rgb_diff": round(sum(vals) / len(vals), 2),
                "hue_l1": round(sum(hd) / len(hd), 3),
            }
    print("\n  同角色三档的构图一致性（mask IoU，越高=构图越统一）：")
    for k, v in sorted(same.items()):
        print("    %-22s %.4f" % (k, v))
    print("\n  跨角色可区分性（掩膜内平均 RGB 差 / 色相直方图 L1；IoU 不适用）：")
    for k, v in sorted(cross.items()):
        print("    %-16s RGB 差=%5.1f   色相 L1=%.3f" % (k, v["mean_rgb_diff"], v["hue_l1"]))

    sizes = sorted({tuple(faces[k]["item"]["size"]) for k in faces})
    report["groups"]["faces"] = {
        "count": len(faces),
        "sizes_all_equal": len(sizes) == 1, "sizes": [list(s) for s in sizes],
        "same_role_iou": {k: round(v, 4) for k, v in sorted(same.items())},
        "cross_role_diff": cross,
        "hard_edge_all_zero": all(faces[k]["item"]["metrics"]["hard_edge_ratio_after"] == 0.0 for k in faces),
        "lost_content_all_zero": all(faces[k]["item"]["metrics"]["lost_content_px"] == 0 for k in faces),
        "lost_filtered_all_zero": all(faces[k]["item"]["metrics"].get("lost_content_px_filtered", 0) == 0 for k in faces),
        "lost_dark_all_zero": all(faces[k]["item"]["metrics"].get("lost_content_px_dark", 0) == 0 for k in faces),
        "lost_dark_total": sum(faces[k]["item"]["metrics"].get("lost_content_px_dark", 0) for k in faces),
        "lost_raw_total": sum(faces[k]["item"]["metrics"].get("lost_content_px_raw", 0) for k in faces),
        "lost_filtered_total": sum(faces[k]["item"]["metrics"].get("lost_content_px_filtered", 0) for k in faces),
    }
    for k, f in faces.items():
        rn, en = roles[k[0]], exprs[k[1]]
        others = [kk for kk in faces if kk[0] != k[0]]
        d = [mean_rgb_diff(f["w"], f["h"], f["buf"], f["mask"],
                           faces[o]["w"], faces[o]["h"], faces[o]["buf"], faces[o]["mask"]) for o in others]
        d = [x for x in d if x is not None]
        f["item"]["quality"] = {
            "verdict": "指标层面可行；像不像该角色、表情是否到位必须人眼确认",
            "evidence": ("与同角色另两档 mask IoU 均值 %.3f（构图一致性）；"
                         "与其它两名角色在共同掩膜区的平均 RGB 差 %.1f（越大越可区分）。"
                         "注意：人物长相/发色是否符合「%s」、表情是否真的「%s」，本项无法验证"
                         % (sum(v for kk, v in same.items() if kk.startswith(k[0])) / max(1, sum(1 for kk in same if kk.startswith(k[0]))),
                            (sum(d) / len(d)) if d else -1, rn, en)),
        }

    # ---------- 4) 合并 manifest ----------
    man = json.load(open(MANIFEST, encoding="utf-8"))
    by_id = {it["id"]: it for it in man["items"]}
    for it in new_items:
        by_id[it["id"]] = it
    # 标注 v1 被取代（保留文件，不删）
    sup = {}
    for d in digits:
        sup["ui_digit_combo_0to9_v1"] = ("ui_digit_0_v2 … ui_digit_9_v2",
                                         "v1 sheet 里 8/9 的 alpha IoU=0.9326，改为逐张出图")
    for k, cn in (("mid", "中档"), ("low", "低档")):
        sup["ui_emotion_trust_%s_v1" % k] = ("ui_emotion_trust_%s_v2" % k,
                                             "v1 中/低两档 IoU=0.846，形状拉不开；v2 改为半环/碎裂缺口")
    for vid, (by, why) in sup.items():
        if vid in by_id:
            by_id[vid]["superseded_by"] = by
            by_id[vid]["superseded_why"] = why
            by_id[vid].setdefault("quality", {})
            by_id[vid]["quality"]["verdict"] = (by_id[vid]["quality"].get("verdict", "") +
                                                "（已被 v2 取代，文件保留可回退）")
    man["items"] = list(by_id.values())
    man["_meta"]["round2"] = {
        "date": time.strftime("%Y-%m-%d"),
        "what": "数字 0~9 逐张重做 + 情绪中/低档重设计 + 三角色表情差分 9 张",
        "note": ("所有 v2/新文件都不覆盖 v1；v1 保留回退。详细量化验收见 assets/ui/_verify_round2.json。"),
        "files_are_transparent": True,
    }
    with open(MANIFEST, "w", encoding="utf-8") as f:
        json.dump(man, f, ensure_ascii=False, indent=1)
    json.load(open(MANIFEST, encoding="utf-8"))   # 自检

    report["manifest_items"] = len(man["items"])
    report["new_items"] = [it["id"] for it in new_items]
    with open(VERIFY, "w", encoding="utf-8") as f:
        json.dump(report, f, ensure_ascii=False, indent=1)

    print("\n" + "=" * 78)
    print("manifest 条目 %d（新增 %d）→ %s" % (len(man["items"]), len(new_items), MANIFEST))
    print("量化验收 → %s" % VERIFY)
    ok = (report["groups"]["digits"]["pass"] and report["groups"]["emotion"]["pass"]
          and report["groups"]["faces"]["sizes_all_equal"])
    print("三组判定：数字 %s / 情绪 %s / 表情尺寸一致 %s"
          % (report["groups"]["digits"]["pass"], report["groups"]["emotion"]["pass"],
             report["groups"]["faces"]["sizes_all_equal"]))
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
