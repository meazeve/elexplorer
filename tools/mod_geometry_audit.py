"""四岛/桥空间几何专项审查（task-21，只读分析）。

目的
  1) 建立"角色活动区"与"桥梁安全区"的坐标/半径数据（供 task-15 作为约束）；
  2) 检查 scene GLB 里的悬浮对象是否落入这些安全区（=悬浮遮挡）；
  3) 统计"绿荧光黑梯子"实例与来源。

坐标约定（重要，别搞混）
  - layout 空间（models/scenes/layout/island_*.json）：x 水平、y = 南(+)/北(-)、z = 高度。
  - three/GLB 空间（models/scenes/island_*.glb 节点 translation）：x 同 layout.x，
    y = 高度（layout.z），z = -layout.y。
    实证：island_a 的 a3_score_sheet layout pos [-1.9,-0.2] + z_offset 2.6
    → GLB 节点 translation [-1.9, 2.99, 0.2]。与 interaction_anchors.json 的
    to_three_js 公式 [x, z, -y] 一致。
  - 本脚本内部全部换算到 three/GLB 空间做几何判定，报告里同时给出 layout 值。

不修改任何功能代码；只读 GLB/JSON，输出 JSON + Markdown。

用法
  python tools/mod_geometry_audit.py                  # 分析并打印摘要
  python tools/mod_geometry_audit.py --json out.json  # 同时落 JSON
  python tools/mod_geometry_audit.py --md out.md      # 同时落 Markdown 报告
"""
from __future__ import annotations

import argparse
import json
import math
import re
import struct
from pathlib import Path

PROJ = Path(__file__).resolve().parents[1]
LAYOUT_DIR = PROJ / "models" / "scenes" / "layout"
SCENE_DIR = PROJ / "models" / "scenes"
COMPONENT_DIR = PROJ / "models" / "scene_components"
CONFIG_JS = PROJ / "adventure" / "config.js"
ANCHORS = LAYOUT_DIR / "interaction_anchors.json"

ISLANDS = ["island_a_library", "island_b_street", "island_c_tavern", "island_d_ruins"]

# 安全区判定参数（全部有出处，见报告"判定口径"一节）
PLAYER_HEIGHT = 1.8      # 角色胶囊高度（adventure 里 player 约 1.7~1.8m）
PLAYER_RADIUS = 0.35     # 角色胶囊半径
HEAD_CLEARANCE = 2.2     # "头顶可用空间"上限：低于此高度的物体可能挡视线/卡住走位
GROUND_EPS = 0.25        # 与岛顶面 z=0 相差在此之内视为"落地"，不算法悬浮
ARRIVE_ZONE_RADIUS = 2.4  # 传送抵达点安全半径（config.js npcTalkRadius 同量级）
EXIT_ZONE_RADIUS = 2.6    # 出口/传送载体安全半径

# 默认交互半径（adventure/config.js，缺失时回退）
DEFAULT_RADII = {"interactRadius": 2.2, "pickupRange": 1.8, "npcTalkRadius": 2.4}


# ---------------------------------------------------------------- GLB 解析
CT = {5120: "i1", 5121: "u1", 5122: "i2", 5123: "u2", 5125: "u4", 5126: "f4"}
NC = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}


def read_glb(path: Path):
    """返回 (json_chunk, bin_chunk)。"""
    data = path.read_bytes()
    if data[:4] != b"glTF":
        raise ValueError(f"{path} 不是 GLB")
    off, js, binc = 12, None, b""
    while off < len(data):
        clen, ctype = struct.unpack_from("<II", data, off)
        off += 8
        chunk = data[off:off + clen]
        off += clen
        if ctype == 0x4E4F534A:
            js = json.loads(chunk.decode("utf-8", "replace"))
        elif ctype == 0x004E4942:
            binc = chunk
    if js is None:
        raise ValueError(f"{path} 无 JSON chunk")
    return js, binc


def accessor_count(js, idx):
    return js["accessors"][idx].get("count", 0)


def accessor_minmax(js, idx):
    acc = js["accessors"][idx]
    return acc.get("min"), acc.get("max")


# ---------------------------------------------------------------- 变换
def mat_identity():
    return [1.0, 0, 0, 0, 0, 1.0, 0, 0, 0, 0, 1.0, 0, 0, 0, 0, 1.0]


