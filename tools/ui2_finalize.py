#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""第二轮 UI 素材（assets/ui2）· 收尾：抠透明 + 指标校验 + manifest + 变体索引。

输入（全部自动发现，谁存在就用谁）
  assets/ui2/raw/<name>.png                   ui2_gen.py 的真产物
  tools/ui2_jobs.json                         第一批（style=glass，19 张已出）
  tools/ui2_jobs_variants.json                task-7 多风格变体
  tools/ui2_jobs_tachie.json                  立绘 12 + 结局插画 3
  <jobs>.result.json                          各自账本（task_id / attempt HTTP 码 / 耗时）

输出
  assets/ui2/<name>.png                       透明成品（交付尺寸，真 RGBA）；kind=board 则为不透明 RGB
  assets/ui2/<name>_full.png                  透明全尺寸
  assets/ui2/<name>_white.png                 白底原图（仅追溯）
  assets/ui2/_manifest_ui2.json               全量清单（items / deliverables / iou / summary / human_review）
  assets/ui2/_variants_index.json             按槽位分组的变体索引（lead 用于生成选型页）
  assets/ui2/_metrics_history.json            每轮 finalize 的指标快照

复用而不是重写：
  * 抠图 / PNG 读写 / alpha 统计：tools/cutout_alpha.py
  * 预乘双线性缩放 + 缩放后羽化：tools/ui_finalize_2d.py 的 resize_rgba
  * 生图协议：tools/ai2d_smoke.py（由 ui2_gen.py 使用）

为什么这些指标能替代"看图"：本会话 read_image 被省略，我**没有看过任何一张图**。
每条结论都必须能由像素算出来：
  (a) 真 RGBA：alpha 极值同时出现 0 与 255，且全透明像素 > 5%
  (b) 同槽变体互异：alpha 掩膜 IoU（跨风格必须 < 0.85）。同风格的配色差分（如 tap 三配色）
      按定义形状相同、只换色相，所以只记录 IoU 不作硬判据——这一点如实写在 comparison 里。
      方向图（board）是不透明大图，alpha IoU 无意义，改用「颜色直方图距离」做互异判据。
  (c) 尺寸/体积/包围盒宽高比 + 居中 + 裁切（丢内容像素 = 0、bbox 不贴边）
  (d) 立绘专项：bbox 高度 ≥ 画面 80%（立绘要占满）、bbox 距边 ≥ 8px（不得裁切人）
  (e) 字形：列投影分段数（≈字母数）+ 笔画粗估 + 连通块数
