"""生成 assets/concept/_manifest_2d.json —— 每张交付图的完整可追溯记录。

数据来源全部是**真实生成记录**，不是事后补写：
  * 提示词/模型/尺寸/seed/耗时/原始错误  ← tools/_jobs_batch*.result.json（ms_batch 落盘）
  * 交付图的真实尺寸/字节/背景/留白      ← 现场用 PIL 重新量
  * 公网 URL                              ← assets/concept/_urls_2d.json
  * 用途                                  ← 下面的 INTENT 表（人工声明）

用法: python tools/make_manifest_2d.py
"""
from __future__ import annotations

import json
from pathlib import Path

import numpy as np
from PIL import Image

CONCEPT = Path("assets/concept")
TOOLS = Path("tools")
OUT = CONCEPT / "_manifest_2d.json"

# 交付图 -> (用途：会变成哪件 3D 资产 / 下游怎么用)
INTENT = {
    "40_island_platform_hero.png":
        "新浮空岛地形 · 3/4 视角主图；image-to-3D 的主输入（gen3d 口径：3/4 最能预测三维结构）",
    "41_island_platform_top.png":
        "新浮空岛地形 · 正俯视；多视图 image-to-3D 的第 2 输入，用来定顶部平盘范围与圆盘轮廓",
    "42_island_platform_side.png":
        "新浮空岛地形 · 侧视；多视图 image-to-3D 的第 3 输入，用来定厚度与底部碎块悬挂范围",
    "50_newnpc_front.png":
        "新 NPC「铎」· 正面；image-to-3D 主输入 + auto-rig 绑骨参考（A-Pose）",
    "51_newnpc_side.png":
        "新 NPC「铎」· 侧面；多视图 image-to-3D 辅助，校正前后厚度",
    "52_newnpc_back.png":
        "新 NPC「铎」· 背面；多视图 image-to-3D 辅助，校正背部风衣与岩层包",
    "53_newnpc_concept.png":
        "新 NPC「铎」· 3/4 全身概念稿；给 gen3d 当 image-to-3D 首图，同时用于人工验证设计方向",
    "60_outfit_luxi.png":
        "律析换装『校订者』· 材质重绘的材质参考图（正面全身 A-Pose、平光）；不重新生成网格",
    "61_outfit_aliu.png":
        "阿琉换装『夜场打碟手』· 材质重绘的材质参考图（正面全身 A-Pose、平光）；不重新生成网格",
    "62_outfit_lingyue.png":
        "聆月换装『夜航听风』· 材质重绘的材质参考图（正面全身 A-Pose、平光）；不重新生成网格",
    "54_newnpc_rigpose.png":
        "新 NPC「铎」· 可绑骨站姿参考（A-Pose 双臂张开，开臂度 1.662 / 臂身间隙 263px）。"
        "gen3d 的 auto-rig 输入。v2 服装（短上衣+裸臂，刻意去掉会粘连手臂的长风衣）",
    "_wip/outfit_mat_luxi.png":
        "律析换装 · 纯服装材质参考（无头无手），材质重绘用；纹理/接缝/压纹最清晰的一版",
    "_wip/outfit_mat_aliu.png":
        "阿琉换装 · 纯服装材质参考（无头无手），材质重绘用",
    "_wip/outfit_mat_lingyue.png":
        "聆月换装 · 纯服装材质参考（无头无手），材质重绘用",
}

NOTE = {
    "40_island_platform_hero.png": "3/4 视角主图（batch1 sheet 裁出）。⚠ 41/42 已改为独立生成的真俯视/真侧视，三张不再是同一 sheet 同源",
    "41_island_platform_top.png": "独立生成的真·正俯视（batch6）。sym_tb=0.81/taper=+0.14/bell=1.61 -> TOP；与 40 跨图相关 -0.16，为不同视角",
    "42_island_platform_side.png": "独立生成的真·正侧立面（batch6）。aspect=1.99/taper=-1.00/sym_tb=0.32 -> SIDE；与 40 跨图相关 -0.18，为不同视角",
    "50_newnpc_front.png": "与 51/52 同源（同一 sheet _wip/_npc_div_9001.png 第 1 栏）",
    "51_newnpc_side.png": "与 50/52 同源（同一 sheet 第 2 栏，全图最窄栏=侧面）",
    "52_newnpc_back.png": "与 50/51 同源（同一 sheet 第 3 栏，头部肤色≈0.9%=无脸=背面）",
    "53_newnpc_concept.png": "独立生成（3/4 视角），非 sheet 裁切；与 50/51/52 同一角色设定但非同一张图",
    "60_outfit_luxi.png": "已重新导出：背景 254→255、四边留白→6.1%（原底边仅 2.0%）",
    "61_outfit_aliu.png": "已重新导出：背景→255、四边留白→6.1%",
    "62_outfit_lingyue.png": "已重新导出：背景→255、四边留白→6.1%",
    "54_newnpc_rigpose.png":
        "v2 服装（短上衣+裸臂，刻意去掉长风衣）+ 双臂张开。"
        "⚠ 与 50/51/52 的服装不是同一套（那套是长风衣版本），是专门为通过 auto-rig 重做的姿态参考",
}


