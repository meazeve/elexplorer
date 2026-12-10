"""场景构图验证渲染：把岛 / 石碑 / 悬浮音符按真实布局关系组装并渲染。

目的：本会话没人能看图，孤立资产截图无法判断"比例是否协调、氛围是否成立"。
把资产放回它们实际会出现的空间关系里渲染，人眼只需看 1~2 张图就能判断。

布局依据 adventure/world.js 与 world_extension.js 的真实参数：
  - 主岛 home: 半径 7.5，岛面 y=0
  - 外围浮空岛群：环状 半径 24~70、y=-6~14、r=1.6~4.6 → 换成音符
  - 石碑：底面 y=0、高 2.2、朝 -Z

注意：本文件曾被 PowerShell 的 Get-Content/Set-Content 往返破坏过（中文注释变乱码、
行被折叠成 IndentationError）。改这个文件请用编辑器，不要用 shell 文本替换。

用法：
  blender.exe -b --factory-startup --python tools/gen3d_scene_preview.py -- \
      --out models/generated/preview_scene_notes.png [--samples 40] [--res 1200]
"""
import json
import math
import os
import sys

import bpy
import mathutils


def parse_args():
    argv = sys.argv
    argv = argv[argv.index("--") + 1:] if "--" in argv else []
    opt = {"out": "models/generated/preview_scene_notes.png", "samples": 40, "res": 1200}
    i = 0
    while i < len(argv):
        if argv[i] == "--out":
            opt["out"] = argv[i + 1]; i += 2
        elif argv[i] == "--samples":
            opt["samples"] = int(argv[i + 1]); i += 2
        elif argv[i] == "--res":
            opt["res"] = int(argv[i + 1]); i += 2
        else:
            i += 1
    return opt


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


def move(objs, dx, dy, dz):
    for o in objs:
        if o.parent is None:
            o.location.x += dx
            o.location.y += dy
            o.location.z += dz


def main():
    opt = parse_args()
    clear()
    PROJ = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    island = os.path.join(PROJ, "models", "island", "island_platform.glb")
    stele = os.path.join(PROJ, "models", "blockout", "stele.glb")
    notes_dir = os.path.join(PROJ, "models", "island", "notes")

    # ---- home 岛（顶面 z=0，中心原点）----
    move(import_glb(island), 0, 0, 0)

    # ---- 石碑：站在岛面上，位于玩家前方偏左；正面朝 -Z ----
    st = import_glb(stele)
    move(st, 2.4, -2.6, 0.0)
    for o in st:
        if o.parent is None:
            o.rotation_euler = (0, 0, math.pi)   # 正面朝 +Y（朝向站在 +Y 的观者）

    # ---- 悬浮音符：集中在玩家前方（-Y）与两侧上空 ----
    # (x, y, z, 音符类型)，数值参照原岛群：岛半径 3.2~9.2m、高度 -6~14m
    layout = [
        (-9.0, -18.0, 7.0, "quarter"),
        (11.0, -22.0, 10.5, "eighth"),
        (2.0, -15.0, 13.5, "beamed"),
        (-16.0, -14.0, 8.5, "half"),
        (17.0, -13.0, 12.0, "sixteenth"),
        (-3.0, -26.0, 5.0, "whole"),
    ]
    for x, y, z, kind in layout:
        path = os.path.join(notes_dir, f"note_{kind}.glb")
        if not os.path.exists(path):
            continue
        objs = import_glb(path)
        move(objs, x, y, z)
        for o in objs:
            if o.parent is None:
                # 字形面朝原点方向（让观众看到正面）
                o.rotation_euler = (0, 0, math.atan2(-y, -x) + math.pi / 2)

    # ---- 环境 ----
    world = bpy.data.worlds.new("W")
    bpy.context.scene.world = world
    world.use_nodes = True
    bg = world.node_tree.nodes["Background"]
    bg.inputs[0].default_value = (0.016, 0.024, 0.055, 1.0)
    bg.inputs[1].default_value = 1.0

    def add_light(loc, energy, color, size=18.0):
        d = bpy.data.lights.new("L", type="AREA")
        d.energy = energy
        d.color = color
        d.size = size
        o = bpy.data.objects.new("L", d)
        bpy.context.scene.collection.objects.link(o)
        o.location = loc
        o.rotation_euler = mathutils.Vector((0, 0, 0)) and (0, 0, 0)
        # 让面光朝场景中心
        direction = mathutils.Vector((0.0, -10.0, 6.0)) - mathutils.Vector(loc)
        o.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
        return o

    add_light((10, 6, 18), 4000, (0.72, 0.84, 1.0), 24)     # 主光（右上前）
    add_light((-16, -10, 14), 2600, (0.45, 0.80, 1.0), 22)  # 青色补光（左后）
    add_light((0, -30, 8), 1600, (0.55, 0.70, 1.0), 20)     # 远处冷光，照亮空中音符

    # ---- 相机：玩家视线（站在岛上，眼高 1.7m）----
    cam_data = bpy.data.cameras.new("Cam")
    cam_data.lens = 22
    cam = bpy.data.objects.new("Cam", cam_data)
    bpy.context.scene.collection.objects.link(cam)
    bpy.context.scene.camera = cam
    cam.location = (0.0, 7.5, 1.7)
    target = mathutils.Vector((0.0, -16.0, 8.5))
    cam.rotation_euler = (target - mathutils.Vector(cam.location)).to_track_quat("-Z", "Y").to_euler()

    # ---- 渲染 ----
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    try:
        scene.cycles.device = "CPU"
        scene.cycles.samples = opt["samples"]
        scene.cycles.use_denoising = True
    except Exception:
        pass
    scene.render.resolution_x = opt["res"]
    scene.render.resolution_y = int(opt["res"] * 0.62)
    scene.render.film_transparent = False
    try:
        scene.view_settings.view_transform = "Filmic"
    except Exception:
        pass
    out = os.path.abspath(opt["out"])
    os.makedirs(os.path.dirname(out), exist_ok=True)
    scene.render.filepath = out
    scene.render.image_settings.file_format = "PNG"
    bpy.ops.render.render(write_still=True)
    print("[scene] " + json.dumps(
        {"objects": len(bpy.context.scene.objects), "out": out,
         "bytes": os.path.getsize(out) if os.path.exists(out) else 0}, ensure_ascii=False))


if __name__ == "__main__":
    main()
