"""贴图移植：把"材质重绘"输出的贴图装回**原始绑骨模型**，保住 rig + animation。

背景（本轮实测结论）：
  Lux3D 的材质重绘（v3.0-standard）输出会把骨骼与蒙皮剥掉：
    luxi_rigged.glb        nodes=54  skins=1  verts=18082
    matxfer_luxi.glb       nodes=1   skins=0  verts=18082
  但两者**顶点位置与 UV 完全一致**（最大差 0.000000），说明 UV 布局没变。
  于是"换装"可以走：材质重绘出贴图 → 移植回绑骨原模型 → rig/动画不动。

做法：导入绑骨模型 A 与重绘结果 B，把 A 的 BaseColor/法线/其它贴图节点换成 B 的
同名槽位贴图（按贴图用途匹配：BaseColor 换 BaseColor，Normal 换 Normal），再导出。

用法：
  blender.exe -b --factory-startup --python tools/gen3d_texture_graft.py -- \
      --rig models/rigged/luxi_idle_animation.glb \
      --paint models/generated/raw/matxfer_luxi.glb \
      --out models/generated/graft_luxi_idle_costume.glb
"""
import json
import os
import sys

import bpy


def parse_args():
    argv = sys.argv
    argv = argv[argv.index("--") + 1:] if "--" in argv else []
    opt = {"rig": None, "paint": None, "out": None}
    i = 0
    while i < len(argv):
        for k in ("rig", "paint", "out"):
            if argv[i] == "--" + k:
                opt[k] = argv[i + 1]
                i += 2
                break
        else:
            i += 1
    return opt


def clear():
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)
    for coll in (bpy.data.meshes, bpy.data.materials, bpy.data.images,
                 bpy.data.objects, bpy.data.armatures):
        for it in list(coll):
            if it.users == 0:
                try:
                    coll.remove(it)
                except Exception:
                    pass


def color_images():
    """收集"接到 Base Color / Normal / 其它输入"的图片，按用途归类。"""
    found = {"base": [], "normal": [], "other": []}
    for mat in bpy.data.materials:
        if not mat.use_nodes:
            continue
        for node in mat.node_tree.nodes:
            if node.type != "BSDF_PRINCIPLED":
                continue
            for slot, key in (("Base Color", "base"), ("Normal", "normal")):
                inp = node.inputs.get(slot)
                if not inp:
                    continue
                for link in inp.links:
                    src = link.from_node
                    # Normal 通常经 Normal Map 节点中转
                    if src.type == "NORMAL_MAP":
                        for l2 in src.inputs.get("Color").links:
                            if l2.from_node.type == "TEX_IMAGE" and l2.from_node.image:
                                found[key].append(l2.from_node.image)
                    elif src.type == "TEX_IMAGE" and src.image:
                        found[key].append(src.image)
    # 兜底：剩下没归类到的图当 other
    classified = set(id(x) for k in ("base", "normal") for x in found[k])
    for img in bpy.data.images:
        if img.source == "FILE" and img.size[0] > 0 and id(img) not in classified:
            found["other"].append(img)
    return found


def main():
    opt = parse_args()
    if not (opt["rig"] and opt["paint"] and opt["out"]):
        print("缺少 --rig/--paint/--out")
        return

    clear()
    bpy.ops.import_scene.gltf(filepath=opt["paint"])
    paint = color_images()
    print("[graft] 重绘结果贴图: " + json.dumps(
        {k: [i.name for i in v] for k, v in paint.items()}, ensure_ascii=False))
    # 记录重绘贴图的像素数据，稍后写回绑定模型
    paint_pixels = {}
    sizes = {}
    for key, imgs in paint.items():
        for idx, img in enumerate(imgs):
            import numpy as np
            w, h = img.size
            px = np.array(img.pixels[:], dtype=np.float32).copy()
            paint_pixels[(key, idx)] = px
            sizes[(key, idx)] = (w, h)
    paint_order = {k: len(v) for k, v in paint.items()}

    clear()
    bpy.ops.import_scene.gltf(filepath=opt["rig"])
    rig = color_images()
    print("[graft] 绑骨模型贴图: " + json.dumps(
        {k: [i.name for i in v] for k, v in rig.items()}, ensure_ascii=False))

    import numpy as np
    replaced = []
    for key in ("base", "normal", "other"):
        n = min(len(rig.get(key, [])), paint_order.get(key, 0))
        for idx in range(n):
            target = rig[key][idx]
            src_px = paint_pixels[(key, idx)]
            w, h = target.size
            sw, sh = sizes[(key, idx)]
            target.pixels = src_px.tolist()
            if (sw, sh) != (w, h):
                target.scale(w, h)
            try:
                target.pack()
            except Exception:
                pass
            replaced.append({"slot": key, "index": idx, "target": target.name,
                             "from_size": [sw, sh], "to_size": [w, h]})

    # 校验 rig 还在
    arm = [o for o in bpy.context.scene.objects if o.type == "ARMATURE"]
    skinned = [o for o in bpy.context.scene.objects if o.type == "MESH"
               and any(m.type == "ARMATURE" for m in o.modifiers)]
    arms = [o for o in bpy.context.scene.objects if o.type == "ARMATURE"]
    n_bones = sum(len(a.data.bones) for a in arms)
    n_actions = len(bpy.data.actions)

    os.makedirs(os.path.dirname(os.path.abspath(opt["out"])) or ".", exist_ok=True)
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.export_scene.gltf(
        filepath=opt["out"], export_format="GLB", use_selection=True,
        export_materials="EXPORT", export_image_format="AUTO", export_yup=True,
        export_animations=True, export_skins=True, export_apply=False,
    )
    print("[graft] " + json.dumps({
        "replaced": replaced,
        "armatures": len(arm),
        "bones": n_bones,
        "skinnedMeshes": len(skinned),
        "actions": n_actions,
        "out": opt["out"],
        "bytes": os.path.getsize(opt["out"]),
    }, ensure_ascii=False))


if __name__ == "__main__":
    main()
