"""Phase 3：4 座岛场景组装 / 渲染（Blender headless，bpy + mathutils，Cycles CPU）。

写作用域：tools/scene_layout*.py（assembly 维护）。不要用 PowerShell 的
Get-Content/Set-Content 往返改本文件（中文注释会变乱码）。

命令
  dump      把布局定义写成 models/scenes/layout/<island>.json（纯 python 也可跑）
  build     组装一座岛 → 导出 GLB + 渲染预览 + 几何自检
  overview  4 座岛同场景并排 → 总览图

示例
  blender.exe -b --factory-startup --python tools/scene_layout.py -- build \
      --island island_a_library --out models/scenes/island_a_library.glb \
      --preview models/scenes/preview_island_a.png --samples 48 --res 1200
"""
import json
import math
import os
import sys
import time

import bpy
import mathutils

PROJ = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TOOLS = os.path.join(PROJ, "tools")
if TOOLS not in sys.path:
    sys.path.insert(0, TOOLS)

import scene_layout_defs as DEFS  # noqa: E402

COMP_DIR = os.path.join(PROJ, "models", "scene_components")
LAYOUT_DIR = os.path.join(PROJ, "models", "scenes", "layout")


# ---------------------------------------------------------------- 参数
def parse_args():
    argv = sys.argv
    argv = argv[argv.index("--") + 1:] if "--" in argv else []
    opt = {
        "cmd": "dump", "out": "", "preview": "", "samples": 48, "res": 1200,
        "island": "island_a_library", "aspect": 0.62, "exposure": 0.9,
    }
    if argv:
        opt["cmd"] = argv[0]
    i = 1
    while i < len(argv):
        a = argv[i]
        if a.startswith("--") and i + 1 < len(argv):
            key = a[2:]
            val = argv[i + 1]
            if key in ("samples", "res"):
                opt[key] = int(val)
            elif key in ("aspect", "exposure"):
                opt[key] = float(val)
            else:
                opt[key] = val
            i += 2
        else:
            i += 1
    return opt


# ---------------------------------------------------------------- 场景基础
def clear():
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)
    for coll in (bpy.data.meshes, bpy.data.materials, bpy.data.images,
                 bpy.data.objects, bpy.data.lights, bpy.data.cameras):
        for it in list(coll):
            if it.users == 0:
                try:
                    coll.remove(it)
                except Exception:
                    pass


def import_glb(path):
    before = set(bpy.context.scene.objects)
    bpy.ops.import_scene.gltf(filepath=path)
    return [o for o in bpy.context.scene.objects if o not in before]


def objects_bbox(objs):
    mn = mathutils.Vector((1e18, 1e18, 1e18))
    mx = mathutils.Vector((-1e18, -1e18, -1e18))
    found = False
    for o in objs:
        if o.type != "MESH":
            continue
        for c in o.bound_box:
            w = o.matrix_world @ mathutils.Vector(c)
            for k in range(3):
                mn[k] = min(mn[k], w[k])
                mx[k] = max(mx[k], w[k])
            found = True
    return (mn, mx) if found else (mathutils.Vector((0, 0, 0)), mathutils.Vector((1, 1, 1)))


def scale_objs(objs, s):
    for o in objs:
        if o.parent is None:
            o.scale = [v * s for v in o.scale]
    bpy.context.view_layer.update()


def translate_objs(objs, dx, dy, dz):
    for o in objs:
        if o.parent is None:
            o.location.x += dx
            o.location.y += dy
            o.location.z += dz
    bpy.context.view_layer.update()


def rotate_yaw(objs, yaw_deg, pivot_xy):
    """绕竖直轴旋转（pivot 为世界坐标 xy）。"""
    rot = math.radians(yaw_deg)
    ca, sa = math.cos(rot), math.sin(rot)
    for o in objs:
        if o.parent is not None:
            continue
        px, py = o.location.x - pivot_xy[0], o.location.y - pivot_xy[1]
        o.location.x = pivot_xy[0] + px * ca - py * sa
        o.location.y = pivot_xy[1] + px * sa + py * ca
        o.rotation_euler.z += rot
    bpy.context.view_layer.update()


def surface_z(objs, x, y, z0=40.0):
    """向下打射线，返回该 (x, y) 处顶面世界高度；无命中返回 None。"""
    best = None
    for o in objs:
        if o.type != "MESH":
            continue
        try:
            inv = o.matrix_world.inverted()
            origin = inv @ mathutils.Vector((x, y, z0))
            direction = (inv.to_3x3() @ mathutils.Vector((0.0, 0.0, -1.0))).normalized()
            hit, loc, _n, _i = o.ray_cast(origin, direction)
        except Exception:
            continue
        if hit:
            wz = (o.matrix_world @ loc).z
            best = wz if best is None else max(best, wz)
    return best


# ---------------------------------------------------------------- 材质
def make_material(name, color, emission=None, strength=4.0, metallic=0.0, rough=0.75):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    if bsdf:
        bsdf.inputs["Base Color"].default_value = (*color, 1.0)
        bsdf.inputs["Roughness"].default_value = rough
        if "Metallic" in bsdf.inputs:
            bsdf.inputs["Metallic"].default_value = metallic
        if emission is not None:
            if "Emission Color" in bsdf.inputs:
                bsdf.inputs["Emission Color"].default_value = (*emission, 1.0)
            if "Emission Strength" in bsdf.inputs:
                bsdf.inputs["Emission Strength"].default_value = strength
    return mat


