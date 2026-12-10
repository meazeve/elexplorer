# -*- coding: utf-8 -*-
"""审计 GLB 里"未被任何东西引用"的 bufferView 到底是什么。

必须查清再删，不能盲删：
  * morph targets（meshes[].primitives[].targets）也是 accessor 来源，漏算会误判
  * extensions 里可能挂 accessor
所以这里穷举所有 accessor 引用点，再列出未被引用的 bufferView 的字节数与内容特征。

用法：python tools/glb_orphan_audit.py <a.glb>
"""
import json
import struct
import sys

JSON_CHUNK = 0x4E4F534A
BIN_CHUNK = 0x004E4942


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


def audit(path):
    doc, binc, total = read_glb(path)
    bvs = doc.get("bufferViews", [])
    accs = doc.get("accessors", [])

    ref = {}          # bufferView -> set(labels)

    def touch_bv(bi, label):
        if bi is None:
            return
        ref.setdefault(bi, set()).add(label)

    def touch_acc(ai, label):
        if ai is None:
            return
        a = accs[ai]
        touch_bv(a.get("bufferView"), label)
        sp = a.get("sparse")
        if sp:
            touch_bv(sp.get("indices", {}).get("bufferView"), label + "(sparse-idx)")
            touch_bv(sp.get("values", {}).get("bufferView"), label + "(sparse-val)")

    morph_targets = 0
    for m in doc.get("meshes", []):
        for p in m.get("primitives", []):
            for name, ai in (p.get("attributes") or {}).items():
                touch_acc(ai, "attr:" + name)
            if p.get("indices") is not None:
                touch_acc(p["indices"], "indices")
            for t in (p.get("targets") or []):
                morph_targets += len(t)
                for name, ai in t.items():
                    touch_acc(ai, "morph:" + name)
    for sk in doc.get("skins", []):
        touch_acc(sk.get("inverseBindMatrices"), "skin:ibm")
    for a in doc.get("animations", []):
        for s in a.get("samplers", []):
            touch_acc(s.get("input"), "anim:input")
            touch_acc(s.get("output"), "anim:output")
    for im in doc.get("images", []):
        touch_bv(im.get("bufferView"), "image")
    # 全局 extensions 里挂的 bufferView（少见，但穷举一下）
    for ext_name, ext in (doc.get("extensions") or {}).items():
        for k, v in (ext or {}).items():
            if isinstance(v, int) and k == "bufferView":
                touch_bv(v, "ext:" + ext_name)

    orphan = []
    for bi, bv in enumerate(bvs):
        if bi in ref:
            continue
        orphan.append({
            "bufferView": bi,
            "byteLength": bv.get("byteLength", 0),
            "mb": round(bv.get("byteLength", 0) / 1024 / 1024, 3),
            "byteOffset": bv.get("byteOffset", 0),
            "byteStride": bv.get("byteStride"),
            "target": bv.get("target"),
        })
    # 有没有完全没被引用的 accessor（另一种孤儿形态）
    used_acc = set()
    for m in doc.get("meshes", []):
        for p in m.get("primitives", []):
            used_acc.update((p.get("attributes") or {}).values())
            if p.get("indices") is not None:
                used_acc.add(p["indices"])
            for t in (p.get("targets") or []):
                used_acc.update(t.values())
    for sk in doc.get("skins", []):
        if sk.get("inverseBindMatrices") is not None:
            used_acc.add(sk["inverseBindMatrices"])
    for a in doc.get("animations", []):
        for s in a.get("samplers", []):
            used_acc.add(s.get("input"))
            used_acc.add(s.get("output"))
    orphan_acc = [i for i in range(len(accs)) if i not in used_acc]

    return {
        "file": path,
        "total_mb": round(total / 1024 / 1024, 2),
        "bin_mb": round(len(binc) / 1024 / 1024, 2),
        "bufferViews": len(bvs),
        "accessors": len(accs),
        "materials": len(doc.get("materials", [])),
        "morph_target_entries": morph_targets,
        "extensionsUsed": doc.get("extensionsUsed"),
        "orphan_bufferViews": orphan,
        "orphan_bytes": sum(o["byteLength"] for o in orphan),
        "orphan_mb": round(sum(o["byteLength"] for o in orphan) / 1024 / 1024, 2),
        "orphan_accessors": len(orphan_acc),
        "referenced_labels": sorted({l for s in ref.values() for l in s}),
    }


if __name__ == "__main__":
    if len(sys.argv) < 2:
        print(__doc__)
        raise SystemExit(2)
    print(json.dumps([audit(p) for p in sys.argv[1:]], ensure_ascii=False, indent=1))
