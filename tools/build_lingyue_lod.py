# -*- coding: utf-8 -*-
"""聆月 LOD 流水线：Blender 减面 → 剔孤儿 → 贴图降采样 → 产出 *_lod.glb。

每一步都调用已有工具，不重复实现：
  1. tools/npc_blender_tool.py decimate --tri-target 120000   （Blender 重导出，顺带丢掉未引用数据）
  2. tools/glb_strip_orphans.py                               （兜底：确认无死数据）
  3. tools/glb_texture_downscale.py --size 1536               （贴图降采样 + 像素差异量化）

原文件只读不改，产出统一加 _lod 后缀。

用法：
  python tools/build_lingyue_lod.py [--tri-target 120000] [--tex-size 1536] [--only idle,walk]
"""
import argparse
import json
import os
import subprocess
import sys
import time
from pathlib import Path

BLENDER = r"D:\Program Files\Blender Foundation\Blender 5.3\blender.exe"
PY = sys.executable
TOOLS = Path(__file__).parent
ROOT = TOOLS.parent

FILES = [
    "lingyue_rigged.glb",
    "lingyue_idle_animation.glb",
    "lingyue_walk_animation.glb",
    "lingyue_talking_animation.glb",
    "lingyue_pickup_animation.glb",
]


def run(cmd, label):
    t0 = time.time()
    p = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace")
    dt = time.time() - t0
    ok = p.returncode == 0
    print("  [%s] %s  %.1fs" % ("ok" if ok else "FAIL", label, dt))
    if not ok:
        print("    stdout tail:", (p.stdout or "")[-600:])
        print("    stderr tail:", (p.stderr or "")[-600:])
    return ok, dt, p


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--tri-target", type=int, default=120000)
    ap.add_argument("--tex-size", type=int, default=1536)
    ap.add_argument("--fps", type=float, default=60,
                    help="Blender 场景帧率；必须与源动画采样率一致，否则 clip 时长会被量化")
    ap.add_argument("--only", default="")
    ap.add_argument("--tmpdir", default=None)
    args = ap.parse_args()
    only = [s.strip() for s in args.only.split(",") if s.strip()]
    tmp = Path(args.tmpdir or os.environ.get("TEMP", "."))
    report = {"tri_target": args.tri_target, "tex_size": args.tex_size, "files": []}

    for name in FILES:
        if only and not any(o in name for o in only):
            continue
        src = ROOT / "models" / "rigged" / name
        stem = name[:-4]
        out_lod = ROOT / "models" / "rigged" / (stem + "_lod.glb")
        step1 = tmp / (stem + "_step1_decimate.glb")
        step2 = tmp / (stem + "_step2_strip.glb")
        step3 = tmp / (stem + "_step3_tex.glb")
        print("== %s" % name)
        rec = {"src": str(src), "out": str(out_lod)}

        ok, dt, _ = run([BLENDER, "-b", "--factory-startup", "--python",
                         str(TOOLS / "npc_blender_tool.py"), "--", "decimate",
                         "--in", str(src), "--out", str(step1),
                         "--tri-target", str(args.tri_target),
                         "--fps", str(args.fps)], "blender decimate")
        rec["decimate_seconds"] = round(dt, 1)
        if not ok or not step1.exists():
            rec["error"] = "decimate 失败"
            report["files"].append(rec)
            continue

        ok2, _, _ = run([PY, str(TOOLS / "glb_strip_orphans.py"),
                         "--in", str(step1), "--out", str(step2),
                         "--report", str(tmp / (stem + "_strip.json"))], "strip orphans")
        rec["strip_ok"] = ok2
        if not ok2 or not step2.exists():
            rec["error"] = "strip 失败"
            report["files"].append(rec)
            continue

        ok3, _, _ = run([PY, str(TOOLS / "glb_texture_downscale.py"),
                         "--in", str(step2), "--out", str(step3),
                         "--size", str(args.tex_size),
                         "--report", str(tmp / (stem + "_tex.json"))], "texture downscale")
        rec["tex_ok"] = ok3
        if not ok3 or not step3.exists():
            rec["error"] = "贴图处理失败"
            report["files"].append(rec)
            continue

        # 4) 动画原样移植（把源的 animations 搬回来，保证通道/关键帧/时长与源一致）
        ok4, _, _ = run([PY, str(TOOLS / "glb_transplant_anim.py"),
                         "--lod", str(step3), "--src", str(src), "--out", str(out_lod),
                         "--report", str(tmp / (stem + "_transplant.json"))], "transplant anim")
        rec["transplant_ok"] = ok4
        if not ok4 or not out_lod.exists():
            rec["error"] = "动画移植失败"
            report["files"].append(rec)
            continue

        rec["src_bytes"] = src.stat().st_size
        rec["lod_bytes"] = out_lod.stat().st_size
        rec["src_mb"] = round(rec["src_bytes"] / 1048576, 2)
        rec["lod_mb"] = round(rec["lod_bytes"] / 1048576, 2)
        # 汇总贴图像素差异
        tex_rep = tmp / (stem + "_tex.json")
        if tex_rep.exists():
            t = json.loads(tex_rep.read_text(encoding="utf-8"))
            rec["texture"] = {"target": t["target_size"],
                              "metrics": [m for m in t["metrics"] if not m.get("skipped")]}
        report["files"].append(rec)

    out_rep = tmp / "lingyue_lod_report.json"
    out_rep.write_text(json.dumps(report, ensure_ascii=False, indent=1), encoding="utf-8")
    print("report →", out_rep)
    return 0


if __name__ == "__main__":
    sys.exit(main())
