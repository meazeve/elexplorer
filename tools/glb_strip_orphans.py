# -*- coding: utf-8 -*-
"""剔除 GLB 里未被引用的 bufferView，并重打包 BIN（零画质损失）。

原理：glTF 2.0 里，加载器只通过 accessors（几何/蒙皮/动画）与 images 读数据。
没被任何 accessor / image / extension 引用的 bufferView 永远不会被读到。

本工具做三件事：
  1. 穷举所有引用点（含 morph targets / sparse accessor / extensions），确定"活"bufferView
  2. 只保留活数据，按 4 字节对齐重写到新 BIN，并**重编号**所有 byteOffset/bufferView 索引
  3. 复核：删后无悬空引用（每个 accessor/image 的 bufferView 都在范围内）、
     活 bufferView 的字节内容与源逐字节一致、JSON 语义等其他字段不动

用法：
  python tools/glb_strip_orphans.py --in a.glb --out b.glb [--drop-images-of N] [--report r.json]
"""
import argparse
import hashlib
import json
import struct
import sys

JSON_CHUNK = 0x4E4F534A
BIN_CHUNK = 0x004E4942


def read_glb(path):
    data = open(path, "rb").read()
    if data[:4] != b"glTF":
        raise ValueError("不是 GLB: " + path)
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
    if doc is None:
        raise ValueError("无 JSON chunk")
    return doc, binc, len(data)


