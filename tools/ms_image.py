"""ModelScope 图像生成客户端（自建，无第三方依赖，仅标准库）。

API 事实（2026-11-16 实测）：
  POST https://api-inference.modelscope.cn/v1/images/generations
       Authorization: Bearer <MS_KEY>
       X-ModelScope-Async-Mode: true
   返回 {"task_status":"SUCCEED","task_id":"..."}   ← 这里的 SUCCEED = 任务已受理
  GET  https://api-inference.modelscope.cn/v1/tasks/<task_id>
   返回 {"task_status":"RUNNING|SUCCEED|FAILED","outputs":[{"url":"..."}]}

可用图像模型（本 key 实测）：
  Tongyi-MAI/Z-Image-Turbo           ✅ 快、可商用风格化
  yangzxo/anima_character_design     ✅ 动漫角色设计向 LoRA（三少女同风格）
  Qwen/Qwen-Image                    ✅ 慢但稳
  MusePublic/Qwen-Image-Edit         ⚠ 常 429（用于 img2img / 视角迁移）
"""
from __future__ import annotations

import json
import os
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

# 历史遗留：本文件曾把 key 明文写在 KEY 常量里（已提交进过仓库）。
# 现在改为「环境变量优先」：设置 MS_KEY（或 AI2D_API_KEY）即走环境变量，不再依赖明文。
# ⚠ 只有两者都没设置时才回落到下面这行历史 key，以保持 ms_batch.py 等旧脚本不被打断。
#   要把明文彻底清掉，先确认 `setx MS_KEY ...` 已生效，再删除 _LEGACY_KEY 这一行。
_LEGACY_KEY = "ms-453b85a1-da2b-440d-a184-a16f71471cfb"
KEY = (os.environ.get("MS_KEY") or os.environ.get("AI2D_API_KEY") or "").strip()
if KEY:
    _KEY_SRC = "环境变量"
else:
    KEY = _LEGACY_KEY
    _KEY_SRC = "文件内历史常量(建议尽快改成环境变量 MS_KEY)"
    print("[ms_image][警告] 未检测到环境变量 MS_KEY / AI2D_API_KEY，正在使用文件内的历史明文 key。"
          "请尽快设置环境变量并删除 _LEGACY_KEY。", file=sys.stderr)
BASE = os.environ.get("MS_BASE") or "https://api-inference.modelscope.cn"


def _req(url: str, payload: dict | None = None, timeout: int = 180,
         task_type: str = "image_generation") -> tuple[int, str]:
    if payload is None:
        req = urllib.request.Request(url, method="GET")
    else:
        req = urllib.request.Request(url, data=json.dumps(payload).encode("utf-8"), method="POST")
        req.add_header("Content-Type", "application/json")
    req.add_header("Authorization", "Bearer " + KEY)
    req.add_header("X-ModelScope-Async-Mode", "true")
    # 关键：查询任务必须声明任务类型，否则服务端报 "task not found"
    req.add_header("X-ModelScope-Task-Type", task_type)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status, r.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode("utf-8", "replace")
    except Exception as e:  # noqa: BLE001
        return -1, repr(e)


def submit(prompt: str, *, model: str = "Tongyi-MAI/Z-Image-Turbo",
           negative: str = "", size: str = "1024x1024", n: int = 1,
           seed: int | None = None, steps: int | None = None,
           guidance: float | None = None,
           ref_image_url: str | None = None) -> tuple[str | None, str]:
    payload: dict = {"model": model, "prompt": prompt, "n": n, "size": size}
    if negative:
        payload["negative_prompt"] = negative
    if seed is not None:
        payload["seed"] = int(seed)
    if steps is not None:
        payload["num_inference_steps"] = int(steps)
    if guidance is not None:
        payload["guidance_scale"] = float(guidance)
    if ref_image_url:
        payload["image_url"] = ref_image_url
    st, body = _req(BASE + "/v1/images/generations", payload)
    try:
        j = json.loads(body)
    except Exception:  # noqa: BLE001
        return None, f"HTTP {st} 非 JSON: {body[:300]}"
    tid = j.get("task_id")
    if not tid:
        return None, f"HTTP {st} 无 task_id: {body[:300]}"
    return tid, f"HTTP {st} task={tid}"


