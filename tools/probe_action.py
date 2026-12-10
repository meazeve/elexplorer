"""探查 Blender 5.3 的 Action API"""
import bpy

bpy.ops.import_scene.gltf(filepath=r"D:\Users\pyz86\Desktop\AI产品\无事发生\assets\mixamojump\Jump.glb")

print(f"Blender {bpy.app.version_string}")
print(f"\nActions: {len(bpy.data.actions)}")
for act in bpy.data.actions:
    print(f"\n  Action: {act.name}")
    print(f"    dir: {[x for x in dir(act) if 'curve' in x.lower() or 'slot' in x.lower() or 'range' in x.lower()]}")
    if hasattr(act, 'fcurves'):
        print(f"    fcurves: {len(act.fcurves)}")
    if hasattr(act, 'slots'):
        print(f"    slots: {len(act.slots)}")
        for s in act.slots:
            print(f"      slot: {s.name}, handle={s.handle if hasattr(s,'handle') else '?'}")
