"""通用：把某个目录下的图片批量上传到 Aholo 资产服务，换取公网 URL。
用法：python tools/aholo_upload.py <目录> <输出json>
已有条目会跳过（增量上传，不重复消耗）。
"""
import json
import os
import sys
from pathlib import Path

sys.path.insert(0, "C:/Users/pyz86/.workbuddy/skills/aholo-3dgs-reconstruction")
from aholo_reconstruct import AholoClient  # noqa: E402


def main() -> int:
    if len(sys.argv) < 3:
        print(__doc__)
        return 2
    src = Path(sys.argv[1]).resolve()
    out = Path(sys.argv[2]).resolve()

    key = os.environ.get("AHOLO_API_KEY", "").strip()
    if not key:
        print("缺少 AHOLO_API_KEY")
        return 2
    if not src.is_dir():
        print(f"不是目录: {src}")
        return 2

    cache = {}
    if out.exists():
        try:
            cache = json.loads(out.read_text(encoding="utf-8"))
        except Exception:
            cache = {}

    client = AholoClient(key)
    files = sorted([p for p in src.iterdir() if p.suffix.lower() in (".png", ".jpg", ".jpeg")])
    print(f"目录 {src} 共 {len(files)} 张")

    for p in files:
        name = p.name
        if cache.get(name):
            print(f"跳过（已有）: {name}")
            continue
        print(f"上传: {name} ({p.stat().st_size // 1024} KB)")
        try:
            up = client.upload_file(str(p))
        except Exception as exc:  # noqa: BLE001
            print(f"  异常: {exc}")
            continue
        if not up.get("success"):
            print(f"  失败: {up.get('error')}")
            continue
        cache[name] = up.get("url")
        print(f"  -> {up.get('url')}")

    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(cache, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"\n写入 {out}（{len(cache)} 条）")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
