"""四岛可玩空间「安全区」分析（task-15 第一部分）。

目的：把「角色能走/能站的空间」和「几何实际占据的空间」算出来做交集，
用数据找出：
  1) 传送出口 / 到达点被道具footprint 占据（P0：玩家站不进去）
  2) 岛面活动区里高度 < 人高(1.7m) 的实体遮挡（挡路）
  3) 头顶 1.7m 以上的悬浮几何（视觉遮挡/虚假可供性）
  4) 沿「到达 → 各交互锚点 / 出口」走廊的最小净距

口径全部来自运行时真值，不猜：
  WALK_RADIUS   = 7.0   （adventure/island_scenes.js）
  PLAYER_HEIGHT = 1.7
  PLAYER_RADIUS = 0.34
  道具尺寸      = models/scenes/_checks_island_*.json 的 world_size
  到达点        = models/scenes/layout/interaction_anchors.json 的 anc_*_arrive
  传送出口      = _checks_*.json 的 staff_path.exit.pos（+0.55m 悬空平台）

用法：
  python tools/scene_layout_safezone.py            # 只分析，打印 + 写 JSON
  python tools/scene_layout_safezone.py --md <out> # 顺便把 Markdown 段落写到文件

注意：本脚本只用标准库，不需要 Blender。
"""
import json
import math
import os
import sys

PROJ = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SCENES = os.path.join(PROJ, "models", "scenes")
LAYOUT = os.path.join(SCENES, "layout")

# ==== 运行时真值（与 adventure/island_scenes.js 保持一致）====
WALK_RADIUS = 7.0
PLAYER_HEIGHT = 1.7
PLAYER_RADIUS = 0.34
HEAD_CLEARANCE = 0.10          # 头顶额外余量

ISLANDS = [
    ("island_a_library", "a", "A 学者岛 · 失声图书馆"),
    ("island_b_street", "b", "B 市井岛 · 街角舞台"),
    ("island_c_tavern", "c", "C 休整岛 · 回声酒馆"),
    ("island_d_ruins", "d", "D 终局岛 · 遗迹乐台"),
]

# 这些 id 属于「背景/远景」类别：允许留在岛缘，不要求清除
BACKGROUND_HINTS = ("graffiti_wall", "vinyl_wall", "harp_arch", "metronome_tower", "bar_counter")


def load(name):
    with open(os.path.join(SCENES, name), encoding="utf-8") as f:
        return json.load(f)


def load_layout(key):
    with open(os.path.join(LAYOUT, key + ".json"), encoding="utf-8") as f:
        return json.load(f)


def obb(p):
    """道具的水平 OBB：中心、半长、yaw(rad)。"""
    x, y = float(p["pos"][0]), float(p["pos"][1])
    ws = p.get("world_size") or p.get("size") or [1, 1, 1]
    hx, hy = float(ws[0]) / 2.0, float(ws[1]) / 2.0
    yaw = math.radians(float(p.get("yaw") or 0.0))
    z0 = float(p.get("ground_z", 0.0)) + float(p.get("z_offset", 0.0))
    z1 = z0 + float(ws[2])
    return {"cx": x, "cy": y, "hx": hx, "hy": hy, "yaw": yaw,
            "z0": z0, "z1": z1, "h": z1 - z0}


def to_local(o, px, py):
    dx, dy = px - o["cx"], py - o["cy"]
    c, s = math.cos(-o["yaw"]), math.sin(-o["yaw"])
    return dx * c - dy * s, dx * s + dy * c


def inside(o, px, py, pad=0.0):
    lx, ly = to_local(o, px, py)
    return abs(lx) <= o["hx"] + pad and abs(ly) <= o["hy"] + pad


def dist_to_obb(o, px, py):
    """点到 OBB 的水平距离（内部返回 0）。"""
    lx, ly = to_local(o, px, py)
    ex = max(abs(lx) - o["hx"], 0.0)
    ey = max(abs(ly) - o["hy"], 0.0)
    return math.hypot(ex, ey)


def seg_min_dist(o, ax, ay, bx, by, step=0.05):
    """线段到 OBB 的最小距离（沿线段采样）。"""
    n = max(2, int(math.hypot(bx - ax, by - ay) / step) + 1)
    best = 1e9
    for i in range(n + 1):
        t = i / n
        d = dist_to_obb(o, ax + (bx - ax) * t, ay + (by - ay) * t)
        if d < best:
            best = d
            if best == 0.0:
                return 0.0
    return best


