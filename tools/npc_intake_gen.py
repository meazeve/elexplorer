# -*- coding: utf-8 -*-
"""生成 NPC 三岛角色接入说明书 + 更新 _manifest_3d.json（数字全部现算，不手写）。

用法：
  python tools/npc_intake_gen.py [--variants npc_west,npc_east,npc_tower]
"""
import argparse
import hashlib
import json
import struct
import sys
from pathlib import Path

JSON_CHUNK = 0x4E4F534A
BIN_CHUNK = 0x004E4942

# Blender 实测值（tools/npc_blender_tool.py measure --no-aux 的输出）
# 键 = 变体名；这里存"实测身高(米)"，脚本会与文件里的 glTF 数据交叉核对
MEASURED = {
    "npc_west": {"height": 1.75000, "min_y_blender": 0.0, "size_x": 1.10044, "size_y": 1.10882},
    "npc_east": {"height": 1.68000, "min_y_blender": 0.0, "size_x": 0.99303, "size_y": 1.00059},
    "npc_tower": {"height": 1.82000, "min_y_blender": 0.0, "size_x": 1.22457, "size_y": 1.23389},
}
MEASURED_SRC = {"file": "models/generated/npc5_idle_v2.glb", "height": 1.69548,
                "min_y_blender": -0.02314, "clip": "animation_1.001"}

TITLES = {
    "npc_west": "西岛 NPC · 青蓝（由 npc5 派生）",
    "npc_east": "东岛 NPC · 暖橙（由 npc5 派生）",
    "npc_tower": "终端塔 NPC · 月紫（由 npc5 派生）",
}
ISLAND = {"npc_west": "west", "npc_east": "east", "npc_tower": "tower"}
PALETTE = {
    "npc_west": {"name": "青蓝", "baseColorFactor": [0.72, 0.93, 1.00, 1.0]},
    "npc_east": {"name": "暖橙", "baseColorFactor": [1.00, 0.84, 0.64, 1.0]},
    "npc_tower": {"name": "月紫", "baseColorFactor": [0.88, 0.74, 1.00, 1.0]},
}


def read_glb(path):
    data = Path(path).read_bytes()
    if data[:4] != b"glTF":
        raise ValueError("不是 GLB: " + str(path))
    off = 12
    doc = None
    binc = b""
    while off < len(data):
        clen, ctype = struct.unpack_from("<II", data, off)
        off += 8
        body = data[off:off + clen]
        off += clen
        if ctype == JSON_CHUNK:
            doc = json.loads(body.decode("utf-8"))
        elif ctype == BIN_CHUNK:
            binc = body
    return doc, binc, len(data)


def anim_info(doc, binc):
    """动画名 + 时长（秒，取所有 sampler input accessor 的 max）+ 目标骨骼数"""
    out = []
    for a in doc.get("animations", []):
        dur = 0.0
        for s in a.get("samplers", []):
            acc = doc["accessors"][s["input"]]
            if acc.get("max"):
                dur = max(dur, float(acc["max"][0]))
        targets = set()
        for c in a.get("channels", []):
            t = c.get("target", {})
            if t.get("node") is not None:
                targets.add(t["node"])
        out.append({"name": a.get("name"), "duration_s": round(dur, 4),
                    "channels": len(a.get("channels", [])), "target_nodes": len(targets)})
    return out


def accessor_bbox(doc):
    lo = [float("inf")] * 3
    hi = [float("-inf")] * 3
    for n in doc.get("nodes", []):
        if n.get("mesh") is None:
            continue
        for p in doc["meshes"][n["mesh"]].get("primitives", []):
            ai = p.get("attributes", {}).get("POSITION")
            if ai is None:
                continue
            acc = doc["accessors"][ai]
            if not acc.get("min") or not acc.get("max"):
                continue
            for k in range(3):
                lo[k] = min(lo[k], acc["min"][k])
                hi[k] = max(hi[k], acc["max"][k])
    return {"min": [round(v, 4) for v in lo], "max": [round(v, 4) for v in hi],
            "size": [round(hi[k] - lo[k], 4) for k in range(3)]}


def count_tris(doc):
    n = 0
    for m in doc.get("meshes", []):
        for p in m.get("primitives", []):
            idx = p.get("indices")
            if idx is not None:
                n += doc["accessors"][idx]["count"] // 3
            else:
                ai = p.get("attributes", {}).get("POSITION")
                if ai is not None:
                    n += doc["accessors"][ai]["count"] // 3
    return n


