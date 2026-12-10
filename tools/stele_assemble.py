# -*- coding: utf-8 -*-
"""石碑拆件拼装：4 个原始件 → 1 个规范化 `stele_v2.glb`。

流程（对应 Lead 批准的方案）：
  1. 逐件归一化尺寸（按部件语义设定目标尺寸，不从"原始随机大小"缩放）
  2. 按语义摆位：基座落地 → 碑身立在基座上 → 浮雕板贴碑身正面 → 碎块散落地面
  3. Decimate 把总面数压到 ≤6 万（保留 UV）
  4. 贴图降采样（默认 1024²；浮雕板可选 2048²，用 --relief-tex 控制）
  5. 归一化整体：底面 y=0 / XZ 居中 / 总高 2.2 m / 朝 -Z
  6. 导出 GLB，并输出逐件 + 合并后的详细报告 JSON

Blender 轴向：内部 Z-up；导出 glTF 时 Y-up（Blender +Y = glTF -Z）。
所以"朝 -Z" = 浮雕板放在 Blender +Y 一侧。

用法：
  blender.exe -b --factory-startup --python tools/stele_assemble.py -- \
      --out models/blockout/stele_v2.glb --report tmp/stele_report.json \
      [--tri-target 60000] [--tex 1024] [--relief-tex 2048] [--height 2.2]
"""
import json
import math
import os
import sys

import bpy
import numpy as np

PROJ = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# 部件定义：文件名、目标尺寸(米)、贴哪一侧
PARTS = [
    {"name": "base", "file": "models/generated/raw/stele2_base_raw.glb",
     "dim": "x", "target": 1.20, "tex": "body"},
    {"name": "shaft", "file": "models/generated/raw/stele2_shaft_raw.glb",
     "dim": "z", "target": 1.55, "tex": "body"},
    {"name": "relief", "file": "models/generated/raw/stele2_relief_raw.glb",
     "dim": "z", "target": 1.30, "tex": "relief"},
    {"name": "debris", "file": "models/generated/raw/stele2_debris_raw.glb",
     "dim": "max", "target": 0.40, "tex": "body"},
]


def parse_args():
    argv = sys.argv
    argv = argv[argv.index("--") + 1:] if "--" in argv else []
    opt = {"out": "models/blockout/stele_v2.glb", "report": None,
           "tri_target": 60000, "tex": 1024, "relief_tex": None, "height": 2.2}
    i = 0
    while i < len(argv):
        a = argv[i]
        if a in ("--out", "--report"):
            opt[a[2:]] = argv[i + 1]; i += 2
        elif a == "--tri-target":
            opt["tri_target"] = int(argv[i + 1]); i += 2
        elif a == "--tex":
            opt["tex"] = int(argv[i + 1]); i += 2
        elif a == "--relief-tex":
            opt["relief_tex"] = int(argv[i + 1]); i += 2
        elif a == "--height":
            opt["height"] = float(argv[i + 1]); i += 2
        else:
            i += 1
    return opt


def clear_scene():
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)
    for coll in (bpy.data.meshes, bpy.data.materials, bpy.data.images, bpy.data.objects):
        for item in list(coll):
            if item.users == 0:
                try:
                    coll.remove(item)
                except Exception:
                    pass


def import_glb(path):
    before = set(o.name for o in bpy.context.scene.objects)
    bpy.ops.import_scene.gltf(filepath=path)
    objs = [o for o in bpy.context.scene.objects if o.name not in before and o.type == "MESH"]
    return objs


def world_verts(objs):
    deps = bpy.context.evaluated_depsgraph_get()
    chunks = []
    for o in objs:
        if o.type != "MESH":
            continue
        oe = o.evaluated_get(deps)
        me = oe.to_mesh()
        n = len(me.vertices)
        if n:
            co = np.empty(n * 3, dtype=np.float64)
            me.vertices.foreach_get("co", co)
            co = co.reshape(-1, 3)
            M = np.array(oe.matrix_world, dtype=np.float64)
            chunks.append(co @ M[:3, :3].T + M[:3, 3])
        oe.to_mesh_clear()
    return np.concatenate(chunks, axis=0) if chunks else np.zeros((0, 3))


def bbox(objs):
    v = world_verts(objs)
    return v.min(axis=0), v.max(axis=0)


