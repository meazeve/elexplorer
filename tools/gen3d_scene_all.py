"""全资产组合验证渲染：把本轮所有新资产放进同一个场景，一次看清比例关系。

为什么要这张图：本会话没人能看图。逐个资产的孤立截图无法回答
"新 NPC 和石碑站在一起比例对不对""天上音符会不会太大/太小""换装后的人在场景里什么样"。
把资产按其将来真实出现的位置摆好渲染一张，人眼一次就能判断。

场景内容（全部来自真实交付文件）：
  - home 岛     models/island/island_platform.glb（r=7.5，顶面 y=0）
  - 石碑        models/blockout/stele.glb（2.2m，贴岛面）
  - 新 NPC 铎   models/generated/npc4_v2.glb（1.7m，站岛面）
  - 换装角色     models/generated/graft_luxi_outfit.glb（律析『校订者』）
  - 立体音符 ×4  models/island/notes/*.glb（空中，按原岛群分布）

用法：
  blender.exe -b --factory-startup --python tools/gen3d_scene_all.py -- \
      --out models/generated/preview_scene_all.png [--samples 48] [--res 1400]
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
    opt = {"out": "models/generated/preview_scene_all.png", "samples": 48, "res": 1400}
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
                 bpy.data.objects, bpy.data.lights, bpy.data.cameras,
                 bpy.data.armatures, bpy.data.actions):
        for it in list(coll):
            if it.users == 0:
                try:
                    coll.remove(it)
                except Exception:
                    pass


def import_glb(path):
    if not os.path.exists(path):
        print("[scene] 跳过（不存在）:", path)
        return []
    before = set(bpy.context.scene.objects)
    bpy.ops.import_scene.gltf(filepath=path)
    return [o for o in bpy.context.scene.objects if o not in before]


def move(objs, dx, dy, dz, rot_z_deg=None):
    for o in objs:
        if o.parent is None:
            o.location.x += dx
            o.location.y += dy
            o.location.z += dz
            if rot_z_deg is not None:
                o.rotation_euler.z += math.radians(rot_z_deg)


def main():
    opt = parse_args()
    clear()
    PROJ = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    P = lambda *a: os.path.join(PROJ, *a)

    # ---- 岛（顶面 z=0）----
    move(import_glb(P("models", "island", "island_platform.glb")), 0, 0, 0)

    # ---- 石碑：玩家前方偏左，正面朝 +Y（观者侧）----
    move(import_glb(P("models", "blockout", "stele.glb")), 2.6, -2.2, 0.0, rot_z_deg=180)

    # ---- 新 NPC 铎：站岛面右侧 ----
    move(import_glb(P("models", "generated", "npc4_v2.glb")), -2.2, -1.4, 0.0, rot_z_deg=160)

    # ---- 换装后的律析：站岛面左侧（用静态姿态，不播动画）----
    move(import_glb(P("models", "generated", "graft_luxi_outfit.glb")), 0.6, 1.2, 0.0, rot_z_deg=190)

    # ---- 空中音符 ----
    layout = [
        (-9.0, -16.0, 7.0, "quarter"),
        (10.0, -19.0, 10.5, "eighth"),
        (1.0, -13.0, 13.0, "beamed"),
        (-14.0, -12.0, 8.0, "half"),
    ]
    for x, y, z, kind in layout:
        objs = import_glb(P("models", "island", "notes", f"note_{kind}.glb"))
        move(objs, x, y, z, rot_z_deg=math.degrees(math.atan2(-y, -x)) + 90)

    # ---- 环境 ----
    world = bpy.data.worlds.new("W")
    bpy.context.scene.world = world
    world.use_nodes = True
    world.node_tree.nodes["Background"].inputs[0].default_value = (0.016, 0.024, 0.055, 1.0)

    def add_light(loc, energy, color, size=18.0, aim=(0.0, -8.0, 5.0)):
        d = bpy.data.lights.new("L", type="AREA")
        d.energy = energy
        d.color = color
        d.size = size
        o = bpy.data.objects.new("L", d)
        bpy.context.scene.collection.objects.link(o)
        o.location = loc
        o.rotation_euler = (mathutils.Vector(aim) - mathutils.Vector(loc)).to_track_quat("-Z", "Y").to_euler()

    add_light((9, 4, 16), 3600, (0.75, 0.85, 1.0), 20)
    add_light((-14, -8, 12), 2200, (0.45, 0.80, 1.0), 18)
    add_light((0, -26, 9), 1400, (0.55, 0.70, 1.0), 18)

    # ---- 相机：略高于人眼、能同时装下岛面三人 + 天上音符 ----
    cam_data = bpy.data.cameras.new("Cam")
    cam_data.lens = 20
    cam = bpy.data.objects.new("Cam", cam_data)
    bpy.context.scene.collection.objects.link(cam)
    bpy.context.scene.camera = cam
    cam.location = (0.0, 9.0, 2.6)
    target = mathutils.Vector((0.0, -9.0, 7.0))
    cam.rotation_euler = (target - mathutils.Vector(cam.location)).to_track_quat("-Z", "Y").to_euler()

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
