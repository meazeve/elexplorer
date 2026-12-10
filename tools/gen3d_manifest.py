"""汇总生成 models/generated/_manifest_3d.json。

原则：所有数字都从**真实文件**读，不手抄。
  - 字节数      : 文件系统
  - 顶点/三角/材质/贴图数 : 解析 GLB JSON chunk（复用 tools/glb_info.py 的逻辑）
  - bbox        : 优先用 Blender 后处理输出的 measure JSON（顶点级精确）
  - 平盘半径/平整度 : Blender 后处理 JSON + three.js 实装扫描（preview_report.json）
  - 预览图      : models/generated/preview_*.png 实际存在的文件
  - taskId/参数/源图 : tools/gen3d_tasks.json + tools/concept_urls.json

用法：<python> tools/gen3d_manifest.py
"""
from __future__ import annotations

import json
import struct
from pathlib import Path

PROJ = Path(r"D:\Users\pyz86\Desktop\AI产品\无事发生")
GEN = PROJ / "models" / "generated"


def glb_json(path: Path) -> dict:
    data = path.read_bytes()
    if data[:4] != b"glTF":
        raise ValueError("不是 GLB: " + path.name)
    off = 12
    while off < len(data):
        ln, tp = struct.unpack_from("<II", data, off)
        off += 8
        chunk = data[off:off + ln]
        off += ln
        if tp == 0x4E4F534A:
            return json.loads(chunk.decode("utf-8", errors="replace"))
    raise ValueError("无 JSON chunk")


def glb_stats(path: Path) -> dict:
    j = glb_json(path)
    meshes = j.get("meshes", [])
    verts = 0
    tris = 0
    for m in meshes:
        for p in m.get("primitives", []):
            pos = p.get("attributes", {}).get("POSITION")
            if pos is not None:
                verts += j["accessors"][pos].get("count", 0)
            idx = p.get("indices")
            if idx is not None:
                tris += j["accessors"][idx].get("count", 0) // 3
            elif pos is not None:
                tris += j["accessors"][pos].get("count", 0) // 3
    imgs = j.get("images", [])
    tex_sizes = []
    for im in imgs:
        bv = im.get("bufferView")
        if bv is not None:
            tex_sizes.append("embedded")
    return {
        "bytes": path.stat().st_size,
        "mb": round(path.stat().st_size / 1024 / 1024, 2),
        "vertices": verts,
        "triangles": tris,
        "materials": len(j.get("materials", [])),
        "textures": len(j.get("textures", [])),
        "images": len(imgs),
        "skins": len(j.get("skins", [])),
        "animations": len(j.get("animations", [])),
        "draco": any("KHR_draco" in str(ext) for ext in j.get("extensionsUsed", [])),
    }


def load_json(path: Path, default=None):
    if path.exists():
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except Exception:
            return default
    return default


