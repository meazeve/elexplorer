"""调用 Aholo World（3DGS）脚本的安全包装器。
避开 PowerShell/CMD 对 JSON 引号的破坏：由 Python 直接构造单行 JSON 并传参。

用法：
  python tools/aholo_world.py list
  python tools/aholo_world.py gen "<prompt>" <图片URL> [更多URL...]
  python tools/aholo_world.py poll <worldId>
"""
import json
import subprocess
import sys

SCRIPT = r"C:/Users/pyz86/.workbuddy/skills/aholo-3dgs-reconstruction/aholo_reconstruct.py"


def run(payload: dict) -> int:
    line = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    print("[cmd] action =", payload.get("action"))
    p = subprocess.run(
        [sys.executable, "-u", SCRIPT, line],
        capture_output=True, text=True, encoding="utf-8", errors="replace",
    )
    out = (p.stdout or "").strip()
    err = (p.stderr or "").strip()
    if out:
        print(out[-4000:])
    if err:
        print("[stderr]", err[-2000:])
    return p.returncode


def main() -> int:
    if len(sys.argv) < 2:
        print(__doc__)
        return 2
    cmd = sys.argv[1]

    if cmd == "list":
        return run({"action": "list", "pageNum": 0, "pageSize": 10})

    if cmd == "gen":
        # python tools/aholo_world.py gen "<prompt>" <本地图片路径或URL> [...]
        if len(sys.argv) < 4:
            print('用法: python tools/aholo_world.py gen "<prompt>" <图片路径或URL> [...]')
            return 2
        prompt = sys.argv[2]
        paths = sys.argv[3:]
        return run({
            "action": "create-generation",
            "prompt": prompt,
            "imagePaths": paths,
            "projectName": "Elexplorer-草模",
        })

    if cmd == "recon":
        if len(sys.argv) < 3:
            print("用法: python tools/aholo_world.py recon <图片URL> [...]")
            return 2
        urls = sys.argv[2:]
        return run({
            "action": "create",
            "workflow": "reconstruction",
            "imagePaths": urls,
            "scene": "space",
            "taskQuality": "high",
        })

    if cmd == "poll":
        wid = sys.argv[2]
        return run({"action": "poll", "worldId": wid, "intervalSeconds": 20, "timeoutSeconds": 1800})

    if cmd == "status":
        wid = sys.argv[2]
        return run({"action": "status", "worldId": wid})

    print("未知子命令:", cmd)
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
