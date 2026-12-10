#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""Elexplorer 2D 生图渠道 · 冒烟测试（纯标准库，零第三方依赖）。

用途
----
拿到新的 base url / api key 之后，**先跑这个脚本**，再决定要不要写批量任务。
它只发 1 次最小请求，把「能不能通、通到哪个接口、多少秒、报什么错」一次性打印清楚。

自动识别两种渠道风格
--------------------
1. OpenAI 兼容 · 同步
   POST {base}/v1/images/generations
   → 200 {"data":[{"url":"..."} | {"b64_json":"..."}]}     直接出图
2. ModelScope · 异步任务
   POST {base}/v1/images/generations  (+ X-ModelScope-Async-Mode: true)
   → {"task_status":"SUCCEED","task_id":"..."}              ← 这里的 SUCCEED 只代表"已受理"
   GET  {base}/v1/tasks/<task_id>     (+ X-ModelScope-Task-Type: image_generation)
   → {"task_status":"SUCCEED","output_images":["..."]}

判定顺序：host 含 modelscope → 直接按异步走；否则先按同步发，若响应体里只有 task_id
没有图片，就自动切异步轮询（很多网关是"OpenAI 形状 + 异步任务"）。可用 --style 强制指定。

配置来源（优先级从高到低）
--------------------------
  命令行参数 > 环境变量 > 同目录 tools/ai2d.config.json
  环境变量：AI2D_BASE_URL / AI2D_API_KEY / AI2D_MODEL / AI2D_STYLE
  配置文件：{"base_url": "...", "api_key": "...", "model": "...", "style": "auto"}

凭据安全
--------
* 本脚本**不含任何硬编码 key**；
* 打印时 key 只显示「长度 + sha256 前 8 位指纹」，可用指纹核对"用的是哪把钥匙"，但无法还原；
* 若服务端把 key 回显在错误正文里，打印前会先做脱敏替换。

用法
----
  python tools/ai2d_smoke.py --help
  python tools/ai2d_smoke.py --dry-run            # 只校验配置，不发请求
  python tools/ai2d_smoke.py                      # 真跑一次最小请求
  python tools/ai2d_smoke.py --style modelscope --model "Tongyi-MAI/Z-Image-Turbo"
  python tools/ai2d_smoke.py --json               # 机器可读摘要（给 Lead/CI 用）

退出码
------
  0 通过     2 缺配置     3 HTTP 错误(含鉴权/429)
  4 轮询超时 5 响应里找不到图  6 图片下载/解码失败  7 参数错误
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import json
import os
import sys
import time
import urllib.error
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
CONFIG_PATH = os.path.join(HERE, "ai2d.config.json")

ENV_BASE = "AI2D_BASE_URL"
ENV_KEY = "AI2D_API_KEY"
ENV_MODEL = "AI2D_MODEL"
ENV_STYLE = "AI2D_STYLE"

DEFAULT_MODEL = "Tongyi-MAI/Z-Image-Turbo"
DEFAULT_PROMPT = ("a single small matte grey cube on a plain pure white background, "
                  "centered, product render, minimal, no text")
DEFAULT_SIZE = "1024x1024"

EXIT_OK, EXIT_CFG, EXIT_HTTP, EXIT_TIMEOUT, EXIT_NOPIC, EXIT_DL, EXIT_ARG = 0, 2, 3, 4, 5, 6, 7

EPILOG = """\
示例：
  setx AI2D_BASE_URL "https://api-inference.modelscope.cn"
  setx AI2D_API_KEY  "ms-xxxx"        # 或写进 tools/ai2d.config.json（已在 .gitignore）
  python tools/ai2d_smoke.py --dry-run
  python tools/ai2d_smoke.py

注意：ModelScope 网关的 base_url 填到域名即可（不要带 /v1），脚本会自己拼 /v1/images/generations。
"""


# ---------------------------------------------------------------- 小工具

def fp(secret: str) -> str:
    """凭据指纹：sha256 前 8 位。可核对是哪把钥匙，但无法反推原文。"""
    return hashlib.sha256(secret.encode("utf-8")).hexdigest()[:8]


def redact(text: str, key: str) -> str:
    """把响应正文里可能回显的 key 原文替换掉。"""
    if not text:
        return text or ""
    if key and len(key) >= 8:
        text = text.replace(key, "***REDACTED***")
    return text


def clip(text: str, n: int = 900) -> str:
    if text is None:
        return ""
    return text if len(text) <= n else text[:n] + "…(共 %d 字符，已截断)" % len(text)