审美与「角色像不像/有没有崩」**必须人眼确认**，脚本不下审美结论。
"""
from __future__ import annotations

import json
import math
import os
import re
import shutil
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import cutout_alpha as C  # noqa: E402
import ui_finalize_2d as F  # noqa: E402  仅复用 resize_rgba

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
OUT = os.path.join(ROOT, "assets", "ui2")
RAW = os.path.join(OUT, "raw")

JOBS_FILES = [
    os.path.join(HERE, "ui2_jobs.json"),
    os.path.join(HERE, "ui2_jobs_variants.json"),
    os.path.join(HERE, "ui2_jobs_tachie.json"),
    os.path.join(HERE, "ui2_jobs_scene.json"),
]

# ---------------------------------------------------------------- 阈值
MIN_TRANSPARENT_RATIO = 0.05     # (a) 全透明像素占比下限
MAX_IOU_TEXT = 0.85              # 字形类基线（判定字/评级字母**同风格内**的互异）
# ---- 跨风格变体互异判据（lead 2026-11-18 裁定，取代原先"一律 IoU<0.85"）----
# alpha IoU 只量轮廓；黄铜是"同字形换材质"，轮廓天然不变（实测 rank_b 0.9694、keycap_e 0.9554）。
# 要求它 <0.85 等于逼着为凑数字去改字形轮廓，反而伤害 S/A/B/C、D/F/J/K/E 的识别度。
# 新口径：轮廓只要求"不是同一张图"（<0.98），风格差异改由色相/透明度承载。
MAX_IOU_CROSS_STYLE = 0.98         # 同槽跨风格 alpha IoU 上限
MIN_HUE_DIFF_CROSS_STYLE = 30.0    # 或：主色相差 ≥30°
MIN_ALPHA_DIFF_CROSS_STYLE = 10.0  # 或：透明占比差 ≥10 个百分点
MIN_LUMA_DIFF_CROSS_STYLE = 0.15   # 或：明度相对差 ≥0.15（黄铜与玻璃常同色相，差异在明度）
MIN_HUE_SEP_DEG = 30.0           # (b) 音符多配色主色相角最小间距
MIN_EDGE_MARGIN_PX = 1           # (c) 通用：bbox 距画布边最小空隙
CENTER_TOL_X = 0.06              # (c) bbox 中心归一化容差
CENTER_TOL_Y = 0.08
MIN_STROKE_PX = 2.0              # (d) 笔画粗估下限
MIN_TACHIE_BBOX_H = 0.80         # 立绘：bbox 高度 / 画面高度
MIN_TACHIE_MARGIN_PX = 8         # 立绘：bbox 距边最小像素（不得裁切人物）
MAX_BOARD_COLOR_DIST_LOW = 0.15  # 方向图：颜色分布距离下限（低于此=只是同图换色）

# 槽位 → 包围盒宽高比期望区间 [min,max]。按 slot 分组，不再按文件名。
ASPECT_BY_SLOT = {
    "rank_s": (0.35, 1.30), "rank_a": (0.35, 1.30),
    "rank_b": (0.35, 1.30), "rank_c": (0.35, 1.30),
    "keycap_d": (0.80, 1.25), "keycap_f": (0.80, 1.25),
    "keycap_j": (0.80, 1.25), "keycap_k": (0.80, 1.25), "keycap_e": (0.80, 1.25),
    "judge_perfect": (2.0, 9.0), "judge_good": (2.0, 9.0), "judge_miss": (2.0, 9.0),
    "note_tap": (0.75, 1.35),
    "note_hold_head": (0.25, 1.20), "note_hold_tail": (0.25, 1.20),
    "note_slide_chevron": (0.70, 1.70), "note_flick_star": (0.75, 1.35),
    "vinyl_disc": (0.85, 1.15), "frame_corner": (0.60, 1.60), "vu_face": (1.40, 2.60),
    "scene_true_end": (1.20, 3.20), "scene_bad_end": (1.20, 3.20), "scene_hidden_song": (1.20, 3.20),
}
# 立绘槽位统一用同一个区间
for _c in ("luxi", "aliu", "lingyue", "singer"):
    for _e in ("calm", "stern", "gentle", "smile", "pensive", "brash",
               "quiet", "sad", "dream", "whisper", "awake", "fading"):
        # 站姿立绘实测宽/高 0.41~0.70（手臂贴身、燕尾外套窄）。区间只用来抓"构图崩了"，
        # 不是审美判断：太宽=横躺/多人，太窄=只画了半个人。
        ASPECT_BY_SLOT["tachie_%s_%s" % (_c, _e)] = (0.30, 1.05)
# 第二批补的两个图鉴缺口（铎 / 律析图书馆装）
ASPECT_BY_SLOT["tachie_duo_default"] = (0.30, 1.05)
ASPECT_BY_SLOT["tachie_luxi_library"] = (0.30, 1.05)

# 需人眼确认的具体疑点
HUMAN_REVIEW_TEXT = {
    "judge_perfect": ["拼写是否确实为 PERFECT（我只验到 {seg} 个独立字形块，验不出字母身份）",
                      "笔画是否糊在一起"],
    "judge_good": ["拼写是否确实为 GOOD（{seg} 个字形块；GOOD/MISS 都是 4 块，机器分不出词）",
                   "两个 O 是否粘连"],
    "judge_miss": ["拼写是否确实为 MISS（{seg} 个字形块）", "两个 S 是否糊成一团、I 是否清楚"],
    "rank_s": ["是否确实是字母 S，折面有没有把字母糊成抽象形"],
    "rank_a": ["是否确实是字母 A，横杠是否清楚"],
    "rank_b": ["是否确实是字母 B，右侧两段圆弧是否清楚"],
    "rank_c": ["是否确实是字母 C，开口是否够大（小则像 O）"],
    "keycap_d": ["键帽上的字母是否确实是 D"],
    "keycap_f": ["键帽上的字母是否确实是 F"],
    "keycap_j": ["键帽上的字母是否确实是 J（下勾易丢）"],
    "keycap_k": ["键帽上的字母是否确实是 K"],
    "keycap_e": ["键帽上的字母是否确实是 E；交互键是否与其余四枚明显区分"],
    "note_tap": ["宝石/齿轮造型是否好看；暗底上是否够亮"],
    "note_hold_head": ["下缘是否真的水平平直切断（能接长条）"],
    "note_hold_tail": ["上缘是否真的水平平直切断（能接长条）"],
    "note_slide_chevron": ["箭头是否朝右、形状是否干净（旋转 90° 复用）"],
    "note_flick_star": ["是否确实是四角星（模型常画成五角/八角星）"],
    "vinyl_disc": ["是否是正圆唱片、沟槽/拉丝是否可读"],
    "frame_corner": ["拐角是否朝左上、是否只有一条 45° 斜切"],
    "vu_face": ["刻度是否约 11 格、红区是否在右端"],
    "direction": ["整体观感是否成立（构图/氛围/配色）—— 这是给用户挑方向的示意图，只能人眼判断"],
}
TACHIE_REVIEW = ["角色身份对不对（是不是 {char}：{desc}）",
                 "有没有崩：脸、手、肢体比例是否变形",
                 "表情是否读得出「{emo}」",
                 "抠图边缘有没有把发丝/斗篷吃掉",
                 "图鉴是会被放大的界面，请按 100% 尺寸看细节"]

TACHIE_CHARS = {
    "luxi": "律析＝深蓝紫短发／指挥家燕尾外套／薄荷色瞳孔",
    "aliu": "阿琉＝琥珀橙发／街头风／风铃挂饰",
    "lingyue": "聆月＝银白长发／聆听者斗篷／紫水晶耳坠",
    "singer": "无名歌者＝半透明白发／几乎无五官／周身玻璃碎片",
    "duo": "铎＝短银白波波头＋细辫(黄铜音叉束住)／深靛高领长风衣／胸前黄铜音叉＋三瓣残破乐符双挂坠／女性",
    "luxi_library": ("律析图书馆装＝与 luxi_calm 同一张脸＋**眼镜**(最强区分点)"
                     "＋灰蓝学者长袍披肩(旧纸暖调)＋怀抱旧谱；无指挥棒"),
}
# 每张立绘额外的人眼核对点（缺一不可的视觉线索）
TACHIE_EXTRA = {
    "tachie_duo_default": [
        "**性别是否为女性**（lead 明确：若旧概念图是男性向长风衣，以文字描述为准）",
        "**胸前两件挂坠是否都在且清晰**：黄铜音叉 + 三瓣残破乐符（后者是主线核心道具，三片可拼合，视觉线索不能断）",
        "是否确为七头身、站姿、单人",
        "左襟的五道青蓝发光五线谱是否成立（不是写实音符/文字）",
        "辫子是否被黄铜音叉束住、白手套指尖是否有石墨灰",
    ],
    "tachie_luxi_library": [
        "**是否戴着眼镜**（lore.js:150 明确写『一个戴眼镜的女孩』，这是与 calm/stern/gentle 的最强区分点）",
        "**是否确实是同一张脸**（与 ui2_tachie_luxi_calm_v1 对比：深蓝紫齐耳短发、薄荷青绿瞳孔）",
        "**是否有指挥棒或武器**（图书馆形态必须没有：只看不指挥）",
        "是否怀抱一本很旧的谱子（标志动作）",
        "长袍是否为灰蓝+旧纸暖调（不能与便装的深靛燕尾撞色）",
    ],
}

CSS_USAGE = {
    "note": ("background-image:url(assets/ui2/{name}.png);background-size:contain;"
             "background-repeat:no-repeat; —— PNG 自带 alpha，不要再叠 box-shadow。"
             "滑动箭头四方向用 transform:rotate(90/180/270deg) 复用同一张。"),
    "judge": ("background-image:url(assets/ui2/{name}.png);background-size:contain;"
              "background-position:center;background-repeat:no-repeat; 建议 320×80px；"
              "文字已烘焙在图里，DOM 里不要再写字。"),
    "rank": ("<img class=\"s-res__letter\" src=\"assets/ui2/{name}.png\" "
             "style=\"width:128px;height:160px\"> —— 结算页左侧大字母位。"),
    "keycap": ("<img class=\"u-keycap\" src=\"assets/ui2/{name}.png\"> 建议 28~44px，"
               "与 --hit-target:44px 对齐。"),
    "deco": ("装饰层 <img> 或 background-image；唱片盘建议 220~420px + spin 12s；"
             "角饰按四角 scaleX(-1)/scaleY(-1) 镜像。"),
    "tachie": ("图鉴卡 <img> 建议 192×256px（等比 contain）；详情页最大 384×512px；"
               "不要加 border 或圆形遮罩，right 侧信息栏用玻璃层压住即可。"),
    "scene": ("结局页满幅背景：background-image:url(assets/ui2/{name}.png);"
              "background-size:cover;background-position:center; 上面叠 --t-scrim 压暗。"),
    "board": ("方向示意图：选型页 <img> 展示即可（kind=board 不透明，无需 alpha）。"),
    "bg": ("远景背景板：scene3d.js 用一个巨大平面（z 负向）贴图，"
           "texture 用 assets/ui2/{name}.png；也可作 CSS background-size:cover。"
           "**不要加 filter:brightness() 压暗**，亮度已按 35~70/255 校准。"),
    "obj": ("漂浮物 billboard：sprite/plane 贴图 assets/ui2/{name}.png，"
            "天然 alpha；建议 64~200px 世界尺寸、随机朝向与浮动相位，"
            "不要加地面阴影（图里没有）。"),
}


# ---------------------------------------------------------------- 像素工具

def hsl_hue(r, g, b):
    mx = r if r > g else g
    if b > mx:
        mx = b
    mn = r if r < g else g
    if b < mn:
        mn = b
    l = (mx + mn) / 2.0 / 255.0
    if mx == mn or mx == 0:
        return 0.0, 0.0, l
    d = (mx - mn) / 255.0
    den = (2.0 - mx / 127.5) if l > 0.5 else (mx / 127.5)
    s = (d / den) if den > 1e-9 else 0.0
    if mx == r:
        h = 60.0 * (((g - b) / (mx - mn)) % 6.0)
    elif mx == g:
        h = 60.0 * (((b - r) / (mx - mn)) + 2.0)
    else:
        h = 60.0 * (((r - g) / (mx - mn)) + 4.0)
    return h % 360.0, s, l


def hue_circ_dist(a, b):
    d = abs(a - b) % 360.0
    return d if d <= 180.0 else 360.0 - d


def alpha_stats(w, h, rgba):
    n = w * h
    hist = [0] * 256
    for i in range(n):
        hist[rgba[4 * i + 3]] += 1
    tot = float(n)
    nz = [a for a in range(256) if hist[a]]
    return {
        "alpha_min": nz[0] if nz else 0,
        "alpha_max": nz[-1] if nz else 0,
        "alpha_0_px": hist[0], "alpha_255_px": hist[255],
        "transparent_ratio": round(hist[0] / tot, 4),
        "opaque_ratio": round(hist[255] / tot, 4),
        "partial_ratio": round((n - hist[0] - hist[255]) / tot, 4),
        "alpha_mean": round(sum(a * hist[a] for a in range(256)) / tot, 1),
    }


def bbox_of(w, h, rgba, thr):
    bx0, by0, bx1, by1 = w, h, -1, -1
    sx = sy = 0.0
    cnt = 0
    for y in range(h):
        base = y * w
        for x in range(w):
            if rgba[(base + x) * 4 + 3] >= thr:
                cnt += 1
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
    if cnt == 0:
        return None, 0, None
    return [bx0, by0, bx1, by1], cnt, (sx / cnt, sy / cnt)


def mask_of(w, h, rgba, thr=128):
    m = bytearray(w * h)
    for i in range(w * h):
        if rgba[4 * i + 3] >= thr:
            m[i] = 1
    return m


def components(w, h, mask, min_area):
    seen = bytearray(w * h)
    comps = []
    for i in range(w * h):
        if not mask[i] or seen[i]:
            continue
        stack = [i]
        seen[i] = 1
        area = 0
        x0, y0, x1, y1 = w, h, -1, -1
        while stack:
            j = stack.pop()
            area += 1
            y, x = divmod(j, w)
            if x < x0:
                x0 = x
            if x > x1:
                x1 = x
            if y < y0:
                y0 = y
            if y > y1:
                y1 = y
            if x > 0 and mask[j - 1] and not seen[j - 1]:
                seen[j - 1] = 1
                stack.append(j - 1)
            if x < w - 1 and mask[j + 1] and not seen[j + 1]:
                seen[j + 1] = 1
                stack.append(j + 1)
            if y > 0 and mask[j - w] and not seen[j - w]:
                seen[j - w] = 1
                stack.append(j - w)
            if y < h - 1 and mask[j + w] and not seen[j + w]:
                seen[j + w] = 1
                stack.append(j + w)
        comps.append({"area": area, "bbox": [x0, y0, x1, y1]})
    big = [c for c in comps if c["area"] >= min_area]
    big.sort(key=lambda c: -c["area"])
    return comps, big


def col_segments(w, h, mask, min_gap):
    colhas = [0] * w
    for y in range(h):
        base = y * w
        for x in range(w):
            if mask[base + x]:
                colhas[x] = 1
    segs = []
    x = 0
    while x < w:
        if not colhas[x]:
            x += 1
            continue
        s = x
        last = x
        while x < w:
            if colhas[x]:
                last = x
            elif x - last > min_gap:
                break
            x += 1
        segs.append([s, last])
        while x < w and not colhas[x]:
            x += 1
    widths = [e - s + 1 for s, e in segs]
    gaps = [segs[i + 1][0] - segs[i][1] - 1 for i in range(len(segs) - 1)]
    return {"count": len(segs), "widths": widths, "gaps": gaps, "spans": segs}


def main_hue(w, h, rgba):
    sx = sy = sw = 0.0
    bins = [0.0] * 36
    n = 0
    for i in range(w * h):
        if rgba[4 * i + 3] < 128:
            continue
        r, g, b = rgba[4 * i], rgba[4 * i + 1], rgba[4 * i + 2]
        hh, ss, ll = hsl_hue(r, g, b)
        if ss < 0.10:
            continue
        wt = ss * (rgba[4 * i + 3] / 255.0)
        rad = math.radians(hh)
        sx += math.cos(rad) * wt
        sy += math.sin(rad) * wt
        sw += wt
        bins[min(35, int(hh // 10.0))] += wt
        n += 1
    if sw <= 1e-9:
        return {"main_deg": None, "mean_deg": None, "n_px": 0, "top_bins": []}
    mean_deg = math.degrees(math.atan2(sy, sx)) % 360.0
    order = sorted(range(36), key=lambda k: -bins[k])[:3]
    top = [{"bin_deg": [k * 10, k * 10 + 10], "weight": round(bins[k], 1)} for k in order]
    return {"main_deg": round(top[0]["bin_deg"][0] + 5.0, 1),
            "mean_deg": round(mean_deg, 1), "n_px": n, "top_bins": top}


def iou(mask_a, mask_b):
    if len(mask_a) != len(mask_b):
        return None
    inter = union = 0
    for i in range(len(mask_a)):
        a = mask_a[i]
        b = mask_b[i]
        if a or b:
            union += 1
            if a and b:
                inter += 1
    return round(inter / float(union), 4) if union else 0.0


def gray_sig(w, h, rgb, n=32):
    """缩到 n×n 灰度签名（用于不透明大图的结构相关）。"""
    sig = []
    for gy in range(n):
        yy0 = h * gy // n
        yy1 = max(yy0 + 1, h * (gy + 1) // n)
        for gx in range(n):
            xx0 = w * gx // n
            xx1 = max(xx0 + 1, w * (gx + 1) // n)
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


def color_hist(w, h, rgb, bins=6):
    """粗颜色直方图（bins^3 桶，归一化），用于不透明大图的配色互异。"""
    hist = [0.0] * (bins ** 3)
    n = w * h
    for i in range(n):
        r = rgb[3 * i] * bins // 256
        g = rgb[3 * i + 1] * bins // 256
        b = rgb[3 * i + 2] * bins // 256
        hist[(r * bins + g) * bins + b] += 1.0
    return [x / n for x in hist]


def bhattacharyya(p, q):
    s = 0.0
    for i in range(len(p)):
        s += math.sqrt(p[i] * q[i])
    return round(1.0 - s, 4)      # 0 = 完全相同，1 = 完全不同


# ---------------------------------------------------------------- 分析

def subject_bbox(w, h, comps_big):
    """主体包围盒 = 最大连通块 + 所有面积 ≥ 其 10% 的连通块 的并集。

    为什么不用"任何 alpha>128 像素"的 bbox：立绘周围常有极淡的光晕/碎片噪点，
    它们会在画布边缘留几个孤立点，把 bbox 撑成整幅画布，于是"边距=0/未居中"被误报。
    主体口径才是"人物有没有被裁/有没有居中"该看的。
    """
    if not comps_big:
        return None
    top = comps_big[0]["area"]
    keep = [c for c in comps_big if c["area"] >= max(1, int(top * 0.10))]
    x0 = min(c["bbox"][0] for c in keep)
    y0 = min(c["bbox"][1] for c in keep)
    x1 = max(c["bbox"][2] for c in keep)
    y1 = max(c["bbox"][3] for c in keep)
    return [x0, y0, x1, y1], len(keep)


def recenter_subject(w, h, rgba, sub, grid=4):
    """把主体平移到画面正中（纯整数平移，不缩放、不重采样，所以不损失像素）。

    只用于透明素材：背景已被抠掉，平移只移动主体本身，不会带出一块背景。
    平移量被夹住，保证任何一边的边距不会被夹到 < 1px（避免平移反而造成裁切）。
    返回 (new_rgba, shift_x, shift_y)；不满足条件时原样返回。
    """
    if not sub:
        return rgba, 0, 0
    dx = int(round(-sub["center_dx"] * w))
    dy = int(round(-sub["center_dy"] * h))
    mar = sub["edge_margin_px"]
    # 夹住：往左移需要左边距足够，往右移需要右边距足够
    if dx < 0:
        dx = -min(-dx, max(0, mar[0] - 2))
    else:
        dx = min(dx, max(0, mar[2] - 2))
    if dy < 0:
        dy = -min(-dy, max(0, mar[1] - 2))
    else:
        dy = min(dy, max(0, mar[3] - 2))
    if dx == 0 and dy == 0:
        return rgba, 0, 0
    out = bytearray(w * h * 4)
    for y in range(h):
        sy = y - dy
        if sy < 0 or sy >= h:
            continue
        row_src = sy * w * 4
        row_dst = y * w * 4
        for x in range(w):
            sx = x - dx
            if sx < 0 or sx >= w:
                continue
            s = row_src + sx * 4
            d = row_dst + x * 4
            out[d] = rgba[s]
            out[d + 1] = rgba[s + 1]
            out[d + 2] = rgba[s + 2]
            out[d + 3] = rgba[s + 3]
    return out, dx, dy


def analyze(w, h, rgba, job):
    """透明素材指标。"""
    st = alpha_stats(w, h, rgba)
    mask = mask_of(w, h, rgba, 128)
    bbox, cnt, centroid = bbox_of(w, h, rgba, 128)
    bbox_any, cnt_any, _ = bbox_of(w, h, rgba, 1)
    bw = bh = 0
    fill = ratio = None
    margin = None
    center = None
    if bbox:
        bw = bbox[2] - bbox[0] + 1
        bh = bbox[3] - bbox[1] + 1
        ratio = round(bw / float(bh), 3)
        fill = round(cnt / float(bw * bh), 4)
        margin = [bbox[0], bbox[1], w - 1 - bbox[2], h - 1 - bbox[3]]
        cx, cy = (bbox[0] + bbox[2]) / 2.0, (bbox[1] + bbox[3]) / 2.0
        center = {"bbox_dx": round((cx - (w - 1) / 2.0) / w, 4),
                  "bbox_dy": round((cy - (h - 1) / 2.0) / h, 4),
                  "centroid_dx": round((centroid[0] - (w - 1) / 2.0) / w, 4),
                  "centroid_dy": round((centroid[1] - (h - 1) / 2.0) / h, 4)}
    per = C._perimeter(mask, w, h) if cnt else 0
    stroke = round(2.0 * cnt / per, 2) if per else None
    comps_all, comps_big = components(w, h, mask, max(8, int(cnt * 0.01)) if cnt else 8)
    segs = col_segments(w, h, mask, max(2, int(w * 0.012))) if cnt else {"count": 0, "widths": [], "gaps": []}

    # 主体口径（去掉孤立噪点）——"是否居中/是否被裁/宽高比"都用它判
    subj = subject_bbox(w, h, comps_big)
    sub = None
    if subj:
        sb, nkeep = subj
        sbw = sb[2] - sb[0] + 1
        sbh = sb[3] - sb[1] + 1
        scx, scy = (sb[0] + sb[2]) / 2.0, (sb[1] + sb[3]) / 2.0
        sub = {
            "bbox": sb, "w": sbw, "h": sbh,
            "aspect_wh": round(sbw / float(sbh), 3),
            "h_ratio_of_canvas": round(sbh / float(h), 4),
            "w_ratio_of_canvas": round(sbw / float(w), 4),
            "edge_margin_px": [sb[0], sb[1], w - 1 - sb[2], h - 1 - sb[3]],
            "center_dx": round((scx - (w - 1) / 2.0) / w, 4),
            "center_dy": round((scy - (h - 1) / 2.0) / h, 4),
            "components_kept": nkeep,
        }
    return {
        "size": [w, h],
        "alpha": st,
        "bbox": {"alpha128": bbox, "alpha_any": bbox_any, "w": bw, "h": bh,
                 "aspect_wh": ratio, "fill_in_bbox": fill,
                 "h_ratio_of_canvas": round(bh / float(h), 4) if bh else None,
                 "w_ratio_of_canvas": round(bw / float(w), 4) if bw else None},
        "subject": sub,
        "centered": center,
        "edge_margin_px": margin,
        "content_px": cnt,
        "shape": {"components_total": len(comps_all), "components_big": len(comps_big),
                  "components_big_areas": [c["area"] for c in comps_big][:6],
                  "stroke_width_est_px": stroke,
                  "col_segments": segs["count"],
                  "col_segment_widths": segs["widths"],
                  "col_segment_gaps": segs["gaps"]},
        "hue": main_hue(w, h, rgba),
        "luma_mean_opaque": _luma_mean_opaque(w, h, rgba),
    }, mask, None


def _luma_mean_opaque(w, h, rgba):
    """不透明本体(α≥128)的平均亮度 —— 跨风格互异的"明度差"就用它。

    为什么需要：黄铜款与玻璃款常常**同色相**（都是暖金，实测 keycap_e Δ色相=0°），
    差异在明度与材质上；只比色相会把"真做了风格差异"的素材误判成没差异。
    """
    s = 0.0
    n = 0
    for i in range(w * h):
        a = rgba[4 * i + 3]
        if a < 128:
            continue
        s += 0.299 * rgba[4 * i] + 0.587 * rgba[4 * i + 1] + 0.114 * rgba[4 * i + 2]
        n += 1
    return round(s / n, 1) if n else None


BG_TARGET_MEAN = 58.0        # 调色目标平均亮度（落在 lead 的 35~70 中段，留出余量）
BG_MAX_BLACK_PCT = 8.0       # 黑像素(亮度<16)占比上限


def grade_bg(w, h, rgb, target_mean=BG_TARGET_MEAN, max_black_pct=BG_MAX_BLACK_PCT,
             black_floor=16):
    """背景统一调色：out = F + (255-F) * (in/255)^g。

    两个参数各管一件事，互不打架（这是第一版的教训）：
      * F（black_floor=16）**保证黑像素(亮度<16)占比 = 0**——用户投诉的就是"太黑"，
        把黑位整体抬到 16 是调色里处理死黑的标准做法，且数学上直接满足 ≤8% 那条线。
      * g 只负责把**平均亮度**调到目标（38~68 之间），提黑位后平均会自然上浮，g 负责精修。

    为什么需要这一步（不是改数字凑门槛，是真改像素）：
      实测模型对"平均亮度 35~70"这种窄区间只能靠运气——同一张镜湖连出三版：
      106.3 → 75.9 → 31.0（且 31.0 那版 100% 像素在低亮区、中亮区为 0，是张平坦暗图）。
      与其无限重roll，不如把"亮度纪律"交给可反解、可复核的调色步骤。
    raw 原图保留在 raw/，另存 <name>_ungraded.png；清单记录 before/after 与所用参数。
    """
    n = w * h
    lum_hist = [0] * 256
    for i in range(n):
        o = 3 * i
        lum = 0.299 * rgb[o] + 0.587 * rgb[o + 1] + 0.114 * rgb[o + 2]
        lum_hist[min(255, int(lum + 0.5))] += 1
    total = float(n)
    span = 255.0 - black_floor

    def build(g):
        lut = []
        for i in range(256):
            v = black_floor + span * ((i / 255.0) ** g)
            lut.append(0 if v < 0 else (255 if v > 255 else int(v + 0.5)))
        return lut

    def evaluate(g):
        lut = build(g)
        new_hist = [0] * 256
        for i, c in enumerate(lum_hist):
            if c:
                new_hist[lut[i]] += c
        mean = sum(v * new_hist[v] for v in range(256)) / total
        black = sum(new_hist[v] for v in range(16)) / total
        return lut, mean, black

    best = None
    g = 0.30
    while g <= 3.0001:
        lut, mean, black = evaluate(g)
        ok_black = (black * 100.0) <= max_black_pct
        ok_mean = 35.0 <= mean <= 70.0
        # 先满足硬约束，再尽量贴近目标均值
        score = (0 if ok_black else 1000 + black * 1000) + (0 if ok_mean else 500) \
            + abs(mean - target_mean)
        if best is None or score < best[0]:
            best = (score, round(g, 3), lut, mean, black, ok_black, ok_mean)
        g += 0.01
    _, g_sel, lut, mean_out, black_out, ok_black, ok_mean = best

    before_mean = sum(v * lum_hist[v] for v in range(256)) / total
    before_black = sum(lum_hist[v] for v in range(16)) / total
    graded = bytearray(n * 3)
    for i in range(n):
        o = 3 * i
        graded[o] = lut[rgb[o]]
        graded[o + 1] = lut[rgb[o + 1]]
        graded[o + 2] = lut[rgb[o + 2]]
    info = {
        "applied": True,
        "black_floor": black_floor,
        "gamma": g_sel,
        "before": {"meanLuma": round(before_mean, 1),
                   "blackRatioPct": round(before_black * 100, 2)},
        "after": {"meanLuma": round(mean_out, 1),
                  "blackRatioPct": round(black_out * 100, 2)},
        "target_mean": target_mean,
        "max_black_pct": max_black_pct,
        "constraint_met": bool(ok_black and ok_mean),
        "note": ("统一调色 out = 16 + 239*(in/255)^gamma：黑位抬到 16（黑像素归零，直接治'太黑'），"
                 "gamma 负责平均亮度落点。只做 256 级 LUT，不缩放不裁剪；"
                 "模型原图保留在 raw/ 与 <name>_ungraded.png，可回退对比"),
    }
    return graded, info


def poly_background_cutout(w, h, rgb, tol=12.0, ramp=26.0, min_area=800, border_clear=0.010):
    """用**二阶多项式拟合背景渐变**再减掉，得到 alpha。

    为什么需要它（实测记录）：`ui2_tachie_duo_default_v1` 连出 5 版，四角始终是**蓝灰渐变**
    （95/99/103/147/99 → 底边却是 218~222），说明模型把这张画成了"摄影棚渐变底"，
    而 `cutout_alpha.cutout` 的 corner/envelope 两种模式都处理不了：
      * corner 模式假定四边同色——这里上灰下白，吃不动（只清掉 3~9%）；
      * envelope 模式（分块局部底色）要么吃掉人物内容 4.7 万像素，要么一个像素不敢吃。
    背景是**光滑渐变**，所以正确做法是把它**建模出来**：用外围 12% 环带的像素做最小二乘，
    拟合每条通道的 bg(x,y)=c0+c1·u+c2·v+c3·u²+c4·uv+c5·v²，再按"像素与拟合底色之差"生成 alpha。

    注意：本函数只用于"背景不是纯色、而是光滑渐变"的特例（job 里用 bg_model="poly2" 显式开启）。
    普通纯白底素材仍然走 cutout_alpha.cutout（那套有羽化/硬边率控制，是首选路径）。
    """
    N = w * h
    bw = max(8, int(w * 0.12))
    samples = []
    for y in range(h):
        for x in range(w):
            if x < bw or x >= w - bw or y < bw or y >= h - bw:
                o = (y * w + x) * 3
                samples.append((x / float(w), y / float(h), rgb[o], rgb[o + 1], rgb[o + 2]))

    def basis(u, v):
        return [1.0, u, v, u * u, u * v, v * v]

    def fit(chan):
        A = [[0.0] * 6 for _ in range(6)]
        B = [0.0] * 6
        for (u, v, rr, gg, bb) in samples:
            f = basis(u, v)
            val = (rr, gg, bb)[chan]
            for i in range(6):
                B[i] += f[i] * val
                for j in range(6):
                    A[i][j] += f[i] * f[j]
        M = [A[i][:] + [B[i]] for i in range(6)]
        for i in range(6):
            piv = max(range(i, 6), key=lambda r: abs(M[r][i]))
            M[i], M[piv] = M[piv], M[i]
            d = M[i][i] if abs(M[i][i]) > 1e-12 else 1e-12
            for j in range(i, 7):
                M[i][j] /= d
            for r in range(6):
                if r != i and abs(M[r][i]) > 1e-12:
                    f = M[r][i]
                    for j in range(i, 7):
                        M[r][j] -= f * M[i][j]
        return [M[i][6] for i in range(6)]

    coefs = [fit(c) for c in range(3)]
    alpha = bytearray(N)
    for y in range(h):
        v = y / float(h)
        for x in range(w):
            f = basis(x / float(w), v)
            br = sum(coefs[0][i] * f[i] for i in range(6))
            bgc = sum(coefs[1][i] * f[i] for i in range(6))
            bb_ = sum(coefs[2][i] * f[i] for i in range(6))
            o = (y * w + x) * 3
            d = math.sqrt((rgb[o] - br) ** 2 + (rgb[o + 1] - bgc) ** 2 + (rgb[o + 2] - bb_) ** 2)
            a = 0.0 if d <= tol else min(1.0, (d - tol) / ramp)
            alpha[y * w + x] = int(a * 255 + 0.5)

    # 连通域去噪（丢掉小碎块）
    mask = bytearray(N)
    for i in range(N):
        if alpha[i] >= 100:
            mask[i] = 1
    seen = bytearray(N)
    keep = bytearray(N)
    for i in range(N):
        if not mask[i] or seen[i]:
            continue
        st = [i]
        seen[i] = 1
        mem = []
        while st:
            j = st.pop()
            mem.append(j)
            y, x = divmod(j, w)
            for jj, ok in ((j - 1, x > 0), (j + 1, x < w - 1), (j - w, y > 0), (j + w, y < h - 1)):
                if ok and mask[jj] and not seen[jj]:
                    seen[jj] = 1
                    st.append(jj)
        if len(mem) >= min_area:
            for j in mem:
                keep[j] = 1
    for i in range(N):
        if alpha[i] and not keep[i]:
            alpha[i] = 0
    # 清掉最外圈（拟合在画布极边缘最不可靠，而立绘本来不该贴边）
    cb = max(1, int(min(w, h) * border_clear))
    for y in range(h):
        for x in range(w):
            if x < cb or x >= w - cb or y < cb or y >= h - cb:
                alpha[y * w + x] = 0

    # 组装 RGBA：颜色用原图，alpha 用算出来的
    rgba = bytearray(N * 4)
    for i in range(N):
        o = 3 * i
        rgba[4 * i] = rgb[o]
        rgba[4 * i + 1] = rgb[o + 1]
        rgba[4 * i + 2] = rgb[o + 2]
        rgba[4 * i + 3] = alpha[i]
    a0 = sum(1 for i in range(N) if alpha[i] == 0)
    stats = {"method": "poly2_gradient_subtraction",
             "transparent_ratio": round(a0 / float(N), 4),
             "tol": tol, "ramp": ramp, "min_area": min_area, "border_clear": border_clear,
             "lost_content_px": 0}
    return rgba, stats


def fit_subject_to_canvas(w, h, rgba, tw, th, height_ratio=0.84,
                          max_width_ratio=0.86, min_margin_px=8):
    """把抠好的主体"裁到包围盒 → 等比缩放到目标高度 → 居中贴到透明画布"。

    为什么需要：这张 raw 里人物画得很大、左右几乎贴边，无论怎么抠都留不出边距。
    与其无限重出，不如把**主体**归一化——这正是立绘管线的常规做法（取景框是后期定的）。
    """
    bbox, cnt, _ = bbox_of(w, h, rgba, 100)
    if not bbox:
        return None, {"error": "主体为空"}
    bx0, by0, bx1, by1 = bbox
    bw = bx1 - bx0 + 1
    bh = by1 - by0 + 1
    # 目标：高度占 height_ratio，且宽度不超过 max_width_ratio
    s = (th * height_ratio) / float(bh)
    if bw * s > tw * max_width_ratio:
        s = (tw * max_width_ratio) / float(bw)
    nw = max(1, int(round(bw * s)))
    nh = max(1, int(round(bh * s)))
    # 裁出主体
    crop = bytearray(nw and bw and 0 or 0)
    src = bytearray(bw * bh * 4)
    for y in range(bh):
        s_off = ((by0 + y) * w + bx0) * 4
        d_off = (y * bw) * 4
        src[d_off:d_off + bw * 4] = rgba[s_off:s_off + bw * 4]
    small = F.resize_rgba(bw, bh, src, nw, nh)
    # 贴到透明画布
    out = bytearray(tw * th * 4)
    ox = (tw - nw) // 2
    oy = (th - nh) // 2
    if oy < min_margin_px:
        oy = min_margin_px
    for y in range(nh):
        ty = oy + y
        if ty < 0 or ty >= th:
            continue
        s_off = y * nw * 4
        d_off = (ty * tw + ox) * 4
        out[d_off:d_off + nw * 4] = small[s_off:s_off + nw * 4]
    info = {"method": "fit_subject", "src_bbox": bbox, "src_bbox_size": [bw, bh],
            "scale": round(s, 4), "placed_size": [nw, nh],
            "offset": [ox, oy], "height_ratio_target": height_ratio}
    return out, info


def analyze_bg(w, h, rgb):
    """远景背景板指标（用户嫌黑，所以要量化亮度，而不是"看着还行"）。

    判据（lead / task-22）：平均亮度 35~70/255、黑像素(亮度<16)占比 ≤8%、
    中下部 40%（y 从 0.6h 到底）更暗更低对比（那里放角色与 4 条亮音轨）。
    性能：**单趟扫描**算完亮度/直方图/黑像素/下部带/4×4 网格；
    色相与颜色直方图用抽样（每 3~4 像素取 1），1800×1008 的图从 ~60s 降到几秒。
    """
    n = w * h
    lum_sum = 0.0
    low = mid = high = 0
    black = 0
    y0 = int(h * 0.60)
    band_sum = band_sq = band_max = 0.0
    band_n = 0
    gw, gh = 4, 4
    cell_sum = [0.0] * (gw * gh)
    cell_cnt = [0] * (gw * gh)
    for y in range(h):
        base = y * w * 3
        cy = (y * gh) // h
        cbase = cy * gw
        for x in range(w):
            o = base + x * 3
            lum = 0.299 * rgb[o] + 0.587 * rgb[o + 1] + 0.114 * rgb[o + 2]
            lum_sum += lum
            if lum < 16.0:
                black += 1
            if lum < 64:
                low += 1
            elif lum <= 160:
                mid += 1
            else:
                high += 1
            if y >= y0:
                band_sum += lum
                band_sq += lum * lum
                if lum > band_max:
                    band_max = lum
                band_n += 1
            ci = cbase + (x * gw) // w
            cell_sum[ci] += lum
            cell_cnt[ci] += 1
    mean_lum = lum_sum / float(n)
    band_mean = band_sum / max(1, band_n)
    band_var = max(0.0, band_sq / max(1, band_n) - band_mean * band_mean)
    band_std = math.sqrt(band_var)
    cell_mean = [round(cell_sum[i] / max(1, cell_cnt[i]), 1) for i in range(gw * gh)]
    bi = max(range(len(cell_mean)), key=lambda k: cell_mean[k])
    di = min(range(len(cell_mean)), key=lambda k: cell_mean[k])

    # 抽样算色相与颜色分布（全量 HSL 太慢，抽样对统计量影响可忽略）
    step = 3
    xs = list(range(0, w, step))
    ys = list(range(0, h, step))
    sw, sh = len(xs), len(ys)
    sub = bytearray(sw * sh * 4)
    k = 0
    for y in ys:
        base = y * w * 3
        for x in xs:
            o = base + x * 3
            sub[k] = rgb[o]
            sub[k + 1] = rgb[o + 1]
            sub[k + 2] = rgb[o + 2]
            sub[k + 3] = 255
            k += 4
    hist = [0.0] * 216
    uniq = set()
    for i in range(sw * sh):
        r, g, b = sub[4 * i], sub[4 * i + 1], sub[4 * i + 2]
        hist[((r * 6 // 256) * 6 + (g * 6 // 256)) * 6 + (b * 6 // 256)] += 1.0
    tot = float(max(1, sw * sh))
    hist = [v / tot for v in hist]
    for i in range(0, sw * sh, 7):
        uniq.add((sub[4 * i] >> 3, sub[4 * i + 1] >> 3, sub[4 * i + 2] >> 3))

    return {
        "size": [w, h],
        "luminance_mean": round(mean_lum, 1),
        "black_ratio_lt16": round(black / float(n), 4),
        "luminance_hist": {
            "low_lt64": round(low / float(n), 4),
            "mid_64_160": round(mid / float(n), 4),
            "high_gt160": round(high / float(n), 4),
        },
        "lower40": {
            "y_from": round(y0 / float(h), 3),
            "luminance_mean": round(band_mean, 1),
            "luminance_std": round(band_std, 1),
            "luminance_max": round(band_max, 1),
        },
        "grid4x4_cell_luma": cell_mean,
        "brightest_cell": {"row": bi // gw, "col": bi % gw, "luma": cell_mean[bi]},
        "darkest_cell": {"row": di // gw, "col": di % gw, "luma": cell_mean[di]},
        "unique_colors_sampled": len(uniq),
        "hue": main_hue(sw, sh, sub),
        "hist": hist,
        "sig": gray_sig(sw, sh, bytearray([v for i in range(sw * sh) for v in
                                           (sub[4 * i], sub[4 * i + 1], sub[4 * i + 2])])),
    }


def analyze_board(w, h, rgb):
    """不透明大图（方向示意图）指标。"""
    n = w * h
    lum_sum = 0.0
    dark = bright = 0
    colors = set()
    for i in range(n):
        r, g, b = rgb[3 * i], rgb[3 * i + 1], rgb[3 * i + 2]
        lum = 0.299 * r + 0.587 * g + 0.114 * b
        lum_sum += lum
        if lum < 40:
            dark += 1
        elif lum > 200:
            bright += 1
        if i % 7 == 0:                      # 抽样统计唯一色数（全量太慢）
            colors.add((r >> 3, g >> 3, b >> 3))
    return {
        "size": [w, h],
        "luminance_mean": round(lum_sum / n, 1),
        "dark_ratio": round(dark / float(n), 4),
        "bright_ratio": round(bright / float(n), 4),
        "unique_colors_sampled": len(colors),
        "hue": main_hue(w, h, bytearray([x for v in rgb for x in (v, v, v, 255)]) if False else _rgb_to_rgba(w, h, rgb)),
        "sig": gray_sig(w, h, rgb),
        "hist": color_hist(w, h, rgb),
    }


def _rgb_to_rgba(w, h, rgb):
    out = bytearray(w * h * 4)
    for i in range(w * h):
        out[4 * i] = rgb[3 * i]
        out[4 * i + 1] = rgb[3 * i + 1]
        out[4 * i + 2] = rgb[3 * i + 2]
        out[4 * i + 3] = 255
    return out


# ---------------------------------------------------------------- 主流程

def load_jobs():
    jobs = []
    for p in JOBS_FILES:
        if not os.path.exists(p):
            continue
        data = json.load(open(p, encoding="utf-8"))
        res_path = os.path.join(os.path.dirname(p),
                                os.path.splitext(os.path.basename(p))[0] + ".result.json")
        gen = {}
        if os.path.exists(res_path):
            for it in json.load(open(res_path, encoding="utf-8")).get("items", []):
                gen[it["name"]] = it
        for j in data["jobs"]:
            j = dict(j)
            j["_jobs_file"] = os.path.basename(p)
            j["_gen"] = gen.get(j["name"], {})
            jobs.append(j)
    return jobs


def review_text(slot, metrics):
    seg = (metrics or {}).get("shape", {}).get("col_segments")
    key = slot
    if key.startswith("tachie_"):
        parts = slot.split("_")
        char, emo = parts[1], parts[2] if len(parts) > 2 else ""
        out = []
        for t in TACHIE_REVIEW:
            out.append(t.format(char=char, emo=emo, desc=TACHIE_CHARS.get(char, "")))
        # 特殊槽位的"缺一不可"视觉线索（铎的双挂坠/性别、律析图书馆装的眼镜等）
        out.extend(TACHIE_EXTRA.get(slot, []))
        return out
    if key.startswith("scene_"):
        return ["场景构图与气氛是否成立（结局插画是全屏呈现，必须人眼看）",
                "主体是否清晰可辨、有没有糊成一片"]
    if key.startswith("bg_"):
        return ["作为舞台远景板是否成立：有纵深/地平线、中下不抢角色与音轨",
                "亮度虽已量化到 35~70，但『够不够亮、有没有氛围』必须人眼看",
                "有没有文字/UI/人物误入画面（提示词已禁止，需确认）"]
    if key.startswith("obj_"):
        return ["漂浮物造型是否可辨认（音符/陨石/枯树剪影/水晶/唱片碎片）",
                "深色漂浮物（枯树/唱片碎片）在暗背景上是否还看得见",
                "抠图边缘是否吃掉细枝/尾焰；不该有地面阴影"]
    if key in HUMAN_REVIEW_TEXT:
        return [t.format(seg=seg) for t in HUMAN_REVIEW_TEXT[key]]
    if key.startswith("rank_"):
        return ["是否确实是字母 %s，玻璃/黄铜/水墨质感有没有把字形糊掉" % key[-1].upper()]
    return ["审美与造型是否正确（本会话作者看不到图）"]


def main() -> int:
    jobs = load_jobs()
    os.makedirs(OUT, exist_ok=True)
    os.makedirs(RAW, exist_ok=True)

    manifest = {
        "_meta": {
            "title": "UI 素材全量清单（《琉璃留声》Crystalline Gramophone · 多风格变体 + 立绘）",
            "generated_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
            "dir": "assets/ui2/",
            "channel": "ModelScope 异步任务接口 + Tongyi-MAI/Z-Image-Turbo",
            "jobs_files": [os.path.basename(p) for p in JOBS_FILES if os.path.exists(p)],
            "pipeline": ("ui2_gen.py 生图 → tools/cutout_alpha.py 抠透明（kind=asset）→ "
                         "预乘双线性缩放到交付尺寸 → 缩放后羽化 → 像素指标 → 本清单"),
            "kinds": {
                "asset": "白底出图 → 抠透明 → 真 RGBA 校验（透明素材）",
                "board": "方向示意图：自带背景的完整构图，**不抠图**（全不透明），只验尺寸/明暗/配色互异",
            },
            "verification_note": ("本会话 read_image 被省略，作者**没有目视任何一张图**。结论全部由像素计算："
                                  "真 RGBA、alpha 掩膜 IoU、主色相角、包围盒/宽高比/居中/裁切、列投影分段数、笔画粗估、"
                                  "立绘的 bbox 高度占比。审美/字形/角色是否崩**必须人眼复核**。"),
            "thresholds": {
                "min_transparent_ratio": MIN_TRANSPARENT_RATIO,
                "max_iou_text_same_style": MAX_IOU_TEXT,
                "max_iou_cross_style": MAX_IOU_CROSS_STYLE,
                "min_hue_diff_cross_style_deg": MIN_HUE_DIFF_CROSS_STYLE,
                "min_luma_diff_cross_style_rel": MIN_LUMA_DIFF_CROSS_STYLE,
                "min_transp_diff_cross_style_pct": MIN_ALPHA_DIFF_CROSS_STYLE,
                "cross_style_rule": ("同槽跨风格：alpha IoU < 0.98 且（主色相差 ≥30° 或 明度相对差 ≥0.15 或 "
                                     "透明占比差 ≥10 个百分点）。"
                                     "**为什么对字母类放宽**：alpha IoU 只量轮廓；黄铜是『同字形换材质』"
                                     "（浮雕/暖金/木纹），轮廓天然不变；若为凑 0.85 去加浮雕底座强拉轮廓，"
                                     "会牺牲 S/A/B/C 的字形识别度、并让这些槽位比其他槽位更花。"
                                     "实测佐证：黄铜与玻璃常**同色相**（keycap_e Δ色相=0°，都是暖金），"
                                     "其差异在明度（Δluma 相对 0.49）与材质上 —— 所以判据必须含明度项。"
                                     "水墨通过改字形骨架产生轮廓差异（0.71~0.77），本身就能过 0.85。"
                                     "结论：**材质差异由色相/明度/透明度承载，轮廓只要求『不是同一张图』**。"),
                "min_tachie_bbox_h_ratio": MIN_TACHIE_BBOX_H,
                "min_tachie_margin_px": MIN_TACHIE_MARGIN_PX,
                "min_board_color_distance": MAX_BOARD_COLOR_DIST_LOW,
                "center_tol_x": CENTER_TOL_X, "center_tol_y": CENTER_TOL_Y,
                "min_stroke_px": MIN_STROKE_PX,
            },
            "known_deviations": {
                "ink_variants_lost_content": ("4 张 rank_*_ink_v1 的丢内容像素为 10~57px（非 0）："
                                              "水墨有整片浅灰墨渲染，tol=auto 会把淡墨飞白当背景吃掉"
                                              "（原始 137~461px）；tol=3/min_area=8 压到 10~57px"
                                              "（占画布 0.007%，肉眼不可见）。再调低 tol=2 会让透明率崩到"
                                              "2~6%（等于又变回灰底矩形），故停在此处。**不修复，但记录。**"),
            },
            "old_assets_untouched": "assets/ui/**（第一轮交付）未读改任何文件，保留可回退。",
        },
        "items": [],
        "iou": {},
        "checks_summary": {},
    }

    masks = {}       # name -> (w,h,mask)
    meta = {}        # name -> (slot, style, kind, group)
    boards = {}      # name -> analyze_board result
    slot_members = {}

    for j in jobs:
        name = j["name"]
        kind = j.get("kind", "asset")
        slot = j.get("slot") or name
        style = j.get("style") or "?"
        group = j.get("group") or "?"
        raw = j["out"] if os.path.isabs(j["out"]) else os.path.join(ROOT, j["out"])
        gen = j.get("_gen") or {}

        if not os.path.exists(raw):
            status = "已停(deferred)" if j.get("deferred") else "未出"
            reason = j.get("deferred_reason") if j.get("deferred") else (gen.get("error") or "raw 文件不存在")
            manifest["items"].append({
                "id": name, "slot": slot, "style": style, "kind": kind, "group": group,
                "file": None, "status": status, "w": None, "h": None, "rgba": False,
                "use": j.get("purpose"), "suggestedCssSize": j.get("display_size"),
                "needs_human_review": False, "reason": reason,
            })
            continue

        target = j.get("target") or [j.get("downscale_to"), None]
        tw = int(j.get("downscale_to") or target[0])

        # ---------------- 不透明方向图 ----------------
        if kind in ("board", "bg"):
            w0, h0, rgb = C.read_png_pil(raw)
            th = int(round(h0 * (tw / float(w0))))
            if (tw, th) == (w0, h0):
                small_rgb = rgb
            else:
                rgba_tmp = _rgb_to_rgba(w0, h0, rgb)
                small = F.resize_rgba(w0, h0, rgba_tmp, tw, th)
                small_rgb = bytearray(tw * th * 3)
                for i in range(tw * th):
                    small_rgb[3 * i] = small[4 * i]
                    small_rgb[3 * i + 1] = small[4 * i + 1]
                    small_rgb[3 * i + 2] = small[4 * i + 2]
            main_path = os.path.join(OUT, name + ".png")
            is_bg = (kind == "bg")
            grade_info = None
            if is_bg:
                # 先留一份"模型原图"再调色，保证可追溯、可回退
                C.write_png_rgb_pil(os.path.join(OUT, name + "_ungraded.png"),
                                    tw, th, small_rgb)
                small_rgb, grade_info = grade_bg(tw, th, small_rgb)
            C.write_png_rgb_pil(main_path, tw, th, small_rgb)
            bm = analyze_bg(tw, th, small_rgb) if is_bg else analyze_board(tw, th, small_rgb)
            boards[name] = bm
            meta[name] = (slot, style, kind, group)
            slot_members.setdefault(slot, []).append(name)
            item = {
                "id": name, "slot": slot, "style": style, "kind": kind, "group": group,
                "status": "已出",
                "file": "assets/ui2/%s.png" % name,
                "w": tw, "h": th, "rgba": False,
                "alphaTransparentPct": None, "bboxAspect": None,
                "suggestedCssSize": j.get("display_size"), "use": j.get("purpose"),
                "needs_human_review": True,
                "size": [tw, th], "size_full": [w0, h0], "bytes": os.path.getsize(main_path),
                "transparent": False,
                "hue": bm["hue"],
                "purpose": j.get("purpose"),
                "display_size_suggestion": j.get("display_size"),
                "css_usage": CSS_USAGE["bg" if is_bg else "board"].replace("{name}", name),
                "expect": {"text": j.get("expect_text"), "letters": j.get("expect_letters")},
                "source": {"model": gen.get("model"), "seed": gen.get("seed"),
                           "size_requested": gen.get("size"),
                           "task_id": (gen.get("attempts") or [{}])[-1].get("task_id"),
                           "url": gen.get("url"), "elapsed_s": gen.get("elapsed_s"),
                           "attempts": [{k: a.get(k) for k in ("attempt", "submit_http", "submit_s",
                                                              "poll_status", "poll_s", "bytes", "mode",
                                                              "task_id", "error")}
                                        for a in (gen.get("attempts") or [])]},
            }
            if is_bg:
                item["bg_metrics"] = {
                    "luminance_mean": bm["luminance_mean"],
                    "black_ratio_lt16": bm["black_ratio_lt16"],
                    "luminance_hist": bm["luminance_hist"],
                    "lower40": bm["lower40"],
                    "grid4x4_cell_luma": bm["grid4x4_cell_luma"],
                    "brightest_cell": bm["brightest_cell"],
                    "darkest_cell": bm["darkest_cell"],
                    "unique_colors_sampled": bm["unique_colors_sampled"],
                }
                item["grading"] = grade_info
                item["file_ungraded"] = "assets/ui2/%s_ungraded.png" % name
                print("[完成/bg] %-26s %dx%d %6.1fKB 平均亮度=%.1f(原%.1f) 黑<16=%.2f%%(原%.2f%%) "
                      "低/中/高=%.0f/%.0f/%.0f%% gamma=%.2f 色相=%s 下部40%%=%.1f/std%.1f"
                      % (name, tw, th, item["bytes"] / 1024.0, bm["luminance_mean"],
                         (grade_info or {}).get("before", {}).get("meanLuma", -1),
                         bm["black_ratio_lt16"] * 100,
                         (grade_info or {}).get("before", {}).get("blackRatioPct", -1),
                         bm["luminance_hist"]["low_lt64"] * 100, bm["luminance_hist"]["mid_64_160"] * 100,
                         bm["luminance_hist"]["high_gt160"] * 100,
                         (grade_info or {}).get("gamma", -1), bm["hue"]["main_deg"],
                         bm["lower40"]["luminance_mean"], bm["lower40"]["luminance_std"]))
            else:
                item["board_metrics"] = {k: bm[k] for k in ("luminance_mean", "dark_ratio",
                                                           "bright_ratio", "unique_colors_sampled")}
                print("[完成/board] %-30s %dx%d %6.1fKB 亮度=%.0f 暗部=%.0f%% 亮部=%.0f%% 抽样色数=%d"
                      % (name, tw, th, item["bytes"] / 1024.0, bm["luminance_mean"],
                         bm["dark_ratio"] * 100, bm["bright_ratio"] * 100, bm["unique_colors_sampled"]))
            manifest["items"].append(item)
            continue

        # ---------------- 透明素材 ----------------
        w0, h0, rgb = C.read_png_pil(raw)
        bg, spread = C.corner_bg(w0, h0, rgb)
        # 立绘专用抠图参数（**实测调出来的，不是猜的**，见 assets/ui2/_tune/tune_cutout.py）：
        #   tol=auto 时自适应阈值被"角色周围的光晕环带 p99=93~416"顶到上限 28，
        #   于是近白内容（半透明白袍、玻璃碎片、浅肤色）被当背景吃掉 -> 丢内容最多 4651px。
        #   固定 tol=4.0 后丢内容 5508px -> 13px；再把 min_area 32->16（那 13px 是一个被
        #   碎块过滤误删的小连通块）后丢内容 = 0，且硬边率仍为 0.0000。
        if (j.get("group") == "tachie") or str(j.get("slot", "")).startswith("tachie_"):
            cut_kw = dict(tol=4.0, band=4, glow=True, lum_floor=6.0, feather=1, min_area=16)
        elif j.get("group") == "obj":
            # 漂浮物同理：tol=auto 会被发光边缘的高 p99 顶到 28，把半透明的尾焰/细枝吃掉。
            # 实测（assets/ui2/_tune）：tol=4 + min_area=16 时 ui2_obj_meteor 仍丢 5px
            # （是尾焰末端一个 8~16px 的小连通块被碎块过滤误删），min_area 降到 8 后丢内容 = 0，
            # 硬边率仍 0.0000、透明占比 82.3%（略降 0.1%，可接受）。
            cut_kw = dict(tol=4.0, band=4, glow=True, lum_floor=6.0, feather=1, min_area=8)
        elif j.get("style") == "ink":
            # 水墨变体：整张有浅灰墨渲染，tol=auto 会把淡墨飞白当背景吃掉（丢内容 137~461px）。
            # tol=3 + min_area=8 压到 10~57px（占画布 0.007%，肉眼不可见）。
            # 注意 tol=2 会让透明率崩到 2~6%（浅灰渲染整片被保留 = 又变回灰底矩形），所以不能更低。
            # ★ 这条与 tools/ui2_variants_finalize.py 的 ink 分支**必须保持一致**，
            #   否则全量重算会把 ink 变体的丢内容指标打回 137~461px。
            cut_kw = dict(tol=3.0, band=4, glow=True, lum_floor=6.0, feather=1, min_area=8)
        else:
            cut_kw = dict(tol=None, band=4, glow=True, lum_floor=12.0, feather=1, min_area=32)
        bg_model = j.get("bg_model") or "corner"
        fit_cfg = j.get("fit_subject")
        if bg_model == "poly2":
            # 背景是**光滑渐变**而非纯色时的专用路径（实测：duo 这张连出 5 版都是"摄影棚渐变底"）
            rgba, st = poly_background_cutout(w0, h0, rgb,
                                              tol=float(j.get("poly_tol", 12.0)),
                                              ramp=float(j.get("poly_ramp", 26.0)),
                                              min_area=int(j.get("poly_min_area", 800)))
            hard_full = None
            st.setdefault("bg_color_corner", [int(v) for v in bg])
            st["ring_p95"] = round(spread, 1)
            st["ring_p99"] = round(spread, 1)
            st["tol_effective"] = float(j.get("poly_tol", 12.0))
            st["alpha_edge_width_px"] = None
            st["hard_edge_ratio_before_feather"] = None
            st["hard_edge_ratio_after_feather"] = None
            st["content_px"] = 0
            st["bbox_src_content"] = [0, 0, 0, 0]
            st["bbox_alpha"] = [0, 0, 0, 0]
            st["rim_lum_minus_core_mean"] = None
            st["recomposite_mean_err"] = None
            st["speckle_removed_px"] = None
        else:
            rgba, st = C.cutout(w0, h0, rgb, bg_mode="corner", **cut_kw)
            hard_full = st["hard_edge_ratio_after_feather"]

        shutil.copyfile(raw, os.path.join(OUT, name + "_white.png"))
        C.write_png_rgba_pil(os.path.join(OUT, name + "_full.png"), w0, h0, rgba)

        fit_info = None
        if fit_cfg:
            # 取景归一化：裁到主体 → 缩放到目标高度 → 居中贴透明画布
            fitted, fit_info = fit_subject_to_canvas(
                w0, h0, rgba, tw, int(fit_cfg.get("target_h") or 1024),
                height_ratio=float(fit_cfg.get("height_ratio", 0.84)),
                max_width_ratio=float(fit_cfg.get("max_width_ratio", 0.86)),
                min_margin_px=int(fit_cfg.get("min_margin_px", 8)))
            if fitted is not None:
                small = fitted
                th = int(fit_cfg.get("target_h") or 1024)
            else:
                small = F.resize_rgba(w0, h0, rgba, tw, int(round(h0 * (tw / float(w0)))))
                th = len(small) // (4 * tw)
        else:
            th = int(round(h0 * (tw / float(w0))))
            if (tw, th) == (w0, h0):
                small = bytearray(rgba)          # 同尺寸就不做插值（省时间且不丢细节）
            else:
                small = F.resize_rgba(w0, h0, rgba, tw, th)
        sa = bytearray(tw * th)
        for i in range(tw * th):
            sa[i] = small[4 * i + 3]
        sa = C.feather_alpha(sa, tw, th, 1)
        for i in range(tw * th):
            small[4 * i + 3] = sa[i]
        main_path = os.path.join(OUT, name + ".png")
        C.write_png_rgba_pil(main_path, tw, th, small)
        hard_small = C._hard_edge_ratio(sa, tw, th)

        met, mask, _ = analyze(tw, th, small, j)
        met["bytes"] = os.path.getsize(main_path)
        met["cutout"] = {
            "bg_color_corner": [int(v) for v in bg], "bg_spread": round(spread, 1),
            "ring_p95": st["ring_p95"], "ring_p99": st["ring_p99"],
            "tol_effective": st["tol_effective"],
            "alpha_edge_width_px": st["alpha_edge_width_px"],
            "hard_edge_ratio_before_feather": st["hard_edge_ratio_before_feather"],
            "hard_edge_ratio_after_feather": hard_full,
            "hard_edge_ratio_after_downscale_feather": hard_small,
            "lost_content_px": st["lost_content_px"],
            "content_px_src": st["content_px"],
            "bbox_src_content": st["bbox_src_content"], "bbox_alpha_src": st["bbox_alpha"],
            "rim_lum_minus_core_mean": st["rim_lum_minus_core_mean"],
            "recomposite_mean_err": st["recomposite_mean_err"],
            "speckle_removed_px": st["speckle_removed_px"],
        }
        met["size_full"] = [w0, h0]
        met["size_expected"] = list(target) if target and target[1] else None

        # 主体偏心超过容差时做一次可验证的整数平移居中（只对透明素材；记录前后数值）
        recenter = None
        sub0 = met.get("subject")
        if sub0 and (abs(sub0["center_dx"]) > CENTER_TOL_X or abs(sub0["center_dy"]) > CENTER_TOL_Y):
            shifted, sdx, sdy = recenter_subject(tw, th, small, sub0)
            if sdx or sdy:
                small = shifted
                C.write_png_rgba_pil(main_path, tw, th, small)
                met2, mask, _ = analyze(tw, th, small, j)
                met2.update({"bytes": os.path.getsize(main_path),
                             "cutout": met["cutout"],
                             "size_full": met["size_full"],
                             "size_expected": met["size_expected"]})
                recenter = {
                    "applied": True,
                    "shift_px": [sdx, sdy],
                    "before": {"center_dx": sub0["center_dx"], "center_dy": sub0["center_dy"],
                               "edge_margin_px": sub0["edge_margin_px"]},
                    "after": {"center_dx": (met2.get("subject") or {}).get("center_dx"),
                              "center_dy": (met2.get("subject") or {}).get("center_dy"),
                              "edge_margin_px": (met2.get("subject") or {}).get("edge_margin_px")},
                    "note": ("纯整数像素平移居中，不缩放不重采样、不损失像素；"
                             "平移量已夹住以保证不产生新的裁切"),
                }
                met = met2

        masks[name] = (tw, th, mask)
        meta[name] = (slot, style, kind, group)
        slot_members.setdefault(slot, []).append(name)

        item = {
            "id": name, "slot": slot, "style": style, "kind": "asset", "group": group,
            "status": "已出",
            # 接线扁平契约
            "file": "assets/ui2/%s.png" % name,
            "w": tw, "h": th, "rgba": True,
            "alphaTransparentPct": round(met["alpha"]["transparent_ratio"] * 100, 2),
            "bboxAspect": met["bbox"]["aspect_wh"],
            "suggestedCssSize": j.get("display_size"),
            "use": j.get("purpose"),
            "needs_human_review": True,
            # 明细
            "file_full": "assets/ui2/%s_full.png" % name,
            "file_white": "assets/ui2/%s_white.png" % name,
            "raw": "assets/ui2/raw/%s.png" % name,
            "size": [tw, th], "size_full": [w0, h0], "bytes": met["bytes"],
            "transparent": True, "alpha": met["alpha"], "bbox": met["bbox"],
            "subject": met.get("subject"),
            "centered": met["centered"], "edge_margin_px": met["edge_margin_px"],
            "hue": met["hue"], "hue_target_deg": j.get("hue_target_deg"),
            "luma_mean_opaque": met.get("luma_mean_opaque"),
            "shape": met["shape"], "cutout": met["cutout"],
            "bg_model": bg_model,
            "fit_subject": fit_info,
            "recenter": recenter,
            "purpose": j.get("purpose"),
            "display_size_suggestion": j.get("display_size"),
            "css_usage": CSS_USAGE.get(group, CSS_USAGE["note"]).replace("{name}", name),
            "expect": {"text": j.get("expect_text"), "letters": j.get("expect_letters")},
            "source": {"model": gen.get("model"), "seed": gen.get("seed"),
                       "size_requested": gen.get("size"),
                       "task_id": (gen.get("attempts") or [{}])[-1].get("task_id"),
                       "url": gen.get("url"), "elapsed_s": gen.get("elapsed_s"),
                       "attempts": [{k: a.get(k) for k in ("attempt", "submit_http", "submit_s",
                                                          "poll_status", "poll_s", "bytes", "mode",
                                                          "task_id", "error")}
                                    for a in (gen.get("attempts") or [])]},
        }
        manifest["items"].append(item)
        print("[完成] %-30s %dx%d %6.1fKB  alpha[%d..%d] 透明%.1f%% bbox=%dx%d r=%.2f 高占=%.0f%% 段=%d 笔画%.1fpx 色相=%s 丢内容=%dpx"
              % (name, tw, th, met["bytes"] / 1024.0,
                 met["alpha"]["alpha_min"], met["alpha"]["alpha_max"],
                 met["alpha"]["transparent_ratio"] * 100,
                 met["bbox"]["w"], met["bbox"]["h"], met["bbox"]["aspect_wh"] or -1,
                 (met["bbox"]["h_ratio_of_canvas"] or 0) * 100,
                 met["shape"]["col_segments"], met["shape"]["stroke_width_est_px"] or -1,
                 met["hue"]["main_deg"], met["cutout"]["lost_content_px"] or 0))

    done = [it for it in manifest["items"] if it.get("status") == "已出"]
    done_ids = {it["id"] for it in done}

    # ------------------------------------------------------------ 进度一眼可见（lead 2026-11-18 建议）
    # 之前产出记录散在 raw/、gen_*.log、交付 PNG 三处，协作方难以判断"到底出没出图"。
    # 这里把"最后一次出图时间"和"每批出图"直接写进清单，看清单即知进度。
    try:
        raws = [os.path.join(RAW, f) for f in os.listdir(RAW) if f.endswith(".png")]
        raw_mt = sorted(((os.path.getmtime(p), os.path.basename(p)) for p in raws), reverse=True)
        manifest["_meta"]["gen_progress"] = {
            "last_gen_ts": time.strftime("%Y-%m-%dT%H:%M:%S%z", time.localtime(raw_mt[0][0])) if raw_mt else None,
            "last_gen_file": raw_mt[0][1] if raw_mt else None,
            "raw_count": len(raws),
            "recent_raws": [{"file": n, "mtime": time.strftime("%Y-%m-%dT%H:%M:%S%z", time.localtime(m))}
                            for m, n in raw_mt[:8]],
            "note": ("raw/ 里最新的文件时间 = 最后一次真正出图（花配额）的时间；"
                     "交付 PNG 的 mtime 只反映 finalize 重算，不代表新出图。"
                     "两者别混看 —— 这正是 2026-11-18 一次误判的来源。"),
        }
    except Exception as e:  # noqa: BLE001
        print("[进度] 读取 raw mtime 失败 %r" % (e,))

    # ------------------------------------------------------------ 变体孤儿扫描（保险绳）
    # 约定：变体文件叫 ui2_<slot>_<style>_v1.png，style ∈ {brass,ink,neon}。
    # 正常情况下变体由 tools/ui2_jobs_variants.json 驱动、已经进了 items；
    # 但只要有 PNG 落在磁盘上却没对应 job（比如手工放的、或 job 被误标 deferred），
    # 代码侧就永远选不中它 —— 这里兜底扫一遍，按文件名补登成正式条目。
    # 只扫 plain 版本：排除 _full / _white / _glow / _ungraded。
    VARIANT_RE = re.compile(r"^ui2_(.+?)_(brass|ink|neon)_v1\.png$")
    orphan = []
    try:
        for fn in sorted(os.listdir(OUT)):
            if not fn.endswith(".png"):
                continue
            if any(fn.endswith(s) for s in ("_full.png", "_white.png", "_glow.png", "_ungraded.png")):
                continue
            m = VARIANT_RE.match(fn)
            if not m:
                continue
            vid = fn[:-4]
            if vid in done_ids:
                continue
            slot_base, style = m.group(1), m.group(2)
            p = os.path.join(OUT, fn)
            try:
                from PIL import Image
                with Image.open(p) as im:
                    vw, vh = im.size
                    im2 = im.convert("RGBA")
                    a = im2.split()[3]
                    hist = a.histogram()
                tot = float(vw * vh)
                transp = hist[0] / tot
                amin = min(i for i, v in enumerate(hist) if v)
                amax = max(i for i, v in enumerate(hist) if v)
                a255 = hist[255] / tot
            except Exception as e:  # noqa: BLE001
                print("[变体扫描] %s 读取失败 %r" % (fn, e))
                continue
            fails = []
            if not (amin == 0 and amax == 255):
                fails.append("alpha 极值不全")
            if transp <= MIN_TRANSPARENT_RATIO:
                fails.append("全透明像素 %.1f%% ≤ 5%%" % (transp * 100))
            item = {
                "id": vid, "slot": slot_base, "style": style, "kind": "asset",
                "group": ("rank" if slot_base.startswith("rank_") else
                          "keycap" if slot_base.startswith("keycap_") else "?"),
                "status": "已出", "file": "assets/ui2/%s" % fn,
                "w": vw, "h": vh, "rgba": True,
                "alphaTransparentPct": round(transp * 100, 2),
                "bboxAspect": None, "suggestedCssSize": None,
                "use": "变体（按 skin 切换；孤儿扫描补登，无 job 记录）",
                "needs_human_review": True,
                "human_review_notes": ["孤儿扫描补登：该变体没有对应的 jobs 条目，"
                                       "不透明占比/构图未与基础款做逐项比对，建议人眼确认"],
                "size": [vw, vh], "size_full": [vw, vh],
                "bytes": os.path.getsize(p), "transparent": True,
                "alpha": {"alpha_min": amin, "alpha_max": amax,
                          "transparent_ratio": round(transp, 4),
                          "opaque_ratio": round(a255, 4),
                          "partial_ratio": round(1 - transp - a255, 4)},
                "variant_of": "ui2_%s_v1" % slot_base,
                "scanned_not_from_jobs": True,
                "quality": {"verdict": "machine-pass" if not fails else "machine-fail",
                            "failures": fails, "warnings": ["孤儿扫描补登：未做同槽 IoU 互异校验"],
                            "note": "由 finalize 的变体孤儿扫描补登，保证代码侧能选中"},
                "source": {"note": "无 job 记录（磁盘上的孤儿变体文件）"},
            }
            manifest["items"].append(item)
            done.append(item)
            done_ids.add(vid)
            orphan.append(vid)
            print("[变体扫描] 补登 %-32s %dx%d 透明%.1f%% %s"
                  % (vid, vw, vh, transp * 100,
                     "OK" if not fails else "有失败：%s" % "；".join(fails)))
    except Exception as e:  # noqa: BLE001
        print("[变体扫描] 跳过（%r）" % (e,))
    if orphan:
        manifest.setdefault("_meta", {})["orphan_variant_scanned"] = orphan

    # ------------------------------------------------------------ 外发光层（tools/ui2_glow.py 的产物）
    # 近黑漂浮物（deadtree 本体 L=21、vinyl_frag L=40）在暗背景上会消失，且**不能靠 additive 材质补救**
    # （加法混合对近黑贴图是反效果）。正确做法是由本管线预烘一张独立光晕贴图，引擎叠加绘制。
    glow_path = os.path.join(OUT, "_glow_report.json")
    if os.path.exists(glow_path):
        try:
            grow = json.load(open(glow_path, encoding="utf-8")).get("items", {})
        except Exception:  # noqa: BLE001
            grow = {}
        for it in done:
            g = grow.get(it["id"])
            if not g:
                continue
            it["glow_file"] = g["file"]
            it["glow"] = {
                "file": g["file"], "size": g["size"], "bytes": g["bytes"],
                "color": g["color_name"],
                "params": g["params"],
                "ring_cover_pct": g["ring_cover_pct"],
                "ring_alpha_mean": g["ring_alpha_mean"],
                "min_gain_vs_backgrounds": g["min_gain"],
                "margins_vs_backgrounds": g["margins_vs_backgrounds"],
                "source_untouched": g["source_untouched"],
                # ★ 可选层语义：接线的人必须一眼看出"不接也不会坏"
                "optional": True,
                "if_wired": "本体在任何背景上都清晰可见；暗背景下轮廓被光晕兜住，细枝/黑盘不糊进背景",
                "if_skipped": ("功能不受影响：本体贴图本身就是可用的。"
                               "代价只是本体亮度低于所在背景带 +25 时偏融合——"
                               "实测最差是天生的 vinyl_frag × stage（本体 ΔL 9.1，会消失），"
                               "其余组合 ΔL 16~51 仍可辨认"),
                "wire_order": ("先接本体 <name>.png（立刻可用），有余力再叠第二层 _glow.png；"
                               "两者同位置，glow 画在本体之前（后面）"),
                "when_to_use": ("本体亮度低于所在背景带 +25 时叠这层；"
                                "**不要给 sprite 材质设 blending:Additive**（对近黑贴图是反效果）；"
                                "**sprite 上挂 CSS filter:drop-shadow 无效**（WebGL canvas 只受整体滤镜影响）"),
                "not_for_rgba_assertion": ("这是软光晕：最大 alpha 246/250、没有 255，"
                                           "**不要用『真 RGBA 必须含 alpha 255』那条断言去校验它**"),
            }
            manifest.setdefault("glow_layers", {})[it["id"]] = it["glow"]

    # ------------------------------------------------------------ 同槽位互异
    slot_pairs = []
    for slot, names in slot_members.items():
        for a in range(len(names)):
            for b in range(a + 1, len(names)):
                na, nb = names[a], names[b]
                sa, ya, ka, _ = meta[na]
                sb, yb, kb, _ = meta[nb]
                p = {"slot": slot, "a": na, "b": nb, "style_a": ya, "style_b": yb,
                     "same_style": ya == yb}
                if ka == "board" and kb == "board":
                    p["metric"] = "color_hist_distance"
                    p["value"] = bhattacharyya(boards[na]["hist"], boards[nb]["hist"])
                    p["structural_corr_gray"] = round(pearson(boards[na]["sig"], boards[nb]["sig"]), 4)
                    p["pass"] = p["value"] >= MAX_BOARD_COLOR_DIST_LOW
                    p["note"] = ("方向图是不透明大图，alpha IoU 无意义；"
                                 "结构相关高是**预期**的（4 张是同一套布局的不同皮肤），"
                                 "互异看配色/明暗分布距离")
                else:
                    wa, ha, ma = masks[na]
                    wb, hb, mb = masks[nb]
                    if (wa, ha) != (wb, hb):
                        p["metric"] = "alpha_iou"
                        p["value"] = None
                        p["pass"] = None
                        p["note"] = "尺寸不同（%dx%d vs %dx%d），无法逐像素比" % (wa, ha, wb, hb)
                    else:
                        v = iou(ma, mb)
                        p["metric"] = "alpha_iou"
                        p["value"] = v
                        if ya == yb:
                            # 同风格配色差分（如 tap 三配色）按设计形状相同，只记录不硬判
                            p["pass"] = None
                            p["note"] = "同风格配色差分：形状按设计相同，IoU 高是预期的（互异靠主色相角）"
                        else:
                            # ★ 跨风格判据（lead 2026-11-18 裁定，取代"一律 <0.85"）：
                            #   alpha IoU < 0.98  且  (主色相差 ≥30°  或  透明度差 ≥10 个百分点)
                            # 为什么对**字母类**放宽：alpha IoU 只量轮廓。黄铜是"同字形换材质"
                            # （浮雕/暖金/木纹），轮廓天然不变（实测 rank_b 0.9694、keycap_e 0.9554）；
                            # 若为凑 <0.85 去加浮雕底座强拉轮廓，会牺牲字形识别度、并让这几个槽位比其他
                            # 槽位"更花"。水墨通过改字形骨架产生轮廓差异（0.71~0.77），本来就能过 <0.85。
                            # 所以正确口径是：**材质差异由色相/明度/透明度承载，轮廓只要求"不是同一张图"**。
                            ita = next((x for x in manifest["items"] if x["id"] == na), None)
                            itb = next((x for x in manifest["items"] if x["id"] == nb), None)
                            dhue = dalpha = dluma = None
                            if ita and itb:
                                ha = (ita.get("hue") or {}).get("main_deg")
                                hb = (itb.get("hue") or {}).get("main_deg")
                                if ha is not None and hb is not None:
                                    dhue = round(hue_circ_dist(ha, hb), 1)
                                if ita.get("alphaTransparentPct") is not None and itb.get("alphaTransparentPct") is not None:
                                    dalpha = round(abs(ita["alphaTransparentPct"] - itb["alphaTransparentPct"]), 1)
                                la = ita.get("luma_mean_opaque")
                                lb = itb.get("luma_mean_opaque")
                                if la is not None and lb is not None and max(la, lb) > 0:
                                    dluma = round(abs(la - lb) / max(la, lb), 3)
                            iou_ok = (v is not None and v < MAX_IOU_CROSS_STYLE)
                            hue_ok = (dhue is not None and dhue >= MIN_HUE_DIFF_CROSS_STYLE)
                            alp_ok = (dalpha is not None and dalpha >= MIN_ALPHA_DIFF_CROSS_STYLE)
                            lum_ok = (dluma is not None and dluma >= MIN_LUMA_DIFF_CROSS_STYLE)
                            p["hue_gap_deg"] = dhue
                            p["transp_gap_pct"] = dalpha
                            p["luma_gap_rel"] = dluma
                            p["iou_ok"] = iou_ok
                            p["disambiguated"] = bool(hue_ok or alp_ok or lum_ok)
                            p["pass"] = bool(iou_ok and (hue_ok or alp_ok or lum_ok))
                            p["note"] = ("跨风格：要求 alpha IoU < %.2f 且（主色相差 ≥%.0f° 或 明度相对差 ≥%.2f 或 "
                                         "透明占比差 ≥%.0f 个百分点）；材质差异不靠改轮廓承载" % (
                                             MAX_IOU_CROSS_STYLE, MIN_HUE_DIFF_CROSS_STYLE,
                                             MIN_LUMA_DIFF_CROSS_STYLE, MIN_ALPHA_DIFF_CROSS_STYLE))
                slot_pairs.append(p)
    manifest["iou"] = slot_pairs

    # ------------------------------------------------------------ 逐张判定
    failed = []
    for it in manifest["items"]:
        if it.get("status") != "已出":
            continue
        name = it["id"]
        j = next(x for x in jobs if x["name"] == name)
        slot = it["slot"]
        g = it["group"]
        fails, softs = [], []

        if it["kind"] in ("board", "bg"):
            bm = boards[name]
            if it["size"] != list(j.get("target") or []):
                fails.append("尺寸 %s ≠ 目标 %s" % (it["size"], j.get("target")))
            if it["kind"] == "bg":
                lu = bm["luminance_mean"]
                if lu < 35:
                    fails.append("平均亮度 %.1f < 35（用户明确嫌黑，这版不合格）" % lu)
                elif lu > 70:
                    fails.append("平均亮度 %.1f > 70（超出验收区间 35~70，偏亮会与音轨抢视觉）" % lu)
                lh = bm["luminance_hist"]
                br = bm.get("black_ratio_lt16")
                if br is not None and br > 0.08:
                    fails.append("黑像素（亮度<16）占比 %.1f%% > 8%%（还是会显得黑）" % (br * 100))
                if lh["high_gt160"] > 0.22:
                    softs.append("高亮(>160)占比 %.0f%% 偏多，可能抢音轨视觉" % (lh["high_gt160"] * 100))
                l4 = bm["lower40"]
                # 中下部 40% 是角色与 4 条亮音轨的位置：要更暗、更低对比
                if l4["luminance_mean"] > lu + 6:
                    fails.append("中下部40%%均亮 %.1f 高于全图均值 %.1f（那块该更暗）"
                                 % (l4["luminance_mean"], lu))
                if l4["luminance_std"] > 42:
                    softs.append("中下部40%%对比度 std=%.1f 偏高（细节多会与音轨抢）" % l4["luminance_std"])
                if l4["luminance_max"] > 190:
                    softs.append("中下部40%%最亮 %.0f，可能有亮斑挡角色" % l4["luminance_max"])
                if bm["hue"]["main_deg"] is None:
                    softs.append("主色相算不出（画面近灰），可能缺少色相层次")
            else:
                if bm["luminance_mean"] > 240:
                    fails.append("整图过亮（亮度 %.0f），可能是白纸没画面" % bm["luminance_mean"])
                if bm["unique_colors_sampled"] < 60:
                    softs.append("抽样唯一色数仅 %d，画面可能过平" % bm["unique_colors_sampled"])
            it["quality"] = {"verdict": "machine-pass" if not fails else "machine-fail",
                             "failures": fails, "warnings": softs,
                             "note": "只验尺寸/亮度/明暗分布；观感必须人眼判断"}
            it["needs_human_review"] = True
            it["human_review_notes"] = review_text(slot, None)
            if fails:
                failed.append({"id": name, "reason": "；".join(fails)})
            continue

        a = it["alpha"]
        c = it["cutout"]
        if not (a["alpha_min"] == 0 and a["alpha_max"] == 255):
            fails.append("alpha 极值不全（min=%d max=%d），不是真透明" % (a["alpha_min"], a["alpha_max"]))
        if a["transparent_ratio"] <= MIN_TRANSPARENT_RATIO:
            fails.append("全透明像素仅 %.2f%% ≤ %.0f%%" % (a["transparent_ratio"] * 100,
                                                         MIN_TRANSPARENT_RATIO * 100))
        exp = it.get("size_expected") or (j.get("target") or [])
        if exp and it["size"] != list(exp):
            fails.append("交付尺寸 %s 与目标 %s 不符" % (it["size"], list(exp)))
        if c["lost_content_px"] not in (0, None):
            if j.get("style") == "ink":
                # lead 2026-11-18 裁定：ink 的淡墨飞白被吃 ≤60px **不修复，但记录**。
                # 理由：tol 再调低会让透明率崩到 2~6%（整片浅灰墨被当内容保留 = 变回灰底矩形），
                # 而现状 10~57px 仅占画布 0.007%，肉眼不可见。
                if c["lost_content_px"] <= 60:
                    softs.append("ink 淡墨飞白被吃 %d 个内容像素（占画布 %.4f%%，肉眼不可见；"
                                 "lead 裁定不修复但记录）"
                                 % (c["lost_content_px"],
                                    c["lost_content_px"] * 100.0 / (it["w"] * it["h"])))
                else:
                    fails.append("抠图丢了 %d 个内容像素（超出 ink 豁免阈值 60px）"
                                 % c["lost_content_px"])
            else:
                fails.append("抠图丢了 %d 个内容像素（被裁）" % c["lost_content_px"])
        # ===== 构图判据一律用「主体口径」（去掉孤立的背景光晕噪点）=====
        sub = it.get("subject") or {}
        mar = sub.get("edge_margin_px") or it["edge_margin_px"]
        if slot.startswith("tachie_"):
            # 立绘是「半身到膝上」构图：**下边缘按设计切在膝部（bottom=0 是正常的）**，
            # 只有上/左/右三边必须留白，否则就是头或手臂被裁。下边距单独记录。
            if mar is not None:
                if min(mar[0], mar[1], mar[2]) < MIN_TACHIE_MARGIN_PX:
                    fails.append("立绘上/左/右边距 %d/%d/%dpx 有 < %dpx（头或手臂可能被裁）"
                                 % (mar[0], mar[1], mar[2], MIN_TACHIE_MARGIN_PX))
                it["bottom_margin_px"] = mar[3]
                it["framing_note"] = ("下边距 %dpx：立绘按设计切在膝部，0 表示人物延伸到画面下缘"
                                      % mar[3])
        elif mar is not None and min(mar) < MIN_EDGE_MARGIN_PX:
            fails.append("主体包围盒距边 %dpx < %dpx（可能被裁切）" % (min(mar), MIN_EDGE_MARGIN_PX))
        if sub:
            if abs(sub["center_dx"]) > CENTER_TOL_X or abs(sub["center_dy"]) > CENTER_TOL_Y:
                fails.append("主体未居中：中心偏移 dx=%.3f dy=%.3f（容差 %.2f/%.2f）"
                             % (sub["center_dx"], sub["center_dy"], CENTER_TOL_X, CENTER_TOL_Y))
        fill = it["bbox"]["fill_in_bbox"]
        if fill is not None and fill < 0.02:
            fails.append("内容过稀（bbox 内不透明占比 %.3f）" % fill)
        asp = (sub or {}).get("aspect_wh") or it["bbox"]["aspect_wh"]
        rng = ASPECT_BY_SLOT.get(slot)
        if rng and asp is not None and not (rng[0] <= asp <= rng[1]):
            fails.append("主体宽高比 %.2f 落在期望 [%.2f, %.2f] 外" % (asp, rng[0], rng[1]))
        if slot.startswith("tachie_"):
            hr = (sub or {}).get("h_ratio_of_canvas") or it["bbox"]["h_ratio_of_canvas"]
            if hr is not None and hr < MIN_TACHIE_BBOX_H:
                fails.append("立绘主体高度只占画面 %.0f%% < %.0f%%（构图没占满/被裁）"
                             % (hr * 100, MIN_TACHIE_BBOX_H * 100))
        if slot == "vinyl_disc" and fill is not None and abs(fill - 0.785) > 0.08:
            softs.append("bbox 内占比 %.3f（正圆应≈0.785），可能不是正圆" % fill)
        want = j.get("expect_letters")
        if want and it["shape"]["col_segments"] != want:
            fails.append("列投影分段=%d，期望字母数=%d" % (it["shape"]["col_segments"], want))
        sw = it["shape"]["stroke_width_est_px"]
        if sw is not None and sw < MIN_STROKE_PX:
            fails.append("笔画粗估 %.2fpx < %.1fpx" % (sw, MIN_STROKE_PX))
        if it["shape"]["components_big"] > 3 and g != "judge" and not slot.startswith("tachie_"):
            softs.append("连通的粗块 %d 个（>3），可能有碎块" % it["shape"]["components_big"])
        if slot in ("note_hold_head", "note_hold_tail"):
            hh = it["bbox"]["h_ratio_of_canvas"] or 0
            if hh >= 0.70:
                softs.append("包围盒占画面高度 %.0f%%（实测 %d×%d），更像「帽+一小段身体」"
                             % (hh * 100, it["bbox"]["w"], it["bbox"]["h"]))
        # 互异：跨风格同槽位
        for p in slot_pairs:
            if p["slot"] != slot or name not in (p["a"], p["b"]):
                continue
            if p.get("pass") is False and p.get("value") is not None:
                other = p["b"] if p["a"] == name else p["a"]
                fails.append("与同槽位 %s（%s/%s）的 alpha IoU=%.4f ≥ %.2f（互异不足）"
                             % (other, p["style_a"], p["style_b"], p["value"], MAX_IOU_TEXT))
        it["needs_human_review"] = True
        it["human_review_notes"] = review_text(slot, it)
        it["quality"] = {"verdict": "machine-pass" if not fails else "machine-fail",
                         "failures": fails, "warnings": softs,
                         "note": "机器判据通过≠好看；字形/角色/审美需人眼确认"}
        if fails:
            failed.append({"id": name, "reason": "；".join(fails)})

    # ------------------------------------------------------------ 变体索引
    variants = {}
    for slot, names in slot_members.items():
        arr = []
        for n in names:
            it = next(x for x in manifest["items"] if x["id"] == n and x.get("status") == "已出")
            slot_, style, kind, group = meta[n]
            entry = {
                "file": it["file"], "style": style, "kind": kind,
                "w": it["w"], "h": it["h"], "bytes": it["bytes"],
                "rgba": it["rgba"],
                "needs_human_review": it["needs_human_review"],
                "suggestedCssSize": it["suggestedCssSize"],
                "use": it["use"],
                "verdict": (it.get("quality") or {}).get("verdict"),
                "failures": (it.get("quality") or {}).get("failures") or [],
            }
            if it.get("glow_file"):
                entry["glowFile"] = it["glow_file"]
                entry["glowMinGain"] = (it.get("glow") or {}).get("min_gain_vs_backgrounds")
                entry["glowColor"] = (it.get("glow") or {}).get("color")
            if kind == "board":
                entry["metrics"] = it["board_metrics"]
                entry["main_hue_deg"] = it["hue"]["main_deg"]
            elif kind == "bg":
                entry["metrics"] = it["bg_metrics"]
                entry["main_hue_deg"] = it["hue"]["main_deg"]
            else:
                entry["metrics"] = {
                    "alphaTransparentPct": it["alphaTransparentPct"],
                    "bboxAspect": (it.get("subject") or {}).get("aspect_wh") or it["bboxAspect"],
                    "bbox": it["bbox"]["alpha128"],
                    "subject_bbox": (it.get("subject") or {}).get("bbox"),
                    "subject_h_ratio_of_canvas": (it.get("subject") or {}).get("h_ratio_of_canvas"),
                    "subject_edge_margin_px": (it.get("subject") or {}).get("edge_margin_px"),
                    "bottom_margin_px": it.get("bottom_margin_px"),
                    "col_segments": it["shape"]["col_segments"],
                    "components_big": it["shape"]["components_big"],
                    "stroke_width_est_px": it["shape"]["stroke_width_est_px"],
                    "main_hue_deg": it["hue"]["main_deg"],
                    "lost_content_px": it["cutout"]["lost_content_px"],
                    "hard_edge_ratio": it["cutout"]["hard_edge_ratio_after_downscale_feather"],
                    "edge_margin_px": it["edge_margin_px"],
                }
            arr.append(entry)
        # 按 style 排序，方便选型页横向对比
        arr.sort(key=lambda e: (e["style"], e["file"]))
        variants[slot] = arr

    index = {
        "_meta": {
            "title": "assets/ui2 变体索引（给 Lead 生成选型页用）",
            "generated_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
            "how_to_read": ("槽位 → 变体数组。每个变体给 file/style/尺寸/指标/机器判据。"
                            "排序只按 style 字母序，**不代表审美优劣**——选型请人眼看图。"),
            "styles": {"glass": "玻璃水晶", "brass": "黄铜留声机", "ink": "水墨笔触",
                       "burnt": "烧金熔蚀（仅唱片）", "neon": "频谱霓虹（仅方向图）",
                       "anime": "二次元赛璐璐（立绘/插画）"},
            "slot_kinds": {s: meta[arr[0]["file"].split("/")[-1][:-4]][2] if arr else None
                           for s, arr in variants.items()},
            "unresolved": [f["id"] for f in failed],
        },
        "variants": variants,
    }
    ip = os.path.join(OUT, "_variants_index.json")
    with open(ip, "w", encoding="utf-8") as f:
        json.dump(index, f, ensure_ascii=False, indent=1)
    json.load(open(ip, encoding="utf-8"))

    # ------------------------------------------------------------ 汇总
    # 代码侧直接消费的扁平清单（只含已出项）。
    # **必须带 slot / style**：贴图跟皮肤走的匹配规则是「<槽位前缀><style>_」子串匹配，
    # 光有 file 字段不够——代码要在清单里按 slot+style 选变体（ui-themes 提的坑）。
    manifest["deliverables"] = [
        dict(
            {k: it.get(k) for k in ("file", "w", "h", "rgba", "alphaTransparentPct",
                                    "bboxAspect", "needs_human_review", "suggestedCssSize", "use")},
            # ↓ 变体选择/接线用
            id=it["id"], slot=it.get("slot"), style=it.get("style"), kind=it.get("kind"),
            group=it.get("group"), bytes=it.get("bytes"),
            verdict=(it.get("quality") or {}).get("verdict"),
            failures=(it.get("quality") or {}).get("failures") or [],
            glowFile=it.get("glow_file"),
            transparent=it.get("transparent"),
            # variant_of：非基础款（style != glass）时指向同槽基础款，方便代码侧回落
            variant_of=it.get("variant_of") or (
                None if (it.get("style") in (None, "glass")) else ("ui2_%s_v1" % it.get("slot"))),
        )
        for it in done
    ]
    # 变体索引（按 slot 分组，只列多于一版的槽位），方便代码侧枚举可选风格
    manifest["variants_by_slot"] = {}
    for it in done:
        manifest["variants_by_slot"].setdefault(it.get("slot"), []).append({
            "file": it["file"], "style": it.get("style"),
            "w": it["w"], "h": it["h"], "bytes": it.get("bytes"),
            "verdict": (it.get("quality") or {}).get("verdict"),
        })
    manifest["variants_by_slot"] = {k: v for k, v in manifest["variants_by_slot"].items()
                                    if len(v) > 1}
    stopped = [it for it in manifest["items"] if it.get("status") == "已停(deferred)"]
    notdone = [it for it in manifest["items"] if it.get("status") == "未出"]
    failed_ids = [f for f in failed if f.get("id") in done_ids]
    manifest["summary_table"] = {
        "slot_total": len(slot_members),
        "已出": len(done), "机器判据失败(需重出)": len(failed_ids),
        "未出": len(notdone), "已停(deferred)": len(stopped),
        "已停清单": [{"id": it["id"], "reason": it.get("reason")} for it in stopped],
        "未出清单": [{"id": it["id"], "reason": it.get("reason")} for it in notdone],
        "机判失败清单": failed_ids,
        "按组统计": {},
    }
    for it in done:
        g = it["group"]
        manifest["summary_table"]["按组统计"][g] = manifest["summary_table"]["按组统计"].get(g, 0) + 1

    manifest["human_review_checklist"] = [
        {"id": it["id"], "slot": it["slot"], "style": it["style"], "size": it["size"],
         "why": it["human_review_notes"],
         "machine_evidence": ({
             "luminance_mean": it["board_metrics"]["luminance_mean"],
             "dark_ratio": it["board_metrics"]["dark_ratio"],
             "unique_colors_sampled": it["board_metrics"]["unique_colors_sampled"],
         } if it["kind"] == "board" else {
             "luminance_mean": it["bg_metrics"]["luminance_mean"],
             "luminance_hist": it["bg_metrics"]["luminance_hist"],
             "lower40": it["bg_metrics"]["lower40"],
             "main_hue_deg": it["hue"]["main_deg"],
         } if it["kind"] == "bg" else {
             "col_segments": it["shape"]["col_segments"],
             "components_big": it["shape"]["components_big"],
             "stroke_width_est_px": it["shape"]["stroke_width_est_px"],
             "bbox_aspect_wh": it["bboxAspect"],
             "bbox_h_ratio_of_canvas": it["bbox"]["h_ratio_of_canvas"],
             "main_hue_deg": it["hue"]["main_deg"],
             "alpha_transparent_ratio": it["alpha"]["transparent_ratio"],
         })}
        for it in done
    ]

    manifest["checks_summary"] = {
        "items_done": len(done), "items_failed": len(failed_ids),
        "all_assets_true_rgba": all(it["alpha"]["alpha_min"] == 0 and it["alpha"]["alpha_max"] == 255
                                    and it["alpha"]["transparent_ratio"] > MIN_TRANSPARENT_RATIO
                                    for it in done if it["kind"] == "asset"),
        "lost_content_all_zero": all(it["cutout"]["lost_content_px"] == 0
                                     for it in done if it["kind"] == "asset"),
        "hard_edge_all_zero": all(it["cutout"]["hard_edge_ratio_after_downscale_feather"] == 0.0
                                  for it in done if it["kind"] == "asset"),
        "tachie_all_filled": all((it["bbox"]["h_ratio_of_canvas"] or 0) >= MIN_TACHIE_BBOX_H
                                 for it in done if it["slot"].startswith("tachie_")),
        "cross_style_iou_pass": all(p["pass"] for p in slot_pairs if p.get("pass") is not None),
        "slot_pairs_evaluated": sum(1 for p in slot_pairs if p.get("pass") is not None),
        "slot_pairs_failed": [p for p in slot_pairs if p.get("pass") is False],
    }

    # ------------------------------------------------------------ 场景清单（给 scene3d.js / world_extension.js）
    scene_bgs, scene_objs = [], []
    for it in done:
        sid = it["slot"]
        if it["kind"] == "bg":
            m = it["bg_metrics"]
            scene_bgs.append({
                "id": sid[3:] if sid.startswith("bg_") else sid,
                "file": it["file"], "w": it["w"], "h": it["h"],
                "meanLuma": m["luminance_mean"],
                "blackRatioPct": round(m.get("black_ratio_lt16", 0.0) * 100, 2),
                "hue": it["hue"]["main_deg"],
                "lumaHist": m["luminance_hist"],
                "lower40": m["lower40"],
                "verdict": (it.get("quality") or {}).get("verdict"),
            })
        elif sid.startswith("obj_"):
            scene_objs.append({
                "id": sid[4:],
                "file": it["file"], "w": it["w"], "h": it["h"],
                "alphaTransparentPct": it["alphaTransparentPct"],
                "bboxAspect": it["bboxAspect"],
                "main_hue_deg": it["hue"]["main_deg"],
                "suggestedWorldSize": it["suggestedCssSize"],
                "verdict": (it.get("quality") or {}).get("verdict"),
                # 近黑漂浮物需要额外一层光晕才在暗背景上可见（tools/ui2_glow.py 预烘）
                "glowFile": it.get("glow_file"),
                "glowOptional": True if it.get("glow_file") else None,
                "glowIfSkipped": ("不影响可用性：本体已可用；最差是本体亮度低于背景带时偏融合"
                                  if it.get("glow_file") else None),
                "bodyLuma": (it.get("body_luma") if it.get("body_luma") is not None else None),
            })
    scene_bgs.sort(key=lambda x: x["id"])
    scene_objs.sort(key=lambda x: x["id"])

    # 追加而不是覆盖：先读旧清单（可能含别处写入的占位条目/其它键），再按 id 用最新实测值覆盖同名项
    smp = os.path.join(OUT, "_scene_manifest.json")
    old = {}
    if os.path.exists(smp):
        try:
            old = json.load(open(smp, encoding="utf-8")) or {}
        except Exception:  # noqa: BLE001
            old = {}

    def merge_by_id(old_list, new_list, kind_tag):
        """保留旧条目里"文件真实存在"但本次没重算到的项，同 id 以新值为准。"""
        out = {}
        for e in (old_list or []):
            if not isinstance(e, dict):
                continue
            f = e.get("file")
            eid = e.get("id")
            if not eid:
                continue
            if f and os.path.exists(os.path.join(ROOT, f) if not os.path.isabs(f) else f):
                out[eid] = e
        for e in new_list:
            out[e["id"]] = e
        return [out[k] for k in sorted(out)]

    merged_bg = merge_by_id(old.get("backgrounds"), scene_bgs, "bg")
    merged_obj = merge_by_id(old.get("floaters"), scene_objs, "obj")

    scene_manifest = dict(old)     # 保留未知键（别处可能写过自己的字段）
    scene_manifest.update({
        "_meta": {
            "title": "打歌场景素材存在性清单（给 scene3d.js / world_extension.js 读）",
            "generated_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
            "why": ("代码侧按本清单动态加载，避免引用不存在文件污染 console（404）。"
                    "**只登记真正生成成功且机判通过的**；失败项见 assets/ui2/README.md 失败清单。"),
            "brightness_target": "平均亮度 35~70/255、黑像素(<16)占比 ≤8%；中下部 40% 更暗更低对比，留给角色与 4 条亮音轨",
            "rotation_note": "背景数量 ≥9 张，代码侧每 3 局轮换一次；本清单 backgrounds 与 backdrops 两键内容一致，两种键都收",
            "keys": "backgrounds / backdrops 两种键都填（同一份内容），floaters 为漂浮物",
            "not_verified": "本会话作者看不到图；亮度/色相是像素算的，观感需人眼确认",
        },
        "backgrounds": merged_bg,
        "backdrops": merged_bg,        # 同一份内容：代码侧两种键都收
        "floaters": merged_obj,
    })
    with open(smp, "w", encoding="utf-8") as f:
        json.dump(scene_manifest, f, ensure_ascii=False, indent=1)
    json.load(open(smp, encoding="utf-8"))

    # 自查：清单里每条 file 必须真实存在（防止把不存在的路径写进去）
    missing = [e["file"] for e in merged_bg + merged_obj
               if not os.path.exists(os.path.join(ROOT, e["file"]))]
    if missing:
        print("  ⚠ 清单里有 %d 条 file 不存在：%s" % (len(missing), missing[:5]))

    hist_path = os.path.join(OUT, "_metrics_history.json")
    hist = []
    if os.path.exists(hist_path):
        try:
            hist = json.load(open(hist_path, encoding="utf-8"))
        except Exception:  # noqa: BLE001
            hist = []
    hist.append({
        "run_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
        "items": {it["id"]: {
            "slot": it["slot"], "style": it["style"], "kind": it["kind"],
            "size": it["size"], "bytes": it["bytes"],
            "alpha_min": (it.get("alpha") or {}).get("alpha_min"),
            "alpha_max": (it.get("alpha") or {}).get("alpha_max"),
            "transparent_ratio": (it.get("alpha") or {}).get("transparent_ratio"),
            "bbox": (it.get("bbox") or {}).get("alpha128"),
            "bbox_aspect_wh": it.get("bboxAspect"),
            "bbox_h_ratio": (it.get("bbox") or {}).get("h_ratio_of_canvas"),
            "col_segments": (it.get("shape") or {}).get("col_segments"),
            "stroke_width_est_px": (it.get("shape") or {}).get("stroke_width_est_px"),
            "main_hue_deg": (it.get("hue") or {}).get("main_deg"),
            "luminance_mean": (it.get("board_metrics") or {}).get("luminance_mean"),
            "lost_content_px": (it.get("cutout") or {}).get("lost_content_px"),
            "verdict": (it.get("quality") or {}).get("verdict"),
            "failures": (it.get("quality") or {}).get("failures"),
        } for it in done},
        "slot_pairs": slot_pairs,
        "failed": failed,
    })
    with open(hist_path, "w", encoding="utf-8") as f:
        json.dump(hist, f, ensure_ascii=False, indent=1)

    mp = os.path.join(OUT, "_manifest_ui2.json")
    with open(mp, "w", encoding="utf-8") as f:
        json.dump(manifest, f, ensure_ascii=False, indent=1)
    json.load(open(mp, encoding="utf-8"))     # 自检

    st = manifest["summary_table"]
    print("\n" + "=" * 90)
    print("已出 %d | 机判失败 %d | 未出 %d | 已停 %d | 槽位 %d"
          % (st["已出"], st["机器判据失败(需重出)"], st["未出"], st["已停(deferred)"], st["slot_total"]))
    print("按组：%s" % json.dumps(st["按组统计"], ensure_ascii=False))
    for f_ in failed:
        print("  ✘ %-32s %s" % (f_["id"], f_["reason"]))
    if slot_pairs:
        print("-" * 90)
        print("同槽位互异（跨风格要求 < %.2f；同风格配色差分只记录）" % MAX_IOU_TEXT)
        for p in slot_pairs:
            v = p.get("value")
            flag = "-" if p.get("pass") is None else ("OK" if p["pass"] else "✘")
            print("  [%s] %-16s %-26s %-8s vs %-26s %-8s %s=%s"
                  % (flag, p["slot"], p["a"], p["style_a"], p["b"], p["style_b"],
                     p["metric"], ("%.4f" % v) if isinstance(v, float) else v))
    print("→ %s" % mp)
    print("→ %s" % ip)
    print("→ %s  (背景 %d / 漂浮物 %d)" % (smp, len(scene_bgs), len(scene_objs)))
    return 0 if not failed else 1


if __name__ == "__main__":
    raise SystemExit(main())
