"""概念参考图生成器：给 Lux3D image-to-3D 用的"单主体 + 纯白背景"等距/透视渲染图。

为什么自己画而不是丢一句话给文生图：
  1) 几何可控 —— 石碑总高 2.2m、岛顶平盘半径 7.5m / 顶面 y=0 这些是硬约束，
     文生图无法保证；自己画的参考图比例就是目标的真实比例。
  2) 本项目历史数据：image-to-3D 3/3 成功，纯文生 3D 只有 3/6。
  3) 可复现：参数化 + 固定随机种子，改一个数字就能重出图。

渲染管线（numpy + Pillow，无第三方 3D 库）：
  vertices(N,3) -> 相机空间 -> 透视投影 -> 面法线光照(主光+补光+青色边缘光)
  -> 按面心深度排序 painter's algorithm -> 4x 超采样多边形填充
  -> 自发光折线单独一层高斯模糊后加性合成（青色电路纹）
  -> 白背景

产出：
  assets/concept/stele_ref_v1.png        断碑/石板（正面刻痕 + 青蓝发光电路纹）
  assets/concept/stele_ref_v2.png        断碑变体（更破碎、斜切缺口、双基座）
  assets/concept/island_ref_v1.png       浮空岛 3/4 视角（平顶 + 青色环纹）
  assets/concept/island_ref_v1_top.png   浮空岛俯视（用于多视图输入）
  assets/concept/island_ref_v2.png       浮空岛变体

用法：
  <bundled-python> tools/gen3d_concept.py [all|stele|island]
"""
from __future__ import annotations

import math
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

PROJ = Path(r"D:\Users\pyz86\Desktop\AI产品\无事发生")
OUT = PROJ / "assets" / "concept"
SS = 3                      # 超采样倍率
SIZE = 1024                 # 最终输出尺寸
WHITE = np.array([255.0, 255.0, 255.0])

# ---------------- 配色（与 adventure/world.js 场景一致） ----------------
STONE = np.array([72.0, 86.0, 124.0])       # 深靛石灰（比 #1b2340 亮，贴图才不会发黑）
STONE_DARK = np.array([38.0, 48.0, 78.0])
STONE_LIGHT = np.array([104.0, 118.0, 158.0])
ROCK = np.array([52.0, 60.0, 92.0])
CYAN = np.array([111.0, 230.0, 255.0])       # #6fe6ff
CYAN_HOT = np.array([190.0, 250.0, 255.0])
VIOLET = np.array([91.0, 108.0, 255.0])      # #5b6cff


# ============================ 数学 / 相机 ============================
def norm(v):
    v = np.asarray(v, dtype=float)
    n = np.linalg.norm(v, axis=-1, keepdims=True)
    return v / np.maximum(n, 1e-9)


class Camera:
    """透视相机。pos 相机位置，target 注视点，fov_deg 竖直视场角。"""

    def __init__(self, pos, target, fov_deg=30.0, up=(0.0, 1.0, 0.0), size=SIZE, ortho=False):
        self.pos = np.asarray(pos, dtype=float)
        self.target = np.asarray(target, dtype=float)
        self.fov = math.radians(fov_deg)
        self.size = size
        self.ortho = ortho
        fwd = norm(self.target - self.pos)                     # 朝前
        right = norm(np.cross(fwd, np.asarray(up, dtype=float)))
        upv = np.cross(right, fwd)
        self.fwd, self.right, self.upv = fwd, right, upv
        # 正交模式下的世界单位/像素
        self.ortho_scale = 1.0

    def project(self, pts):
        pts = np.asarray(pts, dtype=float)
        rel = pts - self.pos
        x = rel @ self.right
        y = rel @ self.upv
        z = rel @ self.fwd                                    # 越大越远
        if self.ortho:
            s = self.size / self.ortho_scale
            sx = self.size / 2 + x * s
            sy = self.size / 2 - y * s
            return np.stack([sx, sy], axis=-1), z
        f = (self.size / 2) / math.tan(self.fov / 2)
        zz = np.maximum(z, 1e-6)
        sx = self.size / 2 + f * x / zz
        sy = self.size / 2 - f * y / zz
        return np.stack([sx, sy], axis=-1), z


