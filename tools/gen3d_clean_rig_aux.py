"""清理 Lux3D auto-rig 输出里的多余辅助对象（如半径 1m 的 Icosphere）。

为什么需要：auto-rig（taskId 8168456）返回的 GLB 里除了主角网格和骨架，
还带一个**独立、无材质、半径 1m 的 Icosphere**。它会把角色整个包住，
在引擎/预览里表现为"角色缩成一个小点"（本轮实测：预览覆盖率从 0.35 掉到 0.026）。

判据（保守，避免误删真实部件）：
  删除满足**全部**条件的 MESH：
    1. 没有材质槽（len(materials) == 0）
    2. 不是骨架的父子网格（parent 不是 ARMATURE），或顶点数 < 100
    3. 名字匹配 Icosphere/Sphere/Cube/Bone 之类辅助体
  其余一律保留。

用法：
  blender.exe -b --factory-startup --python tools/gen3d_clean_rig_aux.py -- \
      --in a.glb --out b.glb
"""
import json
import os
import sys

import bpy

AUX_NAME_HINTS = ("icosphere", "sphere", "cube", "plane", "bone", "helper", "camera", "light")


def parse_args():
    argv = sys.argv
    argv = argv[argv.index("--") + 1:] if "--" in argv else []
    opt = {"in": None, "out": None}
    i = 0
    while i < len(argv):
        for k in ("in", "out"):
            if argv[i] == "--" + k:
                opt[k] = argv[i + 1]
                i += 2
                break
        else:
            i += 1
    return opt


def main():
    opt = parse_args()
    if not (opt["in"] and opt["out"]):
        print("缺少 --in/--out")
        return

    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)
    bpy.ops.import_scene.gltf(filepath=opt["in"])

    before = []
    removed = []
    kept = []
    for ob in list(bpy.context.scene.objects):
        if ob.type != "MESH":
            continue
        before.append(ob.name)
        no_mat = len(ob.data.materials) == 0
        low = ob.name.lower()
        name_hint = any(h in low for h in AUX_NAME_HINTS)
        is_child_of_arm = ob.parent is not None and ob.parent.type == "ARMATURE"
        small = len(ob.data.vertices) < 100
        # 三个条件同时满足才删：无材质 + 名字像辅助体 + （非骨架子级 或 顶点很少）
        if no_mat and name_hint and ((not is_child_of_arm) or small):
            removed.append({"name": ob.name, "verts": len(ob.data.vertices),
                            "materials": len(ob.data.materials)})
            bpy.data.objects.remove(ob, do_unlink=True)
        else:
            kept.append(ob.name)

    arms = [o for o in bpy.context.scene.objects if o.type == "ARMATURE"]
    meshes = [o for o in bpy.context.scene.objects if o.type == "MESH"]

    os.makedirs(os.path.dirname(os.path.abspath(opt["out"])) or ".", exist_ok=True)
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.export_scene.gltf(
        filepath=opt["out"], export_format="GLB", use_selection=True,
        export_materials="EXPORT", export_image_format="AUTO", export_yup=True,
        export_animations=True, export_skins=True, export_apply=False,
    )
    print("[clean] " + json.dumps({
        "in": opt["in"], "out": opt["out"],
        "meshes_before": before, "removed": removed, "kept_meshes": kept,
        "armatures": len(arms), "bones": sum(len(a.data.bones) for a in arms),
        "actions": len(bpy.data.actions),
        "meshes_after": len(meshes),
        "bytes": os.path.getsize(opt["out"]) if os.path.exists(opt["out"]) else 0,
    }, ensure_ascii=False))


if __name__ == "__main__":
    main()