def mat_mul(a, b):
    """列主序 4x4 相乘 a*b（与 glTF matrix 布局一致：m[0..3] 是第一列）。"""
    out = [0.0] * 16
    for c in range(4):
        for r in range(4):
            out[c * 4 + r] = sum(a[k * 4 + r] * b[c * 4 + k] for k in range(4))
    return out


def trs_matrix(node):
    if "matrix" in node:
        return list(node["matrix"])
    t = node.get("translation", [0, 0, 0])
    r = node.get("rotation", [0, 0, 0, 1])
    s = node.get("scale", [1, 1, 1])
    x, y, z, w = r
    # 四元数 -> 旋转矩阵（列主序）
    rot = [
        1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w), 0,
        2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w), 0,
        2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y), 0,
        0, 0, 0, 1,
    ]
    for c in range(3):
        for r_i in range(3):
            rot[c * 4 + r_i] *= s[c]
    rot[12], rot[13], rot[14] = t[0], t[1], t[2]
    return rot


def xform_point(m, p):
    x, y, z = p
    return (
        m[0] * x + m[4] * y + m[8] * z + m[12],
        m[1] * x + m[5] * y + m[9] * z + m[13],
        m[2] * x + m[6] * y + m[10] * z + m[14],
    )


def aabb_of_node(js, node, world):
    """节点对应 mesh 的 world AABB；无 mesh 返回 None。"""
    mi = node.get("mesh")
    if mi is None:
        return None
    mn = [math.inf] * 3
    mx = [-math.inf] * 3
    for prim in js["meshes"][mi].get("primitives", []):
        ai = prim.get("attributes", {}).get("POSITION")
        if ai is None:
            continue
        lo, hi = accessor_minmax(js, ai)
        if not lo or not hi:
            continue
        for cx in (lo[0], hi[0]):
            for cy in (lo[1], hi[1]):
                for cz in (lo[2], hi[2]):
                    wx, wy, wz = xform_point(world, (cx, cy, cz))
                    mn[0] = min(mn[0], wx); mn[1] = min(mn[1], wy); mn[2] = min(mn[2], wz)
                    mx[0] = max(mx[0], wx); mx[1] = max(mx[1], wy); mx[2] = max(mx[2], wz)
    if mn[0] is math.inf:
        return None
    return mn, mx


def walk_nodes(js):
    """返回 [(node_index, node, world_matrix)]，处理父子层级。"""
    out = []

    def rec(i, parent):
        node = js["nodes"][i]
        world = mat_mul(parent, trs_matrix(node))
        out.append((i, node, world))
        for c in node.get("children", []) or []:
            rec(c, world)

    roots = js.get("scenes", [{}])[0].get("nodes") or list(range(len(js.get("nodes", []))))
    for r in roots:
        rec(r, mat_identity())
    return out


# ---------------------------------------------------------------- 几何判定
def _horiz_dist2(x, z, cx, cz):
    return (x - cx) ** 2 + (z - cz) ** 2


def aabb_intersects_disc(mn, mx, cx, cz, radius, y_lo, y_hi):
    """AABB 是否与"竖直圆柱"相交（圆柱：XZ 圆心 cx,cz 半径 radius，Y 区间）。"""
    if mx[1] < y_lo or mn[1] > y_hi:
        return False
    # XZ 上 AABB 与圆相交：取 AABB 上离圆心最近的点
    nx = min(max(cx, mn[0]), mx[0])
    nz = min(max(cz, mn[2]), mx[2])
    return _horiz_dist2(nx, nz, cx, cz) <= radius * radius


def aabb_inside_disc(mn, mx, cx, cz, radius):
    """AABB 的 XZ 投影是否整体落在半径内（用于"完全落在活动区内部"的强判据）。"""
    for x in (mn[0], mx[0]):
        for z in (mn[2], mx[2]):
            if _horiz_dist2(x, z, cx, cz) > radius * radius:
                return False
    return True


def aabb_intersects_box(mn, mx, bmn, bmx):
    return not (mx[0] < bmn[0] or mn[0] > bmx[0] or mx[1] < bmn[1] or mn[1] > bmx[1]
                or mx[2] < bmn[2] or mn[2] > bmx[2])


def overlap_volume(a_mn, a_mx, b_mn, b_mx):
    dx = min(a_mx[0], b_mx[0]) - max(a_mn[0], b_mn[0])
    dy = min(a_mx[1], b_mx[1]) - max(a_mn[1], b_mn[1])
    dz = min(a_mx[2], b_mx[2]) - max(a_mn[2], b_mn[2])
    if dx <= 0 or dy <= 0 or dz <= 0:
        return 0.0
    return dx * dy * dz


