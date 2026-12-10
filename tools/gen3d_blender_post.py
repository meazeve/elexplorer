"""Blender 后处理：把 AI 生成的 GLB 归一化成项目硬约束的资产。

为什么用 Blender 而不是手写 GLB 解析：
  - 需要按"顶点级"钳制/吸附（岛顶压平），还要保留 UV/贴图/材质；
  - glTF 导入导出会正确处理 Y-up ↔ Z-up（Blender 内部 +Z 向上，glTF 是 +Y 向上），
    手写二进制编辑容易在轴向和 accessor 上出错；
  - 需要重算法线（压平后原自定义法线会错），Blender 一行搞定。

模式：
  stele   底面对齐 y=0(z=0)、总高 2.2m、XZ 居中、朝 -Z
  island  顶面钳到 y=0、可行走平盘半径目标 7.5m、整体高度 3~6m、XZ 居中
  measure 只测量不改动（输出 JSON）

用法：
  blender.exe -b --python tools/gen3d_blender_post.py -- \
      --in raw.glb --out final.glb --mode island --json report.json
可选：
  --yaw DEG         绕竖直轴额外旋转（正面朝 -Z 用）
  --height M        stele 总高，默认 2.2
  --flat-radius M   island 平盘目标半径，默认 7.5
  --max-height M    island 总高上限，默认 6.0
  --flatten-tol M   判定"已在平面内"的容差，默认 0.03
  --tex-max PX      贴图最长边上限，默认 2048
  --no-export       只修不改文件（配合 --json 出测量）
"""
import json
import math
import os
import sys

import bpy
import numpy as np


# ---------------------------------------------------------------- 参数
def parse_args():
    argv = sys.argv
    argv = argv[argv.index("--") + 1:] if "--" in argv else []
    opt = {
        "in": None, "out": None, "mode": "measure", "json": None,
        "yaw": 0.0, "height": 2.2, "flat_radius": 7.5, "max_height": 6.0,
        "min_height": 3.0, "flatten_tol": 0.03, "tex_max": 2048, "export": True,
        "clamp_all_above": 1.0,
    }
    keymap = {
        "--in": "in", "--out": "out", "--mode": "mode", "--json": "json",
        "--yaw": "yaw", "--height": "height", "--flat-radius": "flat_radius",
        "--max-height": "max_height", "--min-height": "min_height",
        "--flatten-tol": "flatten_tol", "--tex-max": "tex_max",
        "--clamp-all-above": "clamp_all_above",
    }
    i = 0
    while i < len(argv):
        a = argv[i]
        if a == "--no-export":
            opt["export"] = False
            i += 1
        elif a in keymap:
            v = argv[i + 1]
            k = keymap[a]
            opt[k] = float(v) if k in ("yaw", "height", "flat_radius", "max_height",
                                       "min_height", "flatten_tol", "clamp_all_above") else (
                int(v) if k == "tex_max" else v)
            i += 2
        else:
            i += 1
    return opt


# ---------------------------------------------------------------- 场景准备
def clear_scene():
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)
    for coll in (bpy.data.meshes, bpy.data.materials, bpy.data.images,
                 bpy.data.objects, bpy.data.textures):
        for item in list(coll):
            if item.users == 0:
                try:
                    coll.remove(item)
                except Exception:
                    pass


def import_gltf(path):
    bpy.ops.import_scene.gltf(filepath=path)
    meshes = [o for o in bpy.context.scene.objects if o.type == "MESH"]
    return meshes


def world_verts(objs):
    """所有网格顶点的世界坐标（N×3 numpy）。"""
    chunks = []
    for o in objs:
        n = len(o.data.vertices)
        if n == 0:
            continue
        co = np.empty(n * 3, dtype=np.float64)
        o.data.vertices.foreach_get("co", co)
        co = co.reshape(-1, 3)
        M = np.array(o.matrix_world, dtype=np.float64)
        chunks.append(co @ M[:3, :3].T + M[:3, 3])
    return np.concatenate(chunks, axis=0) if chunks else np.zeros((0, 3))


