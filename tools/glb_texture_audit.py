# -*- coding: utf-8 -*-
"""列出 GLB 内每张贴图的尺寸/格式/字节数/sha256，并检测跨文件重复。

用途：判断"贴图占大头"时，是单纯降分辨率就够，还是同一张贴图被多个 glb 重复内嵌
（后者可以用外部共享贴图进一步收益，但属结构改动，需上层批准）。

用法：python tools/glb_texture_audit.py a.glb b.glb ...
"""
import hashlib
import io
import json
import struct
import sys

JSON_CHUNK = 0x4E4F534A
BIN_CHUNK = 0x004E4942

try:
    from PIL import Image
except Exception:  # noqa: BLE001
    Image = None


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
    imgs = []
    for i, im in enumerate(doc.get("images", [])):
        bi = im.get("bufferView")
        if bi is None:
            imgs.append({"index": i, "note": "外部 URI", "uri": im.get("uri")})
            continue
        bv = bvs[bi]
        raw = binc[bv.get("byteOffset", 0):bv.get("byteOffset", 0) + bv["byteLength"]]
        size = None
        if Image is not None:
            try:
                im2 = Image.open(io.BytesIO(raw))
                size = list(im2.size)
            except Exception:  # noqa: BLE001
                size = None
        imgs.append({
            "index": i,
            "bytes": len(raw),
            "mb": round(len(raw) / 1048576, 2),
            "size": size,
            "mimeType": im.get("mimeType"),
            "sha256": hashlib.sha256(raw).hexdigest()[:16],
        })
    # 材质用了哪几张
    used = set()
    for m in doc.get("materials", []):
        pbr = m.get("pbrMetallicRoughness", {})
        for k in ("baseColorTexture", "metallicRoughnessTexture"):
            if k in pbr:
                used.add(("tex", pbr[k]["index"]))
        for k in ("normalTexture", "occlusionTexture", "emissiveTexture"):
            if k in m:
                used.add(("tex", m[k]["index"]))
    texs = doc.get("textures", [])
    tex_img = []
    for ti, t in enumerate(texs):
        tex_img.append(t.get("source"))
    return {
        "file": path,
        "total_mb": round(total / 1048576, 2),
        "images": imgs,
        "textures": len(texs),
        "texture_sources": tex_img,
        "referenced_texture_indices": sorted({i for _, i in used}),
        "image_bytes_total": sum(x.get("bytes", 0) for x in imgs),
    }


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    out_path = None
    for a in sys.argv[1:]:
        if a.startswith("--out="):
            out_path = a.split("=", 1)[1]
    out = [audit(p) for p in args]
    # 跨文件重复检测
    seen = {}
    dup = []
    for rec in out:
        for im in rec["images"]:
            h = im.get("sha256")
            if not h:
                continue
            if h in seen:
                dup.append({"sha256": h, "size": im.get("size"), "mb": im.get("mb"),
                            "files": [seen[h], rec["file"]]})
            else:
                seen[h] = rec["file"]
    text = json.dumps({"files": out, "cross_file_duplicates": dup}, ensure_ascii=False, indent=1)
    if out_path:
        open(out_path, "w", encoding="utf-8").write(text)
        print("wrote", out_path)
    else:
        print(text)
    return 0


if __name__ == "__main__":
    sys.exit(main())
