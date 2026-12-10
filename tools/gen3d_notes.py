"""生成「立体音符」装饰体 —— 替换 adventure/world_extension.js 里的外围浮空黑岛群。

为什么用程序化建模而不是 AI 生成：
  音符是**强符号化**的形状（符头/符干/符尾/符杠的相对位置是乐理约定），
  AI image-to-3D 很容易把符尾糊成一块、或把空心符头做成实心。
  这里用精确的 2D 字形轮廓 + 挤出成 3D + 霓虹描边，形状是可控且可验证的。

造型语言（与场景一致）：
  - 主体：深靛石/金属 #1b2340，挤出厚度 = 高度的 ~18%，边角小倒角
  - 描边：沿字形轮廓走一圈细霓虹管（#6fe6ff 自发光）—— 对应"边缘还在亮暗的电路纹"
  - 原点在几何中心、XZ 居中、面朝 ±Z：接引擎时直接替换原本的岛实例位置即可

产出（每个音符一个独立 GLB，方便按岛分配不同音符）：
  models/island/notes/note_whole.glb      全音符（空心符头，无符干）
  models/island/notes/note_half.glb       二分音符（空心符头 + 符干）
  models/island/notes/note_quarter.glb    四分音符（实心符头 + 符干）
  models/island/notes/note_eighth.glb     八分音符（+1 条符尾）
  models/island/notes/note_sixteenth.glb  十六分音符（+2 条符尾）
  models/island/notes/note_beamed.glb     双八分音符（两个符头 + 符杠）

用法：
  blender.exe -b --factory-startup --python tools/gen3d_notes.py -- \
      --out models/island/notes [--height 3.0]
"""
import json
import math
import os
import sys

import bpy
import bmesh
from mathutils import Vector

# ---------------------------------------------------------------- 参数
def parse_args():
    argv = sys.argv
    argv = argv[argv.index("--") + 1:] if "--" in argv else []
    opt = {"out": "models/island/notes", "height": 3.0}
    i = 0
    while i < len(argv):
        if argv[i] == "--out":
            opt["out"] = argv[i + 1]; i += 2
        elif argv[i] == "--height":
            opt["height"] = float(argv[i + 1]); i += 2
        else:
            i += 1
    return opt


# ---------------------------------------------------------------- 几何工具
def ellipse(cx, cy, rx, ry, rot_deg=0.0, n=56):
    a = math.radians(rot_deg)
    ca, sa = math.cos(a), math.sin(a)
    pts = []
    for k in range(n):
        t = 2 * math.pi * k / n
        x, y = rx * math.cos(t), ry * math.sin(t)
        pts.append((cx + x * ca - y * sa, cy + x * sa + y * ca))
    return pts


def rect(x0, y0, x1, y1):
    return [(x0, y0), (x1, y0), (x1, y1), (x0, y1)]


def poly(pts):
    return list(pts)


def curve_from_loops(name, loops, extrude=0.09, bevel_depth=0.0, fill=True, res=2):
    """用 Blender 曲线 API 造字形：闭合 POLY spline + 填充挤出 或 描边管。"""
    cu = bpy.data.curves.new(name, "CURVE")
    cu.dimensions = "2D"
    cu.fill_mode = "BOTH" if fill else "NONE"
    cu.extrude = extrude
    cu.bevel_depth = bevel_depth
    cu.bevel_resolution = res
    cu.resolution_u = 4
    for loop in loops:
        sp = cu.splines.new("POLY")
        sp.points.add(len(loop) - 1)
        for i, (x, y) in enumerate(loop):
            sp.points[i].co = (x, y, 0.0, 1.0)
        sp.use_cyclic_u = True
    ob = bpy.data.objects.new(name, cu)
    bpy.context.scene.collection.objects.link(ob)
    return ob


def to_mesh(ob):
    bpy.context.view_layer.objects.active = ob
    ob.select_set(True)
    bpy.ops.object.convert(target="MESH")
    ob = bpy.context.view_layer.objects.active
    # 小倒角，避免尖锐硬边
    bev = ob.modifiers.new("bevel", "BEVEL")
    bev.width = 0.012
    bev.segments = 2
    bev.limit_method = "ANGLE"
    bpy.ops.object.modifier_apply(modifier=bev.name)
    return ob


