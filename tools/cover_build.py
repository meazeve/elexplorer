#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""生成封面成品（webp）+ 传输/解码实测 + 差异报告。

为什么选 WEBP 而不是 PNG（先算再说）
------------------------------------
实测矩阵（见 assets/cover/_slim_experiment.json）：
  · PNG 24-bit 全尺寸 2048×3072：原图就 5.8~7.4 MB，optimize 也压不到 ≤2MB 合计 ⇒ 不可能
  · PNG8（256 色调色板）：能到 1.5~1.6MB/张，但**显示口径 frac>8 = 12%**、
    8×8 块内差最大 34~60 —— 就是渐变处的条带，属于"一眼能看出来" ⇒ 否决
  · WEBP 有损：全尺寸 q95 约 1.2MB/张，显示口径平均差 0.8~0.9（<1），frac>8 ≈0.1~0.3% ⇒ 采用

为什么不一并降分辨率
--------------------
原图 2048×3072 对应 cover.html 的 1024×1536 CSS 舞台 × 2 倍导出。
保留 2048×3072 意味着 2× 屏（retina / 高分屏）上仍是原生像素；
降到 1536 宽会让 2× 屏出现重采样模糊（实测 display 口径 local8 从 12 涨到 15~19）。
既然在**不降分辨率**的前提下就能压到 ≤2MB，就没必要付这个代价。

判定依据（Lead 要求：宁可大一点也别糊）
--------------------------------------
  采用标准：合计 ≤ 2,000,000 字节（十进制，比 2 MiB 更严）+ 显示口径平均差 < 1.2
            + frac_gt8 < 0.5%（"明显可见差异"的面积占比）

