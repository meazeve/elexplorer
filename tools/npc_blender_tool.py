# -*- coding: utf-8 -*-
"""Blender 角色资产工具：测量 / 规范化 / 变体 / LOD。

只做几何与材质操作，所有尺寸都实测输出 JSON，不估算。

模式：
  measure  <in.glb> [--json out.json]
      导入后按"绑定姿态评估网格"求世界包围盒（蒙皮影响已计入），并报告骨骼/clip/贴图。

  normalize <in.glb> <out.glb> --height H [--yaw DEG] [--clip-name NAME]
      1) 缩放到目标身高（脚底到头顶）
      2) 绕 Z 轴旋转 yaw（Blender 内部 Z-up；导出 glTF 后为绕 Y）
      3) 整体平移使脚底 z=0、XZ 居中
      4) 可选重命名 clip
      5) 导出 GLB（保留蒙皮/权重/动画/贴图）

  decimate <in.glb> <out.glb> --tri-target N [--keep-clips-from a.glb,b.glb]
      按三角面目标做 Decimate（保留顶点组=权重），存活裁剪后重新绑定动画：
      keep-clips-from 里的每个 Action 会试套到裁剪后的骨架上。

用法：
  blender.exe -b --factory-startup --python tools/npc_blender_tool.py -- <mode> ...
"""
import json
import sys

import bpy
import numpy as np


# ------------------------------------------------------------------ 参数
def parse_args():
    argv = sys.argv
    argv = argv[argv.index("--") + 1:] if "--" in argv else []
    if not argv:
        return {"mode": None}
    mode = argv[0]
    opt = {"mode": mode, "in": None, "out": None, "json": None,
           "height": None, "yaw": 0.0, "clip_name": None,
           "tri_target": None, "keep_clips_from": "", "pos": [],
           "no_aux": False, "fps": 60}
    i = 1
    while i < len(argv):
        a = argv[i]
        if a == "--no-aux":
            opt["no_aux"] = True; i += 1
        elif a == "--fps":
            opt["fps"] = float(argv[i + 1]); i += 2
        elif a == "--in":
            opt["in"] = argv[i + 1]; i += 2
        elif a == "--out":
            opt["out"] = argv[i + 1]; i += 2
        elif a == "--json":
            opt["json"] = argv[i + 1]; i += 2
        elif a == "--height":
            opt["height"] = float(argv[i + 1]); i += 2
        elif a == "--yaw":
            opt["yaw"] = float(argv[i + 1]); i += 2
        elif a == "--clip-name":
            opt["clip_name"] = argv[i + 1]; i += 2
        elif a == "--tri-target":
            opt["tri_target"] = int(argv[i + 1]); i += 2
        elif a == "--keep-clips-from":
            opt["keep_clips_from"] = argv[i + 1]; i += 2
        else:
            opt["pos"].append(a); i += 1
    if opt["in"] is None and opt["pos"]:
        opt["in"] = opt["pos"][0]
    if opt["out"] is None and len(opt["pos"]) > 1:
        opt["out"] = opt["pos"][1]
    return opt


# ------------------------------------------------------------------ 场景
def set_fps(fps=60):
    """**必须在 import 之前**设好帧率：Blender 导入动画时按场景 fps 把时间换算成帧号，
    再导出时又按 fps 换算回秒。若源是 60fps 而场景默认 24fps，时长会被量化
    （实测：2.9333s → 70 帧 @24fps → 2.9167s，少 1 帧）。"""
    try:
        bpy.context.scene.render.fps = int(fps)
        bpy.context.scene.render.fps_base = 1.0
    except Exception as exc:  # noqa: BLE001
        print("set_fps failed:", exc)


def clear_scene():
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)
    for coll in (bpy.data.meshes, bpy.data.materials, bpy.data.images,
                 bpy.data.objects, bpy.data.armatures, bpy.data.actions):
        for item in list(coll):
            if item.users == 0:
                try:
                    coll.remove(item)
                except Exception:
                    pass