def write_glb(path, doc, binc):
    js = json.dumps(doc, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    js += b" " * ((4 - len(js) % 4) % 4)
    bin_padded = binc + b"\x00" * ((4 - len(binc) % 4) % 4)
    parts = [struct.pack("<II", len(js), JSON_CHUNK), js]
    if bin_padded:
        parts += [struct.pack("<II", len(bin_padded), BIN_CHUNK), bin_padded]
    body = b"".join(parts)
    open(path, "wb").write(struct.pack("<4sII", b"glTF", 2, 12 + len(body)) + body)
    return 12 + len(body)


def collect_live(doc):
    """返回 (live_bv_set, live_acc_set, labels) —— 穷举所有引用点"""
    bvs = doc.get("bufferViews", [])
    accs = doc.get("accessors", [])
    live_bv = set()
    live_acc = set()
    labels = {}

    def touch_acc(ai, label):
        if ai is None:
            return
        live_acc.add(ai)
        a = accs[ai]
        if a.get("bufferView") is not None:
            live_bv.add(a["bufferView"])
            labels.setdefault(a["bufferView"], set()).add(label)
        sp = a.get("sparse")
        if sp:
            for k in ("indices", "values"):
                bi = (sp.get(k) or {}).get("bufferView")
                if bi is not None:
                    live_bv.add(bi)
                    labels.setdefault(bi, set()).add(label + "/sparse-" + k)

    for m in doc.get("meshes", []):
        for p in m.get("primitives", []):
            for name, ai in (p.get("attributes") or {}).items():
                touch_acc(ai, "attr:" + name)
            if p.get("indices") is not None:
                touch_acc(p["indices"], "indices")
            for t in (p.get("targets") or []):
                for name, ai in t.items():
                    touch_acc(ai, "morph:" + name)
    for sk in doc.get("skins", []):
        touch_acc(sk.get("inverseBindMatrices"), "skin:ibm")
    for a in doc.get("animations", []):
        for s in a.get("samplers", []):
            touch_acc(s.get("input"), "anim:in")
            touch_acc(s.get("output"), "anim:out")
    for im in doc.get("images", []):
        bi = im.get("bufferView")
        if bi is not None:
            live_bv.add(bi)
            labels.setdefault(bi, set()).add("image")

    def walk(node, path):
        """递归扫 extensions/extras 里的 bufferView 整数引用（保守，宁可多留）"""
        if isinstance(node, dict):
            for k, v in node.items():
                if k == "bufferView" and isinstance(v, int):
                    live_bv.add(v)
                    labels.setdefault(v, set()).add("ext-ref")
                else:
                    walk(v, path + "/" + str(k))
        elif isinstance(node, list):
            for i, v in enumerate(node):
                walk(v, path + "/" + str(i))

    walk(doc.get("extensions") or {}, "ext")
    for m in doc.get("materials", []):
        walk(m.get("extensions") or {}, "mat")
    return live_bv, live_acc, labels


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--in", dest="src", required=True)
    ap.add_argument("--out", dest="dst", required=True)
    ap.add_argument("--report", default=None)
    args = ap.parse_args()

    doc, binc, total = read_glb(args.src)
    bvs = doc.get("bufferViews", [])
    live_bv, live_acc, labels = collect_live(doc)

    src_bin_sha = hashlib.sha256(binc).hexdigest()

    # ---- 重打包：按原顺序追加活数据，4 字节对齐 ----
    new_bin = bytearray()
    bv_map = {}
    new_bvs = []
    kept = []
    for bi, bv in enumerate(bvs):
        if bi not in live_bv:
            continue
        start = bv.get("byteOffset", 0)
        length = bv.get("byteLength", 0)
        chunk = binc[start:start + length]
        # 对齐：bufferView 的 byteOffset 必须是 component size 的倍数，4 字节安全
        pad = (4 - len(new_bin) % 4) % 4
        if pad:
            new_bin.extend(b"\x00" * pad)
        nbv = dict(bv)
        nbv["byteOffset"] = len(new_bin)
        nbv["byteLength"] = length
        bv_map[bi] = len(new_bvs)
        new_bvs.append(nbv)
        kept.append({"from": bi, "to": len(new_bvs) - 1, "bytes": length,
                     "labels": sorted(labels.get(bi, {"?"}))})
        new_bin.extend(chunk)

    new_bin = bytes(new_bin)
    doc["bufferViews"] = new_bvs

    # ---- 孤儿 accessor：一并删除并重编号（否则它们会指向被删的 bufferView）----
    accs_old = doc.get("accessors", [])
    acc_map = {}
    new_accs = []
    for ai, a in enumerate(accs_old):
        if ai not in live_acc:
            continue
        acc_map[ai] = len(new_accs)
        new_accs.append(a)
    dropped_acc = [ai for ai in range(len(accs_old)) if ai not in live_acc]
    doc["accessors"] = new_accs

    def remap_acc(ai):
        if ai is None:
            return None
        return acc_map[ai]

    for m in doc.get("meshes", []):
        for p in m.get("primitives", []):
            if p.get("attributes"):
                p["attributes"] = {k: remap_acc(v) for k, v in p["attributes"].items()}
            if p.get("indices") is not None:
                p["indices"] = remap_acc(p["indices"])
            for t in (p.get("targets") or []):
                for k in list(t.keys()):
                    t[k] = remap_acc(t[k])
    for sk in doc.get("skins", []):
        if sk.get("inverseBindMatrices") is not None:
            sk["inverseBindMatrices"] = remap_acc(sk["inverseBindMatrices"])
    for an in doc.get("animations", []):
        for s in an.get("samplers", []):
            s["input"] = remap_acc(s["input"])
            s["output"] = remap_acc(s["output"])

    # 重编号 accessors 的 bufferView（此时 accs 已是保留集）
    for a in doc.get("accessors", []):
        if a.get("bufferView") is not None:
            a["bufferView"] = bv_map[a["bufferView"]]
        sp = a.get("sparse")
        if sp:
            for k in ("indices", "values"):
                if (sp.get(k) or {}).get("bufferView") is not None:
                    sp[k]["bufferView"] = bv_map[sp[k]["bufferView"]]
    # 重编号 images
    for im in doc.get("images", []):
        if im.get("bufferView") is not None:
            im["bufferView"] = bv_map[im["bufferView"]]
    doc["buffers"] = [{"byteLength": len(new_bin)}]

    size = write_glb(args.dst, doc, new_bin)

    # ---------------- 复核 ----------------
    back_doc, back_bin, back_size = read_glb(args.dst)
    nbvs = back_doc["bufferViews"]
    problems = []
    # 1) 无悬空引用
    for i, a in enumerate(back_doc.get("accessors", [])):
        bi = a.get("bufferView")
        if bi is not None and not (0 <= bi < len(nbvs)):
            problems.append("accessor %d 引用越界 bufferView %s" % (i, bi))
        if bi is not None:
            bv = nbvs[bi]
            acc_size = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}[a["type"]]
            comp = {5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4}[a["componentType"]]
            need = a["count"] * acc_size * comp
            if bv["byteLength"] < need:
                problems.append("accessor %d 需要 %d 字节，bufferView 只有 %d" % (i, need, bv["byteLength"]))
    for i, im in enumerate(back_doc.get("images", [])):
        bi = im.get("bufferView")
        if bi is not None and not (0 <= bi < len(nbvs)):
            problems.append("image %d 引用越界 bufferView %s" % (i, bi))
    # 2) 活数据逐字节一致（按 labels 核验几个关键块）
    verified = []
    for k in kept:
        to = k["to"]
        bv = nbvs[to]
        chunk_new = back_bin[bv["byteOffset"]:bv["byteOffset"] + bv["byteLength"]]
        src_bv = bvs[k["from"]]
        chunk_src = binc[src_bv.get("byteOffset", 0):src_bv.get("byteOffset", 0) + src_bv["byteLength"]]
        verified.append({
            "bufferView": to,
            "labels": k["labels"],
            "bytes": bv["byteLength"],
            "identical": hashlib.sha256(chunk_new).hexdigest() == hashlib.sha256(chunk_src).hexdigest(),
        })
    dropped = [{"bufferView": bi, "bytes": bvs[bi].get("byteLength", 0),
                "labels": sorted(labels.get(bi, {"未引用"}))}
               for bi in range(len(bvs)) if bi not in live_bv]

    rep = {
        "src": args.src, "dst": args.dst,
        "src_bytes": total, "src_mb": round(total / 1024 / 1024, 2),
        "dst_bytes": back_size, "dst_mb": round(back_size / 1024 / 1024, 2),
        "saved_bytes": total - back_size,
        "saved_mb": round((total - back_size) / 1024 / 1024, 2),
        "saved_pct": round(100.0 * (total - back_size) / max(1, total), 1),
        "bufferViews_before": len(bvs), "bufferViews_after": len(nbvs),
        "accessors_before": len(accs_old), "accessors_after": len(back_doc.get("accessors", [])),
        "dropped_accessors": dropped_acc,
        "dropped": dropped,
        "dropped_total_mb": round(sum(d["bytes"] for d in dropped) / 1024 / 1024, 2),
        "verified": verified,
        "all_kept_identical": all(v["identical"] for v in verified),
        "problems": problems,
        "src_bin_sha256": src_bin_sha[:16],
        "dst_bin_sha256": hashlib.sha256(back_bin).hexdigest()[:16],
        "animations": [a.get("name") for a in back_doc.get("animations", [])],
        "skins": len(back_doc.get("skins", [])),
        "bones": len(back_doc["skins"][0]["joints"]) if back_doc.get("skins") else 0,
    }
    text = json.dumps(rep, ensure_ascii=False, indent=1)
    if args.report:
        open(args.report, "w", encoding="utf-8").write(text)
    print(text)
    return 0 if not problems and rep["all_kept_identical"] else 1


if __name__ == "__main__":
    sys.exit(main())