用法: python -u tools/cover_build.py
"""
from __future__ import annotations

import io
import json
import os
import sys
import time
import urllib.request

import numpy as np
from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from cover_slim2 import diff_metrics, to_np, DISPLAY  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
COVER = os.path.join(ROOT, "assets", "cover")

# 选用配置：a 用 q95（主封面，给最高质量），b 用 q93（把合计压进 2,000,000 字节内）
PLAN = {"a": 95, "b": 93}
BASE_URL = "http://127.0.0.1:8000"
REPORT = os.path.join(COVER, "_slim_report.json")


def http_time(url, n=3):
    """真实 HTTP 拉一遍，返回 (字节数, 中位耗时 ms)。"""
    ts = []
    size = 0
    for _ in range(n):
        t0 = time.time()
        try:
            req = urllib.request.Request(url, method="GET")
            with urllib.request.urlopen(req, timeout=30) as r:
                data = r.read()
            size = len(data)
            ts.append((time.time() - t0) * 1000.0)
        except Exception as e:  # noqa: BLE001
            return 0, None, repr(e)
    ts.sort()
    return size, round(ts[len(ts) // 2], 1), None


def decode_ms(path, n=3):
    """解码耗时（PIL 作为浏览器 Image.decode() 的代理，口径已在报告里标注）。"""
    ts = []
    for _ in range(n):
        t0 = time.time()
        with Image.open(path) as im:
            im = im.convert("RGB")
            im.load()
        ts.append((time.time() - t0) * 1000.0)
    ts.sort()
    return round(ts[len(ts) // 2], 1)


def main() -> int:
    print("=" * 78)
    print("封面瘦身成品生成")
    print("=" * 78, flush=True)
    rep = {"generated_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
           "method": "WEBP 有损（保持 2048x3072 原生分辨率，不降采样）",
           "display_size": list(DISPLAY),
           "plan": PLAN,
           "covers": {}, "totals": {}}
    total_src = total_opt = 0
    for k, q in PLAN.items():
        src_p = os.path.join(COVER, "cover_%s.png" % k)
        dst_p = os.path.join(COVER, "cover_%s_opt.webp" % k)
        src_bytes = os.path.getsize(src_p)
        with Image.open(src_p) as im:
            im = im.convert("RGB")
            src_size = list(im.size)
            buf = io.BytesIO()
            t0 = time.time()
            im.save(buf, "WEBP", quality=q, method=4)
            enc_ms = round((time.time() - t0) * 1000.0, 1)
        data = buf.getvalue()
        with open(dst_p, "wb") as f:
            f.write(data)
        opt_bytes = os.path.getsize(dst_p)

        # 差异（双口径）
        with Image.open(dst_p) as back:
            back = back.convert("RGB")
            m_disp = diff_metrics(to_np(im.resize(DISPLAY, Image.LANCZOS)),
                                  to_np(back.resize(DISPLAY, Image.LANCZOS)))
            m_full = diff_metrics(to_np(im), to_np(back))

        # 传输与解码
        sz_src, t_src, e1 = http_time("%s/assets/cover/cover_%s.png" % (BASE_URL, k))
        sz_opt, t_opt, e2 = http_time("%s/assets/cover/cover_%s_opt.webp" % (BASE_URL, k))
        d_src = decode_ms(src_p)
        d_opt = decode_ms(dst_p)

        total_src += src_bytes
        total_opt += opt_bytes
        item = {
            "src": os.path.relpath(src_p, ROOT).replace("\\", "/"),
            "opt": os.path.relpath(dst_p, ROOT).replace("\\", "/"),
            "size": src_size, "quality": q,
            "src_bytes": src_bytes, "opt_bytes": opt_bytes,
            "src_mb": round(src_bytes / 1048576.0, 3), "opt_mb": round(opt_bytes / 1048576.0, 3),
            "reduction_pct": round(100.0 * (1 - opt_bytes / float(src_bytes)), 1),
            "encode_ms": enc_ms,
            "diff_display_1024": m_disp, "diff_full_2048": m_full,
            "http": {"src_bytes_served": sz_src, "src_ms": t_src,
                     "opt_bytes_served": sz_opt, "opt_ms": t_opt,
                     "note": "本机 127.0.0.1 回环，时间绝对值不代表真实网络；有意义的是字节比"},
            "decode_ms": {"src": d_src, "opt": d_opt,
                          "note": "PIL 解码耗时作为浏览器 Image.decode() 的代理"},
        }
        rep["covers"][k] = item
        print("\ncover_%s  q=%d" % (k, q))
        print("  %s  %.3f MB → %s  %.3f MB   (-%.1f%%)"
              % (item["src"], item["src_mb"], item["opt"], item["opt_mb"], item["reduction_pct"]))
        print("  分辨率 %dx%d（未降采样）" % (src_size[0], src_size[1]))
        print("  显示口径: mean=%.2f  p99=%.1f  max=%d  local8=%.1f  frac>8=%.4f%%"
              % (m_disp["mean_abs"], m_disp["p99"], m_disp["max"], m_disp["local8_max"],
                 m_disp["frac_gt8"] * 100))
        print("  全尺寸口径: mean=%.2f  p99=%.1f  max=%d  local8=%.1f"
              % (m_full["mean_abs"], m_full["p99"], m_full["max"], m_full["local8_max"]))
        print("  HTTP(本机): %.3f MB %s ms → %.3f MB %s ms"
              % (sz_src / 1048576.0, t_src, sz_opt / 1048576.0, t_opt))
        print("  解码耗时: 原图 %s ms → 优化 %s ms" % (d_src, d_opt), flush=True)

    rep["totals"] = {
        "src_bytes": total_src, "opt_bytes": total_opt,
        "src_mb": round(total_src / 1048576.0, 3), "opt_mb": round(total_opt / 1048576.0, 3),
        "reduction_pct": round(100.0 * (1 - total_opt / float(total_src)), 1),
        "under_2m_decimal": total_opt <= 2000000,
        "under_2mib": total_opt <= 2 * 1024 * 1024,
    }
    with open(REPORT, "w", encoding="utf-8") as f:
        json.dump(rep, f, ensure_ascii=False, indent=1)
    t = rep["totals"]
    print("\n" + "=" * 78)
    print("合计 %.3f MB → %.3f MB（-%.1f%%）  ≤2,000,000 字节: %s   ≤2 MiB: %s"
          % (t["src_mb"], t["opt_mb"], t["reduction_pct"],
             "是" if t["under_2m_decimal"] else "否", "是" if t["under_2mib"] else "否"))
    print("报告 → %s" % REPORT)
    return 0 if t["under_2m_decimal"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
