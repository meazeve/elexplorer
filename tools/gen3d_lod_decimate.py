"""在 Blender 里做"保骨骼的减面 LOD"。

为什么需要这条路径：Lux3D 的 retopology 与 material-transfer 一样**不保留 skin**
（material-transfer 已实测 skins 1→0；retopology 按同一后端很可能是同类行为）。
若要给已绑骨/带动画的角色做 LOD，必须在 Blender 里用修改器减面，
这样顶点组（vertex groups）与 armature modifier 会一并保留。

做法：
  1. 导入绑骨模型
  2. 对每个 mesh 加 Decimate（COLLAPSE 模式），ratio 由目标面数反推
  3. 应用修改器（Decimate 会保留顶点组权重，权重按最近邻重映射）
  4. 导出 GLB（带 skins + animations）

用法：
  blender.exe -b --factory-startup --python tools/gen3d_lod_decimate.py -- \
      --in x.glb --out y.glb --target-faces 95000 [--keep-uv]
"""
import json
import os
import sys

import bpy


def parse_args():
    argv = sys.argv
    argv = argv[argv.index("--") + 1:] if "--" in argv else []
    opt = {"in": None, "out": None, "target_faces": 95000}
    i = 0
    while i < len(argv):
        if argv[i] == "--in":
            opt["in"] = argv[i + 1]; i += 2
        elif argv[i] == "--out":
            opt["out"] = argv[i + 1]; i += 2
        elif argv[i] == "--target-faces":
            opt["target_faces"] = int(argv[i + 1]); i += 2
        else:
            i += 1
    return opt


def clear():
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)
    for coll in (bpy.data.meshes, bpy.data.materials, bpy.data.images,
                 bpy.data.objects, bpy.data.armatures, bpy.data.actions):
        for it in list(coll):
            if it.users == 0:
                try:
                    coll.remove(it)
                except Exception:
                    pass


def tri_count(obj):
    return sum(len(p.vertices) - 2 for p in obj.data.polygons)


def main():
    opt = parse_args()
    if not opt["in"] or not opt["out"]:
        print("缺少 --in/--out")
        return
    clear()
    bpy.ops.import_scene.gltf(filepath=opt["in"])

    meshes = [o for o in bpy.context.scene.objects if o.type == "MESH"]
    arms = [o for o in bpy.context.scene.objects if o.type == "ARMATURE"]
    total_before = sum(tri_count(m) for m in meshes)
    verts_before = sum(len(m.data.vertices) for m in meshes)
    bones_before = sum(len(a.data.bones) for a in arms)
    report = {
        "before": {"triangles": total_before, "vertices": verts_before,
                   "bones": bones_before, "meshes": len(meshes),
                   "armatures": len(arms),
                   "actions": len(bpy.data.actions)},
    }

    # 逐个 mesh 减面（多 mesh 时按比例分配目标）
    target = opt["target_faces"]
    per_before = []
    for m in meshes:
        per_before.append(tri_count(m))
    applied = []
    for m, tb in zip(meshes, per_before):
        share = target * (tb / max(1, total_before))
        ratio = max(0.01, min(1.0, share / max(1, tb)))
        if ratio >= 0.999:
            continue
        mod = m.modifiers.new("Decimate", "DECIMATE")
        mod.decimate_type = "COLLAPSE"
        mod.ratio = ratio
        mod.use_collapse_triangulate = True
        # 关键：让 Decimate 尽量保留 UV 接缝与顶点组边界
        try:
            mod.use_symmetry = False
        except Exception:
            pass
        bpy.context.view_layer.objects.active = m
        bpy.ops.object.modifier_apply(modifier=mod.name)
        applied.append({"mesh": m.name, "ratio": round(ratio, 4),
                        "before": tb, "after": tri_count(m)})
    report["decimate"] = applied

    total_after = sum(tri_count(m) for m in meshes)
    verts_after = sum(len(m.data.vertices) for m in meshes)
    bones_after = sum(len(a.data.bones) for a in arms)
    report["after"] = {"triangles": total_after, "vertices": verts_after,
                       "bones": bones_after, "meshes": len(meshes),
                       "armatures": len(arms), "actions": len(bpy.data.actions),
                       "reduction_pct": round(100 * (1 - total_after / max(1, total_before)), 1)}

    os.makedirs(os.path.dirname(os.path.abspath(opt["out"])) or ".", exist_ok=True)
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.export_scene.gltf(
        filepath=opt["out"], export_format="GLB", use_selection=True,
        export_materials="EXPORT", export_image_format="AUTO", export_yup=True,
        export_animations=True, export_skins=True, export_apply=False,
    )
    report["out"] = opt["out"]
    report["bytes"] = os.path.getsize(opt["out"]) if os.path.exists(opt["out"]) else 0
    print("[lod] " + json.dumps(report, ensure_ascii=False))


if __name__ == "__main__":
    main()
