"""按 taskId 拉取 Lux3D 已完成任务的 GLB。
用法：python tools/lux3d_fetch.py <taskId> <输出glb路径> [--wait 秒]
- 轮询 query 直到终态（3=成功 / 4=失败）
- 成功则下载 outputs 里的 .glb（找不到就退回 result.zip 并解出 glb）
不打印 API key。
"""
import io
import json
import os
import subprocess
import sys
import time
import zipfile
from pathlib import Path

import requests

CLI = r"C:/Users/pyz86/.workbuddy/skills/lux3d-cn/lux3d_client.py"


def query(task_id: str) -> dict:
    out = subprocess.run(
        [sys.executable, "-u", CLI, "query", str(task_id)],
        capture_output=True, text=True, encoding="utf-8", errors="replace",
    )
    txt = (out.stdout or "").strip()
    if not txt:
        return {"status": -1, "raw": (out.stderr or "").strip()}
    try:
        return json.loads(txt)
    except Exception:
        return {"status": -1, "raw": txt}


def pick_urls(outputs) -> tuple:
    """返回 (glb_url, zip_url)"""
    glb = zipu = None
    for item in outputs or []:
        if not isinstance(item, dict):
            continue
        c = item.get("content") or ""
        if c.lower().endswith(".glb"):
            glb = c
        elif ".zip" in c.lower():
            zipu = c
    return glb, zipu


def main() -> int:
    if len(sys.argv) < 3:
        print(__doc__)
        return 2
    task_id = sys.argv[1]
    dest = Path(sys.argv[2]).resolve()
    wait = 0
    if "--wait" in sys.argv:
        wait = int(sys.argv[sys.argv.index("--wait") + 1])

    deadline = time.time() + wait
    while True:
        info = query(task_id)
        status = info.get("status")
        print(f"[{task_id}] status={status}")
        if status == 3:
            break
        if status == 4:
            print(f"任务失败: {json.dumps(info, ensure_ascii=False)}")
            return 1
        if status == -1:
            print(f"查询异常: {info.get('raw')}")
        if time.time() >= deadline:
            print("等待超时")
            return 3
        time.sleep(20)

    glb_url, zip_url = pick_urls(info.get("outputs"))
    dest.parent.mkdir(parents=True, exist_ok=True)

    if glb_url:
        print(f"下载 GLB: {glb_url[:80]}...")
        r = requests.get(glb_url, timeout=600)
        r.raise_for_status()
        dest.write_bytes(r.content)
        print(f"已保存 {dest}  {dest.stat().st_size // 1024} KB")
        return 0

    if zip_url:
        print("无直接 GLB，下载 zip 并解包...")
        r = requests.get(zip_url, timeout=900)
        r.raise_for_status()
        with zipfile.ZipFile(io.BytesIO(r.content)) as zf:
            names = [n for n in zf.namelist() if n.lower().endswith(".glb")]
            if not names:
                print(f"zip 内无 glb：{zf.namelist()[:10]}")
                return 1
            names.sort(key=len)
            data = zf.read(names[0])
        dest.write_bytes(data)
        print(f"已保存 {dest}  {dest.stat().st_size // 1024} KB（来自 {names[0]}）")
        return 0

    print("任务无可用输出")
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
