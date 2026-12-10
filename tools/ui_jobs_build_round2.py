#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""第二轮 UI 素材的任务清单生成器（提示词可审计，避免手写超长 JSON 出错）。

产出三个 jobs 文件，供 `tools/ui_gen_2d.py --jobs <file>` 使用：
  tools/ui_jobs_digits_v2.json    10 个数字，**一张图只画一个数字**（task-13 优先级 1）
  tools/ui_jobs_emotion_v2.json   情绪中/低两档重设计，形状明显不同（优先级 2）
  tools/ui_jobs_faces_v1.json     阿琉/聆月/铎 × 平静/开心/难过 = 9 张表情胸像（优先级 3）

为什么数字要一张图一个（写进提示词设计里，不是偷懒）：
  v1 用 5×2 sheet，实测 8 与 9 的 alpha 掩膜 IoU=0.9326、3 与 4 =0.88（互异数字对普遍 0.42~0.78）。
  同一画布里放十个数，模型会倾向复用同一套笔画模板。
  换成"一图一字 + 逐字描述笔画结构"，把区分信息压进单张图的提示词里，才是对症的做法。
"""
from __future__ import annotations

import json
import os

HERE = os.path.dirname(os.path.abspath(__file__))

# ---------------------------------------------------------------- 公共部分

STYLE = ("单体游戏 UI 字形，纯白背景，无投影、无地面、无阴影、无其他图形、无文字说明、无水印。"
         "深靛蓝色 #141a33 实心填充，外圈青蓝色 #6fe6ff 发光描边，粗体无衬线字形，"
         "扁平硬边，正视角，无 3D 透视、无立体浮雕、无渐变。")

NEG_DIGIT = ("多个数字,第二个数字,成排数字,文字说明,字母,标题,阴影,投影,地面,渐变背景,暗角,"
             "水印,3D 立体,浮雕,金属质感,手写体,连笔,艺术字变形,模糊,低分辨率,人物")

# 每个数字的"笔画结构描述" —— 目的是把它和最容易混的那个数字显式区分开。
DIGITS = {
    "0": ("数字零：一个竖直方向略长的闭合椭圆环，环带粗细均匀，"
          "中间是完全镂空的椭圆形空白，环上没有断口、没有腰部收窄"),
    "1": ("数字一：一条粗壮的竖直线作为主干，顶端向左下有一个短小的斜向起笔，"
          "底部有一条短横线作为衬线，整体没有闭合的环"),
    "2": ("数字二：上半部分是一条向右开口的大半圆弧，弧线末端向左下折成一条斜线，"
          "底部是一条水平横线，整体没有闭合的环，也没有竖直主干"),
    "3": ("数字三：由上下两段向右开口的圆弧组成，两个圆弧在中间向内收拢相接，"
          "左侧完全开口，整个字形没有任何竖直笔画，也没有闭合环"),
    "4": ("数字四：由一条水平的短横线、一条竖直主干和一条贯穿全高的长竖线组成，"
          "呈开放式的三角形结构，左侧开口，整个字形没有弧度、没有闭合环"),
    "5": ("数字五：顶部是一条水平横线，从它的左端向下引出一小段竖直主干，"
          "下半部分向右鼓出一条大的半圆弧并收在左下，整个字形没有闭合环"),
    "6": ("数字六：从右上方向左下方画出一条大弧线，弧线在底部卷成一个闭合的圆环，"
          "闭合圆环位于字形的下半部，上半部只有一条弧形的竖笔，没有第二个圆环"),
    "7": ("数字七：顶部是一条水平横线，从这条横线的右端引出一条向左下方倾斜的长斜线，"
          "整个字形只有一横一斜两笔，没有任何闭合环、没有竖直主干"),
    "8": ("数字八：由上下两个闭合圆环垂直堆叠组成，两个环在中间以一条细腰相连，"
          "上面那个环略小、下面那个环略大，整体左右对称"),
    "9": ("数字九：字形上半部是一个闭合的圆环，从这个圆环的右下角引出一条竖直向下的长直线尾巴，"
          "尾巴在圆环的右侧而不是正中，下半部是开放的、没有第二个圆环"),
}

# 情绪：要求"形状明显不同"，不靠表情细节拉开
EMOTIONS = {
    "mid": ("单体游戏 UI 情绪指示器，纯白背景，无投影、无地面、无阴影、无文字水印。"
            "画面正中是一个**开口向上的半圆环形**徽章：只有下半圈是一段粗的圆弧环带，"
            "上半圈完全断开、留出大缺口，整体像一个缺口朝上的马蹄铁，中间是空的。"
            "环带为深靛蓝色 #141a33 实心填充，外缘一圈青蓝色 #6fe6ff 发光描边；"
            "环带内侧正中央有一个小小的水平短横线作为平静的表情。"
            "扁平化 UI 风格，硬边，正视角，无 3D 透视、无渐变。图形完整居中，外径占画面 70%，四周留白。"),
    "low": ("单体游戏 UI 情绪指示器，纯白背景，无投影、无地面、无阴影、无文字水印。"
            "画面正中是一个**碎裂的圆盘**徽章：主体是一个深靛蓝色 #141a33 实心圆盘，"
            "但圆盘的右上角被一块楔形的锯齿状缺口整块咬掉，缺口的边缘呈不规则锯齿崩裂状，"
            "另外从缺口向圆盘内部延伸出两道细的裂纹，整体是一个残缺、破碎的圆盘，不是完整的圆。"
            "圆盘外缘与缺口边缘都有青蓝色 #6fe6ff 发光描边；圆盘内偏左下方有一个小小的下垂弧线作为难过的表情。"
            "扁平化 UI 风格，硬边，正视角，无 3D 透视、无渐变、无血腥。图形完整居中，外径占画面 70%，四周留白。"),
}

# 三位角色（描述取自《美术资产与3D生成指南》§5.3 与《2D概念图报告》§4.1，保持与既有 3D 模型一致）
ROLES = {
    "aliu": ("阿琉",
             "short messy orange hair with an undercut and a yellow streak, amber eyes, "
             "a tilted orange cap, an oversized orange-and-white hoodie with graffiti"),
    "lingyue": ("聆月",
                "very long silver-white hair with a single side braid, pale moon-blue eyes, "
                "layered cream and mist-blue gown with a gauze shawl, wind-chime bracelet"),
    "duo": ("铎",
            "short silver-white bob hair with one long thin braid tied by a small brass tuning fork, "
            "pale moon-blue eyes, a high-collar dark indigo conductor long coat with cream lining, "
            "brass tuning fork pendant and a cracked three-shard musical-note pendant"),
}

EXPR = {
    "calm": ("平静", "a calm neutral expression, relaxed lips slightly closed, steady eyes looking at the camera, no smile"),
    "happy": ("开心", "a bright cheerful smile with the mouth clearly open, eyes curved slightly upward, lively and warm"),
    "sad": ("难过", "a sad downcast expression, mouth corners turned down in a slight frown, eyebrows raised slightly inward, eyes lowered"),
}

FACE_HEAD = ("动漫赛璐璐风格的少女角色正面胸像（从头顶到胸口以上），"
             "纯白背景，无投影、无地面、无阴影、无文字水印、无边框。"
             "人物绝对正面、面朝镜头、双肩对称、居中构图，构图统一：头顶距画面上边约 12%，"
             "人物主体占画面高度约 72%、水平居中。7 头身比例，正常头肩比，"
             "扁平赛璐璐上色，青蓝色 #6fe6ff 的轮廓光打在头发与肩线上，背景纯白。")

NEG_FACE = ("阴影,投影,地面,渐变背景,暗角,水印,文字,边框,多个角色,半身以下,全身,侧脸,背影,"
            "写实照片,3D 透视,厚涂,多人,手部特写,模糊,低分辨率,畸形,多余肢体")


def digit_jobs():
    jobs = []
    for i, d in enumerate("0123456789"):
        jobs.append({
            "name": "ui_digit_%s_v2" % d,
            "group": 1,
            "out": "assets/ui/raw/v2/ui_digit_%s_v2.png" % d,
            "size": "1024x1024",
            "downscale_to": 256,
            "seed": 9500 + i,
            "note": "连击/进度数字 0~9 逐张出图（编号 %s）" % d,
            "prompt": STYLE + "画面正中画一个阿拉伯数字，即" + DIGITS[d] + "。"
                      "数字完整居中，字形高度约占画面 60%，四周留白充足、不贴边。"
                      "画面中只有这一个数字，不出现任何其他数字、字母或装饰。",
            "negative": NEG_DIGIT,
        })
    return {"_meta": {
        "title": "连击数字 0~9 · 逐张出图（task-13 优先级 1）",
        "why": ("v1 的 5×2 sheet 里 8 与 9 的 alpha 掩膜 IoU=0.9326、3 与 4=0.88。"
                "同画布十个数字会让模型复用同一套笔画模板，改为一张图一个数字。"),
        "judge": "任意两张 alpha IoU < 0.80；每张单主体、居中、无贴边",
    }, "jobs": jobs}


def emotion_jobs():
    jobs = []
    for i, k in enumerate(("mid", "low")):
        label = "中档" if k == "mid" else "低档"
        jobs.append({
            "name": "ui_emotion_trust_%s_v2" % k,
            "group": 2,
            "out": "assets/ui/raw/v2/ui_emotion_trust_%s_v2.png" % k,
            "size": "1024x1024",
            "downscale_to": 256,
            "seed": 9600 + i,
            "note": "情绪/信任指示器 · %s（重设计，形状与高档实心圆盘明显不同）" % label,
            "prompt": EMOTIONS[k],
            "negative": ("阴影,投影,地面,渐变背景,暗角,文字,数字,水印,多余图标,完整圆盘,"
                         "写实人脸,照片,3D 透视,立体浮雕,血腥,恐怖,模糊,低分辨率"),
        })
    return {"_meta": {
        "title": "情绪指示器中/低档重设计（task-13 优先级 2）",
        "why": ("v1 中/低两档 alpha IoU=0.846，外形同为圆徽章、差异只在表情细节，48px 下难分辨。"
                "改为形状本身不同：高档=实心圆盘（沿用 v1），中档=开口向上的半圆环，低档=碎裂缺口圆盘。"),
        "judge": "中/低 alpha IoU < 0.65（并附三档两两全表）",
    }, "jobs": jobs}


def face_jobs():
    jobs = []
    i = 0
    for rk, (rname, rdesc) in ROLES.items():
        for ek, (ename, edesc) in EXPR.items():
            jobs.append({
                "name": "ui_face_%s_%s_v1" % (rk, ek),
                "group": 3,
                "out": "assets/ui/raw/v2/ui_face_%s_%s_v1.png" % (rk, ek),
                "size": "1024x1024",
                "downscale_to": 256,
                "seed": 9700 + i,
                "note": "%s · %s（对话头像表情差分）" % (rname, ename),
                "prompt": FACE_HEAD + "角色是" + rname + "：" + rdesc + "。表情：" + edesc + "。",
                "negative": NEG_FACE,
            })
            i += 1
    return {"_meta": {
        "title": "三角色表情差分（task-13 优先级 3）",
        "why": ("阿琉/聆月/铎 当前 0 张表情，对话头像只能全用律析那张，换人说话会穿帮。"
                "每人 3 档、纯白底、正面胸像、统一规格（同一段 framing 描述 + 同一尺寸）。"),
        "judge": "9 张尺寸一致；同角色三档构图相近（bbox 宽高比/质心接近）；不同角色可区分（像素差异）",
    }, "jobs": jobs}


def main() -> int:
    for fname, data in (("ui_jobs_digits_v2.json", digit_jobs()),
                        ("ui_jobs_emotion_v2.json", emotion_jobs()),
                        ("ui_jobs_faces_v1.json", face_jobs())):
        p = os.path.join(HERE, fname)
        with open(p, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=1)
        print("%-28s %d 个任务 → %s" % (fname, len(data["jobs"]), p))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