def bake_transform_into_mesh(objs):
    """把对象的世界矩阵烘进顶点，矩阵归零。这样后续顶点级操作都在世界空间。"""
    for o in objs:
        M = o.matrix_world.copy()
        n = len(o.data.vertices)
        co = np.empty(n * 3, dtype=np.float64)
        o.data.vertices.foreach_get("co", co)
        co = co.reshape(-1, 3)
        A = np.array(M, dtype=np.float64)
        new = co @ A[:3, :3].T + A[:3, 3]
        o.data.vertices.foreach_set("co", new.reshape(-1))
        o.matrix_world.identity()
        o.data.update()


def join(objs):
    bpy.ops.object.select_all(action="DESELECT")
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    if len(objs) > 1:
        bpy.ops.object.join()
    return bpy.context.view_layer.objects.active


def get_verts(obj):
    n = len(obj.data.vertices)
    co = np.empty(n * 3, dtype=np.float64)
    obj.data.vertices.foreach_get("co", co)
    return co.reshape(-1, 3)


def set_verts(obj, co):
    obj.data.vertices.foreach_set("co", np.asarray(co, dtype=np.float64).reshape(-1))
    obj.data.update()


def clear_custom_normals(obj):
    """压平后原自定义法线会变成错的，清掉让 Blender 按几何重算。"""
    me = obj.data
    try:
        bpy.context.view_layer.objects.active = obj
        me.normals_split_custom_set([(0.0, 0.0, 0.0)] * len(me.loops))
    except Exception:
        pass
    try:
        if hasattr(me, "use_auto_smooth"):
            me.use_auto_smooth = False
    except Exception:
        pass


# ---------------------------------------------------------------- 测量
def measure(co, top_axis=2, tol=0.03):
    """返回 bbox、以及"顶面平坦区"的实测数据（顶面 = +Z 方向）。"""
    mn = co.min(axis=0)
    mx = co.max(axis=0)
    z_top = float(mx[2])
    # 与最高点几乎同高的顶点 → 视为"平顶"
    flat = co[np.abs(co[:, 2] - z_top) <= tol]
    r = np.sqrt(flat[:, 0] ** 2 + flat[:, 1] ** 2) if len(flat) else np.array([0.0])
    return {
        "bbox_min": [round(float(v), 4) for v in mn],
        "bbox_max": [round(float(v), 4) for v in mx],
        "size": [round(float(v), 4) for v in (mx - mn)],
        "center_xz": [round(float((mn[0] + mx[0]) / 2), 4), round(float((mn[1] + mx[1]) / 2), 4)],
        "top_z": round(z_top, 4),
        "flat_vertex_count": int(len(flat)),
        "flat_max_radius": round(float(r.max()), 4),
        "flat_p95_radius": round(float(np.percentile(r, 95)), 4),
    }


def flat_radius_at(co, z_plane, tol):
    """统计落在 z≈z_plane 平面上的顶点覆盖半径（用 95 分位，避免个别远点）。"""
    m = np.abs(co[:, 2] - z_plane) <= tol
    if not m.any():
        return 0.0
    r = np.sqrt(co[m, 0] ** 2 + co[m, 1] ** 2)
    return float(np.percentile(r, 95))


