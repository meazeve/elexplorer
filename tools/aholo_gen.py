# -*- coding: utf-8 -*-
"""aholo_gen.py —— Aholo/Lux3D 3D 生成的轻量客户端（纯标准库，不依赖 skill 的私有目录）

为什么另写一个：项目原来的 `tools/gen3d_run.py` / `tools/lux3d_fetch.py` 都 import
`C:/Users/pyz86/.workbuddy/skills/lux3d-cn/lux3d_client.py`（老目录，且依赖 requests）。
本工具只用标准库，base_url / key 全部来自环境变量，**永不打印 key**。

网关事实（2026-11-17 实测，api.aholo.cn）：
  - 鉴权：**裸 key 放 Authorization**（不加 Bearer）
  - 路径：/lux3d/v1/generate/{img-to-3d,text-to-3d}/task/create
          /lux3d/v1/generate/task/get?taskid=N
          /lux3d/v1/generate/task/list?page=&pageSize=
  - 信封：{"c":"0","m":"","d": <taskId 或 任务对象>}
  - 状态：0/1 进行中，3 成功，4 失败，6 别的

用法：
  python tools/aholo_gen.py text   <名字> <提示词> [--face-count 60000] [--style cyberpunk] [--size 4800]
  python tools/aholo_gen.py image  <名字> <图片公网URL> [--view URL ...] [--face-count 60000] [--size 4800]
  python tools/aholo_gen.py query  <taskId>
  python tools/aholo_gen.py fetch  <taskId> <输出.glb> [--wait 900]
  python tools/aholo_gen.py list   [--page 1] [--size 50]
  python tools/aholo_gen.py tasks              # 看本地台账
  python tools/aholo_gen.py splits <名字> <提示词A> <提示词B> ...   # 一键拆件提交（每个一件）
  python tools/aholo_gen.py upload <本地图片路径>   # 走 skill 的 ous 上传换公网 URL

环境变量：
  AI3D_BASE_URL   例 https://api.aholo.cn
  AI3D_API_KEY    （必需，永不打印）
  LUX3D_RUNTIME_PY  装了 requests 的 python（upload 用），默认读 D:\\Users\\pyz86\\lux3d-runtime 下最新环境
"""
import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

PROJ = Path(__file__).resolve().parent.parent
LEDGER = PROJ / "tools" / "gen3d_tasks.json"


# ---------------------------------------------------------------- 配置
def conf():
    base = (os.environ.get("AI3D_BASE_URL") or "").strip().rstrip("/")
    key = (os.environ.get("AI3D_API_KEY") or "").strip()
    if not base or not key:
        cfgp = PROJ / "tools" / "ai3d.config.json"
        if cfgp.exists():
            try:
                c = json.loads(cfgp.read_text(encoding="utf-8"))
                base = base or (c.get("base_url") or "").strip().rstrip("/")
                key = key or (c.get("api_key") or "").strip()
            except Exception:
                pass
    if not base or not key:
        raise SystemExit("缺少 AI3D_BASE_URL / AI3D_API_KEY（或 tools/ai3d.config.json）")
    return base, key