def make_material(name, base, emission=None, strength=0.0, rough=0.5, metal=0.15):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = (*base, 1.0)
    bsdf.inputs["Roughness"].default_value = rough
    bsdf.inputs["Metallic"].default_value = metal
    if emission:
        if "Emission Color" in bsdf.inputs:
            bsdf.inputs["Emission Color"].default_value = (*emission, 1.0)
            bsdf.inputs["Emission Strength"].default_value = strength
    return mat


def clear_scene():
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)
    for coll in (bpy.data.meshes, bpy.data.materials, bpy.data.curves, bpy.data.objects):
        for it in list(coll):
            if it.users == 0:
                try:
                    coll.remove(it)
                except Exception:
                    pass


# ---------------------------------------------------------------- 音符字形
# 单位坐标系：符头中心 ≈ (0,0)，字形高度 ≈ 1.9（最后统一缩放到目标高度）
NRX, NRY = 0.44, 0.31          # 符头半径
NROT = -20.0                   # 符头倾斜
STEM_X0, STEM_X1 = 0.37, 0.45  # 符干在符头右侧
STEM_TOP = 1.52


def notehead(filled=True, cx=0.0, cy=0.0):
    outer = ellipse(cx, cy, NRX, NRY, NROT)
    if filled:
        return [poly(outer)]
    inner = ellipse(cx, cy, NRX * 0.52, NRY * 0.46, NROT)
    return [poly(outer), poly(inner)]


def stem(cx=0.0, bottom=0.0, top=STEM_TOP):
    return [rect(STEM_X0 + cx, bottom, STEM_X1 + cx, top)]


def flag(cx=0.0, top=STEM_TOP, drop=0.42, w=0.20):
    """符尾：从符干顶端向右下弯的一片。"""
    x = STEM_X1 + cx
    return [poly([
        (x, top),
        (x + w, top - drop * 0.24),
        (x + w * 0.82, top - drop * 0.58),
        (x + w * 0.30, top - drop * 0.86),
        (x + 0.015, top - drop * 0.74),
        (x + w * 0.52, top - drop * 0.52),
        (x + w * 0.60, top - drop * 0.22),
        (x + 0.015, top - drop * 0.10),
    ])]


def beam(x0=STEM_X0, x1=None, y0=STEM_TOP, y1=STEM_TOP, thick=0.20):
    return [poly([(x0, y0 - 0.02), (x1, y1 - 0.02), (x1, y1 + thick), (x0, y0 + thick)])]