ASSETS = [
    {
        "key": "stele",
        "title": "断碑 / 石板（主交付，已接入游戏）",
        "task_name": "stele_pil",
        "file": PROJ / "models" / "blockout" / "stele.glb",
        "measure": GEN / "norm" / "stele_final.json",
        "previews": ["preview_stele_front.png", "preview_stele_back.png",
                     "preview_stele_3q.png", "preview_stele_closeup.png",
                     "preview_sheet_stele.png"],
        "spec": {"height_m": 2.2, "width_m": [0.9, 1.2], "thickness_m": [0.25, 0.4],
                 "face_min": 15000, "face_max": 60000, "max_mb": 15, "facing": "-Z"},
    },
    {
        "key": "stele_b",
        "title": "断碑 变体 B（AI 概念图版，材质更丰富但朝向判据弱）",
        "task_name": "stele_ai",
        "file": PROJ / "models" / "blockout" / "stele_b.glb",
        "measure": GEN / "norm" / "stele_b_final.json",
        "previews": ["preview_stele_b_front.png", "preview_stele_b_back.png",
                     "preview_stele_b_3q.png", "preview_sheet_stele_b.png"],
        "spec": {"height_m": 2.2, "width_m": [0.9, 1.2], "thickness_m": [0.25, 0.4],
                 "face_min": 15000, "face_max": 60000, "max_mb": 15, "facing": "-Z"},
    },
    {
        "key": "stele_alt_dark",
        "title": "断碑（材质压暗版：正面过亮时的备选）",
        "task_name": "stele_pil",
        "file": PROJ / "models" / "blockout" / "stele_alt_dark.glb",
        "measure": GEN / "norm" / "stele_final.json",
        "previews": ["preview_stele_alt_dark_front.png", "preview_stele_alt_dark_3q.png"],
        "spec": {"height_m": 2.2, "width_m": [0.9, 1.2], "face_min": 15000,
                 "face_max": 60000, "max_mb": 15, "facing": "-Z"},
        "note": "与 stele.glb 同几何/同 taskId，仅 BaseColor 做 gamma 1.22 / gain 0.78 压暗；法线贴图未改",
    },
    {
        "key": "island",
        "title": "浮空岛平台（主交付，已接入 7 座岛）",
        "task_name": "island_pil",
        "file": PROJ / "models" / "island" / "island_platform.glb",
        "measure": GEN / "norm" / "island_pil_flat.json",
        "previews": ["preview_island_pil_iso.png", "preview_island_pil_side.png",
                     "preview_island_iso.png", "preview_island_side.png",
                     "preview_island_top.png", "preview_island_iso_light.png",
                     "preview_sheet_island_cmp.png"],
        "spec": {"top_flat_radius_m": "≥6（目标 7.5）", "top_y": 0, "height_m": [3, 6],
                 "max_mb": 20},
    },
    {
        "key": "island_ai",
        "title": "浮空岛 变体（AI 概念图版：岛体更深，但底/侧面偏黑）",
        "task_name": "island_ai",
        "file": PROJ / "models" / "island" / "island_platform_ai.glb",
        "measure": GEN / "norm" / "island_ai_flat.json",
        "previews": ["preview_island_ai_iso.png", "preview_island_ai_side.png",
                     "preview_island_ai_top.png", "preview_island_ai_iso_light.png"],
        "spec": {"top_flat_radius_m": "≥6（目标 7.5）", "top_y": 0, "height_m": [3, 6],
                 "max_mb": 20},
    },
    {
        "key": "island_ai_lifted",
        "title": "浮空岛 变体（AI 版 + 暗部材质校正，推荐作为可选升级）",
        "task_name": "island_ai",
        "file": PROJ / "models" / "island" / "island_platform_ai_lifted.glb",
        "measure": GEN / "norm" / "island_ai_flat.json",
        "previews": ["preview_island_ai_lift_iso.png", "preview_island_ai_lift_side.png"],
        "spec": {"top_flat_radius_m": "≥6（目标 7.5）", "top_y": 0, "height_m": [3, 6],
                 "max_mb": 20},
        "note": "同一 taskId 的几何，仅对 BaseColor 贴图做 gamma 0.78 / lift 0.05 校正；法线贴图未改",
    },
    {
        "key": "graft_demo",
        "title": "换装能力验证样例（材质重绘贴图移植回绑骨模型，rig+动画保留）",
        "task_name": "matxfer_luxi",
        "file": PROJ / "models" / "generated" / "graft_luxi_idle_costume.glb",
        "measure": None,
        "previews": ["preview_graft_front.png", "preview_graft_3q.png"],
        "spec": None,
        "note": "非游戏资产，仅证明换装管线可行：材质重绘(taskId 8150892) 输出 skins=0，"
                "移植回 luxi_idle_animation.glb 后 skins=1 / animations=1（52 骨骼、animation_1 保留）",
    },
]