# ============================ 光照 ============================
KEY = norm(np.array([0.45, 0.86, -0.75]))     # 主光（左上前）
FILL = norm(np.array([-0.80, 0.30, 0.55]))    # 补光（右后）
RIM = np.array([120.0, 220.0, 255.0])


def shade(base, nrm, centroid, cam_pos, ambient=0.34):
    base = np.asarray(base, dtype=float)
    n = norm(nrm)
    v = norm(cam_pos - centroid)
    d = max(0.0, float(n @ KEY)) * 0.95 + max(0.0, float(n @ FILL)) * 0.38 + ambient
    # 边缘光：法线与视线夹角越大越亮（青色勾边）
    rim = (1.0 - max(0.0, float(n @ v))) ** 3.2 * 0.55
    col = base * d + RIM * rim
    return np.clip(col, 0, 255)


# ============================ 场景描述 ============================
class Scene:
    def __init__(self):
        self.faces = []      # (idx tuple, rgb, tag)
        self.glow = []       # (pts3d (k,3), rgba, width)

    def quad(self, a, b, c, d, color, tag=""):
        self.faces.append(((a, b, c, d), np.asarray(color, float), tag))

    def tri(self, a, b, c, color, tag=""):
        self.faces.append(((a, b, c), np.asarray(color, float), tag))

    def poly(self, pts, color, tag=""):
        self.faces.append((tuple(pts), np.asarray(color, float), tag))

    def line(self, pts, color=CYAN, width=3, alpha=235):
        self.glow.append((np.asarray(pts, dtype=float), np.asarray(color, float), width, alpha))


def rot_y(pts, ang):
    c, s = math.cos(ang), math.sin(ang)
    R = np.array([[c, 0, s], [0, 1, 0], [-s, 0, c]], float)
    return np.asarray(pts, float) @ R.T


def rot_z(pts, ang, pivot=(0, 0, 0)):
    c, s = math.cos(ang), math.sin(ang)
    R = np.array([[c, -s, 0], [s, c, 0], [0, 0, 1]], float)
    p = np.asarray(pivot, float)
    return (np.asarray(pts, float) - p) @ R.T + p


def rot_x(pts, ang, pivot=(0, 0, 0)):
    c, s = math.cos(ang), math.sin(ang)
    R = np.array([[1, 0, 0], [0, c, -s], [0, s, c]], float)
    p = np.asarray(pivot, float)
    return (np.asarray(pts, float) - p) @ R.T + p


# ============================ 渲染 ============================
def render(scene: Scene, cam: Camera, ss=SS, path=None, glow_strength=1.0):
    out_size = cam.size          # 最终输出尺寸
    W = out_size * ss
    cam.size = W                 # 投影分辨率必须与画布一致（否则主体只占 1/ss）
    img = Image.new("RGB", (W, W), (255, 255, 255))
    draw = ImageDraw.Draw(img)

    # 收集所有面（按深度从远到近）
    items = []
    for verts, color, tag in scene.faces:
        V = np.asarray(verts, float)
        centroid = V.mean(axis=0)
        P, z = cam.project(V)
        if np.any(z <= 0.02):
            continue                                  # 在相机后面，丢掉
        nrm = np.cross(V[1] - V[0], V[2] - V[0])
        if np.linalg.norm(nrm) < 1e-12:
            continue
        view = norm(cam.pos - centroid)
        if (spin := float(norm(nrm) @ view)) <= 0.0:
            continue                                  # 背面剔除
        col = shade(color, nrm * (1 if spin > 0 else -1), centroid, cam.pos)
        items.append((float(z.mean()), P, col, tag))

    items.sort(key=lambda it: -it[0])
    for _, P, col, tag in items:
        fill = tuple(int(round(c)) for c in np.clip(col, 0, 255))
        # 同色描边 1px：相邻面片未抗锯齿会留下白缝，描边把缝封住（否则白缝会被烘进贴图）
        draw.polygon([(float(x), float(y)) for x, y in P], fill=fill, outline=fill)

    # ---- 自发光层 ----
    layer = Image.new("RGB", (W, W), (0, 0, 0))
    ld = ImageDraw.Draw(layer)
    for pts, color, width, alpha in scene.glow:
        P, z = cam.project(pts)
        if np.any(z <= 0.02):
            continue
        xy = [(float(x), float(y)) for x, y in P]
        w = max(1, int(round(width * ss / 3.0)))
        ld.line(xy, fill=tuple(int(v) for v in color), width=w, joint="curve")
        r = w * 0.9
        for x, y in xy:                                # 端点亮点
            ld.ellipse([x - r, y - r, x + r, y + r], fill=tuple(int(v) for v in color))

    blur = layer.filter(ImageFilter.GaussianBlur(radius=6 * ss / 3))
    arr = np.asarray(img, dtype=np.float32)
    hot = np.asarray(layer, dtype=np.float32)
    soft = np.asarray(blur, dtype=np.float32)
    # screen 混合，保证白背景仍是白
    add = hot * (0.85 * glow_strength) + soft * (1.35 * glow_strength)
    arr = 255.0 - (255.0 - arr) * np.clip(1.0 - add / 255.0, 0.0, 1.0)
    img = Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), "RGB")

    img = img.resize((out_size, out_size), Image.Resampling.LANCZOS)
    if path:
        path.parent.mkdir(parents=True, exist_ok=True)
        img.save(path)
        stats = analyze(img)
        print(f"已生成 {path}")
        print(f"  统计 {stats}")
    return img