def tri_count(objs):
    n = 0
    for o in objs:
        if o.type == "MESH":
            o.data.calc_loop_triangles()
            n += len(o.data.loop_triangles)
    return n


def vert_count(objs):
    return sum(len(o.data.vertices) for o in objs if o.type == "MESH")


def scale_objs(objs, factor):
    for o in objs:
        o.scale = [s * factor for s in o.scale]
    bpy.context.view_layer.update()


def move_to(objs, target_min=None, target_center=None):
    lo, hi = bbox(objs)
    dx = dy = dz = 0.0
    if target_center is not None:
        cx, cy = (lo[0] + hi[0]) / 2.0, (lo[1] + hi[1]) / 2.0
        dx, dy = target_center[0] - cx, target_center[1] - cy
        if target_center[2] is not None:
            dz = target_center[2] - lo[2]
    if target_min is not None:
        dz = target_min - lo[2]
    for o in objs:
        o.location = [o.location[0] + dx, o.location[1] + dy, o.location[2] + dz]
    bpy.context.view_layer.update()


def image_bytes(im):
    """估算贴图占用（编码后字节）。"""
    try:
        sz = im.size
        w, h = int(sz[0]), int(sz[1])
        ch = im.channels or 4
        return w * h * ch, (w, h)
    except Exception:
        return 0, (0, 0)


