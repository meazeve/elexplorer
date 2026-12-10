"""调试：导入 GLB，逐面打印法线、UV 质心、采样到的贴图颜色。

用法：
  blender.exe -b --factory-startup --python tools/gen3d_debug_faces.py -- --in x.glb
"""
import sys

import bpy
import numpy as np


def main():
    argv = sys.argv
    argv = argv[argv.index("--") + 1:] if "--" in argv else []
    path = argv[argv.index("--in") + 1] if "--in" in argv else None
    if not path:
        print("缺少 --in")
        return
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)
    bpy.ops.import_scene.gltf(filepath=path)
    obj = [o for o in bpy.context.scene.objects if o.type == "MESH"][0]

    # 烘焙世界矩阵到顶点
    M = np.array(obj.matrix_world, dtype=np.float64)
    n = len(obj.data.vertices)
    co = np.empty(n * 3)
    obj.data.vertices.foreach_get("co", co)
    co = co.reshape(-1, 3) @ M[:3, :3].T + M[:3, 3]

    me = obj.data
    print(f"对象={obj.name} verts={len(me.vertices)} polys={len(me.polygons)} "
          f"uv_layers={[l.name for l in me.uv_layers]} materials={len(me.materials)}")
    if not me.materials:
        print("没有材质")
        return
    mat = me.materials[0]
    img = None
    for node in mat.node_tree.nodes:
        if node.type == "TEX_IMAGE" and node.image is not None:
            img = node.image
            break
    print(f"材质={mat.name} image={img.name if img else None} size={list(img.size) if img else None}")
    if img is None:
        return
    W, H = img.size
    px = np.array(img.pixels[:], dtype=np.float32).reshape(H, W, 4)

    uv_layer = me.uv_layers.active
    uv = np.empty(len(me.loops) * 2)
    uv_layer.data.foreach_get("uv", uv)
    uv = uv.reshape(-1, 2)

    for i, p in enumerate(me.polygons):
        vs = list(p.vertices)
        # Newell 世界法线
        nrm = np.zeros(3)
        for k in range(len(vs)):
            a = co[vs[k]]
            b = co[vs[(k + 1) % len(vs)]]
            nrm[0] += (a[1] - b[1]) * (a[2] + b[2])
            nrm[1] += (a[2] - b[2]) * (a[0] + b[0])
            nrm[2] += (a[0] - b[0]) * (a[1] + b[1])
        ln = np.linalg.norm(nrm)
        nrm = nrm / ln if ln > 1e-9 else nrm
        uvs = uv[[p.loop_start + t for t in range(p.loop_total)]]
        u = float(np.clip(uvs[:, 0].mean(), 0, 0.9999))
        v = float(np.clip(uvs[:, 1].mean(), 0, 0.9999))
        texel = px[int(v * (H - 1)), int(u * (W - 1))][:3]
        print(f"  poly{i:2d} n=({nrm[0]:+.2f},{nrm[1]:+.2f},{nrm[2]:+.2f}) "
              f"uv=({u:.3f},{v:.3f}) rgb=({texel[0]:.3f},{texel[1]:.3f},{texel[2]:.3f})")


if __name__ == "__main__":
    main()
