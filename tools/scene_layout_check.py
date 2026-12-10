"""场景预览图的程序化体检（无需人眼）：亮度、内容覆盖率、是否空图/过曝、构图是否被切边。

用途：本会话里 assembly 无法把图片读进上下文，因此用可量化的指标替代肉眼检查：
  - mean/max 亮度：判断曝光是否合理（太暗 <18，过曝 >200）
  - content_ratio：与四角背景色差异明显的像素占比（<0.5% 视为空图）
  - content_bbox：内容外接框，若紧贴画面边缘则可能有构件被切掉
  - dark_ratio / bright_ratio：暗部/高光占比
用普通 python 跑（需要 Pillow）：
  python tools/scene_layout_check.py models/scenes/preview_island_a.png ...
"""
import json
import os
import sys

from PIL import Image, ImageChops


def analyze(path):
    im = Image.open(path).convert("RGB")
    w, h = im.size
    px = im.load()
    # 背景色取四角中位数
    corners = [px[2, 2], px[w - 3, 2], px[2, h - 3], px[w - 3, h - 3]]
    bg = tuple(sorted(c[i] for c in corners)[len(corners) // 2] for i in range(3))

    small = im.resize((min(w, 640), max(1, int(min(w, 640) * h / w))), Image.BILINEAR)
    sw, sh = small.size
    sp = small.load()
    n = sw * sh
    total_lum = 0.0
    dark = 0
    bright = 0
    content = 0
    minx, miny, maxx, maxy = sw, sh, -1, -1
    for y in range(sh):
        for x in range(sw):
            r, g, b = sp[x, y]
            lum = 0.2126 * r + 0.7152 * g + 0.0722 * b
            total_lum += lum
            if lum < 12:
                dark += 1
            if lum > 235:
                bright += 1
            if (abs(r - bg[0]) + abs(g - bg[1]) + abs(b - bg[2])) > 26:
                content += 1
                if x < minx:
                    minx = x
                if x > maxx:
                    maxx = x
                if y < miny:
                    miny = y
                if y > maxy:
                    maxy = y
    bbox = None
    edge_touch = None
    if content > 0:
        # 换算回原图比例
        sx, sy = w / sw, h / sh
        bbox = [round(minx * sx), round(miny * sy), round(maxx * sx), round(maxy * sy)]
        edge_touch = {
            "left": minx <= 1, "right": maxx >= sw - 2,
            "top": miny <= 1, "bottom": maxy >= sh - 2,
        }
    return {
        "file": os.path.basename(path),
        "size": [w, h],
        "bg": list(bg),
        "mean_lum": round(total_lum / n, 1),
        "dark_ratio": round(dark / n, 4),
        "bright_ratio": round(bright / n, 4),
        "content_ratio": round(content / n, 4),
        "content_bbox": bbox,
        "edge_touch": edge_touch,
        "bytes": os.path.getsize(path),
    }


def verdict(a):
    """给出机器可读的判定。注意：物体特写铺满画面是正常的，只有
    「内容没铺满却贴边」才说明有构件被切掉。"""
    issues = []
    if a["content_ratio"] < 0.005:
        issues.append("空图嫌疑（内容像素 <0.5%）")
    if a["mean_lum"] < 16:
        issues.append("整体过暗（mean_lum < 16）")
    if a["mean_lum"] > 205:
        issues.append("整体过曝（mean_lum > 205）")
    if a["content_ratio"] > 0.995:
        issues.append("内容铺满 99.5% 以上（可能没拍到背景，取景过紧）")
    w, h = a["size"]
    bbox = a.get("content_bbox")
    et = a.get("edge_touch") or {}
    if bbox:
        cw = (bbox[2] - bbox[0]) / float(w)
        ch = (bbox[3] - bbox[1]) / float(h)
        if cw < 0.88 and (et.get("left") or et.get("right")):
            issues.append("横向贴边但内容未铺满（疑似左右被裁切） cw=%.2f" % cw)
        if ch < 0.88 and (et.get("top") or et.get("bottom")):
            issues.append("纵向贴边但内容未铺满（疑似上下被裁切） ch=%.2f" % ch)
        if cw < 0.25 or ch < 0.25:
            issues.append("主体过小（内容宽度或高度 <25%）")
    return issues


def main():
    if len(sys.argv) < 2:
        print(__doc__)
        return 2
    out = []
    for p in sys.argv[1:]:
        if not os.path.exists(p):
            out.append({"file": p, "error": "not found"})
            continue
        a = analyze(p)
        a["issues"] = verdict(a)
        a["ok"] = not a["issues"]
        out.append(a)
    print(json.dumps(out, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