def load_results() -> dict:
    """把所有 ms_batch 的落盘记录合并成 filename -> 生成参数。"""
    rec: dict = {}
    for p in sorted(TOOLS.glob("_jobs_batch*.result.json")):
        try:
            rows = json.loads(p.read_text(encoding="utf-8-sig"))
        except Exception:  # noqa: BLE001
            continue
        for r in rows:
            if not isinstance(r, dict) or not r.get("out"):
                continue
            key = Path(r["out"]).name
            rec[key] = {
                "prompt": r.get("prompt", ""),
                "negative": r.get("negative", ""),
                "model": r.get("model", ""),
                "size": r.get("size", ""),
                "seed": r.get("seed"),
                "steps": r.get("steps"),
                "guidance": r.get("guidance"),
                "elapsed_s": r.get("elapsed_s"),
                "task_id": r.get("task_id"),
                "ok": r.get("ok"),
                "error": r.get("error"),
                "note": r.get("note", ""),
                "reconstructed": bool(r.get("reconstructed")),
            }
    return rec


def measure(p: Path) -> dict:
    import hashlib
    h = hashlib.sha1()
    with p.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    im = Image.open(p).convert("RGB")
    W, H = im.size
    arr = np.asarray(im, dtype=np.float32)
    ring = np.concatenate([
        arr[0:3, :, :].reshape(-1, 3), arr[-3:, :, :].reshape(-1, 3),
        arr[:, 0:3, :].reshape(-1, 3), arr[:, -3:, :].reshape(-1, 3),
    ])
    bg = np.median(ring, axis=0)
    d = np.sqrt(((arr - 255.0) ** 2).sum(axis=-1))
    mk = d > 26.0
    ys, xs = np.nonzero(mk)
    if len(xs) == 0:
        return {"size": [W, H], "bytes": p.stat().st_size, "bg_corner": [0, 0, 0],
                "sha1": h.hexdigest()}
    fm = {"left": round(float(xs.min()) / W, 3), "right": round(float(W - 1 - xs.max()) / W, 3),
          "top": round(float(ys.min()) / H, 3), "bottom": round(float(H - 1 - ys.max()) / H, 3)}
    gray = arr @ np.array([0.299, 0.587, 0.114], dtype=np.float32)
    return {
        "size": [W, H], "bytes": p.stat().st_size,
        "sha1": h.hexdigest(),
        "bg_corner_median": [round(float(v), 1) for v in bg],
        "margins": fm,
        "min_margin": round(min(fm.values()), 3),
        "subject_bbox": [int(xs.min()), int(ys.min()), int(xs.max()), int(ys.max())],
        "mean_lum": round(float(gray.mean()), 1),
        "over250_ratio": round(float((gray > 250).mean()), 4),
        "under5_ratio": round(float((gray < 5).mean()), 4),
    }