def main():
    opt = parse_args()
    clear_scene()
    report = {"parts": [], "params": {k: v for k, v in opt.items()}}

    loaded = []
    for spec in PARTS:
        path = os.path.join(PROJ, spec["file"])
        if not os.path.exists(path):
            print("[ERR] 缺文件:", path)
            continue
        objs = import_glb(path)
        v0, t0 = vert_count(objs), tri_count(objs)
        lo, hi = bbox(objs)
        size = hi - lo
        cur = size[2] if spec["dim"] == "z" else (size[0] if spec["dim"] == "x" else size.max())
        factor = spec["target"] / cur if cur > 1e-9 else 1.0
        scale_objs(objs, factor)
        lo2, hi2 = bbox(objs)
        loaded.append({"spec": spec, "objs": objs, "size": hi2 - lo2,
                       "v0": v0, "t0": t0, "factor": factor})
        print("[导入] %-7s 顶点 %6d 面 %6d 原始尺寸 %.2f×%.2f×%.2f → 缩放 %.3f"
              % (spec["name"], v0, t0, size[0], size[1], size[2], factor))

    by = {x["spec"]["name"]: x for x in loaded}

    # ---------------- 摆位 ----------------
    # 基座：底面 z=0，XZ 居中
    if "base" in by:
        move_to(by["base"]["objs"], target_min=0.0, target_center=(0.0, 0.0, None))
    base_h = by["base"]["size"][2] if "base" in by else 0.0

    # 碑身：坐在基座顶面，XZ 居中
    if "shaft" in by:
        move_to(by["shaft"]["objs"], target_min=base_h, target_center=(0.0, 0.0, None))

    # 浮雕板：贴碑身"正面"。Blender +Y = glTF -Z，所以放 +Y 侧
    if "relief" in by and "shaft" in by:
        slim_lo, slim_hi = bbox(by["shaft"]["objs"])
        r_lo, r_hi = bbox(by["relief"]["objs"])
        r_depth = r_hi[1] - r_lo[1]
        y_pos = slim_hi[1] + r_depth / 2.0 * 0.6   # 略嵌入碑面
        z_mid = slim_lo[2] + (slim_hi[2] - slim_lo[2]) * 0.55
        move_to(by["relief"]["objs"],
                target_center=(0.0, y_pos, z_mid - (r_hi[2] - r_lo[2]) / 2.0))

    # 碎块：散落在基座侧前方地面
    if "debris" in by:
        move_to(by["debris"]["objs"], target_min=0.0, target_center=(0.95, 0.55, None))

    # ---------------- 减面 ----------------
    total_tri = tri_count([o for x in loaded for o in x["objs"]])
    ratio = min(1.0, opt["tri_target"] / float(max(1, total_tri)))
    print("[减面] 当前总面 %d，目标 %d → ratio=%.3f" % (total_tri, opt["tri_target"], ratio))
    for x in loaded:
        for o in x["objs"]:
            if ratio < 0.999:
                m = o.modifiers.new(name="dec", type="DECIMATE")
                m.decimate_type = "COLLAPSE"
                m.ratio = ratio
                m.use_collapse_triangulate = True
                bpy.context.view_layer.objects.active = o
                try:
                    bpy.ops.object.modifier_apply(modifier=m.name)
                except Exception as e:  # noqa: BLE001
                    print("  [warn] 减面失败", o.name, e)

    # ---------------- 贴图降采样 ----------------
    tex_log = {}
    body_tex = int(opt["tex"])
    relief_tex = int(opt["relief_tex"]) if opt["relief_tex"] else body_tex
    for x in loaded:
        name = x["spec"]["name"]
        target_px = relief_tex if x["spec"]["tex"] == "relief" else body_tex
        for o in x["objs"]:
            for slot in o.material_slots:
                mat = slot.material
                if not mat or not mat.node_tree:
                    continue
                for n in mat.node_tree.nodes:
                    if n.type != "TEX_IMAGE" or n.image is None:
                        continue
                    im = n.image
                    w, h = int(im.size[0]), int(im.size[1])
                    if max(w, h) > target_px:
                        im.scale(target_px, target_px)
                        tex_log.setdefault(name, []).append(
                            {"image": im.name, "from": [w, h], "to": [target_px, target_px]})

    # ---------------- 整体归一化：底面 0 / XZ 居中 / 总高 ----------------
    all_objs = [o for x in loaded for o in x["objs"]]
    lo, hi = bbox(all_objs)
    cur_h = hi[2] - lo[2]
    f2 = opt["height"] / cur_h if cur_h > 1e-9 else 1.0
    for o in all_objs:
        o.scale = [s * f2 for s in o.scale]
    bpy.context.view_layer.update()
    lo, hi = bbox(all_objs)
    move_to(all_objs, target_min=0.0, target_center=(0.0, 0.0, None))

    # ---------------- 报告 + 导出 ----------------
    final_lo, final_hi = bbox(all_objs)
    per_part = []
    for x in loaded:
        p_lo, p_hi = bbox(x["objs"])
        per_part.append({
            "name": x["spec"]["name"],
            "file": x["spec"]["file"],
            "vertices": vert_count(x["objs"]),
            "triangles": tri_count(x["objs"]),
            "scale_from_raw": round(x["factor"] * f2, 5),
            "size_m": [round(float(v), 4) for v in (p_hi - p_lo)],
            "min_m": [round(float(v), 4) for v in p_lo],
            "max_m": [round(float(v), 4) for v in p_hi],
            "texture_resized": tex_log.get(x["spec"]["name"], []),
        })

    out_path = os.path.join(PROJ, opt["out"])
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    bpy.ops.export_scene.gltf(
        filepath=out_path, export_format="GLB", use_selection=False,
        export_apply=False, export_yup=True, export_animations=False,
        export_skins=False, export_materials="EXPORT")

    size_bytes = os.path.getsize(out_path)
    report.update({
        "out": opt["out"],
        "out_bytes": size_bytes,
        "out_mb": round(size_bytes / 1048576, 2),
        "total_vertices": vert_count(all_objs),
        "total_triangles": tri_count(all_objs),
        "tri_target": opt["tri_target"],
        "tri_ratio_applied": round(ratio, 4),
        "height_m": round(float(final_hi[2] - final_lo[2]), 4),
        "bbox_min": [round(float(v), 4) for v in final_lo],
        "bbox_max": [round(float(v), 4) for v in final_hi],
        "parts": per_part,
        "objects": [{"name": o.name, "materials": len(o.material_slots),
                     "images": len([n for n in (o.material_slots[0].material.node_tree.nodes
                                                if o.material_slots and o.material_slots[0].material
                                                and o.material_slots[0].material.node_tree else [])
                                    if n.type == "TEX_IMAGE"])}
                    for o in all_objs],
    })
    text = json.dumps(report, ensure_ascii=False, indent=2)
    if opt["report"]:
        rp = os.path.join(PROJ, opt["report"])
        os.makedirs(os.path.dirname(rp), exist_ok=True)
        with open(rp, "w", encoding="utf-8") as f:
            f.write(text)
    print("###STELE###" + text + "###END###")


if __name__ == "__main__":
    main()