def analyze_island(key, letter, title):
    checks = load("_checks_%s.json" % key)
    layout = load_layout(key)
    anchors = [a for a in load("layout/interaction_anchors.json")["anchors"]
               if a["island"] == key]

    arrive = next((a for a in anchors if a["id"].endswith("_arrive")), None)
    arrive_xy = (float(arrive["pos"][0]), float(arrive["pos"][1])) if arrive else (0.0, 6.4)
    arrive_z = float(arrive["pos"][2]) if arrive and len(arrive["pos"]) > 2 else 1.0
    exitd = checks.get("staff_path", {}).get("exit") or {}
    exit_pos = exitd.get("pos")
    exit_xy = (float(exit_pos[0]), float(exit_pos[1])) if exit_pos else None
    # 出口平台悬空高度（staff_path.exit.height_above_local_ground，实测 0.55）
    exit_z = 0.55
    if exit_pos and len(exit_pos) > 2:
        exit_z = float(exit_pos[2]) + 0.55

    props = []
    for p in checks["props"]:
        o = obb(p)
        ws = p.get("world_size") or p.get("size") or [0, 0, 0]
        pid = p["id"]
        base = pid.split("#")[0]
        rec = {
            "id": pid, "base": base,
            "pos": [round(o["cx"], 2), round(o["cy"], 2)],
            "yaw": round(float(p.get("yaw") or 0), 1),
            "footprint": [round(ws[0], 2), round(ws[1], 2)],
            "z_band": [round(o["z0"], 2), round(o["z1"], 2)],
            "height": round(o["h"], 2),
            "placeholder": bool(p.get("placeholder")),
            "is_background": any(h in pid for h in BACKGROUND_HINTS),
            "blocks_walk": o["z0"] < PLAYER_HEIGHT,
            "overhead": o["z0"] >= PLAYER_HEIGHT,
            "dist_from_center": round(math.hypot(o["cx"], o["cy"]), 2),
        }
        props.append((rec, o))

    def solid_at(o, z):
        """该高度 z 是否处于实体内部（用于判断点位是否被人身高的实体吞掉）。
        留 HEAD_CLEARANCE 余量：脚底到头顶这一段都必须是空的才算可站。"""
        return o["z0"] < z + PLAYER_HEIGHT - HEAD_CLEARANCE and o["z1"] > z + 0.05

    findings = []

    # 1) 出口是否被实体占据（P0）——出口平台在 exit_z 高度
    if exit_xy:
        for rec, o in props:
            if inside(o, *exit_xy, pad=PLAYER_RADIUS) and solid_at(o, exit_z):
                findings.append({
                    "severity": "P0", "type": "exit_blocked", "prop": rec["id"],
                    "detail": "传送出口 (%s, %s, z=%.2f) 落在该件实体内部（该件 z=[%.2f, %.2f]），"
                              "玩家站不上出口平台"
                              % (exit_xy[0], exit_xy[1], exit_z, o["z0"], o["z1"]),
                })

    # 2) 到达点是否被实体占据（P0）
    for rec, o in props:
        if inside(o, *arrive_xy, pad=PLAYER_RADIUS) and solid_at(o, arrive_z):
            findings.append({
                "severity": "P0", "type": "arrive_blocked", "prop": rec["id"],
                "detail": "到达点 (%s, %s, z=%.1f) 落在该件实体内部（z=[%.2f, %.2f]），玩家落点即卡住"
                          % (arrive_xy[0], arrive_xy[1], arrive_z, o["z0"], o["z1"]),
            })

    # 3) 交互锚点是否被实体占据（P1）
    #    关键区分：锚点自带 z（人站的地面高）。若锚点 z 高于道具 z0 且道具是"台面"
    #    （z1 明显高于 z0、且锚点 z 接近 z0），说明是有意站上去，不算冲突。
    for a in anchors:
        ax, ay = float(a["pos"][0]), float(a["pos"][1])
        az = float(a["pos"][2]) if len(a["pos"]) > 2 else 1.0
        for rec, o in props:
            if not inside(o, ax, ay, pad=PLAYER_RADIUS):
                continue
            if not solid_at(o, az):
                continue
            # 台面判定：锚点脚下高度落在 z0 附近（脚在道具顶面之上或齐平）
            standing_on_top = az >= o["z0"] - 0.15 and az >= o["z1"] - 0.5
            if standing_on_top:
                continue
            findings.append({
                "severity": "P1", "type": "anchor_blocked", "prop": rec["id"],
                "anchor": a["id"], "kind": a.get("kind"),
                "detail": "锚点 %s (%s, z=%.1f) 落在该件实体内部（该件 z=[%.2f, %.2f]），"
                          "不属「站在台面上」的合法情形"
                          % (a["id"], a.get("kind"), az, o["z0"], o["z1"]),
            })

    # 4) 走廊净距：到达点 → 出口 / 到达点 → 各锚点
    #    只统计"人高以下的实体障碍"（overhead 悬浮件不挡地面通行，单独在 §1.4 报）
    corridors = []
    targets = []
    if exit_xy:
        targets.append(("exit", exit_xy))
    for a in anchors:
        if a["id"].endswith("_arrive"):
            continue
        targets.append((a["id"], (float(a["pos"][0]), float(a["pos"][1]))))
    for tname, (tx, ty) in targets:
        blockers = []
        for rec, o in props:
            if rec["overhead"]:
                continue
            d = seg_min_dist(o, arrive_xy[0], arrive_xy[1], tx, ty)
            if d < PLAYER_RADIUS + 0.30:
                blockers.append({"prop": rec["id"], "clearance": round(d, 2)})
        corridors.append({
            "to": tname, "target_xy": [round(tx, 2), round(ty, 2)],
            "blocked_by": blockers,
            "ok": not blockers,
        })

    overhead = [{"id": r["id"], "z_band": r["z_band"], "pos": r["pos"]}
                for r, _o in props if r["overhead"]]

    in_walk = [r["id"] for r, o in props
               if r["blocks_walk"] and r["dist_from_center"] < WALK_RADIUS]

    return {
        "island": key, "letter": letter, "title": title,
        "walk_radius": WALK_RADIUS,
        "arrive_xy": [round(arrive_xy[0], 2), round(arrive_xy[1], 2)],
        "arrive_z": round(arrive_z, 2),
        "exit_xy": [round(exit_xy[0], 2), round(exit_xy[1], 2)] if exit_xy else None,
        "exit_z": round(exit_z, 2),
        "props": [r for r, _o in props],
        "counts": {
            "props": len(props),
            "blocks_walk": sum(1 for r, _o in props if r["blocks_walk"]),
            "overhead": len(overhead),
            "in_walk_zone": len(in_walk),
            "background": sum(1 for r, _o in props if r["is_background"]),
        },
        "findings": findings,
        "corridors": corridors,
        "overhead": overhead,
    }


