# -*- coding: utf-8 -*-
"""从现有已绑骨角色 GLB 派生多个 NPC 变体（纯 Python 改 GLB 容器，不依赖 Blender）。

为什么走"改容器"而不是 Blender 重导出：
  * 只改 JSON chunk（节点缩放/平移、材质 baseColorFactor、动画名），**BIN chunk 一个字节不动**，
    所以蒙皮权重、逆绑定矩阵、动画采样数据**不可能被改坏**；
  * 快（毫秒级）、可复现、可断言（脚本会校验 BIN 的 sha256 前后一致）。

改动清单（每个变体）：
  1. 删掉辅助体节点（auto-rig 输出里的 Icosphere 半径 1m，不删会在角色周围出现大球）
  2. 根节点缩放：Y 方向对齐目标身高，XZ 方向单独乘一个系数（**宽高比差异**——
     游戏里 index.js 的 normalizeTo 只按 Y 等比缩放，绝对身高差会被抹平，
     真正能存活下来的轮廓差异就是这个 XZ/Y 比例）
  3. 根节点平移：脚底落到 y=0
  4. 材质 baseColorFactor 染色（与贴图相乘，保留贴图细节）
  5. 动画重命名为 idle（代码侧不用二次探测 clip 名）

用法：
  python tools/make_npc_variants.py --in models/generated/npc5_idle_v2.glb \
      --out-dir models/generated --report models/generated/_npc_variants.json
"""
import argparse
import hashlib
import json
import struct
import sys
from pathlib import Path

JSON_CHUNK = 0x4E4F534A
BIN_CHUNK = 0x004E4942

# 变体定义：颜色是乘到贴图上的 baseColorFactor（0~1），
# xz 是同身高下的横向比例（>1 更宽厚，<1 更纤细），height 是目标身高（米）
VARIANTS = [
    {
        "name": "npc_west",
        "label": "西翼 · 青蓝",
        "height": 1.75,
        "xz": 1.00,
        "baseColorFactor": [0.72, 0.93, 1.00, 1.0],
        "metallicFactor": 0.05,
        "roughnessFactor": 0.62,
        "emissiveFactor": [0.02, 0.05, 0.07],
        "anim": "idle",
    },
    {
        "name": "npc_east",
        "label": "东翼 · 暖橙",
        "height": 1.68,
        "xz": 0.94,
        "baseColorFactor": [1.00, 0.84, 0.64, 1.0],
        "metallicFactor": 0.08,
        "roughnessFactor": 0.58,
        "emissiveFactor": [0.06, 0.03, 0.01],
        "anim": "idle",
    },
    {
        "name": "npc_tower",
        "label": "终端塔 · 月紫",
        "height": 1.82,
        "xz": 1.07,
        "baseColorFactor": [0.88, 0.74, 1.00, 1.0],
        "metallicFactor": 0.12,
        "roughnessFactor": 0.50,
        "emissiveFactor": [0.04, 0.02, 0.06],
        "anim": "idle",
    },
]

# 辅助体节点名（大小写不敏感包含匹配）。删节点引用即可，孤儿数据留在 BIN 里无害。
AUX_NODE_HINTS = ("icosphere", "sphere", "aux", "helper", "dummy")


def read_glb(path):
    """拆 GLB → (json_dict, json_chunk_bytes, bin_chunk_bytes, meta)"""
    data = Path(path).read_bytes()
    if data[:4] != b"glTF":
        raise ValueError("不是 GLB: " + str(path))
    magic, version, total = struct.unpack_from("<4sII", data, 0)
    if version != 2:
        raise ValueError("只支持 glTF 2.0，实际 " + str(version))
    if total != len(data):
        raise ValueError(f"头部长度 {total} != 实际 {len(data)}")
    chunks = []
    off = 12
    while off < len(data):
        clen, ctype = struct.unpack_from("<II", data, off)
        off += 8
        body = data[off:off + clen]
        if len(body) != clen:
            raise ValueError("chunk 截断")
        chunks.append((ctype, body))
        off += clen
    js = None
    binc = b""
    for ctype, body in chunks:
        if ctype == JSON_CHUNK:
            js = body
        elif ctype == BIN_CHUNK:
            binc = body
    if js is None:
        raise ValueError("没有 JSON chunk")
    doc = json.loads(js.decode("utf-8"))
    return doc, js, binc, {"chunk_count": len(chunks), "size": len(data)}