def import_glb(path):
    bpy.ops.import_scene.gltf(filepath=path)
    return [o for o in bpy.context.scene.objects]


def mesh_objects():
    return [o for o in bpy.context.scene.objects if o.type == "MESH"]


AUX_NAME_HINTS = ("icosphere", "sphere", "aux", "helper", "dummy", "icosphere.001")


def is_aux_object(o, others):
    """辅助体判定（保守，三条同时满足才算）：
    1) 名字像辅助体；2) 没有顶点组（未绑骨）；3) 没有材质或材质无贴图。
    这是 tools/gen3d_clean_rig_aux.py 的判定思路。"""
    if o.type != "MESH":
        return False
    name_hit = any(h in o.name.lower() for h in AUX_NAME_HINTS)
    no_groups = len(o.vertex_groups) == 0
    slot_mats = [s.material for s in o.material_slots if s.material]
    no_tex = all(
        not (m.node_tree and any(n.type == "TEX_IMAGE" for n in m.node_tree.nodes))
        for m in slot_mats
    ) if slot_mats else True
    # 只有在同场景还有别的"有顶点组"的网格时，才把无顶点组的判为辅助体
    has_real = any(len(x.vertex_groups) > 0 for x in others if x is not o)
    return bool(name_hit and no_groups and no_tex and has_real)


def drop_aux_objects():
    objs = [o for o in bpy.context.scene.objects if o.type == "MESH"]
    removed = []
    for o in list(objs):
        if is_aux_object(o, objs):
            removed.append(o.name)
            bpy.data.objects.remove(o, do_unlink=True)
    return removed


def armatures():
    return [o for o in bpy.context.scene.objects if o.type == "ARMATURE"]


def evaluated_world_verts(objs):
    """用依赖图评估后的网格顶点（含骨骼变形）求世界坐标。"""
    deps = bpy.context.evaluated_depsgraph_get()
    chunks = []
    for o in objs:
        if o.type != "MESH":
            continue
        oe = o.evaluated_get(deps)
        me = oe.to_mesh()
        n = len(me.vertices)
        if n:
            co = np.empty(n * 3, dtype=np.float64)
            me.vertices.foreach_get("co", co)
            co = co.reshape(-1, 3)
            M = np.array(oe.matrix_world, dtype=np.float64)
            chunks.append(co @ M[:3, :3].T + M[:3, 3])
        oe.to_mesh_clear()
    return np.concatenate(chunks, axis=0) if chunks else np.zeros((0, 3))


def bbox_report(objs):
    v = evaluated_world_verts(objs)
    if not len(v):
        return None
    lo = v.min(axis=0)
    hi = v.max(axis=0)
    return {
        "min": [round(float(x), 5) for x in lo],
        "max": [round(float(x), 5) for x in hi],
        "size": [round(float(x), 5) for x in (hi - lo)],
        "blender_axes": "Blender 内部 Z-up；height = size[2]",
        "triangles": int(sum(len(o.data.loop_triangles) if o.data.loop_triangles else 0
                             for o in objs if o.type == "MESH")),
        "vertices": int(sum(len(o.data.vertices) for o in objs if o.type == "MESH")),
    }


def ensure_tri_counts(objs):
    for o in objs:
        if o.type == "MESH":
            o.data.calc_loop_triangles()
    return sum(len(o.data.loop_triangles) for o in objs if o.type == "MESH")


def info():
    arms = armatures()
    out = {
        "objects": [o.name for o in bpy.context.scene.objects],
        "mesh_count": len(mesh_objects()),
        "armature_count": len(arms),
        "bones": [len(a.data.bones) for a in arms],
        "vertex_groups": [len(o.vertex_groups) for o in mesh_objects()],
        "actions": [a.name for a in bpy.data.actions],
        "images": [{"name": im.name, "size": list(im.size), "channels": im.channels}
                   for im in bpy.data.images if im.size[0]],
        "materials": [m.name for m in bpy.data.materials],
    }
    # 每个 action 的帧范围与 fcurve 数
    out["action_details"] = []
    for a in bpy.data.actions:
        try:
            fr = list(a.frame_range)
        except Exception:
            fr = None
        try:
            nfc = len(a.fcurves)
        except Exception:
            nfc = None
        out["action_details"].append({"name": a.name, "frame_range": fr, "fcurves": nfc})
    return out


