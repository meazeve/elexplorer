"""打印 GLB 的骨骼结构，用于建立重定向映射"""
import bpy
import sys


def reset():
    bpy.ops.object.select_all(action='SELECT')
    bpy.ops.object.delete(use_global=False)
    for coll in list(bpy.data.collections):
        try:
            bpy.data.collections.remove(coll)
        except Exception:
            pass


def print_skeleton(path, label):
    reset()
    bpy.ops.import_scene.gltf(filepath=path)
    print(f"\n{'='*60}")
    print(f"[{label}] {path}")
    print(f"{'='*60}")
    for obj in bpy.data.objects:
        if obj.type == 'ARMATURE':
            print(f"\nArmature: {obj.name}")
            for bone in obj.data.bones:
                parent = bone.parent.name if bone.parent else '-'
                print(f"  {bone.name:40s} <- {parent}")
        elif obj.type == 'MESH':
            print(f"Mesh: {obj.name}")


if __name__ == '__main__':
    # 律析 rig + Mixamo GLB 各打一份
    print_skeleton(r"D:\Users\pyz86\Desktop\AI产品\无事发生\models\rigged\luxi_rigged.glb", "LUXI RIG")
    print_skeleton(r"D:\Users\pyz86\Desktop\AI产品\无事发生\assets\mixamojump\Jump.glb", "MIXAMO JUMP")
    print_skeleton(r"D:\Users\pyz86\Desktop\AI产品\无事发生\assets\mixamoclimb\Climbing.glb", "MIXAMO CLIMB")
