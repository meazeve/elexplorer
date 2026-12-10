"""材质校正：把 GLB 里 baseColor 贴图的暗部提亮（修"发黑"）。

场景：AI 生成的模型底面/侧面常用接近黑的 albedo（实测 island_ai 侧面 62% 像素
max<32），在深色场景里就是"一坨黑"，看不出岩石结构。这里用 Blender 直接改
贴图像素（线性空间），再导出，UV/几何完全不动。

变换：v' = clamp(gamma_curve(v) * gain + lift)
  - gamma < 1 提亮中间调（默认 0.82）
  - lift 抬暗部（线性空间，默认 0.045）
  - gain 保亮部不过曝（默认 1.02）

用法：
  blender.exe -b --factory-startup --python tools/gen3d_texfix.py -- \
      --in x.glb --out y.glb [--gamma 0.82] [--lift 0.045] [--gain 1.02]
"""
import json
import os
import sys

import bpy
import numpy as np


def parse_args():
    argv = sys.argv
    argv = argv[argv.index("--") + 1:] if "--" in argv else []
    opt = {"in": None, "out": None, "gamma": 0.82, "lift": 0.045, "gain": 1.02,
           "max_side": 2048, "compress_top": 0.0, "top_start": 0.35, "top_end": 0.85,
           "protect_cyan": 0.0}
    keymap = {"--in": "in", "--out": "out", "--gamma": "gamma",
              "--lift": "lift", "--gain": "gain", "--max-side": "max_side",
              "--compress-top": "compress_top", "--top-start": "top_start",
              "--top-end": "top_end", "--protect-cyan": "protect_cyan"}
    i = 0
    numeric = {"gamma", "lift", "gain", "max_side", "compress_top", "top_start",
               "top_end", "protect_cyan"}
    while i < len(argv):
        if argv[i] in keymap:
            k = keymap[argv[i]]
            v = argv[i + 1]
            if k in numeric:
                opt[k] = int(v) if k == "max_side" else float(v)
            else:
                opt[k] = v
            i += 2
        else:
            i += 1
    return opt


def main():
    opt = parse_args()
    if not opt["in"] or not opt["out"]:
        print("缺少 --in/--out")
        return

    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)
    bpy.ops.import_scene.gltf(filepath=opt["in"])

    # 只处理"接到 Base Color 的那张贴图"。法线/粗糙/金属贴图绝不能改：
    # 对 normal map 做 gamma 会破坏法线，光照直接错（第一次跑就差点踩到）。
    basecolor_imgs = set()
    for mat in bpy.data.materials:
        if not mat.use_nodes:
            continue
        for node in mat.node_tree.nodes:
            if node.type != "BSDF_PRINCIPLED":
                continue
            inp = node.inputs.get("Base Color")
            if not inp:
                continue
            for link in inp.links:
                src = link.from_node
                if src.type == "TEX_IMAGE" and src.image is not None:
                    basecolor_imgs.add(src.image.name)

    report = []
    for img in bpy.data.images:
        if img.source != "FILE" or img.size[0] == 0:
            continue
        if img.name not in basecolor_imgs:
            report.append({"image": img.name, "skipped": "非 BaseColor 贴图（法线/粗糙等），不改"})
            continue
        W, H = img.size
        px = np.array(img.pixels[:], dtype=np.float32).reshape(-1, 4)
        before = px[:, :3].mean()
        before_dark = float((px[:, :3].max(axis=1) < 0.02).mean())
        rgb = np.clip(px[:, :3], 0.0, 1.0)
        rgb = np.power(rgb, opt["gamma"]) * opt["gain"] + opt["lift"]
        rgb = np.clip(rgb, 0.0, 1.0)
        # 只压亮部、保住暗部：岛体是"顶面很亮 + 底面很黑"的两极分布，
        # 单一全局曲线无解（压亮部会把底面一起压黑，实测 dark_frac 0.14 → 0.58）。
        # 这里在亮部（top_start 以上）加一个平滑的压缩因子，暗部完全不动。
        if opt["compress_top"] > 0:
            t0, t1 = opt["top_start"], opt["top_end"]
            ss = np.clip((rgb - t0) / max(1e-6, (t1 - t0)), 0.0, 1.0)
            ss = ss * ss * (3.0 - 2.0 * ss)          # smoothstep
            # 保护高饱和青色像素（发光环纹）：不然压亮部会把青色环一起压没。
            # 实测不保护时 cyan_frac 从 0.95 掉到 0.02，整座岛变成灰石头。
            protect = 0.0
            if opt["protect_cyan"] > 0:
                r_, g_, b_ = rgb[:, 0], rgb[:, 1], rgb[:, 2]
                cyan = np.clip((np.minimum(g_, b_) - r_) / 0.20, 0.0, 1.0)
                protect = (cyan * opt["protect_cyan"])[:, None]
            factor = 1.0 - opt["compress_top"] * ss * (1.0 - protect)
            rgb = rgb * factor          # ss/factor 都是 (N,3)，protect 是 (N,1) 广播后仍是 (N,3)
        px[:, :3] = np.clip(rgb, 0.0, 1.0)
        img.pixels = px.reshape(-1).tolist()
        try:
            img.pack()
        except Exception:
            pass
        report.append({
            "image": img.name, "size": [W, H],
            "mean_before": round(float(before), 4),
            "mean_after": round(float(px[:, :3].mean()), 4),
            "dark_frac_before": round(before_dark, 4),
            "dark_frac_after": round(float((px[:, :3].max(axis=1) < 0.02).mean()), 4),
        })

    # 贴图边长上限
    for img in bpy.data.images:
        if img.source != "FILE":
            continue
        w, h = img.size
        if max(w, h) > opt["max_side"]:
            s = opt["max_side"] / max(w, h)
            img.scale(max(1, int(w * s)), max(1, int(h * s)))
            img.pack()

    os.makedirs(os.path.dirname(os.path.abspath(opt["out"])) or ".", exist_ok=True)
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.export_scene.gltf(filepath=opt["out"], export_format="GLB",
                              use_selection=True, export_apply=True,
                              export_materials="EXPORT", export_image_format="AUTO",
                              export_yup=True)
    print("[texfix] " + json.dumps({"images": report,
                                    "params": {k: opt[k] for k in (
                                        "gamma", "lift", "gain", "compress_top",
                                        "top_start", "top_end")}},
                                   ensure_ascii=False))
    print(f"[texfix] 已导出 {opt['out']} ({os.path.getsize(opt['out']) / 1024 / 1024:.2f} MB)")


if __name__ == "__main__":
    main()
