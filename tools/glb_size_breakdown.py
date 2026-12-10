# -*- coding: utf-8 -*-
"""GLB 体积构成分析：把 BIN 按用途分类（几何属性 / 索引 / 动画 / 逆绑定 / 贴图），
回答"减面到底能省多少、贴图是不是大头"。

用法：python tools/glb_size_breakdown.py <a.glb> [b.glb ...]
"""
import json
import struct
import sys

JSON_CHUNK = 0x4E4F534A
BIN_CHUNK = 0x004E4942

ATTR_KIND = {
    "POSITION": "几何-位置",
    "NORMAL": "几何-法线",
    "TANGENT": "几何-切线",
    "TEXCOORD_0": "几何-UV",
    "TEXCOORD_1": "几何-UV2",
    "JOINTS_0": "蒙皮-关节索引",
    "WEIGHTS_0": "蒙皮-权重",
    "COLOR_0": "几何-顶点色",
}


def read_glb(path):
    data = open(path, "rb").read()
    if data[:4] != b"glTF":
        raise ValueError("不是 GLB")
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


def breakdown(path):
    doc, binc, total = read_glb(path)
    bvs = doc.get("bufferViews", [])
    used = {}          # bufferView index -> 标签

    def tag(idx, label):
        if idx is None:
            return
        used.setdefault(idx, set()).add(label)

    # 几何属性 + 索引
    tri = 0
    for m in doc.get("meshes", []):
        for p in m.get("primitives", []):
            for name, ai in (p.get("attributes") or {}).items():
                acc = doc["accessors"][ai]
                tag(acc.get("bufferView"), ATTR_KIND.get(name, "几何-" + name))
            if p.get("indices") is not None:
                acc = doc["accessors"][p["indices"]]
                tag(acc.get("bufferView"), "几何-索引")
                tri += acc.get("count", 0) // 3
    # 动画采样
    for a in doc.get("animations", []):
        for s in a.get("samplers", []):
            for key in ("input", "output"):
                acc = doc["accessors"][s[key]]
                tag(acc.get("bufferView"), "动画-采样")
    # 逆绑定矩阵
    for sk in doc.get("skins", []):
        if sk.get("inverseBindMatrices") is not None:
            acc = doc["accessors"][sk["inverseBindMatrices"]]
            tag(acc.get("bufferView"), "蒙皮-逆绑定矩阵")
    # 贴图
    img_bytes = 0
    for im in doc.get("images", []):
        if im.get("bufferView") is not None:
            bv = bvs[im["bufferView"]]
            tag(im["bufferView"], "贴图")
            img_bytes += bv.get("byteLength", 0)

    groups = {}
    for bi, bv in enumerate(bvs):
        n = bv.get("byteLength", 0)
        labels = sorted(used.get(bi, {"未引用/杂项"}))
        key = "+".join(labels)
        groups[key] = groups.get(key, 0) + n
    other = len(binc) - sum(bv.get("byteLength", 0) for bv in bvs)

    rows = sorted(groups.items(), key=lambda kv: -kv[1])
    return {
        "file": path,
        "total_bytes": total,
        "total_mb": round(total / 1024 / 1024, 2),
        "bin_bytes": len(binc),
        "json_bytes": total - len(binc) - 12,
        "triangles": tri,
        "vertices": sum(
            doc["accessors"][p["attributes"]["POSITION"]]["count"]
            for m in doc.get("meshes", []) for p in m.get("primitives", [])
            if "POSITION" in (p.get("attributes") or {})
        ),
        "images": len(doc.get("images", [])),
        "image_bytes": img_bytes,
        "image_mb": round(img_bytes / 1024 / 1024, 2),
        "animations": [a.get("name") for a in doc.get("animations", [])],
        "groups": [{"kind": k, "bytes": v, "mb": round(v / 1024 / 1024, 2),
                    "pct": round(100.0 * v / max(1, total), 1)} for k, v in rows],
        "bufferView_gap_bytes": other,
    }


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    out_path = None
    for a in sys.argv[1:]:
        if a.startswith("--out="):
            out_path = a.split("=", 1)[1]
    if not args:
        print(__doc__)
        return 2
    out = [breakdown(p) for p in args]
    text = json.dumps(out, ensure_ascii=False, indent=1)
    if out_path:
        open(out_path, "w", encoding="utf-8").write(text)
        print("wrote", out_path)
    else:
        print(text)
    return 0


if __name__ == "__main__":
    sys.exit(main())