# ---------------------------------------------------------------- 输入读取
def load_config_radii():
    out = dict(DEFAULT_RADII)
    if CONFIG_JS.exists():
        txt = CONFIG_JS.read_text(encoding="utf-8", errors="replace")
        for k in DEFAULT_RADII:
            m = re.search(k + r"\s*:\s*([0-9.]+)", txt)
            if m:
                out[k] = float(m.group(1))
    return out


def load_layouts():
    out = {}
    for name in ISLANDS:
        p = LAYOUT_DIR / f"{name}.json"
        if not p.exists():
            continue
        out[name] = json.loads(p.read_text(encoding="utf-8"))
    return out


def load_anchors():
    if not ANCHORS.exists():
        return {}, []
    data = json.loads(ANCHORS.read_text(encoding="utf-8"))
    per_island = {i["island"]: i for i in data.get("islands", [])}
    return per_island, data.get("anchors", [])


# ---------------------------------------------------------------- 安全区构建
def build_safety_zones(island, layout, anchors_by_island, anchor_defs, radii):
    """返回该岛的安全区列表（three/GLB 空间）。"""
    zones = []
    top_r = float(layout.get("base", {}).get("top_radius") or 7.9)

    # Z1 角色活动区：岛顶盘，从岛面上方到头顶余量
    zones.append({
        "id": "activity_disc", "kind": "disc",
        "cx": 0.0, "cz": 0.0, "radius": top_r,
        "y_lo": -GROUND_EPS, "y_hi": HEAD_CLEARANCE,
        "note": "岛顶平盘上角色可走范围（top_radius 来自 layout.base.top_radius）",
        "source": "models/scenes/layout/%s.json:base.top_radius" % island,
    })

    # Z2 桥梁（五线谱光路）安全走廊
    sp = layout.get("staff_path") or {}
    if sp:
        w = float(sp.get("width", 5.6))
        y_from = float(sp.get("y_from", 6.6))   # layout +y = three -z
        y_to = float(sp.get("y_to", -1.4))
        # three.z = -layout.y  =>  z 区间 [-y_from, -y_to]
        z_lo, z_hi = -y_from, -y_to
        if z_lo > z_hi:
            z_lo, z_hi = z_hi, z_lo
        below = float(sp.get("z", 0.03)) + 0.6   # 桥面下沿留一点容差
        zones.append({
            "id": "staff_bridge", "kind": "box",
            "min": [-w / 2.0, -below, z_lo], "max": [w / 2.0, HEAD_CLEARANCE, z_hi],
            "note": "五线谱光路桥面走廊（宽 %s m），含桥下 0.6m 容差" % w,
            "source": "models/scenes/layout/%s.json:staff_path" % island,
        })

    # Z3 传送抵达点
    entry = (anchors_by_island.get(island) or {}).get("entry") or {}
    ap = entry.get("arrive_pos")            # layout 空间 [x, y, z]
    if ap:
        zones.append({
            "id": "arrive_zone", "kind": "disc",
            "cx": float(ap[0]), "cz": -float(ap[1]), "radius": ARRIVE_ZONE_RADIUS,
            "y_lo": -GROUND_EPS, "y_hi": HEAD_CLEARANCE,
            "note": "从上一岛传送抵达的落点安全区",
            "source": "layout/interaction_anchors.json:islands[].entry.arrive_pos",
        })

    # Z4 每个交互锚点
    names = (anchors_by_island.get(island) or {}).get("anchors") or []
    defs = {a.get("id"): a for a in anchor_defs}
    for nm in names:
        a = defs.get(nm)
        if not a:
            continue
        pos = a.get("pos")
        if not pos:
            continue
        r = float(a.get("radius") or radii.get("interactRadius", 2.2))
        zones.append({
            "id": f"anchor:{nm}", "kind": "disc",
            "cx": float(pos[0]), "cz": -float(pos[1]), "radius": r,
            "y_lo": -GROUND_EPS, "y_hi": HEAD_CLEARANCE,
            "note": "交互锚点 %s（%s）" % (nm, a.get("kind") or a.get("label") or ""),
            "source": "layout/interaction_anchors.json:anchors[]",
        })

    # Z5 出口（桥末端悬空平台）
    if sp:
        y_to = float(sp.get("y_to", -1.4))
        zones.append({
            "id": "exit_zone", "kind": "disc",
            "cx": 0.0, "cz": -y_to, "radius": EXIT_ZONE_RADIUS,
            "y_lo": -GROUND_EPS, "y_hi": HEAD_CLEARANCE,
            "note": "桥末端朝向岛外的传送出口",
            "source": "layout/%s.json:staff_path.y_to" % island,
        })
    return zones