def fit_camera(scene, pos, target, fov_deg, frac=0.80, size=SIZE, iterations=8):
    """沿给定方向自动调相机距离，让投影轮廓占画面约 frac（image-to-3D 主体越大越准）。"""
    target = np.asarray(target, float)
    direction = norm(np.asarray(pos, float) - target)
    pts = np.array([v for f, _, _ in scene.faces for v in f], float)
    dist = 10.0
    for _ in range(iterations):
        cam = Camera(target + direction * dist, target, fov_deg=fov_deg, size=size)
        P, z = cam.project(pts)
        if np.any(z <= 0.02):
            dist *= 1.6
            continue
        span = max(P[:, 0].max() - P[:, 0].min(), P[:, 1].max() - P[:, 1].min()) / size
        if span < 1e-9:
            break
        dist *= span / frac
    return Camera(target + direction * dist, target, fov_deg=fov_deg, size=size)


def analyze(img: Image.Image) -> dict:
    """白背景图的可验证统计（代替"肉眼"的代理指标）。"""
    a = np.asarray(img.convert("RGB"), dtype=np.int16)
    nonwhite = (a.max(axis=2) < 245) | (a.min(axis=2) < 235)
    cov = float(nonwhite.mean())
    if nonwhite.any():
        ys, xs = np.where(nonwhite)
        bbox = [int(xs.min()), int(ys.min()), int(xs.max()), int(ys.max())]
        sub = a[nonwhite]
        lum = float(sub.mean())
        cyan = float((((a[:, :, 2] > a[:, :, 0] + 45) & (a[:, :, 1] > a[:, :, 0] + 25)).mean()))
        dark = float((sub.max(axis=1) < 70).mean())
    else:
        bbox, lum, cyan, dark = None, 0.0, 0.0, 0.0
    return {
        "coverage": round(cov, 4),
        "bbox_xyxy": bbox,
        "mean_lum": round(lum, 1),
        "cyan_frac": round(cyan, 4),
        "very_dark_frac": round(dark, 3),
    }


