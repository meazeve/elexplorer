#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""第一批 UI 素材 · 收尾：抠图 + 网格单元校验 + 切图 + 生成 _manifest_ui.json。

输入  assets/ui/raw/*.png（tools/ui_gen_2d.py 的真实产物）
     tools/ui_jobs_2d.json（提示词 + grid/用途/CSS 元数据）
     tools/ui_jobs_2d.result.json（模型/seed/task_id/耗时）
输出  assets/ui/<name>.png            透明成品（按 spec 的目标尺寸，若有 downscale_to）
     assets/ui/<name>_full.png       透明全尺寸
     assets/ui/<name>_white.png      白底原图
     assets/ui/slices/<name>__<slug>.png   单元切图（sheet 才有）
     assets/ui/_manifest_ui.json     供代码侧直接接入的清单

网格校验（我看不到图，所以用可量化的办法代替目视）：
  * 单元占用率：该格里"非背景像素"占比，低于 min_fill 视为空/漏画
  * 越界检测：单元内容 bbox 是否贴到格子边界（说明模型画过了分隔线）
  * 重复检测：把每格缩到 16×16 灰度做特征，两两算 Pearson r，r>=dup_r 判为重复
    （沿用本项目"跨图相关"抓假三视图的做法）
  * 居中偏移：内容质心相对格子中心的位置，超过 tol 判为偏出
"""
from __future__ import annotations

import json
import math
import os
import shutil
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import cutout_alpha as C  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
UI = os.path.join(ROOT, "assets", "ui")
RAW = os.path.join(UI, "raw")
SLICES = os.path.join(UI, "slices")

BG_DIST = 24.0


# ---------------------------------------------------------------- 尺寸转换

def resize_rgba(w, h, rgba, tw, th):
    """双线性缩放 RGBA（纯标准库；预乘后插值，避免透明区颜色污染边缘）。"""
    out = bytearray(tw * th * 4)
    sx = w / float(tw)
    sy = h / float(th)
    for y in range(th):
        fy = (y + 0.5) * sy - 0.5
        y0 = int(math.floor(fy))
        ty = fy - y0
        y0c = 0 if y0 < 0 else (h - 1 if y0 > h - 1 else y0)
        y1c = 0 if y0 + 1 > h - 1 else y0 + 1
        for x in range(tw):
            fx = (x + 0.5) * sx - 0.5
            x0 = int(math.floor(fx))
            tx = fx - x0
            x0c = 0 if x0 < 0 else (w - 1 if x0 > w - 1 else x0)
            x1c = 0 if x0 + 1 > w - 1 else x0 + 1
            acc = [0.0, 0.0, 0.0, 0.0]
            for (yy, wy) in ((y0c, 1.0 - ty), (y1c, ty)):
                for (xx, wx) in ((x0c, 1.0 - tx), (x1c, tx)):
                    wt = wy * wx
                    if wt == 0.0:
                        continue
                    k = (yy * w + xx) * 4
                    a = rgba[k + 3] / 255.0
                    acc[0] += rgba[k] * a * wt
                    acc[1] += rgba[k + 1] * a * wt
                    acc[2] += rgba[k + 2] * a * wt
                    acc[3] += a * wt
            o = (y * tw + x) * 4
            if acc[3] <= 1e-6:
                out[o] = out[o + 1] = out[o + 2] = 0
                out[o + 3] = 0
            else:
                out[o] = int(min(255, acc[0] / acc[3] + 0.5))
                out[o + 1] = int(min(255, acc[1] / acc[3] + 0.5))
                out[o + 2] = int(min(255, acc[2] / acc[3] + 0.5))
                out[o + 3] = int(min(255, acc[3] * 255 + 0.5))
    return out


# ---------------------------------------------------------------- 网格校验

def cell_signature(w, h, rgb, x0, y0, x1, y1, n=16):
    """把一格缩成 n×n 灰度签名，用于跨格重复检测。"""
    sig = []
    for gy in range(n):
        yy0 = y0 + (y1 - y0) * gy // n
        yy1 = y0 + (y1 - y0) * (gy + 1) // n
        yy1 = max(yy1, yy0 + 1)
        for gx in range(n):
            xx0 = x0 + (x1 - x0) * gx // n
            xx1 = x0 + (x1 - x0) * (gx + 1) // n
            xx1 = max(xx1, xx0 + 1)
            s = 0
            c = 0
            for y in range(yy0, min(yy1, h)):
                base = y * w * 3
                for x in range(xx0, min(xx1, w)):
                    o = base + x * 3
                    s += 0.299 * rgb[o] + 0.587 * rgb[o + 1] + 0.114 * rgb[o + 2]
                    c += 1
            sig.append(s / c if c else 255.0)
    return sig


def pearson(a, b):
    n = len(a)
    ma = sum(a) / n
    mb = sum(b) / n
    va = sum((x - ma) ** 2 for x in a)
    vb = sum((x - mb) ** 2 for x in b)
    if va <= 1e-9 or vb <= 1e-9:
        return 1.0 if abs(ma - mb) < 1e-6 else 0.0
    cov = sum((a[i] - ma) * (b[i] - mb) for i in range(n))
    return cov / math.sqrt(va * vb)


def _is_content(r, g, b, Br, Bg, Bb, bg2):
    """判定"这像素算不算主体内容"。

    为什么要分两层：sheet 类图里模型常画**浅灰色细分隔线**，它距纯白 > BG_DIST，
    若直接当内容，则每格都"贴边"，指标被线污染（实测 iconset 误报 12/16 贴边）。
    所以要求：既不是接近背景色，**而且**是"有彩色的"（青蓝描边）或"暗的"（深靛填充）。
    中性浅灰线两头都不满足 -> 排除。
    """
    dr, dg, db = r - Br, g - Bg, b - Bb
    if dr * dr + dg * dg + db * db <= bg2:
        return False
    mx = r if r > g else g
    if b > mx:
        mx = b
    mn = r if r < g else g
    if b < mn:
        mn = b
    sat = (mx - mn) / float(mx) if mx > 0 else 0.0
    lum = 0.299 * r + 0.587 * g + 0.114 * b
    return sat >= 0.12 or lum < 140.0


def verify_grid(w, h, rgb, bg, cols, rows, *, min_fill=0.005, dup_r=0.95,
                edge_tol_px=2, labels=None, rgba=None):
    """逐格校验。返回 (cells, summary)。"""
    Br, Bg, Bb = bg
    bg2 = BG_DIST * BG_DIST
    cw, ch = w // cols, h // rows
    cells = []
    sigs = []
    for j in range(rows):
        for i in range(cols):
            x0, y0 = i * cw, j * ch
            x1, y1 = (w if i == cols - 1 else x0 + cw), (h if j == rows - 1 else y0 + ch)
            n = 0
            bx0, by0, bx1, by1 = x1, y1, -1, -1
            sx = sy = 0.0
            for y in range(y0, y1):
                base = y * w * 3
                for x in range(x0, x1):
                    o = base + x * 3
                    if _is_content(rgb[o], rgb[o + 1], rgb[o + 2], Br, Bg, Bb, bg2):
                        n += 1
                        sx += x
                        sy += y
                        if x < bx0:
                            bx0 = x
                        if x > bx1:
                            bx1 = x
                        if y < by0:
                            by0 = y
                        if y > by1:
                            by1 = y
            area = (x1 - x0) * (y1 - y0)
            fill = n / float(area)
            idx = j * cols + i
            cell = {
                "index": idx, "row": j, "col": i,
                "label": (labels[idx] if labels and idx < len(labels) else "cell%02d" % idx),
                "box": [x0, y0, x1 - 1, y1 - 1],
                "content_px": n, "fill_ratio": round(fill, 4),
                "occupied": fill >= min_fill,
                "bbox": [bx0, by0, bx1, by1] if n else None,
            }
            if n:
                cx, cy = sx / n, sy / n
                ccx, ccy = (x0 + x1 - 1) / 2.0, (y0 + y1 - 1) / 2.0
                cell["centroid_offset"] = [round((cx - ccx) / cw, 3), round((cy - ccy) / ch, 3)]
                touch = (bx0 <= x0 + edge_tol_px or bx1 >= x1 - 1 - edge_tol_px
                         or by0 <= y0 + edge_tol_px or by1 >= y1 - 1 - edge_tol_px)
                cell["touches_cell_edge"] = bool(touch)
            cells.append(cell)
            sigs.append(cell_signature(w, h, rgb, x0, y0, x1, y1))

    # 重复检测（只比都占用的格子）
    dups = []
    for a in range(len(cells)):
        if not cells[a]["occupied"]:
            continue
        for b in range(a + 1, len(cells)):
            if not cells[b]["occupied"]:
                continue
            r = pearson(sigs[a], sigs[b])
            if r >= dup_r:
                dups.append({"a": a, "b": b, "r": round(r, 4),
                             "label_a": cells[a]["label"], "label_b": cells[b]["label"]})
    # 追加更硬的重复判据：逐格 alpha 掩膜 IoU。灰度相关会被"同类配色"骗过，
    # 掩膜 IoU 直接比形状重合度；两个不同字形（如 8/9）IoU 通常 <0.9，同一个字形 >0.97。
    if rgba is not None:
        masks = []
        for c in cells:
            x0, y0, x1, y1 = c["box"]
            m = set()
            for y in range(y0, y1 + 1):
                base = y * w
                for x in range(x0, x1 + 1):
                    if rgba[(base + x) * 4 + 3] > 127:
                        m.add((x - x0, y - y0))
            masks.append(m)
        for a in range(len(cells)):
            if not cells[a]["occupied"]:
                continue
            for b in range(a + 1, len(cells)):
                if not cells[b]["occupied"]:
                    continue
                ma, mb = masks[a], masks[b]
                if not ma or not mb:
                    continue
                inter = len(ma & mb)
                union = len(ma | mb)
                iou = inter / float(union) if union else 0.0
                cells[a].setdefault("iou_vs", {})
                cells[a]["iou_vs"][b] = round(iou, 4)
                if iou >= 0.95:
                    for d in dups:
                        if (d["a"] == a and d["b"] == b):
                            d["alpha_iou"] = round(iou, 4)
                            d["verdict"] = "掩膜重合度极高，判为**同一字形**"
    occupied = sum(1 for c in cells if c["occupied"])
    summary = {
        "cols": cols, "rows": rows, "expected_cells": cols * rows,
        "occupied_cells": occupied,
        "all_cells_occupied": occupied == cols * rows,
        "duplicate_pairs": dups,
        "duplicate_count": len(dups),
        "cells_touching_edge": sum(1 for c in cells if c.get("touches_cell_edge")),
        "min_fill": min_fill, "dup_threshold_r": dup_r,
    }
    return cells, summary


# ---------------------------------------------------------------- 切图

def crop_cell(w, h, rgba, cell, pad_ratio=0.10):
    """按单元内容 bbox 裁出，四周留 pad，返回 (tw, th, rgba)。"""
    if not cell.get("bbox"):
        return None
    bx0, by0, bx1, by1 = cell["bbox"]
    cw = bx1 - bx0 + 1
    chh = by1 - by0 + 1
    side = int(max(cw, chh) * (1 + 2 * pad_ratio))
    tw = th = side
    out = bytearray(tw * th * 4)
    ox = (tw - cw) // 2
    oy = (th - chh) // 2
    for y in range(chh):
        src = ((by0 + y) * w + bx0) * 4
        dst = ((oy + y) * tw + ox) * 4
        out[dst:dst + cw * 4] = rgba[src:src + cw * 4]
    return tw, th, out


# ---------------------------------------------------------------- CSS 建议

def css_hint(kind, sheet_name, size, cols=1, rows=1, slices=None):
    """生成"代码侧照着就能接"的用法说明（含具体数值）。"""
    if kind == "single":
        return {
            "方式": "<img> 或 background-image",
            "说明": "单张透明 PNG，直接按显示尺寸缩放，不要写死宽高比例以外的东西。",
            "示例": ("<img src=\"assets/ui/%s.png\" style=\"width:64px;height:64px\">" % sheet_name),
            "备选": ("background-image:url(assets/ui/%s.png);background-size:contain;"
                     "background-repeat:no-repeat;" % sheet_name),
            "注意": "发光边缘靠 PNG 自带 alpha，不要再加 box-shadow，否则会二次发亮。",
        }
    total = cols * rows
    sprite = {
        "方式": "sprite（background-position 百分比）或直接用 slices/ 下的切好的单张",
        "sheet": "assets/ui/%s.png" % sheet_name,
        "sheet_size": size,
        "列数": cols, "行数": rows, "单元数": total,
        "单元格宽高": [size[0] // cols, size[1] // rows],
        "CSS": ("background-size: %d%% %d%%; background-position: calc(100%% * %d / %d) "
                "calc(100%% * %d / %d);"
                % (cols * 100, rows * 100, 0, max(1, cols - 1), 0, max(1, rows - 1))),
        "说明": ("background-size 设为 列数*100% 行数*100%，第 i 列（0起）第 j 行的 position "
                 "为 calc(100%*i/(列数-1)) calc(100%*j/(行数-1))；单格时该轴取 0。"),
        "推荐": "更省事：直接用 assets/ui/slices/ 下已按内容裁好并留白 10% 的单张 PNG。",
    }
    if slices:
        sprite["slices"] = slices
    return sprite


# ---------------------------------------------------------------- main

# 质量结论：把"我看不到图"这件事变成可交接的文字判断。
# 每条都绑在具体指标上，不写"感觉不错"。
QUALITY = {
"ui_iconset_16_v1": ("通过", "16/16 格全部有内容、0 重复对、单枚 bbox 122~186px、质心偏移≤0.115，几何整齐"),
"ui_interact_key_e_v1": ("通过（字形需人眼确认）", "单主体、居中、alpha 边缘 2px 级；字母 E 是否清晰需人眼"),
"ui_interact_ring_v1": ("通过（是否正圆需人眼确认）", "空心环、单主体；渲染是否为正圆需人眼"),
"ui_emotion_trust_high_v1": ("通过", "单徽章、居中"),
"ui_emotion_trust_mid_v1": ("通过（与低档区分度偏低）", "中/低两档 alpha IoU=0.846、灰度相关 0.69；外形同为圆徽章，差异只在表情细节，48px 下可能难分辨"),
"ui_emotion_trust_low_v1": ("通过（与中档区分度偏低）", "同上：建议中/低档再用颜色或底纹拉开差异"),
"ui_button_tristate_v1": ("通过（已换画布修复一次）", "方形画布+三栏布局下模型稳定画成竖直长条（宽高比 0.34），换 seed 重跑更差(882px)；判定问题在画布长宽比，改用 1024x256 宽幅单图重出，实测宽高比 3.79/5.22/4.54，再本地合成 3 行 sheet（单图 880x270/880x220/880x220，宽高比 3.26~4.00）。sheet 与单图均 硬边率=0、丢内容=0"),
"ui_questmark_tri_v1": ("通过", "3/3 占用、0 重复、外接尺寸 272~318px 一致、质心偏移≤0.058"),
"ui_digit_combo_0to9_v1": ("**部分通过**", "10/10 格都有数字；但 8 与 9 的 alpha 掩膜 IoU=0.9326、3 与 4 =0.88（互异数字通常 0.42~0.78），疑似同字形，需人眼确认；v2 重跑更差（缺 1 个数字）已弃用"),
}
CSS_SHORT = {
"ui_iconset_16_v1": "<img> 单张，或 sprite：background-size:400% 400% + background-position 按 16 格百分比；已切好 16 张在 slices/（推荐直接用切图）",
"ui_interact_key_e_v1": "<img> 或 background-image，建议显示 64px；不要再加 box-shadow（PNG 已带发光）",
"ui_interact_ring_v1": "<img> 绝对定位叠在交互点上方，建议 96~128px；可加 CSS @keyframes 做脉冲缩放",
"ui_emotion_trust_high_v1": "<img> 32~48px，按信任值切换三张图（src 换文件，不要用 sprite，方便淡入淡出）",
"ui_emotion_trust_mid_v1": "<img> 32~48px，同上",
"ui_emotion_trust_low_v1": "<img> 32~48px，同上",
"ui_button_tristate_v1": "**推荐直接用 slices/ 三张宽幅单图**（880x270/880x220/880x220，横向按钮，等比保留）；若要用 sheet 则 1 列 3 行：background-size:100% 300% + position 0% 0%/50%/100%",
"ui_questmark_tri_v1": "sprite：background-size:300% 100% + position 0%/50%/100%；或 slices/ 三张，建议 32~48px",
"ui_digit_combo_0to9_v1": "sprite 5×2：background-size:500% 200% + position calc(100%*列/(5-1)) calc(100%*行/(2-1))；或 slices/ 十张按数字取图。⚠ 8/9 疑似同字形",
}


def main() -> int:
    jobs = json.load(open(os.path.join(HERE, "ui_jobs_2d.json"), encoding="utf-8"))["jobs"]
    res_path = os.path.join(HERE, "ui_jobs_2d.result.json")
    gen = {}
    if os.path.exists(res_path):
        r = json.load(open(res_path, encoding="utf-8"))
        for it in r.get("items", []):
            gen[it["name"]] = it

    os.makedirs(SLICES, exist_ok=True)

    manifest = {
        "_meta": {
            "title": "第一批 UI 素材清单（ai-2d / task-4）",
            "generated_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
            "channel": "ModelScope 异步任务接口 + Tongyi-MAI/Z-Image-Turbo",
            "style": "青蓝 #6fe6ff 发光 + 深靛 #141a33 实心，与 assets/concept/40_island_platform_hero.png 同一语言",
            "pipeline": "生图(纯白底) → tools/cutout_alpha.py 抠透明 → 网格单元校验 → 切图",
            "transparent_note": "<name>.png 为透明底（alpha 通道有效）；<name>_white.png 是白底原图，仅供追溯",
            "verification_note": ("本批无法目视复核（read_image 不可用），因此每张都给了像素级指标："
                                  "硬边率、边缘宽度、丢内容像素、以及 sheet 的逐格占用/重复检测。"
                                  "指标合格不等于好看，审美仍需人眼过一遍。"),
            "how_to_use": ("每个条目的 css 字段就是接入说明；sheet 类素材已额外切好单张放在 assets/ui/slices/。"),
        },
        "items": [],
    }

    for j in jobs:
        name = j["name"]
        raw = os.path.join(ROOT, j["out"])
        if not os.path.exists(raw):
            manifest["items"].append({
                "id": name, "file": None, "status": "未出",
                "reason": (gen.get(name, {}).get("error") or "raw 文件不存在"),
            })
            print("[跳过] %-26s 未生成" % name)
            continue

        w, h, rgb = C.read_png_pil(raw)
        bg, spread = C.corner_bg(w, h, rgb)
        rgba, st = C.cutout(w, h, rgb, bg_mode="corner", tol=None, band=4,
                            glow=True, lum_floor=12.0, feather=1, min_area=32)
        hard = st["hard_edge_ratio_after_feather"]

        # 白底原图 + 透明全尺寸
        white_out = os.path.join(UI, name + "_white.png")
        shutil.copyfile(raw, white_out)
        full_out = os.path.join(UI, name + "_full.png")
        C.write_png_rgba_pil(full_out, w, h, rgba)

        # 目标尺寸
        tw = j.get("downscale_to")
        if tw:
            th = int(round(h * (tw / float(w))))
            small = resize_rgba(w, h, rgba, tw, th)
            # 缩放会重新产生"一整格 0↔255"的硬跳变（双线性落点不保证正好压到 0/255），
            # 所以缩放后必须再羽化一次，才能守住"硬边率 = 0"这条验收线。
            sa = bytearray(tw * th)
            for i in range(tw * th):
                sa[i] = small[4 * i + 3]
            sa = C.feather_alpha(sa, tw, th, 1)
            for i in range(tw * th):
                small[4 * i + 3] = sa[i]
            main_out = os.path.join(UI, name + ".png")
            C.write_png_rgba_pil(main_out, tw, th, small)
            hard_small = C._hard_edge_ratio(sa, tw, th)
        else:
            main_out = os.path.join(UI, name + ".png")
            C.write_png_rgba_pil(main_out, w, h, rgba)
            tw, th, hard_small = w, h, hard

        item = {
            "id": name,
            "group": j.get("group"),
            "purpose": j.get("purpose") or j.get("note"),
            "file": os.path.relpath(main_out, ROOT).replace("\\", "/"),
            "file_white": os.path.relpath(white_out, ROOT).replace("\\", "/"),
            "file_full": os.path.relpath(full_out, ROOT).replace("\\", "/"),
            "size": [tw, th],
            "size_full": [w, h],
            "bytes": os.path.getsize(main_out),
            "transparent": True,
            "display_size_suggestion": j.get("display_size"),
            "css_usage": CSS_SHORT.get(name, ""),
            "quality": {"verdict": QUALITY.get(name, ("未评估", ""))[0],
                        "evidence": QUALITY.get(name, ("", ""))[1]},
            "status": "已出",
            "metrics": {
                "bg_color": [int(v) for v in bg],
                "bg_ring_p95": st["ring_p95"],
                "edge_width_px": st["alpha_edge_width_px"],
                "hard_edge_ratio_before": st["hard_edge_ratio_before_feather"],
                "hard_edge_ratio_after": hard,
                "hard_edge_ratio_after_downscale": hard_small,
                "lost_content_px": st["lost_content_px"],
                "alpha_area_px": st["alpha_area_px"],
                "bbox_alpha": st["bbox_alpha"],
                "bbox_src_content": st["bbox_src_content"],
                "rim_lum_minus_core": st["rim_lum_minus_core_mean"],
                "recomposite_mean_err": st["recomposite_mean_err"],
                "hard_edge_ok": hard == 0.0,
            },
            "source": {
                "model": gen.get(name, {}).get("model"),
                "seed": gen.get(name, {}).get("seed"),
                "size_requested": gen.get(name, {}).get("size"),
                "task_url": gen.get(name, {}).get("url"),
                "elapsed_s": gen.get(name, {}).get("elapsed_s"),
            },
        }

        # 网格校验 + 切图
        grid = j.get("grid")
        if grid:
            labels = j.get("cell_labels")
            slugs = j.get("cell_slugs")
            cells, gsum = verify_grid(w, h, rgb, bg, grid["cols"], grid["rows"], labels=labels, rgba=rgba)
            slice_list = []
            pre = j.get("slices_prebuilt")
            if pre:
                import struct as _struct
                for k, relp in enumerate(pre):
                    fp = os.path.join(ROOT, relp)
                    if not os.path.exists(fp):
                        continue
                    from PIL import Image as _I
                    with _I.open(fp) as _im:
                        _sz = list(_im.size)
                    slug = (slugs[k] if slugs and k < len(slugs) else "cell%02d" % k)
                    slice_list.append({
                        "name": (cells[k]["label"] if k < len(cells) else slug),
                        "slug": slug,
                        "file": relp,
                        "size": _sz,
                        "bytes": os.path.getsize(fp),
                        "note": "宽幅单图（等比保留，未方化）",
                    })
            for c in ([] if pre else cells):
                if not c["occupied"]:
                    continue
                cropped = crop_cell(w, h, rgba, c)
                if not cropped:
                    continue
                cw, chh, cimg = cropped
                slug = (slugs[c["index"]] if slugs and c["index"] < len(slugs)
                        else "cell%02d" % c["index"])
                sp = os.path.join(SLICES, "%s__%s.png" % (name, slug))
                C.write_png_rgba_pil(sp, cw, chh, cimg)
                slice_list.append({
                    "name": c["label"], "slug": slug,
                    "file": os.path.relpath(sp, ROOT).replace("\\", "/"),
                    "size": [cw, chh],
                    "bytes": os.path.getsize(sp),
                })
            item["grid"] = gsum
            item["grid"]["cells"] = cells
            item["slices"] = slice_list
            item["css"] = css_hint(j.get("css_kind"), name, [tw, th],
                                   grid["cols"], grid["rows"], slice_list)
        else:
            item["css"] = css_hint(j.get("css_kind") or "single", name, [tw, th])

        manifest["items"].append(item)
        print("[完成] %-26s %dx%d 硬边率=%.4f(缩放后 %.4f) 丢内容=%d%s"
              % (name, tw, th, hard, hard_small, st["lost_content_px"],
                 ("  网格 %d/%d 占用, 重复 %d 对"
                  % (item["grid"]["occupied_cells"], item["grid"]["expected_cells"],
                     item["grid"]["duplicate_count"])) if grid else ""))

    mp = os.path.join(UI, "_manifest_ui.json")
    with open(mp, "w", encoding="utf-8") as f:
        json.dump(manifest, f, ensure_ascii=False, indent=1)
    okn = sum(1 for i in manifest["items"] if i.get("status") == "已出")
    print("\n完成 %d/%d 项 → %s" % (okn, len(jobs), mp))
    # 自检：清单必须能被 json.load
    json.load(open(mp, encoding="utf-8"))
    print("manifest json.load 自检通过")
    return 0 if okn == len(jobs) else 1


if __name__ == "__main__":
    raise SystemExit(main())
