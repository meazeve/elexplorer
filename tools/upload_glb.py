"""把 GLB 模型上传到 Aholo 资产服务，换取公网 HTTPS URL（供 auto-rig 使用）。

用法：
  python tools/upload_glb.py models/opening/luxi.glb [更多文件...]
  或
  python tools/upload_glb.py --dir models/opening

结果写入 tools/glb_urls.json（增量，已有条目跳过）。
"""
import json
import os
import sys
import time
from pathlib import Path

sys.path.insert(0, "C:/Users/pyz86/.workbuddy/skills/aholo-3dgs-reconstruction")
from aholo_reconstruct import AholoClient  # noqa: E402

PROJ = Path(r"D:\Users\pyz86\Desktop\AI产品\无事发生")
CACHE = PROJ / "tools" / "glb_urls.json"


def load_cache() -> dict:
    if CACHE.exists():
        try:
            return json.loads(CACHE.read_text(encoding="utf-8"))
        except Exception:
            return {}
    return {}


def save_cache(cache: dict) -> None:
    CACHE.parent.mkdir(parents=True, exist_ok=True)
    CACHE.write_text(json.dumps(cache, ensure_ascii=False, indent=2), encoding="utf-8")


def main() -> int:
    if len(sys.argv) < 2:
        print(__doc__)
        return 2

    key = os.environ.get("AHOLO_API_KEY", "").strip()
    if not key:
        print("缺少 AHOLO_API_KEY")
        return 2

    targets = []
    if sys.argv[1] == "--dir":
        d = Path(sys.argv[2]).resolve()
        targets = sorted(p for p in d.iterdir() if p.suffix.lower() == ".glb")
    else:
        targets = [Path(a).resolve() for a in sys.argv[1:]]

    client = AholoClient(key)
    cache = load_cache()
    ok = 0

    for p in targets:
        if not p.exists():
            print(f"跳过（不存在）: {p}")
            continue
        rel = str(p.relative_to(PROJ)) if str(p).startswith(str(PROJ)) else p.name
        if cache.get(rel):
            print(f"跳过（已有 URL）: {rel}")
            ok += 1
            continue
        print(f"上传: {rel} ({p.stat().st_size / 1024 / 1024:.2f} MB)")
        url = None
        try:
            res = client.upload_file(str(p))
            # upload_file 返回 dict（含 url / success），个别版本直接返回字符串
            if isinstance(res, dict):
                if res.get("success") and res.get("url"):
                    url = res["url"]
                else:
                    print(f"  ❌ 上传失败: {res.get('error')}")
            elif isinstance(res, str) and res.startswith("http"):
                url = res
            else:
                print(f"  ❌ 未知返回: {type(res)} {str(res)[:120]}")
        except Exception as exc:  # noqa: BLE001
            print(f"  ❌ 异常: {exc}")
            continue
        if not url:
            continue
        cache[rel] = url
        save_cache(cache)
        print(f"  ✅ {url}")
        ok += 1
        time.sleep(1.2)      # 上传 token 是一次性的，间隔一下避免复用冲突

    print(f"\n完成 {ok}/{len(targets)}，缓存共 {len(cache)} 条 → {CACHE}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
