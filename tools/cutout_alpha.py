#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""白底/浅底 PNG → 透明（alpha）抠图。纯标准库实现，PIL 仅作可选加速。

为什么需要它
------------
本项目所有生图渠道（ModelScope / Z-Image-Turbo 等）输出的是**无 alpha 的 RGB**。
UI 素材（E 键交互图标、任务标记、音符数字、16 枚图标）必须透明才能叠在任何底色上。
`tools/finalize_img.py` 只有 whiten()（把近背景像素推白），**不产出 alpha**，解决不了这个需求。

算法：五步
----------
1. **背景场 B(x,y)**（两种模式）
   - `corner`：四角 patch 中位色，单一常量。适合纯平背景。
   - `envelope`：按 block 网格取"每通道高分位 + 3×3 网格膨胀 + 双线性上采样"，
     得到**空间变化**的背景估计。适合有渐变/暗角的浅底（实测 22_puzzle_items_6.png
     背景是 (213,211,207) 且四角离散度 40.4，单色模型会整体判错）。
2. **泛洪填充**：从画布四边向内的连通区域，颜色距背景场 <= tol 的为"确定背景"。
   **只吃与画布边缘连通的白**，所以主体内部的白（白手套、白琴键、白音符）不会被抠掉。
3. **限深 BFS**：从背景前沿向外走 band 步，得到距离 d 与父指针。
   d=0 背景；d>=band 主体内部（a=1）；0<d<band 是抗锯齿过渡带。
   过渡带内用投影法解混合系数：
       a = clamp( dot(P-B, F-B) / |F-B|^2, 0, 1 )
   F = 沿 BFS 树向外走到第 band 层那个"确定不透明"像素的颜色。
4. **亮度键控**（发光软光晕，可关）：a_lum = (255 - min(R,G,B) - floor) / (255 - floor)。
   生图模型画的青蓝发光（#6fe6ff 一类）在白底上是十几像素宽的"青→白"渐变，
   几何 band 罩不住它。亮度键控把它变成半透明青，叠深色 UI 上就是自然发光。
   最终 a = max(a_geo, a_lum)。
5. **alpha 羽化 + 反预乘去白**
   - 羽化：对 alpha 通道做半径 feather 的可分离盒式模糊。**这是关键**：实测源图轮廓
     常常只有 1px 过渡（40_island 的斜坡像素只占 1.36%），几何过渡带直接出硬边锯齿；
     羽化把 0↔255 的硬跳变摊成 1~2px 的连续 alpha 斜坡。
   - 反预乘：F = (P - (1-a)*B) / a，逐通道 clamp。
     这一步是"没有白边"的定义式：因为 P = a*F + (1-a)*B 按构造成立，
     所以把 F 叠到任意底色上都会还原出原始 P（不会多出一圈白）。
     羽化把原本不透明的像素降成半透明后，也必须用新的 a 重新反预乘，
     否则那些像素的 RGB 里还带着白，叠深色底就是白边。

阈值取值理由（都写在 --report 里）
----------------------------------
  tol=6     背景是纯白/纯灰时，6 已足够吸收压缩噪声；取 18 会把 1px 抗锯齿边整段
            吃进背景（实测：tol=18 时 40_island 只剩 2 个半透明像素 = 硬边）。
  band=4    过渡带要能覆盖"1px 源图抗锯齿 + 羽化半径"。
  feather=1 源图最大也就 1px 过渡，羽化 1px 即可消除锯齿；再大主体会变糊。
  floor=12  亮度键控的白色死区，容忍背景压缩噪声（<12 视为纯白，a_lum=0）。

用法
----
  python tools/cutout_alpha.py assets/concept/20_note_shapes_8.png
  python tools/cutout_alpha.py a.png b.png --bg-mode envelope --out-dir assets/concept/_wip/cutout
  python tools/cutout_alpha.py --help

输出（每个输入）
----------------
  <out-dir>/<stem>_cutout.png          RGBA 成品
  <out-dir>/<stem>_preview_dark.png    叠 #101018 深底（查白边/光晕）
  <out-dir>/<stem>_preview_magenta.png 叠洋红（查残留白边最灵敏）
  <out-dir>/_cutout_report.json       全部指标