def build_note(kind, mat_stone, mat_glow, out_path, target_h):
    clear_scene()
    mat_stone = make_material("note_stone", (0.105, 0.135, 0.245), rough=0.48, metal=0.28)
    mat_glow = make_material("note_glow", (0.04, 0.10, 0.14),
                             emission=(0.435, 0.902, 1.0), strength=4.0, rough=0.3, metal=0.0)

    bodies = []   # (loops, depth)
    neons = []    # loops
    if kind == "whole":
        bodies.append((notehead(filled=False), 0.30))
        neons.extend(notehead(filled=False))
    elif kind == "half":
        bodies.append((notehead(filled=False), 0.30))
        bodies.append((stem(), 0.24))
        neons.extend(notehead(filled=False)); neons.extend(stem())
    elif kind == "quarter":
        bodies.append((notehead(filled=True), 0.30))
        bodies.append((stem(), 0.24))
        neons.extend(notehead(filled=True)); neons.extend(stem())
    elif kind == "eighth":
        bodies.append((notehead(filled=True), 0.30))
        bodies.append((stem(), 0.24))
        bodies.append((flag(), 0.22))
        neons.extend(notehead(filled=True)); neons.extend(stem()); neons.extend(flag())
    elif kind == "sixteenth":
        bodies.append((notehead(filled=True), 0.30))
        bodies.append((stem(), 0.24))
        bodies.append((flag(top=STEM_TOP), 0.22))
        bodies.append((flag(top=STEM_TOP - 0.33, drop=0.38), 0.22))
        neons.extend(notehead(filled=True)); neons.extend(stem())
        neons.extend(flag(top=STEM_TOP)); neons.extend(flag(top=STEM_TOP - 0.33, drop=0.38))
    elif kind == "beamed":
        b1 = notehead(filled=True, cx=0.0, cy=0.0)
        b2 = notehead(filled=True, cx=0.86, cy=0.20)
        s1 = stem(cx=0.0, bottom=0.0, top=STEM_TOP)
        s2 = stem(cx=0.86, bottom=0.20, top=STEM_TOP + 0.20)
        bm = beam(x0=STEM_X0, x1=STEM_X1 + 0.86, y0=STEM_TOP, y1=STEM_TOP + 0.20, thick=0.22)
        for part, dep in ((b1, 0.30), (b2, 0.30), (s1, 0.24), (s2, 0.24), (bm, 0.22)):
            bodies.append((part, dep))
        for part in (b1, b2, s1, s2, bm):
            neons.extend(part)
    else:
        raise SystemExit("未知音符类型: " + kind)

    made = []
    for idx, (loops, dep) in enumerate(bodies):
        ob = curve_from_loops(f"{kind}_body{idx}", loops, extrude=dep / 2, bevel_depth=0.0, fill=True)
        ob.data.materials.append(mat_stone)
        made.append(to_mesh(ob))

    glow_obs = []
    for idx, loop in enumerate(neons):
        ob = curve_from_loops(f"{kind}_neon{idx}", [loop], extrude=0.0, bevel_depth=0.022, fill=False, res=2)
        ob.data.materials.append(mat_glow)
        glow_obs.append(to_mesh(ob))

    # 合并成一个对象（多材质）
    bpy.ops.object.select_all(action="DESELECT")
    for ob in made + glow_obs:
        ob.select_set(True)
    bpy.context.view_layer.objects.active = made[0]
    bpy.ops.object.join()
    obj = bpy.context.view_layer.objects.active
    obj.name = "note_" + kind

    # 字形在 XY 平面、厚度沿 Z → 绕 X 转 +90°，让"高"变成 Blender +Z（导出后 = glTF +Y）
    obj.rotation_euler = (math.radians(90.0), 0.0, 0.0)
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.transform_apply(location=False, rotation=True, scale=True)
    bpy.ops.object.shade_smooth()

    # 归一：高 = target_h，XZ 居中，原点在几何中心
    co = [obj.matrix_world @ v.co for v in obj.data.vertices]
    mn = Vector((min(c.x for c in co), min(c.y for c in co), min(c.z for c in co)))
    mx = Vector((max(c.x for c in co), max(c.y for c in co), max(c.z for c in co)))
    h = mx.z - mn.z
    s = target_h / h
    for v in obj.data.vertices:
        v.co = Vector((v.co.x * s, v.co.y * s, v.co.z * s))
    obj.data.update()
    co = [v.co for v in obj.data.vertices]
    mn = Vector((min(c.x for c in co), min(c.y for c in co), min(c.z for c in co)))
    mx = Vector((max(c.x for c in co), max(c.y for c in co), max(c.z for c in co)))
    cx, cy, cz = (mn.x + mx.x) / 2, (mn.y + mx.y) / 2, (mn.z + mx.z) / 2
    for v in obj.data.vertices:
        v.co = Vector((v.co.x - cx, v.co.y - cy, v.co.z - cz))
    obj.data.update()

    os.makedirs(os.path.dirname(os.path.abspath(out_path)) or ".", exist_ok=True)
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.export_scene.gltf(
        filepath=out_path, export_format="GLB", use_selection=True,
        export_materials="EXPORT", export_apply=True, export_yup=True,
    )
    co = [v.co for v in obj.data.vertices]
    mn = [round(min(c[i] for c in co), 4) for i in range(3)]
    mx = [round(max(c[i] for c in co), 4) for i in range(3)]
    print("[notes] " + json.dumps({
        "kind": kind, "file": out_path, "bytes": os.path.getsize(out_path),
        "bbox_blender_min": mn, "bbox_blender_max": mx,
        "triangles": sum(len(p.vertices) - 2 for p in obj.data.polygons),
        "materials": len(obj.data.materials),
    }, ensure_ascii=False))


def main():
    opt = parse_args()
    kinds = ["whole", "half", "quarter", "eighth", "sixteenth", "beamed"]
    for kind in kinds:
        build_note(kind, None, None,
                   os.path.join(opt["out"], f"note_{kind}.glb"), opt["height"])


if __name__ == "__main__":
    main()
