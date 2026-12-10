"""用 AHOLO 资产服务把 2D 交付图换成**持久**公网 URL，产出 assets/concept/_urls_2d.json。

为什么不用 tools/aholo_upload.py：
  那个脚本按**目录**扫描 assets/concept，会把 01~31 号既有资产也一起传一遍。
  这里只传本次交付的 13 张，并且逐条 GET 回验。

Key 读取（重要）：AHOLO_API_KEY 存在 **Windows 用户级环境变量**，
DSH 进程没继承，所以必须从注册表用户作用域读：
  [Environment]::GetEnvironmentVariable('AHOLO_API_KEY','User')
本脚本自己在 Python 侧也做这个兜底（winreg），不依赖调用方先设好 $env:。

用法: python tools/upload_2d_aholo.py
输出: assets/concept/_urls_2d.json
"""
from __future__ import annotations

import json
import os
import sys
import time
import urllib.request
from pathlib import Path

sys.path.insert(0, "C:/Users/pyz86/.workbuddy/skills/aholo-3dgs-reconstruction")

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
    "54_newnpc_rigpose.png",
    "_wip/outfit_mat_luxi.png",
    "_wip/outfit_mat_aliu.png",
    "_wip/outfit_mat_lingyue.png",
]


def read_user_env(name: str) -> str:
    """先看进程环境，再从 HKCU 用户作用域补读。"""
    v = os.environ.get(name, "").strip()
    if v:
        return v
    try:
        import winreg
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, "Environment") as k:
            val, _ = winreg.QueryValueEx(k, name)
            return str(val).strip()
    except Exception:  # noqa: BLE001
        return ""


def sha1_file(p: Path) -> str:
    import hashlib
    h = hashlib.sha1()
    with p.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def verify(url: str, local_sha1: str) -> tuple[bool, str]:
    """**内容级**校验：下载回来算 SHA1 与本地比对。

    教训：早先版本只校验 "HTTP 200 + 字节数"，于是 3 张 outfit_mat_* 在更新了本地文件、
    但 _urls_2d.json 仍指向旧 URL 的情况下被判为 verified=True——
    而字节数"恰好"因为旧图也存在而看起来合理，实际内容已经是旧图。
    字节数相同 ≠ 内容相同（尤其同尺寸同压缩率的重导出），必须比哈希。
    """
    import hashlib
    try:
        req = urllib.request.Request(url, method="GET")
        with urllib.request.urlopen(req, timeout=60) as resp:
            data = resp.read()
            remote = hashlib.sha1(data).hexdigest()
            ok = resp.status == 200 and remote == local_sha1
            return ok, f"http={resp.status} bytes={len(data)} sha1={remote[:12]}" + \
                       ("" if ok else f" != local {local_sha1[:12]}")
    except Exception as exc:  # noqa: BLE001
        return False, f"异常: {exc}"


def main() -> int:
    key = read_user_env("AHOLO_API_KEY")
    if not key:
        print("读不到 AHOLO_API_KEY（进程环境和 HKCU 都没有），请交给 Lead 代跑")
        return 2
    print(f"AHOLO_API_KEY 已读到（长度 {len(key)}，不打印内容）")

    from aholo_reconstruct import AholoClient  # noqa: E402

    client = AholoClient(key)

    files = {}
    if OUT.exists():
        try:
            prev = json.loads(OUT.read_text(encoding="utf-8-sig"))
            if isinstance(prev.get("_files"), dict):
                files = prev["_files"]
        except Exception:  # noqa: BLE001
            files = {}

    # 只信任 provider=aholo3d 的缓存；litterbox 那批临时 URL 一律丢弃重传
    stale = [k for k, v in files.items() if v.get("provider") != "aholo3d"]
    for k in stale:
        del files[k]
    if stale:
        print(f"丢弃 {len(stale)} 条非 aholo3d 的旧缓存（临时图床 URL 不作交付）")

    for name in TARGETS:
        p = CONCEPT / name
        if not p.exists():
            print(f"SKIP 不存在: {name}")
            continue
        local_sha = sha1_file(p)
        cached = files.get(name) or {}
        # 只有 provider 正确 **且 缓存里记录的 SHA1 与当前本地文件一致** 才可跳过。
        # 这样"本地图改过但 URL 没换"的情况会被识别出来强制重传。
        if (cached.get("url") and cached.get("provider") == "aholo3d"
                and cached.get("sha1") == local_sha):
            # 仍然做一次内容级回验，防止远端被替换
            ok, detail = verify(cached["url"], local_sha)
            if ok:
                print(f"已有(aholo, sha1 命中): {name}")
                files[name]["verified"] = True
                files[name]["verify_detail"] = detail
                continue
            print(f"缓存 URL 内容不符，重传: {name} ({detail})")
        elif cached.get("url"):
            print(f"本地内容已变（sha1 {cached.get('sha1','?')[:8]} -> {local_sha[:8]}），重传: {name}")

        print(f"上传: {name} ({p.stat().st_size // 1024} KB)")
        try:
            up = client.upload_file(str(p))
        except Exception as exc:  # noqa: BLE001
            print(f"  异常: {exc}")
            continue
        url = None
        if isinstance(up, dict):
            url = up.get("url")
            if not url:
                print(f"  失败: {str(up.get('error') or up)[:200]}")
                continue
        elif isinstance(up, str):
            url = up
        if not url:
            print(f"  失败（无 url）: {str(up)[:200]}")
            continue
        ok, detail = verify(url, local_sha)
        files[name] = {
            "url": url, "provider": "aholo3d", "persistent": True,
            "sha1": local_sha,
            "verified": ok, "verify_detail": detail,
            "local_bytes": p.stat().st_size,
            "uploaded_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
        }
        print(f"  -> {url}  verified={ok} ({detail})")
        time.sleep(1.0)

    all_ok = bool(files) and all(v.get("verified") for v in files.values())
    out = {
        "_meta": {
            "provider": "aholo3d (holo-cos.aholo3d.cn)",
            "persistent": True,
            "generated_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
            "note": ("键为相对 assets/concept/ 的文件名。每条 URL 均做了**内容级**校验："
                     "下载远端文件算 SHA1，与本地文件 SHA1 逐字节一致才算 verified=true。"),
            "all_verified": all_ok,
            "all_verified_meaning": (
                "true 仅表示：本次运行中对**每一条** URL 都执行了 SHA1 内容比对且全部一致，"
                "且无缺失条目。它不代表图片内容质量合格，也不替代 qa/check_urls.py 的独立复核。"
            ),
            "verify_method": ("下载 + SHA1 比对（本地 vs 远端）。"
                              "不再使用『HTTP 200 + 字节数相同』作为通过标准——"
                              "字节数相同不等于内容相同，曾因此漏判 3 张 outfit_mat_*。"),
            "verified_at": time.strftime("%Y-%m-%dT%H:%M:%S%z") if all_ok else "",
        },
        "_files": files,
    }
    OUT.write_text(json.dumps(out, ensure_ascii=False, indent=2), encoding="utf-8")
    ok_n = sum(1 for v in files.values() if v.get("verified"))
    print(f"\n写入 {OUT}：{len(files)} 条，verified={ok_n}")
    return 0 if ok_n == len(files) and files else 1


if __name__ == "__main__":
    raise SystemExit(main())