"""
from __future__ import annotations

import json
import math
import os
import struct
import sys
import time
import zlib
from collections import deque

PNG_SIG = b"\x89PNG\r\n\x1a\n"
BG_DIST = 24.0          # 与 tools/img_stat.py 的口径一致：用于"原图内容"的界定


class PngError(Exception):
    pass


# ================================================================ PNG 读写（纯标准库）

def _chunks(data):
    pos, n = 8, len(data)
    while pos + 8 <= n:
        ln = struct.unpack(">I", data[pos:pos + 4])[0]
        typ = data[pos + 4:pos + 8]
        yield typ, data[pos + 8:pos + 8 + ln]
        pos += 12 + ln


def _unfilter(raw, w, h, bpp):
    stride = w * bpp
    out = bytearray(h * stride)
    prev = bytearray(stride)
    pos = 0
    for y in range(h):
        ft = raw[pos]
        pos += 1
        line = bytearray(raw[pos:pos + stride])
        pos += stride
        if ft == 0:
            pass
        elif ft == 1:
            for i in range(bpp, stride):
                line[i] = (line[i] + line[i - bpp]) & 255
        elif ft == 2:
            if y:
                for i in range(stride):
                    line[i] = (line[i] + prev[i]) & 255
        elif ft == 3:
            if y:
                for i in range(bpp):
                    line[i] = (line[i] + (prev[i] >> 1)) & 255
                for i in range(bpp, stride):
                    line[i] = (line[i] + ((line[i - bpp] + prev[i]) >> 1)) & 255
            else:
                for i in range(bpp, stride):
                    line[i] = (line[i] + (line[i - bpp] >> 1)) & 255
        elif ft == 4:
            if y:
                for i in range(bpp):
                    line[i] = (line[i] + prev[i]) & 255
                for i in range(bpp, stride):
                    a = line[i - bpp]
                    b = prev[i]
                    c = prev[i - bpp]
                    p = a + b - c
                    pa = p - a if p > a else a - p
                    pb = p - b if p > b else b - p
                    pc = p - c if p > c else c - p
                    if pa <= pb and pa <= pc:
                        pr = a
                    elif pb <= pc:
                        pr = b
                    else:
                        pr = c
                    line[i] = (line[i] + pr) & 255
            else:
                for i in range(bpp, stride):
                    line[i] = (line[i] + line[i - bpp]) & 255
        else:
            raise PngError("不支持的 PNG 过滤类型 %d" % ft)
        out[y * stride:(y + 1) * stride] = line
        prev = line
    return out


def read_png(path):
    """读 8-bit PNG（灰度/RGB/RGBA/灰度+alpha，非隔行）→ (w, h, rgb_flat)。"""
    with open(path, "rb") as f:
        data = f.read()
    if data[:8] != PNG_SIG:
        raise PngError("不是 PNG：%s" % path)
    w = h = bitdepth = colortype = interlace = None
    idat = bytearray()
    for typ, body in _chunks(data):
        if typ == b"IHDR":
            w, h, bitdepth, colortype, comp, filt, interlace = struct.unpack(">IIBBBBB", body)
        elif typ == b"IDAT":
            idat += body
        elif typ == b"IEND":
            break
    if bitdepth != 8:
        raise PngError("只支持 8-bit（本图 %s-bit）：%s" % (bitdepth, path))
    if interlace:
        raise PngError("不支持隔行 PNG：%s" % path)
    if colortype not in (0, 2, 4, 6):
        raise PngError("不支持的颜色类型 %d（调色板请先转 RGB）：%s" % (colortype, path))
    bpp = {0: 1, 2: 3, 4: 2, 6: 4}[colortype]
    flat = _unfilter(zlib.decompress(bytes(idat)), w, h, bpp)
    if colortype == 2:
        return w, h, flat
    rgb = bytearray(w * h * 3)
    if colortype in (0, 4):
        step = bpp
        for i in range(w * h):
            v = flat[i * step]
            rgb[3 * i] = rgb[3 * i + 1] = rgb[3 * i + 2] = v
    else:
        for i in range(w * h):
            rgb[3 * i] = flat[4 * i]
            rgb[3 * i + 1] = flat[4 * i + 1]
            rgb[3 * i + 2] = flat[4 * i + 2]
    return w, h, rgb


def _chunk(typ, body):
    return (struct.pack(">I", len(body)) + typ + body
            + struct.pack(">I", zlib.crc32(typ + body) & 0xFFFFFFFF))


def _ensure_dir(path):
    d = os.path.dirname(os.path.abspath(path))
    if d and not os.path.isdir(d):
        os.makedirs(d)


def write_png_rgba(path, w, h, rgba):
    stride = w * 4
    raw = bytearray()
    for y in range(h):
        raw.append(0)
        raw += rgba[y * stride:(y + 1) * stride]
    ihdr = struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0)
    _ensure_dir(path)
    with open(path, "wb") as f:
        f.write(PNG_SIG + _chunk(b"IHDR", ihdr)
                + _chunk(b"IDAT", zlib.compress(bytes(raw), 6)) + _chunk(b"IEND", b""))


def write_png_rgb(path, w, h, rgb):
    stride = w * 3
    raw = bytearray()
    for y in range(h):
        raw.append(0)
        raw += rgb[y * stride:(y + 1) * stride]
    ihdr = struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)
    _ensure_dir(path)
    with open(path, "wb") as f:
        f.write(PNG_SIG + _chunk(b"IHDR", ihdr)
                + _chunk(b"IDAT", zlib.compress(bytes(raw), 6)) + _chunk(b"IEND", b""))


# ================================================================ 可选 PIL 加速

def have_pil():
    try:
        import PIL  # noqa: F401
        return True
    except Exception:  # noqa: BLE001
        return False


def read_png_pil(path):
    from PIL import Image
    with Image.open(path) as im:
        im = im.convert("RGB")
        return im.size[0], im.size[1], bytearray(im.tobytes())


def write_png_rgba_pil(path, w, h, rgba):
    from PIL import Image
    _ensure_dir(path)
    Image.frombytes("RGBA", (w, h), bytes(rgba)).save(path)


def write_png_rgb_pil(path, w, h, rgb):
    from PIL import Image
    _ensure_dir(path)
    Image.frombytes("RGB", (w, h), bytes(rgb)).save(path)


# ================================================================ 背景场

def corner_bg(w, h, rgb, patch=8):
    """四角 patch×patch 的中位色 + 四角离散度。"""
    pts = []
    for oy in (0, max(0, h - patch)):
        for ox in (0, max(0, w - patch)):
            for y in range(oy, min(h, oy + patch)):
                base = y * w * 3
                for x in range(ox, min(w, ox + patch)):
                    i = base + x * 3
                    pts.append((rgb[i], rgb[i + 1], rgb[i + 2]))

    def med(vals):
        s = sorted(vals)
        return s[len(s) // 2]

    c = (med([p[0] for p in pts]), med([p[1] for p in pts]), med([p[2] for p in pts]))
    spread = max(math.sqrt((r - c[0]) ** 2 + (g - c[1]) ** 2 + (b - c[2]) ** 2) for r, g, b in pts)
    return c, spread


def ring_stats(w, h, rgb, bgr, ring_px=3):
    """统计边框 ring_px 像素环带到背景色的距离分布，用于自适应 tol 与背景平坦度判定。"""
    ds = []
    for y in range(h):
        if y < ring_px or y >= h - ring_px:
            xs = range(w)
        else:
            xs = list(range(ring_px)) + list(range(w - ring_px, w))
        base = y * w * 3
        for x in xs:
            i = y * w + x
            c = bgr(i)
            o = base + x * 3
            dr, dg, db = rgb[o] - c[0], rgb[o + 1] - c[1], rgb[o + 2] - c[2]
            ds.append(math.sqrt(dr * dr + dg * dg + db * db))
    ds.sort()
    n = len(ds)

    def q(p):
        return ds[min(n - 1, int(p * n))] if n else 0.0

    return {"p50": q(0.50), "p95": q(0.95), "p99": q(0.99),
            "max": ds[-1] if ds else 0.0, "n": n,
            "flat": q(0.95) <= 12.0}


def _pct_sorted(vals, q):
    s = sorted(vals)
    if not s:
        return 0
    k = int(q * (len(s) - 1))
    return s[k]


def envelope_bg(w, h, rgb, block=48, pct=0.85):
    """空间变化背景场：block 网格取每通道高分位 → 3×3 网格膨胀 → 双线性上采样。

    为什么用高分位而不是 max：max 会被单个高光像素带偏；用 85 分位更稳。
    为什么要 3×3 膨胀：完全落在主体内部的网格块里没有背景，取到的是主体色，
    会让该处"距背景距离"偏小、误判成背景；用邻块的最大值补上（浅底比主体亮）。
    返回 (bgfield, meta)：bgfield 是长度 3*w*h 的 bytearray。
    """
    gw = max(1, (w + block - 1) // block)
    gh = max(1, (h + block - 1) // block)
    grid = [[None] * gw for _ in range(gh)]
    for gy in range(gh):
        y0, y1 = gy * block, min(h, (gy + 1) * block)
        for gx in range(gw):
            x0, x1 = gx * block, min(w, (gx + 1) * block)
            ch = ([], [], [])
            for y in range(y0, y1):
                base = y * w * 3
                for x in range(x0, x1):
                    i = base + x * 3
                    ch[0].append(rgb[i])
                    ch[1].append(rgb[i + 1])
                    ch[2].append(rgb[i + 2])
            grid[gy][gx] = (_pct_sorted(ch[0], pct), _pct_sorted(ch[1], pct), _pct_sorted(ch[2], pct))
    # 3×3 网格膨胀（取每通道最大）
    dil = [[None] * gw for _ in range(gh)]
    for gy in range(gh):
        for gx in range(gw):
            best = [0, 0, 0]
            for dy in (-1, 0, 1):
                ny = gy + dy
                if 0 <= ny < gh:
                    for dx in (-1, 0, 1):
                        nx = gx + dx
                        if 0 <= nx < gw:
                            c = grid[ny][nx]
                            for k in range(3):
                                if c[k] > best[k]:
                                    best[k] = c[k]
            dil[gy][gx] = best
    # 双线性上采样到全图
    field = bytearray(w * h * 3)
    for y in range(h):
        fy = (y + 0.5) / block - 0.5
        gy0 = int(math.floor(fy))
        ty = fy - gy0
        gy0 = 0 if gy0 < 0 else (gh - 1 if gy0 > gh - 1 else gy0)
        gy1 = 0 if gy0 + 1 > gh - 1 else gy0 + 1
        base = y * w * 3
        for x in range(w):
            fx = (x + 0.5) / block - 0.5
            gx0 = int(math.floor(fx))
            tx = fx - gx0
            gx0 = 0 if gx0 < 0 else (gw - 1 if gx0 > gw - 1 else gx0)
            gx1 = 0 if gx0 + 1 > gw - 1 else gx0 + 1
            c00, c01 = dil[gy0][gx0], dil[gy0][gx1]
            c10, c11 = dil[gy1][gx0], dil[gy1][gx1]
            i = base + x * 3
            for k in range(3):
                v0 = c00[k] + (c01[k] - c00[k]) * tx
                v1 = c10[k] + (c11[k] - c10[k]) * tx
                field[i + k] = int(v0 + (v1 - v0) * ty + 0.5)
    return field, {"block": block, "pct": pct, "grid": [gw, gh]}


# ================================================================ 羽化

def feather_alpha(alpha, w, h, radius):
    """对 alpha 做可分离盒式模糊（半径 radius），边界钳制。返回新 alpha bytearray。"""
    if radius <= 0:
        return alpha
    r = radius
    win = 2 * r + 1
    tmp = bytearray(w * h)
    # 水平
    for y in range(h):
        base = y * w
        for x in range(w):
            s = 0
            for dx in range(-r, r + 1):
                xx = x + dx
                if xx < 0:
                    xx = 0
                elif xx > w - 1:
                    xx = w - 1
                s += alpha[base + xx]
            tmp[base + x] = s // win
    out = bytearray(w * h)
    # 垂直
    for y in range(h):
        for x in range(w):
            s = 0
            for dy in range(-r, r + 1):
                yy = y + dy
                if yy < 0:
                    yy = 0
                elif yy > h - 1:
                    yy = h - 1
                s += tmp[yy * w + x]
            out[y * w + x] = s // win
    return out


# ================================================================ 去孤立噪点

def filter_alpha(alpha, w, h, min_area=32):
    """保留面积 >= min_area 的 4-连通 alpha>0 区块，其余清零。返回 (alpha, 移除px, 移除块数)。

    为什么需要：背景若不是"精确纯色"（实测 20_note_shapes_8.png 背景是 245 浅灰 + 噪声），
    泛洪填充再自适应也难免在边角漏下零星像素；这些漏点会变成散落的半透明雾，
    并把 bbox 撑到整幅画布。按连通块面积过滤最省事、也最不容易误伤主体
    （主体几何再小也远大于 32 px）。
    """
    if min_area <= 1:
        return alpha, 0, 0
    N = w * h
    seen = bytearray(N)
    out = bytearray(alpha)
    removed_px = 0
    removed_comp = 0
    dq = deque()
    for s in range(N):
        if seen[s] or not alpha[s]:
            continue
        dq.append(s)
        seen[s] = 1
        members = [s]
        while dq:
            i = dq.pop()
            y, x = divmod(i, w)
            for j, ok in ((i - 1, x > 0), (i + 1, x < w - 1),
                          (i - w, y > 0), (i + w, y < h - 1)):
                if ok and not seen[j] and alpha[j]:
                    seen[j] = 1
                    dq.append(j)
                    members.append(j)
        if len(members) < min_area:
            for i in members:
                out[i] = 0
            removed_px += len(members)
            removed_comp += 1
    return out, removed_px, removed_comp


# ================================================================ 抠图主流程

def cutout(w, h, rgb, *, bg_mode="corner", tol=None, band=4, glow=True,
           lum_floor=12.0, feather=1, block=48, pct=0.85, min_area=32,
           glow_sat=0.10, alpha_floor=10, drop_neutral_shadow=False):
    """返回 (rgba, stats)。步骤见模块 docstring。

    tol=None 表示自适应：tol = clamp(边框环带距背景色距离的 p99 × 1.6, 4, 28)。
    自适应是必要的——实测同一批资产里，纯白底（40/60/53/54）环带 p99=0，
    而浅灰底（20_note_shapes_8）p99=6.8。固定 tol=6 会把后者背景漏成半透明雾、
    把 bbox 撑到整幅画布；固定 tol=18 又会把前者的 1px 抗锯齿边整段吃进背景、
    产生锯齿硬边。
    """
    t0 = time.time()
    if bg_mode == "envelope":
        bgfield, bg_meta = envelope_bg(w, h, rgb, block=block, pct=pct)
        bgc, spread = corner_bg(w, h, rgb)
        def bgr(i):
            return bgfield[3 * i], bgfield[3 * i + 1], bgfield[3 * i + 2]
    else:
        bgc, spread = corner_bg(w, h, rgb)
        bg_meta = None
        def bgr(i):
            return bgc
    N = w * h
    rstat = ring_stats(w, h, rgb, bgr)
    if tol is None:
        tol_eff = rstat["p99"] * 1.6
        tol_eff = 4.0 if tol_eff < 4.0 else (28.0 if tol_eff > 28.0 else tol_eff)
        tol_auto = True
    else:
        tol_eff = float(tol)
        tol_auto = False
    tol2 = tol_eff * tol_eff

    # ---- 1) 泛洪填充：只吃与四边连通的背景
    bgmask = bytearray(N)
    dq = deque()

    def try_seed(i):
        if bgmask[i]:
            return
        o = i * 3
        c = bgr(i)
        dr, dg, db = rgb[o] - c[0], rgb[o + 1] - c[1], rgb[o + 2] - c[2]
        if dr * dr + dg * dg + db * db <= tol2:
            bgmask[i] = 1
            dq.append(i)

    for x in range(w):
        try_seed(x)
        try_seed((h - 1) * w + x)
    for y in range(h):
        try_seed(y * w)
        try_seed(y * w + w - 1)
    if not dq:
        raise PngError("四边找不到背景种子（背景不是浅色纯色，或主体贴边）")

    while dq:
        i = dq.pop()
        y, x = divmod(i, w)
        for j, ok in ((i - 1, x > 0), (i + 1, x < w - 1), (i - w, y > 0), (i + w, y < h - 1)):
            if ok and not bgmask[j]:
                o = j * 3
                c = bgr(j)
                dr, dg, db = rgb[o] - c[0], rgb[o + 1] - c[1], rgb[o + 2] - c[2]
                if dr * dr + dg * dg + db * db <= tol2:
                    bgmask[j] = 1
                    dq.append(j)

    # ---- 2) 限深 BFS 得到过渡带深度与父指针
    depth = [0] * N
    parent = [-1] * N
    dq = deque()
    for i in range(N):
        if not bgmask[i]:
            continue
        y, x = divmod(i, w)
        for j, ok in ((i - 1, x > 0), (i + 1, x < w - 1), (i - w, y > 0), (i + w, y < h - 1)):
            if ok and not bgmask[j] and depth[j] == 0 and parent[j] == -1:
                depth[j] = 1
                parent[j] = i
                dq.append(j)
    while dq:
        i = dq.popleft()
        dd = depth[i]
        if dd >= band:
            continue
        y, x = divmod(i, w)
        for j, ok in ((i - 1, x > 0), (i + 1, x < w - 1), (i - w, y > 0), (i + w, y < h - 1)):
            if ok and not bgmask[j] and depth[j] == 0 and parent[j] == -1:
                depth[j] = dd + 1
                parent[j] = i
                dq.append(j)
    for i in range(N):
        if not bgmask[i] and depth[i] == 0:
            depth[i] = -1                      # 内部
    # 锚点颜色：d==band 的像素自身即"确定不透明"样本，向浅层传播
    anchor = [None] * N
    for i in range(N):
        if depth[i] == band:
            o = i * 3
            anchor[i] = (rgb[o], rgb[o + 1], rgb[o + 2])
    for dd in range(band - 1, 0, -1):
        for i in range(N):
            if depth[i] == dd:
                p = parent[i]
                anchor[i] = anchor[p] if p >= 0 else None

    # ---- 3) alpha = max(几何, 亮度)
    alpha = bytearray(N)
    lf = lum_floor
    inv_span = 1.0 / max(1.0, 255.0 - lf)
    for i in range(N):
        o = i * 3
        r, g, b = rgb[o], rgb[o + 1], rgb[o + 2]
        if bgmask[i]:
            a_geo = 0.0
        elif depth[i] == -1 or depth[i] >= band:
            a_geo = 1.0
        else:
            F = anchor[i]
            if F is None:
                a_geo = 1.0
            else:
                c = bgr(i)
                vr, vg, vb = F[0] - c[0], F[1] - c[1], F[2] - c[2]
                den = vr * vr + vg * vg + vb * vb
                if den < 400.0:                # 锚点本身接近背景色（主体就是白的）
                    a_geo = 1.0
                else:
                    pr, pg, pb = r - c[0], g - c[1], b - c[2]
                    a_geo = (pr * vr + pg * vg + pb * vb) / den
                    a_geo = 0.0 if a_geo < 0.0 else (1.0 if a_geo > 1.0 else a_geo)
        if glow and a_geo < 1.0:
            mx = r if r > g else g
            if b > mx:
                mx = b
            mn = r if r < g else g
            if b < mn:
                mn = b
            # 只对"有彩度"的像素做亮度键控：发光是青蓝（高饱和），
            # 而中性灰的投影/阴影（sat≈0）不该被当成发光，否则会在主体外圈
            # 留一层灰雾、把 bbox 撑大（实测 20_note_shapes_8 上多了 77px）。
            sat = (mx - mn) / float(mx) if mx > 0 else 0.0
            if sat >= glow_sat:
                a_lum = (255.0 - mn - lf) * inv_span
                a_lum = 0.0 if a_lum < 0.0 else (1.0 if a_lum > 1.0 else a_lum)
                if a_lum > a_geo:
                    a_geo = a_lum
        av = int(a_geo * 255.0 + 0.5)
        alpha[i] = 255 if av > 255 else av

    # ---- 3.5) 去孤立噪点（连通块面积过滤）
    alpha, speck_px, speck_comp = filter_alpha(alpha, w, h, min_area=min_area)

    hard_before = _hard_edge_ratio(alpha, w, h)

    # ---- 4) 羽化 alpha
    if feather > 0:
        alpha = feather_alpha(alpha, w, h, feather)

    # ---- 4.5) alpha 下限：羽化尾巴上 alpha=1~9 的像素人眼不可见（<4% 不透明度），
    #           但在它们身上做反预乘数值不稳定（除数趋 0），会算出纯白 RGB，
    #           把"残留白边"这类指标污染掉。直接清零最干净。
    floored = 0
    if alpha_floor > 0:
        for i in range(N):
            if 0 < alpha[i] < alpha_floor:
                alpha[i] = 0
                floored += 1

    # ---- 4.6) 丢中性灰浅影
    #   生图模型给图标在浅底上画了一圈中性灰投影（实测 20_note_shapes_8 底部 77px）。
    #   它既不是主体也不是发光：彩度≈0，且与背景色距离在 BG_DIST 以内。
    #   留着会在深色 UI 上变成一块灰雾。判据要求"低 alpha + 中性 + 接近背景"三条同时成立，
    #   所以不会误伤主体（主体的低 alpha 边缘来自羽化，其未预乘颜色有彩度或是暗色）。
    shadow_dropped = 0
    if drop_neutral_shadow:
        for i in range(N):
            av = alpha[i]
            if av == 0 or av >= 128:
                continue
            o = i * 3
            r, g, b = rgb[o], rgb[o + 1], rgb[o + 2]
            mx = r if r > g else g
            if b > mx:
                mx = b
            mn = r if r < g else g
            if b < mn:
                mn = b
            sat = (mx - mn) / float(mx) if mx > 0 else 0.0
            if sat >= glow_sat:
                continue
            c = bgr(i)
            dr, dg, db = r - c[0], g - c[1], b - c[2]
            if dr * dr + dg * dg + db * db <= BG_DIST * BG_DIST:
                alpha[i] = 0
                shadow_dropped += 1

    hard_after = _hard_edge_ratio(alpha, w, h)

    # ---- 5) 反预乘去白：用"最终 alpha"重算 RGB
    rgba = bytearray(N * 4)
    partial = 0
    opaque = 0
    fringe_n = 0
    fringe_src_bright = 0
    fringe_out_bright = 0
    fringe_max_lum = 0.0
    vis_n = 0                 # alpha>=32（约 12.5% 不透明度）的可见过渡带像素
    vis_bright = 0
    vis_max_lum = 0.0
    for i in range(N):
        o = i * 3
        r, g, b = rgb[o], rgb[o + 1], rgb[o + 2]
        c = bgr(i)
        av = alpha[i]
        rgba[4 * i + 3] = av
        if av == 0:
            rgba[4 * i] = rgba[4 * i + 1] = rgba[4 * i + 2] = 255
            continue
        if av == 255:
            rgba[4 * i] = r
            rgba[4 * i + 1] = g
            rgba[4 * i + 2] = b
            opaque += 1
            continue
        partial += 1
        a = av / 255.0
        inv = 1.0 / a
        fr = (r - (1.0 - a) * c[0]) * inv
        fg = (g - (1.0 - a) * c[1]) * inv
        fb = (b - (1.0 - a) * c[2]) * inv
        fr = 0.0 if fr < 0.0 else (255.0 if fr > 255.0 else fr)
        fg = 0.0 if fg < 0.0 else (255.0 if fg > 255.0 else fg)
        fb = 0.0 if fb < 0.0 else (255.0 if fb > 255.0 else fb)
        rgba[4 * i] = int(fr + 0.5)
        rgba[4 * i + 1] = int(fg + 0.5)
        rgba[4 * i + 2] = int(fb + 0.5)
        if av < 250:
            fringe_n += 1
            src_lum = 0.299 * r + 0.587 * g + 0.114 * b
            out_lum = 0.299 * rgba[4 * i] + 0.587 * rgba[4 * i + 1] + 0.114 * rgba[4 * i + 2]
            if src_lum > 240.0:
                fringe_src_bright += 1
            if out_lum > 240.0:
                fringe_out_bright += 1
            if out_lum > fringe_max_lum:
                fringe_max_lum = out_lum
            if av >= 32:                       # 可见带：≥12.5% 不透明度
                vis_n += 1
                if out_lum > 240.0:
                    vis_bright += 1
                if out_lum > vis_max_lum:
                    vis_max_lum = out_lum

    # ---- 5.4) 【决定性指标 A】反预乘后，边缘像素的颜色是否等于邻居主体颜色？
    #   "白边"的本质是：边缘像素的 RGB 里还混着背景白。反预乘做对了的话，
    #   边缘像素的未预乘色应与其紧邻的不透明主体色**接近**；若明显更亮，说明白没减干净。
    #   这个指标不受"主体本身是不是白色"影响（和主体比，不和白比），
    #   所以比"亮度>240 的占比"更能定性。
    rim_n = 0
    rim_delta_sum = 0.0
    rim_worse = 0
    for y in range(h):
        base = y * w
        for x in range(w):
            i = base + x
            av = alpha[i]
            if av == 0 or av >= 128:
                continue
            # 参照：半径 2 内 alpha>=170 的像素平均亮度。
            # 为什么是 170 而不是 255：羽化(半径1, 3x3盒)会把硬边摊成 85/170 两档，
            # 严格只找 alpha>=200 会一个都找不到（实测 n=0）。
            nc = 0
            ns = 0.0
            for dy in (-1, 0, 1):
                yy = y + dy
                if yy < 0 or yy >= h:
                    continue
                for dx in (-1, 0, 1):
                    xx = x + dx
                    if xx < 0 or xx >= w or (dx == 0 and dy == 0):
                        continue
                    j = yy * w + xx
                    if alpha[j] >= 170:
                        ns += 0.299 * rgba[4 * j] + 0.587 * rgba[4 * j + 1] + 0.114 * rgba[4 * j + 2]
                        nc += 1
            if not nc:
                for dy in (-2, 2):
                    yy = y + dy
                    if yy < 0 or yy >= h:
                        continue
                    j = yy * w + x
                    if alpha[j] >= 170:
                        ns += 0.299 * rgba[4 * j] + 0.587 * rgba[4 * j + 1] + 0.114 * rgba[4 * j + 2]
                        nc += 1
                for dx in (-2, 2):
                    xx = x + dx
                    if xx < 0 or xx >= w:
                        continue
                    j = y * w + xx
                    if alpha[j] >= 170:
                        ns += 0.299 * rgba[4 * j] + 0.587 * rgba[4 * j + 1] + 0.114 * rgba[4 * j + 2]
                        nc += 1
            if not nc:
                continue
            core_lum = ns / nc
            rim_lum = 0.299 * rgba[4 * i] + 0.587 * rgba[4 * i + 1] + 0.114 * rgba[4 * i + 2]
            d = rim_lum - core_lum
            rim_n += 1
            rim_delta_sum += d
            if d > 40.0:
                rim_worse += 1
    # ---- 【决定性指标 C】自洽性：把 RGBA 叠回原背景色，应还原出原始像素值。
    #   P = a*F + (1-a)*B 按构造成立，所以只要没有发生 clamp，
    #   叠回背景就必然逐像素还原原图 —— 这从数学上排除了"边缘残留背景白"的可能。
    #   真正会破例的地方是反预乘被 clamp 到 [0,255]（低 alpha 时 F 会冲出范围），
    #   这类像素记为 unmix_clip，并统计其最大误差，交由下游决定是否在意。
    recomp_max_err = 0.0
    recomp_clip_n = 0
    recomp_err_sum = 0.0
    recomp_checked = 0
    for i in range(N):
        av = alpha[i]
        if av == 0:
            continue
        o = i * 3
        c = bgr(i)
        f = av / 255.0
        inv = 1.0 - f
        for k in range(3):
            rec = rgba[4 * i + k] * f + c[k] * inv
            e = abs(rec - rgb[o + k])
            recomp_err_sum += e
            recomp_checked += 1
            if e > recomp_max_err:
                recomp_max_err = e
            if e > 4.0:
                recomp_clip_n += 1
                break
    # ---- 【决定性指标 D】"不透明但看起来就是背景色"的像素数（白边泄漏的直接证据）
    opaque_nearbg = 0
    for i in range(N):
        if alpha[i] < 250:
            continue
        o = i * 3
        c = bgr(i)
        dr, dg, db = rgb[o] - c[0], rgb[o + 1] - c[1], rgb[o + 2] - c[2]
        if dr * dr + dg * dg + db * db <= 12.0 * 12.0:
            opaque_nearbg += 1

    # ---- 【决定性指标 B】被我们主动删掉的"非背景"像素有多少、当时有多亮
    #   用来证明"去噪点/丢投影"没有吃掉主体边缘：若被删的大多是亮像素（接近白），
    #   说明删的是背景过渡；若删的是暗像素，就说明吃到了主体。
    removed_nonbg = 0
    removed_nonbg_bright = 0
    for i in range(N):
        if alpha[i]:
            continue
        o = i * 3
        c = bgr(i)
        dr, dg, db = rgb[o] - c[0], rgb[o + 1] - c[1], rgb[o + 2] - c[2]
        if dr * dr + dg * dg + db * db > 4.0 * 4.0:
            removed_nonbg += 1
            if 0.299 * rgb[o] + 0.587 * rgb[o + 1] + 0.114 * rgb[o + 2] > 200.0:
                removed_nonbg_bright += 1

    # ---- 5.5) 白边的"硬指标"：最外圈半透明像素叠在深色底上有多亮
    #   "残留白边比例"这个指标有个天然缺陷：主体本身就是白色时（岛顶是灰白大理石），
    #   那些真实白色像素被羽化后落在半透明带里，也会被算成"白边"。
    #   真正该问的是：**在可见的 alpha 外缘，叠到深色底上会不会出现一圈亮雾？**
    #   所以这里专门统计"alpha<128 且 4-邻域里有 alpha==0"的最外圈像素，
    #   把它们按深底 (16,16,24) 合成后的亮度分布报出来。深底亮度 16~24，
    #   若均值和 p95 都贴近 24，说明没有白雾；若明显更亮，就是真白边。
    dark = (16, 16, 24)
    outer_n = 0
    outer_sum = 0.0
    outer_max = 0.0
    outer_bright = 0
    outer_lums = []
    for y in range(h):
        base = y * w
        for x in range(w):
            i = base + x
            av = alpha[i]
            if av == 0 or av >= 128:
                continue
            y0, y1 = (y - 1 if y > 0 else 0), (y + 1 if y < h - 1 else h - 1)
            x0, x1 = (x - 1 if x > 0 else 0), (x + 1 if x < w - 1 else w - 1)
            touch_bg = (alpha[y0 * w + x] == 0 or alpha[y1 * w + x] == 0
                        or alpha[i - 1 if x > 0 else i] == 0
                        or alpha[i + 1 if x < w - 1 else i] == 0)
            if not touch_bg:
                continue
            f = av / 255.0
            inv = 1.0 - f
            lum = (0.299 * (rgba[4 * i] * f + dark[0] * inv)
                   + 0.587 * (rgba[4 * i + 1] * f + dark[1] * inv)
                   + 0.114 * (rgba[4 * i + 2] * f + dark[2] * inv))
            outer_n += 1
            outer_sum += lum
            outer_lums.append(lum)
            if lum > outer_max:
                outer_max = lum
            if lum > 80.0:
                outer_bright += 1
    outer_lums.sort()
    outer_p95 = outer_lums[min(len(outer_lums) - 1, int(0.95 * len(outer_lums)))] if outer_lums else 0.0

    # ---- 6) bbox / 丢内容 / 周长
    bx0, by0, bx1, by1 = w, h, -1, -1
    sx0, sy0, sx1, sy1 = w, h, -1, -1
    lost = 0
    content = 0
    for i in range(N):
        if alpha[i]:
            y, x = divmod(i, w)
            if x < bx0:
                bx0 = x
            if x > bx1:
                bx1 = x
            if y < by0:
                by0 = y
            if y > by1:
                by1 = y
        o = i * 3
        c = bgr(i)
        dr, dg, db = rgb[o] - c[0], rgb[o + 1] - c[1], rgb[o + 2] - c[2]
        if dr * dr + dg * dg + db * db > BG_DIST * BG_DIST:
            content += 1
            y, x = divmod(i, w)
            if x < sx0:
                sx0 = x
            if x > sx1:
                sx1 = x
            if y < sy0:
                sy0 = y
            if y > sy1:
                sy1 = y
            if alpha[i] == 0:
                lost += 1
    per = _perimeter(alpha, w, h)
    stats = {
        "size": [w, h],
        "bg_mode": bg_mode,
        "bg_color_corner": [int(v) for v in bgc],
        "bg_spread": round(spread, 1),
        "bg_meta": bg_meta,
        "ring_p50": round(rstat["p50"], 1),
        "ring_p95": round(rstat["p95"], 1),
        "ring_p99": round(rstat["p99"], 1),
        "bg_flat": rstat["flat"],
        "tol_requested": tol,
        "tol_effective": round(tol_eff, 1),
        "tol_auto": tol_auto,
        "band": band, "feather": feather,
        "glow": glow, "lum_floor": lum_floor, "glow_sat": glow_sat,
        "min_area": min_area, "alpha_floor": alpha_floor,
        "alpha_floored_px": floored,
        "neutral_shadow_dropped_px": shadow_dropped,
        "speckle_removed_px": speck_px,
        "speckle_removed_components": speck_comp,
        "content_px": content,
        "alpha_area_px": opaque + partial,
        "partial_alpha_px": partial,
        "opaque_px": opaque,
        "edge_perimeter_px": per,
        "alpha_edge_width_px": round(partial / float(per), 2) if per else None,
        "hard_edge_ratio_before_feather": round(hard_before, 4),
        "hard_edge_ratio_after_feather": round(hard_after, 4),
        "fringe_px": fringe_n,
        "fringe_white_ratio_src": round(fringe_src_bright / float(fringe_n), 4) if fringe_n else None,
        "fringe_white_ratio_out": round(fringe_out_bright / float(fringe_n), 4) if fringe_n else None,
        "fringe_max_lum_out": round(fringe_max_lum, 1),
        "visible_fringe_px": vis_n,
        "visible_fringe_white_ratio": round(vis_bright / float(vis_n), 4) if vis_n else None,
        "visible_fringe_max_lum": round(vis_max_lum, 1),
        "visible_fringe_share": round(vis_n / float(fringe_n), 4) if fringe_n else None,
        "outer_edge_px": outer_n,
        "outer_edge_lum_mean_on_dark": round(outer_sum / outer_n, 1) if outer_n else None,
        "outer_edge_lum_p95_on_dark": round(outer_p95, 1),
        "outer_edge_lum_max_on_dark": round(outer_max, 1),
        "outer_edge_bright_ratio": round(outer_bright / float(outer_n), 4) if outer_n else None,
        "rim_vs_core_px": rim_n,
        "rim_lum_minus_core_mean": round(rim_delta_sum / rim_n, 1) if rim_n else None,
        "rim_brighter_than_core_ratio": round(rim_worse / float(rim_n), 4) if rim_n else None,
        "removed_nonbg_px": removed_nonbg,
        "removed_nonbg_bright_ratio": round(removed_nonbg_bright / float(removed_nonbg), 4) if removed_nonbg else None,
        "recomposite_max_err": round(recomp_max_err, 2),
        "recomposite_mean_err": round(recomp_err_sum / recomp_checked, 3) if recomp_checked else None,
        "recomposite_clip_px": recomp_clip_n,
        "opaque_near_bg_px": opaque_nearbg,
        "lost_content_px": lost,
        "bbox_alpha": [bx0, by0, bx1, by1],
        "bbox_src_content": [sx0, sy0, sx1, sy1],
        "bbox_identical": [bx0, by0, bx1, by1] == [sx0, sy0, sx1, sy1],
        "cut_ms": int((time.time() - t0) * 1000),
    }
    return rgba, stats


def _perimeter(alpha, w, h):
    """水平+垂直方向 0/non-0 交界数，作为轮廓周长估计。"""
    per = 0
    for y in range(h):
        base = y * w
        for x in range(w - 1):
            if (alpha[base + x] == 0) != (alpha[base + x + 1] == 0):
                per += 1
    for y in range(h - 1):
        base = y * w
        for x in range(w):
            if (alpha[base + x] == 0) != (alpha[base + w + x] == 0):
                per += 1
    return per


def _hard_edge_ratio(alpha, w, h):
    """轮廓上"0 直接跳到 255"的硬跳变占全部 0/non-0 交界数的比例。

    这是"锯齿硬边"的直接量化：接近 1 表示几乎没有过渡带，缩放后会看到明显锯齿。
    """
    hard = 0
    per = 0
    for y in range(h):
        base = y * w
        for x in range(w - 1):
            a, b = alpha[base + x], alpha[base + x + 1]
            if (a == 0) != (b == 0):
                per += 1
                if (a == 0 and b == 255) or (a == 255 and b == 0):
                    hard += 1
    for y in range(h - 1):
        base = y * w
        for x in range(w):
            a, b = alpha[base + x], alpha[base + w + x]
            if (a == 0) != (b == 0):
                per += 1
                if (a == 0 and b == 255) or (a == 255 and b == 0):
                    hard += 1
    return (hard / float(per)) if per else 0.0


# ================================================================ 预览合成

def composite(w, h, rgba, base):
    br, bg_, bb = base
    out = bytearray(w * h * 3)
    for i in range(w * h):
        a = rgba[4 * i + 3]
        if a == 255:
            out[3 * i] = rgba[4 * i]
            out[3 * i + 1] = rgba[4 * i + 1]
            out[3 * i + 2] = rgba[4 * i + 2]
        elif a == 0:
            out[3 * i] = br
            out[3 * i + 1] = bg_
            out[3 * i + 2] = bb
        else:
            f = a / 255.0
            inv = 1.0 - f
            out[3 * i] = int(rgba[4 * i] * f + br * inv + 0.5)
            out[3 * i + 1] = int(rgba[4 * i + 1] * f + bg_ * inv + 0.5)
            out[3 * i + 2] = int(rgba[4 * i + 2] * f + bb * inv + 0.5)
    return out


# ================================================================ CLI

USAGE = """\
白底/浅底 PNG → 透明 alpha 抠图（纯标准库）