# ---------------------------------------------------------------- 主处理
def profile(co, obj):
    """形状画像：不看图也能判断"这是不是我要的那个东西"。

    输出：
      - 三轴尺寸
      - 每个轴向作为"上"时，顶面（法线朝该轴）的平坦覆盖半径与三角面占比
      - 沿推定"上轴"的高度分层剖面（每层水平半径 p50/p95、顶点数）
      - 底面轮廓（最下 5% 高度处的半径）→ 判断是"锥形岛体"还是"薄饼"
    """
    mn, mx = co.min(axis=0), co.max(axis=0)
    size = mx - mn
    out = {
        "size_xyz": [round(float(v), 4) for v in size],
        "max_axis": int(np.argmax(size)),
    }
    # 顶点法线（世界空间）：用面法线（见 poly_normals_world 注释）
    fnorm = poly_normals_world(co, obj.data)
    poly_verts = [list(p.vertices) for p in obj.data.polygons]
    n_poly = len(poly_verts)

    axis_names = ["+X", "-X", "+Y", "-Y", "+Z", "-Z"]
    axis_dirs = [np.array([1, 0, 0]), np.array([-1, 0, 0]),
                 np.array([0, 1, 0]), np.array([0, -1, 0]),
                 np.array([0, 0, 1]), np.array([0, 0, -1])]
    best = None
    for name, d in zip(axis_names, axis_dirs):
        # 该轴向上面朝外的三角面
        up_faces = 0
        radii = []
        proj_max = float((co @ d).max())
        for fi, pv in enumerate(poly_verts):
            n = fnorm[fi]
            if float(n @ d) < 0.9:
                continue
            up_faces += 1
            cen = co[pv].mean(axis=0)
            proj = float(cen @ d)
            if abs(proj - proj_max) <= 0.02 * max(size):
                r = cen - (cen @ d) * d
                radii.append(float(np.linalg.norm(r)))
        r95 = float(np.percentile(radii, 95)) if len(radii) > 20 else 0.0
        entry = {
            "faces_up": up_faces,
            "faces_up_frac": round(up_faces / max(1, n_poly), 4),
            "flat_radius_p95": round(r95, 4),
        }
        if best is None or r95 > best[1]["flat_radius_p95"]:
            best = (name, entry, d)
        out["axis_" + name] = entry
    out["up_axis_guess"] = best[0]

    # 沿最可能的"上轴"做高度剖面（用 +Z，glTF 导入后 Y-up → Blender Z-up）
    d = np.array([0, 0, 1.0])
    if out["up_axis_guess"] in ("+Z", "-Z"):
        d = np.array([0, 0, 1.0]) if out["up_axis_guess"] == "+Z" else np.array([0, 0, -1.0])
    proj = co @ d
    lo, hi = float(proj.min()), float(proj.max())
    bins = 10
    layers = []
    for i in range(bins):
        a = lo + (hi - lo) * i / bins
        b = lo + (hi - lo) * (i + 1) / bins
        m = (proj >= a) & (proj < b if i < bins - 1 else proj <= b)
        if not m.any():
            layers.append({"layer": i, "verts": 0, "r_p50": 0.0, "r_p95": 0.0})
            continue
        pts = co[m] - np.outer(proj[m], d)
        r = np.linalg.norm(pts, axis=1)
        layers.append({
            "layer": i,
            "height_norm": round(float((a + b) / 2 - lo) / max(1e-9, hi - lo), 3),
            "verts": int(m.sum()),
            "r_p50": round(float(np.percentile(r, 50)), 4),
            "r_p95": round(float(np.percentile(r, 95)), 4),
        })
    out["layers_from_bottom"] = layers
    out["height_over_width"] = round(float((hi - lo) / max(1e-9, max(size[0], size[1]))), 3)
    return out


def poly_normals_world(co, me):
    """从"世界空间顶点"自己算每个面的法线（Newell 法，对非平面多边形稳健）。

    为什么不用 me.polygons[].normal：那是**局部空间**法线。glTF 导入会给对象一个
    +90°X 的旋转（Y-up → Z-up），我们把变换烘焙进顶点后，顶点是世界空间但
    polygons 的法线缓存仍是旧坐标系 → 轴向会整体错 90°。
    这个坑是自检（唯一已知答案的立方体）抓出来的。
    """
    out = np.zeros((len(me.polygons), 3), dtype=np.float64)
    for i, p in enumerate(me.polygons):
        vs = list(p.vertices)
        n = np.zeros(3)
        for k in range(len(vs)):
            a = co[vs[k]]
            b = co[vs[(k + 1) % len(vs)]]
            n[0] += (a[1] - b[1]) * (a[2] + b[2])
            n[1] += (a[2] - b[2]) * (a[0] + b[0])
            n[2] += (a[0] - b[0]) * (a[1] + b[1])
        ln = np.linalg.norm(n)
        out[i] = n / ln if ln > 1e-12 else np.array([0.0, 0.0, 0.0])
    return out


