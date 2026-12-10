"""把指定的本地图片上传到 Aholo 资产服务换取公网 URL（只传点名的文件）。

与 tools/aholo_upload.py 的区别：只传点名文件、不扫目录；并且**按文件指纹校验缓存**
—— 同名文件内容变了（比如 art2d 重新导出）会自动重传，不会像旧版那样命中文件名
缓存把旧 URL 又发一遍（本轮踩过：npc4_v2 拿到的还是旧图 URL）。

缓存格式（tools/concept_urls.json）：
  "文件名.png": "https://..."
  "文件名.png#sha1": "<前16位>"
  "文件名.png#bytes": 123456

用法：
  python tools/gen3d_upload.py a.png [b.png ...] [--force]
  --force  忽略缓存强制重传
"""
import hashlib
import json
import os
import sys
import time
from pathlib import Path

sys.path.insert(0, "C:/Users/pyz86/.workbuddy/skills/aholo-3dgs-reconstruction")
from aholo_reconstruct import AholoClient  # noqa: E402

PROJ = Path(r"D:\Users\pyz86\Desktop\AI产品\无事发生")
CACHE = PROJ / "tools" / "concept_urls.json"


def load() -> dict:
    if CACHE.exists():
        try:
            return json.loads(CACHE.read_text(encoding="utf-8"))
        except Exception:
            return {}
    return {}


def fingerprint(p: Path) -> str:
    h = hashlib.sha1()
    with p.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()[:16]


def main() -> int:
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    force = "--force" in sys.argv
    if not args:
        print(__doc__)
        return 2
    key = os.environ.get("AHOLO_API_KEY", "").strip()
    if not key:
        print("缺少 AHOLO_API_KEY")
        return 2

    cache = load()
    client = None
    for arg in args:
        p = Path(arg).resolve()
        if not p.exists():
            print(f"跳过（不存在）: {p}")
            continue
        name = p.name
        sha = fingerprint(p)
        cached_url = cache.get(name)
        cached_sha = cache.get(name + "#sha1")
        if cached_url and not force:
            if cached_sha == sha:
                print(f"命中缓存（内容一致） {name} -> {cached_url}")
                continue
            print(f"内容已变（缓存 {cached_sha} → 现在 {sha}），重传 {name}")
        elif cached_url and force:
            print(f"--force，重传 {name}")

        if client is None:
            client = AholoClient(key)
        print(f"上传 {name} ({p.stat().st_size // 1024} KB)")
        try:
            res = client.upload_file(str(p))
        except Exception as exc:  # noqa: BLE001
            print(f"  异常: {exc}")
            continue
        url = res.get("url") if isinstance(res, dict) else (res if isinstance(res, str) else None)
        if not url:
            print(f"  失败: {res}")
            continue
        cache[name] = url
        cache[name + "#sha1"] = sha
        cache[name + "#bytes"] = p.stat().st_size
        CACHE.write_text(json.dumps(cache, ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"  -> {url}")
        time.sleep(1.2)

    print(f"\n缓存 {len([k for k in cache if not k.endswith(('#sha1', '#bytes'))])} 条 -> {CACHE}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
