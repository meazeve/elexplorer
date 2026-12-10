#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""第一批 UI 素材 · 批量生图（复用 ai2d_smoke.py 已验证的异步提交/轮询逻辑）。

用法:
  python tools/ui_gen_2d.py                       # 按 jobs 文件顺序跑全部任务
  python tools/ui_gen_2d.py --only ui_iconset_16_v1
  python tools/ui_gen_2d.py --limit 3             # 只跑前 N 个（按优先级）
  python tools/ui_gen_2d.py --dry-run

事实依据（均来自本项目实测，不猜）：
  * 提交 POST /v1/images/generations + X-ModelScope-Async-Mode: true
  * 轮询 GET  /v1/tasks/<id>  必须带 X-ModelScope-Task-Type: image_generation，否则 task not found
  * 提交返回的 task_status=SUCCEED 只代表"已受理"，不代表出图完成
  * 宽度上限 2048（3072/2560 实测被 400 拒绝）

失败策略（按 task-4 要求）：429 / 超时 / 5xx 重试 ≤2 次，仍失败就记录并继续下一张。
"""
from __future__ import annotations

import json
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import ai2d_smoke as S  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
JOBS = os.path.join(HERE, "ui_jobs_2d.json")
RESULT = os.path.join(HERE, "ui_jobs_2d.result.json")

MAX_RETRY = 2          # 初次 + 重试 2 次
RETRY_SLEEP = 20.0     # 429 退避


def gen_one(cfg, job, api_key):
    """生成单张。返回记录 dict（ok / http 码轨迹 / 耗时 / 错误）。"""
    base = cfg["base_url"]
    headers = S.auth_headers(api_key)
    headers["X-ModelScope-Async-Mode"] = "true"
    model = job.get("model") or cfg["model"]
    sizes = [job["size"]]
    if job.get("size_fallback"):
        sizes.append(job["size_fallback"])

    rec = {"name": job["name"], "group": job.get("group"), "out": job.get("out"),
           "size": job["size"], "seed": job.get("seed"), "model": model,
           "prompt": job["prompt"], "negative": job.get("negative", ""),
           "note": job.get("note", ""), "attempts": [], "ok": False}

    payload_base = {"model": model, "prompt": job["prompt"], "n": 1}
    if job.get("negative"):
        payload_base["negative_prompt"] = job["negative"]
    if job.get("seed") is not None:
        payload_base["seed"] = int(job["seed"])

    for si, size in enumerate(sizes):
        payload = dict(payload_base)
        payload["size"] = size
        for attempt in range(MAX_RETRY + 1):
            t0 = time.time()
            r = S.http_json("POST", S.join_url(base, "/v1/images/generations"),
                            headers, payload, timeout=180)
            at = {"size": size, "attempt": attempt + 1, "submit_http": r["status"],
                  "submit_s": round(r["elapsed"], 1)}
            if r["status"] == -1:
                at["error"] = "连接失败: %s" % S.clip(r["err"], 200)
                rec["attempts"].append(at)
                time.sleep(3)
                continue
            body = S.redact(r["body"], api_key)
            if r["status"] >= 400:
                at["error"] = "HTTP %s %s" % (r["status"], S.clip(body, 300))
                rec["attempts"].append(at)
                if r["status"] == 429:
                    time.sleep(RETRY_SLEEP)
                    continue
                if r["status"] >= 500:
                    time.sleep(5)
                    continue
                break            # 400/401/403 重试无意义 -> 换下一个尺寸
            obj, _ = S.parse_json(r["body"])
            images = S.extract_images(obj)
            if images:
                at["mode"] = "sync"
                okdl = _dl(images[0], job["out"], rec, at)
                rec["attempts"].append(at)
                if okdl:
                    rec.update(ok=True, size_used=size, elapsed_s=round(time.time() - t0, 1))
                    return rec
                continue
            tid = S.find_task_id(obj)
            if not tid:
                at["error"] = "无 task_id 且无图片: %s" % S.clip(body, 300)
                rec["attempts"].append(at)
                break
            at["task_id"] = tid
            pr = S.poll_task(base, headers, tid, task_path="/v1/tasks/{id}",
                             task_type="image_generation",
                             timeout_s=job.get("poll_timeout_s", 420),
                             interval=3.0, key=api_key)
            at["poll_status"] = pr["status"]
            at["poll_s"] = round(pr["elapsed"], 1)
            if pr["status"] == "TIMEOUT":
                at["error"] = "轮询超时"
                rec["attempts"].append(at)
                continue
            if pr["status"] == "FAILED":
                at["error"] = "任务 FAILED: %s" % S.clip(S.redact(pr["body"], api_key), 300)
                rec["attempts"].append(at)
                break
            imgs = S.extract_images(S.parse_json(pr["body"])[0])
            if not imgs:
                at["error"] = "SUCCEED 但无图: %s" % S.clip(S.redact(pr["body"], api_key), 300)
                rec["attempts"].append(at)
                break
            at["mode"] = "async"
            okdl = _dl(imgs[0], job["out"], rec, at)
            rec["attempts"].append(at)
            if okdl:
                rec.update(ok=True, size_used=size,
                           elapsed_s=round(time.time() - t0, 1),
                           total_s=round(sum(a.get("submit_s", 0) + a.get("poll_s", 0)
                                             for a in rec["attempts"]), 1))
                return rec
            break
        # 尺寸回退
    rec["error"] = (rec["attempts"][-1].get("error") if rec["attempts"] else "未知")
    return rec


def _dl(img, out_path, rec, at):
    """下载/解码一张图并落盘。返回是否成功。"""
    kind, val = img
    if not out_path:
        at["error"] = "jobs 里没有 out 字段"
        return False
    out_path = out_path if os.path.isabs(out_path) else os.path.join(ROOT, out_path)
    d = os.path.dirname(out_path)
    if d and not os.path.isdir(d):
        os.makedirs(d)
    if kind == "b64":
        import base64
        try:
            blob = base64.b64decode(val)
        except Exception as e:  # noqa: BLE001
            at["error"] = "base64 解码失败 %r" % (e,)
            return False
        at["kind"] = "b64"
    else:
        import hashlib
        import urllib.request
        try:
            req = urllib.request.Request(val, method="GET")
            with urllib.request.urlopen(req, timeout=180) as r:
                blob = r.read()
                at["dl_http"] = r.status
        except Exception as e:  # noqa: BLE001
            at["error"] = "下载失败 %r" % (e,)
            return False
        at["kind"] = "url"
        at["sha1"] = hashlib.sha1(blob).hexdigest()[:12]
        rec["url"] = val
    at["bytes"] = len(blob)
    if len(blob) <= 4096:
        at["error"] = "图片字节过小 %d" % len(blob)
        return False
    with open(out_path, "wb") as f:
        f.write(blob)
    return True


def main() -> int:
    argv = sys.argv[1:]
    dry = "--dry-run" in argv
    only = None
    limit = None
    if "--only" in argv:
        only = argv[argv.index("--only") + 1]
    if "--limit" in argv:
        limit = int(argv[argv.index("--limit") + 1])
    jobs_path = JOBS
    if "--jobs" in argv:
        jobs_path = argv[argv.index("--jobs") + 1]

    cfg = S.load_config_file()
    base = (cfg.get("base_url") or os.environ.get("AI2D_BASE_URL") or "").strip()
    key = (cfg.get("api_key") or os.environ.get("AI2D_API_KEY") or "").strip()
    model = (cfg.get("model") or "").strip() or "Tongyi-MAI/Z-Image-Turbo"
    if not base or not key:
        print("[错误] 缺凭据，先配 tools/ai2d.config.json 或 AI2D_BASE_URL/AI2D_API_KEY",
              file=sys.stderr)
        return 2
    cfg = {"base_url": base, "model": model,
           "api_key": key, "style": "modelscope"}

    jobs = json.load(open(jobs_path, encoding="utf-8"))["jobs"]
    if only:
        jobs = [j for j in jobs if j["name"] == only]
    if limit:
        jobs = jobs[:limit]

    print("=" * 78)
    print("第一批 UI 素材生成  |  job 数=%d  model=%s  base=%s  key_fp=%s"
          % (len(jobs), model, base, S.fp(key)))
    print("=" * 78)
    if dry:
        for j in jobs:
            print("[%d] %-28s %-10s seed=%s  优先级#%s"
                  % (j.get("group"), j["name"], j["size"], j.get("seed"), j.get("group")))
        print("[dry-run] 未发请求")
        return 0

    results = []
    t_all = time.time()
    for i, j in enumerate(jobs, 1):
        print("\n--- [%d/%d] #%s %s (%s) ---" % (i, len(jobs), j.get("group"), j["name"], j["size"]),
              flush=True)
        rec = gen_one(cfg, j, key)
        results.append(rec)
        if rec["ok"]:
            print("    成功 size=%s  %ss  字节=%s"
                  % (rec.get("size_used"), rec.get("elapsed_s"),
                     rec["attempts"][-1].get("bytes")), flush=True)
        else:
            print("    失败：%s" % rec.get("error"), flush=True)
        # 每张落一次盘，避免中途崩掉丢结果
        _write(results, t_all, len(jobs))

    _write(results, t_all, len(jobs))
    ok = sum(1 for r in results if r["ok"])
    codes = {}
    for r in results:
        for a in r["attempts"]:
            codes[str(a.get("submit_http"))] = codes.get(str(a.get("submit_http")), 0) + 1
    print("\n" + "=" * 78)
    print("成功 %d/%d   总耗时 %.1fs   submit HTTP 码分布=%s"
          % (ok, len(results), time.time() - t_all, codes))
    for r in results:
        if not r["ok"]:
            print("  未出: %-28s %s" % (r["name"], S.clip(str(r.get("error")), 160)))
    print("结果 → %s" % RESULT)
    return 0 if ok == len(results) else 1


def _write(results, t_all, total):
    """写出结果；与已有结果按 name 合并（重跑单张时不会把其它条目冲掉）。"""
    merged = {}
    if os.path.exists(RESULT):
        try:
            old = json.load(open(RESULT, encoding="utf-8"))
            for it in old.get("items", []):
                merged[it["name"]] = it
        except Exception:  # noqa: BLE001
            pass
    for r in results:
        merged[r["name"]] = r
    items = list(merged.values())
    out = {"generated_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
           "total_jobs": total, "elapsed_s": round(time.time() - t_all, 1),
           "ok": sum(1 for r in items if r.get("ok")), "items": items}
    with open(RESULT, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, indent=1)


if __name__ == "__main__":
    raise SystemExit(main())