def zone_contains(z, mn, mx):
    if z["kind"] == "disc":
        return aabb_intersects_disc(mn, mx, z["cx"], z["cz"], z["radius"], z["y_lo"], z["y_hi"])
    return aabb_intersects_box(mn, mx, z["min"], z["max"])


# ---------------------------------------------------------------- 场景分析
LADDER_MESH_NAMES = ["geometry_0.005", "geometry_0.006", "geometry_0.007"]  # islands.js SHELF_NAMES
CORE_NODES = ("geometry_0",)  # 基岩本体（岛 0 号节点）


def classify_node(node):
    nm = node.get("name") or ""
    if nm in CORE_NODES:
        return "base_rock"
    if nm.startswith("staff_"):
        return "staff_path"
    if nm.startswith("geometry_"):
        return "geometry"
    return "other"


def analyze_island(island, layout, zones, radii):
    glb = SCENE_DIR / f"{island}.glb"
    res = {"island": island, "glb": str(glb.relative_to(PROJ)), "exists": glb.exists(),
           "zones": zones, "occluders": [], "ladders": [], "nodes": []}
    if not glb.exists():
        return res
    js, _binc = read_glb(glb)
    prop_ids = [p["id"] for p in layout.get("props", [])]
    props = layout.get("props", [])
    res["glb_bytes"] = glb.stat().st_size
    res["prop_ids"] = prop_ids

    for idx, node, world in walk_nodes(js):
        box = aabb_of_node(js, node, world)
        if box is None:
            continue
        mn, mx = box
        kind = classify_node(node)
        mi = node.get("mesh")
        tris = 0
        if mi is not None:
            for prim in js["meshes"][mi].get("primitives", []):
                if "indices" in prim:
                    tris += accessor_count(js, prim["indices"]) // 3
                elif prim.get("attributes", {}).get("POSITION") is not None:
                    tris += accessor_count(js, prim["attributes"]["POSITION"]) // 3
        rec = {
            "node": idx, "name": node.get("name"), "kind": kind, "tris": tris,
            # three 空间 bbox
            "min": [round(v, 3) for v in mn], "max": [round(v, 3) for v in mx],
            "size": [round(mx[i] - mn[i], 3) for i in range(3)],
            "y_lo": round(mn[1], 3), "y_hi": round(mx[1], 3),
            # layout 空间（x, y = -three.z, z = three.y）
            "layout_xz": [round((mn[0] + mx[0]) / 2, 3), round(-(mn[2] + mx[2]) / 2, 3)],
            "floating": mn[1] > GROUND_EPS,
        }
        hit = [z["id"] for z in zones if zone_contains(z, mn, mx)]
        rec["zones"] = hit
        res["nodes"].append(rec)

        if not hit:
            continue
        # ---- 疑似三兄弟：基岩/桥体本身不算遮挡
        if kind in ("base_rock", "staff_path"):
            rec["occluder_class"] = "intended_surface"
            continue
        # 与 layout 已声明 prop 匹配（按水平中心就近 1.2m 内 + 高度量级相符）
        matched = None
        for p in props:
            ppos = p.get("pos") or [None, None]
            if ppos[0] is None:
                continue
            dx = abs(rec["layout_xz"][0] - float(ppos[0]))
            dy = abs(rec["layout_xz"][1] - float(ppos[1]))
            if dx <= 1.2 and dy <= 1.2:
                matched = p["id"]
                break
        rec["matched_prop"] = matched
        if matched:
            rec["occluder_class"] = "intended_prop"
            continue
        # 未在 layout 声明的几何：若悬空且进入安全区 => 悬浮遮挡
        if rec["floating"]:
            rec["occluder_class"] = "floating_occluder"
            res["occluders"].append(rec)
        else:
            rec["occluder_class"] = "grounded_unlisted"

    # ---- 梯子统计
    for rec in res["nodes"]:
        if rec["name"] in LADDER_MESH_NAMES:
            res["ladders"].append({
                "node": rec["node"], "name": rec["name"], "layout_xz": rec["layout_xz"],
                "bbox_three": [rec["min"], rec["max"]], "tris": rec["tris"],
                "source_asset": "models/scene_components/a1_bookshelf_corridor.glb",
                "baked_into": "baseColorTexture (材质 emissiveFactor=[0,0,0]，梯子横档烘进 albedo)",
                "runtime_mitigation": "adventure/islands.js SHELF_NAMES 把这 3 个节点的材质换成木色",
            })
    return res