def main():
    md_path = None
    if "--md" in sys.argv:
        md_path = sys.argv[sys.argv.index("--md") + 1]

    results = [analyze_island(k, l, t) for k, l, t in ISLANDS]
    out = {"spec": {"walk_radius": WALK_RADIUS, "player_height": PLAYER_HEIGHT,
                    "player_radius": PLAYER_RADIUS,
                    "source": "adventure/island_scenes.js + _checks_*.json + interaction_anchors.json"},
           "islands": results}
    dest = os.path.join(SCENES, "_safezone_analysis.json")
    with open(dest, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, indent=2)

    for r in results:
        print("== %s %s" % (r["letter"].upper(), r["title"]))
        print("   walk_r=%.1f  arrive=%s  exit=%s  props=%d(挡路%d/头顶%d/背景%d)"
              % (r["walk_radius"], r["arrive_xy"], r["exit_xy"],
                 r["counts"]["props"], r["counts"]["blocks_walk"],
                 r["counts"]["overhead"], r["counts"]["background"]))
        for f in r["findings"]:
            print("   [%s] %-12s %s" % (f["severity"], f["type"], f["detail"]))
        bad = [c for c in r["corridors"] if not c["ok"]]
        for c in bad:
            print("   走廊受阻 → %s：%s" % (c["to"], c["blocked_by"]))
        if r["overhead"]:
            print("   头顶悬浮：%s" % [o["id"] for o in r["overhead"]])

    total_p0 = sum(1 for r in results for f in r["findings"] if f["severity"] == "P0")
    total_p1 = sum(1 for r in results for f in r["findings"] if f["severity"] == "P1")
    print()
    print("[summary] P0=%d  P1=%d  头顶悬浮件=%d  走廊受阻=%d"
          % (total_p0, total_p1,
             sum(r["counts"]["overhead"] for r in results),
             sum(1 for r in results for c in r["corridors"] if not c["ok"])))
    print("[out] " + dest)

    if md_path:
        write_md(out, md_path)