def orient_scan(obj, score_mode="cyan"):
    """按面法线分方位统计"贴图青色发光得分"，找到刻痕正面所在的方位。

    为什么不用渲染判断：渲染受光照影响极大（青色补光会把整个物体染色，
    实测 12 个 yaw 全部 cyan_frac≈0.8，判据失效）。直接采样 baseColor 贴图
    的 UV 像素是确定性的，不受灯光/曝光影响。

    返回：每个 45° 方位八分区的（面积、面积加权青色得分），以及推荐 yaw。
    约定：glTF 的 -Z 在 Blender（导入后）里是 +Y，所以目标是让刻痕法线指向 +Y。
    """
    me = obj.data
    mat = me.materials[0] if me.materials else None
    if mat is None or not mat.use_nodes:
        return {"error": "没有材质节点"}
    img = None
    for node in mat.node_tree.nodes:
        if node.type == "TEX_IMAGE" and node.image is not None:
            img = node.image
            break
    if img is None:
        return {"error": "材质里没有图片贴图"}

    W, H = img.size
    px = np.array(img.pixels[:], dtype=np.float32).reshape(H, W, 4)   # 线性空间，行序自下
    # detail 模式：预先算贴图的局部梯度能量（与光照无关，适合判断人形正反）
    detail_map = None
    if score_mode == "detail":
        g = px[:, :, :3].mean(axis=2)
        gx = np.abs(np.diff(g, axis=1, append=g[:, -1:]))
        gy = np.abs(np.diff(g, axis=0, append=g[-1:, :]))
        detail_map = gx + gy

    uv_layer = me.uv_layers.active
    if uv_layer is None:
        return {"error": "没有 UV"}
    uv = np.empty(len(me.loops) * 2, dtype=np.float64)
    uv_layer.data.foreach_get("uv", uv)
    uv = uv.reshape(-1, 2)

    co = get_verts(obj)
    # 面法线（世界空间，自己算 —— 见 poly_normals_world 的注释）
    fnorm = poly_normals_world(co, me)
    # 对"法线朝内"的模型免疫：用"面中心相对整体质心"的方向判断外向，
    # 若法线与外向相反则翻转。生成类模型偶尔法线朝内，若不处理朝向会整体差 180°。
    mesh_center = co.mean(axis=0)

    octants = [{"dir_deg": a, "area": 0.0, "cyan_sum": 0.0, "faces": 0,
                "sample_rgb": [0.0, 0.0, 0.0]} for a in range(0, 360, 45)]
    # 亚度级精化：面积 × 发光得分 加权的水平法线向量和，
    # 比"取 45° 分箱最大值"精细得多（分箱最多差 22.5°）
    vec_sum = np.zeros(3)
    w_sum = 0.0
    for i, p in enumerate(me.polygons):
        vs = list(p.vertices)
        cen = co[vs].mean(axis=0)
        n = fnorm[i]
        # 外向校正
        outward = cen - mesh_center
        if float(n @ outward) < 0.0:
            n = -n
        nz = float(n[2])
        if abs(nz) > 0.55:
            continue                      # 只看竖直面（顶/底面不参与正面判定）
        az_deg = math.degrees(math.atan2(float(n[1]), float(n[0]))) % 360.0
        k = int(round(az_deg / 45.0)) % 8
        # 面积（扇形分解）
        area = 0.0
        v0 = co[vs[0]]
        for j in range(1, len(vs) - 1):
            area += 0.5 * float(np.linalg.norm(np.cross(co[vs[j]] - v0, co[vs[j + 1]] - v0)))

        # UV 质心采样
        uvs = uv[[p.loop_start + t for t in range(p.loop_total)]]
        u = float(np.clip(uvs[:, 0].mean(), 0, 0.9999))
        v = float(np.clip(uvs[:, 1].mean(), 0, 0.9999))
        texel = px[int(v * (H - 1)), int(u * (W - 1))][:3]

        # 青色发光得分：蓝/绿显著高于红 + 亮度（线性空间下青色 ≈ (0.16,0.78,1.0)）
        r, g, b = [float(c) for c in texel]
        if score_mode == "detail":
            # 贴图细节量：与光照无关。人形正面（脸/服装正面）细节远多于背面。
            score = float(detail_map[int(v * (H - 1)), int(u * (W - 1))])
        else:
            cyan = max(0.0, (b - r)) + max(0.0, (g - r)) * 0.8
            bright = (r + g + b) / 3.0
            score = cyan * (0.4 + min(1.0, bright * 2.0))

        o = octants[k]
        o["area"] += area
        o["cyan_sum"] += score * area
        o["faces"] += 1
        o["sample_rgb"][0] += r * area
        o["sample_rgb"][1] += g * area
        o["sample_rgb"][2] += b * area

        w = area * score
        vec_sum += w * np.array([float(n[0]), float(n[1]), 0.0])
        w_sum += w

    for o in octants:
        if o["area"] > 1e-9:
            o["cyan_per_area"] = round(o["cyan_sum"] / o["area"], 5)
            o["avg_rgb"] = [round(c / o["area"], 3) for c in o["sample_rgb"]]
        else:
            o["cyan_per_area"] = 0.0
            o["avg_rgb"] = [0, 0, 0]
        o["area"] = round(o["area"], 5)
        o.pop("cyan_sum", None)
        o.pop("faces", None)
        o.pop("sample_rgb", None)

    best = max(octants, key=lambda o: o["cyan_per_area"])
    ranked = sorted(octants, key=lambda o: -o["cyan_per_area"])
    second = ranked[1]["cyan_per_area"] if len(ranked) > 1 else 0.0
    # 主方位置信度：只比面积够大的方位（小 sliver 面样本少、噪声大，
    # 用它当"次高分"会把置信度算得虚低 —— 这是第一版的问题）
    max_area = max((o["area"] for o in octants), default=0.0)
    main = [o for o in octants if o["area"] >= 0.3 * max_area] if max_area > 0 else []
    main_ranked = sorted(main, key=lambda o: -o["cyan_per_area"])
    main_second = main_ranked[1]["cyan_per_area"] if len(main_ranked) > 1 else 0.0
    # 目标：刻痕法线指向 Blender +Y（即 glTF -Z）。当前法线方位角 θ（atan2(y,x)），
    # +Y 的方位角 = 90°。绕 Z 旋转 (90 - θ) 即可把该面转到 +Y。
    theta = best["dir_deg"]
    yaw = (90.0 - theta) % 360.0
    # 亚度级：用加权向量和的方位角
    refined_az = None
    refined_yaw = None
    concentration = None
    if w_sum > 1e-12 and np.linalg.norm(vec_sum) > 1e-12:
        refined_az = math.degrees(math.atan2(float(vec_sum[1]), float(vec_sum[0]))) % 360.0
        refined_yaw = (90.0 - refined_az) % 360.0
        # 集中度 = |向量和| / 权重和，越接近 1 越集中在单一方位
        concentration = float(np.linalg.norm(vec_sum) / w_sum)
    return {
        "octants": octants,
        "best_dir_deg": best["dir_deg"],
        "best_cyan_per_area": best["cyan_per_area"],
        "second_cyan_per_area": second,
        "confidence_ratio": round(best["cyan_per_area"] / second, 3) if second > 1e-9 else None,
        "main_octants": [o["dir_deg"] for o in main],
        "main_second_cyan_per_area": round(main_second, 5),
        "main_confidence_ratio": round(best["cyan_per_area"] / main_second, 3) if main_second > 1e-9 else None,
        "orientation_reliable": bool(main_second > 1e-9 and best["cyan_per_area"] / main_second >= 1.25),
        "refined_front_azimuth_deg": round(refined_az, 1) if refined_az is not None else None,
        "refined_yaw_deg": round(refined_yaw, 1) if refined_yaw is not None else None,
        "front_concentration": round(concentration, 3) if concentration is not None else None,
        "recommended_yaw_deg": round(refined_yaw if refined_yaw is not None else yaw, 1),
        "texture_size": [W, H],
    }