# ------------------------------------------------------------------ 导出
def export_glb(path):
    kwargs = dict(
        filepath=path,
        export_format="GLB",
        use_selection=False,
        export_apply=False,           # 不应用修改器（保留 Armature 变形器）
        export_yup=True,
        export_animations=True,
        export_skins=True,
        export_morph=True,
        export_materials="EXPORT",
        export_image_format="AUTO",
        # 关键：只导出真正有变化的通道，否则 Blender 会给 52 根骨都写 T/R/S = 156 通道，
        # 源文件只有 53 条。开这个能把常量通道裁掉、文件和通道数都更贴近源。
        export_optimize_animation_size=True,
        # 按帧号导出，不做采样补偿（保持与源一致的时间轴）
        export_frame_step=1,
        export_anim_slide_to_zero=False,
    )
    try:
        bpy.ops.export_scene.gltf(**kwargs)
    except TypeError:
        # Blender 版本参数差异：逐项剔除后重试（保留 optimize 优先）
        for drop in ("export_anim_slide_to_zero", "export_frame_step", "export_morph",
                     "export_materials", "export_image_format", "export_optimize_animation_size"):
            kwargs.pop(drop, None)
            try:
                bpy.ops.export_scene.gltf(**kwargs)
                return
            except TypeError:
                continue
        bpy.ops.export_scene.gltf(**kwargs)


# ------------------------------------------------------------------ 各模式
def mode_measure(opt):
    import_glb(opt["in"])
    removed = drop_aux_objects() if opt.get("no_aux") else []
    objs = mesh_objects()
    ensure_tri_counts(objs)
    rep = {"file": opt["in"], "bbox": bbox_report(objs), "info": info(),
           "aux_removed": removed, "no_aux": bool(opt.get("no_aux"))}
    text = json.dumps(rep, ensure_ascii=False, indent=2)
    if opt["json"]:
        with open(opt["json"], "w", encoding="utf-8") as f:
            f.write(text)
    print("###MEASURE###" + text + "###END###")


def mode_normalize(opt):
    set_fps(opt.get("fps") or 60)
    import_glb(opt["in"])
    objs = mesh_objects()
    ensure_tri_counts(objs)
    before = bbox_report(objs)

    # 1) clip 重命名（先做，避免导出时丢失）
    if opt["clip_name"]:
        for a in bpy.data.actions:
            a.name = opt["clip_name"]
            for fcu in getattr(a, "fcurves", []):
                pass
        # glTF 导出的动画名常来自 NLA/action 名；同时改对象动画数据名
        for o in bpy.context.scene.objects:
            if o.animation_data and o.animation_data.action:
                o.animation_data.action.name = opt["clip_name"]

    # 2) 缩放到目标身高
    v = evaluated_world_verts(objs)
    cur_h = float(v[:, 2].max() - v[:, 2].min())
    scale = 1.0
    if opt["height"] and cur_h > 0:
        scale = float(opt["height"]) / cur_h
        for o in bpy.context.scene.objects:
            if o.parent is None:
                o.scale = [s * scale for s in o.scale]
        bpy.context.view_layer.update()

    # 3) 绕 Z 旋转
    if abs(opt["yaw"]) > 1e-9:
        import math
        from mathutils import Matrix
        M = Matrix.Rotation(math.radians(opt["yaw"]), 4, "Z")
        for o in bpy.context.scene.objects:
            if o.parent is None:
                o.matrix_world = M @ o.matrix_world
        bpy.context.view_layer.update()

    # 4) 脚底 z=0、XZ 居中
    v = evaluated_world_verts(objs)
    lo = v.min(axis=0); hi = v.max(axis=0)
    cx = float((lo[0] + hi[0]) / 2.0)
    cy = float((lo[1] + hi[1]) / 2.0)
    dz = float(lo[2])
    for o in bpy.context.scene.objects:
        if o.parent is None:
            o.location = [o.location[0] - cx, o.location[1] - cy, o.location[2] - dz]
    bpy.context.view_layer.update()

    objs = mesh_objects()
    after = bbox_report(objs)
    export_glb(opt["out"])
    rep = {"in": opt["in"], "out": opt["out"], "scale_applied": round(scale, 6),
           "yaw_deg": opt["yaw"], "before": before, "after": after,
           "info_after": info()}
    text = json.dumps(rep, ensure_ascii=False, indent=2)
    if opt["json"]:
        with open(opt["json"], "w", encoding="utf-8") as f:
            f.write(text)
    print("###NORMALIZE###" + text + "###END###")