def write_md(out, path):
    L = []
    A = L.append
    A("## 1. 空间安全区分析（自动生成，数据源见文末）\n")
    A("**运行时口径**：`WALK_RADIUS=7.0m`（角色可行走盘半径）、`PLAYER_HEIGHT=1.7m`、"
      "`PLAYER_RADIUS=0.34m`；道具尺寸取 `_checks_island_*.json` 的 `world_size`；"
      "到达点取 `interaction_anchors.json` 的 `anc_*_arrive`；传送出口取 `staff_path.exit.pos`。\n")
    A("**判定规则**：")
    A("- `blocks_walk`：道具底面 z₀ < 1.7m（人会撞上）")
    A("- `overhead`：道具底面 z₀ ≥ 1.7m（头顶悬浮，挡视线/构成虚假可供性，但不挡路）")
    A("- P0：到达点或传送出口落在 `blocks_walk` 件的 footprint 内（玩家站不进去）")
    A("- P1：某个交互锚点落在 `blocks_walk` 件内")
    A("- 走廊受阻：到达点→目标连线与某 `blocks_walk` 件的净距 < `PLAYER_RADIUS+0.30m`\n")

    A("### 1.1 总览\n")
    A("| 岛 | walk_r | 到达点 | 传送出口 | 道具数 | 挡路件 | 头顶悬浮 | 背景件 | P0 | P1 | 走廊受阻 |")
    A("|---|---|---|---|---|---|---|---|---|---|---|")
    for r in out["islands"]:
        c = r["counts"]
        p0 = sum(1 for f in r["findings"] if f["severity"] == "P0")
        p1 = sum(1 for f in r["findings"] if f["severity"] == "P1")
        bad = sum(1 for x in r["corridors"] if not x["ok"])
        ex = "`%s`" % r["exit_xy"] if r["exit_xy"] else "—"
        A("| %s %s | %.1f | `%s` | %s | %d | **%d** | %d | %d | **%d** | %d | **%d** |"
          % (r["letter"].upper(), r["island"], r["walk_radius"], r["arrive_xy"], ex,
             c["props"], c["blocks_walk"], c["overhead"], c["background"], p0, p1, bad))
    A("")

    A("### 1.2 关键点位冲突（P0/P1）\n")
    any_f = False
    for r in out["islands"]:
        for f in r["findings"]:
            any_f = True
            A("- **%s %s** → `%s`（%s）" % (r["letter"].upper(), r["island"], f["type"], f["severity"]))
            A("  - %s" % f["detail"])
    if not any_f:
        A("- 无。")
    A("")

    A("### 1.3 走廊净距（到达点 → 出口 / 各交互锚点）\n")
    for r in out["islands"]:
        A("**%s %s**" % (r["letter"].upper(), r["island"]))
        A("")
        A("| 目标 | 目标坐标 | 净距判定 | 阻挡件（净距 m） |")
        A("|---|---|---|---|")
        for c in r["corridors"]:
            bl = "、".join("`%s`(%.2f)" % (b["prop"], b["clearance"]) for b in c["blocked_by"]) or "—"
            A("| `%s` | `%s` | %s | %s |" % (c["to"], c["target_xy"], "PASS" if c["ok"] else "**受阻**", bl))
        A("")

    A("### 1.4 头顶悬浮几何（需清除/可保留判定）\n")
    for r in out["islands"]:
        if not r["overhead"]:
            A("- %s：无" % r["letter"].upper())
            continue
        A("**%s %s**" % (r["letter"].upper(), r["island"]))
        for o in r["overhead"]:
            A("- `%s` z=[%.2f, %.2f] pos=%s" % (o["id"], o["z_band"][0], o["z_band"][1], o["pos"]))
        A("")
    with open(path, "w", encoding="utf-8") as f:
        f.write("\n".join(L) + "\n")
    print("[md] " + path)


if __name__ == "__main__":
    main()
