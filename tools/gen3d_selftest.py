"""自检：用"已知答案"的合成测试物验证我的检测代码没有 bug。

为什么要做：本会话没有任何智能体能看图，所有结论都建立在程序化量测上。
如果量测代码本身有 bug（轴向搞反、UV 采样错位、法线读错），结论就是错的
而且看不出来。所以先用已知答案的物体验证一遍。

三个测试物：
  1) orient_cube.glb   —— 6 面立方体，+++ 只有 +X 面贴青色，其余暗色。
                          已知答案：orient_scan 应报 best_dir=0(+X) / yaw=90。
  2) flat_island_raw.glb —— 顶面半径 4.2 的截锥 + 中心一个 0.35 的凸包（模拟"顶面不平"）。
                          已知答案：平顶压平后，实测平盘半径应 ≈4.2*scale，
                          且中心凸包必须被削掉（顶面 z 一致）。
  3) 视角轴测试：把测试物导出后在 three.js 里量 bbox，验证 Blender(Z-up) → glTF(Y-up)
     的高度轴换算没搞错（这是最容易错的一步）。

用法：
  blender.exe -b --factory-startup --python tools/gen3d_selftest.py -- --out models/generated/selftest
"""
import json
import math
import os
import sys

import bpy
import numpy as np


def parse_args():
    argv = sys.argv
    argv = argv[argv.index("--") + 1:] if "--" in argv else []
    out = "models/generated/selftest"
    if "--out" in argv:
        out = argv[argv.index("--out") + 1]
    return out


def clear():
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)
    for coll in (bpy.data.meshes, bpy.data.materials, bpy.data.images, bpy.data.objects):
        for it in list(coll):
            if it.users == 0:
                try:
                    coll.remove(it)
                except Exception:
                    pass


def make_atlas_image(nx=3, ny=2, px=64, cyan_tile=0):
    """建一张 3×2 的图集，只有指定 tile 是青色（线性空间）。"""
    W, H = nx * px, ny * px
    img = bpy.data.images.new("selftest_atlas", width=W, height=H, alpha=True)
    arr = np.zeros((H, W, 4), dtype=np.float32)
    arr[:, :, 3] = 1.0
    arr[:, :, :3] = np.array([0.03, 0.03, 0.035], dtype=np.float32)  # 暗色（近似黑石）
    # tile 编号：v 行 0 在底部。tile index = row* nx + col
    for idx in range(nx * ny):
        row, col = divmod(idx, nx)
        x0, x1 = col * px, (col + 1) * px
        y0, y1 = row * px, (row + 1) * px
        if idx == cyan_tile:
            arr[y0:y1, x0:x1, :3] = np.array([0.16, 0.78, 1.0], dtype=np.float32)  # 青色
    img.pixels = arr.reshape(-1).tolist()
    img.pack()
    return img, (nx, ny, px)


def build_orient_cube(out_path):
    """6 面立方体，仅"+X 朝外"的那一面为青色；其余面暗色。

    用 primitive_cube_add（法线保证朝外），再按**多边形法线**选面贴青色图集块，
    避免自己摆顶点时绕序不一致导致"已知答案"本身是错的（第一次自检就踩了这个）。
    """
    clear()
    img, (nx, ny, px) = make_atlas_image(cyan_tile=0)

    bpy.ops.mesh.primitive_cube_add(size=1.0, location=(0, 0, 0))
    obj = bpy.context.active_object
    obj.name = "orient_cube"
    mesh = obj.data
    mesh.name = "orient_cube"

    # primitive_cube_add 自带一个默认 UV 层；必须先删干净再建自己的，
    # 否则导出后有两个 UV 层，采样会读到默认映射（自检踩过的第 2 个坑）
    while mesh.uv_layers:
        mesh.uv_layers.remove(mesh.uv_layers[0])
    uv_layer = mesh.uv_layers.new(name="UVMap")
    eps = 2.0 / px
    # 面法线：自己从顶点算（新建 primitive 的 poly.normal 可能还是零向量，
    # 直接用会把所有面分到同一个 tile —— 这个坑自检时踩过一次）
    for poly in mesh.polygons:
        vs = list(poly.vertices)
        pts = [mesh.vertices[i].co for i in vs]
        n = np.zeros(3)
        for k in range(len(pts)):
            a = np.array(pts[k])
            b = np.array(pts[(k + 1) % len(pts)])
            n[0] += (a[1] - b[1]) * (a[2] + b[2])
            n[1] += (a[2] - b[2]) * (a[0] + b[0])
            n[2] += (a[0] - b[0]) * (a[1] + b[1])
        ln = np.linalg.norm(n)
        n = n / ln if ln > 1e-12 else np.zeros(3)
        if n[0] > 0.9:
            tile = 0            # +X → 青色
        elif n[0] < -0.9:
            tile = 1
        elif n[1] > 0.9:
            tile = 2
        elif n[1] < -0.9:
            tile = 3
        elif n[2] > 0.9:
            tile = 4
        else:
            tile = 5
        row, col = divmod(tile, nx)
        u0 = (col + eps) / nx
        u1 = (col + 1 - eps) / nx
        v0 = (row + eps) / ny
        v1 = (row + 1 - eps) / ny
        uvs = [(u0, v0), (u1, v0), (u1, v1), (u0, v1)]
        for k, li in enumerate(poly.loop_indices):
            uv_layer.data[li].uv = uvs[k]

    mat = bpy.data.materials.new("selftest_mat")
    mat.use_nodes = True
    nt = mat.node_tree
    bsdf = nt.nodes.get("Principled BSDF")
    tex = nt.nodes.new("ShaderNodeTexImage")
    tex.image = img
    nt.links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])
    mesh.materials.append(mat)

    os.makedirs(os.path.dirname(os.path.abspath(out_path)) or ".", exist_ok=True)
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.export_scene.gltf(filepath=out_path, export_format="GLB",
                              use_selection=True, export_yup=True)
    print(f"[selftest] 已导出 {out_path}（+X 面为青色）")


