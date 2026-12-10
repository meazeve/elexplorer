"""打印 anchor_wiring.json 里 A 岛 5 条的完整字段（只读）。"""
import json
import os

P = os.path.join(r"D:\Users\pyz86\Desktop\AI产品\无事发生",
                 "models", "scenes", "layout", "anchor_wiring.json")


def main() -> None:
    with open(P, encoding="utf-8") as f:
        doc = json.load(f)
    items = doc if isinstance(doc, list) else doc.get("anchors", [])
    for a in items:
        aid = a.get("anchor_id") or a.get("id") or ""
        if aid.startswith("anc_a_"):
            print(json.dumps(a, ensure_ascii=False, indent=1))
            print("---")


if __name__ == "__main__":
    main()