def process_stele(obj, opt):
    co = get_verts(obj)
    mn, mx = co.min(axis=0), co.max(axis=0)
    h = mx[2] - mn[2]
    s = opt["height"] / h
    co *= s
    mn, mx = co.min(axis=0), co.max(axis=0)
    # 底面到 0，XZ 居中
    co[:, 0] -= (mn[0] + mx[0]) / 2
    co[:, 1] -= (mn[1] + mx[1]) / 2
    co[:, 2] -= mn[2]
    set_verts(obj, co)
    info = measure(co)
    info["applied_scale"] = round(float(s), 6)
    return info


def process_island(obj, opt):
    co = get_verts(obj)
    mn, mx = co.min(axis=0), co.max(axis=0)
    # ---- 1) 按水平footprint归一：岛总半径 → 稍大于平盘目标（岛缘岩石要略宽于盘面）
    r_all = np.sqrt(co[:, 0] ** 2 + co[:, 1] ** 2)
    r_total = float(np.percentile(r_all, 99.5))
    target_total = opt["flat_radius"] * 1.10      # 盘 7.5 → 整体 ~8.25（留出断边岩石）
    s = target_total / r_total if r_total > 1e-9 else 1.0
    co *= s
    co[:, 0] -= (co[:, 0].min() + co[:, 0].max()) / 2
    co[:, 1] -= (co[:, 1].min() + co[:, 1].max()) / 2
    z_top = float(co[:, 2].max())
    z_bot = float(co[:, 2].min())
    height = z_top - z_bot

    # ---- 2) 逐级下调切割面，直到平盘半径达标 ----
    R_target = opt["flat_radius"]
    tol = opt["flatten_tol"]
    best = None
    for step in range(60):
        # 只切"顶帽"：最多切掉高度的 22%，再多就把岛削平了
        cut = z_top - height * (0.005 + 0.0035 * step)
        work = co.copy()
        # 半径内、切面以上的顶点 → 压到切面
        r_h = np.sqrt(work[:, 0] ** 2 + work[:, 1] ** 2)
        cap = (r_h <= R_target * 1.02) & (work[:, 2] > cut)
        work[cap, 2] = cut
        # 切面下方 1.5cm 内的轻微凹陷也吸上来（消掉小坑）
        dip = (r_h <= R_target * 1.02) & (work[:, 2] <= cut) & (work[:, 2] > cut - 0.015)
        work[dip, 2] = cut
        fr = flat_radius_at(work, cut, tol)
        best = (cut, work, fr)
        if fr >= R_target * 0.995:
            break

    cut, work, fr = best
    # ---- 3) 顶面抬到 z=0 ----
    work[:, 2] -= cut
    # 半径内的任何东西都不许高于 0（防穿模）；外侧断边岩石保留
    r_h = np.sqrt(work[:, 0] ** 2 + work[:, 1] ** 2)
    over = (r_h <= R_target * 1.02) & (work[:, 2] > 0.0)
    work[over, 2] = 0.0
    # 全局兜底：连岛缘以外的岩石也不许高过台面。
    # 否则会出现"边缘比台面高 9cm"，接入方按"最高 5% 高度带"量顶面时会把边缘算进去，
    # 导致平盘半径量偏大、模型被错误缩放（AI 版岛实测踩到）。
    if opt.get("clamp_all_above", 1.0) > 0.5:
        above = work[:, 2] > 0.0
        work[above, 2] = 0.0
    # ---- 4) 总高压到 [3,6]（非均匀竖直压缩/拉伸，保住平盘半径）----
    h_after = float(work[:, 2].max() - work[:, 2].min())
    z_scale = 1.0
    min_h = opt.get("min_height", 3.0)
    if h_after > opt["max_height"]:
        z_scale = opt["max_height"] / h_after
    elif h_after < min_h:
        # 太扁（AI 生成常见的"薄饼"）→ 竖直拉高到下限，岛体才有体积感
        z_scale = min_h / h_after
    if z_scale != 1.0:
        work[:, 2] *= z_scale
        h_after = float(work[:, 2].max() - work[:, 2].min())
    set_verts(obj, work)
    info = measure(work)
    info.update({
        "applied_scale_xy": round(float(s), 6),
        "applied_scale_z": round(float(z_scale), 6),
        "cut_depth_m": round(float(z_top - cut), 4),
        "flat_radius_measured": round(float(fr), 4),
        "height_after": round(float(h_after), 4),
        "clamped_above_zero": int(over.sum()),
    })
    return info