def request(method, path, payload=None, timeout=60):
    base, key = conf()
    url = base + path
    data = json.dumps(payload, ensure_ascii=False).encode("utf-8") if payload is not None else None
    req = urllib.request.Request(
        url, data=data, method=method,
        headers={"Content-Type": "application/json", "Accept": "application/json",
                 "Authorization": key},   # 裸 key，无 Bearer
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status, json.loads(r.read().decode("utf-8", "replace"))
    except urllib.error.HTTPError as e:
        body = ""
        try:
            body = e.read().decode("utf-8", "replace")[:600]
        except Exception:
            pass
        return e.code, {"_raw": body}
    except Exception as e:  # noqa: BLE001
        return None, {"_error": "%s: %s" % (type(e).__name__, e)}


def envelope(res):
    """统一处理 {"c":"0","d":...}；返回 (ok, data, msg)。"""
    if not isinstance(res, dict):
        return False, None, "非 JSON 响应"
    if "_error" in res:
        return False, None, res["_error"]
    if "_raw" in res:
        return False, None, res["_raw"][:400]
    c = str(res.get("c", "0"))
    if c != "0":
        return False, None, "业务错误 c=%s m=%s" % (c, res.get("m"))
    return True, res.get("d"), res.get("m") or ""


# ---------------------------------------------------------------- 台账
def load_ledger():
    if LEDGER.exists():
        try:
            return json.loads(LEDGER.read_text(encoding="utf-8"))
        except Exception:
            return []
    return []


def save_ledger(items):
    LEDGER.parent.mkdir(parents=True, exist_ok=True)
    LEDGER.write_text(json.dumps(items, ensure_ascii=False, indent=2), encoding="utf-8")


def record(entry):
    items = [it for it in load_ledger() if it.get("name") != entry["name"]]
    items.append(entry)
    save_ledger(items)


# ---------------------------------------------------------------- 参数
def arg(name, default=None):
    return sys.argv[sys.argv.index(name) + 1] if name in sys.argv else default


def all_after(idx):
    return [a for a in sys.argv[idx] if not a.startswith("--")]


# ---------------------------------------------------------------- 命令
def cmd_text():
    name, prompt = sys.argv[2], sys.argv[3]
    payload = {"prompt": prompt, "version": "G1",
               "style": arg("--style", "cyberpunk"),
               "outputFormat": ["glb"]}
    if arg("--face-count"):
        payload["faceCount"] = int(arg("--face-count"))
    if arg("--size"):
        payload["customSize"] = float(arg("--size"))
    st, res = request("POST", "/lux3d/v1/generate/text-to-3d/task/create", payload)
    ok, task_id, msg = envelope(res)
    if not ok:
        print("提交失败 HTTP=%s %s" % (st, msg))
        return 1
    record({"name": name, "taskId": str(task_id), "kind": "text-to-3d",
            "createdAtMs": int(time.time() * 1000), "params": payload, "prompt": prompt})
    print("SUBMITTED taskId=%s name=%s (faceCount=%s size=%s)"
          % (task_id, name, payload.get("faceCount"), payload.get("customSize")))
    return 0


def cmd_image():
    name, img = sys.argv[2], sys.argv[3]
    views = []
    i = 4
    while i < len(sys.argv):
        if sys.argv[i] == "--view":
            views.append(sys.argv[i + 1]); i += 2
        else:
            i += 1
    payload = {"version": "G1", "outputFormat": ["glb"]}
    if views:
        payload["imgs"] = [img] + views
    else:
        payload["img"] = img
    if arg("--face-count"):
        payload["faceCount"] = int(arg("--face-count"))
    if arg("--size"):
        payload["customSize"] = float(arg("--size"))
    st, res = request("POST", "/lux3d/v1/generate/img-to-3d/task/create", payload)
    ok, task_id, msg = envelope(res)
    if not ok:
        print("提交失败 HTTP=%s %s" % (st, msg))
        return 1
    record({"name": name, "taskId": str(task_id), "kind": "image-to-3d",
            "createdAtMs": int(time.time() * 1000), "params": payload,
            **({"imgs": payload["imgs"]} if views else {"img": img})})
    print("SUBMITTED taskId=%s name=%s (views=%d faceCount=%s)"
          % (task_id, name, len(payload.get("imgs") or [1]), payload.get("faceCount")))
    return 0


def cmd_query():
    tid = sys.argv[2]
    st, res = request("GET", "/lux3d/v1/generate/task/get?taskid=" + urllib.parse.quote(tid))
    ok, data, msg = envelope(res)
    if not ok:
        print("查询失败 HTTP=%s %s" % (st, msg))
        return 1
    brief = {k: data.get(k) for k in ("taskId", "status", "taskType", "consumedCredits",
                                      "created", "lastModified") if k in data}
    print(json.dumps(brief, ensure_ascii=False))
    outs = data.get("outputs") or []
    for o in outs:
        if isinstance(o, dict):
            print("  output:", str(o.get("content"))[:160])
    if data.get("m"):
        print("  msg:", str(data.get("m"))[:200])
    return 0


def cmd_fetch():
    tid, dest = sys.argv[2], Path(sys.argv[3])
    wait = int(arg("--wait", "900"))
    deadline = time.time() + wait
    while True:
        st, res = request("GET", "/lux3d/v1/generate/task/get?taskid=" + urllib.parse.quote(tid))
        ok, data, msg = envelope(res)
        if not ok:
            print("查询失败: %s" % msg)
            return 1
        status = data.get("status")
        print("[%s] status=%s" % (tid, status), flush=True)
        if status == 3:
            break
        if status == 4:
            print("任务失败:", json.dumps(data, ensure_ascii=False)[:600])
            return 1
        if time.time() >= deadline:
            print("等待超时（%ss），任务仍在进行，可用 fetch 再拉" % wait)
            return 3
        time.sleep(20)
    urls = []
    for o in (data.get("outputs") or []):
        c = (o or {}).get("content") if isinstance(o, dict) else None
        if c and isinstance(c, str):
            urls.append(c)
    glb = next((u for u in urls if u.lower().split("?")[0].endswith(".glb")), None)
    zipu = next((u for u in urls if ".zip" in u.lower()), None)
    dest.parent.mkdir(parents=True, exist_ok=True)
    if glb:
        print("下载:", glb[:110])
        with urllib.request.urlopen(glb, timeout=900) as r:
            dest.write_bytes(r.read())
    elif zipu:
        import io
        import zipfile
        print("无直链 GLB，下 zip 解包:", zipu[:110])
        with urllib.request.urlopen(zipu, timeout=900) as r:
            raw = r.read()
        with zipfile.ZipFile(io.BytesIO(raw)) as zf:
            names = sorted([n for n in zf.namelist() if n.lower().endswith(".glb")], key=len)
            if not names:
                print("zip 内无 glb:", zf.namelist()[:8])
                return 1
            dest.write_bytes(zf.read(names[0]))
    else:
        print("任务无可用输出:", urls[:5])
        return 1
    print("已保存 %s  %.2f MB" % (dest, dest.stat().st_size / 1048576))
    return 0


def cmd_list():
    page = arg("--page", "1")
    size = arg("--size", "50")
    st, res = request("GET", "/lux3d/v1/generate/task/list?page=%s&pageSize=%s" % (page, size))
    ok, data, msg = envelope(res)
    if not ok:
        print("列举失败 HTTP=%s %s" % (st, msg))
        return 1
    items = (data or {}).get("items") or []
    print("共 %s 条（本页 %d）" % ((data or {}).get("total"), len(items)))
    for it in items:
        print("  %-9s status=%-2s %-22s credits=%-4s %s"
              % (it.get("taskId"), it.get("status"), it.get("taskType"),
                 it.get("consumedCredits"), it.get("created")))
    return 0


def cmd_tasks():
    items = load_ledger()
    print("本地台账 %d 条 -> %s" % (len(items), LEDGER))
    for it in items:
        print("  %-24s %-9s %-18s %s" % (it.get("name"), it.get("taskId"),
                                         it.get("kind"), (it.get("prompt") or "")[:40]))
    return 0


def cmd_splits():
    """一键拆件：同一个整体模型的多个部件，各自一个任务（每个都是单主体）。"""
    name_prefix = sys.argv[2]
    parts = all_after(3)
    if not parts:
        print("用法: splits <名字前缀> <部件提示词1> <部件提示词2> ...")
        return 2
    face = arg("--face-count", "60000")
    size = arg("--size", "4800")
    style = arg("--style", "cyberpunk")
    print("拆件提交：%d 个部件，faceCount=%s customSize=%s" % (len(parts), face, size))
    ids = []
    for idx, prompt in enumerate(parts, start=1):
        part_name = "%s_%02d" % (name_prefix, idx)
        payload = {"prompt": prompt, "version": "G1", "style": style,
                   "outputFormat": ["glb"], "faceCount": int(face), "customSize": float(size)}
        st, res = request("POST", "/lux3d/v1/generate/text-to-3d/task/create", payload)
        ok, task_id, msg = envelope(res)
        if ok:
            record({"name": part_name, "taskId": str(task_id), "kind": "text-to-3d",
                    "createdAtMs": int(time.time() * 1000), "params": payload, "prompt": prompt})
            ids.append((part_name, task_id))
            print("  [OK] %-22s taskId=%s" % (part_name, task_id))
        else:
            print("  [FAIL] %-22s %s" % (part_name, msg[:160]))
        time.sleep(1.0)
    print("完成 %d/%d，可用 fetch 逐个拉取" % (len(ids), len(parts)))
    return 0


def cmd_upload():
    src = sys.argv[2]
    rt = os.environ.get("LUX3D_RUNTIME_PY")
    if not rt:
        root = Path(r"D:\Users\pyz86\lux3d-runtime\environments")
        cands = sorted(root.glob("*/Scripts/python.exe")) if root.exists() else []
        rt = str(cands[-1]) if cands else ""
    if not rt or not Path(rt).exists():
        print("找不到装了 requests 的 python（设置 LUX3D_RUNTIME_PY 指向它）")
        return 2
    skill = Path(os.environ.get("LUX3D_SKILL_DIR") or r"C:\Users\pyz86\.dsh\skills\aholo-lux3d")
    code = (
        "import sys, json\n"
        "sys.path.insert(0, r'%s')\n"
        "sys.path.insert(0, r'%s/core/runtime')\n"
        "from asset_uploader import upload_file\n"
        "import os\n"
        "region = os.environ.get('LUX3D_REGION', 'cn')\n"
        "r = upload_file(r'%s', region=region, api_key=os.environ.get('AI3D_API_KEY'))\n"
        "print('URL=' + (r if isinstance(r, str) else json.dumps(r, ensure_ascii=False)))\n"
    ) % (str(skill), str(skill), str(Path(src).resolve()))
    p = subprocess.run([rt, "-c", code], capture_output=True, text=True, encoding="utf-8", errors="replace")
    out = (p.stdout or "") + (p.stderr or "")
    for line in out.splitlines():
        if line.startswith("URL="):
            print(line)
        elif line.strip():
            print("  " + line.strip()[:200])
    return 0 if "URL=" in out else 1


def main():
    if len(sys.argv) < 2:
        print(__doc__)
        return 2
    cmd = sys.argv[1]
    table = {"text": cmd_text, "image": cmd_image, "query": cmd_query, "fetch": cmd_fetch,
             "list": cmd_list, "tasks": cmd_tasks, "splits": cmd_splits, "upload": cmd_upload}
    if cmd not in table:
        print("未知命令 %s" % cmd)
        print(__doc__)
        return 2
    return table[cmd]()


if __name__ == "__main__":
    raise SystemExit(main())
