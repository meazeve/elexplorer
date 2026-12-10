"""检查四岛 layout 里占位件残留。只读。"""
import glob
import json
import os

ROOT = r"D:\Users\pyz86\Desktop\AI产品\无事发生"


def main() -> None:
    for p in sorted(glob.glob(os.path.join(ROOT, "models", "scenes", "layout", "island_*.json"))):
        with open(p, encoding="utf-8") as f:
            d = json.load(f)
        props = d.get("props", [])
        ph = [x.get("id") for x in props if x.get("placeholder")]
        print(f"{os.path.basename(p):28s} props={len(props):2d} placeholder={len(ph)} {ph[:8]}")


if __name__ == "__main__":
    main()