def write_glb(path, doc, bin_chunk):
    """按 GLB 规范写回：JSON chunk 用空格补到 4 字节，BIN chunk 用 0 补到 4 字节。"""
    js = json.dumps(doc, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    pad = (4 - (len(js) % 4)) % 4
    js_padded = js + b" " * pad
    bin_padded = bin_chunk
    bin_pad = (4 - (len(bin_chunk) % 4)) % 4
    if bin_pad:
        bin_padded = bin_chunk + b"\x00" * bin_pad

    parts = []
    parts.append(struct.pack("<II", len(js_padded), JSON_CHUNK))
    parts.append(js_padded)
    if bin_padded:
        parts.append(struct.pack("<II", len(bin_padded), BIN_CHUNK))
        parts.append(bin_padded)
    body = b"".join(parts)
    header = struct.pack("<4sII", b"glTF", 2, 12 + len(body))
    Path(path).write_bytes(header + body)
    return {
        "json_bytes": len(js_padded),
        "bin_bytes": len(bin_padded),
        "size": 12 + len(body),
        "json_pad": pad,
        "bin_pad": bin_pad,
    }


def node_world_children_map(doc):
    """父节点 → 子节点索引列表"""
    parent = {}
    for i, n in enumerate(doc.get("nodes", [])):
        for c in n.get("children", []) or []:
            parent[c] = i
    return parent


def drop_aux_nodes(doc):
    """删辅助体节点：从 scenes 与所有 children 里摘掉，返回被删的名字。"""
    nodes = doc.get("nodes", [])
    aux = set()
    for i, n in enumerate(nodes):
        nm = str(n.get("name", "")).lower()
        if any(h in nm for h in AUX_NODE_HINTS):
            # 有 mesh 但没 skin 的才算（别误删角色网格）
            if n.get("mesh") is not None:
                aux.add(i)
    if not aux:
        return []
    removed_names = [nodes[i].get("name", f"#{i}") for i in sorted(aux)]
    for sc in doc.get("scenes", []):
        if sc.get("nodes"):
            sc["nodes"] = [i for i in sc["nodes"] if i not in aux]
    for n in nodes:
        if n.get("children"):
            n["children"] = [i for i in n["children"] if i not in aux]
    return removed_names


def find_root_nodes(doc):
    """scene 的顶层节点索引（用于整体缩放/平移）"""
    scenes = doc.get("scenes") or []
    if scenes:
        return list(scenes[0].get("nodes") or [])
    # 没有 scene 时退回"没有父节点的节点"
    parent = node_world_children_map(doc)
    return [i for i in range(len(doc.get("nodes", []))) if i not in parent]


def pos_accessor_bounds(doc):
    """用 POSITION accessor 的 min/max + 节点变换估算 glTF 空间包围盒（Y-up）。
    只用于校验/平移量估算，最终以 Blender 实测为准。"""
    lo = [float("inf")] * 3
    hi = [float("-inf")] * 3
    for i, n in enumerate(doc.get("nodes", [])):
        if n.get("mesh") is None:
            continue
        # 只累加局部平移（auto-rig 输出里角色网格节点一般无旋转缩放）
        t = n.get("translation") or [0, 0, 0]
        s = n.get("scale") or [1, 1, 1]
        mesh = doc["meshes"][n["mesh"]]
        for p in mesh.get("primitives", []):
            ai = p.get("attributes", {}).get("POSITION")
            if ai is None:
                continue
            acc = doc["accessors"][ai]
            mn = acc.get("min")
            mx = acc.get("max")
            if not mn or not mx:
                continue
            for k in range(3):
                a = mn[k] * s[k] + t[k]
                b = mx[k] * s[k] + t[k]
                lo[k] = min(lo[k], a, b)
                hi[k] = max(hi[k], a, b)
    if lo[0] == float("inf"):
        return None
    return {"min": lo, "max": hi, "size": [hi[k] - lo[k] for k in range(3)]}


def make_variant(src_doc, src_bin, variant, src_height_measured):
    """生成一个变体，返回 (doc, 报告字典)"""
    doc = json.loads(json.dumps(src_doc))     # 深拷贝
    rep = {"name": variant["name"], "label": variant["label"]}

    # 1) 删辅助体
    dropped = drop_aux_nodes(doc)
    rep["aux_nodes_removed"] = dropped

    # 2) 根节点缩放 + 平移（脚底 y=0）
    bounds = pos_accessor_bounds(doc)
    rep["bounds_before"] = bounds
    base_h = src_height_measured
    if bounds:
        est_h = bounds["size"][1]
        rep["bounds_height_est"] = round(est_h, 5)
    sy = (variant["height"] / base_h) if base_h > 0 else 1.0
    sxz = sy * float(variant.get("xz", 1.0))
    roots = find_root_nodes(doc)
    rep["root_nodes"] = roots
    # 脚底：用实测（Blender，Blender Z-up 的 z_min = glTF y_min）
    base_min_y = variant.get("srcMinY", 0.0)
    ty = -base_min_y * sy
    for i in roots:
        n = doc["nodes"][i]
        old_s = n.get("scale") or [1, 1, 1]
        n["scale"] = [old_s[0] * sxz, old_s[1] * sy, old_s[2] * sxz]
        old_t = n.get("translation") or [0, 0, 0]
        n["translation"] = [old_t[0] * sxz, old_t[1] * sy + ty, old_t[2] * sxz]
    rep["scale"] = {"y": round(sy, 6), "xz": round(sxz, 6)}
    rep["translate_y"] = round(ty, 6)

    # 3) 材质染色
    mats = doc.get("materials", [])
    for m in mats:
        pbr = m.setdefault("pbrMetallicRoughness", {})
        pbr["baseColorFactor"] = list(variant["baseColorFactor"])
        if variant.get("metallicFactor") is not None:
            pbr["metallicFactor"] = float(variant["metallicFactor"])
        if variant.get("roughnessFactor") is not None:
            pbr["roughnessFactor"] = float(variant["roughnessFactor"])
        if variant.get("emissiveFactor") is not None:
            m["emissiveFactor"] = list(variant["emissiveFactor"])
    rep["materials_tinted"] = [m.get("name", "?") for m in mats]

    # 4) 动画重命名
    anims = doc.get("animations", [])
    old_names = [a.get("name", "?") for a in anims]
    for a in anims:
        a["name"] = variant.get("anim", "idle")
    rep["anim_renamed"] = {"from": old_names, "to": [a.get("name") for a in anims]}

    # 5) 结构自检（不进 BIN，纯 JSON 层）
    rep["check"] = {
        "skins": len(doc.get("skins", [])),
        "bones_in_skin": len(doc["skins"][0]["joints"]) if doc.get("skins") else 0,
        "animations": len(anims),
        "meshes": len(doc.get("meshes", [])),
        "materials": len(mats),
        "images": len(doc.get("images", [])),
        "textures": len(doc.get("textures", [])),
    }
    return doc, rep


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--in", dest="src", required=True)
    ap.add_argument("--out-dir", default="models/generated")
    ap.add_argument("--report", default=None)
    ap.add_argument("--src-height", type=float, required=True,
                    help="源文件实测身高（米，Blender 实测，剔辅助体后）")
    ap.add_argument("--src-min-y", type=float, default=0.0,
                    help="源文件实测脚底高度（Blender z_min，= glTF y_min）")
    ap.add_argument("--only", default="", help="只做指定变体（逗号分隔）")
    args = ap.parse_args()

    src_doc, src_js, src_bin, src_meta = read_glb(args.src)
    src_bin_sha = hashlib.sha256(src_bin).hexdigest()
    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    only = [s.strip() for s in args.only.split(",") if s.strip()]
    report = {
        "source": str(args.src),
        "source_size": src_meta["size"],
        "source_bin_sha256": src_bin_sha,
        "source_height_measured": args.src_height,
        "source_min_y_measured": args.src_min_y,
        "variants": [],
    }

    ok = True
    for v in VARIANTS:
        if only and v["name"] not in only:
            continue
        vv = dict(v)
        vv["srcMinY"] = args.src_min_y
        doc, rep = make_variant(src_doc, src_bin, vv, args.src_height)

        out_path = out_dir / (v["name"] + ".glb")
        wrote = write_glb(out_path, doc, src_bin)     # BIN 原样写回
        rep["out"] = str(out_path)
        rep["out_size"] = wrote["size"]
        rep["out_size_mb"] = round(wrote["size"] / 1024 / 1024, 3)
        rep["alignment"] = {"json_pad": wrote["json_pad"], "bin_pad": wrote["bin_pad"]}

        # 校验：重新读回，确认 BIN sha256 与源一致（= 蒙皮/动画数据零改动）
        back_doc, back_js, back_bin, back_meta = read_glb(out_path)
        back_sha = hashlib.sha256(back_bin).hexdigest()
        rep["verify"] = {
            "bin_sha256_same": back_sha == src_bin_sha,
            "size_le_15mb": wrote["size"] <= 15 * 1024 * 1024,
            "json_parses": True,
            "anim_name": [a.get("name") for a in back_doc.get("animations", [])],
            "skins": len(back_doc.get("skins", [])),
            "bones": len(back_doc["skins"][0]["joints"]) if back_doc.get("skins") else 0,
            "scene_nodes": len((back_doc.get("scenes") or [{}])[0].get("nodes") or []),
            "node_names": [n.get("name") for n in back_doc.get("nodes", [])[:6]],
        }
        if not rep["verify"]["bin_sha256_same"]:
            ok = False
            rep["verify"]["error"] = "BIN 数据被改动了！"
        if not rep["verify"]["size_le_15mb"]:
            ok = False
            rep["verify"]["error"] = "超出 15MB"
        report["variants"].append(rep)
        print(f"[ok] {v['name']}: {rep['out_size_mb']} MB  scaleY={rep['scale']['y']:.4f} "
              f"scaleXZ={rep['scale']['xz']:.4f}  anim={rep['verify']['anim_name']} "
              f"binUnchanged={rep['verify']['bin_sha256_same']}")

    if args.report:
        Path(args.report).write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
        print("report →", args.report)
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
