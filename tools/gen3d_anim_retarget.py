"""把已有的 Mixamo 动画片段套到新绑骨的模型上（验证骨架兼容性）。

背景：Lux3D 的 auto-rig 输出的是 Mixamo 标准骨架（`mixamorig:Hips/Spine/...`）。
项目三位少女（律析/阿琉/聆月）的动画也是同一套骨架，因此理论上可以
**直接把她们的 idle/walk/talking 动画夹到新角色身上**，无需重新 retarget。

本脚本做的是"骨骼名直接映射"的合并：
  1. 导入带动画的原模型（如 luxi_idle_animation.glb），取出其 action
  2. 导入新绑骨模型（无动画）
  3. 把 action 指给新模型的 armature（Blender 里 action 绑定的是骨骼路径，
     只要骨骼名一致就能复用）
  4. 导出，验证 animations=1 且骨骼数不变

用法：
  blender.exe -b --factory-startup --python tools/gen3d_anim_retarget.py -- \
      --anim models/rigged/luxi_idle_animation.glb \
      --target models/generated/npc5_rigged.glb \
      --out models/generated/npc5_idle.glb
"""
import json
import os
import sys

import bpy


def parse_args():
    argv = sys.argv
    argv = argv[argv.index("--") + 1:] if "--" in argv else []
    opt = {"anim": None, "target": None, "out": None}
    i = 0
    while i < len(argv):
        for k in ("anim", "target", "out"):
            if argv[i] == "--" + k:
                opt[k] = argv[i + 1]
                i += 2
                break
        else:
            i += 1
    return opt


def action_fcurve_count(action):
    """Blender 5.x 移除了 Action.fcurves（改成 slot/layer 结构）。这里做兼容。"""
    try:
        return len(action.fcurves)
    except AttributeError:
        pass
    total = 0
    try:
        for layer in action.layers:
            for strip in layer.strips:
                for bag in getattr(strip, "channelbags", []):
                    total += len(bag.fcurves)
    except Exception:
        pass
    return total


def iter_fcurves(action):
    """统一遍历 fcurve（兼容 4.x 与 5.x 结构）。"""
    try:
        return list(action.fcurves)
    except AttributeError:
        pass
    out = []
    try:
        for layer in action.layers:
            for strip in layer.strips:
                for bag in getattr(strip, "channelbags", []):
                    out.extend(bag.fcurves)
    except Exception:
        pass
    return out


def bone_lengths(arm):
    return {b.name: float(b.length) for b in arm.data.bones}


