#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""第二轮 UI 素材（assets/ui2）· 批量生图。

复用关系（明确写出来，避免"重写一遍工具"）：
  * 生图协议/轮询/下载/响应解析：tools/ai2d_smoke.py 的 http_json / poll_task /
    extract_images / find_task_id / redact / fp（上一轮 ui_gen_2d.py 也用它，实测可用）
  * 同样的最小客户端另有 tools/ms_image.py（本脚本不重复实现网络层）
  * 抠图与指标：tools/cutout_alpha.py（在 ui2_finalize.py 里调用）
本脚本只做"批量调度 + 逐 attempt 记账"这一层。

用法:
  python tools/ui2_gen.py --dry-run
  python tools/ui2_gen.py                     # 按 jobs 顺序全部跑（串行、间隔 >=1.2s）
  python tools/ui2_gen.py --only ui2_judge_perfect_v1
  python tools/ui2_gen.py --limit 3
  python tools/ui2_gen.py --jobs tools/ui2_jobs.json

渠道事实（本项目实测，见 tools/ms_image.py 头注释）：
  * POST /v1/images/generations 需 X-ModelScope-Async-Mode: true，返回的 SUCCEED = 仅"已受理"
  * GET  /v1/tasks/<id> 必须带 X-ModelScope-Task-Type: image_generation，否则 task not found
  * 宽度上限 2048（更宽被 400 拒绝）

纪律（task-4b）：
  * 严格串行 + 相邻两次提交间隔 >= MIN_INTERVAL_S，避免触发限流
  * 429 / 5xx / 超时 退避重试 <= MAX_RETRY 次；400/401/403 不重试（换重试没意义，报给 lead）
  * 每张记录 task_id、每次 attempt 的 HTTP 码、各阶段耗时
  * 日志与结果文件里**绝不含完整 key**（只用 fp 指纹）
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
JOBS = os.path.join(HERE, "ui2_jobs.json")
RESULT = os.path.join(HERE, "ui2_jobs.result.json")

MAX_RETRY = 2            # 初次 + 重试 2 次
RETRY_SLEEP = 25.0       # 429 退避（秒）
MIN_INTERVAL_S = 1.2     # 相邻提交最小间隔
POLL_TIMEOUT_S = 420.0
POLL_INTERVAL_S = 3.0


def _abs(p: str) -> str:
    return p if os.path.isabs(p) else os.path.join(ROOT, p)


def _dl(img, out_path: str, rec: dict, at: dict) -> bool:
    """下载/解码一张图并落盘。返回是否成功。"""
    kind, val = img
    out_path = _abs(out_path)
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
        at["sha1"] = hashlib.sha1(blob).hexdigest()[:12]
        rec["url"] = val
    at["kind"] = kind
    at["bytes"] = len(blob)
    if len(blob) <= 4096:
        at["error"] = "图片字节过小 %d" % len(blob)
        return False
    with open(out_path, "wb") as f:
        f.write(blob)
    return True


