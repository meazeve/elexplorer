import bpy

bpy.ops.import_scene.gltf(filepath=r"D:\Users\pyz86\Desktop\AI产品\无事发生\assets\mixamojump\Jump.glb")

for act in bpy.data.actions:
    print(f"\nAction: {act.name}")
    print(f"  is_legacy: {act.is_action_legacy}, is_layered: {act.is_action_layered}")
    print(f"  layers: {len(act.layers)}")
    for i, layer in enumerate(act.layers):
        print(f"\n  Layer[{i}]: {layer.name}")
        print(f"    dir: {[x for x in dir(layer) if not x.startswith('_')]}")
        if hasattr(layer, 'strips'):
            print(f"    strips: {len(layer.strips)}")
            for j, strip in enumerate(layer.strips):
                print(f"    Strip[{j}]: type={type(strip).__name__}")
                print(f"      dir: {[x for x in dir(strip) if not x.startswith('_')]}")
                if hasattr(strip, 'channelbags') or hasattr(strip, 'channels'):
                    attr = 'channelbags' if hasattr(strip, 'channelbags') else 'channels'
                    chs = getattr(strip, attr)
                    print(f"      {attr}: {len(chs)}")
                    for k, ch in enumerate(chs[:3]):
                        print(f"      ch[{k}]: dir={[x for x in dir(ch) if not x.startswith('_')][:15]}")