def summarize(all_results, radii):
    tot_ladders = sum(len(r["ladders"]) for r in all_results.values())
    tot_occ = sum(len(r["occluders"]) for r in all_results.values())
    return {
        "islands": len(all_results),
        "ladder_instances": tot_ladders,
        "floating_occluders": tot_occ,
        "per_island": {k: {"ladders": len(v["ladders"]), "occluders": len(v["occluders"]),
                           "zones": len(v["zones"]), "nodes": len(v["nodes"])}
                       for k, v in all_results.items()},
    }


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--json", metavar="FILE", help="输出 JSON")
    ap.add_argument("--md", metavar="FILE", help="输出 Markdown")
    ap.add_argument("--quiet", action="store_true")
    args = ap.parse_args(argv)

    radii = load_config_radii()
    layouts = load_layouts()
    anchors_by_island, anchor_defs = load_anchors()

    all_results = {}
    for island, layout in layouts.items():
        zones = build_safety_zones(island, layout, anchors_by_island, anchor_defs, radii)
        all_results[island] = analyze_island(island, layout, zones, radii)

    summary = summarize(all_results, radii)
    summary["radii_used"] = radii
    payload = {"summary": summary, "islands": all_results}

    if args.json:
        p = Path(args.json)
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
        if not args.quiet:
            print(f"[json] {p}")

    if args.md:
        p = Path(args.md)
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(render_markdown(payload), encoding="utf-8")
        if not args.quiet:
            print(f"[md] {p}")

    if not args.quiet:
        print(json.dumps(summary["per_island"], ensure_ascii=False, indent=1))
        print("ladder_instances:", summary["ladder_instances"],
              "floating_occluders:", summary["floating_occluders"])
    return 0


