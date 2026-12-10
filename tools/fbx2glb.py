"""Blender 批处理脚本：FBX -> GLB（带动画）
用法：blender --background --python fbx2glb.py -- <输入目录> <输出目录>

Blender 5.3 下 fbxi 已改名，用 io_scene_fbx 仍然可用。"""
import bpy
import os
import sys
import glob


def reset_scene():
    """清空默认 cube/light/camera，保留 collection 结构"""
    bpy.ops.object.select_all(action='SELECT')
    bpy.ops.object.delete(use_global=False)
    for coll in list(bpy.data.collections):
        if coll.users == 0 or coll.name in ('Collection',):
            try:
                bpy.data.collections.remove(coll)
            except Exception:
                pass


def convert_one(fbx_path, glb_path):
    reset_scene()
    print(f"\n[转换] {fbx_path}")
    print(f"  -> {glb_path}")

    # 导入 FBX（Blender 5.3 简化 API）
    bpy.ops.import_scene.fbx(
        filepath=fbx_path,
        global_scale=1.0,
    )

    # 导出 GLB
    os.makedirs(os.path.dirname(glb_path), exist_ok=True)
    bpy.ops.export_scene.gltf(
        filepath=glb_path,
        export_format='GLB',
        export_animations=True,
        export_morph=True,
        export_skins=True,
    )
    print(f"  ✓ 完成")


def main():
    argv = sys.argv
    if '--' in argv:
        idx = argv.index('--')
        args = argv[idx + 1:]
    else:
        args = []

    if len(args) < 2:
        print("用法: blender --background --python fbx2glb.py -- <输入目录> <输出目录>")
        sys.exit(1)

    in_dir = args[0]
    out_dir = args[1]

    # 收集所有 FBX 文件（递归）
    fbx_files = glob.glob(os.path.join(in_dir, '**', '*.fbx'), recursive=True)
    if not fbx_files:
        print(f"[错误] 在 {in_dir} 下没找到 .fbx 文件")
        sys.exit(1)

    print(f"找到 {len(fbx_files)} 个 FBX 文件")
    for fbx in fbx_files:
        # 保持相对路径结构，只换扩展名
        rel = os.path.relpath(fbx, in_dir)
        glb_name = os.path.splitext(rel)[0] + '.glb'
        glb_path = os.path.join(out_dir, glb_name)
        try:
            convert_one(fbx, glb_path)
        except Exception as e:
            print(f"  ✗ 失败: {e}")


if __name__ == '__main__':
    main()
