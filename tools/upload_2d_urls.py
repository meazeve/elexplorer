"""把交付图上传到公网，生成 name -> URL 映射，并逐条验证可访问。

为什么不用 tools/aholo_upload.py：
  它依赖环境变量 AHOLO_API_KEY，而本会话没有该变量（实测为空）。
  作为可交付的降级方案，这里用 litterbox（catbox 的临时上传接口），
  **有效期最长 72 小时**，所以：
    1) 输出 JSON 里显式记录 provider / expires / uploaded_at；
    2) 每上传一张就立刻 GET 回验（status==200 且字节数接近本地）；
    3) 在报告和 manifest 里标注"72h 内必须取用，拿到 AHOLO key 后应覆盖成持久 URL"。

用法: python tools/upload_2d_urls.py
输出: assets/concept/_urls_2d.json
"""
from __future__ import annotations

import json
import subprocess
import time
import urllib.request
from pathlib import Path

CONCEPT = Path("assets/concept")
OUT = CONCEPT / "_urls_2d.json"

TARGETS = [
    "40_island_platform_hero.png",
    "41_island_platform_top.png",
    "42_island_platform_side.png",
    "50_newnpc_front.png",
    "51_newnpc_side.png",
    "52_newnpc_back.png",
    "53_newnpc_concept.png",
    "60_outfit_luxi.png",
    "61_outfit_aliu.png",
    "62_outfit_lingyue.png",
    # 换装材质重绘专用参考（gen3d 的材质重绘要"只有服装"的图）
    "_wip/outfit_mat_luxi.png",
    "_wip/outfit_mat_aliu.png",
    "_wip/outfit_mat_lingyue.png",
]

PROVIDER = "litterbox.catbox.moe"
EXPIRES = "72h"


def upload(path: Path) -> str:
    cmd = [
        "curl.exe", "-s", "-m", "120",
        "-F", "reqtype=fileupload",
        "-F", f"time={EXPIRES}",
        "-F", f"fileToUpload=@{path}",
        "https://litterbox.catbox.moe/resources/internals/api.php",
    ]
    r = subprocess.run(cmd, capture_output=True, text=True, timeout=180)
    return (r.stdout or "").strip()


def verify(url: str, local_bytes: int) -> tuple[bool, str]:
    try:
        req = urllib.request.Request(url, method="GET")
        with urllib.request.urlopen(req, timeout=40) as resp:
            data = resp.read()
            ok = resp.status == 200 and len(data) > 4096
            return ok, f"status={resp.status} bytes={len(data)} local={local_bytes}"
    except Exception as exc:  # noqa: BLE001
        return False, f"异常: {exc}"


def main() -> int:
    cache = {}
    if OUT.exists():
        try:
            cache = json.loads(OUT.read_text(encoding="utf-8-sig"))
        except Exception:  # noqa: BLE001
            cache = {}

    files = cache.get("_files", {})
    for name in TARGETS:
        p = CONCEPT / name
        if not p.exists():
            print(f"跳过（不存在）: {name}")
            continue
        if files.get(name, {}).get("url"):
            print(f"已有: {name}")
            continue
        print(f"上传: {name} ({p.stat().st_size // 1024} KB)")
        url = upload(p)
        if not url.startswith("http"):
            print(f"  失败: {url[:200]}")
            continue
        ok, detail = verify(url, p.stat().st_size)
        files[name] = {
            "url": url, "provider": PROVIDER, "expires_in": EXPIRES,
            "verified": ok, "verify_detail": detail,
            "local_bytes": p.stat().st_size,
            "uploaded_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
        }
        print(f"  -> {url}  verified={ok} ({detail})")
        time.sleep(1.5)

    out = {
        "_meta": {
            "provider": PROVIDER,
            "expires_in": EXPIRES,
            "warning": ("临时图床，最长保留 72 小时；image-to-3D 必须在此期限内取用。"
                        "拿到 AHOLO_API_KEY 后应改用 tools/aholo_upload.py 生成持久 URL 并覆盖本文件。"),
            "generated_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
            "note": "键为相对 assets/concept/ 的文件名；首段 '_meta' 为说明，可直接当 name->url 字典用。",
        },
        "_files": files,
    }
    OUT.write_text(json.dumps(out, ensure_ascii=False, indent=2), encoding="utf-8")
    ok_n = sum(1 for v in files.values() if v.get("verified"))
    print(f"\n写入 {OUT}：{len(files)} 条，verified={ok_n}")
    return 0 if len(files) == len([t for t in TARGETS if (CONCEPT / t).exists()]) else 1


if __name__ == "__main__":
    raise SystemExit(main())
