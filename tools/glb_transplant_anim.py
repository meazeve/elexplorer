# -*- coding: utf-8 -*-
"""把源 glb 的动画**原样移植**到 LOD glb 里（纯 Python，不经 Blender）。

为什么需要：Blender 重导出会把动画展开成"每根骨 T/R/S"（实测 53 通道 → 156 通道），
虽然时长和观感一致，但通道数/关键帧数与源不同。这个工具直接把源的
animations（samplers + channels + 采样数据）搬过去，做到：
  * 通道数一致、关键帧数一致、时长一致
  * 目标节点按 **名字** 重新映射（不依赖索引顺序）

安全性：任何一个目标节点名在 LOD 里找不到 → 立即失败，不产出半成品。

用法：
  python tools/glb_transplant_anim.py --lod a_lod.glb --src a.glb --out b.glb [--report r.json]
"""
import argparse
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
    return doc, binc


def write_glb(path, doc, binc):
    js = json.dumps(doc, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    js += b" " * ((4 - len(js) % 4) % 4)
    bp = binc + b"\x00" * ((4 - len(binc) % 4) % 4)
    parts = [struct.pack("<II", len(js), JSON_CHUNK), js]
    if bp:
        parts += [struct.pack("<II", len(bp), BIN_CHUNK), bp]
    body = b"".join(parts)
    open(path, "wb").write(struct.pack("<4sII", b"glTF", 2, 12 + len(body)) + body)
    return 12 + len(body)


def acc_bytes(src_doc, src_bin, ai):
    """取一个 float accessor 的原始字节（连续、无 stride 假设）"""
    a = src_doc["accessors"][ai]
    bv = src_doc["bufferViews"][a["bufferView"]]
    ncomp = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}[a["type"]]
    comp = {5126: 4, 5121: 1, 5123: 2, 5125: 4}[a["componentType"]]
    need = a["count"] * ncomp * comp
    stride = bv.get("byteStride") or (ncomp * comp)
    start = bv.get("byteOffset", 0) + a.get("byteOffset", 0)
    if stride != ncomp * comp:
        # 有 stride：逐元素拷贝
        out = bytearray()
        for i in range(a["count"]):
            o = start + i * stride
            out.extend(src_bin[o:o + ncomp * comp])
        return bytes(out), a
    return src_bin[start:start + need], a


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--lod", required=True)
    ap.add_argument("--src", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--report", default=None)
    args = ap.parse_args()

    lod_doc, lod_bin = read_glb(args.lod)
    src_doc, src_bin = read_glb(args.src)

    # 名字 → 索引
    lod_by_name = {}
    for i, n in enumerate(lod_doc.get("nodes", [])):
        nm = n.get("name")
        if nm is not None:
            lod_by_name[nm] = i

    src_anims = src_doc.get("animations", [])
    if not src_anims:
        rep = {"lod": args.lod, "src": args.src, "note": "源没有动画，跳过", "skipped": True}
        write_glb(args.out, lod_doc, lod_bin)
        text = json.dumps(rep, ensure_ascii=False, indent=1)
        if args.report:
            open(args.report, "w", encoding="utf-8").write(text)
        print(text)
        return 0

    # 从 LOD 里删掉自带的 animations（用源替换）
    lod_doc["animations"] = []
    lod_doc.pop("animations", None)

    new_bin = bytearray(lod_bin)
    new_bvs = list(lod_doc.get("bufferViews", []))
    new_accs = list(lod_doc.get("accessors", []))

    def append_blob(data):
        pad = (4 - len(new_bin) % 4) % 4
        if pad:
            new_bin.extend(b"\x00" * pad)
        off = len(new_bin)
        new_bin.extend(data)
        new_bvs.append({"buffer": 0, "byteOffset": off, "byteLength": len(data)})
        return len(new_bvs) - 1

    def clone_acc(ai):
        raw, a = acc_bytes(src_doc, src_bin, ai)
        bi = append_blob(raw)
        na = {k: a[k] for k in ("componentType", "count", "type") if k in a}
        na["bufferView"] = bi
        if "byteOffset" in a:
            na["byteOffset"] = 0
        if "min" in a:
            na["min"] = a["min"]
        if "max" in a:
            na["max"] = a["max"]
        if "normalized" in a:
            na["normalized"] = a["normalized"]
        new_accs.append(na)
        return len(new_accs) - 1

    out_anims = []
    problems = []
    for anim in src_anims:
        samplers = []
        acc_map = {}
        for s in anim.get("samplers", []):
            for k in ("input", "output"):
                if s[k] not in acc_map:
                    acc_map[s[k]] = clone_acc(s[k])
            samplers.append({"input": acc_map[s["input"]], "output": acc_map[s["output"]]})
        channels = []
        for c in anim.get("channels", []):
            t = c.get("target", {})
            node_idx = t.get("node")
            nm = src_doc["nodes"][node_idx].get("name") if node_idx is not None else None
            new_idx = lod_by_name.get(nm)
            if new_idx is None:
                problems.append("节点名在 LOD 里找不到: %r" % nm)
                continue
            channels.append({"sampler": c["sampler"],
                             "target": {"node": new_idx, "path": t.get("path")}})
        out_anims.append({"name": anim.get("name"), "samplers": samplers, "channels": channels})

    if problems:
        print(json.dumps({"error": "移植失败，未写出", "problems": problems[:10]}, ensure_ascii=False))
        return 1

    lod_doc["animations"] = out_anims
    lod_doc["bufferViews"] = new_bvs
    lod_doc["accessors"] = new_accs
    lod_doc["buffers"] = [{"byteLength": len(new_bin)}]
    size = write_glb(args.out, lod_doc, bytes(new_bin))

    # ---- 复核：与源逐项比 ----
    chk_doc, _ = read_glb(args.out)
    def anim_stats(doc):
        out = []
        for a in doc.get("animations", []):
            dur = 0.0
            kf = 0
            for s in a.get("samplers", []):
                acc = doc["accessors"][s["input"]]
                if acc.get("max"):
                    dur = max(dur, float(acc["max"][0]))
                kf += acc["count"]
            out.append({"name": a.get("name"), "duration_s": round(dur, 6),
                        "channels": len(a.get("channels", [])), "keyframes": kf})
        return out
    rep = {
        "lod_in": args.lod, "src": args.src, "out": args.out,
        "out_mb": round(size / 1048576, 2),
        "src_animations": anim_stats(src_doc),
        "out_animations": anim_stats(chk_doc),
        "channels_match": [x["channels"] for x in anim_stats(src_doc)] == [y["channels"] for y in anim_stats(chk_doc)],
        "keyframes_match": [x["keyframes"] for x in anim_stats(src_doc)] == [y["keyframes"] for y in anim_stats(chk_doc)],
        "durations_match": [x["duration_s"] for x in anim_stats(src_doc)] == [y["duration_s"] for y in anim_stats(chk_doc)],
        "names_match": [x["name"] for x in anim_stats(src_doc)] == [y["name"] for y in anim_stats(chk_doc)],
        "problems": problems,
    }
    text = json.dumps(rep, ensure_ascii=False, indent=1)
    if args.report:
        open(args.report, "w", encoding="utf-8").write(text)
    print(text)
    return 0 if (rep["channels_match"] and rep["keyframes_match"] and rep["durations_match"]
                 and rep["names_match"]) else 1


if __name__ == "__main__":
    sys.exit(main())