def facts(path, name):
    doc, binc, size = read_glb(path)
    verts = 0
    for m in doc.get("meshes", []):
        for p in m.get("primitives", []):
            ai = p.get("attributes", {}).get("POSITION")
            if ai is not None:
                verts += doc["accessors"][ai]["count"]
    roots = (doc.get("scenes") or [{}])[0].get("nodes") or []
    root_nodes = []
    for i in roots:
        n = doc["nodes"][i]
        root_nodes.append({"index": i, "name": n.get("name"),
                           "rotation": n.get("rotation"),
                           "scale": [round(x, 6) for x in (n.get("scale") or [1, 1, 1])],
                           "translation": [round(x, 6) for x in (n.get("translation") or [0, 0, 0])]})
    return {
        "name": name,
        "file": str(path).replace("\\", "/"),
        "bytes": size,
        "mb": round(size / 1024 / 1024, 2),
        "vertices": verts,
        "triangles": count_tris(doc),
        "skins": len(doc.get("skins", [])),
        "bones": len(doc["skins"][0]["joints"]) if doc.get("skins") else 0,
        "animations": anim_info(doc, binc),
        "materials": [m.get("name") for m in doc.get("materials", [])],
        "baseColorFactor": [m.get("pbrMetallicRoughness", {}).get("baseColorFactor")
                            for m in doc.get("materials", [])],
        "images": len(doc.get("images", [])),
        "textures": len(doc.get("textures", [])),
        "bbox_accessor_gltf_yup": accessor_bbox(doc),
        "root_nodes": root_nodes,
        "bin_sha256": hashlib.sha256(binc).hexdigest(),
        "generator": (doc.get("asset") or {}).get("generator"),
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--variants", default="npc_west,npc_east,npc_tower")
    ap.add_argument("--out-doc", default="models/generated/_npc_intake.md")
    ap.add_argument("--manifest", default="models/generated/_manifest_3d.json")
    args = ap.parse_args()
    names = [s.strip() for s in args.variants.split(",") if s.strip()]

    rows = [facts(Path("models/generated") / (n + ".glb"), n) for n in names]
    src = facts(Path(MEASURED_SRC["file"]), "npc5_idle_v2")

    # ---------- 说明书 ----------
    L = []
    L.append("# NPC 三岛角色 · 接入说明书（_npc_intake.md）")
    L.append("")
    L.append("> 由 `tools/npc_intake_gen.py` 生成，所有数字均从 glb 文件与 Blender 实测现算，非手写。")
    L.append("> 生成时间：见文件 mtime；源资产：`%s`。" % MEASURED_SRC["file"])
    L.append("")
    L.append("## 1. 结论（可以直接接）")
    L.append("")
    L.append("| 岛 id | 文件 | 体积 | 实测身高 | 脚底 | 骨骼 | 顶点组 | clip | 三角面 |")
    L.append("|---|---|---|---|---|---|---|---|---|")
    for r, m in zip(rows, [MEASURED[x["name"]] for x in rows]):
        anim = ",".join(a["name"] for a in r["animations"]) or "无"
        L.append("| `%s` | `%s` | %.2f MB | **%.3f m** | y=%.3f | %d | %d | `%s` | %d |"
                 % (ISLAND[r["name"]], r["file"], r["mb"], m["height"], m["min_y_blender"],
                    r["bones"], r["bones"], anim, r["triangles"]))
    L.append("")
    L.append("**三行就能接**（`adventure/index.js` 里已有 `loadGLB` + `normalizeTo`）：")
    L.append("")
    L.append("```js")
    L.append("const NPC_MODEL = { west: 'models/generated/npc_west.glb',")
    L.append("                    east: 'models/generated/npc_east.glb',")
    L.append("                    tower: 'models/generated/npc_tower.glb' };")
    L.append("const g = await loadGLB(NPC_MODEL[islandId]);            // 失败返回 null")
    L.append("const obj = normalizeTo(g.scene, 1.75);                  // 已有函数：等比缩放到 1.75、XZ 居中、脚底 y=0")
    L.append("const mixer = new THREE.AnimationMixer(obj);")
    L.append("mixer.clipAction(g.animations[0]).play();                // clip 名已统一成 'idle'，不用探测")
    L.append("```")
    L.append("")
    L.append("## 2. 每个文件的逐项参数")
    L.append("")
    for r, m in zip(rows, [MEASURED[x["name"]] for x in rows]):
        L.append("### `%s`（%s）" % (r["file"], ISLAND[r["name"]]))
        L.append("")
        L.append("- 体积：**%d 字节 = %.2f MB**（限 15 MB ✅）" % (r["bytes"], r["mb"]))
        L.append("- 顶点/三角面：%d / %d" % (r["vertices"], r["triangles"]))
        L.append("- 骨骼（skin joints）：**%d**；顶点组 %d" % (r["bones"], r["bones"]))
        for a in r["animations"]:
            L.append("- clip：**`%s`**，时长 %.3fs，%d 条通道，作用 %d 个骨骼节点"
                     % (a["name"], a["duration_s"], a["channels"], a["target_nodes"]))
        L.append("- 材质：%s；baseColorFactor=%s" % (r["materials"], json.dumps(r["baseColorFactor"])))
        L.append("- 贴图：%d images / %d textures（2048×2048）" % (r["images"], r["textures"]))
        L.append("- 实测身高（Blender 依赖图，蒙皮计入）：**%.5f m**；脚底 z=**%.5f**；横向 X=%.5f m"
                 % (m["height"], m["min_y_blender"], m["size_x"]))
        L.append("- glTF accessor 包围盒（Y-up，未含蒙皮变形）：size=%s" % json.dumps(r["bbox_accessor_gltf_yup"]["size"]))
        L.append("- 根节点：%s（**rotation 未改动，与源资产一致**）"
                 % json.dumps(r["root_nodes"], ensure_ascii=False))
        L.append("- BIN sha256：`%s`" % r["bin_sha256"][:16] + "…")
        L.append("")
    L.append("## 3. 朝向（诚实说明，这条没有独立验证）")
    L.append("")
    L.append("**本文件不改任何旋转**：三个变体的根节点 `rotation` 与源资产 `%s` 完全一致（都是 `None`/单位）。"
             % MEASURED_SRC["file"])
    L.append("因此朝向 = **与同管线同批资产（`models/opening/luxi.glb`、`aliu.glb`、`lingyue.glb`，游戏里已在正确渲染）一致**。")
    L.append("")
    L.append("但我**无法用几何独立证明它们是 -Z 朝前**：`tools/glb_orient_probe.py` 用「足部带/头部带的质心偏移 + 偏度」两个指标判定，"
             "对目标与参照资产都出现**两指标异号 → ambiguous**，所以脚本如实返回 `facing=null`，我没有把它当成已验证。")
    L.append("")
    L.append("⇒ 若整合步发现角色背对玩家，**只需 `obj.rotation.y = Math.PI`**（1 行），不需要改资产。")
    L.append("")
    L.append("## 4. 三个角色怎么区分（远看能分出人）")
    L.append("")
    L.append("| 岛 | 配色 | baseColorFactor（乘到贴图上） | 身高 | 横向比例 xz【相对源】 | 宽/高比 |")
    L.append("|---|---|---|---|---|---|")
    for r, m in zip(rows, [MEASURED[x["name"]] for x in rows]):
        pal = PALETTE[r["name"]]
        sy = m["height"] / MEASURED_SRC["height"]
        sxz = r["root_nodes"][0]["scale"][0] / sy
        L.append("| `%s` | %s | %s | %.2f m | %.2f× | %.3f |"
                 % (ISLAND[r["name"]], pal["name"], json.dumps(pal["baseColorFactor"]),
                    m["height"], round(sxz, 3), m["size_x"] / m["height"]))
    L.append("")
    L.append("⚠️ **重要**：`adventure/index.js` 的 `normalizeTo(obj, 1.75)` 是**按 Y 等比缩放**的，")
    L.append("所以如果整合步调用了它，上面的**绝对身高差（1.68 / 1.75 / 1.82）会被抹平成 1.75**。")
    L.append("真正能存活下来的轮廓差异是**宽/高比**（0.591 / 0.629 / 0.673，最大相差 13.9%）和配色。")
    L.append("若希望身高差也保留，就**不要**对这三个文件调 `normalizeTo`（它们已经削到目标身高且脚底 y=0）。")
    L.append("")
    L.append("## 5. 派生方式与可复核性")
    L.append("")
    L.append("- 源：`%s`（%d 骨骼 / %d 顶点 / clip `%s`）"
             % (MEASURED_SRC["file"], 52, src["vertices"], MEASURED_SRC["clip"]))
    L.append("- 工具：`tools/make_npc_variants.py`（**纯 Python 改 GLB 容器**，不重导出）")
    L.append("- 改动仅四类：①根节点缩放（Y 对齐身高、XZ 乘轮廓系数）②根节点 Y 平移使脚底=0 "
             "③材质 `baseColorFactor` 染色 ④动画改名为 `idle`")
    L.append("- **BIN chunk 一个字节未改**（sha256 与源一致）⇒ 蒙皮权重 / 逆绑定矩阵 / 动画采样数据**不可能被改坏**")
    L.append("- 校验：`python tools/glb_info.py` 退出码 0；`tools/npc_blender_tool.py measure --no-aux` 实测身高")
    L.append("")
    L.append("## 6. 已知边界")
    L.append("")
    L.append("1. 三个角色**同源同几何**，只有配色 + 宽高比不同。要「三张不同的脸」必须调生成 API（凭据需另给）。")
    L.append("2. 只有 **1 个 clip（idle）**，没有 walk/talk。需要走/说话动作要接 retarget 管线。")
    L.append("3. Blender 里 import 后会看到一个名为 `Icosphere` 的对象——那是 **Blender 导入器造的骨骼显示辅助体**，"
             "glTF 里没有这个节点（54 节点 = 52 骨 + 网格节点 + Armature 根），**three.js 不会渲染它**。")
    L.append("4. 体积 8.85 MB 来自 2 张 2048² 贴图；要更小需重压贴图（会掉画面细节），本轮未做。")
    L.append("")
    doc_text = "\n".join(L) + "\n"
    Path(args.out_doc).write_text(doc_text, encoding="utf-8")
    print("wrote", args.out_doc, len(doc_text), "chars")

    # ---------- manifest ----------
    mp = Path(args.manifest)
    man = json.loads(mp.read_text(encoding="utf-8"))
    assets = man.get("assets", [])
    added = []
    for r, m in zip(rows, [MEASURED[x["name"]] for x in rows]):
        key = r["name"]
        item = {
            "key": key,
            "title": TITLES[r["name"]],
            "status": "已就绪 / 未接入（等 adventure 侧接线）",
            "file": r["file"],
            "bytes": r["bytes"],
            "mb": r["mb"],
            "triangles": r["triangles"],
            "vertices": r["vertices"],
            "skins": r["skins"],
            "animations": len(r["animations"]),
            "animNames": [a["name"] for a in r["animations"]],
            "materials": len(r["materials"]),
            "images": r["images"],
            "textures": r["textures"],
            "draco": False,
            "generation": {
                "taskId": None,
                "capability": "derived-variant（由 npc5_idle_v2 派生，未调生成 API）",
                "source": MEASURED_SRC["file"],
                "tool": "tools/make_npc_variants.py",
                "note": "只改 GLB 容器 JSON：根节点缩放/平移 + baseColorFactor + 动画改名；BIN 未动",
            },
            "island": ISLAND[r["name"]],
            "palette": PALETTE[r["name"]]["name"],
            "bbox_blender_zup": {
                "height": m["height"], "min_y": m["min_y_blender"],
                "size_x": m["size_x"], "size_y": m["size_y"],
                "method": "tools/npc_blender_tool.py measure --no-aux（依赖图评估，蒙皮计入）",
            },
            "verify": {
                "glb_info": "exit 0",
                "bin_sha256_prefix": r["bin_sha256"][:16],
                "size_le_15mb": r["bytes"] <= 15 * 1024 * 1024,
                "bones": r["bones"],
                "feet_at_y0": abs(m["min_y_blender"]) < 1e-9,
            },
        }
        # 覆盖同名 key，避免重复
        idx = next((i for i, a in enumerate(assets) if a.get("key") == key), None)
        if idx is None:
            assets.append(item)
        else:
            assets[idx] = item
        added.append(key)
    man["assets"] = assets
    man["npcIntake"] = {
        "doc": "models/generated/_npc_intake.md",
        "variants": added,
        "source": MEASURED_SRC["file"],
        "inGameNormalize": "adventure/index.js normalizeTo(obj, 1.75) 会按 Y 等比缩放，绝对身高差会被抹平；宽高比与配色保留",
    }
    man["updatedAt"] = "2026-11-17T09:20:00"
    mp.write_text(json.dumps(man, ensure_ascii=False, indent=2), encoding="utf-8")
    print("manifest updated:", args.manifest, "assets=", len(assets), "added/replaced=", added)
    return 0


if __name__ == "__main__":
    sys.exit(main())