def cap_texture_size(max_px):
    """贴图最长边限制（规格 ≤2048）。返回处理明细。"""
    out = []
    for img in bpy.data.images:
        if img.source != "FILE":
            continue
        w, h = img.size
        if max(w, h) > max_px:
            scale = max_px / max(w, h)
            nw, nh = max(1, int(round(w * scale))), max(1, int(round(h * scale)))
            img.scale(nw, nh)
            try:
                img.pack()
            except Exception:
                pass
            out.append({"name": img.name, "from": [w, h], "to": [nw, nh]})
    return out


def export_glb(path):
    os.makedirs(os.path.dirname(os.path.abspath(path)) or ".", exist_ok=True)
    bpy.ops.object.select_all(action="SELECT")
    kwargs = dict(
        filepath=path,
        export_format="GLB",
        use_selection=True,
        export_apply=True,
        export_materials="EXPORT",
        export_image_format="AUTO",
        export_yup=True,
    )
    while True:
        try:
            bpy.ops.export_scene.gltf(**kwargs)
            return
        except TypeError as exc:
            msg = str(exc)
            # 逐项去掉不支持的参数（不同版本参数名不同）
            dropped = False
            for k in list(kwargs):
                if k != "filepath" and k in msg:
                    kwargs.pop(k)
                    dropped = True
                    break
            if not dropped:
                raise