用法:
  python tools/cutout_alpha.py <图片...> [选项]

选项:
  --out-dir DIR        输出目录（默认 assets/concept/_wip/cutout）
  --bg-mode {corner,envelope}
                       背景模型：corner=四角单色；envelope=空间变化背景场（默认 corner）
  --tol auto|N         泛洪填充判"背景"的颜色距离阈值（默认 auto=按环带噪声自适应）
  --band N             抗锯齿过渡带宽度 px（默认 4）
  --feather N          alpha 羽化半径 px（默认 1；0=关闭）
  --min-area N         去掉面积小于 N 的孤立 alpha 连通块（默认 32；0=关闭）
  --glow-sat F         亮度键控只作用于彩度 >= F 的像素（默认 0.10；中性灰阴影不会被当发光）
  --alpha-floor N      alpha 低于 N 直接清零（默认 10），避免羽化尾部的数值噪声
  --drop-shadow        丢弃图标底下的中性灰投影（默认保留；注意：对白底柔边主体
                       会误伤抗锯齿边缘，实测 40_island 被误删 3091px）
  --no-glow            关闭亮度键控（只保留几何抠图，发光会变成不透明的浅色块）
  --lum-floor N        亮度键控白色死区（默认 12）
  --block N            envelope 模式的网格块大小（默认 48）
  --pct F              envelope 模式每块的取样分位（默认 0.85）
  --backend {auto,pil,stdlib}
                       PNG 读写实现（默认 auto：有 PIL 用 PIL，否则纯标准库）
  --no-preview         不输出预览图
  --report FILE        指标 JSON 路径（默认 <out-dir>/_cutout_report.json）
  --quiet              每个文件只打印一行摘要
  -h, --help           显示本帮助

