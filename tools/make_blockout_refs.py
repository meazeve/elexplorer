"""生成草模参考图（给 image-to-3D 用）。

思路：image-to-3D 对"单主体、干净背景"成功率高得多（本项目角色 3/3 成功，
而 text-to-3D 只有 3/6）。所以先自己画一张等距灰盒参考图，再喂给 Lux3D。

产出：
  assets/blockout/ref_platform.png   圆形石台（等距视图）
  assets/blockout/ref_pillar.png     断裂石柱
  assets/blockout/ref_wall.png       攀爬墙
"""
from pathlib import Path
from PIL import Image, ImageDraw

PROJ = Path(r"D:\Users\pyz86\Desktop\AI产品\无事发生")
OUT = PROJ / "assets" / "blockout"
OUT.mkdir(parents=True, exist_ok=True)

SIZE = 1024
BG = (255, 255, 255)
FACE_TOP = (196, 200, 210)
FACE_LEFT = (150, 156, 170)
FACE_RIGHT = (120, 126, 142)
EDGE = (70, 76, 90)
GLOW = (110, 220, 255)


def iso(x, y, z, scale=1.0, ox=0.0, oy=0.0):
    """等距投影：3D → 2D"""
    px = (x - z) * 0.866 * scale + SIZE / 2 + ox
    py = ((x + z) * 0.5 - y) * scale + SIZE / 2 + oy
    return (px, py)


def draw_prism(d, cx, cy, cz, w, h, dp, scale):
    """画一个立方体（三面可见）"""
    x0, x1 = cx - w / 2, cx + w / 2
    z0, z1 = cz - dp / 2, cz + dp / 2
    y0, y1 = cy, cy + h

    # 顶面
    top = [iso(x0, y1, z0, scale), iso(x1, y1, z0, scale),
           iso(x1, y1, z1, scale), iso(x0, y1, z1, scale)]
    d.polygon(top, fill=FACE_TOP, outline=EDGE)
    # 左面
    left = [iso(x0, y0, z1, scale), iso(x0, y1, z1, scale),
            iso(x0, y1, z0, scale), iso(x0, y0, z0, scale)]
    d.polygon(left, fill=FACE_LEFT, outline=EDGE)
    # 右面
    right = [iso(x1, y0, z1, scale), iso(x1, y1, z1, scale),
             iso(x1, y1, z0, scale), iso(x1, y0, z0, scale)]
    d.polygon(right, fill=FACE_RIGHT, outline=EDGE)


def draw_disc(d, cx, cy, cz, r, thickness, scale, segments=28):
    """画一个圆柱圆盘（顶面 + 侧面）"""
    top_pts = []
    bot_pts = []
    for i in range(segments):
        a = 2 * 3.14159265 * i / segments
        x = cx + r * __import__("math").cos(a)
        z = cz + r * __import__("math").sin(a)
        top_pts.append(iso(x, cy + thickness, z, scale))
        bot_pts.append(iso(x, cy, z, scale))
    d.polygon(top_pts, fill=FACE_TOP, outline=EDGE)
    # 侧面（下半圈）
    for i in range(segments):
        j = (i + 1) % segments
        quad = [bot_pts[i], top_pts[i], top_pts[j], bot_pts[j]]
        # 只画朝外的面（简单判断：y 坐标在下半部）
        if (top_pts[i][1] + top_pts[j][1]) / 2 > SIZE / 2:
            d.polygon(quad, fill=FACE_LEFT, outline=EDGE)


def canvas():
    im = Image.new("RGB", (SIZE, SIZE), BG)
    return im, ImageDraw.Draw(im)


def ref_platform():
    """圆形石台 + 四根断柱"""
    im, d = canvas()
    scale = 62
    draw_disc(d, 0, 0, 0, 1.0, 0.18, scale)
    import math
    for i in range(4):
        a = 2 * math.pi * i / 4 + 0.4
        x = math.cos(a) * 0.78
        z = math.sin(a) * 0.78
        h = 0.30 + (i % 2) * 0.18
        draw_prism(d, x, 0.18, z, 0.16, h, 0.16, scale)
    # 中心发光环
    ring = []
    for i in range(24):
        a = 2 * math.pi * i / 24
        ring.append(iso(0.62 * math.cos(a), 0.19, 0.62 * math.sin(a), scale))
    ring.append(ring[0])
    d.line(ring, fill=GLOW, width=5)
    p = OUT / "ref_platform.png"
    im.save(p)
    print("已生成", p)


def ref_pillar():
    """单根断裂石柱（近景主体）"""
    im, d = canvas()
    scale = 150
    draw_prism(d, 0, 0, 0, 0.42, 1.5, 0.42, scale)
    # 顶部断口（几个小方块，示意锯齿）
    import math
    for i in range(5):
        a = 2 * math.pi * i / 5
        draw_prism(d, 0.13 * math.cos(a), 1.5, 0.13 * math.sin(a), 0.12, 0.1 + (i % 2) * 0.07, 0.12, scale)
    p = OUT / "ref_pillar.png"
    im.save(p)
    print("已生成", p)


def ref_wall():
    """攀爬墙（带横向抓条）"""
    im, d = canvas()
    scale = 105
    draw_prism(d, 0, 0, 0, 1.7, 1.5, 0.22, scale)
    # 抓条
    for i in range(4):
        y = 0.18 + i * 0.34
        draw_prism(d, 0, y, 0.14, 1.3, 0.07, 0.06, scale)
    p = OUT / "ref_wall.png"
    im.save(p)
    print("已生成", p)


if __name__ == "__main__":
    ref_platform()
    ref_pillar()
    ref_wall()