# ============================ 石碑 ============================
def build_stele(variant=1):
    """断碑：基座 + 略倾斜石板 + 顶缘断裂 + 正面电路纹。

    规格：总高 2.2m / 宽 ~1.1m / 厚 ~0.35m，底面 y=0，正面朝 -Z。
    返回 (scene, bbox)
    """
    sc = Scene()
    rng = np.random.default_rng(7 if variant == 1 else 23)

    # ---------- 基座 ----------
    bw, bd = (1.10, 0.40) if variant == 1 else (1.16, 0.36)
    bh = 0.30 if variant == 1 else 0.26
    # 主座
    x0, x1 = -bw / 2, bw / 2
    z0, z1 = -bd / 2, bd / 2
    base_pts = np.array([
        [x0, 0, z0], [x1, 0, z0], [x1, 0, z1], [x0, 0, z1],
        [x0, bh, z0], [x1, bh, z0], [x1, bh, z1], [x0, bh, z1],
    ], float)
    # 顶面（分四块，制造石面斑驳）
    sc.poly([base_pts[4], base_pts[5], base_pts[6], base_pts[7]],
            STONE_LIGHT * 0.86, "base_top")
    sc.poly([base_pts[4], base_pts[7], [x0, bh, 0], [x1, bh, 0]], STONE_LIGHT * 0.80, "base_top2")
    for a, b, c, d, col in [
        (0, 3, 7, 4, STONE_DARK),          # -X
        (1, 2, 6, 5, STONE_DARK * 0.92),   # +X
        (0, 1, 5, 4, STONE * 0.86),        # -Z（正面，稍亮受压）
        (3, 2, 6, 7, STONE_DARK * 0.95),   # +Z
    ]:
        sc.poly([base_pts[a], base_pts[b], base_pts[c], base_pts[d]], col, "base")

    # 二层小台（收进）
    sw, sd = bw * 0.80, bd * 0.75
    y_lo, y_hi = bh, bh + 0.16
    s_pts = np.array([
        [-sw / 2, y_lo, -sd / 2], [sw / 2, y_lo, -sd / 2], [sw / 2, y_lo, sd / 2], [-sw / 2, y_lo, sd / 2],
        [-sw / 2, y_hi, -sd / 2], [sw / 2, y_hi, -sd / 2], [sw / 2, y_hi, sd / 2], [-sw / 2, y_hi, sd / 2],
    ], float)
    sc.poly([s_pts[4], s_pts[5], s_pts[6], s_pts[7]], STONE_LIGHT * 0.92, "step_top")
    for a, b, c, d, col in [
        (0, 3, 7, 4, STONE_DARK * 1.05),
        (1, 2, 6, 5, STONE_DARK),
        (0, 1, 5, 4, STONE * 0.95),
        (3, 2, 6, 7, STONE_DARK),
    ]:
        sc.poly([s_pts[a], s_pts[b], s_pts[c], s_pts[d]], col, "step")

    # ---------- 石板 ----------
    slab_w = 0.84 if variant == 1 else 0.90
    slab_t = 0.26 if variant == 1 else 0.24
    y_base = y_hi
    # 顶缘：断裂轮廓（左高右低 + 锯齿），高度是"到 y_base 的相对值"
    if variant == 1:
        tops = np.array([1.70, 1.74, 1.62, 1.66, 1.44, 1.48, 1.30])
    else:
        tops = np.array([1.52, 1.60, 1.56, 1.28, 1.34, 1.16, 1.20])
    ncol = len(tops)
    xs = np.linspace(-slab_w / 2, slab_w / 2, ncol)
    hw = slab_t / 2

    front = []   # -Z 面
    back = []    # +Z 面
    for i, (x, top) in enumerate(zip(xs, tops)):
        front.append([x, y_base + top, -hw])
        back.append([x, y_base + top, hw])
    bottom_front = [[xs[0], y_base, -hw], [xs[-1], y_base, -hw]]
    bottom_back = [[xs[0], y_base, hw], [xs[-1], y_base, hw]]

    # 底边 4 角
    fl_bl = np.array([xs[0], y_base, -hw])
    fl_br = np.array([xs[-1], y_base, -hw])
    bk_bl = np.array([xs[0], y_base, hw])
    bk_br = np.array([xs[-1], y_base, hw])

    # 正面：拆成上下两行网格（石面明暗差）
    for i in range(ncol - 1):
        a, b = np.array(front[i]), np.array(front[i + 1])
        da = np.array([xs[i], y_base, -hw]); db = np.array([xs[i + 1], y_base, -hw])
        ym_a = np.array([xs[i], y_base + (tops[i]) * 0.45, -hw])
        ym_b = np.array([xs[i + 1], y_base + (tops[i + 1]) * 0.45, -hw])
        sc.quad(a, b, ym_b, ym_a, STONE * (0.97 + 0.03 * ((i * 7) % 3)), "front")
        sc.quad(ym_a, ym_b, db, da, STONE * (0.88 + 0.03 * ((i * 5) % 3)), "front")

    # 背面
    for i in range(ncol - 1):
        a, b = np.array(back[i]), np.array(back[i + 1])
        da, db = np.array([xs[i], y_base, hw]), np.array([xs[i + 1], y_base, hw])
        sc.quad(b, a, da, db, STONE_DARK * 1.02, "back")

    # 侧面（左 -X / 右 +X）
    sc.quad(front[0], back[0], bk_bl, fl_bl, STONE_DARK * 0.95, "side")
    sc.quad(back[-1], front[-1], fl_br, bk_br, STONE_DARK * 1.05, "side")
    # 顶缘（断口面，朝上，亮）
    for i in range(ncol - 1):
        sc.quad(front[i], back[i], back[i + 1], front[i + 1], STONE_LIGHT, "break")
    # 底边补面（不可见，但保持闭合）
    sc.quad(fl_bl, fl_br, bk_br, bk_bl, STONE_DARK, "slab_bottom")

    # ---------- 倾斜 ----------
    tilt_z = 0.075 if variant == 1 else -0.09
    tilt_x = -0.045 if variant == 1 else 0.03
    pivot = np.array([0.0, y_base, 0.0])
    allpts = np.array([v for f, _, _ in sc.faces for v in f], float)
    allpts = rot_z(allpts, tilt_z, pivot)
    allpts = rot_x(allpts, tilt_x, pivot)
    dy = float(-allpts[:, 1].min())          # 倾斜会让底角扎到地面以下，抬回来
    allpts[:, 1] += dy
    # 重写回 faces（点顺序不变）
    k = 0
    new_faces = []
    for verts, color, tag in sc.faces:
        m = len(verts)
        new_faces.append((tuple(allpts[k:k + m]), color, tag))
        k += m
    sc.faces = new_faces

    # 变换矩阵（供刻痕用同一变换）
    def T(pts):
        p = np.asarray(pts, float)
        p = rot_z(p, tilt_z, pivot)
        p = rot_x(p, tilt_x, pivot)
        p[:, 1] += dy
        return p

    # ---------- 正面刻痕 / 电路纹 ----------
    fz = -hw - 0.004
    # 竖向电路主线（碑文被抹去后残留的"电路脊"）
    spine_x = 0.06
    sc.line(T([[spine_x, y_base + 0.10, fz], [spine_x, y_base + 1.62, fz]]), CYAN, width=2.6, alpha=255)
    # 横向碑文行：断断续续的短划（抹音者抹过的碑文）
    rng = np.random.default_rng(11 if variant == 1 else 29)
    rows = [0.34, 0.52, 0.70, 0.88, 1.06, 1.24, 1.42]
    for idx, y in enumerate(rows):
        x = -0.30
        while x < 0.30:
            seg = float(rng.uniform(0.05, 0.13))
            gap = float(rng.uniform(0.02, 0.07))
            if rng.random() < 0.72:
                sc.line(T([[x, y_base + y, fz], [x + seg, y_base + y, fz]]), CYAN, width=2.2, alpha=225)
            x += seg + gap
    # 圆形印记（"抹除"的印）
    cy = y_base + 1.50
    ring = [[0.0 + 0.115 * math.cos(t), cy + 0.115 * math.sin(t), fz]
            for t in np.linspace(0, 2 * math.pi, 29)]
    sc.line(T(ring), CYAN_HOT, width=3.0, alpha=255)
    sc.line(T([[0.0, cy - 0.055, fz], [0.0, cy + 0.055, fz]]), CYAN_HOT, width=2.6, alpha=255)
    # 沿断裂顶缘的余亮（"边缘还在亮暗"）
    edge = [[xs[i], y_base + tops[i] + 0.006, -hw - 0.004] for i in range(ncol)]
    sc.line(T(edge), CYAN, width=2.6, alpha=255)
    # 侧面裂纹（不发光，用暗线用发光表示微弱余亮）
    crack = [[-0.24, y_base + 0.95, fz], [-0.14, y_base + 0.72, fz], [-0.20, y_base + 0.52, fz],
             [-0.08, y_base + 0.36, fz]]
    sc.line(T(crack), CYAN * 0.85, width=1.8, alpha=170)
    if variant == 2:
        crack2 = [[0.26, y_base + 1.30, fz], [0.16, y_base + 1.02, fz], [0.24, y_base + 0.84, fz]]
        sc.line(T(crack2), CYAN * 0.9, width=1.8, alpha=180)

    # 基座顶沿的微光（把立面与座子绑定成一个整体）
    sc.line(T([[-bw * 0.42, bh + 0.005, -sd / 2], [bw * 0.42, bh + 0.005, -sd / 2]]), CYAN * 0.8, width=2.0, alpha=170)

    # bbox
    pts = np.array([v for f, _, _ in sc.faces for v in f], float)
    bbox = {"min": pts.min(axis=0).tolist(), "max": pts.max(axis=0).tolist()}
    return sc, bbox


