import bpy

bpy.ops.import_scene.gltf(filepath=r"D:\Users\pyz86\Desktop\AI产品\无事发生\models\rigged\luxi_idle_animation.glb")
print("=== OBJECTS ===")
for o in bpy.data.objects:
    print(f"{o.type:10s} {o.name:40s} parent={o.parent.name if o.parent else '-'}")
print("=== MESH VERTEX COUNTS ===")
for o in bpy.data.objects:
    if o.type == 'MESH':
        print(f"{o.name}: verts={len(o.data.vertices)}, mats={[m.name if m else None for m in o.data.materials]}")
print("=== ACTIONS ===")
for a in bpy.data.actions:
    print(a.name, a.frame_range)
print("=== ARMATURE BONES ===")
for o in bpy.data.objects:
    if o.type == 'ARMATURE':
        print(o.name, len(o.data.bones))