def gen_one(cfg: dict, job: dict, key: str) -> dict:
    """生成单张。返回记录 dict（ok / attempts[] / 耗时 / 错误）。"""
    base = cfg["base_url"]
    headers = S.auth_headers(key)
    headers["X-ModelScope-Async-Mode"] = "true"
    model = job.get("model") or cfg["model"]

    rec = {
        "name": job["name"], "group": job.get("group"), "out": job.get("out"),
        "size": job["size"], "target": job.get("target"),
        "seed": job.get("seed"), "model": model,
        "prompt": job["prompt"], "negative": job.get("negative", ""),
        "hue_target_deg": job.get("hue_target_deg"),
        "expect_text": job.get("expect_text"),
        "expect_letters": job.get("expect_letters"),
        "purpose": job.get("purpose"),
        "attempts": [], "ok": False,
    }

    payload_base = {"model": model, "prompt": job["prompt"], "n": 1, "size": job["size"]}
    if job.get("negative"):
        payload_base["negative_prompt"] = job["negative"]
    if job.get("seed") is not None:
        payload_base["seed"] = int(job["seed"])

    t_start = time.time()
    for attempt in range(MAX_RETRY + 1):
        t0 = time.time()
        r = S.http_json("POST", S.join_url(base, "/v1/images/generations"),
                        headers, payload_base, timeout=180)
        at = {"attempt": attempt + 1, "submit_http": r["status"],
              "submit_s": round(r["elapsed"], 1)}
        if r["status"] == -1:
            at["error"] = "连接失败: %s" % S.clip(r["err"], 200)
            rec["attempts"].append(at)
            time.sleep(3)
            continue
        body = S.redact(r["body"], key)
        if r["status"] >= 400:
            at["error"] = "HTTP %s %s" % (r["status"], S.clip(body, 300))
            rec["attempts"].append(at)
            if r["status"] == 429:
                time.sleep(RETRY_SLEEP)
                continue
            if r["status"] >= 500:
                time.sleep(5)
                continue
            break                      # 400/401/403：不重试，交由上层报告
        obj, _ = S.parse_json(r["body"])
        images = S.extract_images(obj)
        if images:
            at["mode"] = "sync"
            ok = _dl(images[0], job["out"], rec, at)
            rec["attempts"].append(at)
            if ok:
                rec.update(ok=True, elapsed_s=round(time.time() - t_start, 1))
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
                         timeout_s=POLL_TIMEOUT_S, interval=POLL_INTERVAL_S, key=key)
        at["poll_status"] = pr["status"]
        at["poll_s"] = round(pr["elapsed"], 1)
        if pr["status"] == "TIMEOUT":
            at["error"] = "轮询超时"
            rec["attempts"].append(at)
            continue
        if pr["status"] == "FAILED":
            at["error"] = "任务 FAILED: %s" % S.clip(S.redact(pr["body"], key), 300)
            rec["attempts"].append(at)
            break
        imgs = S.extract_images(S.parse_json(pr["body"])[0])
        if not imgs:
            at["error"] = "SUCCEED 但无图: %s" % S.clip(S.redact(pr["body"], key), 300)
            rec["attempts"].append(at)
            break
        at["mode"] = "async"
        ok = _dl(imgs[0], job["out"], rec, at)
        rec["attempts"].append(at)
        if ok:
            rec.update(ok=True, elapsed_s=round(time.time() - t_start, 1))
            return rec
        break
    rec["error"] = (rec["attempts"][-1].get("error") if rec["attempts"] else "未知")
    rec["elapsed_s"] = round(time.time() - t_start, 1)
    return rec


def _write(results: list, t_all: float, total: int, key_fp: str,
           result_path: str = None) -> None:
    """写出结果；与已有结果按 name 合并（--only 重跑不会冲掉其它条目）。"""
    result_path = result_path or RESULT
    merged = {}
    if os.path.exists(result_path):
        try:
            old = json.load(open(result_path, encoding="utf-8"))
            for it in old.get("items", []):
                merged[it["name"]] = it
        except Exception:  # noqa: BLE001
            pass
    for r in results:
        # 保留历史 attempt 轨迹：**无论本次成功还是失败**都要并进去。
        # 曾经的缺陷：只在失败时保留旧 attempts，导致"成功重出"把之前的记录覆盖掉，
        # 配额账少算（实测 duo 重出 6 次只记到 1 次）。
        prev = merged.get(r["name"])
        if prev and prev.get("attempts"):
            new_ats = r.get("attempts") or []
            prev_ats = prev["attempts"]
            # 防重复：只有本次 attempt 与历史最后一条不相同才追加
            if not new_ats or (prev_ats and new_ats[-1] == prev_ats[-1]):
                r["attempts"] = prev_ats
            else:
                r["attempts"] = prev_ats + new_ats
            if prev.get("seed") is not None and r.get("seed") != prev.get("seed"):
                r["seed_history"] = (prev.get("seed_history") or [prev["seed"]]) + [r.get("seed")]
        merged[r["name"]] = r
    items = list(merged.values())
    codes = {}
    for r in items:
        for a in r.get("attempts", []):
            k = str(a.get("submit_http"))
            codes[k] = codes.get(k, 0) + 1
    out = {"generated_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
           "channel": "ModelScope 异步任务接口 + Tongyi-MAI/Z-Image-Turbo",
           "key_fp_sha256_8": key_fp,
           "note": "本文件不含全文 key；key_fp 是 sha256(api_key) 前 8 位，可用于核对是哪把令牌。",
           "total_jobs": total, "elapsed_s": round(time.time() - t_all, 1),
           "ok": sum(1 for r in items if r.get("ok")),
           "submit_http_code_histogram": codes,
           "items": items}
    with open(result_path, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, indent=1)