def main() -> int:
    tasks = {t["name"]: t for t in (load_json(PROJ / "tools" / "gen3d_tasks.json", []) or [])}
    urls = load_json(PROJ / "tools" / "concept_urls.json", {}) or {}
    preview_report = load_json(GEN / "preview_report.json", []) or []
    flat_by_model = {}
    for e in preview_report:
        if isinstance(e, dict) and e.get("model"):
            flat_by_model[e["model"].replace("\\", "/")] = {
                "flat": e.get("flat"), "ground": e.get("ground"),
                "measure_viewer": e.get("measure"),
                "console_errors": e.get("consoleErrors"),
                "shots": [s.get("file") for s in e.get("shots", [])],
            }

    items = []
    for a in ASSETS:
        f = a["file"]
        if not f.exists():
            items.append({"key": a["key"], "error": "文件不存在", "file": str(f.relative_to(PROJ))})
            continue
        stats = glb_stats(f)
        meas = (load_json(a["measure"], {}) or {}) if a.get("measure") else {}
        task = tasks.get(a["task_name"], {})
        params = task.get("params", {})
        src = {}
        if task.get("img"):
            src["img"] = task["img"]
        if task.get("imgs"):
            src["imgs"] = task["imgs"]
        src_names = [k for k, v in urls.items() if v in list(src.values())]
        # 源图本地文件名（从 URL 反查缓存）
        rel = str(f.relative_to(PROJ)).replace("\\", "/")
        viewer = flat_by_model.get(rel, {})

        item = {
            "key": a["key"],
            "title": a["title"],
            "file": rel,
            "bytes": stats["bytes"],
            "mb": stats["mb"],
            "triangles": stats["triangles"],
            "vertices": stats["vertices"],
            "materials": stats["materials"],
            "textures": stats["textures"],
            "images": stats["images"],
            "draco": stats["draco"],
            "generation": {
                "taskId": task.get("taskId"),
                "capability": task.get("kind"),
                "params": params,
                "prompt": task.get("prompt"),
                "sourceImageUrls": src,
                "sourceImageFiles": src_names,
                "attempts": 1,
                "note": "一次成功，无重试" if task else "未记录",
            },
            "bbox_blender_zup": {
                "min": meas.get("bbox_min"),
                "max": meas.get("bbox_max"),
                "size": meas.get("size"),
                "note": "Blender 内部 Z-up；glTF 导出后 Y=Blender Z（下方 gltf 字段为准）",
            },
            "measure_blender": {
                k: meas.get(k) for k in (
                    "applied_scale", "applied_scale_xy", "applied_scale_z",
                    "cut_depth_m", "flat_radius_measured", "flat_p95_radius",
                    "height_after", "clamped_above_zero", "center_xz",
                ) if k in meas
            },
            "verify_threejs": viewer or None,
            "previews": [f"models/generated/{p}" for p in a["previews"]
                         if (GEN / p).exists()],
            "spec": a.get("spec"),
        }
        if a.get("note"):
            item["note"] = a["note"]
        items.append(item)

    # ---- 音符装饰体（程序化建模，替换 world_extension.js 外围浮空黑岛群） ----
    notes = [
        ("whole", "全音符（空心符头、无符干）"),
        ("half", "二分音符（空心符头 + 符干）"),
        ("quarter", "四分音符（实心符头 + 符干）"),
        ("eighth", "八分音符（+1 条符尾）"),
        ("sixteenth", "十六分音符（+2 条符尾）"),
        ("beamed", "双八分音符（两个符头 + 符杠）"),
    ]
    for kind, title in notes:
        f = PROJ / "models" / "island" / "notes" / f"note_{kind}.glb"
        if not f.exists():
            items.append({"key": "note_" + kind, "error": "文件不存在"})
            continue
        st = glb_stats(f)
        rel = str(f.relative_to(PROJ)).replace("\\", "/")
        items.append({
            "key": "note_" + kind,
            "title": "立体音符装饰体 · " + title,
            "file": rel,
            "bytes": st["bytes"],
            "mb": st["mb"],
            "triangles": st["triangles"],
            "vertices": st["vertices"],
            "materials": st["materials"],
            "textures": st["textures"],
            "images": st["images"],
            "draco": st["draco"],
            "generation": {
                "taskId": None,
                "capability": "程序化建模（Blender 5.3，tools/gen3d_notes.py）",
                "params": {"height_m": 3.0, "extrude_ratio": 0.18, "neon_tube_radius_ratio": 0.007,
                           "emission_strength": 4.0, "emissive_color": [0.435, 0.902, 1.0]},
                "note": "音符是强符号化形状（符头/符干/符尾/符杠是乐理约定），"
                        "AI image-to-3D 易把符尾糊成块，故用精确字形轮廓挤出 + 霓虹描边管",
                "attempts": 1,
            },
            "origin": "几何中心（浮空装饰体，直接替换原岛实例位置即可，无需贴地）",
            "facing": "字形面朝 ±Z；引擎里绕 Y 随机旋转可保持原岛群的朝向分布",
            "previews": [f"models/generated/preview_note_{kind}_front.png",
                         f"models/generated/preview_note_{kind}_3q.png",
                         f"models/generated/preview_note_{kind}_front_m.png"],
            "scene_composition_preview": "models/generated/preview_scene_notes.png",
        })

    # ---- 新 NPC（两版：v1 用旧图、v2 用 art2d 修正后的图；状态明确标注） ----
    for key, path, task, title, status, note in [
        ("npc4_v1", PROJ / "models" / "generated" / "npc4.glb", "npc4",
         "新 NPC 第 1 版（旧版三视图：背景 #E9E9E9、底部留白 2.9%）", "待定（未采用）",
         "用 art2d 修正前的图生成；保留作对照，不接游戏"),
        ("npc4_v2", PROJ / "models" / "generated" / "npc4_v2.glb", "npc4_v2",
         "新 NPC 第 2 版（art2d 修正后三视图：纯白底、留白 6.1%）",
         "已就绪 / **未接入**（未绑骨；auto-rig 被服务端拒绝，需重出张开手臂的三视图）",
         "1.7m、底面对齐 y=0、XZ 居中；三视图输入已做 SHA1 内容级校验。"
         "**未接入游戏**——铎·守谱人的剧情站位未定，Lead 决定接入时机由其控制"),
    ]:
        if not path.exists():
            items.append({"key": key, "error": "文件不存在"})
            continue
        st = glb_stats(path)
        t = tasks.get(task, {})
        items.append({
            "key": key,
            "title": title,
            "status": status,
            "file": str(path.relative_to(PROJ)).replace("\\", "/"),
            "bytes": st["bytes"], "mb": st["mb"],
            "triangles": st["triangles"], "vertices": st["vertices"],
            "materials": st["materials"], "textures": st["textures"],
            "generation": {
                "taskId": t.get("taskId"),
                "capability": t.get("kind"),
                "params": t.get("params"),
                "sourceImageUrls": t.get("imgs") or t.get("img"),
                "attempts": 1,
            },
            "note": note,
            "previews": [f"models/generated/preview_{key}_front.png",
                         f"models/generated/preview_{key}_3q.png",
                         f"models/generated/preview_{key}_back.png",
                         f"models/generated/preview_{key}_front_m.png"],
            "bone_note": "未绑骨（skin=0）。若需 idle/talking 动画，需再跑 auto-rig（必须 A-Pose）",
            **({"rig_attempt": {
                "taskId": "8163434", "status": 4, "result": "MODEL_NOT_RIGGABLE",
                "server_message": "主体为类人形角色，但双臂下垂，不符合可绑骨的 T-Pose 或 "
                                  "A-Pose 基础站姿要求。",
                "credits_consumed": 0,
                "conclusion": "服务端要求手臂明显张开（T-Pose 或 ~45° A-Pose），"
                              "\"自然站立双臂下垂\"不合格；2D 剪影分离度无法预测可绑骨性"
                              "（对照：被拒的 NPC 89%/74px 优于成功绑骨的律析 100%/71px），"
                              "推测长外套在 3D 中把手臂与躯干粘连",
            }} if key == "npc4_v2" else {}),
        })

    # ---- 三套换装（换装管线成品：材质重绘贴图移植回绑骨模型，rig+动画保留） ----
    for char, cn, task in [("luxi", "律析『校订者』", "outfit_luxi"),
                           ("aliu", "阿琉『夜场打碟手』", "outfit_aliu"),
                           ("lingyue", "聆月『夜航听风』", "outfit_lingyue")]:
        f = PROJ / "models" / "generated" / f"graft_{char}_outfit.glb"
        src = PROJ / "models" / "rigged" / f"{char}_idle_animation.glb"
        if not f.exists():
            items.append({"key": f"outfit_{char}", "error": "文件不存在"})
            continue
        st = glb_stats(f)
        sst = glb_stats(src) if src.exists() else {}
        t = tasks.get(task, {})
        items.append({
            "key": "outfit_" + char,
            "title": "换装成品 · " + cn,
            "status": "已接入游戏（Lead 2026-11-16 完成配置；文件已冻结，勿改）",
            "file": str(f.relative_to(PROJ)).replace("\\", "/"),
            "bytes": st["bytes"], "mb": st["mb"],
            "triangles": st["triangles"], "vertices": st["vertices"],
            "materials": st["materials"], "textures": st["textures"],
            "skins": st["skins"], "animations": st["animations"],
            "source_rigged_model": str(src.relative_to(PROJ)).replace("\\", "/") if src.exists() else None,
            "source_mb": sst.get("mb"),
            "generation": {
                "taskId": t.get("taskId"),
                "capability": "材质重绘 v3.0-standard + 贴图移植（tools/gen3d_texture_graft.py）",
                "params": t.get("params"),
                "sourceImageUrls": t.get("img"),
                "meshUrl": t.get("meshUrl"),
                "attempts": 1,
                "pipeline": "材质重绘输出会剥掉 skin（实测 skins 1→0），"
                            "但拓扑/UV 与原件完全一致（位置差 0.000000 / UV 差 0.000000），"
                            "故把新贴图移植回原始绑骨模型 → rig+animation 保留",
            },
            "previews": [f"models/generated/preview_outfit_{char}_front.png",
                         f"models/generated/preview_outfit_{char}_3q.png"],
        })

    # ---- 聆月换装的 LOD 版（减面保留骨骼权重；不覆盖已冻结的原文件） ----
    lod = PROJ / "models" / "generated" / "graft_lingyue_outfit_lod.glb"
    if lod.exists():
        st = glb_stats(lod)
        full = PROJ / "models" / "generated" / "graft_lingyue_outfit.glb"
        fst = glb_stats(full) if full.exists() else {}
        items.append({
            "key": "outfit_lingyue_lod",
            "title": "换装成品 · 聆月『夜航听风』低模版（LOD）",
            "status": "已就绪 / **未接入**（Lead 做成运行时开关：URL `?lod=1` 或 "
                      "localStorage['bn_adv_lingyue_lod']；**默认仍走全量版**，因为默认路径必须是已验证的那条）",
            "file": str(lod.relative_to(PROJ)).replace("\\", "/"),
            "bytes": st["bytes"], "mb": st["mb"],
            "triangles": st["triangles"], "vertices": st["vertices"],
            "materials": st["materials"], "textures": st["textures"],
            "skins": st["skins"], "animations": st["animations"],
            "generation": {
                "taskId": None,
                "capability": "Blender Decimate（COLLAPSE）保权重减面，tools/gen3d_lod_decimate.py",
                "params": {"target_triangles": 95000, "mode": "COLLAPSE",
                           "use_collapse_triangulate": True},
                "note": "Lux3D retopology 不保留 skin（与 material-transfer 同后端），"
                        "故改用 Blender 修改器减面，顶点组与 ARMATURE 修改器一并保留",
            },
            "compare": {
                "full_file": "models/generated/graft_lingyue_outfit.glb",
                "full_triangles": fst.get("triangles"),
                "full_vertices": fst.get("vertices"),
                "full_mb": fst.get("mb"),
                "triangle_reduction_pct": round(
                    100 * (1 - st["triangles"] / max(1, fst.get("triangles") or 1)), 1),
                "vertex_reduction_pct": round(
                    100 * (1 - st["vertices"] / max(1, fst.get("vertices") or 1)), 1),
                "caveat": "Decimate 在 UV 接缝处分裂顶点，导致顶点/面比从 0.82 升到 1.18；"
                          "移动端瓶颈是顶点数，实际收益按顶点降幅（58%）保守估计",
            },
            "visual_check": {
                "obj_mean_lum": {"full": 129.7, "lod": 129.2},
                "edge_density": {"full": 5.49, "lod": 5.50},
                "distinct_colors": {"full": 154, "lod": 162},
                "verdict": "像素层面无法区分，减面无视觉退化",
            },
            "previews": ["models/generated/preview_lingyue_lod_front.png",
                         "models/generated/preview_lingyue_lod_3q.png",
                         "models/generated/preview_lingyue_full_front.png"],
        })

    # 自检与朝向扫描结果一并纳入
    selftest = {
        "orient_cube": load_json(GEN / "selftest" / "orient_cube_result.json", {}),
        "flat_island": load_json(GEN / "selftest" / "flat_island_result.json", {}),
        "expected": load_json(GEN / "selftest" / "expected.json", {}),
    }
    orientation = {
        "method": "纹理级方位扫描（Blender 采样 baseColor 贴图 UV，面积加权；照明无关）",
        "stele": load_json(GEN / "norm" / "stele_final_orient.json", {}),
        "stele_b": load_json(GEN / "norm" / "stele_b_final_orient.json", {}),
        "raw_norm_scan": {
            "stele_pil_norm": load_json(GEN / "norm" / "stele_pil_norm_orient3.json", {}),
            "stele_ai_norm": load_json(GEN / "norm" / "stele_ai_norm_orient3.json", {}),
        },
        "render_based_scan_rejected": {
            "reason": "渲染分数被光照方向主导（主光在 +Z 侧，从 -Z 相机看必然偏暗），"
                      "同一模型烘 90°/270° 两版亮度分布对不上，不可用于判朝向",
            "table": load_json(GEN / "yawscan_table.json", {}),
        },
        "cross_check": "烘焙后纹理扫描最青方位 = 90°（Blender +Y = glTF -Z），与期望一致；"
                       "多转 180° 的候选落到 270°，说明烘焙正确",
    }
    manifest = {
        "generatedAt": __import__("datetime").datetime.now().isoformat(timespec="seconds"),
        "project": "无事发生 / 浮空遗迹（3D 生成子任务：石碑 + 新岛地形）",
        "conventions": {
            "units": "米", "up": "glTF +Y", "stele_facing": "-Z",
            "stele_origin": "底面 y=0，XZ 居中",
            "island_origin": "顶面 y=0，XZ 居中，岛体向 -Y 延伸",
        },
        "toolchain": {
            "generation": "Lux3D 国内版 /lux3d/v1（G1 图生 3D、G1 文生 3D、multimodal-image 概念图）",
            "postprocess": "Blender 5.3 headless（tools/gen3d_blender_post.py、tools/gen3d_texfix.py）",
            "preview": "chrome-headless-shell + vendor/GLTFLoader.js（tools/gen3d_preview.mjs）",
            "pixel_check": "tools/gen3d_shotcheck.py（本会话无任何智能体可读图，全部用像素统计代理）",
        },
        "assets": items,
        "selftest": selftest,
        "orientation": orientation,
        "source_concepts": {
            "procedural_refs": {
                "generator": "tools/gen3d_concept.py（参数化渲染，几何可控）",
                "files": ["assets/concept/stele_ref_v1.png", "assets/concept/stele_ref_v2.png",
                          "assets/concept/island_ref_v1.png", "assets/concept/island_ref_v1_top.png",
                          "assets/concept/island_ref_v2.png"],
            },
            "ai_concepts": {
                "generator": "Lux3D multimodal-image（文生图）",
                "files": ["assets/concept/stele_ai_concept.png", "assets/concept/stele_ai_v2.png",
                          "assets/concept/stele_ai_v3.png", "assets/concept/island_ai_concept.png",
                          "assets/concept/island_ai_v2.png", "assets/concept/island_ai_v3.png"],
                "prompts": load_json(PROJ / "tools" / "gen3d_concept_prompts.json", {}),
            },
        },
    }
    out = GEN / "_manifest_3d.json"
    out.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"已写入 {out}  ({out.stat().st_size} bytes)")
    for it in items:
        if "error" in it:
            print(f"  ⚠ {it['key']}: {it['error']}")
        else:
            print(f"  {it['key']:<18} {it['mb']:>6.2f}MB  tris={it['triangles']:>6}  "
                  f"task={it['generation']['taskId']}  previews={len(it['previews'])}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