退出码: 0 成功 / 1 有文件失败 / 2 参数错误
"""


def main(argv=None) -> int:
    argv = list(sys.argv[1:] if argv is None else argv)
    if not argv or "-h" in argv or "--help" in argv:
        print(USAGE)
        return 0
    files = []
    out_dir = "assets/concept/_wip/cutout"
    bg_mode, tol, band, feather = "corner", None, 4, 1
    glow, lum_floor, block, pct = True, 12.0, 48, 0.85
    min_area = 32
    glow_sat, alpha_floor = 0.10, 10
    drop_shadow = False
    backend, preview, report_path, quiet = "auto", True, None, False
    i = 0
    while i < len(argv):
        a = argv[i]
        if a == "--out-dir":
            out_dir = argv[i + 1]; i += 2
        elif a == "--bg-mode":
            bg_mode = argv[i + 1]; i += 2
        elif a == "--tol":
            v = argv[i + 1]
            tol = None if v.lower() in ("auto", "自适应") else float(v)
            i += 2
        elif a == "--band":
            band = int(argv[i + 1]); i += 2
        elif a == "--feather":
            feather = int(argv[i + 1]); i += 2
        elif a == "--min-area":
            min_area = int(argv[i + 1]); i += 2
        elif a == "--glow-sat":
            glow_sat = float(argv[i + 1]); i += 2
        elif a == "--alpha-floor":
            alpha_floor = int(argv[i + 1]); i += 2
        elif a == "--drop-shadow":
            drop_shadow = True; i += 1
        elif a == "--no-glow":
            glow = False; i += 1
        elif a == "--lum-floor":
            lum_floor = float(argv[i + 1]); i += 2
        elif a == "--block":
            block = int(argv[i + 1]); i += 2
        elif a == "--pct":
            pct = float(argv[i + 1]); i += 2
        elif a == "--backend":
            backend = argv[i + 1]; i += 2
        elif a == "--no-preview":
            preview = False; i += 1
        elif a == "--report":
            report_path = argv[i + 1]; i += 2
        elif a == "--quiet":
            quiet = True; i += 1
        elif a.startswith("--"):
            print("[错误] 未知选项 %s" % a, file=sys.stderr)
            return 2
        else:
            files.append(a); i += 1
    if not files:
        print("[错误] 没有输入文件", file=sys.stderr)
        return 2
    if bg_mode not in ("corner", "envelope"):
        print("[错误] --bg-mode 只能是 corner/envelope", file=sys.stderr)
        return 2
    if band < 1:
        band = 1
    if feather < 0:
        feather = 0
    if backend == "auto":
        backend = "pil" if have_pil() else "stdlib"
    if backend not in ("pil", "stdlib"):
        print("[错误] --backend 只能是 auto/pil/stdlib", file=sys.stderr)
        return 2
    if backend == "pil" and not have_pil():
        print("[警告] 指定 PIL 但环境没有，回退纯标准库", file=sys.stderr)
        backend = "stdlib"
    rd = read_png_pil if backend == "pil" else read_png
    wr_rgba = write_png_rgba_pil if backend == "pil" else write_png_rgba
    wr_rgb = write_png_rgb_pil if backend == "pil" else write_png_rgb

    if not quiet:
        print("=" * 80)
        print("白底/浅底 → 透明 抠图 | backend=%s bg=%s tol=%s band=%d feather=%d glow=%s"
              % (backend, bg_mode, "auto" if tol is None else "%.0f" % tol,
                 band, feather, "on" if glow else "off"))
        print("=" * 80)

    report = {"backend": backend, "bg_mode": bg_mode,
              "tol": "auto" if tol is None else tol, "band": band,
              "feather": feather, "glow": glow, "lum_floor": lum_floor,
              "min_area": min_area, "glow_sat": glow_sat,
              "alpha_floor": alpha_floor, "drop_neutral_shadow": drop_shadow,
              "items": []}
    t_all = time.time()
    rc = 0
    for f in files:
        try:
            w, h, rgb = rd(f)
        except Exception as e:  # noqa: BLE001
            print("[失败] %s 读取失败：%r" % (f, e), file=sys.stderr)
            rc = 1
            continue
        try:
            rgba, st = cutout(w, h, rgb, bg_mode=bg_mode, tol=tol, band=band,
                              glow=glow, lum_floor=lum_floor, feather=feather,
                              block=block, pct=pct, min_area=min_area,
                              glow_sat=glow_sat, alpha_floor=alpha_floor,
                              drop_neutral_shadow=drop_shadow)
        except Exception as e:  # noqa: BLE001
            print("[失败] %s 抠图失败：%r" % (f, e), file=sys.stderr)
            rc = 1
            continue
        stem = os.path.splitext(os.path.basename(f))[0]
        out_cut = os.path.join(out_dir, stem + "_cutout.png")
        wr_rgba(out_cut, w, h, rgba)
        st.update({"src": f, "out": out_cut, "bytes_src": os.path.getsize(f),
                   "bytes_out": os.path.getsize(out_cut)})
        if preview:
            dark, mag = (16, 16, 24), (255, 0, 255)
            pd = os.path.join(out_dir, stem + "_preview_dark.png")
            pm = os.path.join(out_dir, stem + "_preview_magenta.png")
            wr_rgb(pd, w, h, composite(w, h, rgba, dark))
            wr_rgb(pm, w, h, composite(w, h, rgba, mag))
            tot, cnt = 0.0, 0
            for k in range(w * h):
                av = rgba[4 * k + 3]
                if 0 < av < 250:
                    f2 = av / 255.0
                    inv = 1.0 - f2
                    tot += 0.299 * (rgba[4 * k] * f2 + dark[0] * inv) \
                        + 0.587 * (rgba[4 * k + 1] * f2 + dark[1] * inv) \
                        + 0.114 * (rgba[4 * k + 2] * f2 + dark[2] * inv)
                    cnt += 1
            st["edge_lum_on_dark"] = round(tot / cnt, 1) if cnt else None
            st["preview_dark"] = pd
            st["preview_magenta"] = pm
        report["items"].append(st)
        if quiet:
            print("[%s] 残留白边=%s 边缘宽=%spx 硬边率 %s→%s 丢内容=%dpx 白底离散=%.1f"
                  % (stem, st["fringe_white_ratio_out"], st["alpha_edge_width_px"],
                     st["hard_edge_ratio_before_feather"], st["hard_edge_ratio_after_feather"],
                     st["lost_content_px"], st["bg_spread"]))
            continue
        print("\n[%s] %dx%d  bg=%s  四角离散 %.1f  环带 p95=%.1f p99=%.1f  tol_eff=%.1f(%s)"
              % (stem, w, h, st["bg_color_corner"], st["bg_spread"],
                 st["ring_p95"], st["ring_p99"], st["tol_effective"],
                 "自适应" if st["tol_auto"] else "指定"))
        if not st["bg_flat"]:
            print("  ⚠ 背景不平坦（环带 p95=%.1f > 12）：该图不是纯色浅底，"
                  "建议 --bg-mode envelope，且结果需人工过目" % st["ring_p95"])
        print("  alpha 面积 %d px（不透明 %d / 半透明 %d）  边缘宽 %.2f px  周长 %d  耗时 %dms"
              % (st["alpha_area_px"], st["opaque_px"], st["partial_alpha_px"],
                 st["alpha_edge_width_px"] or 0, st["edge_perimeter_px"], st["cut_ms"]))
        print("  硬边率（0↔255 交界占比）羽化前 %.4f → 羽化后 %.4f"
              % (st["hard_edge_ratio_before_feather"], st["hard_edge_ratio_after_feather"]))
        print("  残留白边：过渡带 %d px，原图亮度>240 占 %s → 输出占 %s，最大亮度 %.1f，叠深底边缘平均亮度 %s"
              % (st["fringe_px"], st["fringe_white_ratio_src"], st["fringe_white_ratio_out"],
                 st["fringe_max_lum_out"], st.get("edge_lum_on_dark")))
        print("  可见带（alpha>=32，#注意：%5.1f%% of 过渡带）残留白边 %s  最大亮度 %.1f"
              % (100.0 * (st["visible_fringe_share"] or 0), st["visible_fringe_white_ratio"],
                 st["visible_fringe_max_lum"]))
        print("  【A】边缘色−邻居主体色 亮度差：mean=%s  明显更亮(>40)占比=%s  (n=%d)"
              % (st["rim_lum_minus_core_mean"], st["rim_brighter_than_core_ratio"], st["rim_vs_core_px"]))
        print("  【C】叠回背景色还原原图：最大误差 %.2f（0=完全自洽，无背景白残留） 反预乘 clamp 像素 %d  平均误差 %s"
              % (st["recomposite_max_err"], st["recomposite_clip_px"], st["recomposite_mean_err"]))
        print("  【D】不透明(alpha=255)但颜色≈背景色的像素：%d px（白边泄漏的直接证据，应≈0）"
              % st["opaque_near_bg_px"])
        print("  【B】被删的非背景像素 %d px，其中亮像素(>200)占 %s"
              % (st["removed_nonbg_px"], st["removed_nonbg_bright_ratio"]))
        print("  最外圈叠深底亮度：mean=%s p95=%s max=%s  亮雾占比(>80) %s  （深底本身 16~24）"
              % (st["outer_edge_lum_mean_on_dark"], st["outer_edge_lum_p95_on_dark"],
                 st["outer_edge_lum_max_on_dark"], st["outer_edge_bright_ratio"]))
        print("  丢中性灰投影 %d px" % st["neutral_shadow_dropped_px"])
        print("  alpha 下限清零 %d px（floor=%d）  去噪点：移除 %d 个连通块 / %d px（min_area=%d）"
              % (st["alpha_floored_px"], st["alpha_floor"],
                 st["speckle_removed_components"], st["speckle_removed_px"], st["min_area"]))
        print("  bbox：alpha %s  原图内容 %s  %s  丢内容 %d px"
              % (st["bbox_alpha"], st["bbox_src_content"],
                 "一致" if st["bbox_identical"] else "**不一致**", st["lost_content_px"]))
        print("  → %s" % out_cut)

    if report_path is None:
        report_path = os.path.join(out_dir, "_cutout_report.json")
    report["elapsed_s"] = round(time.time() - t_all, 2)
    _ensure_dir(report_path)
    with open(report_path, "w", encoding="utf-8") as fh:
        json.dump(report, fh, ensure_ascii=False, indent=1)
    if not quiet:
        print("\n合计 %.2fs  报告 → %s" % (report["elapsed_s"], report_path))
    return rc


if __name__ == "__main__":
    raise SystemExit(main())
