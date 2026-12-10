"""ModelScope 并发批量出图。

为什么并发：实测 Z-Image-Turbo 单张端到端可达 700s+，绝大部分是排队。
async 接口本身就是"提交返回 task_id + 轮询"，所以同时提交 N 个任务一条龙轮询即可。

用法:
  python tools/ms_batch.py <jobs.json> [--out result.json] [--conc 3]

jobs.json 形状（数组，每项一个任务）:
  [{"out": "assets/concept/40_x.png", "prompt": "...", "negative": "...",
    "model": "Tongyi-MAI/Z-Image-Turbo", "size": "1024x1024", "seed": 1234,
    "steps": 8, "guidance": 3.0, "max_wait_s": 1800}]
结果写 <out>.result.json（含全部元数据：模型/尺寸/seed/耗时/成功与否/原始错误）。
"""
from __future__ import annotations

import json
import sys
import time
from pathlib import Path

import ms_image as M

DEFAULT_MAX_WAIT = 1800


def run(jobs: list[dict], conc: int = 3) -> list[dict]:
    results: list[dict] = [None] * len(jobs)  # type: ignore[list-item]
    pending = list(range(len(jobs)))
    running: dict[int, dict] = {}

    def launch(i: int) -> None:
        j = jobs[i]
        t = time.time()
        tid, msg = M.submit(
            j["prompt"],
            model=j.get("model", "Tongyi-MAI/Z-Image-Turbo"),
            negative=j.get("negative", ""),
            size=j.get("size", "1024x1024"),
            seed=j.get("seed"),
            steps=j.get("steps"),
            guidance=j.get("guidance"),
            ref_image_url=j.get("ref_image_url"),
        )
        running[i] = {"t0": t, "tid": tid, "msg": msg,
                      "deadline": t + j.get("max_wait_s", DEFAULT_MAX_WAIT)}
        print(f"[提交] #{i} {Path(j['out']).name} -> {msg}", flush=True)

    while pending or running:
        while pending and len(running) < conc:
            launch(pending.pop(0))

        time.sleep(6)
        now = time.time()
        for i in list(running.keys()):
            st = running[i]
            j = jobs[i]
            if not st["tid"]:
                results[i] = {"file": Path(j["out"]).name, "ok": False,
                              "error": st["msg"], "submit_failed": True}
                del running[i]
                continue
            status, task = M.poll(st["tid"], timeout_s=1, interval=0.2)
            if status == "TIMEOUT":
                if now > st["deadline"]:
                    results[i] = {"file": Path(j["out"]).name, "ok": False,
                                  "error": f"等待超时 {int(now - st['t0'])}s",
                                  "task_id": st["tid"]}
                    del running[i]
                continue
            urls: list[str] = []
            M._extract_urls(task, urls)
            if status == "SUCCEED" and urls:
                out = Path(j["out"])
                dl = M._download(urls[0], out)
                results[i] = {
                    "file": out.name, "out": str(out), "ok": dl,
                    "model": j.get("model", "Tongyi-MAI/Z-Image-Turbo"),
                    "size": j.get("size", "1024x1024"), "seed": j.get("seed"),
                    "steps": j.get("steps"), "guidance": j.get("guidance"),
                    "negative": j.get("negative", ""), "prompt": j["prompt"],
                    "task_id": st["tid"], "url": urls[0],
                    "elapsed_s": round(now - st["t0"], 1),
                    "note": j.get("note", ""),
                }
                if not dl:
                    results[i]["error"] = "下载失败"
                print(f"[完成] #{i} {out.name} {results[i]['elapsed_s']}s ok={dl}", flush=True)
                del running[i]
            else:
                results[i] = {"file": Path(j["out"]).name, "ok": False,
                              "model": j.get("model"), "seed": j.get("seed"),
                              "size": j.get("size"), "prompt": j["prompt"],
                              "task_id": st["tid"], "error": status,
                              "raw": json.dumps(task, ensure_ascii=False)[:600]}
                print(f"[失败] #{i} {Path(j['out']).name} {status}", flush=True)
                del running[i]
    return [r for r in results if r is not None]


def main() -> int:
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    jobs_path = Path(args[0])
    jobs = json.loads(jobs_path.read_text(encoding="utf-8-sig"))
    conc = 3
    out_path = jobs_path.with_suffix(".result.json")
    for i, a in enumerate(sys.argv):
        if a == "--conc":
            conc = int(sys.argv[i + 1])
        if a == "--out":
            out_path = Path(sys.argv[i + 1])
    print(f"共 {len(jobs)} 个任务，并发 {conc}")
    res = run(jobs, conc=conc)
    out_path.write_text(json.dumps(res, ensure_ascii=False, indent=2), encoding="utf-8")
    ok = sum(1 for r in res if r and r.get("ok"))
    print(f"\n成功 {ok}/{len(res)} → {out_path}")
    return 0 if ok == len(res) else 1


if __name__ == "__main__":
    raise SystemExit(main())