def mode_decimate(opt):
    set_fps(opt.get("fps") or 60)      # 必须在 import 之前
    import_glb(opt["in"])
    objs = mesh_objects()
    before_tri = ensure_tri_counts(objs)
    before = bbox_report(objs)

    target = int(opt["tri_target"] or 120000)
    # 按当前面数比例分配削减（多网格时按各自占比）
    for o in objs:
        cur = len(o.data.loop_triangles)
        if cur == 0:
            continue
        share = max(0.05, min(1.0, target / float(before_tri)))
        if share >= 0.999:
            continue
        m = o.modifiers.new(name="dec", type="DECIMATE")
        m.decimate_type = "COLLAPSE"
        m.ratio = share
        m.use_collapse_triangulate = True
    # 应用修改器（保留顶点组/权重；Armature 修改器保留在最上）
    for o in objs:
        bpy.context.view_layer.objects.active = o
        for m in list(o.modifiers):
            if m.type == "DECIMATE":
                try:
                    bpy.ops.object.modifier_apply(modifier=m.name)
                except Exception as exc:  # noqa: BLE001
                    print("apply failed:", o.name, exc)

    objs = mesh_objects()
    after_tri = ensure_tri_counts(objs)
    after = bbox_report(objs)

    # 从其他文件继承动画（若给定）
    inherited = []
    for extra in [p for p in (opt["keep_clips_from"] or "").split(",") if p.strip()]:
        try:
            before_actions = set(a.name for a in bpy.data.actions)
            bpy.ops.import_scene.gltf(filepath=extra.strip())
            new_actions = [a for a in bpy.data.actions if a.name not in before_actions]
            arm = armatures()[0] if armatures() else None
            for a in new_actions:
                inherited.append(a.name)
                if arm and (arm.animation_data is None or arm.animation_data.action is None):
                    if arm.animation_data is None:
                        arm.animation_data_create()
                    arm.animation_data.action = a
        except Exception as exc:  # noqa: BLE001
            print("import clips failed:", extra, exc)

    export_glb(opt["out"])
    rep = {"in": opt["in"], "out": opt["out"], "tri_before": before_tri,
           "tri_after": after_tri, "before": before, "after": after,
           "inherited_actions": inherited, "info_after": info()}
    text = json.dumps(rep, ensure_ascii=False, indent=2)
    if opt["json"]:
        with open(opt["json"], "w", encoding="utf-8") as f:
            f.write(text)
    print("###DECIMATE###" + text + "###END###")


def main():
    opt = parse_args()
    clear_scene()
    if opt["mode"] == "measure":
        mode_measure(opt)
    elif opt["mode"] == "normalize":
        mode_normalize(opt)
    elif opt["mode"] == "decimate":
        mode_decimate(opt)
    else:
        print("usage: <measure|normalize|decimate> --in ... --out ...")
        raise SystemExit(2)


if __name__ == "__main__":
    main()