def build_flat_test_island(out_path):
    """截锥岛：顶面半径 4.2 / 底面半径 1.2 / 高 5，中心加一个 0.35 的凸包。"""
    clear()
    seg = 48
    top_r, bot_r, H = 4.2, 1.2, 5.0
    verts, faces = [], []

    def ring(r, z, n=seg):
        base = len(verts)
        for i in range(n):
            a = 2 * math.pi * i / n
            verts.append((r * math.cos(a), r * math.sin(a), z))
        return base

    # 顶面：中心 + 两圈
    center = len(verts)
    verts.append((0.0, 0.0, H + 0.0))
    r_in = ring(top_r * 0.55, H - 0.02)
    r_out = ring(top_r, H - 0.10)
    for i in range(seg):
        j = (i + 1) % seg
        faces.append((center, r_in + i, r_in + j))
    for i in range(seg):
        j = (i + 1) % seg
        faces.append((r_in + i, r_out + i, r_out + j, r_in + j))

    # 侧壁到 0
    r_bot = ring(bot_r, 0.0)
    for i in range(seg):
        j = (i + 1) % seg
        faces.append((r_out + i, r_bot + i, r_bot + j, r_out + j))
    # 底面
    b_center = len(verts)
    verts.append((0.0, 0.0, 0.0))
    for i in range(seg):
        j = (i + 1) % seg
        faces.append((b_center, r_bot + j, r_bot + i))

    # 中心凸包（模拟"AI 生成顶面不平"）：把中心点抬高 0.35
    verts[center] = (0.0, 0.0, H + 0.35)

    mesh = bpy.data.meshes.new("flat_island")
    mesh.from_pydata(verts, [], faces)
    mesh.update()
    obj = bpy.data.objects.new("flat_island", mesh)
    bpy.context.scene.collection.objects.link(obj)
    os.makedirs(os.path.dirname(os.path.abspath(out_path)) or ".", exist_ok=True)
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.export_scene.gltf(filepath=out_path, export_format="GLB",
                              use_selection=True, export_yup=True)
    print(f"[selftest] 已导出 {out_path}（顶面半径 {top_r}，中心凸起 +0.35）")


def main():
    out_dir = parse_args()
    build_orient_cube(os.path.join(out_dir, "orient_cube.glb"))
    build_flat_test_island(os.path.join(out_dir, "flat_island_raw.glb"))
    with open(os.path.join(out_dir, "expected.json"), "w", encoding="utf-8") as f:
        json.dump({
            "orient_cube": {"expected_best_dir_deg": 0, "expected_yaw_deg": 90,
                            "note": "+X 面贴青色，其余暗色"},
            "flat_island": {"top_radius": 4.2, "bot_radius": 1.2, "height": 5.0,
                            "bump": 0.35, "note": "压平后中心凸包必须消失，平盘半径应≈4.2*scale"},
        }, f, ensure_ascii=False, indent=2)


if __name__ == "__main__":
    main()
