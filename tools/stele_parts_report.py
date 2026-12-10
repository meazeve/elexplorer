# -*- coding: utf-8 -*-
"""石碑 4 件「单件归一化 + 体积实账」（v2：逐件处理完立刻导出，不留跨轮 Object 引用）。

对应 Lead 裁决 2：合并前先拿到 4 件的 体积 / 面数 / 贴图尺寸 / 合并预估 + 削减预案。
对应裁决 C 档：浮雕板 2048²（信息件保可读），碑身/基座/碎块 1024²（轮廓件）。
面数策略：浮雕板与基座/碎块权重 1.0，碑身 0.45（可优先削）。
"""
import json
import os
import sys

import bpy
import numpy as np

PROJ = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUTDIR = "models/generated/stele_parts"

PARTS = [
    {"name": "base", "file": "models/generated/raw/stele2_base_raw.glb",
     "dim": "x", "target": 1.20, "tex": 1024, "weight": 1.0, "role": "轮廓件"},
    {"name": "shaft", "file": "models/generated/raw/stele2_shaft_raw.glb",
     "dim": "z", "target": 1.55, "tex": 1024, "weight": 0.45, "role": "轮廓件（可优先削面）"},
    {"name": "relief", "file": "models/generated/raw/stele2_relief_raw.glb",
     "dim": "z", "target": 1.30, "tex": 2048, "weight": 1.0, "role": "信息件（玩家走近读，保可读）"},
    {"name": "debris", "file": "models/generated/raw/stele2_debris_raw.glb",
     "dim": "max", "target": 0.40, "tex": 1024, "weight": 1.0, "role": "轮廓件"},
]


def parse_args():
    argv = sys.argv
    argv = argv[argv.index("--") + 1:] if "--" in argv else []
    opt = {"tri_target": 60000, "report": None}
    i = 0
    while i < len(argv):
        if argv[i] == "--report":
            opt["report"] = argv[i + 1]; i += 2
        elif argv[i] == "--tri-target":
            opt["tri_target"] = int(argv[i + 1]); i += 2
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
    return [o for o in bpy.context.scene.objects if o.name not in before and o.type == "MESH"]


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


def tris(objs):
    n = 0
    for o in objs:
        if o.type == "MESH":
            o.data.calc_loop_triangles()
            n += len(o.data.loop_triangles)
    return n


def verts(objs):
    return sum(len(o.data.vertices) for o in objs if o.type == "MESH")


def tex_list(objs):
    seen, out = set(), []
    for o in objs:
        for slot in o.material_slots:
            mat = slot.material
            if not mat or not mat.node_tree:
                continue
            for n in mat.node_tree.nodes:
                if n.type == "TEX_IMAGE" and n.image is not None and n.image.name not in seen:
                    seen.add(n.image.name)
                    out.append({"name": n.image.name, "size": [int(n.image.size[0]), int(n.image.size[1])],
                                "channels": n.image.channels})
    return out


def resize_tex(objs, px):
    changed = []
    for o in objs:
        for slot in o.material_slots:
            mat = slot.material
            if not mat or not mat.node_tree:
                continue
            for n in mat.node_tree.nodes:
                if n.type != "TEX_IMAGE" or n.image is None:
                    continue
                im = n.image
                w, h = int(im.size[0]), int(im.size[1])
                if max(w, h) > px:
                    im.scale(px, px)
                    changed.append({"image": im.name, "from": [w, h], "to": [px, px]})
    return changed


def export_selected(objs, path):
    bpy.ops.object.select_all(action="DESELECT")
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0] if objs else None
    os.makedirs(os.path.dirname(path), exist_ok=True)
    bpy.ops.export_scene.gltf(filepath=path, export_format="GLB", use_selection=True,
                              export_apply=False, export_yup=True, export_animations=False,
                              export_skins=False, export_materials="EXPORT")
    return os.path.getsize(path)


