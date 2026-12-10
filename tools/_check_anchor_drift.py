"""核对 anchors 表与最新 layout 的一致性（正确口径：binds.component / binds.component_offset）。

- 比较时使用完整实例 id（含 #N），避免多实例互相覆盖。
- pos 语义：[x, yaw? , ...] 不猜测，直接按 art2d 的公式 pos == prop.pos + offset 校验。
"""
import glob
import json
import os

ROOT = r"D:\Users\pyz86\Desktop\AI产品\无事发生"
LAYOUT_DIR = os.path.join(ROOT, "models", "scenes", "layout")
ANCHOR = os.path.join(LAYOUT_DIR, "interaction_anchors.json")


def main() -> None:
    props = {}
    for p in sorted(glob.glob(os.path.join(LAYOUT_DIR, "island_*.json"))):
        with open(p, encoding="utf-8") as f:
            d = json.load(f)
        island = os.path.basename(p).replace(".json", "")
        for idx, x in enumerate(d.get("props", [])):
            iid = x.get("id") or f"#{idx}"
            props[(island, iid)] = x.get("pos")

    with open(ANCHOR, encoding="utf-8") as f:
        doc = json.load(f)
    items = doc.get("anchors") if isinstance(doc, dict) else doc

    total = miss = drift = wpbad = 0
    for a in items:
        total += 1
        b = a.get("binds") or {}
        comp = b.get("component")
        off = b.get("component_offset")
        pos = a.get("pos") or []
        island = a.get("island")
        if not (comp and off and len(pos) >= 2):
            continue
        key = (island, comp)
        if key not in props:
            print(f"[MISS] {a.get('id')}: component {comp} 不在 {island} 的 props 里")
            miss += 1
            continue
        pp = props[key]
        # 已验证的公式（art2d 表）：
        #   pos[0] = prop[0] + off[0]
        #   pos[1] = prop[1] + off[1]
        #   pos[2] = off[2]            # 离地高度，不是水平偏移
        exp_x = pp[0] + off[0]
        exp_z = pp[1] + off[1]
        dx, dz = abs(pos[0] - exp_x), abs(pos[1] - exp_z)
        if dx > 0.011 or dz > 0.011:
            print(f"[DRIFT] {a.get('id'):24s} comp={comp:22s} prop={pp} off={off} "
                  f"pos={pos[:2]} 期望=({exp_x:.2f},{exp_z:.2f}) 偏差=({dx:.3f},{dz:.3f})")
            drift += 1
        wp = a.get("world_pos")
        if wp and (abs(wp[0] - pos[0]) > 1e-6 or abs(wp[1] - pos[2]) > 1e-6
                   or abs(abs(wp[2]) - abs(pos[1])) > 1e-6):
            print(f"[WP] {a.get('id')}: world_pos={wp} vs pos={pos}")
            wpbad += 1
    print(f"\n合计 {total} 条：缺失 {miss}、漂移 {drift}、world_pos 异常 {wpbad}")


if __name__ == "__main__":
    main()