# ============================ 浮空岛 ============================
def build_island(variant=1, segments=64):
    """浮空岛平台：平顶盘（半径 7.5m，顶面 y=0）+ 破碎边缘 + 悬浮碎块。

    规格：顶面平整 y=0；总高 ~5m；整体宽 ~16m。
    """
    sc = Scene()
    rng = np.random.default_rng(101 if variant == 1 else 202)
    R = 7.5
    seg = segments

    # ---- 顶盘外缘半径（带缺口，模拟断边） ----
    angs = np.linspace(0, 2 * math.pi, seg, endpoint=False)
    rim = []
    for i, a in enumerate(angs):
        base = R - 0.08 - 0.10 * abs(math.sin(a * 3.0 + 0.7))
        if variant == 1:
            if i in (7, 8, 9, 30, 31, 52):
                base -= 0.55            # 断口
            elif i in (20, 44):
                base -= 0.28
        else:
            if i % 11 in (0, 1):
                base -= 0.62
            elif i % 7 == 3:
                base -= 0.22
        rim.append(base)
    rim = np.array(rim)
    # 平滑一下，避免锯齿过于尖锐
    rim = (np.roll(rim, 1) + rim * 2 + np.roll(rim, -1)) / 4.0

    deck_top = 0.0
    deck_bot = -0.72 if variant == 1 else -0.60

    # ---- 顶面：环形网格，全在 y=0（保证平整） ----
    rings = [0.0, 1.6, 3.1, 4.6, 6.0, 7.05]
    radii_per_ring = []
    for ri, rr in enumerate(rings):
        if ri == len(rings) - 1:
            rs = rim.copy()                                   # 外缘与断口一致
        else:
            rs = np.full(seg, rr)
        radii_per_ring.append(rs)

    pts_ring = []
    for rs in radii_per_ring:
        pts_ring.append(np.stack([rs * np.cos(angs), np.full(seg, deck_top), rs * np.sin(angs)], axis=1))

    # 中心点
    center = np.array([0.0, deck_top, 0.0])
    # 中心扇（绕序必须与环形网格一致，否则法线朝 -Y 会被背面剔除留下白洞）
    for i in range(seg):
        j = (i + 1) % seg
        sc.tri(center, pts_ring[1][j], pts_ring[1][i], STONE * (0.96 + 0.04 * (i % 3)), "deck")
    for ri in range(1, len(pts_ring) - 1):
        A, B = pts_ring[ri], pts_ring[ri + 1]
        for i in range(seg):
            j = (i + 1) % seg
            c = STONE * (0.88 + 0.10 * ((i * 3 + ri * 5) % 4) / 3.0)
            sc.quad(A[i], A[j], B[j], B[i], c, "deck")

    # ---- 侧壁：从顶盘外缘往下 0.7m（破碎岩石带） ----
    rim_top = pts_ring[-1]
    rim_bot = []
    for i in range(seg):
        r = rim[i] * (1.015 if variant == 1 else 1.0)
        yb = deck_bot + 0.05 * math.sin(angs[i] * 5.0 + 1.0)
        rim_bot.append(np.array([r * math.cos(angs[i]), yb, r * math.sin(angs[i])]))
    rim_bot = np.array(rim_bot)
    for i in range(seg):
        j = (i + 1) % seg
        sc.quad(rim_top[i], rim_top[j], rim_bot[j], rim_bot[i], ROCK * (0.8 + 0.2 * (i % 2)), "rim")

    # ---- 岛体：向下收的锯齿岩体 ----
    body_rings = [
        (-0.72, 0.995), (-1.55, 0.93), (-2.35, 0.78), (-3.10, 0.58),
        (-3.85, 0.36), (-4.45, 0.16),
    ]
    body_pts = []
    for k, (y, f) in enumerate(body_rings):
        row = []
        for i in range(seg):
            a = angs[i]
            rr = rim[i] * f * (1.0 + 0.035 * math.sin(a * 9.0 + k * 1.7) + 0.02 * math.cos(a * 17.0 - k))
            yy = y + 0.02 * math.sin(a * 11.0 + k * 2.3)
            row.append(np.array([rr * math.cos(a), yy, rr * math.sin(a)]))
        body_pts.append(np.array(row))
    # 首环接 rim_bot
    body_pts.insert(0, rim_bot)
    for k in range(len(body_pts) - 1):
        A, B = body_pts[k], body_pts[k + 1]
        for i in range(seg):
            j = (i + 1) % seg
            base = ROCK * (0.62 + 0.30 * (k / 6.0))
            c = base * (0.86 + 0.28 * ((i * 5 + k * 3) % 4) / 3.0)
            sc.quad(A[i], A[j], B[j], B[i], c, "body")
    # 封底（尖锥）
    tip = np.array([0.0, -5.05 if variant == 1 else -4.75, 0.0])
    last = body_pts[-1]
    for i in range(seg):
        j = (i + 1) % seg
        sc.tri(last[i], last[j], tip, ROCK * 0.55, "body")

    # ---- 底部悬浮碎块（贴在模型里，保证"浮空碎块"视觉） ----
    chunks = [
        (0.9, 3.4, -2.9, 0.52, 0.30), (2.3, 4.1, -3.5, 0.38, 0.22),
        (4.0, 3.0, -4.1, 0.62, 0.26), (5.4, 4.6, -2.6, 0.30, 0.18),
        (1.7, 5.2, -4.3, 0.42, 0.20), (3.3, 5.5, -2.1, 0.26, 0.16),
    ]
    for (rad, ang, y, size, squash) in chunks:
        cx, cz = rad * math.cos(ang), rad * math.sin(ang)
        cy = y
        sc_poly = []
        n = 7
        ring_a = [(cx + size * math.cos(2 * math.pi * k / n), cy + 0.18 * size * math.sin(3 * k), cz + size * math.sin(2 * math.pi * k / n)) for k in range(n)]
        top = np.array([cx, cy + size * 0.75 * squash, cz])
        bot = np.array([cx, cy - size * 0.95 * squash, cz])
        for k in range(n):
            a1 = np.array(ring_a[k]); a2 = np.array(ring_a[(k + 1) % n])
            sc.tri(a1, a2, top, ROCK * (0.75 + 0.2 * (k % 2)), "chunk")
            sc.tri(a2, a1, bot, ROCK * (0.5 + 0.15 * (k % 2)), "chunk")

    # ---- 顶面发光环纹 + 径向刻度（青色） ----
    def ringline(r, width, color=CYAN, alpha=240, dash=None):
        n = max(48, int(r * 16))
        pts = []
        for t in np.linspace(0, 2 * math.pi, n):
            pts.append([r * math.cos(t), deck_top + 0.006, r * math.sin(t)])
        if dash is None:
            sc.line(pts, color, width=width, alpha=alpha)
        else:
            # 断续弧（被抹除的纹路）
            for k in range(dash):
                if k % 3 == 1:
                    continue
                a0 = 2 * math.pi * k / dash
                a1 = 2 * math.pi * (k + 0.66) / dash
                seg_pts = [[r * math.cos(a0 + (a1 - a0) * u / 6), deck_top + 0.006,
                            r * math.sin(a0 + (a1 - a0) * u / 6)] for u in range(7)]
                sc.line(seg_pts, color, width=width, alpha=alpha)

    ringline(1.55, 2.4)
    ringline(3.05, 3.2)
    ringline(4.55, 2.6, dash=16)
    ringline(6.35, 2.2, dash=24)
    ringline(7.12, 2.0, color=VIOLET, alpha=200, dash=32)
    # 径向刻度
    for k in range(12):
        a = 2 * math.pi * k / 12 + math.pi / 24
        r0, r1 = 3.05, 4.55
        sc.line([[r0 * math.cos(a), deck_top + 0.006, r0 * math.sin(a)],
                 [r1 * math.cos(a), deck_top + 0.006, r1 * math.sin(a)]], CYAN * 0.9, width=1.8, alpha=170)
    # 中心印记
    sc.line([[0.42 * math.cos(t), deck_top + 0.006, 0.42 * math.sin(t)] for t in np.linspace(0, 2 * math.pi, 25)],
            CYAN_HOT, width=2.6)
    # 岛缘勾边光
    edge_pts = [[rim[i] * math.cos(angs[i]), deck_top + 0.004, rim[i] * math.sin(angs[i])] for i in range(seg)]
    edge_pts.append(edge_pts[0])
    sc.line(edge_pts, CYAN, width=2.2, alpha=230)

    pts = np.array([v for f, _, _ in sc.faces for v in f], float)
    bbox = {"min": pts.min(axis=0).tolist(), "max": pts.max(axis=0).tolist()}
    return sc, bbox


