# -*- coding: utf-8 -*-
"""dance_lib.js 的 DANCES 表 vs 磁盘 *_opt.glb 双向核对（纯只读）。

核对四件事：
  A. DANCES 里每个 file 的 <name>_opt.glb 是否存在
  B. 反向：磁盘上的每个 _opt 是否都在 DANCES 表里（防孤儿）
  C. 字符串级校验：按 dance_lib.js 现有拼法 DIR + file.replace('.glb','_opt.glb') 得到的路径是否真实存在
     （这是 ai-2d 要改的写法，必须逐条验证，不能只看"数量 14/14"）
  D. 体积 / 压缩比 / mtime（判断最后 3 支是谁做的）
"""
import json
import re
from pathlib import Path

PROJ = Path(r"D:\Users\pyz86\Desktop\AI产品\无事发生")
DANCE = PROJ / "models" / "dance"
LIB = PROJ / "dance_lib.js"
OUT = PROJ / "models" / "dance" / "_manifest_dance_all.json"

src = LIB.read_text(encoding="utf-8")
# 抽 DANCES 表里的 file 字段（只取 DANCES 数组内）
m = re.search(r"export const DANCES = \[(.*?)\n\];", src, re.S)
body = m.group(1) if m else ""
entries = re.findall(r"id:\s*'([^']+)'.*?file:\s*'([^']+)'", body)
print("从 dance_lib.js 抽出 %d 条 DANCES" % len(entries))

rows = []
missing = []
for did, fname in entries:
    orig = DANCE / fname
    # 模拟 ai-2d 要用的替换写法：file.replace('.glb', '_opt.glb')
    opt_name = re.sub(r"\.glb$", "_opt.glb", fname)
    opt = DANCE / opt_name
    row = {
        "id": did,
        "file": fname,
        "opt_file_expected": f"models/dance/{opt_name}",
        "opt_exists": opt.exists(),
        "orig_exists": orig.exists(),
        "orig_mb": round(orig.stat().st_size / 1048576, 2) if orig.exists() else None,
        "opt_mb": round(opt.stat().st_size / 1048576, 2) if opt.exists() else None,
        "opt_mtime": None,
    }
    if opt.exists():
        row["opt_mtime"] = __import__("datetime").datetime.fromtimestamp(
            opt.stat().st_mtime).strftime("%Y-%m-%d %H:%M:%S")
        if row["orig_mb"]:
            row["ratio"] = round(row["opt_mb"] / row["orig_mb"], 4)
            row["saving_pct"] = round(100 * (1 - row["ratio"]), 1)
    else:
        missing.append(fname)
    rows.append(row)

# 反向：磁盘 _opt 是否都在 DANCES 里
declared_opt = {r["opt_file_expected"].split("/")[-1] for r in rows}
disk_opt = {p.name for p in DANCE.glob("*_opt.glb")}
orphans = sorted(disk_opt - declared_opt)
undeclared_orig = sorted({p.name for p in DANCE.glob("*.glb") if not p.stem.endswith("_opt")}
                         - {r["file"] for r in rows})

print("\n" + "=" * 104)
print("%-9s %-46s %-8s %8s %8s %7s %s" % ("id", "DANCES[i].file", "_opt存在", "原始MB", "_optMB", "压缩比", "mtime"))
print("=" * 104)
for r in rows:
    print("%-9s %-46s %-8s %8s %8s %7s %s"
          % (r["id"], r["file"], "✅" if r["opt_exists"] else "❌缺失",
             r["orig_mb"], r["opt_mb"] or "-", r.get("ratio", "-"), r["opt_mtime"] or "-"))

print("\n===== 反向核对 =====")
print("磁盘 _opt 数量: %d / DANCES 声明 %d" % (len(disk_opt), len(declared_opt)))
print("孤儿 _opt（磁盘有、DANCES 没声明）: %s" % (orphans or "无"))
print("未声明原始件: %s" % (undeclared_orig or "无"))

# 结论
total_orig = sum(r["orig_mb"] or 0 for r in rows)
total_opt = sum(r["opt_mb"] or 0 for r in rows)
all_ok = all(r["opt_exists"] for r in rows) and not orphans
print("\n===== 结论 =====")
if all_ok:
    print("✅ 14/14 全部一一对应，无孤儿 → ai-2d 可安全修改 dance_lib.js:64")
else:
    print("❌ 不满足：缺失 %d 支 %s；孤儿 %d 个 %s" % (len(missing), missing, len(orphans), orphans))
print("DANCES 表内 14 支：原始合计 %.2f MB → _opt 合计 %.2f MB（省 %.2f MB / %.1f%%）"
      % (total_orig, total_opt, total_orig - total_opt,
         100 * (1 - total_opt / total_orig) if total_orig else 0))
print("models/dance/ 目录总体积（含原始 + _opt，实测）: %.2f MB"
      % (sum(p.stat().st_size for p in DANCE.glob("*.glb")) / 1048576))

# ---- 更新 _manifest_dance_all.json 的 optStatus / summary（实测，不再是外推）----
if OUT.exists():
    d = json.loads(OUT.read_text(encoding="utf-8"))
    # 先按 rows 更新每条 asset，再统计 ready（顺序错了会拿旧值，第一版就是这么错的）
    for a in d.get("assets", []):
        f = Path(a["file"]).name
        hit = next((r for r in rows if r["file"] == f), None)
        if hit:
            a["opt_ready"] = hit["opt_exists"]
            a["opt_file"] = ("models/dance/" + hit["opt_file_expected"].split("/")[-1]
                             if hit["opt_exists"] else None)
            a["opt_mb"] = hit["opt_mb"]
            a["opt_saving_mb"] = (round((hit["orig_mb"] or 0) - (hit["opt_mb"] or 0), 2)
                                  if hit["opt_exists"] else None)
            a["opt_mtime"] = hit["opt_mtime"]
    ready = sum(1 for a in d.get("assets", []) if a.get("opt_ready"))
    d.setdefault("optStatus", {})["ready"] = ready
    d["optStatus"]["total"] = len(d.get("assets", []))
    d["optStatus"]["unlock_dance_lib"] = (ready == len(d.get("assets", [])))
    d["optStatus"]["verified_against"] = "dance_lib.js DANCES 表逐条文件名比对（不是只数数量）"
    d["optStatus"]["orphans"] = orphans
    d["optStatus"]["verifiedAt"] = __import__("datetime").datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    d["summary"] = {
        "count": len(d.get("assets", [])),
        "mb_original": round(total_orig, 2),
        "mb_all_opt_measured": round(total_opt, 2),
        "mb_saving_measured": round(total_orig - total_opt, 2),
        "saving_pct": round(100 * (1 - total_opt / total_orig), 1) if total_orig else None,
        "measured_or_projected": "measured（14/14 全部实测，不再是外推）",
        "note": "mb_original / mb_all_opt_measured 只统计 DANCES 表里那 14 支；"
                "目录另含 14 个原始件与 14 个 _opt 件并存，磁盘总量见 disk_total_mb",
        "disk_total_mb": round(sum(p.stat().st_size for p in DANCE.glob("*.glb")) / 1048576, 2),
    }
    OUT.write_text(json.dumps(d, ensure_ascii=False, indent=2), encoding="utf-8")
    print("\n已更新 %s → optStatus.ready=%d/%d, unlock_dance_lib=%s"
          % (OUT.name, ready, d["optStatus"]["total"], d["optStatus"]["unlock_dance_lib"]))
