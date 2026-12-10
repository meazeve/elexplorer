"""
============================================================
《Elexplorer》—— Blender 概念草模（blockout）生成脚本
============================================================
用途：在 Blender 里一键生成冒险模式三岛的灰盒草模，导出 GLB，
      用于快速试探空间比例与相机手感（对应 PRD 的 T7 / 快速试探）。

用法（二选一）：
  1) Blender 界面：Scripting 工作区 → 打开本文件 → Run Script
  2) 命令行：
     blender --background --python tools/blender_blockout.py -- --out D:/out/blockout.glb

可选参数：
  --out PATH      输出 GLB 路径（默认同目录 blockout.glb）
  --no-export     只建模不导出

注意：需要 Blender 3.x / 4.x。脚本只用 bpy 内置几何体，无外部依赖。
"""

import sys
import os

try:
    import bpy
    from mathutils import Vector
except ImportError:  # 在非 Blender 环境被误调用
    print("[blockout] 这里不是 Blender 环境（缺少 bpy）。请用：")
    print('  blender --background --python tools/blender_blockout.py -- --out D:/out/blockout.glb')
    sys.exit(0)


# ---------------- 与 adventure/world.js 保持一致的世界参数 ----------------
ISLANDS = [
    {"id": "home", "pos": (0.0, 0.0, 0.0), "radius": 6.0, "thickness": 0.9},
    {"id": "mid", "pos": (0.0, 1.2, -12.0), "radius": 5.2, "thickness": 0.9},
    {"id": "high", "pos": (0.0, 3.4, -26.0), "radius": 4.2, "thickness": 0.9},
]
BRIDGES = [{"from": 0, "to": 1, "width": 1.6}, {"from": 1, "to": 2, "width": 1.4}]
WALL = {"center": (0.0, 2.8, -15.4), "size": (4.2, 3.2, 0.5)}
LEDGE = {"center": (0.0, 4.25, -16.6), "size": (4.2, 0.3, 2.2)}


def parse_args():
    argv = sys.argv
    argv = argv[argv.index("--") + 1:] if "--" in argv else []
    out = None
    export = True
    i = 0
    while i < len(argv):
        if argv[i] == "--out" and i + 1 < len(argv):
            out = argv[i + 1]
            i += 2
        elif argv[i] == "--no-export":
            export = False
            i += 1
        else:
            i += 1
    if out is None:
        out = os.path.join(os.path.dirname(os.path.abspath(__file__)), "blockout.glb")
    return out, export


def clear_scene():
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)
    for block in (bpy.data.meshes, bpy.data.materials, bpy.data.objects):
        for item in list(block):
            if item.users == 0:
                block.remove(item)


def make_material(name, color, emission=None):
    mat = bpy.data.materials.get(name)
    if mat:
        return mat
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    if bsdf:
        bsdf.inputs["Base Color"].default_value = (*color, 1.0)
        bsdf.inputs["Roughness"].default_value = 0.82
        if emission and "Emission Color" in bsdf.inputs:
            bsdf.inputs["Emission Color"].default_value = (*emission, 1.0)
            bsdf.inputs["Emission Strength"].default_value = 1.2
    return mat


def add_cylinder(name, radius, depth, loc, mat):
    bpy.ops.mesh.primitive_cylinder_add(vertices=40, radius=radius, depth=depth, location=loc)
    obj = bpy.context.active_object
    obj.name = name
    obj.data.materials.append(mat)
    return obj


def add_box(name, size, loc, mat):
    bpy.ops.mesh.primitive_cube_add(size=1, location=loc)
    obj = bpy.context.active_object
    obj.name = name
    obj.scale = (size[0] / 2, size[1] / 2, size[2] / 2)
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    obj.data.materials.append(mat)
    return obj


def add_ico(name, radius, loc, mat):
    bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=1, radius=radius, location=loc)
    obj = bpy.context.active_object
    obj.name = name
    obj.data.materials.append(mat)
    return obj