def main():
    opt = parse_args()
    # ---- 第一遍：只读原始面数，用于算配额 ----
    raw = {}
    for spec in PARTS:
        clear_scene()
        src = os.path.join(PROJ, spec["file"])
        if not os.path.exists(src):
            print("[ERR] 缺文件", src); continue
        objs = import_glb(src)
        raw[spec["name"]] = {"tri": tris(objs), "vert": verts(objs), "tex": tex_list(objs)}
        print("[原始] %-7s 面 %6d 顶点 %6d 贴图 %s"
              % (spec["name"], raw[spec["name"]]["tri"], raw[spec["name"]]["vert"],
                 [(t["size"][0], t["size"][1]) for t in raw[spec["name"]]["tex"]]))

    total_tri = sum(v["tri"] for v in raw.values())
    weighted = sum(raw[s["name"]]["tri"] * s["weight"] for s in PARTS if s["name"] in raw)
    k = opt["tri_target"] / float(max(1, weighted))
    print("\n[面数预算] 原始总面 %d，加权 %.0f，目标 %d → 全局系数 %.3f"
          % (total_tri, weighted, opt["tri_target"], k))

    # ---- 第二遍：逐件处理并立刻导出，避免跨轮持有已删除的 Object ----
    parts = []
    total_mb = 0.0
    for spec in PARTS:
        name = spec["name"]
        if name not in raw:
            continue
        clear_scene()
        src = os.path.join(PROJ, spec["file"])
        objs = import_glb(src)
        lo, hi = bbox(objs)
        size = hi - lo
        cur = size[2] if spec["dim"] == "z" else (size[0] if spec["dim"] == "x" else size.max())
        f = spec["target"] / cur if cur > 1e-9 else 1.0
        for o in objs:
            o.scale = [s * f for s in o.scale]
        bpy.context.view_layer.update()

        want = int(raw[name]["tri"] * spec["weight"] * k)
        want = max(2000, min(raw[name]["tri"], want))
        ratio = want / float(max(1, raw[name]["tri"]))
        if ratio < 0.999:
            for o in objs:
                m = o.modifiers.new("dec", "DECIMATE")
                m.decimate_type = "COLLAPSE"
                m.ratio = ratio
                m.use_collapse_triangulate = True
                bpy.context.view_layer.objects.active = o
                try:
                    bpy.ops.object.modifier_apply(modifier=m.name)
                except Exception as e:  # noqa: BLE001
                    print("  [warn]", o.name, e)

        tex_changed = resize_tex(objs, spec["tex"])
        # 贴图像素占用（未压缩）用于估算降采样收益
        pixels_before = sum(t["size"][0] * t["size"][1] * (t["channels"] or 4)
                            for t in raw[name]["tex"])
        pixels_after = sum(t["size"][0] * t["size"][1] * (t["channels"] or 4)
                           for t in tex_list(objs))

        lo2, hi2 = bbox(objs)
        out_rel = os.path.join(OUTDIR, "stele2_%s.glb" % name)
        nbytes = export_selected(objs, os.path.join(PROJ, out_rel))
        total_mb += nbytes / 1048576
        parts.append({
            "name": name, "role": spec["role"], "file": out_rel.replace("\\", "/"),
            "mb": round(nbytes / 1048576, 2), "bytes": nbytes,
            "tri_raw": raw[name]["tri"], "tri_final": tris(objs), "tri_ratio": round(ratio, 3),
            "vert_raw": raw[name]["vert"], "vert_final": verts(objs),
            "size_m": [round(float(x), 4) for x in (hi2 - lo2)],
            "scale_from_raw": round(f, 5),
            "tex_target_px": spec["tex"], "tex_changed": tex_changed,
            "textures": tex_list(objs),
            "raw_tex_pixel_mb": round(pixels_before / 1048576, 2),
            "now_tex_pixel_mb": round(pixels_after / 1048576, 2),
        })
        print("  [导出] %-7s 面 %6d→%-6d (x%.2f) 贴图→%dpx  %6.2f MB  尺寸 %.2f×%.2f×%.2f"
              % (name, parts[-1]["tri_raw"], parts[-1]["tri_final"], ratio,
                 spec["tex"], parts[-1]["mb"], *(hi2 - lo2)))

    clear_scene()

    report = {
        "params": opt, "parts": parts,
        "merged_estimate_mb": round(total_mb, 2),
        "budget_mb": 15.0,
        "over_budget": total_mb > 15.0,
        "note": "合并体积 ≈ 各件之和（GLB 几何+贴图近似可加；合并后共用材质时可能略小）",
    }
    # 削减预案（量化）
    by = {p["name"]: p for p in parts}
    plan = []
    if "shaft" in by:
        s = by["shaft"]
        plan.append({"order": 1, "step": "碑身贴图 1024²→512²",
                     "save_mb": round(s["now_tex_pixel_mb"] * 0.75, 2),
                     "cost": "轮廓件，视觉代价低"})
        plan.append({"order": 2, "step": "碑身面数再削 50%",
                     "save_mb": round(s["mb"] * 0.30, 2), "cost": "轮廓件，代价低"})
    if "relief" in by:
        r = by["relief"]
        plan.append({"order": 3, "step": "浮雕板面数削 30%",
                     "save_mb": round(r["mb"] * 0.20, 2), "cost": "信息件，可能损失刻痕细节"})
        plan.append({"order": 4, "step": "浮雕板贴图 2048²→1024²（**最后一档**）",
                     "save_mb": round(r["now_tex_pixel_mb"] * 0.75, 2),
                     "cost": "**直接伤可读性，这是保可读性的代价**"})
    report["cut_plan"] = plan

    text = json.dumps(report, ensure_ascii=False, indent=2)
    if opt["report"]:
        rp = os.path.join(PROJ, opt["report"])
        os.makedirs(os.path.dirname(rp), exist_ok=True)
        open(rp, "w", encoding="utf-8").write(text)
    print("\n[合计] 4 件合计 %.2f MB（预算 15 MB → %s）"
          % (total_mb, "超了" if total_mb > 15 else "达标"))
    print("###PARTS###" + text + "###END###")


if __name__ == "__main__":
    main()
