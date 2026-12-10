# -*- coding: utf-8 -*-
"""14 支 dance 的贴图/几何重复度分析。

回答两个问题：
  1. 14 个文件的贴图是否**逐字节相同**（sha256）→ 决定"外部共享贴图"能省多少
  2. 几何（POSITION/NORMAL/UV/JOINTS/WEIGHTS/indices）是否也逐字节相同
     → 决定能否"几何只存一份 + 14 个动画"

用法：python tools/audit_dance_dupes.py [--out r.json]
"""
import hashlib
import json
import struct
import sys
from pathlib import Path

JSON_CHUNK = 0x4E4F534A
BIN_CHUNK = 0x004E4942

ATTR = ("POSITION", "NORMAL", "TEXCOORD_0", "JOINTS_0", "WEIGHTS_0")


def read_glb(path):
    data = open(path, "rb").read()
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


def blob(doc, binc, ai):
    a = doc["accessors"][ai]
    bv = doc["bufferViews"][a["bufferView"]]
    ncomp = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}[a["type"]]
    comp = {5126: 4, 5121: 1, 5123: 2, 5125: 4}[a["componentType"]]
    stride = bv.get("byteStride") or (ncomp * comp)
    start = bv.get("byteOffset", 0) + a.get("byteOffset", 0)
    need = a["count"] * ncomp * comp
    if stride == ncomp * comp:
        return binc[start:start + need]
    out = bytearray()
    for i in range(a["count"]):
        o = start + i * stride
        out.extend(binc[o:o + ncomp * comp])
    return bytes(out)


def analyse(path):
    doc, binc, size = read_glb(path)
    imgs = []
    for im in doc.get("images", []):
        bi = im.get("bufferView")
        if bi is None:
            continue
        bv = doc["bufferViews"][bi]
        raw = binc[bv.get("byteOffset", 0):bv.get("byteOffset", 0) + bv["byteLength"]]
        imgs.append({"sha256": hashlib.sha256(raw).hexdigest(), "bytes": len(raw)})
    # 几何指纹
    geo = {}
    tris = 0
    for m in doc.get("meshes", []):
        for p in m.get("primitives", []):
            for name, ai in (p.get("attributes") or {}).items():
                if name in ATTR:
                    geo[name] = hashlib.sha256(blob(doc, binc, ai)).hexdigest()
            if p.get("indices") is not None:
                geo["indices"] = hashlib.sha256(blob(doc, binc, p["indices"])).hexdigest()
                tris += doc["accessors"][p["indices"]]["count"] // 3
    # 动画数据指纹（应当各文件不同）
    anim = []
    for a in doc.get("animations", []):
        h = hashlib.sha256()
        for s in a.get("samplers", []):
            h.update(blob(doc, binc, s["input"]))
            h.update(blob(doc, binc, s["output"]))
        anim.append({"name": a.get("name"), "sha256": h.hexdigest()[:16],
                     "channels": len(a.get("channels", [])),
                     "mb": round(sum(len(blob(doc, binc, s["output"])) for s in a.get("samplers", [])) / 1048576, 3)})
    return {
        "file": path.name, "mb": round(size / 1048576, 2), "triangles": tris,
        "images": imgs, "image_bytes": sum(i["bytes"] for i in imgs),
        "geo": geo, "animations": anim,
    }


def main():
    out_path = None
    for a in sys.argv[1:]:
        if a.startswith("--out="):
            out_path = a.split("=", 1)[1]
    rows = [analyse(p) for p in sorted(Path("models/dance").glob("*.glb"))
            if not p.name.endswith("_opt.glb")]

    def group(keyfn):
        g = {}
        for r in rows:
            g.setdefault(keyfn(r), []).append(r["file"])
        return {k: v for k, v in g.items()}

    tex_groups = group(lambda r: tuple(i["sha256"] for i in r["images"]))
    geo_groups = group(lambda r: tuple(sorted(r["geo"].items())))

    rep = {
        "files": len(rows),
        "total_mb": round(sum(r["mb"] for r in rows), 2),
        "texture_identical_all": len(tex_groups) == 1,
        "texture_groups": {("+" .join(str(i["bytes"]) + "B" for i in k) if False else str(n)): v
                           for n, v in [(len(v), k) for k, v in tex_groups.items()]},
        "geometry_identical_all": len(geo_groups) == 1,
        "geometry_group_sizes": [len(v) for v in geo_groups.values()],
        "distinct_texture_sets": len(tex_groups),
        "distinct_geometry_sets": len(geo_groups),
        "distinct_animation_sets": len({tuple(a["sha256"] for a in r["animations"]) for r in rows}),
        "texture_bytes_once": rows[0]["image_bytes"] if rows else 0,
        "texture_bytes_repeated": sum(r["image_bytes"] for r in rows),
        "rows": rows,
    }
    rep["wasted_texture_mb"] = round((rep["texture_bytes_repeated"] - rep["texture_bytes_once"]) / 1048576, 2)
    text = json.dumps(rep, ensure_ascii=False, indent=1)
    if out_path:
        open(out_path, "w", encoding="utf-8").write(text)
        print("wrote", out_path)
    else:
        print(text)
    return 0


if __name__ == "__main__":
    sys.exit(main())
