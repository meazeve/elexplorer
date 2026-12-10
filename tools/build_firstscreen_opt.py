# -*- coding: utf-8 -*-
"""首屏 6 个 glb 的贴图瘦身批处理：产出 *_opt.glb + 汇总对比表。

用法：python tools/build_firstscreen_opt.py [--size 1024]
"""
import argparse
import json
import os
import subprocess
import sys
from pathlib import Path

PY = sys.executable
TOOLS = Path(__file__).parent
ROOT = TOOLS.parent

FILES = [
    "models/dance/luxi_dance_Hip_Hop_Dancing.glb",
    "models/opening/luxi.glb",
    "models/opening/aliu.glb",
    "models/opening/lingyue.glb",
    "models/opening/note_full.glb",
    "models/opening/shard.glb",
]


def all_dance_sources():
    """models/dance 下所有源 dance glb（排除已产出的 _opt）"""
    d = ROOT / "models" / "dance"
    return sorted(str(p.relative_to(ROOT)).replace("\\", "/")
                  for p in d.glob("*.glb") if not p.stem.endswith("_opt"))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--size", type=int, default=1024)
    ap.add_argument("--report", default=None)
    ap.add_argument("--set", default="first",
                    choices=["first", "dance-all", "dance-rest"],
                    help="first=首屏那 6 个；dance-all=14 支舞全跑；dance-rest=除已产出的之外")
    args = ap.parse_args()
    tmp = Path(os.environ.get("TEMP", "."))
    if args.set == "first":
        targets = list(FILES)
    else:
        dance = all_dance_sources()
        if args.set == "dance-all":
            targets = dance
        else:
            targets = [f for f in dance if not (ROOT / f).with_name(
                (ROOT / f).stem + "_opt.glb").exists()]
    print("目标文件数:", len(targets))
    rows = []
    for rel in targets:
        src = ROOT / rel
        if not src.exists():
            print("缺失:", src)
            continue
        dst = src.with_name(src.stem + "_opt.glb")
        rep_path = tmp / (src.stem + "_opt_rep.json")
        print("== %s" % rel)
        p = subprocess.run([PY, str(TOOLS / "glb_texture_downscale.py"),
                            "--in", str(src), "--out", str(dst),
                            "--size", str(args.size), "--report", str(rep_path)],
                           capture_output=True, text=True, encoding="utf-8", errors="replace")
        ok = p.returncode == 0 and dst.exists()
        print("   [%s]" % ("ok" if ok else "FAIL"))
        if not ok:
            print("   ", (p.stderr or p.stdout)[-500:])
            continue
        r = json.loads(rep_path.read_text(encoding="utf-8"))
        rows.append({
            "src": rel,
            "opt": str(dst.relative_to(ROOT)).replace("\\", "/"),
            "src_mb": r["src_mb"], "opt_mb": r["dst_mb"], "saved_mb": r["saved_mb"],
            "metrics": [m for m in r["metrics"] if not m.get("skipped")],
            "bin_verify": r.get("bin_verify"),
        })

    total_src = sum(x["src_mb"] for x in rows)
    total_opt = sum(x["opt_mb"] for x in rows)
    summary = {"target_size": args.size, "rows": rows,
               "total_src_mb": round(total_src, 2), "total_opt_mb": round(total_opt, 2),
               "total_saved_mb": round(total_src - total_opt, 2),
               "total_saved_pct": round(100.0 * (1 - total_opt / max(1e-9, total_src)), 1)}
    out = Path(args.report) if args.report else (tmp / "firstscreen_opt.json")
    out.write_text(json.dumps(summary, ensure_ascii=False, indent=1), encoding="utf-8")
    print("summary ->", out)
    print("总计 %.2f MB -> %.2f MB (省 %.2f MB / %.1f%%)"
          % (total_src, total_opt, total_src - total_opt, summary["total_saved_pct"]))
    return 0


if __name__ == "__main__":
    sys.exit(main())