def add_solid(name, shape, size, loc, color, emission=None, yaw=0.0, em_strength=7.0):
    """程序化占位几何。size = 外接尺寸 (x, y, z)；shape = box|cyl。
    注意 primitive_cube_add(size=1.0) 的边长就是 1，所以 scale 直接等于目标尺寸。"""
    sx, sy, sz = size
    if shape == "cyl":
        bpy.ops.mesh.primitive_cylinder_add(
            radius=0.5, depth=1.0, vertices=28, location=loc)
    else:
        bpy.ops.mesh.primitive_cube_add(size=1.0, location=loc)
    o = bpy.context.active_object
    o.name = name
    # 圆柱：radius 0.5 → 直径 1；depth 1 → 高度 1。统一按尺寸缩放。
    o.scale = (sx, sy, sz)
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    o.rotation_euler.z = math.radians(yaw)
    o.data.materials.append(make_material("m_" + name, color, emission,
                                          strength=em_strength))
    return o


# ---------------------------------------------------------------- 基岩
def measure_top_surface(objs, disc_r):
    """测顶盘"可站立面"的高度：在盘内采样一批点，取命中高度的中位数。
    这些 AI 生成的岩体常有凸起的边缘/凹坑，用中位数比用最高点稳。"""
    samples = []
    for ring in (0.0, 0.25, 0.5, 0.72):
        n = 1 if ring == 0.0 else 8
        for k in range(n):
            ang = 2.0 * math.pi * k / n
            hx, hy = ring * disc_r * math.cos(ang), ring * disc_r * math.sin(ang)
            z = surface_z(objs, hx, hy)
            if z is not None:
                samples.append(z)
    if not samples:
        return 0.0, 0.0
    samples.sort()
    med = samples[len(samples) // 2]
    hi = samples[int(len(samples) * 0.9)]
    roughness = hi - med
    return med, roughness


def measure_top_disc(objs):
    """向上测基岩顶盘半径：沿 8 个方向、自内向外打竖直射线，
    找出"命中的高度仍接近最高点"的最大半径。用于把顶盘归一到 top_radius。"""
    mn, mx = objects_bbox(objs)
    top = mx.z
    max_r = max(mx.x - mn.x, mx.y - mn.y) / 2.0
    tol = max(0.12, (top - mn.z) * 0.10)
    best = 0.35
    r = 0.4
    while r <= max_r * 1.02:
        hits = 0
        for k in range(8):
            ang = k * math.pi / 4.0
            hx, hy = r * math.cos(ang), r * math.sin(ang)
            z = surface_z(objs, hx, hy)
            if z is not None and abs(z - top) <= tol:
                hits += 1
        if hits >= 7:
            best = r
        elif hits <= 3 and r > 1.0:
            break
        r += 0.25
    return best


def build_base(cfg):
    """基岩：优先真资产 s1_island_tall（gen3d 产出），否则兜底 island_platform.glb。

    归一化策略：
      1) 顶盘半径 → top_radius（保证与 world.js 的碰撞盘一致）
      2) 顶盘"可站立面"（采样中位数）对齐 z=0
      3) variant_scale 做纵向压缩/拉伸，拉开四岛层次

    注意：实际到货的 s1 是 7.3(宽) × 13.8(深) 的瘦高岩柱，按 7.5m 顶盘归一后
    进深达 30m（宽:深 ≈ 1:1.9），原画里是 1:0.6 左右。因此这里用 0.26~0.36 的
    纵向压缩把它拉回"浮空岛"比例；数值记在 base_variant 里，报告有说明。
    """
    base = cfg["base"]
    top_r = base.get("top_radius", DEFS.BASE_TOP_RADIUS)
    # 候选基岩：优先 variant_ids 顺序，其次 base.id，再兜底
    cand = list(base.get("variant_ids") or [])
    for extra in (base.get("id", "s1_island_tall"), "s2_island_mid",
                  "s3_island_flat", "s1_island_tall"):
        if extra not in cand:
            cand.append(extra)
    used = None
    for vid in cand:
        p = os.path.join(COMP_DIR, vid + ".glb")
        if os.path.exists(p):
            used = p
            break
    src = "component"
    if used is None:
        used = os.path.join(PROJ, base["fallback"])
        src = "fallback"
    objs = import_glb(used)
    mn0, mx0 = objects_bbox(objs)
    native = mx0 - mn0
    disc = measure_top_disc(objs)
    # 横向归一：用 bbox 水平半宽（稳健），而不是"顶盘半径"。
    #   s1 这类高岩柱顶盘≈半宽，两者几乎等价；但 s2/s3 只有约 0.9m 高，
    #   顶盘测量容差会被岩面起伏干扰、量出偏小的半径，导致归一后整岛暴涨到 23.7m。
    #   统一按半宽归一，四岛外观宽度才是同一个量级（≈15.8m），顶盘也都落在岩沿内。
    half_w = max(native.x, native.y) / 2.0
    s = top_r / max(half_w, 1e-3)
    scale_objs(objs, s)
    bpy.context.view_layer.update()
    mn, mx = objects_bbox(objs)
    translate_objs(objs, -(mn.x + mx.x) / 2.0, -(mn.y + mx.y) / 2.0, 0.0)
    bpy.context.view_layer.update()

    # 纵向定标：优先按「目标总高」反算（asset-agnostic，s1/s2/s3 都能用），
    # 没有 target_height 时才退回 variant_scale 乘子。
    target_h = base.get("target_height")
    if target_h:
        mn, mx = objects_bbox(objs)
        cur_h = max(mx.z - mn.z, 1e-6)
        vscale = float(target_h) / cur_h
    else:
        vscale = float(base.get("variant_scale", 1.0))
    if abs(vscale - 1.0) > 1e-6:
        for o in objs:
            if o.parent is None:
                o.scale.z *= vscale
        bpy.context.view_layer.update()
    # 用"可站立面中位数"对齐 z=0
    mn, mx = objects_bbox(objs)
    surf, rough = measure_top_surface(objs, max(top_r * 0.9, 1.0))
    translate_objs(objs, 0.0, 0.0, -surf)
    mn, mx = objects_bbox(objs)
    info = {"file": os.path.relpath(used, PROJ).replace("\\", "/"), "source": src,
            "measured_disc_radius": round(disc, 2), "normalize_by": "bbox_half_width",
            "scale_xy": round(s, 4),
            "variant_scale_z": round(vscale, 4),
            "base_variant": "%s@%.2f" % (os.path.splitext(os.path.basename(used))[0], vscale),
            "native_size": [round(v, 2) for v in native],
            "native_width_depth_ratio": round(float(native.x) / max(float(native.z), 1e-6), 2),
            "final_bbox": [round(v, 3) for v in (mx - mn)],
            "top_surface_roughness_m": round(rough, 2),
            "top_z_after_align": round(mx.z, 3)}
    return objs, info


# ---------------------------------------------------------------- 五线谱光路
def add_note_body(name, x, y, z, scale=1.0, kind="eighth"):
    """程序化音符体：音符头（扁圆柱）+ 符干（细长 box）+ 符尾（斜 box）。
    全部自发光青蓝，用来点缀五线谱光路。返回对象列表。"""
    objs = []
    c = DEFS.CYAN
    objs.append(add_solid(name + "_head", "cyl", [0.34 * scale, 0.26 * scale, 0.09 * scale],
                          [x, y, z], c, emission=c))
    # 符干：偏右上方
    objs.append(add_solid(name + "_stem", "box",
                          [0.05 * scale, 0.05 * scale, 0.9 * scale],
                          [x + 0.15 * scale, y, z + 0.5 * scale], c, emission=c))
    if kind in ("eighth", "sixteenth"):
        objs.append(add_solid(name + "_flag", "box",
                              [0.05 * scale, 0.30 * scale, 0.05 * scale],
                              [x + 0.15 * scale, y + 0.15 * scale, z + 0.9 * scale],
                              c, emission=c))
    return objs


def build_staff_path(cfg, base_objs=None):
    """s4 五线谱光路（本轮无真资产，全部程序化；设计成四岛间的"传送载体"）：
      - 5 条真 emissive 青蓝谱线（Emission Strength 拉高，深色场景里才发光）
      - 每 1.6m 一道小节线
      - 3~5 个程序化音符体点缀
      - 末端一个悬空 0.4~0.8m 的出口台阶（"踩上去传往下一座岛"）
    """
    sp = cfg["staff_path"]
    ys = [sp["y_to"] + i * (sp["y_from"] - sp["y_to"]) / 6.0 for i in range(7)]
    zs = [surface_z(base_objs, 0.0, y) for y in ys] if base_objs else []
    zs = [z for z in zs if z is not None]
    ground = max(zs) if zs else 0.0
    z_base = ground + sp["z"]
    cyan = DEFS.CYAN
    objs = []

    real = os.path.join(COMP_DIR, "s4_staff_path.glb")
    if os.path.exists(real):
        # 真件是「模块化光路组件」：按长度归一到单个模块 span，沿路径重复拼接，
        # 而不是把整条 12m 长度压成一个。拼接数由路径长度决定。
        protos = import_glb(real)
        mn, mx = objects_bbox(protos)
        size = mx - mn
        module_len = float(sp.get("module_len", 3.0))
        s = module_len / max(size.y, 1e-6)
        scale_objs(protos, s)
        mn, mx = objects_bbox(protos)
        translate_objs(protos, -(mn.x + mx.x) / 2.0, -(mn.y + mx.y) / 2.0, -mn.z)
        span_y = sp["y_from"] - sp["y_to"]
        n_mod = max(1, int(round(span_y / module_len)))
        allobjs = list(protos)
        for k in range(1, n_mod):
            dup = [o.copy() for o in protos]
            for d, o in zip(dup, protos):
                d.data = o.data
                bpy.context.scene.collection.objects.link(d)
                d.location = o.location.copy()
                d.rotation_euler = o.rotation_euler.copy()
                d.scale = o.scale.copy()
            allobjs.extend(dup)
        # 沿 -Y 依次排布（+Y 是玩家来向，向纵深铺）
        for k in range(n_mod):
            seg = allobjs[k * len(protos):(k + 1) * len(protos)]
            y_center = sp["y_from"] - module_len * (k + 0.5)
            translate_objs(seg, 0.0, y_center, 0.0)
        # 整条光路贴地
        translate_objs(allobjs, 0.0, 0.0, z_base)
        # 真件之外仍补：朝岛外的悬空出口 + 光柱 + 音符体（四岛传送叙事必需）
        exit_y = sp["y_to"] - 0.55
        exit_z = z_base + 0.55
        allobjs.append(add_solid("staff_exit_platform", "cyl", [1.5, 1.5, 0.14],
                                 [0.0, exit_y, exit_z], DEFS.CYAN, emission=DEFS.CYAN))
        for s_i in range(3):
            allobjs.append(add_solid("staff_exit_step_%d" % s_i, "box",
                                     [1.2, 0.42, 0.06],
                                     [0.0, sp["y_to"] - 0.18 * (s_i + 1),
                                      z_base + 0.18 * (s_i + 1)],
                                     DEFS.CYAN, emission=DEFS.CYAN))
        allobjs.append(add_solid("staff_exit_beam", "cyl", [0.5, 0.5, 1.6],
                                 [0.0, exit_y, exit_z + 0.85], DEFS.CYAN,
                                 emission=DEFS.CYAN))
        n_notes = 1
        for (ox, yy, zz, kind, sc) in ((0.34, sp["y_to"] + 1.3, 2.7, "eighth", 1.0),
                                       (-0.5, sp["y_from"] - 1.6, 2.4, "quarter", 0.9)):
            allobjs.extend(add_note_body("staff_note_%d" % n_notes, ox, yy,
                                         z_base + zz, sc, kind))
            n_notes += 1
        return allobjs, {"file": "models/scene_components/s4_staff_path.glb",
                         "source": "component", "ground_z": round(ground, 3),
                         "module_len": module_len, "modules": n_mod,
                         "notes": n_notes - 1,
                         "exit": {"pos": [0.0, round(exit_y, 2)],
                                  "height_above_local_ground": 0.55}}

    n_lines = 5
    spacing = float(sp.get("line_spacing", 0.34))
    span_y = sp["y_from"] - sp["y_to"]
    y_mid = (sp["y_from"] + sp["y_to"]) / 2.0
    for i in range(n_lines):
        x = (i - (n_lines - 1) / 2.0) * spacing
        objs.append(add_solid("staff_line_%d" % i, "box",
                              [0.06, span_y, 0.04],
                              [x, y_mid, z_base], cyan, emission=cyan))
    n_bar = max(1, int(span_y // 1.6))
    for j in range(n_bar + 1):
        y = sp["y_to"] + j * (span_y / n_bar)
        objs.append(add_solid("staff_bar_%d" % j, "box",
                              [n_lines * spacing + 0.14, 0.055, 0.035],
                              [0, y, z_base], cyan, emission=cyan))
    # 音符体：沿光路散布（高度略高于谱线，像浮在五线谱上）
    note_spots = [(0.34, sp["y_to"] + 1.3, 0.72, "eighth", 1.0),
                  (-0.5, sp["y_to"] + 3.0, 0.62, "quarter", 0.9),
                  (0.2, sp["y_to"] + 4.7, 0.86, "eighth", 1.1),
                  (-0.34, sp["y_from"] - 1.4, 0.7, "sixteenth", 0.95)]
    for k, (ox, yy, zz, kind, sc) in enumerate(note_spots):
        objs.extend(add_note_body("staff_note_%d" % k, ox, yy, z_base + zz, sc, kind))
    # 出口台阶：末端悬空 0.55m，朝岛外（-Y 方向）踏出去 → 传送到相邻岛
    exit_y = sp["y_to"] - 0.55
    exit_z = z_base + 0.55
    objs.append(add_solid("staff_exit_platform", "cyl", [1.5, 1.5, 0.14],
                          [0.0, exit_y, exit_z], cyan, emission=cyan))
    for s_i in range(3):
        objs.append(add_solid("staff_exit_step_%d" % s_i, "box",
                              [1.2, 0.42, 0.06],
                              [0.0, sp["y_to"] - 0.18 * (s_i + 1),
                               z_base + 0.18 * (s_i + 1)], cyan, emission=cyan))
    # 出口光柱：视觉上标出"这里可以传走"
    objs.append(add_solid("staff_exit_beam", "cyl", [0.5, 0.5, 1.6],
                          [0.0, exit_y, exit_z + 0.85], cyan, emission=cyan))
    return objs, {"file": "procedural:staff_path", "source": "procedural",
                  "ground_z": round(ground, 3),
                  "exit": {"pos": [0.0, round(exit_y, 2)],
                           "height_above_local_ground": 0.55},
                  "notes": len(note_spots), "lines": n_lines}


# ---------------------------------------------------------------- 组件/占位
def place_prop(spec, base_objs=None, support_z=None):
    """单个组件：真 GLB 存在则导入并按 fit 规则规整；否则用占位几何。
    support_z: 站在别的组件上时，由调用方传入支撑面高度（射线打在父件上）。
    否则自动打射线取该 (x, y) 处的基岩顶面高度（+ 可选的 z_offset = 有意悬浮）。"""
    pid = spec["id"]
    base_id = pid.split("#")[0]
    real = os.path.join(COMP_DIR, base_id + ".glb")
    x, y = spec["pos"]
    z_off = float(spec.get("z_offset", 0.0))
    yaw = float(spec.get("yaw", 0.0))
    h = float(spec.get("height", 1.0))
    if support_z is not None:
        ground = float(support_z)
    else:
        gz = surface_z(base_objs, x, y) if base_objs else None
        ground = 0.0 if gz is None else gz
    record = {"id": pid, "pos": [x, y], "yaw": yaw, "height": h,
              "z_offset": z_off, "ground_z": round(ground, 3),
              "on": spec.get("on"), "note": spec.get("note", "")}
    if os.path.exists(real):
        objs = import_glb(real)
        mn, mx = objects_bbox(objs)
        size = mx - mn
        rule = DEFS.FIT_RULES.get(base_id)
        fit = spec.get("fit") or (rule[0] if rule else "height")
        target = float(spec.get("footprint") if spec.get("footprint")
                       else (rule[1] if rule else h))
        if fit == "footprint":
            # 扁平/宽体件（乐台、墙、吧台）按水平最大边归一，避免压扁
            s = target / max(size.x, size.y, 1e-6)
        elif fit == "width":
            # 墙面件：按 X 轴宽度归一（b3 涂鸦墙 / c3 黑胶墙）
            s = target / max(size.x, 1e-6)
        elif fit == "length":
            # 长条模块（s4 光路）：按三轴最大边归一，保证拼接长度一致
            s = target / max(size.x, size.y, size.z, 1e-6)
        elif fit == "max":
            s = target / max(size.x, size.y, size.z, 1e-6)
        else:
            s = target / max(size.z, 1e-6)
        scale_objs(objs, s)
        mn, mx = objects_bbox(objs)
        translate_objs(objs, -(mn.x + mx.x) / 2.0, -(mn.y + mx.y) / 2.0, -mn.z)
        rotate_yaw(objs, yaw, (0.0, 0.0))
        translate_objs(objs, x, y, ground + z_off)
        mn2, mx2 = objects_bbox(objs)
        record.update({"source": "component",
                       "file": os.path.relpath(real, PROJ).replace("\\", "/"),
                       "placeholder": False, "fit": fit,
                       "scale": round(s, 4),
                       "world_size": [round(v, 2) for v in (mx2 - mn2)]})
        return objs, record

    ph = spec.get("placeholder", {"shape": "box", "size": [1, 1, 1], "color": DEFS.STONE})
    size = list(ph.get("size", [1, 1, 1]))
    loc = [x, y, ground + z_off + size[2] / 2.0]
    o = add_solid(pid, ph.get("shape", "box"), size, loc,
                  tuple(ph.get("color", DEFS.STONE)),
                  tuple(ph["emission"]) if ph.get("emission") else None, yaw)
    record.update({"source": "placeholder", "placeholder": True,
                   "shape": ph.get("shape", "box"), "size": size,
                   "color": [round(c, 3) for c in ph.get("color", DEFS.STONE)]})
    return [o], record


# ---------------------------------------------------------------- 环境/渲染
def setup_world(strength=0.85):
    w = bpy.data.worlds.new("W")
    bpy.context.scene.world = w
    w.use_nodes = True
    bg = w.node_tree.nodes["Background"]
    bg.inputs[0].default_value = (0.014, 0.021, 0.050, 1.0)
    bg.inputs[1].default_value = strength


def add_area_light(loc, energy, color, size=18.0, target=(0, 0, 3)):
    d = bpy.data.lights.new("L", type="AREA")
    d.energy = energy
    d.color = color
    d.size = size
    o = bpy.data.objects.new("L", d)
    bpy.context.scene.collection.objects.link(o)
    o.location = loc
    direction = mathutils.Vector(target) - mathutils.Vector(loc)
    o.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
    return o


def setup_lights(center=(0, 0, 3), radius=16.0):
    """四灯 + 一盏补天光。深色调场景必须给足能量，否则预览一片糊黑。"""
    cr = max(radius, 4.0)
    add_area_light((cr * 1.05, cr * 0.55, cr * 1.25), 22000, (0.78, 0.87, 1.0), 30, center)
    add_area_light((-cr * 1.35, -cr * 0.6, cr * 1.1), 13000, (0.45, 0.82, 1.0), 26, center)
    add_area_light((0.0, -cr * 1.5, cr * 0.6), 9000, (0.55, 0.72, 1.0), 24, center)
    add_area_light((0.0, cr * 1.2, cr * 0.45), 5000, (0.66, 0.76, 1.0), 22, center)
    # 顶部大面光，压住整体照度（避免只靠侧光导致背面全黑）
    add_area_light((0.0, 0.0, cr * 2.1), 12000, (0.70, 0.80, 1.0), 40, center)


def look_camera(loc, target, lens=45):
    cam_data = bpy.data.cameras.new("Cam")
    cam_data.lens = lens
    cam = bpy.data.objects.new("Cam", cam_data)
    bpy.context.scene.collection.objects.link(cam)
    bpy.context.scene.camera = cam
    cam.location = loc
    direction = mathutils.Vector(target) - mathutils.Vector(loc)
    cam.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
    return cam


def frame_camera(center, radius, cam_cfg, aspect=0.62):
    """按包围球自动取景（保证整座岛都在画面内、四周留边），避免切件。
    同时横向/纵向取景距离取较大者，再乘 margin。"""
    lens = float(cam_cfg.get("lens", 45))
    az = math.radians(cam_cfg.get("azimuth", 32))
    el = math.radians(cam_cfg.get("elev", 20))
    sensor = 36.0
    if aspect >= 1.0:
        sensor_w, sensor_h = sensor, sensor / aspect
    else:
        sensor_w, sensor_h = sensor * aspect, sensor
    fov_x = 2.0 * math.atan(sensor_w / (2.0 * lens))
    fov_y = 2.0 * math.atan(sensor_h / (2.0 * lens))
    r = max(radius, 0.4)
    dist = max(r / math.sin(fov_x / 2.0), r / math.sin(fov_y / 2.0))
    dist *= float(cam_cfg.get("margin", 1.16)) * float(cam_cfg.get("dist_mul", 1.0))
    loc = (center[0] + dist * math.cos(el) * math.sin(az),
           center[1] - dist * math.cos(el) * math.cos(az),
           center[2] + dist * math.sin(el))
    cam = look_camera(loc, center, lens)
    cam["_center"] = list(center)
    return cam


def projected_bbox(cam, objs):
    """把物体包围盒 8 个角投影到画幅（0~1），返回 {x0,y0,x1,y1,coverage}。
    这是没有图片时的"取景客观检查"：整幅必须落在 [0,1] 内且占足够大。"""
    from bpy_extras.object_utils import world_to_camera_view
    scene = bpy.context.scene
    mn, mx = objects_bbox(objs)
    xs, ys = [], []
    for cx in (mn.x, mx.x):
        for cy in (mn.y, mx.y):
            for cz in (mn.z, mx.z):
                co = world_to_camera_view(scene, cam, mathutils.Vector((cx, cy, cz)))
                xs.append(co.x)
                ys.append(co.y)
    x0, x1, y0, y1 = min(xs), max(xs), min(ys), max(ys)
    inside = x0 >= -0.02 and x1 <= 1.02 and y0 >= -0.02 and y1 <= 1.02
    return {"x0": round(x0, 3), "y0": round(y0, 3), "x1": round(x1, 3), "y1": round(y1, 3),
            "w": round(x1 - x0, 3), "h": round(y1 - y0, 3),
            "coverage": round((x1 - x0) * (y1 - y0), 3), "inside": inside}


def fit_camera_precise(center, objs, cam_cfg, aspect=0.62, target_fill=0.86):
    """先按包围球粗取景，再按投影实测迭代缩放距离，让主体占画幅 target_fill。"""
    radius = (objects_bbox(objs)[1] - objects_bbox(objs)[0]).length / 2.0
    cam = frame_camera(center, radius, cam_cfg, aspect)
    lens = float(cam_cfg.get("lens", 45))
    az = math.radians(cam_cfg.get("azimuth", 32))
    el = math.radians(cam_cfg.get("elev", 20))
    dist = (mathutils.Vector(cam.location) - mathutils.Vector(center)).length
    proj = projected_bbox(cam, objs)
    for _ in range(4):
        fill = max(proj["w"], proj["h"])
        if abs(fill - target_fill) < 0.03:
            break
        dist *= fill / target_fill
        loc = (center[0] + dist * math.cos(el) * math.sin(az),
               center[1] - dist * math.cos(el) * math.cos(az),
               center[2] + dist * math.sin(el))
        cam.location = loc
        direction = mathutils.Vector(center) - mathutils.Vector(loc)
        cam.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
        bpy.context.view_layer.update()
        proj = projected_bbox(cam, objs)
    return cam, proj


def render_to(out, samples=48, res=1200, aspect=0.62, exposure=0.9):
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    try:
        scene.cycles.device = "CPU"
        scene.cycles.samples = samples
        scene.cycles.use_denoising = True
        scene.cycles.max_bounces = 6
    except Exception:
        pass
    scene.render.resolution_x = res
    scene.render.resolution_y = max(1, int(res * aspect))
    scene.render.film_transparent = False
    for vt in ("AgX", "Filmic", "Standard"):
        try:
            scene.view_settings.view_transform = vt
            break
        except Exception:
            continue
    try:
        scene.view_settings.look = "AgX - Medium High Contrast"
    except Exception:
        pass
    try:
        scene.view_settings.exposure = exposure
    except Exception:
        pass
    out = os.path.abspath(out)
    os.makedirs(os.path.dirname(out), exist_ok=True)
    scene.render.filepath = out
    scene.render.image_settings.file_format = "PNG"
    bpy.ops.render.render(write_still=True)
    return out


# ---------------------------------------------------------------- 几何自检
def bbox_of_object(o):
    mn, mx = objects_bbox([o])
    return mn, mx


def check_layout(prop_objs, ground_map, top_r, allowed=None):
    """程序化几何自检（替代肉眼）：贴地、越界、互相穿模。
    ground_map: {对象名: 该处基岩顶面高度}；allowed: 允许重叠的组件名集合
    （例如立柱本来就该插进乐台边缘）。返回 {ground, outside, overlaps, items}"""
    allowed = allowed or set()
    items = []
    for o in prop_objs:
        mn, mx = bbox_of_object(o)
        items.append({"name": o.name,
                      "ground": ground_map.get(o.name, 0.0),
                      "mn": [round(v, 3) for v in mn],
                      "mx": [round(v, 3) for v in mx]})
    ground, outside, overlaps = [], [], []
    for it in items:
        mn, mx = it["mn"], it["mx"]
        # 贴地：底面与该处地表高度差超过 6cm 就报（悬浮件已把 z_offset 计入基准）
        dz = mn[2] - it["ground"]
        if abs(dz) > 0.06:
            ground.append({"name": it["name"], "dz_to_surface": round(dz, 3),
                           "why": "底面未贴地表"})
        # 越界：水平外接圆半径 vs 岛顶半径
        r = max(math.hypot(mn[0], mn[1]), math.hypot(mx[0], mx[1]),
                math.hypot(mn[0], mx[1]), math.hypot(mx[0], mn[1]))
        if r > top_r + 0.35:
            outside.append({"name": it["name"], "radius": round(r, 2),
                            "limit": round(top_r + 0.35, 2)})
    skipped = 0
    for i in range(len(items)):
        for j in range(i + 1, len(items)):
            a, b = items[i], items[j]
            if a["name"] in allowed or b["name"] in allowed:
                skipped += 1
                continue
            ox = min(a["mx"][0], b["mx"][0]) - max(a["mn"][0], b["mn"][0])
            oy = min(a["mx"][1], b["mx"][1]) - max(a["mn"][1], b["mn"][1])
            oz = min(a["mx"][2], b["mx"][2]) - max(a["mn"][2], b["mn"][2])
            if ox > 0.02 and oy > 0.02 and oz > 0.02:
                vol = ox * oy * oz
                overlaps.append({"a": a["name"], "b": b["name"],
                                 "overlap_xyz": [round(ox, 2), round(oy, 2), round(oz, 2)],
                                 "volume": round(vol, 3)})
    return {"ground": ground, "outside": outside, "overlaps": overlaps,
            "items": items, "allowed_pairs_skipped": skipped}


# ---------------------------------------------------------------- 组装
def build_island(key, with_lights=True, cam_cfg=None):
    cfg = DEFS.ISLANDS[key]
    top_r = cfg["base"].get("top_radius", DEFS.BASE_TOP_RADIUS)
    base_objs, base_info = build_base(cfg)
    staff_objs, staff_info = build_staff_path(cfg, base_objs)
    props = []
    records = []
    ground_map = {}
    allowed = set()
    placed = {}          # 组件 id → 该组件已放置的对象（供 "on" 支撑面使用）
    for spec in cfg["props"]:
        support = None
        parent_id = spec.get("on")
        if parent_id:
            parent_objs = placed.get(parent_id)
            if parent_objs:
                sz = surface_z(parent_objs, spec["pos"][0], spec["pos"][1])
                support = 0.0 if sz is None else sz
        objs, rec = place_prop(spec, base_objs, support)
        props.extend(objs)
        records.append(rec)
        placed.setdefault(spec["id"], []).extend(objs)
        for o in objs:
            ground_map[o.name] = rec["ground_z"] + rec["z_offset"]
            if spec.get("allow_overlap"):
                allowed.add(o.name)
        if spec.get("allow_overlap"):
            rec["allow_overlap"] = True
    stats = {"island": key, "title": cfg["title"], "concept": cfg["concept"],
             "base": base_info, "staff_path": staff_info,
             "props": records,
             "counts": {"props": len(records),
                        "real_components": sum(1 for r in records if not r["placeholder"]),
                        "placeholders": sum(1 for r in records if r["placeholder"])}}
    if with_lights:
        setup_world(0.85)
        setup_lights(center=(0, 0, 3.0), radius=max(top_r * 1.9, 10.0))
    stats["checks"] = check_layout(props, ground_map, top_r, allowed)
    return {"cfg": cfg, "base_objs": base_objs, "staff_objs": staff_objs,
            "prop_objs": props, "stats": stats, "top_r": top_r}


# ---------------------------------------------------------------- 命令
def cmd_dump(opt):
    """把布局定义写成 models/scenes/layout/<island>.json（交付物）。"""
    os.makedirs(LAYOUT_DIR, exist_ok=True)
    written = []
    for key, cfg in DEFS.ISLANDS.items():
        doc = {
            "island": key,
            "title": cfg["title"],
            "concept": cfg["concept"],
            "units": "meters",
            "base": cfg["base"],
            "base_variant": "%s@%.2f" % (cfg["base"].get("id", "s1_island_tall"),
                                         float(cfg["base"].get("variant_scale", 1.0))),
            "coordinate_system": {
                "origin": "岛心水平投影；岛顶面 z=0",
                "y_axis": "+Y = 南（玩家/相机来向），-Y = 北（纵深/出口朝向）",
                "yaw": "度，绕 Z 轴，0 = 正面朝 +Y",
                "top_radius": cfg["base"].get("top_radius", DEFS.BASE_TOP_RADIUS),
                "top_radius_note": ("7.90 = qa 实测基岩顶面最大值（p95=7.51）；"
                                    "旧口径 7.5 偏小，会把贴岩沿的组件误判为越界"),
            },
            "staff_path": {**cfg["staff_path"],
                           "source": ("component" if os.path.exists(os.path.join(
                               COMP_DIR, "s4_staff_path.glb")) else "procedural"),
                           "emissive": "#6fe6ff",
                           "exit_platform": "末端 -Y 朝向岛外，悬空约 0.55m（传送载体）"},
            "camera": cfg["camera"],
            "props": [
                {**{k: v for k, v in p.items() if k != "placeholder"},
                 "final": ("component" if os.path.exists(
                     os.path.join(COMP_DIR, p["id"].split("#")[0] + ".glb")) else "placeholder"),
                 "placeholder_spec": p.get("placeholder")}
                for p in cfg["props"]
            ],
            "notes": [
                "real_components 存在时自动替换占位几何（见 build 日志）。",
                "placeholder=true 的条目为程序化色块占位，尺寸按计划表 customSize 折算。",
            ],
        }
        p = os.path.join(LAYOUT_DIR, key + ".json")
        with open(p, "w", encoding="utf-8") as f:
            json.dump(doc, f, ensure_ascii=False, indent=2)
        written.append(os.path.relpath(p, PROJ).replace("\\", "/"))
    print("[dump] " + json.dumps({"written": written}, ensure_ascii=False))


def cmd_build(opt):
    t0 = time.time()
    clear()
    key = opt["island"]
    built = build_island(key)
    stats = built["stats"]
    out_glb = os.path.abspath(opt["out"] or
                              os.path.join(PROJ, "models", "scenes", key + ".glb"))
    os.makedirs(os.path.dirname(out_glb), exist_ok=True)
    # 原子发布：先写 .tmp.glb，校验通过再替换正式名，避免下游读到半成品
    tmp_glb = out_glb + ".tmp.glb"
    bpy.ops.export_scene.gltf(filepath=tmp_glb, export_format="GLB",
                              export_apply=True, use_selection=False)
    if os.path.exists(tmp_glb) and os.path.getsize(tmp_glb) > 1024:
        if os.path.exists(out_glb):
            os.remove(out_glb)
        os.rename(tmp_glb, out_glb)
        stats["published"] = True
    else:
        stats["published"] = False
    stats["glb"] = out_glb
    stats["glb_mb"] = round(os.path.getsize(out_glb) / 1024 / 1024, 2) if os.path.exists(out_glb) else 0

    preview = ""
    if opt["preview"]:
        allobjs = built["base_objs"] + built["prop_objs"] + built["staff_objs"]
        mn, mx = objects_bbox(allobjs)
        center = ((mn.x + mx.x) / 2.0, (mn.y + mx.y) / 2.0,
                  (mn.z + mx.z) / 2.0 + float(built["cfg"]["camera"].get("target_lift", 0.0)))
        aspect = float(opt["aspect"])
        cam, proj = fit_camera_precise(center, allobjs, built["cfg"]["camera"], aspect,
                                       float(built["cfg"]["camera"].get("target_fill", 0.86)))
        preview = render_to(opt["preview"], opt["samples"], opt["res"], aspect,
                            float(opt["exposure"]))
        stats["preview"] = preview
        stats["preview_bytes"] = os.path.getsize(preview) if os.path.exists(preview) else 0
        stats["camera"] = {"center": [round(v, 2) for v in center],
                           "proj": proj,
                           "dist": round((mathutils.Vector(cam.location)
                                          - mathutils.Vector(center)).length, 2)}
    stats["seconds"] = round(time.time() - t0, 1)
    stats["samples"] = opt["samples"]
    stats["res"] = opt["res"]
    cp = os.path.join(PROJ, "models", "scenes", "_checks_" + key + ".json")
    with open(cp, "w", encoding="utf-8") as f:
        json.dump(stats, f, ensure_ascii=False, indent=2)
    print("[build] " + json.dumps({
        "island": key, "glb": out_glb, "glb_mb": stats["glb_mb"],
        "preview": preview, "seconds": stats["seconds"],
        "counts": stats["counts"],
        "checks": {k: len(v) for k, v in stats["checks"].items() if isinstance(v, list)},
        "problems": {
            "outside": stats["checks"]["outside"][:6],
            "ground": stats["checks"]["ground"][:6],
            "overlaps": stats["checks"]["overlaps"][:8],
        },
    }, ensure_ascii=False))


def cmd_overview(opt):
    """4 岛并排总览：各自组装后按网格摆开，一个相机一张图。"""
    t0 = time.time()
    clear()
    keys = list(DEFS.ISLANDS.keys())
    spacing = 22.0
    grid = [(0, 0), (1, 0), (0, 1), (1, 1)]     # (col, row) → x/z
    infos = []
    for idx, key in enumerate(keys):
        if idx >= 4:
            break
        # 每座岛独立清空重建代价高；这里一次性构建（基岩+组件都导入同一场景）
        built = build_island(key, with_lights=False)
        col, row = grid[idx]
        dx = (col - 0.5) * spacing
        dy = -(row - 0.5) * spacing
        translate_objs(built["base_objs"] + built["staff_objs"] + built["prop_objs"], dx, dy, 0.0)
        infos.append({"island": key, "offset": [dx, dy],
                      "counts": built["stats"]["counts"]})
    setup_world(0.9)
    setup_lights(center=(0, 0, 2.0), radius=spacing * 2.4)
    # 俯视 3/4 总览相机（按包围球自动取景）
    mn, mx = objects_bbox(list(bpy.context.scene.objects))
    center = ((mn.x + mx.x) / 2.0, (mn.y + mx.y) / 2.0, (mn.z + mx.z) / 2.0 + 2.0)
    radius = (mx - mn).length / 2.0
    aspect = 0.66
    frame_camera(center, radius, {"azimuth": 30.0, "elev": 30.0, "lens": 40.0,
                                  "margin": 1.1, "dist_mul": 1.0}, aspect)
    preview = render_to(opt["preview"] or os.path.join(PROJ, "models", "scenes",
                                                       "preview_all_islands.png"),
                        opt["samples"], opt["res"], aspect)
    print("[overview] " + json.dumps({
        "preview": preview, "bytes": os.path.getsize(preview) if os.path.exists(preview) else 0,
        "seconds": round(time.time() - t0, 1), "islands": infos,
    }, ensure_ascii=False))


def cmd_probe(opt):
    """测量 models/scene_components/*.glb 的原始包围盒 / 面数 / 贴图，供定尺寸与报告用。"""
    out = []
    files = sorted(f for f in os.listdir(COMP_DIR) if f.endswith(".glb"))
    for fn in files:
        p = os.path.join(COMP_DIR, fn)
        clear()
        try:
            objs = import_glb(p)
        except Exception as exc:  # noqa: BLE001
            out.append({"file": fn, "error": str(exc)})
            continue
        mn, mx = objects_bbox(objs)
        size = mx - mn
        tris = 0
        for o in objs:
            if o.type == "MESH" and o.data:
                o.data.calc_loop_triangles()
                tris += len(o.data.loop_triangles)
        out.append({
            "file": fn,
            "mb": round(os.path.getsize(p) / 1024 / 1024, 2),
            "objects": len(objs),
            "tris": tris,
            "bbox_size": [round(v, 3) for v in size],
            "bbox_min": [round(v, 3) for v in mn],
            "bbox_max": [round(v, 3) for v in mx],
            "materials": len({m.name for o in objs if o.type == "MESH" for m in o.data.materials if m}),
        })
    dest = os.path.join(PROJ, "models", "scenes", "_probe_components.json")
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    with open(dest, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, indent=2)
    print("[probe] " + json.dumps(out, ensure_ascii=False))


def cmd_verify(opt):
    """导出后自检：重新 import 4 个 island_*.glb，确认能打开、构件数对、无空壳。"""
    out = []
    for key in DEFS.ISLANDS:
        p = os.path.join(PROJ, "models", "scenes", key + ".glb")
        if not os.path.exists(p):
            out.append({"file": key + ".glb", "error": "missing"})
            continue
        clear()
        try:
            objs = import_glb(p)
        except Exception as exc:  # noqa: BLE001
            out.append({"file": key + ".glb", "error": "import failed: %s" % exc})
            continue
        meshes = [o for o in objs if o.type == "MESH"]
        empty = []
        total_tris = 0
        total_verts = 0
        for o in meshes:
            if not o.data:
                empty.append(o.name)
                continue
            o.data.calc_loop_triangles()
            tris = len(o.data.loop_triangles)
            total_tris += tris
            total_verts += len(o.data.vertices)
            if len(o.data.vertices) == 0:
                empty.append(o.name)
        missing_mats = [o.name for o in meshes
                        if not o.data or not [m for m in o.data.materials if m]]
        mn, mx = objects_bbox(objs)
        out.append({
            "file": key + ".glb",
            "mb": round(os.path.getsize(p) / 1024 / 1024, 2),
            "objects": len(objs), "meshes": len(meshes),
            "empty_shells": empty, "no_material": missing_mats,
            "total_tris": total_tris, "total_verts": total_verts,
            "bbox": [round(v, 2) for v in (mx - mn)],
            "z_min": round(mn.z, 2), "z_max": round(mx.z, 2),
            "ok": not empty and not missing_mats,
        })
    dest = os.path.join(PROJ, "models", "scenes", "_verify_exports.json")
    with open(dest, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, indent=2)
    print("[verify] " + json.dumps(out, ensure_ascii=False))


def main():
    opt = parse_args()
    {
        "dump": cmd_dump,
        "build": cmd_build,
        "overview": cmd_overview,
        "probe": cmd_probe,
        "verify": cmd_verify,
    }.get(opt["cmd"], lambda o: print("[scene] 未知命令 " + o["cmd"]))(opt)


if __name__ == "__main__":
    main()