def build():
    clear_scene()

    mat_rock = make_material("Blockout_Rock", (0.08, 0.10, 0.18))
    mat_deck = make_material("Blockout_Deck", (0.14, 0.17, 0.30))
    mat_glow = make_material("Blockout_Glow", (0.40, 0.85, 1.0), emission=(0.43, 0.90, 1.0))

    coll = bpy.data.collections.new("Blockout_Adventure")
    bpy.context.scene.collection.children.link(coll)

    def link(obj):
        for c in obj.users_collection:
            c.objects.unlink(obj)
        coll.objects.link(obj)
        return obj

    # 岛
    for isl in ISLANDS:
        x, y, z = isl["pos"]
        cyl = add_cylinder(
            "Island_" + isl["id"], isl["radius"], isl["thickness"],
            (x, z, y - isl["thickness"] / 2), mat_deck,
        )
        link(cyl)
        # 岛底碎块（浮空感）
        for k in range(5):
            import math
            a = (k / 5.0) * math.tau
            r = isl["radius"] * (0.35 + (k % 3) * 0.12)
            rock = add_ico(
                f"Rock_{isl['id']}_{k}", 0.5 + (k % 3) * 0.25,
                (x + math.cos(a) * r, z + math.sin(a) * r, y - isl["thickness"] - 0.9 - (k % 2) * 0.4),
                mat_rock,
            )
            link(rock)

    # 桥
    for br in BRIDGES:
        a = ISLANDS[br["from"]]["pos"]
        b = ISLANDS[br["to"]]["pos"]
        ax, ay, az = a
        bx, by, bz = b
        mid = ((ax + bx) / 2, (az + bz) / 2, (ay + by) / 2)
        length = ((bx - ax) ** 2 + (by - ay) ** 2 + (bz - az) ** 2) ** 0.5 * 0.72
        deck = add_box(f"Bridge_{br['from']}_{br['to']}", (br["width"], length, 0.22), mid, mat_deck)
        link(deck)

    # 中岛高墙 + 墙顶平台
    wall = add_box("ClimbWall", WALL["size"], WALL["center"], mat_deck)
    link(wall)
    ledge = add_box("WallLedge", LEDGE["size"], LEDGE["center"], mat_deck)
    link(ledge)

    # 攀爬提示条（发光）
    for i in range(4):
        grip = add_box(
            f"ClimbGrip_{i}", (0.5, 0.1, 0.08),
            (-1.4 + i * 0.95, WALL["center"][1] - 1.3 + i * 0.7, WALL["center"][2] + 0.28),
            mat_glow,
        )
        link(grip)

    # 出生点标记环（用薄圆盘代替）
    spawn = add_cylinder("SpawnRing", 0.85, 0.03, (0.0, 2.2, 0.02), mat_glow)
    link(spawn)

    # 高岛乐符雕塑（简化为环体）
    sx, sy, sz = ISLANDS[2]["pos"]
    bpy.ops.mesh.primitive_torus_add(
        major_radius=0.7, minor_radius=0.2, location=(sx, sz - 2.2, sy + 2.2),
    )
    tor = bpy.context.active_object
    tor.name = "NoteStatue"
    tor.data.materials.append(mat_glow)
    link(tor)

    # 相机（方便直接在视口看比例）
    bpy.ops.object.camera_add(location=(0, 7.5, 14))
    cam = bpy.context.active_object
    cam.name = "BlockoutCam"
    cam.rotation_euler = (1.15, 0.0, 0.0)
    link(cam)
    bpy.context.scene.camera = cam

    print(f"[blockout] 完成：{len(coll.objects)} 个对象")


def export_glb(path):
    os.makedirs(os.path.dirname(os.path.abspath(path)) or ".", exist_ok=True)
    bpy.ops.object.select_all(action="SELECT")
    kwargs = {"filepath": path, "export_format": "GLB", "use_selection": True}
    # 兼容不同 Blender 版本的参数名
    try:
        bpy.ops.export_scene.gltf(**kwargs)
    except TypeError:
        kwargs.pop("use_selection", None)
        bpy.ops.export_scene.gltf(**kwargs)
    size_kb = os.path.getsize(path) / 1024
    print(f"[blockout] 已导出 {path}  ({size_kb:.1f} KB)")


def main():
    out, do_export = parse_args()
    build()
    if do_export:
        export_glb(out)
    else:
        print("[blockout] 跳过导出（--no-export）")


if __name__ == "__main__":
    main()
