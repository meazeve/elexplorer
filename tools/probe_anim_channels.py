import bpy

for path, tag in [
    (r"D:\Users\pyz86\Desktop\AI产品\无事发生\models\rigged\luxi_jump_animation.glb", "JUMP"),
    (r"D:\Users\pyz86\Desktop\AI产品\无事发生\models\rigged\luxi_idle_animation.glb", "IDLE"),
]:
    bpy.ops.object.select_all(action='SELECT')
    bpy.ops.object.delete(use_global=False)
    for a in list(bpy.data.actions):
        bpy.data.actions.remove(a)
    bpy.ops.import_scene.gltf(filepath=path)
    print(f"\n===== {tag} =====")
    for act in bpy.data.actions:
        kinds = {}
        paths = []
        for layer in act.layers:
            for strip in layer.strips:
                for bag in strip.channelbags:
                    for fc in bag.fcurves:
                        paths.append(fc.data_path)
                        if 'location' in fc.data_path: kinds['location'] = kinds.get('location', 0) + 1
                        elif 'scale' in fc.data_path: kinds['scale'] = kinds.get('scale', 0) + 1
                        elif 'rotation' in fc.data_path: kinds['rotation'] = kinds.get('rotation', 0) + 1
        print(f"action={act.name} frames={tuple(act.frame_range)}")
        print(f"  channels: {kinds}")
        print("  sample:", paths[:6])
        # 打印 hips 的所有曲线
        hips = [p for p in paths if 'Hips' in p]
        print(f"  hips curves({len(hips)}):", sorted(set(hips))[:10])
