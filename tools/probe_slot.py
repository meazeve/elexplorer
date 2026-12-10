"""探查 Blender 5.3 怎么删除 fcurves / handle"""
import bpy

bpy.ops.import_scene.gltf(filepath=r"D:\Users\pyz86\Desktop\AI产品\无事发生\assets\mixamojump\Jump.glb")

for act in bpy.data.actions:
    print(f"\nAction: {act.name}")
    print(f"  dir: {[x for x in dir(act) if not x.startswith('_')]}")
    print(f"  slots: {len(act.slots)}")
    for i, slot in enumerate(act.slots):
        print(f"\n  Slot[{i}]:")
        print(f"    dir: {[x for x in dir(slot) if not x.startswith('_')]}")
        if hasattr(slot, 'handles'):
            print(f"    handles: {len(slot.handles)}")
            if slot.handles:
                h = slot.handles[0]
                print(f"    handle[0] dir: {[x for x in dir(h) if not x.startswith('_')]}")
                print(f"    handle[0]: {h}")
        if hasattr(slot, 'fcurves'):
            print(f"    fcurves: {len(slot.fcurves)}")