# ============================ 主流程 ============================
def do_stele():
    for variant, name in ((1, "stele_ref_v1.png"), (2, "stele_ref_v2.png")):
        sc, bbox = build_stele(variant)
        print(f"石碑 v{variant} bbox min={np.round(bbox['min'], 3)} max={np.round(bbox['max'], 3)}")
        size = np.array(bbox["max"]) - np.array(bbox["min"])
        print(f"  尺寸 W×H×D = {size[0]:.2f} × {size[1]:.2f} × {size[2]:.2f} m")
        pos = (-2.55, 1.95, -3.55) if variant == 1 else (2.45, 1.80, -3.65)
        cam = fit_camera(sc, pos, (0.0, 1.10, 0.0), fov_deg=26.5, frac=0.86)
        render(sc, cam, path=OUT / name)


def do_island():
    # 3/4 视角
    sc, bbox = build_island(1)
    size = np.array(bbox["max"]) - np.array(bbox["min"])
    print(f"岛 v1 bbox min={np.round(bbox['min'], 3)} max={np.round(bbox['max'], 3)}")
    print(f"  尺寸 W×H×D = {size[0]:.2f} × {size[1]:.2f} × {size[2]:.2f} m")
    cam = fit_camera(sc, (12.5, 11.0, -19.5), (0.0, -1.45, 0.0), fov_deg=34.0, frac=0.88)
    render(sc, cam, path=OUT / "island_ref_v1.png")

    # 俯视（多视图输入，强调平顶圆盘）
    cam_top = fit_camera(sc, (0.05, 26.0, 0.02), (0.0, 0.0, 0.0), fov_deg=34.0, frac=0.88)
    render(sc, cam_top, path=OUT / "island_ref_v1_top.png")

    # 变体 2
    sc2, bbox2 = build_island(2)
    print(f"岛 v2 bbox min={np.round(bbox2['min'], 3)} max={np.round(bbox2['max'], 3)}")
    cam2 = fit_camera(sc2, (-13.5, 10.0, -18.0), (0.0, -1.35, 0.0), fov_deg=34.0, frac=0.88)
    render(sc2, cam2, path=OUT / "island_ref_v2.png")


if __name__ == "__main__":
    what = sys.argv[1] if len(sys.argv) > 1 else "all"
    if what in ("all", "stele"):
        do_stele()
    if what in ("all", "island"):
        do_island()