def main() -> int:
    gen = load_results()
    urls = {}
    up = CONCEPT / "_urls_2d.json"
    if up.exists():
        try:
            urls = json.loads(up.read_text(encoding="utf-8-sig")).get("_files", {})
        except Exception:  # noqa: BLE001
            urls = {}

    # 交付图 -> 源生成记录 key（sheet 裁切的交付图要回溯到 sheet 的 prompt）
    SRC_KEY = {
        "40_island_platform_hero.png": "_island_div_428.png",
        "41_island_platform_top.png": "_island_top_7003.png",
        "42_island_platform_side.png": "_island_side_7101.png",
        "50_newnpc_front.png": "_npc_div_9001.png",
        "51_newnpc_side.png": "_npc_div_9001.png",
        "52_newnpc_back.png": "_npc_div_9001.png",
        "53_newnpc_concept.png": "_npc_34_v1.png",
        "60_outfit_luxi.png": "60_outfit_luxi.png",
        "61_outfit_aliu.png": "61_outfit_aliu.png",
        "62_outfit_lingyue.png": "62_outfit_lingyue.png",
        "54_newnpc_rigpose.png": "_npcv3_tpose_front_9101.png",
        "_wip/outfit_mat_luxi.png": "outfit_mat_luxi.png",
        "_wip/outfit_mat_aliu.png": "outfit_mat_aliu.png",
        "_wip/outfit_mat_lingyue.png": "outfit_mat_lingyue.png",
    }

    items = []
    for name, intent in INTENT.items():
        p = CONCEPT / name
        if not p.exists():
            items.append({"file": name, "MISSING": True})
            continue
        g = gen.get(SRC_KEY.get(name, Path(name).name), {})
        m = measure(p)
        u = urls.get(name, {})
        items.append({
            "file": name,
            "local_path": f"assets/concept/{name}",
            "intent_for_3d": intent,
            "provenance_note": NOTE.get(name, ""),
            "generation": {
                "prompt": g.get("prompt", ""),
                "negative_prompt": g.get("negative", ""),
                "model": g.get("model", ""),
                "requested_size": g.get("size", ""),
                "seed": g.get("seed"),
                "steps": g.get("steps"),
                "guidance_scale": g.get("guidance"),
                "elapsed_s": g.get("elapsed_s"),
                "task_id": g.get("task_id"),
                "api": "POST https://api-inference.modelscope.cn/v1/images/generations "
                       "(X-ModelScope-Async-Mode: true) → GET /v1/tasks/<task_id>",
                "source_sheet": SRC_KEY.get(name, ""),
            },
            "actual": m,
            "provenance_is_reconstructed": bool(g.get("reconstructed")),
            "public_url": u.get("url", ""),
            "public_url_verified": u.get("verified", False),
            "public_url_sha1_match": (
                bool(u.get("verified")) and u.get("sha1") == m.get("sha1")
            ),
            "sha1": m.get("sha1", ""),
        })

    out = {
        "_meta": {
            "title": "2D 概念图清单（art2d 交付）",
            "generated_at": __import__("time").strftime("%Y-%m-%dT%H:%M:%S%z"),
            "api_provider": "ModelScope 魔搭 api-inference（异步图片生成）",
            "api_notes": [
                "能力边界：本账号可用图像模型为 Tongyi-MAI/Z-Image-Turbo（快，8~20s）与 Qwen/Qwen-Image（1262s，弃用）。",
                "重要事实：yangzxo/anima_character_design 与 Tongyi-MAI/Z-Image-Turbo 在相同 seed 下产出**字节完全相同**的图"
                "（SHA256 相同），说明 API 侧未真正加载该 LoRA 权重，不要据此认为‘动漫向 LoRA 已生效’。",
                "宽高限制：宽度必须 <=2048（服务端报 'width must be integer in [64,2048]'），"
                "所以三视图/三面图用 2048x1024 一张 sheet，每栏约 660~680px。",
                "多视图一致性策略：同一主体 → 一张 turnaround sheet 生成后按分隔线裁切，"
                "而不是分别生成，保证几何同源。",
                "后处理：所有交付图统一『背景推白到 255』+『外扩画布保证留白』，"
                "脚本为 tools/finalize_img.py 与 tools/make_final_2d.py。",
            ],
            "verification_caveat":
                "本会话中 read_image 返回内容为 'image omitted to fit request image limits'，"
                "即**无法目视确认画面**。以下 actual.* 全部是 PIL 像素统计，可复核；"
                "但『长得像不像、好不好看、正/侧/背是否错位』属于未验证项，见报告『需要人眼确认』一节。",
            "count": len(items),
        },
        "items": items,
    }
    OUT.write_text(json.dumps(out, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"写入 {OUT}：{len(items)} 条")
    for it in items:
        if it.get("MISSING"):
            print("  MISSING", it["file"])
            continue
        a = it["actual"]
        print(f"  {it['file']:32s} {a['size'][0]}x{a['size'][1]:5d} "
              f"bg={a['bg_corner_median']} min_margin={a['min_margin']} "
              f"url={'OK' if it['public_url_verified'] else 'NO'}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
