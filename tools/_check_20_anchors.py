"""Phase 6 终检 v2：按 anchor_wiring.json 真实结构（islands 分组）核对 20 锚点。只读。"""
import json
import os
import re

ROOT = r"D:\Users\pyz86\Desktop\AI产品\无事发生"
SCENES = os.path.join(ROOT, "adventure", "island_scenes.js")
WIRING = os.path.join(ROOT, "models", "scenes", "layout", "anchor_wiring.json")


def main() -> None:
    src = open(SCENES, encoding="utf-8").read()
    doc = json.load(open(WIRING, encoding="utf-8"))

    # 1. 代码里注册的 id（register 的 id 字面量）
    reg_ids = set(re.findall(r"id:\s*'([a-z0-9_]+)'", src))
    reg_ids |= set(re.findall(r'id:\s*"([a-z0-9_]+)"', src))

    # 2. 动态触发器模板：'trig_isl_' + key + '_arrive'
    trig_dynamic = "trig_isl_" in src and "_arrive" in src

    # 3. 遍历 islands 分组
    total = wired = 0
    missing = []
    print(f"{'锚点':26s} {'岛':22s} {'kind':10s} 结果")
    print("-" * 72)
    for isl in doc.get("islands", []):
        isl_id = isl.get("id") or isl.get("island") or "?"
        for a in isl.get("anchors", isl.get("items", [])):
            aid = a.get("anchor_id") or a.get("id")
            kind = a.get("kind") or (a.get("wiring") or {}).get("kind") or "?"
            total += 1
            if str(aid).endswith("_arrive") or kind == "trigger":
                if trig_dynamic:
                    wired += 1
                    print(f"{aid:26s} {isl_id:22s} {str(kind):10s} OK (动态 trigId 模板)")
                else:
                    missing.append(aid)
                    print(f"{aid:26s} {isl_id:22s} {str(kind):10s} MISS (无触发器模板)")
            else:
                if aid in reg_ids:
                    wired += 1
                    print(f"{aid:26s} {isl_id:22s} {str(kind):10s} OK")
                else:
                    missing.append(aid)
                    print(f"{aid:26s} {isl_id:22s} {str(kind):10s} MISS")

    print("-" * 72)
    print(f"合计 {total} 条：接线 {wired}、缺失 {len(missing)}")
    if missing:
        print("缺失：", missing)


if __name__ == "__main__":
    main()
