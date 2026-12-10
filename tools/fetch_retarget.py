"""下载 retarget（动作重定向）任务的产物。

服务返回的 outputs[0].content 是一个 JSON 字符串，形如：
{"actions":[{"animation_id":"Idle_Loop","status":"success",
             "animationGlbUrl":"https://.../animation.glb",
             "characterGlbUrl":"https://.../character.glb"}]}

用法：
  python tools/fetch_retarget.py <taskId> <输出目录前缀>
  例如：python tools/fetch_retarget.py 8061785 models/rigged/luxi_idle
  会下载 <前缀>.glb（合并模型）与 <前缀>_anim.glb（纯动作，若有）
"""
import json
import os
import sys
from pathlib import Path

import requests

sys.path.insert(0, "C:/Users/pyz86/.workbuddy/skills/lux3d-cn")
import importlib.util  # noqa: E402

CLIENT_PATH = "C:/Users/pyz86/.workbuddy/skills/lux3d-cn/lux3d_client.py"


def load_client_module():
    spec = importlib.util.spec_from_file_location("lux3d_client", CLIENT_PATH)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)  # type: ignore[union-attr]
    return mod


def query(task_id: str) -> dict:
    """直接用客户端的 get_task 查任务（函数式 API，非类）。"""
    key = os.environ.get("LUX3D_API_KEY", "").strip()
    if not key:
        raise SystemExit("缺少 LUX3D_API_KEY")
    mod = load_client_module()
    if not hasattr(mod, "get_task"):
        raise SystemExit("客户端缺少 get_task 函数，请检查版本")
    region = os.environ.get("LUX3D_REGION", "cn")
    return mod.get_task(task_id, region=region)


def download(url: str, dest: Path) -> int:
    dest.parent.mkdir(parents=True, exist_ok=True)
    with requests.get(url, stream=True, timeout=300) as r:
        r.raise_for_status()
        with open(dest, "wb") as f:
            for chunk in r.iter_content(1 << 16):
                f.write(chunk)
    return dest.stat().st_size


def extract_urls(content: str) -> dict:
    """从 outputs[0].content 解析出可用 URL。"""
    try:
        data = json.loads(content)
    except Exception:
        # 不是 JSON：可能就是裸 URL
        if content.startswith("http"):
            return {"character": content}
        return {}

    urls = {}
    actions = data.get("actions") or []
    if actions:
        a = actions[0]
        if a.get("characterGlbUrl"):
            urls["character"] = a["characterGlbUrl"]
        if a.get("animationGlbUrl"):
            urls["animation"] = a["animationGlbUrl"]
        if a.get("mergedGlbUrl"):
            urls["merged"] = a["mergedGlbUrl"]
        if a.get("url"):
            urls["merged"] = a["url"]
    for k in ("characterGlbUrl", "mergedGlbUrl", "animationGlbUrl", "url"):
        if data.get(k):
            urls.setdefault(k.replace("GlbUrl", "").replace("Url", "").lower() or "merged", data[k])
    return urls


def main() -> int:
    if len(sys.argv) < 3:
        print(__doc__)
        return 2
    task_id = sys.argv[1]
    prefix = Path(sys.argv[2])

    res = query(task_id)
    status = res.get("status")
    print(f"任务 {task_id} status={status}")
    if status != 3:
        print(f"❌ 未完成（status={status}）")
        print(json.dumps(res, ensure_ascii=False)[:800])
        return 1

    outputs = res.get("outputs") or []
    if not outputs:
        print("❌ 无 outputs")
        return 1

    urls = extract_urls(outputs[0].get("content", ""))
    if not urls:
        print("❌ 未能从 content 解析出 URL")
        print(outputs[0].get("content", "")[:500])
        return 1

    for kind, url in urls.items():
        suffix = "" if kind in ("merged", "character") else f"_{kind}"
        dest = Path(str(prefix) + suffix + ".glb")
        try:
            size = download(url, dest)
            print(f"  ✅ {dest}  {size / 1024 / 1024:.2f} MB  ({kind})")
        except Exception as exc:  # noqa: BLE001
            print(f"  ❌ {kind} 下载失败: {exc}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