def join_url(base: str, path: str) -> str:
    """拼 URL：base 已带 /v1 时不再重复加 /v1。"""
    b = (base or "").rstrip("/")
    p = "/" + (path or "").lstrip("/")
    if b.endswith("/v1") and p.startswith("/v1/"):
        p = p[3:]
    return b + p


def load_config_file(path: str = CONFIG_PATH) -> dict:
    """读 tools/ai2d.config.json；不存在或坏了都返回 {}，不抛异常。"""
    try:
        with open(path, "r", encoding="utf-8-sig") as f:
            data = json.load(f)
        return data if isinstance(data, dict) else {}
    except FileNotFoundError:
        return {}
    except Exception as e:  # noqa: BLE001
        print("[警告] 配置文件解析失败，已忽略：%s (%r)" % (path, e), file=sys.stderr)
        return {}


def http_json(method: str, url: str, headers: dict, payload=None,
              timeout: float = 180.0) -> dict:
    """发一个 JSON 请求，返回 {status, body, elapsed, ctype, err}。非 2xx 不抛异常。"""
    data = None
    hdrs = dict(headers or {})
    if payload is not None:
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        hdrs["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, method=method.upper())
    for k, v in hdrs.items():
        req.add_header(k, v)
    t0 = time.time()
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            body = r.read().decode("utf-8", "replace")
            return {"status": r.status, "body": body, "elapsed": time.time() - t0,
                    "ctype": r.headers.get("Content-Type", ""), "err": None}
    except urllib.error.HTTPError as e:
        try:
            body = e.read().decode("utf-8", "replace")
        except Exception:  # noqa: BLE001
            body = ""
        ctype = ""
        try:
            ctype = (e.headers or {}).get("Content-Type", "")
        except Exception:  # noqa: BLE001
            pass
        return {"status": e.code, "body": body, "elapsed": time.time() - t0,
                "ctype": ctype, "err": None}
    except Exception as e:  # noqa: BLE001  连接失败/DNS/TLS/超时
        return {"status": -1, "body": "", "elapsed": time.time() - t0,
                "ctype": "", "err": repr(e)}


def http_bytes(url: str, timeout: float = 120.0) -> dict:
    """下载图片字节，返回 {status, n, sha1, err}。"""
    try:
        req = urllib.request.Request(url, method="GET")
        t0 = time.time()
        with urllib.request.urlopen(req, timeout=timeout) as r:
            blob = r.read()
        return {"status": r.status, "n": len(blob), "err": None,
                "sha1": hashlib.sha1(blob).hexdigest()[:12], "elapsed": time.time() - t0}
    except Exception as e:  # noqa: BLE001
        return {"status": -1, "n": 0, "sha1": "", "err": repr(e), "elapsed": 0.0}


# ---------------------------------------------------------------- 响应解析

URL_KEYS = ("url", "image_url", "imageUrl", "file_url")
B64_KEYS = ("b64_json", "b64", "image_base64", "base64")


def parse_json(body: str):
    """把响应正文解析成对象。返回 (obj, err)；err 非空表示不是合法 JSON。"""
    try:
        return json.loads(body), None
    except Exception as e:  # noqa: BLE001
        return None, repr(e)


def extract_images(obj, acc=None, depth: int = 0):
    """递归在任意响应形状里找图片：直链或 base64。返回 [(kind, value)]，kind ∈ url/b64。"""
    if acc is None:
        acc = []
    if depth > 12:
        return acc
    if isinstance(obj, str):
        s = obj.strip()
        if s.startswith("http://") or s.startswith("https://"):
            if all(s != v for _, v in acc):
                acc.append(("url", s))
        elif len(s) > 256 and (s.startswith("iVBOR") or s.startswith("/9j/")):
            acc.append(("b64", s))
    elif isinstance(obj, list):
        for it in obj:
            extract_images(it, acc, depth + 1)
    elif isinstance(obj, dict):
        for k in B64_KEYS:
            v = obj.get(k)
            if isinstance(v, str) and len(v) > 64:
                acc.append(("b64", v))
        for k in URL_KEYS:
            v = obj.get(k)
            if isinstance(v, str) and (v.startswith("http://") or v.startswith("https://")):
                if all(v != x for _, x in acc):
                    acc.append(("url", v))
        # 常见容器字段优先递归，其余字段浅层也扫（找 task_id 等）
        for k, v in obj.items():
            if k in B64_KEYS or k in URL_KEYS:
                continue
            if isinstance(v, (dict, list)):
                extract_images(v, acc, depth + 1)
    return acc


def find_task_id(obj, depth: int = 0):
    """找异步任务 id：task_id / taskId / id（且同层出现 task_status 才算）。"""
    if depth > 8:
        return None
    if isinstance(obj, dict):
        for k in ("task_id", "taskId", "taskID"):
            v = obj.get(k)
            if isinstance(v, str) and v:
                return v
            if isinstance(v, int):
                return str(v)
        if "task_status" in obj and isinstance(obj.get("id"), str):
            return obj["id"]
        for v in obj.values():
            if isinstance(v, (dict, list)):
                r = find_task_id(v, depth + 1)
                if r:
                    return r
    elif isinstance(obj, list):
        for it in obj:
            r = find_task_id(it, depth + 1)
            if r:
                return r
    return None


def find_status(obj, depth: int = 0):
    if depth > 8:
        return ""
    if isinstance(obj, dict):
        for k in ("task_status", "status", "state"):
            v = obj.get(k)
            if isinstance(v, str):
                return v.upper()
        for v in obj.values():
            if isinstance(v, (dict, list)):
                r = find_status(v, depth + 1)
                if r:
                    return r
    elif isinstance(obj, list):
        for it in obj:
            r = find_status(it, depth + 1)
            if r:
                return r
    return ""


def looks_like_error(body: str) -> bool:
    low = (body or "").lower()
    return any(s in low for s in ('"error"', '"errors"', "rate limit", "unauthorized",
                                 "forbidden", "invalid", "not found"))


# ---------------------------------------------------------------- 主流程

def resolve_config(args) -> dict:
    """命令行 > 环境变量 > 配置文件。返回 {base_url, api_key, model, style, sources}。"""
    cfg = load_config_file(args.config or CONFIG_PATH)
    src = {}

    def pick(cli_val, env_name, cfg_key, default=""):
        if cli_val:
            return cli_val, "命令行"
        v = os.environ.get(env_name, "").strip()
        if v:
            return v, "环境变量 %s" % env_name
        v = cfg.get(cfg_key)
        if isinstance(v, str) and v.strip():
            return v.strip(), "配置文件"
        return default, "默认值"

    base, s1 = pick(args.base_url, ENV_BASE, "base_url")
    key, s2 = pick(args.api_key, ENV_KEY, "api_key")
    if args.api_key_file:
        try:
            with open(args.api_key_file, "r", encoding="utf-8-sig") as f:
                key = f.read().strip()
            s2 = "key 文件 %s" % args.api_key_file
        except Exception as e:  # noqa: BLE001
            print("[错误] 读 --api-key-file 失败：%r" % (e,), file=sys.stderr)
    model, s3 = pick(args.model, ENV_MODEL, "model", DEFAULT_MODEL)
    style, s4 = pick(args.style if args.style != "auto" else "", ENV_STYLE, "style", "auto")
    if not style:
        style = "auto"
    return {"base_url": base, "api_key": key, "model": model,
            "style": style.lower(), "sources": {"base_url": s1, "api_key": s2,
                                                "model": s3, "style": s4}}


def print_config(cfg: dict) -> None:
    key = cfg["api_key"]
    key_desc = "未设置" if not key else "已加载 (长度 %d, 指纹 %s)" % (len(key), fp(key))
    print("[配置] base_url = %s   (%s)" % (cfg["base_url"] or "未设置", cfg["sources"]["base_url"]))
    print("[配置] api_key  = %s   (%s)" % (key_desc, cfg["sources"]["api_key"]))
    print("[配置] model    = %s   (%s)" % (cfg["model"], cfg["sources"]["model"]))
    print("[配置] style    = %s   (%s)" % (cfg["style"], cfg["sources"]["style"]))


def auth_headers(key: str) -> dict:
    return {"Authorization": "Bearer " + key, "Accept": "application/json"}


def poll_task(base: str, headers: dict, task_id: str, *, task_path: str,
              task_type: str, timeout_s: float, interval: float, key: str) -> dict:
    """轮询异步任务到终态。返回 {status, body, elapsed, err}。"""
    url = join_url(base, task_path.replace("{id}", str(task_id)))
    h = dict(headers)
    h["X-ModelScope-Task-Type"] = task_type
    h["X-ModelScope-Async-Mode"] = "true"
    t0 = time.time()
    last = {"status": "TIMEOUT", "body": "", "elapsed": 0.0, "err": None}
    n = 0
    while time.time() - t0 < timeout_s:
        n += 1
        r = http_json("GET", url, h, None, timeout=min(60.0, timeout_s))
        last = r
        if r["status"] == -1:
            print("  [轮询#%d] 连接异常：%s" % (n, clip(r["err"], 200)))
            time.sleep(interval)
            continue
        if r["status"] >= 400:
            print("  [轮询#%d] HTTP %s  %s" % (n, r["status"], clip(redact(r["body"], key), 300)))
            time.sleep(interval)
            continue
        st = find_status(parse_json(r["body"])[0])
        print("  [轮询#%d] %.1fs  HTTP %s  task_status=%s" % (n, time.time() - t0, r["status"], st or "?"))
        if st in ("SUCCEED", "SUCCEEDED", "SUCCESS", "COMPLETED", "DONE", "FINISHED"):
            r["status"] = "DONE"
            r["elapsed"] = time.time() - t0
            return r
        if st in ("FAILED", "FAIL", "ERROR", "CANCELED", "CANCELLED", "REVOKED", "UNKNOWN"):
            r["status"] = "FAILED"
            r["elapsed"] = time.time() - t0
            return r
        time.sleep(interval)
    last["status"] = "TIMEOUT"
    last["elapsed"] = time.time() - t0
    return last


def report_image(images, key: str, want_download: bool) -> dict:
    """把解析出的图片做一次落地校验，返回 {ok, kind, n, sha1, err}。"""
    out = {"ok": False, "kind": "", "n": 0, "sha1": "", "err": ""}
    if not images:
        out["err"] = "响应里找不到图片直链或 base64"
        return out
    kind, val = images[0]
    out["kind"] = kind
    if kind == "b64":
        try:
            blob = base64.b64decode(val)
        except Exception as e:  # noqa: BLE001
            out["err"] = "base64 解码失败：%r" % (e,)
            return out
        out.update(ok=len(blob) > 4096, n=len(blob),
                   sha1=hashlib.sha1(blob).hexdigest()[:12])
        if not out["ok"]:
            out["err"] = "base64 图片过小（%d 字节）" % len(blob)
        return out
    print("[校验] GET %s" % val[:160])
    if not want_download:
        out.update(ok=True, kind="url", n=0, sha1="")
        print("[校验] 已按 --no-download 跳过下载，仅确认拿到了直链")
        return out
    dl = http_bytes(val)
    out.update(ok=(dl["status"] == 200 and dl["n"] > 4096), n=dl["n"], sha1=dl["sha1"],
               err="" if dl["status"] == 200 else str(dl["err"]))
    print("[校验] HTTP %s  %d 字节  sha1=%s  %.1fs" % (
        dl["status"], dl["n"], dl["sha1"] or "-", dl["elapsed"]))
    if not out["ok"] and not out["err"]:
        out["err"] = "图片字节数过小（%d）" % dl["n"]
    return out


def run(cfg: dict, args) -> int:
    key = cfg["api_key"]
    base = cfg["base_url"]
    headers = auth_headers(key)
    payload = {"model": cfg["model"], "prompt": args.prompt, "n": 1, "size": args.size}
    if args.negative:
        payload["negative_prompt"] = args.negative
    if args.seed is not None:
        payload["seed"] = int(args.seed)

    submit_url = join_url(base, args.path)
    print("[请求] POST %s" % submit_url)
    t_all = time.time()

    h_submit = dict(headers)
    style = cfg["style"]
    ms_host = "modelscope" in (base or "").lower()
    if style == "modelscope" or (style == "auto" and ms_host):
        # ModelScope 网关必须声明异步受理，否则会同步阻塞或直接 400
        h_submit["X-ModelScope-Async-Mode"] = "true"
        if style == "auto":
            print("[识别] base_url 命中 modelscope 域名 → 按异步任务模式发请求")

    r = http_json("POST", submit_url, h_submit, payload, timeout=args.timeout)
    print("[响应] HTTP %s  %.1fs  content-type=%s" % (r["status"], r["elapsed"], r["ctype"] or "-"))

    if r["status"] == -1:
        print("[错误] 连接失败：%s" % clip(r["err"], 400))
        print("[结论] 失败 —— 检查 base_url 是否正确/网络是否可达（不要带 /v1 以外的多余路径）")
        return EXIT_HTTP
    if r["status"] == 401 or r["status"] == 403:
        print("[错误正文] %s" % clip(redact(r["body"], key)))
        print("[结论] 失败 —— 鉴权未通过（401/403），检查 API key 是否有效/是否有该模型权限")
        return EXIT_HTTP
    if r["status"] == 429:
        print("[错误正文] %s" % clip(redact(r["body"], key)))
        print("[结论] 失败 —— 429 限流。历史上 FLUX / Qwen-Image-Edit 在本渠道持续 429，"
              "可降并发或换模型（注：已落盘批次结果里 0 条 429，说明当时都避开了这些模型）")
        return EXIT_HTTP
    if r["status"] >= 400:
        print("[错误正文] %s" % clip(redact(r["body"], key)))
        print("[结论] 失败 —— HTTP %s。若是 404 请确认 --path/base_url；若是 400 看正文里的参数限制"
              % r["status"])
        return EXIT_HTTP

    # 2xx：先看是不是经典错误体（有的网关把错误塞在 200 里）
    obj, perr = parse_json(r["body"])
    if obj is None:
        print("[警告] 响应正文不是合法 JSON（%s），原样打印前 400 字符：" % perr)
        print("[正文] %s" % clip(redact(r["body"], key), 400))
    if looks_like_error(r["body"]) and find_status(obj) not in ("SUCCEED", "SUCCEEDED", "SUCCESS", "COMPLETED"):
        print("[警告] HTTP 2xx 但正文像是错误体，继续按下面解析")

    images = extract_images(obj)
    mode = "openai-sync"
    if images:
        print("[解析] 模式=openai-sync（同步直出），找到 %d 张图" % len(images))
    else:
        tid = find_task_id(obj)
        if not tid:
            print("[错误正文] %s" % clip(redact(r["body"], key)))
            print("[解析] 既没有图片也没有 task_id —— 该接口可能不是标准生图接口")
            return EXIT_NOPIC
        mode = "modelscope-async"
        print("[解析] 模式=async 异步任务，task_id=%s（提交时的 SUCCEED 只代表'已受理'）" % tid)
        print("[轮询] GET %s（每 %.1fs 一次，上限 %.0fs）"
              % (join_url(base, args.task_path.replace("{id}", tid)), args.interval, args.poll_timeout))
        pr = poll_task(base, headers, tid, task_path=args.task_path, task_type=args.task_type,
                       timeout_s=args.poll_timeout, interval=args.interval, key=key)
        if pr["status"] == "TIMEOUT":
            print("[错误] 轮询超时 %.0fs，最后一次：%s" % (pr["elapsed"], clip(redact(pr["body"], key), 400)))
            print("[结论] 失败 —— 任务未在时限内完成（本项目 Qwen-Image 实测出现过 1262s，可加大 --poll-timeout）")
            return EXIT_TIMEOUT
        if pr["status"] == "FAILED":
            print("[错误正文] %s" % clip(redact(pr["body"], key)))
            print("[结论] 失败 —— 任务终态是 FAILED/CANCELED，正文里一般有服务端原因")
            return EXIT_HTTP
        images = extract_images(parse_json(pr["body"])[0])
        if not images:
            print("[错误正文] %s" % clip(redact(pr["body"], key)))
            print("[结论] 失败 —— 任务 SUCCEED 但解析不到图片（本项目踩过：是 output_images 不是 outputs）")
            return EXIT_NOPIC

    rep = report_image(images, key, args.download)
    if not rep["ok"]:
        print("[结论] 失败 —— 拿到图但落地校验没通过：%s" % (rep["err"] or "未知"))
        return EXIT_DL

    total = time.time() - t_all
    print("[结果] 模式=%s  载体=%s  字节=%d  sha1=%s  总耗时 %.1fs"
          % (mode, rep["kind"], rep["n"], rep["sha1"], total))
    print("[结论] 冒烟通过 ✅ —— 渠道可用，可以据此写批量任务了")
    if args.json:
        print(json.dumps({"ok": True, "mode": mode, "base_url": base, "model": cfg["model"],
                          "key_fp": fp(key) if key else "", "size": args.size,
                          "kind": rep["kind"], "bytes": rep["n"], "sha1": rep["sha1"],
                          "elapsed_s": round(total, 2)}, ensure_ascii=False))
    return EXIT_OK


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(
        prog="ai2d_smoke.py",
        description="Elexplorer 2D 生图渠道冒烟测试：一次最小请求，打印 HTTP 状态/耗时/错误正文。",
        epilog=EPILOG,
        formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--base-url", default="", help="渠道根地址，如 https://api-inference.modelscope.cn")
    ap.add_argument("--api-key", default="", help="API key（不推荐写在命令行，会进 shell 历史；优先用环境变量）")
    ap.add_argument("--api-key-file", default="", help="从文本文件读 key（只读第一行）")
    ap.add_argument("--model", default="", help="模型 id，默认 %s" % DEFAULT_MODEL)
    ap.add_argument("--style", default="auto", choices=["auto", "openai", "modelscope"],
                    help="渠道风格：auto 自动识别（默认）/ openai 同步 / modelscope 异步")
    ap.add_argument("--path", default="/v1/images/generations", help="提交路径（默认 ModelScope/OpenAI 通用）")
    ap.add_argument("--task-path", default="/v1/tasks/{id}", help="异步轮询路径模板")
    ap.add_argument("--task-type", default="image_generation",
                    help="异步轮询要带的 X-ModelScope-Task-Type（默认 image_generation，缺了会 task not found）")
    ap.add_argument("--prompt", default=DEFAULT_PROMPT, help="冒烟提示词（越简单越能暴露渠道问题）")
    ap.add_argument("--negative", default="", help="负向提示词（可选）")
    ap.add_argument("--size", default=DEFAULT_SIZE, help="尺寸（默认 1024x1024；宽度上限通常 2048）")
    ap.add_argument("--seed", type=int, default=1, help="固定 seed 便于复现（默认 1）")
    ap.add_argument("--timeout", type=float, default=120.0, help="单次 HTTP 超时秒数（默认 120）")
    ap.add_argument("--poll-timeout", type=float, default=300.0, help="异步轮询总时限秒数（默认 300）")
    ap.add_argument("--interval", type=float, default=3.0, help="异步轮询间隔秒（默认 3）")
    ap.add_argument("--download", action="store_true", default=True, help="下载/解码图片做字节校验（默认开）")
    ap.add_argument("--no-download", dest="download", action="store_false", help="不下载，只确认拿到 URL")
    ap.add_argument("--config", default="", help="配置文件路径（默认 tools/ai2d.config.json）")
    ap.add_argument("--dry-run", action="store_true", help="只校验配置并打印将要发的请求，不发网络请求")
    ap.add_argument("--json", action="store_true", help="成功时额外打印一行 JSON 摘要")
    args = ap.parse_args(argv)

    print("=" * 72)
    print("Elexplorer 2D 生图渠道冒烟测试")
    print("=" * 72)

    cfg = resolve_config(args)
    print_config(cfg)

    missing = []
    if not cfg["base_url"]:
        missing.append(ENV_BASE)
    if not cfg["api_key"]:
        missing.append(ENV_KEY)
    if missing:
        print()
        print("[结论] 失败 —— 缺少凭据，无法发起请求。")
        print("  需要提供：base_url（渠道根地址）与 api_key。二选一：")
        print("    a) 环境变量：set AI2D_BASE_URL=...  set AI2D_API_KEY=...   （当前会话生效）")
        print("       setx  AI2D_BASE_URL ...        setx  AI2D_API_KEY ...   （永久，需新开终端）")
        print("    b) 配置文件 %s：" % CONFIG_PATH)
        print('       {"base_url": "https://...", "api_key": "sk-...", "model": "%s"}' % DEFAULT_MODEL)
        print("  该配置文件已在 .gitignore 里（grep 一下 .gitignore 能看到 tools/ai2d.config.json）。")
        return EXIT_CFG

    if cfg["style"] not in ("auto", "openai", "modelscope"):
        print("[错误] style 只能是 auto/openai/modelscope，当前：%s" % cfg["style"])
        return EXIT_ARG

    if args.dry_run:
        payload = {"model": cfg["model"], "prompt": clip(args.prompt, 60), "n": 1, "size": args.size}
        print()
        print("[dry-run] 将要发送：")
        print("  POST %s" % join_url(cfg["base_url"], args.path))
        print("  headers: Authorization: Bearer <已脱敏>, Content-Type: application/json")
        if cfg["style"] == "modelscope":
            print("           X-ModelScope-Async-Mode: true")
        print("  body: %s" % json.dumps(payload, ensure_ascii=False))
        print("  [dry-run] 未发任何网络请求，退出码 0")
        return EXIT_OK

    print()
    try:
        return run(cfg, args)
    except KeyboardInterrupt:
        print("\n[中断] 用户取消")
        return EXIT_ARG


if __name__ == "__main__":
    raise SystemExit(main())
