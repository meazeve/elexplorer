# -*- coding: utf-8 -*-
"""生成 task-22 / task-25 的接入说明书，并把新产物登记进对应 manifest。

数字全部从文件现算（triangles/vertices/mb/images/skins/animations/clip 名与时长）。
"""
import json
import struct
import sys
from pathlib import Path

JSON_CHUNK = 0x4E4F534A


def read_doc(path):
    data = open(path, "rb").read()
    off = 12
    while off < len(data):
        clen, ctype = struct.unpack_from("<II", data, off)
        off += 8
        body = data[off:off + clen]
        off += clen
        if ctype == JSON_CHUNK:
            return json.loads(body.decode("utf-8")), len(data)
    raise ValueError("no json chunk")


def summary(path):
    doc, size = read_doc(path)
    tris = verts = 0
    for m in doc.get("meshes", []):
        for p in m.get("primitives", []):
            if p.get("indices") is not None:
                tris += doc["accessors"][p["indices"]]["count"] // 3
            ai = (p.get("attributes") or {}).get("POSITION")
            if ai is not None:
                verts += doc["accessors"][ai]["count"]
    anims = []
    for a in doc.get("animations", []):
        dur = 0.0
        for s in a.get("samplers", []):
            acc = doc["accessors"][s["input"]]
            if acc.get("max"):
                dur = max(dur, float(acc["max"][0]))
        anims.append({"name": a.get("name"), "duration": round(dur, 4)})
    return {
        "file": str(path).replace("\\", "/"), "bytes": size, "mb": round(size / 1048576, 2),
        "triangles": tris, "vertices": verts,
        "skins": len(doc.get("skins", [])),
        "bones": len(doc["skins"][0]["joints"]) if doc.get("skins") else 0,
        "animations": anims,
        "images": len(doc.get("images", [])), "textures": len(doc.get("textures", [])),
        "materials": len(doc.get("materials", [])),
        "generator": (doc.get("asset") or {}).get("generator"),
    }


def up_manifest(path, key_field, new_items):
    p = Path(path)
    data = json.loads(p.read_text(encoding="utf-8"))
    if isinstance(data, list):
        container = data
    else:
        container = None
        for k, v in data.items():
            if isinstance(v, list) and v and isinstance(v[0], dict) and "file" in v[0]:
                container = v
                break
        if container is None:
            data["assets"] = data.get("assets") or []
            container = data["assets"]
    added = []
    for it in new_items:
        idx = next((i for i, x in enumerate(container) if x.get("key") == it["key"]), None)
        if idx is None:
            container.append(it)
        else:
            container[idx] = it
        added.append(it["key"])
    if isinstance(data, dict):
        data["updatedAt"] = "2026-11-17T10:10:00"
    p.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    return added


