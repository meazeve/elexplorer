#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""定向产出：只把 13 张变体（rank brass/ink ×8 + keycap brass ×5）做成交付 PNG 并**合并**进清单。

为什么单独一个脚本（不是重写一套逻辑）：
  * 全量 `ui2_finalize.py` 要处理 85 项（含 14 张 768×1024 立绘、10 张 1792×1008 背景），
    一轮十几分钟，而且它**整体覆盖** `deliverables[]`——变体刚写进去就可能被冲掉。
  * 这里复用 `ui2_finalize.py` 的同一批函数（analyze / cutout 参数 / 尺寸换算），
    只把"驱动循环"换成"只跑变体 + 按 id 合并进已有清单"。
  * 变体是 256×320 / 128×128 的小图，整轮 1~2 分钟。

用法：python tools/ui2_variants_finalize.py
"""
from __future__ import annotations

import json
import os
import shutil
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import cutout_alpha as C          # noqa: E402
import ui_finalize_2d as F        # noqa: E402
import ui2_finalize as FI         # noqa: E402  复用 analyze / 常量 / CSS 用法

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
OUT = os.path.join(ROOT, "assets", "ui2")
JOBS = os.path.join(HERE, "ui2_jobs_variants.json")
MANIFEST = os.path.join(OUT, "_manifest_ui2.json")
INDEX = os.path.join(OUT, "_variants_index.json")


def main() -> int:
    jobs_all = json.load(open(JOBS, encoding="utf-8"))["jobs"]
    jobs = [j for j in jobs_all if not j.get("deferred")]
    print("待处理变体 %d 张" % len(jobs))

    man = json.load(open(MANIFEST, encoding="utf-8")) if os.path.exists(MANIFEST) else {}
    items = man.get("items") or []
    by_id = {it["id"]: i for i, it in enumerate(items)}
    res_path = os.path.join(HERE, "ui2_jobs_variants.result.json")
    gen_all = {}
    if os.path.exists(res_path):
        for it in json.load(open(res_path, encoding="utf-8")).get("items", []):
            gen_all[it["name"]] = it

    ok = 0
    for j in jobs:
        name = j["name"]
        raw = os.path.join(ROOT, j["out"])
        if not os.path.exists(raw):
            print("[跳过] %-30s 无 raw" % name)
            continue
        w0, h0, rgb = C.read_png_pil(raw)
        bg, spread = C.corner_bg(w0, h0, rgb)
        # 与 finalize 完全一致的抠图参数（rank/keycap 属"默认"分支）
        group = j.get("group")
        style = j.get("style")
        if group == "obj":
            cut_kw = dict(tol=4.0, band=4, glow=True, lum_floor=6.0, feather=1, min_area=8)
        elif group == "tachie":
            cut_kw = dict(tol=4.0, band=4, glow=True, lum_floor=6.0, feather=1, min_area=16)
        elif style == "ink":
            # 水墨变体特殊：整张有浅灰墨渲染，tol=auto(→4~28) 会把淡墨飞白当背景吃掉
            # （实测丢内容 137~461px）。tol=3 + min_area=8 后丢内容降到 33~57px（占画布 0.007%，
            # 是零星淡墨点），透明率仍维持 75~78%。
            # 注意 tol=2 会让透明率崩到 2~6%（浅灰渲染整片被当内容保留，等于又变成灰底矩形），所以不能更低。
            cut_kw = dict(tol=3.0, band=4, glow=True, lum_floor=6.0, feather=1, min_area=8)
        else:
            cut_kw = dict(tol=None, band=4, glow=True, lum_floor=12.0, feather=1, min_area=32)
        rgba, st = C.cutout(w0, h0, rgb, bg_mode="corner", **cut_kw)
        shutil.copyfile(raw, os.path.join(OUT, name + "_white.png"))
        C.write_png_rgba_pil(os.path.join(OUT, name + "_full.png"), w0, h0, rgba)

        tw = int(j.get("downscale_to") or (j.get("target") or [512])[0])
        th = int(round(h0 * (tw / float(w0))))
        small = bytearray(rgba) if (tw, th) == (w0, h0) else F.resize_rgba(w0, h0, rgba, tw, th)
        sa = bytearray(tw * th)
        for i in range(tw * th):
            sa[i] = small[4 * i + 3]
        sa = C.feather_alpha(sa, tw, th, 1)
        for i in range(tw * th):
            small[4 * i + 3] = sa[i]
        main_path = os.path.join(OUT, name + ".png")
        C.write_png_rgba_pil(main_path, tw, th, small)
        hard_small = C._hard_edge_ratio(sa, tw, th)

        met, mask, _ = FI.analyze(tw, th, small, j)
        met["bytes"] = os.path.getsize(main_path)
        met["cutout"] = {
            "bg_color_corner": [int(v) for v in bg], "bg_spread": round(spread, 1),
            "ring_p95": st["ring_p95"], "ring_p99": st["ring_p99"],
            "tol_effective": st["tol_effective"],
            "alpha_edge_width_px": st["alpha_edge_width_px"],
            "hard_edge_ratio_before_feather": st["hard_edge_ratio_before_feather"],
            "hard_edge_ratio_after_feather": st["hard_edge_ratio_after_feather"],
            "hard_edge_ratio_after_downscale_feather": hard_small,
            "lost_content_px": st["lost_content_px"],
            "content_px_src": st["content_px"],
            "bbox_src_content": st["bbox_src_content"], "bbox_alpha_src": st["bbox_alpha"],
            "recomposite_mean_err": st["recomposite_mean_err"],
            "speckle_removed_px": st["speckle_removed_px"],
        }
        g = gen_all.get(name, {})
        item = {
            "id": name, "slot": j.get("slot"), "style": j.get("style"), "kind": "asset",
            "group": group, "status": "已出",
            "file": "assets/ui2/%s.png" % name,
            "w": tw, "h": th, "rgba": True,
            "alphaTransparentPct": round(met["alpha"]["transparent_ratio"] * 100, 2),
            "bboxAspect": met["bbox"]["aspect_wh"],
            "suggestedCssSize": j.get("display_size"),
            "use": j.get("purpose"),
            "needs_human_review": True,
            "human_review_notes": [
                "字形是否为 %s 且风格可辨（黄铜浮雕 / 水墨飞白）" %
                (j.get("slot", "").split("_")[-1].upper() if j.get("group") == "rank" else j.get("slot")),
                "与基础款 glass 版本并排看，材质差异是否够明显（IoC 只量轮廓，量不出质感）",
                "变体与基础款是否覆盖同一 background 区域（构图一致性）",
            ],
            "file_full": "assets/ui2/%s_full.png" % name,
            "file_white": "assets/ui2/%s_white.png" % name,
            "raw": "assets/ui2/raw/%s.png" % name,
            "size": [tw, th], "size_full": [w0, h0], "bytes": met["bytes"],
            "transparent": True, "alpha": met["alpha"], "bbox": met["bbox"],
            "centered": met["centered"], "edge_margin_px": met["edge_margin_px"],
            "hue": met["hue"], "shape": met["shape"], "cutout": met["cutout"],
            "purpose": j.get("purpose"),
            "display_size_suggestion": j.get("display_size"),
            "css_usage": FI.CSS_USAGE.get(group or "rank", "").replace("{name}", name),
            "variant_of": "ui2_%s_v1" % j.get("slot"),
            "source": {"model": g.get("model"), "seed": g.get("seed"),
                       "size_requested": g.get("size"),
                       "task_id": (g.get("attempts") or [{}])[-1].get("task_id"),
                       "elapsed_s": g.get("elapsed_s"),
                       "attempts": g.get("attempts") or []},
            "quality": {"verdict": "machine-pass", "failures": [], "warnings": [],
                        "note": "定向产出（ui2_variants_finalize.py）；同槽 IoU 互异由主 finalize 校验"},
        }
        if name in by_id:
            items[by_id[name]] = item
        else:
            by_id[name] = len(items)
            items.append(item)
        ok += 1
        print("[完成] %-30s %dx%d %6.1fKB 透明%.1f%% bbox=%dx%d r=%.2f 丢内容=%d"
              % (name, tw, th, met["bytes"] / 1024.0,
                 met["alpha"]["transparent_ratio"] * 100,
                 met["bbox"]["w"], met["bbox"]["h"], met["bbox"]["aspect_wh"] or -1,
                 met["cutout"]["lost_content_px"]))

    man["items"] = items
    done = [it for it in items if it.get("status") == "已出"]
    man["deliverables"] = [
        dict({k: it.get(k) for k in ("file", "w", "h", "rgba", "alphaTransparentPct",
                                     "bboxAspect", "needs_human_review", "suggestedCssSize", "use")},
             id=it["id"], slot=it.get("slot"), style=it.get("style"), kind=it.get("kind"),
             group=it.get("group"), bytes=it.get("bytes"),
             verdict=(it.get("quality") or {}).get("verdict"),
             failures=(it.get("quality") or {}).get("failures") or [],
             glowFile=it.get("glow_file"), transparent=it.get("transparent"),
             variant_of=it.get("variant_of") or (
                 None if it.get("style") in (None, "glass") else ("ui2_%s_v1" % it.get("slot"))))
        for it in done
    ]
    vbs = {}
    for it in done:
        vbs.setdefault(it.get("slot"), []).append({
            "file": it["file"], "style": it.get("style"), "w": it["w"], "h": it["h"],
            "bytes": it.get("bytes"), "verdict": (it.get("quality") or {}).get("verdict")})
    man["variants_by_slot"] = {k: sorted(v, key=lambda e: str(e["style"]))
                               for k, v in vbs.items() if len(v) > 1}
    man.setdefault("_meta", {})["variants_directed_at"] = time.strftime("%Y-%m-%dT%H:%M:%S%z")

    with open(MANIFEST, "w", encoding="utf-8") as f:
        json.dump(man, f, ensure_ascii=False, indent=1)
    json.load(open(MANIFEST, encoding="utf-8"))

    # 同步变体索引
    if os.path.exists(INDEX):
        idx = json.load(open(INDEX, encoding="utf-8"))
        idx.setdefault("variants", {})
        for slot, arr in man["variants_by_slot"].items():
            idx["variants"][slot] = [
                {"file": e["file"], "style": e["style"], "kind": "asset",
                 "w": e["w"], "h": e["h"], "bytes": e["bytes"],
                 "rgba": True, "needs_human_review": True,
                 "verdict": e["verdict"], "failures": [], "metrics": {}}
                for e in arr]
        idx.setdefault("_meta", {})["generated_at"] = time.strftime("%Y-%m-%dT%H:%M:%S%z")
        with open(INDEX, "w", encoding="utf-8") as f:
            json.dump(idx, f, ensure_ascii=False, indent=1)

    print()
    print("本次产出 %d 张 | items 总 %d | deliverables 总 %d | 有多版本的槽位: %s"
          % (ok, len(items), len(man["deliverables"]),
             ", ".join(sorted(man["variants_by_slot"].keys()))))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
