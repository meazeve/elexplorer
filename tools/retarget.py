"""
Blender Retarget 脚本：Mixamo 动画 → 律析 rig
骨骼名完全一致（都是 mixamorig:*），但骨骼长度可能不同，
所以用 Copy Transforms 约束 + bake 来传递动画。

用法：
blender --background --python retarget.py -- <源动画GLB> <律析rig GLB> <输出GLB> <动画名>

示例：
blender --background --python retarget.py -- ^
  "D:\\...\\mixamojump\\Jump.glb" ^
  "D:\\...\\models\\rigged\\luxi_rigged.glb" ^
  "D:\\...\\models\\rigged\\luxi_jump_animation.glb" ^
  "Jump"
"""
import bpy
import os
import sys


def reset_scene():
    bpy.ops.object.select_all(action='SELECT')
    bpy.ops.object.delete(use_global=False)
    for block in list(bpy.data.actions):
        bpy.data.actions.remove(block)
    for coll in list(bpy.data.collections):
        try:
            bpy.data.collections.remove(coll)
        except Exception:
            pass


def get_armature():
    for obj in bpy.data.objects:
        if obj.type == 'ARMATURE':
            return obj
    return None


def retarget(src_glb, tgt_rig_glb, out_glb, anim_name):
    reset_scene()

    # 1. 导入 Mixamo 动画（包含 Mixamo rig + 动画 clip）
    print(f"\n[1/4] 导入动画源: {src_glb}")
    bpy.ops.import_scene.gltf(filepath=src_glb)
    src_arm = get_armature()
    if src_arm is None:
        print("  ✗ 没找到源 armature")
        return False
    src_arm.name = 'SrcArmature'
    # 记录源的所有非 mesh 对象（后面要删掉）
    src_non_mesh = [o for o in bpy.data.objects if o.type != 'MESH']
    # 也删掉 Mixamo 的 mesh（棱角球之类）
    src_meshes = [o for o in bpy.data.objects if o.type == 'MESH']
    src_all = set(bpy.data.objects)  # 导入 Mixamo 后的所有对象（律析还没导入）
    print(f"  ✓ 源 armature: {src_arm.name}, bones: {len(src_arm.data.bones)}")

    # 找 Mixamo 动画 Action（Blender 5.3: slots 体系）
    src_action = None
    for act in bpy.data.actions:
        if act.slots and act.frame_range and act.frame_range[1] > act.frame_range[0]:
            src_action = act
            break
    if src_action is None:
        print("  ✗ 没找到动画 action")
        return False
    print(f"  ✓ 源动画: {src_action.name}, 帧数: {int(src_action.frame_range[0])}-{int(src_action.frame_range[1])}")
    frame_start = int(src_action.frame_range[0])
    frame_end = int(src_action.frame_range[1])

    # 2. 导入律析 rig（律析 mesh + 律析 rig）
    print(f"\n[2/4] 导入律析 rig: {tgt_rig_glb}")
    bpy.ops.import_scene.gltf(filepath=tgt_rig_glb)
    tgt_arm = None
    for obj in bpy.data.objects:
        if obj.type == 'ARMATURE' and obj.name != 'SrcArmature':
            tgt_arm = obj
            break
    if tgt_arm is None:
        print("  ✗ 没找到目标 armature")
        return False
    print(f"  ✓ 目标 armature: {tgt_arm.name}, bones: {len(tgt_arm.data.bones)}")

    # 律析的 mesh（要保留的）
    tgt_meshes = [o for o in bpy.data.objects if o.type == 'MESH']
    print(f"  ✓ 保留律析 mesh: {[m.name for m in tgt_meshes]}")

    # 3. 给律析 rig 的每个 bone 加 Copy Transforms 约束 → 对应 Mixamo bone
    print(f"\n[3/4] 建立约束并烘焙动画...")
    bpy.context.view_layer.objects.active = tgt_arm
    tgt_arm.select_set(True)
    src_arm.select_set(False)

    # 进入 Pose Mode
    bpy.ops.object.mode_set(mode='POSE')

    constraint_count = 0
    for tgt_pbone in tgt_arm.pose.bones:
        # 找源里同名 bone
        src_bone = src_arm.data.bones.get(tgt_pbone.name)
        if src_bone is None:
            continue
        # 在 pose 层级找源的 pose bone
        src_pbone = src_arm.pose.bones.get(tgt_pbone.name)
        if src_pbone is None:
            continue
        # 加 Copy Transforms 约束
        ct = tgt_pbone.constraints.new('COPY_TRANSFORMS')
        ct.target = src_arm
        ct.subtarget = src_pbone.name
        ct.head_tail = 0.5
        constraint_count += 1

    bpy.ops.object.mode_set(mode='OBJECT')
    print(f"  ✓ 建立 {constraint_count} 个 Copy Transforms 约束")

    # 烘焙动画（关键帧）
    bpy.context.view_layer.objects.active = tgt_arm
    tgt_arm.select_set(True)
    bpy.ops.nla.bake(
        frame_start=frame_start,
        frame_end=frame_end,
        step=1,
        only_selected=False,
        visual_keying=True,
        clear_constraints=True,
        use_current_action=True,
        bake_types={'POSE'},
    )
    print(f"  ✓ 烘焙完成（{frame_end - frame_start} 帧）")

    # 重命名 action（找除了 src_action 以外有内容的那个）
    new_action = None
    for act in bpy.data.actions:
        if act is src_action:
            continue
        if act.slots and act.frame_range and act.frame_range[1] > act.frame_range[0]:
            act.name = anim_name
            new_action = act
            print(f"  ✓ 重命名动画: {act.name}")
            break

    # 关键：只保留旋转曲线。
    # bake 会把每根骨骼的 location/scale 都烘出来（52 骨 × 3 轴），
    # 而 Mixamo 与律析的骨骼长度/单位不同 → 播放时骨架被压塌，角色直接消失。
    # 处理方式：删除全部 .location / .scale 曲线，只留 rotation_quaternion。
    # （root motion 也随之被清掉，位移完全交给物理控制器。）
    if new_action:
        removed_loc = 0
        removed_scale = 0
        # Blender 5.3 Layered Action: layers[].strips[].channelbags[].fcurves
        for layer in new_action.layers:
            for strip in layer.strips:
                for bag in strip.channelbags if hasattr(strip, 'channelbags') else []:
                    for fc in list(bag.fcurves):
                        dp = fc.data_path
                        if dp.endswith('.location'):
                            bag.fcurves.remove(fc)
                            removed_loc += 1
                        elif dp.endswith('.scale'):
                            bag.fcurves.remove(fc)
                            removed_scale += 1
        # 兜底：旧版 legacy action
        if (removed_loc + removed_scale) == 0 and hasattr(new_action, 'fcurves'):
            for fc in list(new_action.fcurves):
                dp = fc.data_path
                if dp.endswith('.location'):
                    new_action.fcurves.remove(fc)
                    removed_loc += 1
                elif dp.endswith('.scale'):
                    new_action.fcurves.remove(fc)
                    removed_scale += 1
        print(f"  ✓ 清理通道：location -{removed_loc}，scale -{removed_scale}（仅保留旋转）")

    # 4. 清理：删除所有 Mixamo 导入的对象（在 src_all 里的）
    print(f"\n[4/4] 清理并导出...")
    cur_all = set(bpy.data.objects)
    mixamo_objs = src_all & cur_all  # 当前还在的、最初 Mixamo 导入的
    for obj in list(mixamo_objs):
        bpy.data.objects.remove(obj, do_unlink=True)
    print(f"  ✓ 删除 {len(mixamo_objs)} 个 Mixamo 对象")

    # 清理未使用的 action（源的那个）
    if src_action and src_action.users == 0:
        bpy.data.actions.remove(src_action)

    # 选中律析对象并导出（现在场景里只剩律析的东西了）
    bpy.ops.object.select_all(action='SELECT')
    bpy.context.view_layer.objects.active = None
    if bpy.data.objects:
        bpy.context.view_layer.objects.active = bpy.data.objects[0]

    os.makedirs(os.path.dirname(out_glb), exist_ok=True)
    bpy.ops.export_scene.gltf(
        filepath=out_glb,
        export_format='GLB',
        export_animations=True,
        export_morph=True,
        export_skins=True,
        use_selection=True,
        # 关键：关闭强制采样。默认 True 会把每根骨骼的 location/scale 全部重采样导出，
        # 于是刚清掉的塌陷通道又回来了（角色跳一下直接消失的元凶）。
        export_force_sampling=False,
    )
    print(f"  ✓ 导出: {out_glb}")
    return True


def main():
    argv = sys.argv
    if '--' in argv:
        idx = argv.index('--')
        args = argv[idx + 1:]
    else:
        args = []

    if len(args) < 4:
        print("用法: blender --background --python retarget.py -- <源GLB> <律析rigGLB> <输出GLB> <动画名>")
        sys.exit(1)

    retarget(args[0], args[1], args[2], args[3])


if __name__ == '__main__':
    main()