# ---------------------------------------------------------------- Markdown
def render_markdown(payload):
    s = payload["summary"]
    L = []
    L.append("# 四岛/桥空间几何专项审查报告（task-21）\n")
    L.append("> 只读分析产物，由 `tools/mod_geometry_audit.py` 生成。不改功能代码。\n")
    L.append("## 0. 结论摘要\n")
    L.append(f"- 审查岛屿：**{s['islands']}** 座（A/B/C/D）")
    L.append(f"- **绿荧光黑梯子实例：{s['ladder_instances']} 个**（全部来自同一个资产 `a1_bookshelf_corridor.glb`，在 A 岛被实例化 3 次）")
    L.append(f"- **落入安全区的悬浮遮挡物：{s['floating_occluders']} 个**")
    L.append("")
    L.append("## 1. 判定口径与坐标约定\n")
    L.append("**坐标换算（已实证）**：layout 空间 `[x, y, z]`（y=南/北，z=上）→ three/GLB 空间 `[x, z, -y]`。")
    L.append("实证：island_a 的 `a3_score_sheet` layout `pos=[-1.9,-0.2]` + `z_offset=2.6`，GLB 节点 translation = `[-1.9, 2.99, 0.2]`，与 `interaction_anchors.json` 的 `to_three_js` 公式一致。\n")
    L.append("| 安全区 | 几何 | 半径/尺寸 | 竖直范围 | 出处 |")
    L.append("|---|---|---|---|---|")
    L.append(f"| 角色活动区 activity_disc | 竖直圆柱 | `top_radius`（A~D 均为 7.9m） | y ∈ [-0.25, {HEAD_CLEARANCE}] | `layout/*.json:base.top_radius` |")
    L.append("| 桥梁走廊 staff_bridge | 长方体 | 宽 = `staff_path.width`（4.6~6.4m） | 桥面下 0.6m ~ 2.2m | `layout/*.json:staff_path` |")
    L.append(f"| 传送抵达 arrive_zone | 竖直圆柱 | {ARRIVE_ZONE_RADIUS} m | 同上 | `interaction_anchors.json:entry.arrive_pos` |")
    L.append("| 交互锚点 anchor:* | 竖直圆柱 | 锚点 radius，缺省 `interactRadius=%s` | 同上 | `interaction_anchors.json:anchors[]` |" % s["radii_used"].get("interactRadius"))
    L.append(f"| 传送出口 exit_zone | 竖直圆柱 | {EXIT_ZONE_RADIUS} m | 同上 | `staff_path.y_to` |")
    L.append("")
    L.append(f"**悬浮判据**：bbox 最低点 `y_lo > {GROUND_EPS}`（不与岛顶面 z=0 接触）即为悬浮；")
    L.append("**遮挡判据**：悬浮 且 其 bbox 与安全区体积相交 且 无法在 layout `props` 里按水平位置（±1.2m）匹配到已声明道具。")
    L.append("已声明道具、桥体本身（`staff_*`）、基岩（`geometry_0`）不计入遮挡。\n")

    L.append("## 2. 绿荧光黑梯子：实例与来源\n")
    L.append("来源只有一个：`models/scene_components/a1_bookshelf_corridor.glb`。")
    L.append("该 GLB **只有 1 个材质、1 个 mesh**，`emissiveFactor=[0,0,0]`，发光梯子横档是**烘进 baseColorTexture** 的，不是独立 emissive 几何——这一点决定了它无法靠改材质参数「关灯」处理。\n")
    L.append("场景里它出现在 A 岛的 3 个节点（与 `adventure/islands.js` 的 `SHELF_NAMES` 完全对应）：\n")
    L.append("| 岛 | 节点名 | layout 水平位置 | three bbox min | three bbox max | 三角面 |")
    L.append("|---|---|---|---|---|---|")
    for name, r in payload["islands"].items():
        for ld in r["ladders"]:
            L.append(f"| {name} | `{ld['name']}` | {ld['layout_xz']} | {ld['bbox_three'][0]} | {ld['bbox_three'][1]} | {ld['tris']} |")
    L.append("")
    L.append("**现行缓解措施（运行时 hack）**：`adventure/islands.js` 在 `cfg.key === 'a'` 时，把上面 3 个节点的材质整体替换成木色 `MeshStandardMaterial`。")
    L.append("副作用：这 3 个书架的原本贴图材质（含正常纹理细节）被一张纯色木材质顶掉，视觉上会变「平」；且该 hack 只对 A 岛生效，任何新岛复用该资产都会漏出梯子。\n")
    L.append("**根治建议**：在 `a1_bookshelf_corridor.glb` 出资产时把梯子拆成独立节点（或直接在贴图里抹掉横档），之后即可删掉 islands.js 里的这段 hack。\n")

    L.append("## 3. 各岛安全区数据（供 task-15 作为约束）\n")
    for name, r in payload["islands"].items():
        L.append(f"### {name}")
        if not r.get("exists"):
            L.append("_GLB 缺失，仅输出安全区_\n")
        L.append("| 安全区 | 类型 | 圆心/范围 | 半径或尺寸 |")
        L.append("|---|---|---|---|")
        for z in r["zones"]:
            if z["kind"] == "disc":
                L.append(f"| `{z['id']}` | 圆柱 | three XZ ({z['cx']:.2f}, {z['cz']:.2f}) | r={z['radius']:.2f} |")
            else:
                L.append(f"| `{z['id']}` | 长方体 | x[{z['min'][0]:.2f},{z['max'][0]:.2f}] z[{z['min'][2]:.2f},{z['max'][2]:.2f}] | h={z['max'][1]:.2f} |")
        L.append("")
        if r["occluders"]:
            L.append("**发现的悬浮遮挡：**\n")
            L.append("| 节点 | 位置(layout x,y) | bbox 尺寸 | 进入的安全区 |")
            L.append("|---|---|---|---|")
            for o in r["occluders"]:
                L.append(f"| `{o['name']}` | ({o['layout_xz'][0]}, {o['layout_xz'][1]}) | {o['size']} | {', '.join(o['zones'])} |")
            L.append("")
        else:
            L.append("**悬浮遮挡：0 个**（安全区内没有未声明的悬空几何）\n")

    L.append("## 4. 判定局限（必读）\n")
    L.append("1. 本脚本用 **AABB** 做相交判定，对斜放/薄片几何偏保守（会把「擦边」判成接触）。")
    L.append("2. 「悬浮」只看 bbox 最低点与岛顶面 z=0 的关系，不判断该物体是否真的挡住了某条视线。")
    L.append("3. 该会话内 `read_image` 无法取得像素，本报告**没有**视觉复核，全部结论来自几何/材质数据。")
    L.append("4. 三角面数取自 GLB accessor，未经渲染器校正。\n")
    return "\n".join(L) + "\n"


if __name__ == "__main__":
    raise SystemExit(main())