def main() -> int:
    argv = sys.argv[1:]
    dry = "--dry-run" in argv
    only = argv[argv.index("--only") + 1] if "--only" in argv else None
    limit = int(argv[argv.index("--limit") + 1]) if "--limit" in argv else None
    jobs_path = argv[argv.index("--jobs") + 1] if "--jobs" in argv else JOBS
    # 每个 jobs 文件配自己的账本：ui2_jobs.json → ui2_jobs.result.json；
    # ui2_jobs_variants.json → ui2_jobs_variants.result.json（避免两批的 attempt 记录互相覆盖）
    result_path = RESULT
    if jobs_path != JOBS:
        result_path = os.path.splitext(os.path.basename(jobs_path))[0]
        result_path = os.path.join(os.path.dirname(os.path.abspath(jobs_path)),
                                   result_path + ".result.json")
    skip_existing = "--skip-existing" in argv    # 已有 raw 且上次成功的跳过（省配额）

    cfg = S.load_config_file()
    base = (cfg.get("base_url") or os.environ.get("AI2D_BASE_URL") or "").strip()
    key = (cfg.get("api_key") or os.environ.get("AI2D_API_KEY") or "").strip()
    model = (cfg.get("model") or "").strip() or "Tongyi-MAI/Z-Image-Turbo"
    if not base or not key:
        print("[错误] 缺凭据：先配 tools/ai2d.config.json 或 AI2D_BASE_URL/AI2D_API_KEY",
              file=sys.stderr)
        return 2
    cfg = {"base_url": base, "model": model, "api_key": key}
    key_fp = S.fp(key)

    jobs = json.load(open(jobs_path, encoding="utf-8"))["jobs"]
    if only:
        jobs = [j for j in jobs if j["name"] == only]
        if not jobs:
            print("[错误] --only 指定的 name 不在 jobs 里：%s" % only, file=sys.stderr)
            return 2
    if limit:
        jobs = jobs[:limit]
    # deferred=true 的任务一律不出图（lead 明确停掉的组，省配额；--include-deferred 可强行跑）
    if "--include-deferred" not in argv:
        kept = []
        for j in jobs:
            if j.get("deferred"):
                print("[停] %-30s 已标记 deferred，不出图：%s"
                      % (j["name"], j.get("deferred_reason", "")))
                continue
            kept.append(j)
        jobs = kept
        if not jobs:
            print("[deferred] 没有待生成的任务")
            return 0
    if skip_existing:
        prev = {}
        if os.path.exists(result_path):
            try:
                for it in json.load(open(result_path, encoding="utf-8")).get("items", []):
                    prev[it["name"]] = it
            except Exception:  # noqa: BLE001
                prev = {}
        kept = []
        for j in jobs:
            raw_ok = os.path.exists(_abs(j["out"]))
            if raw_ok and prev.get(j["name"], {}).get("ok"):
                print("[跳过] %-30s 已有 raw 且上次成功（--skip-existing）" % j["name"])
                continue
            kept.append(j)
        jobs = kept
        if not jobs:
            print("[--skip-existing] 没有待生成的任务")
            return 0

    print("=" * 78)
    print("第二轮 UI 素材生成 | job 数=%d  model=%s  base=%s  key_fp=%s"
          % (len(jobs), model, base, key_fp))
    print("=" * 78)
    if dry:
        for i, j in enumerate(jobs, 1):
            print("[%02d] %-28s 出图 %-9s → 交付 %s  seed=%s 组=%s"
                  % (i, j["name"], j["size"], j.get("target"), j.get("seed"), j.get("group")))
        print("[dry-run] 未发请求")
        return 0

    results = []
    t_all = time.time()
    last_submit = 0.0
    for i, j in enumerate(jobs, 1):
        gap = time.time() - last_submit
        if gap < MIN_INTERVAL_S:
            time.sleep(MIN_INTERVAL_S - gap)
        print("\n--- [%d/%d] %s（%s → %s）---"
              % (i, len(jobs), j["name"], j["size"], j.get("target")), flush=True)
        last_submit = time.time()
        rec = gen_one(cfg, j, key)
        results.append(rec)
        if rec["ok"]:
            print("    成功 %.1fs 字节=%s  task=%s"
                  % (rec.get("elapsed_s", -1),
                     rec["attempts"][-1].get("bytes"),
                     rec["attempts"][-1].get("task_id")), flush=True)
        else:
            print("    失败：%s" % rec.get("error"), flush=True)
        _write(results, t_all, len(jobs), key_fp, result_path)   # 每张落盘，防中途崩

    _write(results, t_all, len(jobs), key_fp, result_path)
    ok = sum(1 for r in results if r["ok"])
    print("\n" + "=" * 78)
    print("成功 %d/%d   总耗时 %.1fs" % (ok, len(results), time.time() - t_all))
    for r in results:
        if not r["ok"]:
            print("  未出: %-28s %s" % (r["name"], S.clip(str(r.get("error")), 160)))
    print("结果 → %s" % result_path)
    return 0 if ok == len(results) else 1


if __name__ == "__main__":
    raise SystemExit(main())
