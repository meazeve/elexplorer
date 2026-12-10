"""把本地概念原画上传到 Aholo 资产服务，换取公网可访问 URL。
用法：python tools/upload_concepts.py
输出：tools/concept_urls.json（name -> url）
注意：只从环境变量读 AHOLO_API_KEY，绝不打印 key。
"""
import json
import os
import sys
from pathlib import Path

sys.path.insert(0, "C:/Users/pyz86/.workbuddy/skills/aholo-3dgs-reconstruction")
from aholo_reconstruct import AholoClient  # noqa: E402

PROJ = Path(r"D:\Users\pyz86\Desktop\AI产品\无事发生")
CONCEPT = PROJ / "assets" / "concept"
OUT = PROJ / "tools" / "concept_urls.json"

TARGETS = [
    "01_luxi_stage_triview.png",
    "03_aliu_triview.png",
    "04_lingyue_triview.png",
    "06_nameless_singer_triview.png",
    "22_puzzle_items_6.png",
    "14_first_stage_finale.png",
]


def main() -> int:
    key = os.environ.get("AHOLO_API_KEY", "").strip()
    if not key:
        print("缺少 AHOLO_API_KEY 环境变量")
        return 2
    client = AholoClient(key)

    result = {}
    if OUT.exists():
        try:
            result = json.loads(OUT.read_text(encoding="utf-8"))
        except Exception:
            result = {}

    for name in TARGETS:
        path = CONCEPT / name
        if not path.exists():
            print(f"跳过（不存在）: {name}")
            continue
        if result.get(name):
            print(f"已有 URL，跳过上传: {name}")
            continue
        print(f"上传中: {name} ({path.stat().st_size // 1024} KB)")
        try:
            up = client.upload_file(str(path))
        except Exception as exc:  # noqa: BLE001
            print(f"  异常: {exc}")
            continue
        if not up.get("success"):
            print(f"  失败: {up.get('error')}")
            continue
        result[name] = up.get("url")
        print(f"  成功 -> {up.get('url')}")

    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"\n已写入 {OUT}（{len(result)} 条）")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
