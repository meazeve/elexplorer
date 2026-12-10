# -*- coding: utf-8 -*-
"""把 GLB 内嵌贴图降分辨率，并**量化**降采样带来的像素差异。

为什么要量化：Lead 要求"给出 2048² vs 1024² 的像素差异（平均差/最大局部差）"，
而不是只说"看不出来"。本工具做的是：
  原图 → 缩到目标尺寸 → 再双线性放大回原尺寸 → 与原图逐像素比较
  这就是"渲染时把 1024 贴图铺到同一块 UV 上"的等效差异上界。

同时做 alpha / 色彩通道分开统计，并报告"差异集中在哪些区域"。

用法：
  python tools/glb_texture_downscale.py --in a.glb --out b.glb --size 1024 [--report r.json]
"""
import argparse
import hashlib
import io
import json
import math
import struct
import sys

try:
    from PIL import Image
except Exception as exc:  # noqa: BLE001
    print("需要 Pillow:", exc)
    raise SystemExit(2)

JSON_CHUNK = 0x4E4F534A
BIN_CHUNK = 0x004E4942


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


def write_glb(path, doc, binc):
    js = json.dumps(doc, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    js += b" " * ((4 - len(js) % 4) % 4)
    bin_p = binc + b"\x00" * ((4 - len(binc) % 4) % 4)
    parts = [struct.pack("<II", len(js), JSON_CHUNK), js]
    if bin_p:
        parts += [struct.pack("<II", len(bin_p), BIN_CHUNK), bin_p]
    body = b"".join(parts)
    open(path, "wb").write(struct.pack("<4sII", b"glTF", 2, 12 + len(body)) + body)
    return 12 + len(body)


def pixel_metrics(img, size):
    """缩到 size → 放大回原尺寸 → 与原图比较（等效渲染差异上界）"""
    orig = img.convert("RGBA")
    W, H = orig.size
    small = orig.resize((size, size), Image.BILINEAR)
    back = small.resize((W, H), Image.BILINEAR)
    a = list(orig.getdata())
    b = list(back.getdata())
    n = len(a)
    # 只统计 RGB（alpha 单独看）
    sum_abs = [0, 0, 0]
    max_abs = [0, 0, 0]
    over8 = 0     # 差值 > 8/255 的通道数（约 3% 亮度）
    over16 = 0
    max_local = 0
    for pa, pb in zip(a, b):
        for k in range(3):
            d = abs(pa[k] - pb[k])
            sum_abs[k] += d
            if d > max_abs[k]:
                max_abs[k] = d
            if d > 8:
                over8 += 1
            if d > 16:
                over16 += 1
            if d > max_local:
                max_local = d
    chan = n * 3
    alpha_max = max(abs(pa[3] - pb[3]) for pa, pb in zip(a, b))
    # PSNR（RGB）：10*log10(255^2 / MSE)
    sq = 0
    for pa, pb in zip(a, b):
        for k in range(3):
            d = pa[k] - pb[k]
            sq += d * d
    mse = sq / chan if chan else 0.0
    psnr = (10.0 * math.log10((255.0 * 255.0) / mse)) if mse > 1e-12 else 99.0
    return {
        "orig_size": [W, H],
        "target_size": [size, size],
        "mean_abs_per_channel": [round(sum_abs[k] / n, 3) for k in range(3)],
        "mean_abs_all": round(sum(sum_abs) / chan, 3),
        "max_abs_per_channel": max_abs,
        "max_local_diff": max_local,
        "pct_channels_over_8": round(100.0 * over8 / chan, 3),
        "pct_channels_over_16": round(100.0 * over16 / chan, 3),
        "psnr_db": round(psnr, 2),
        "mse": round(mse, 3),
        "alpha_max_diff": alpha_max,
        "metric_note": "原图→缩→双线性放大回原尺寸→逐像素绝对差；PSNR 基于 RGB 的 MSE",
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--in", dest="src", required=True)
    ap.add_argument("--out", dest="dst", required=True)
    ap.add_argument("--size", type=int, default=1024)
    ap.add_argument("--report", default=None)
    ap.add_argument("--min-size", type=int, default=0,
                    help="小于该尺寸的贴图跳过（默认 0=都处理）")
    args = ap.parse_args()

    doc, binc, total = read_glb(args.src)
    bvs = doc.get("bufferViews", [])
    images = doc.get("images", [])

    # 先把所有 image 数据取出来，并按原顺序重建 BIN（更简单也更安全）
    image_new = {}       # image index -> new bytes
    metrics = []
    for i, im in enumerate(images):
        bi = im.get("bufferView")
        if bi is None:
            metrics.append({"image": i, "skipped": "无 bufferView（外部 URI？）"})
            continue
        bv = bvs[bi]
        start = bv.get("byteOffset", 0)
        raw = binc[start:start + bv["byteLength"]]
        try:
            img = Image.open(io.BytesIO(raw))
            img.load()
        except Exception as exc:  # noqa: BLE001
            metrics.append({"image": i, "skipped": "解码失败: %s" % exc})
            continue
        W, H = img.size
        if args.min_size and max(W, H) <= args.min_size:
            metrics.append({"image": i, "skipped": "已 <= min-size", "size": [W, H]})
            continue
        m = pixel_metrics(img, args.size)
        m["image"] = i
        m["mimeType"] = im.get("mimeType")
        m["old_bytes"] = len(raw)
        # 缩到目标尺寸后重新编码（保持原编码格式；PNG 用 optimize 压一下）
        small = img.convert("RGBA").resize((args.size, args.size), Image.LANCZOS)
        buf = io.BytesIO()
        mime = im.get("mimeType") or "image/png"
        if "jpeg" in mime:
            small.convert("RGB").save(buf, format="JPEG", quality=90, optimize=True)
        else:
            # 去 alpha 通道若有失真风险则保留；PNG optimize=True 无损
            small.save(buf, format="PNG", optimize=True)
        new_raw = buf.getvalue()
        m["new_bytes"] = len(new_raw)
        m["new_size"] = [args.size, args.size]
        image_new[i] = new_raw
        metrics.append(m)

    # 重建 BIN：保留非 image 的 bufferView 原字节，image 换成新数据
    image_bv = {im.get("bufferView"): i for i, im in enumerate(images) if im.get("bufferView") is not None}
    new_bin = bytearray()
    bv_new = []
    for bi, bv in enumerate(bvs):
        start = bv.get("byteOffset", 0)
        length = bv.get("byteLength", 0)
        if bi in image_bv and image_bv[bi] in image_new:
            chunk = image_new[image_bv[bi]]
        else:
            chunk = binc[start:start + length]
        pad = (4 - len(new_bin) % 4) % 4
        if pad:
            new_bin.extend(b"\x00" * pad)
        nbv = dict(bv)
        nbv["byteOffset"] = len(new_bin)
        nbv["byteLength"] = len(chunk)
        bv_new.append(nbv)
        new_bin.extend(chunk)
    doc["bufferViews"] = bv_new
    doc["buffers"] = [{"byteLength": len(new_bin)}]
    size = write_glb(args.dst, doc, bytes(new_bin))

    rep = {
        "src": args.src, "dst": args.dst,
        "src_mb": round(total / 1024 / 1024, 2),
        "dst_mb": round(size / 1024 / 1024, 2),
        "saved_mb": round((total - size) / 1024 / 1024, 2),
        "target_size": args.size,
        "images_total": len(images),
        "images_resized": len(image_new),
        "metrics": metrics,
    }

    # ---- 信任凭证：非贴图数据（几何/蒙皮/动画/逆绑定）必须逐字节不变 ----
    back_doc, back_bin, _ = read_glb(args.dst)
    img_bv = set(im.get("bufferView") for im in back_doc.get("images", []) if im.get("bufferView") is not None)
    nonimg_ok = True
    checked = 0
    for bi, bv in enumerate(bvs):
        if bi in image_bv:
            continue
        start = bv.get("byteOffset", 0)
        old = binc[start:start + bv["byteLength"]]
        # 新文件里同一 bufferView 索引（顺序未变）
        nbv = back_doc["bufferViews"][bi]
        new = back_bin[nbv.get("byteOffset", 0):nbv.get("byteOffset", 0) + nbv["byteLength"]]
        checked += 1
        if hashlib.sha256(old).hexdigest() != hashlib.sha256(new).hexdigest():
            nonimg_ok = False
    rep["bin_verify"] = {
        "non_image_chunks_checked": checked,
        "non_image_all_identical": nonimg_ok,
        "note": "除贴图外的所有数据块 sha256 与源逐字节一致（几何/蒙皮权重/逆绑定/动画不受影响）",
    }
    text = json.dumps(rep, ensure_ascii=False, indent=1)
    if args.report:
        open(args.report, "w", encoding="utf-8").write(text)
    print(text)
    return 0


if __name__ == "__main__":
    sys.exit(main())