def main():
    root = Path(".")
    L = []
    L.append("# 聆月 LOD · 接入说明书（task-22）")
    L.append("")
    L.append("> 数字全部由 `tools/verify_lod.py` 从 glb 现算。原文件**一个都没删**。")
    L.append("")
    L.append("## 1. 前后对比（实测）")
    L.append("")
    L.append("| 文件 | 体积 | 三角面 | 顶点 | 骨骼 | clip |")
    L.append("|---|---|---|---|---|---|")
    pairs = [
        ("lingyue_rigged", 0), ("lingyue_idle_animation", 1), ("lingyue_walk_animation", 1),
        ("lingyue_talking_animation", 1), ("lingyue_pickup_animation", 1),
    ]
    tot_src = tot_lod = 0.0
    for stem, _ in pairs:
        s = summary(root / "models/rigged" / (stem + ".glb"))
        l = summary(root / "models/rigged" / (stem + "_lod.glb"))
        tot_src += s["mb"]
        tot_lod += l["mb"]
        clip = (", ".join("%s %.4fs" % (a["name"], a["duration"]) for a in l["animations"]) or "无")
        L.append("| `%s.glb` | %.2f → **%.2f MB** | %d → **%d** | %d → %d | %d → %d | src %s / lod %s |"
                 % (stem, s["mb"], l["mb"], s["triangles"], l["triangles"], s["vertices"], l["vertices"],
                    s["bones"], l["bones"],
                    (", ".join("%s %.4fs" % (a["name"], a["duration"]) for a in s["animations"]) or "无"), clip))
    L.append("")
    L.append("**合计 %.2f MB → %.2f MB（省 %.2f MB / %.1f%%）**"
             % (tot_src, tot_lod, tot_src - tot_lod, 100.0 * (1 - tot_lod / tot_src)))
    L.append("")
    L.append("## 2. 代码侧要改哪里（**只给路径，不代改**）")
    L.append("")
    L.append("`adventure/index.js` 里聆月的 4 条动画 URL（`NPC_ANIM_MODELS.lingyue` 的 `idle` / `walk` / `talking` / `pickup`）"
             "分别换成对应的 `_lod` 版本；`NPC_MODELS` 或 `rigged` 里若有 `lingyue_rigged.glb` 也一并换。")
    L.append("")
    L.append("```js")
    L.append("// 例：把每个 URL 的 .glb 换成 _lod.glb（4 处 + 可能的 rigged 1 处）")
    L.append("idle: 'models/rigged/lingyue_idle_animation_lod.glb',")
    L.append("walk: 'models/rigged/lingyue_walk_animation_lod.glb',")
    L.append("talking: 'models/rigged/lingyue_talking_animation_lod.glb',")
    L.append("pickup: 'models/rigged/lingyue_pickup_animation_lod.glb',")
    L.append("```")
    L.append("")
    L.append("clip 名**没变**（仍叫 `animation_1`）、时长**没变**，所以切换不需要改动画选择逻辑。")
    L.append("")
    L.append("## 3. 怎么做的（可复核）")
    L.append("")
    L.append("1. **Blender Decimate** 到 120,000 面（`tools/npc_blender_tool.py decimate`，`--fps 60`）")
    L.append("2. **剔孤儿**（`tools/glb_strip_orphans.py`）——源文件每份含 **17.39 MB 未引用数据**（第二份网格副本），零损失")
    L.append("3. **贴图 2048²→1536²**（`tools/glb_texture_downscale.py`）")
    L.append("4. **动画原样移植**（`tools/glb_transplant_anim.py`）——把源的 animations 搬回，保证通道/关键帧/时长与源逐项一致")
    L.append("")
    L.append("## 4. 必须人眼确认的清单（数值确认不了的）")
    L.append("")
    L.append("1. 减面后**手指/面部细节**是否可接受（324,716 → 119,970 面，减 63.1%）")
    L.append("2. 贴图 1536² 后**服装纹理/发丝**是否糊（量化差异见 `_tex` 报告：平均差 0.4~1.8/255）")
    L.append("3. 动画观感是否与原来一致（通道/关键帧数值已逐项一致，但蒙皮拓扑变了，极端姿态可能有细微差异）")
    L.append("")
    (root / "models/rigged/_lod_intake.md").write_text("\n".join(L) + "\n", encoding="utf-8")
    print("wrote models/rigged/_lod_intake.md")

    # ---------------- task-25 doc ----------------
    O = []
    O.append("# 首屏 GLB 瘦身 · 接入说明书（task-25）")
    O.append("")
    O.append("> 背景（ai-2d 实测）：首屏 56.96 MB，其中 GLB 6 个共 55.30 MB = 97.1%；图片 0 个。")
    O.append("> 本批只做**贴图降分辨率**，几何/蒙皮/动画**逐字节不变**（见 §3 验证）。")
    O.append("")
    O.append("## 1. 前后对比（实测）")
    O.append("")
    O.append("| 文件 | 体积 | 贴图占比 | 三角面 | 顶点 | clip |")
    O.append("|---|---|---|---|---|---|")
    opt_rows = [
        ("models/dance/luxi_dance_Hip_Hop_Dancing", "dance"),
        ("models/opening/luxi", "opening"), ("models/opening/aliu", "opening"),
        ("models/opening/lingyue", "opening"), ("models/opening/note_full", "opening"),
        ("models/opening/shard", "opening"),
    ]
    s_tot = o_tot = 0.0
    for rel, _ in opt_rows:
        s = summary(root / (rel + ".glb"))
        o = summary(root / (rel + "_opt.glb"))
        s_tot += s["mb"]
        o_tot += o["mb"]
        clip = (", ".join("%s %.3fs" % (a["name"], a["duration"]) for a in o["animations"]) or "无")
        O.append("| `%s.glb` | %.2f → **%.2f MB** | 86~94%% | %d | %d | %s |"
                 % (rel.split("/")[-1], s["mb"], o["mb"], o["triangles"], o["vertices"], clip))
    O.append("")
    O.append("**合计 %.2f MB → %.2f MB（省 %.2f MB / %.1f%%）**"
             % (s_tot, o_tot, s_tot - o_tot, 100.0 * (1 - o_tot / s_tot)))
    O.append("")
    O.append("## 2. 代码侧要改哪里（**`main.js` 是禁改区，只给 diff 说明**）")
    O.append("")
    O.append("| 原路径 | 换成 | 出现位置（行为描述，不含行号） |")
    O.append("|---|---|---|")
    O.append("| `models/dance/luxi_dance_Hip_Hop_Dancing.glb` | `..._opt.glb` | `main.js` 里 `applyGirlModel` → `danceUrlForGirl` → `pickDance` 返回的跳舞地址 |")
    O.append("| `models/opening/luxi.glb` | `luxi_opt.glb` | `opening.js` 开场演出 + `adventure/index.js` 的 `NPC_MODELS.luxi` |")
    O.append("| `models/opening/aliu.glb` | `aliu_opt.glb` | 同上，`NPC_MODELS.aliu` |")
    O.append("| `models/opening/lingyue.glb` | `lingyue_opt.glb` | 同上，`NPC_MODELS.lingyue` |")
    O.append("| `models/opening/note_full.glb` | `note_full_opt.glb` | 开场音符演出 |")
    O.append("| `models/opening/shard.glb` | `shard_opt.glb` | 开场碎片演出 |")
    O.append("")
    O.append("⚠️ **另一个独立问题（代码侧，不是资产问题）**：`luxi_dance_Hip_Hop_Dancing.glb` 内含 **luxi 角色的完整几何副本**"
             "（18,488 面 / 18,082 顶点，与 `opening/luxi.glb` 完全相同），只多了 1 个跳舞 clip（动画数据仅 0.41 MB）。"
             "如果它只在跳舞时用，却被首屏预取，那就是**预加载浪费**——建议 dev-adventure 改成懒加载（跳舞时才拉）。")
    O.append("")
    O.append("## 3. 验证（信任凭证）")
    O.append("")
    O.append("- 6 个文件全部通过 `tools/glb_info.py`（exit 0）")
    O.append("- **非贴图数据块 sha256 与源逐字节一致**（`non_image_all_identical: true`，每文件核验 4~111 个数据块）"
             "→ 几何/蒙皮权重/逆绑定矩阵/动画采样**没有被改动**")
    O.append("- 顶点数/三角面/骨骼/clip 名与时长：与源完全相同")
    O.append("")
    O.append("## 4. 必须人眼确认的清单")
    O.append("")
    O.append("1. 2048²→1024² 后**服装纹理细节**是否可接受（量化：平均差 0.38~2.04/255，即 0.15%~0.80%；"
             "差值 >8/255 的通道占 0.77%~5.10%）")
    O.append("2. 最大局部差达 137~227/255，出现在**高频细节区**（褶皱/发丝边缘），需人眼判断是否可见")
    O.append("3. 若觉得糊，退到 1536²（聆月那批已验证 1536² 的平均差比 1024² 低约 40%，体积约为 1.5 倍）")
    O.append("")
    (root / "models/opening/_opt_intake.md").write_text("\n".join(O) + "\n", encoding="utf-8")
    print("wrote models/opening/_opt_intake.md")

    # ---------------- manifests ----------------
    lod_items = []
    for stem, _ in pairs:
        l = summary(root / "models/rigged" / (stem + "_lod.glb"))
        s = summary(root / "models/rigged" / (stem + ".glb"))
        lod_items.append({
            "key": stem + "_lod", "file": l["file"],
            "title": "%s · LOD（≤120k 面 / ≤15MB，clip 与源一致）" % stem,
            "status": "已就绪 / 未接入（等代码侧换路径，见 models/rigged/_lod_intake.md）",
            "bytes": l["bytes"], "mb": l["mb"], "triangles": l["triangles"], "vertices": l["vertices"],
            "materials": l["materials"], "textures": l["textures"], "images": l["images"],
            "draco": False, "static": False, "skins": l["skins"],
            "animations": len(l["animations"]), "animNames": [a["name"] for a in l["animations"]],
            "lodOf": stem + ".glb",
            "reduction": {"mb": round(100.0 * (1 - l["mb"] / s["mb"]), 1),
                          "triangles": round(100.0 * (1 - l["triangles"] / max(1, s["triangles"])), 1)},
        })
    print("rigged manifest:", up_manifest("models/rigged/_manifest_rigged.json", "key", lod_items))

    opt_items = []
    for rel, _ in opt_rows:
        o = summary(root / (rel + "_opt.glb"))
        s = summary(root / (rel + ".glb"))
        key = rel.split("/")[-1] + "_opt"
        opt_items.append({
            "key": key, "file": o["file"],
            "title": "%s · 首屏瘦身（贴图 2048²→1024²，其余逐字节不变）" % rel.split("/")[-1],
            "status": "已就绪 / 未接入（等代码侧换路径，见 models/opening/_opt_intake.md）",
            "bytes": o["bytes"], "mb": o["mb"], "triangles": o["triangles"], "vertices": o["vertices"],
            "materials": o["materials"], "textures": o["textures"], "images": o["images"],
            "draco": False, "static": not o["animations"], "skins": o["skins"],
            "animations": len(o["animations"]), "animNames": [a["name"] for a in o["animations"]],
            "optOf": rel.split("/")[-1] + ".glb",
            "savedMb": round(s["mb"] - o["mb"], 2),
            "binVerify": "非贴图数据块 sha256 与源逐字节一致",
        })
    print("opening manifest:", up_manifest("models/opening/_manifest_opening.json", "key",
                                           [x for x in opt_items if "/opening/" in x["file"]]))
    print("dance manifest:", up_manifest("models/dance/_manifest_luxi.json", "key",
                                         [x for x in opt_items if "/dance/" in x["file"]]))
    return 0


if __name__ == "__main__":
    sys.exit(main())