def main():
    opt = parse_args()
    if not opt["in"]:
        print("[post] 缺少 --in")
        return
    clear_scene()
    objs = import_gltf(opt["in"])
    if not objs:
        raise RuntimeError("GLB 里没有网格")
    bake_transform_into_mesh(objs)
    obj = join(objs)
    obj.name = os.path.splitext(os.path.basename(opt["out"] or "model.glb"))[0]

    if abs(opt["yaw"]) > 1e-6:
        a = math.radians(opt["yaw"])
        co = get_verts(obj)
        c, s_ = math.cos(a), math.sin(a)
        Rz = np.array([[c, -s_, 0], [s_, c, 0], [0, 0, 1]])
        co = co @ Rz.T
        set_verts(obj, co)

    if opt["mode"] == "stele":
        info = process_stele(obj, opt)
    elif opt["mode"] == "island":
        info = process_island(obj, opt)
    elif opt["mode"] == "profile":
        info = profile(get_verts(obj), obj)
    elif opt["mode"] == "orient":
        info = orient_scan(obj)
    elif opt["mode"] == "orient_detail":
        # 用"贴图细节量"判方位（与光照无关）：人形正面细节多，背面少
        info = orient_scan(obj, score_mode="detail")
    else:
        info = measure(get_verts(obj))

    clear_custom_normals(obj)
    tex = cap_texture_size(opt["tex_max"])
    info["texture_resized"] = tex
    info["triangles"] = int(sum(len(p.vertices) - 2 for p in obj.data.polygons))
    info["vertices"] = int(len(obj.data.vertices))
    info["materials"] = len(obj.data.materials)

    print("[post] " + json.dumps(info, ensure_ascii=False))
    if opt["json"]:
        os.makedirs(os.path.dirname(os.path.abspath(opt["json"])) or ".", exist_ok=True)
        with open(opt["json"], "w", encoding="utf-8") as f:
            json.dump(info, f, ensure_ascii=False, indent=2)
    if opt["export"] and opt["out"]:
        export_glb(opt["out"])
        size = os.path.getsize(opt["out"])
        print(f"[post] 已导出 {opt['out']} ({size / 1024 / 1024:.2f} MB)")


if __name__ == "__main__":
    main()