def rescale_action(action, src_len, dst_len):
    """按骨骼长度比缩放动画的**位移通道**，使动作在目标骨架上物理合理。

    为什么必须做：`骨骼名 100% 匹配` 不等于 `动画可用`。
    本轮实测：新 NPC 的 Hips 骨骼长 0.096m，律析的只有 0.012m（**8 倍差**），
    动画里的位移量按律析尺度写，直接套上去会把网格拉伸变形
    （网格 bbox 从 1.401×1.700×0.566 变成 0.933×1.195×0.538）。

    做法：对 location 通道，按该骨骼的 (dst_len / src_len) 缩放其**值**；
    旋转通道不动（旋转是无量纲的，与其无关）。
    """
    scaled_bones = []
    ratio_all = []
    for fc in iter_fcurves(action):
        path = fc.data_path
        if not path.endswith("location"):
            continue
        # data_path 形如 pose.bones["mixamorig:Hips"].location
        name = None
        if '"' in path:
            name = path.split('"')[1]
        if not name:
            continue
        s = src_len.get(name)
        d = dst_len.get(name)
        if not s or not d or s <= 0:
            continue
        ratio = d / s
        ratio_all.append(ratio)
        for kp in fc.keyframe_points:
            # Blender 5.x 移除了 co_ui/handle_*_ui，统一走 co / handle_*（4.x 也有）
            kp.co[1] = kp.co[1] * ratio
            kp.handle_left[1] = kp.handle_left[1] * ratio
            kp.handle_right[1] = kp.handle_right[1] * ratio
        fc.update()
        if len(scaled_bones) < 5:
            scaled_bones.append({"bone": name, "ratio": round(ratio, 3)})
    return {"scaled_bones_sample": scaled_bones,
            "ratio_min": round(min(ratio_all), 3) if ratio_all else None,
            "ratio_max": round(max(ratio_all), 3) if ratio_all else None,
            "ratio_median": round(sorted(ratio_all)[len(ratio_all) // 2], 3) if ratio_all else None}


def main():
    opt = parse_args()
    if not all(opt.values()):
        print("缺少 --anim/--target/--out")
        return

    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)

    # --- 1) 从动画模型取 action ---
    bpy.ops.import_scene.gltf(filepath=opt["anim"])
    acts = list(bpy.data.actions)
    anim_info = {"actions": [a.name for a in acts],
                 "fcurves": [action_fcurve_count(a) for a in acts]}
    src_arms = [o for o in bpy.context.scene.objects if o.type == "ARMATURE"]
    src_bones = set()
    src_len = {}
    if src_arms:
        src_bones = {b.name for b in src_arms[0].data.bones}
        src_len = bone_lengths(src_arms[0])
    anim_info["src_bones"] = len(src_bones)
    # 记下 action 的副本（后面要清场景）
    keep = [a.copy() for a in acts]
    for a in acts:
        a.use_fake_user = True

    # --- 2) 清场，导入目标模型 ---
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)
    for coll in (bpy.data.meshes, bpy.data.materials, bpy.data.images, bpy.data.objects):
        for it in list(coll):
            if it.users == 0:
                try:
                    coll.remove(it)
                except Exception:
                    pass

    bpy.ops.import_scene.gltf(filepath=opt["target"])
    dst_arms = [o for o in bpy.context.scene.objects if o.type == "ARMATURE"]
    if not dst_arms:
        print("[retarget] 目标模型没有骨骼，无法套动画")
        return
    dst_bones = {b.name for b in dst_arms[0].data.bones}
    matched = src_bones & dst_bones
    result = {
        **anim_info,
        "dst_bones": len(dst_bones),
        "matched_bones": len(matched),
        "match_ratio": round(len(matched) / max(1, len(src_bones)), 3),
        "missing_in_dst": sorted(src_bones - dst_bones)[:10],
    }

    # --- 3) 套上 action ---
    arm = dst_arms[0]
    if arm.animation_data is None:
        arm.animation_data_create()
    dst_len = bone_lengths(arm)

    # 目标模型自身若带 action（通常是空/占位），先清掉，避免导出 2 个动画。
    # 注意：**不能**无差别遍历 bpy.data.actions 删除，否则会把 keep 里保存的
    # 源动画副本一起删掉（本轮踩过：ReferenceError: StructRNA of type Action has been removed）。
    if arm.animation_data.action is not None:
        stale = arm.animation_data.action
        arm.animation_data.action = None
        try:
            bpy.data.actions.remove(stale)
        except Exception:
            pass

    # 优先选 idle 之类名字的 action
    chosen = None
    if keep:
        keep.sort(key=lambda a: (0 if "idle" in a.name.lower() else 1, a.name))
        chosen = keep[0]

        # ⚠️ 关键：按骨骼长度比缩放位移通道。不做这一步，动画会把网格拉伸变形。
        result["rescale"] = rescale_action(chosen, src_len, dst_len)

        arm.animation_data.action = chosen
        result["assigned_action"] = chosen.name
        result["assigned_fcurves"] = action_fcurve_count(chosen)

    # 导出前清掉**除 chosen 之外**的所有 action，否则 GLB 会带 2 个动画，
    # 引擎里会出现"同一角色两个 clip"的歧义。
    for a in list(bpy.data.actions):
        if chosen is not None and a.name == chosen.name:
            continue
        try:
            a.use_fake_user = False
            bpy.data.actions.remove(a)
        except Exception:
            pass
    result["final_actions"] = [a.name for a in bpy.data.actions]

    # --- 4) 导出 ---
    os.makedirs(os.path.dirname(os.path.abspath(opt["out"])) or ".", exist_ok=True)
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.export_scene.gltf(
        filepath=opt["out"], export_format="GLB", use_selection=True,
        export_materials="EXPORT", export_image_format="AUTO", export_yup=True,
        export_animations=True, export_skins=True, export_apply=False,
    )
    result["out"] = opt["out"]
    result["bytes"] = os.path.getsize(opt["out"])
    print("[retarget] " + json.dumps(result, ensure_ascii=False))


if __name__ == "__main__":
    main()