def poll(task_id: str, *, timeout_s: int = 480, interval: float = 3.0) -> tuple[str, dict | list]:
    t0 = time.time()
    last: object = {}
    while time.time() - t0 < timeout_s:
        st, body = _req(f"{BASE}/v1/tasks/{task_id}")
        try:
            last = json.loads(body)
        except Exception:  # noqa: BLE001
            last = {"raw": body[:300]}
        if isinstance(last, dict):
            status = str(last.get("task_status", "")).upper()
            if status in ("SUCCEED", "SUCCESS", "FAILED", "CANCELED", "UNKNOWN"):
                return status, last
        time.sleep(interval)
    return "TIMEOUT", last if isinstance(last, dict) else {"raw": str(last)[:300]}


def _extract_urls(obj, acc: list[str]) -> None:
    """在任务返回的任意嵌套结构里找图片直链。
    实测两种形状：
      Z-Image-Turbo     -> {"output_images": ["https://...png"]}
      FLUX/Qwen-Image   -> {"outputs": [{"url": "https://...png"}]}
    """
    if isinstance(obj, dict):
        for k, v in obj.items():
            if k in ("output_images", "outputs", "images", "results") and isinstance(v, list):
                for it in v:
                    if isinstance(it, str) and it.startswith("http"):
                        acc.append(it)
                    elif isinstance(it, dict) and isinstance(it.get("url"), str):
                        acc.append(it["url"])
                    else:
                        _extract_urls(it, acc)
            elif isinstance(v, (dict, list)):
                _extract_urls(v, acc)
    elif isinstance(obj, list):
        for it in obj:
            _extract_urls(it, acc)


def generate(prompt: str, out_path: Path, *, negative: str = "", size: str = "1024x1024",
             model: str = "Tongyi-MAI/Z-Image-Turbo", seed: int | None = None,
             steps: int | None = None, guidance: float | None = None,
             retries: int = 2, timeout_s: int = 480) -> dict:
    """生成一张图并存盘。返回元数据 dict（含 ok / elapsed / url / error）。"""
    t0 = time.time()
    meta = {"file": out_path.name, "model": model, "size": size, "seed": seed,
            "negative": negative, "prompt": prompt, "steps": steps, "guidance": guidance}
    err = ""
    for attempt in range(retries):
        tid, msg = submit(prompt, model=model, negative=negative, size=size,
                          seed=seed, steps=steps, guidance=guidance)
        if not tid:
            err = msg
            if "rate limit" in msg.lower():
                time.sleep(20)
            continue
        t_sub = time.time()
        status, task = poll(tid, timeout_s=timeout_s)
        if status == "SUCCEED":
            urls: list[str] = []
            _extract_urls(task, urls)
            if urls:
                url = urls[0]
                dl = _download(url, out_path)
                meta.update(ok=dl, task_id=tid, url=url,
                            queue_s=round(t_sub - t0, 1),
                            gen_s=round(time.time() - t_sub, 1),
                            elapsed_s=round(time.time() - t0, 1), attempt=attempt + 1)
                if dl:
                    return meta
                err = "下载失败"
                continue
            err = f"SUCCEED 但找不到图片直链: {json.dumps(task, ensure_ascii=False)[:400]}"
            continue
        err = f"task {status}: {json.dumps(task, ensure_ascii=False)[:400]}"
        if status == "FAILED":
            break
    meta.update(ok=False, error=err, elapsed_s=round(time.time() - t0, 1))
    return meta


def _download(url: str, out_path: Path) -> bool:
    out_path.parent.mkdir(parents=True, exist_ok=True)
    req = urllib.request.Request(url, method="GET")
    try:
        with urllib.request.urlopen(req, timeout=180) as r:
            data = r.read()
        if len(data) < 4096:
            return False
        out_path.write_bytes(data)
        return True
    except Exception:  # noqa: BLE001
        return False


if __name__ == "__main__":
    import sys
    p = " ".join(sys.argv[1:]) or "a single grey sphere on plain white background"
    m = generate(p, Path("assets/concept/_smoke.png"), size="1024x1024")
    print(json.dumps({k: v for k, v in m.items() if k != "prompt"}, ensure_ascii=False, indent=2))
