# -*- coding: utf-8 -*-
"""石碑贴图降采样的**视觉差异量化**（纯 Python + Pillow，不依赖 Blender）。

方法：
  对每张原始 2048² 贴图，模拟"降到 N² 后再放回 2048² 显示"的信息损失，
  与原始图逐像素比较，输出：
    - mean_abs_diff  平均绝对差（0~255，越小越好）
    - max_local_diff 最大局部差（9×9 邻域均值差，抑制单像素噪点）
    - psnr           峰值信噪比（dB，>40 通常肉眼难辨，<30 明显可见）
只统计有内容的像素（忽略全透明/纯黑留白）。

同时给出**浮雕板 2048 vs 1024** 的代价，用于回答"必须保 2048 吗"。
"""
import io
import json
import math
import os
import struct
from pathlib import Path

from PIL import Image, ImageFilter

PROJ = Path(r"D:\Users\pyz86\Desktop\AI产品\无事发生")
OUT = PROJ / "models" / "generated" / "stele_texture_diff.json"

FILES = {
    "base": "models/generated/raw/stele2_base_raw.glb",
    "shaft": "models/generated/raw/stele2_shaft_raw.glb",
    "relief": "models/generated/raw/stele2_relief_raw.glb",
    "debris": "models/generated/raw/stele2_debris_raw.glb",
}


def read_glb_images(path: Path):
    """从 GLB 抽出所有内嵌图片（原始字节）。"""
    data = path.read_bytes()
    assert data[:4] == b"glTF", path
    off = 12
    js = None
    binc = b""
    while off < len(data):
        clen, ctype = struct.unpack_from("<II", data, off)
        off += 8
        chunk = data[off:off + clen]
        off += clen
        if ctype == 0x4E4F534A:
            js = json.loads(chunk.decode("utf-8"))
        elif ctype == 0x004E4942:
            binc = chunk
    imgs = []
    for im in (js or {}).get("images", []):
        bv = im.get("bufferView")
        if bv is None:
            continue
        v = js["bufferViews"][bv]
        start = v.get("byteOffset", 0)
        imgs.append(binc[start:start + v["byteLength"]])
    return imgs


def metrics(a: Image.Image, b: Image.Image):
    """a=原图, b=降采样再放大后的图。返回差异指标。"""
    a = a.convert("RGB")
    b = b.convert("RGB")
    if a.size != b.size:
        b = b.resize(a.size, Image.LANCZOS)
    pa = a.load()
    pb = b.load()
    w, h = a.size
    total = 0
    n = 0
    # 采样步长：2048² 全量太慢，按步长 4 采样（≈26 万像素，足够稳定）
    step = 4
    diffs = []
    for y in range(0, h, step):
        for x in range(0, w, step):
            r1, g1, b1 = pa[x, y]
            r2, g2, b2 = pb[x, y]
            if r1 + g1 + b1 < 8:      # 近黑留白跳过
                continue
            d = (abs(r1 - r2) + abs(g1 - g2) + abs(b1 - b2)) / 3.0
            diffs.append(d)
            total += d * d
            n += 1
    if not n:
        return None
    mse = total / n
    mean_abs = sum(diffs) / n
    # 局部最大差：对差值做 9×9 均值平滑后再取最大（避免单像素噪点）
    diff_img = Image.new("L", (w, h))
    dp = diff_img.load()
    for y in range(0, h, step):
        for x in range(0, w, step):
            r1, g1, b1 = pa[x, y]
            r2, g2, b2 = pb[x, y]
            v = int((abs(r1 - r2) + abs(g1 - g2) + abs(b1 - b2)) / 3.0)
            for yy in range(y, min(y + step, h)):
                for xx in range(x, min(x + step, w)):
                    dp[xx, yy] = v
    blurred = diff_img.filter(ImageFilter.BoxBlur(4))
    max_local = max(blurred.getdata())
    psnr = 10 * math.log10(255.0 ** 2 / mse) if mse > 0 else 99.0
    return {"mean_abs_diff": round(mean_abs, 2), "max_local_diff": int(max_local),
            "psnr_db": round(psnr, 2), "sampled_pixels": n}


report = {}
print("=== 石碑贴图降采样视觉差异量化 ===\n")
for name, rel in FILES.items():
    p = PROJ / rel
    if not p.exists():
        print("[缺]", rel); continue
    imgs = read_glb_images(p)
    report[name] = []
    print("[%s] 内嵌图片 %d 张" % (name, len(imgs)))
    for idx, raw in enumerate(imgs):
        try:
            im = Image.open(io.BytesIO(raw))
            im.load()
        except Exception as e:  # noqa: BLE001
            print("   图%d 解码失败: %s" % (idx, e)); continue
        w, h = im.size
        row = {"image_index": idx, "orig_size": [w, h], "orig_bytes": len(raw)}
        for target in (1024, 512):
            if w <= target:
                continue
            small = im.resize((target, target), Image.LANCZOS)
            back = small.resize((w, h), Image.LANCZOS)     # 模拟"显示时放大回原尺寸"
            m = metrics(im, back)
            row["to_%d" % target] = m
        report[name].append(row)
        d1024 = row.get("to_1024") or {}
        d512 = row.get("to_512") or {}
        print("   图%d %dx%d  %6.2f MB → 1024²: mean=%.2f max=%s psnr=%.1fdB | 512²: mean=%.2f psnr=%.1fdB"
              % (idx, w, h, len(raw) / 1048576,
                 d1024.get("mean_abs_diff", -1), d1024.get("max_local_diff", "?"),
                 d1024.get("psnr_db", -1),
                 d512.get("mean_abs_diff", -1), d512.get("psnr_db", -1)))

OUT.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
print("\n已写入", OUT)

# ---- 汇总判断 ----
print("\n=== 判定（mean_abs_diff / psnr）===")
print("  经验口径：psnr > 40dB 肉眼基本不可辨；35~40 轻微；<35 可辨；<30 明显")
for name, rows in report.items():
    m1 = [r["to_1024"]["mean_abs_diff"] for r in rows if r.get("to_1024")]
    p1 = [r["to_1024"]["psnr_db"] for r in rows if r.get("to_1024")]
    if m1:
        verdict = "不可辨" if min(p1) > 40 else ("轻微" if min(p1) > 35 else ("可辨" if min(p1) > 30 else "明显"))
        print("  %-7s →1024²  mean %.2f  psnr %.1f~%.1fdB  => %s" % (name, sum(m1) / len(m1), min(p1), max(p1), verdict))
