# -*- coding: utf-8 -*-
"""对比 源 glb 与 _lod glb：三角面/顶点/骨骼/clip/贴图/体积，逐项核验"没坏"。

用法：python tools/verify_lod.py [--report out.json]
"""
import argparse
import json
import struct
import sys
from pathlib import Path

JSON_CHUNK = 0x4E4F534A
BIN_CHUNK = 0x004E4942

PAIRS = [
    ("lingyue_rigged.glb", "lingyue_rigged_lod.glb"),
    ("lingyue_idle_animation.glb", "lingyue_idle_animation_lod.glb"),
    ("lingyue_walk_animation.glb", "lingyue_walk_animation_lod.glb"),
    ("lingyue_talking_animation.glb", "lingyue_talking_animation_lod.glb"),
    ("lingyue_pickup_animation.glb", "lingyue_pickup_animation_lod.glb"),
]


def read_glb(path):
    data = open(path, "rb").read()
    off = 12
    doc = None
    while off < len(data):
        clen, ctype = struct.unpack_from("<II", data, off)
        off += 8
        body = data[off:off + clen]
        off += clen
        if ctype == JSON_CHUNK:
            doc = json.loads(body.decode("utf-8"))
    return doc, len(data)


def summary(path):
    doc, size = read_glb(path)
    tris = 0
    verts = 0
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
        kf = 0
        for s in a.get("samplers", []):
            acc = doc["accessors"][s["input"]]
            if acc.get("max"):
                dur = max(dur, float(acc["max"][0]))
            kf += acc["count"]
        anims.append({"name": a.get("name"), "duration_s": round(dur, 4),
                      "channels": len(a.get("channels", [])), "samplers": len(a.get("samplers", [])),
                      "keyframes": kf})
    mat = doc.get("materials", [{}])[0] if doc.get("materials") else {}
    pbr = mat.get("pbrMetallicRoughness", {})
    images = doc.get("images", [])
    return {
        "path": str(path),
        "mb": round(size / 1048576, 2),
        "bytes": size,
        "vertices": verts,
        "triangles": tris,
        "skins": len(doc.get("skins", [])),
        "bones": len(doc["skins"][0]["joints"]) if doc.get("skins") else 0,
        "ibm_accessor_count": (doc["accessors"][doc["skins"][0]["inverseBindMatrices"]]["count"]
                               if doc.get("skins") and doc["skins"][0].get("inverseBindMatrices") is not None else 0),
        "animations": anims,
        "images": len(images),
        "textures": len(doc.get("textures", [])),
        "material": {
            "name": mat.get("name"),
            "hasBaseColorTex": "baseColorTexture" in pbr,
            "hasMetallicRoughnessTex": "metallicRoughnessTexture" in pbr,
            # glTF 默认值：alphaMode=OPAQUE、doubleSided=false。
            # Blender 导出会省略默认值，所以这里归一化后再比，否则会误报差异。
            "alphaMode": mat.get("alphaMode") or "OPAQUE",
            "doubleSided": bool(mat.get("doubleSided")),
            "extensions": sorted((mat.get("extensions") or {}).keys()),
        },
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--report", default=None)
    args = ap.parse_args()
    base = Path("models/rigged")
    rows = []
    for a, b in PAIRS:
        pa, pb = base / a, base / b
        if not pa.exists():
            continue
        rec = {"src": a, "lod": b}
        sa = summary(pa)
        rec["src_summary"] = sa
        if not pb.exists():
            rec["missing"] = True
            rows.append(rec)
            continue
        sb = summary(pb)
        rec["lod_summary"] = sb
        checks = {
            "tris_le_120000": sb["triangles"] <= 120000,
            "mb_le_15": sb["mb"] <= 15.0,
            "bones_unchanged": sb["bones"] == sa["bones"],
            "skins_unchanged": sb["skins"] == sa["skins"],
            "ibm_count_unchanged": sb["ibm_accessor_count"] == sa["ibm_accessor_count"],
            "clip_count_unchanged": len(sb["animations"]) == len(sa["animations"]),
            "clip_names_unchanged": [x["name"] for x in sb["animations"]] == [x["name"] for x in sa["animations"]],
            "clip_duration_unchanged": all(
                abs(y["duration_s"] - x["duration_s"]) < 1e-6
                for x, y in zip(sa["animations"], sb["animations"])),
            "clip_channels_unchanged": all(
                y["channels"] == x["channels"] for x, y in zip(sa["animations"], sb["animations"])),
            "material_slots_unchanged": (sb["material"]["hasBaseColorTex"] == sa["material"]["hasBaseColorTex"]
                                         and sb["material"]["hasMetallicRoughnessTex"] == sa["material"]["hasMetallicRoughnessTex"]),
            "alpha_doublesided_unchanged": (sb["material"]["alphaMode"] == sa["material"]["alphaMode"]
                                            and bool(sb["material"]["doubleSided"]) == bool(sa["material"]["doubleSided"])),
            "tris_reduced": sb["triangles"] < sa["triangles"],
            "size_reduced": sb["mb"] < sa["mb"],
        }
        rec["checks"] = checks
        rec["all_ok"] = all(checks.values())
        rec["reduction_pct"] = {
            "mb": round(100.0 * (1 - sb["mb"] / sa["mb"]), 1),
            "tris": round(100.0 * (1 - sb["triangles"] / max(1, sa["triangles"])), 1),
            "verts": round(100.0 * (1 - sb["vertices"] / max(1, sa["vertices"])), 1),
        }
        rows.append(rec)

    total_src = sum(r["src_summary"]["mb"] for r in rows)
    total_lod = sum(r.get("lod_summary", {}).get("mb", 0) for r in rows)
    out = {"rows": rows, "total_src_mb": round(total_src, 2), "total_lod_mb": round(total_lod, 2),
           "total_saved_mb": round(total_src - total_lod, 2),
           "total_saved_pct": round(100.0 * (1 - total_lod / max(1e-9, total_src)), 1)}
    text = json.dumps(out, ensure_ascii=False, indent=1)
    if args.report:
        open(args.report, "w", encoding="utf-8").write(text)
    print(text)
    return 0 if all(r.get("all_ok", False) for r in rows) else 1


if __name__ == "__main__":
    sys.exit(main())
