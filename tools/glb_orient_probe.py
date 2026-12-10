# -*- coding: utf-8 -*-
"""判断角色 glb 的朝向（纯 Python 解析 POSITION，不依赖 Blender/three.js）。

思路（用人体几何的可测非对称性，不做亮度/目视判断）：
  * **脚部带**（最低 12% 身高）：脚尖朝前伸，脚跟在后方 → 足部顶点在"面朝方向"上的
    延伸长度明显更大。取 (max_z - z_center) vs (z_center - min_z)，长的那侧 = 面朝方向。
  * **头部带**（最高 12% 身高）：鼻尖/面部朝前 → 同理。
  * 两个带必须给出**一致方向**才下结论，否则报 ambiguous。

同时支持"对照模式"：传 --ref 一个已知朝向的资产（如 luxi_rigged.glb，游戏里已在正确渲染），
只要两者结论一致，即可用"同管线同约定"作为侧面证据。

用法：
  python tools/glb_orient_probe.py models/generated/npc_west.glb --ref models/rigged/luxi_rigged.glb
"""
import argparse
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
    return doc, binc


def accessor_floats(doc, binc, idx):
    """读取 float 标量/向量 accessor → list of tuples"""
    acc = doc["accessors"][idx]
    if acc.get("componentType") != 5126:      # FLOAT
        raise ValueError("POSITION 不是 float32")
    ncomp = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}[acc["type"]]
    count = acc["count"]
    bv = doc["bufferViews"][acc["bufferView"]]
    base = bv.get("byteOffset", 0) + acc.get("byteOffset", 0)
    stride = bv.get("byteStride") or (4 * ncomp)
    out = []
    for i in range(count):
        o = base + i * stride
        out.append(struct.unpack_from("<" + "f" * ncomp, binc, o))
    return out


def collect_positions(doc, binc):
    """所有 mesh 节点的 POSITION（按节点局部 translation/scale 粗变换；角色一般近乎恒等）"""
    pts = []
    for n in doc.get("nodes", []):
        if n.get("mesh") is None:
            continue
        t = n.get("translation") or [0, 0, 0]
        s = n.get("scale") or [1, 1, 1]
        for p in doc["meshes"][n["mesh"]].get("primitives", []):
            ai = p.get("attributes", {}).get("POSITION")
            if ai is None:
                continue
            for v in accessor_floats(doc, binc, ai):
                pts.append((v[0] * s[0] + t[0], v[1] * s[1] + t[1], v[2] * s[2] + t[2]))
    return pts


def band_asymmetry(pts, y0, y1):
    """给定 Y 区间，统计 Z 方向的分布偏斜：返回 (facing, 指标)。

    注意：**不能用 bbox 中点做基准**——(min+max)/2 两侧长度恒等，是恒真指标。
    这里用两个非退化的量：
      * mean_off = 质心 z - bbox 中点 z（分布重心偏向哪一侧）
      * skew     = 三阶矩偏度（尾巴偏向哪一侧）
    两者同号才采信；异号报 ambiguous。
    """
    sel = [p for p in pts if y0 <= p[1] <= y1]
    n = len(sel)
    if n < 50:
        return None
    zs = [p[2] for p in sel]
    zmin, zmax = min(zs), max(zs)
    mid = (zmin + zmax) / 2.0
    mean = sum(zs) / n
    var = sum((z - mean) ** 2 for z in zs) / n
    sd = var ** 0.5
    skew = (sum((z - mean) ** 3 for z in zs) / n) / (sd ** 3) if sd > 1e-9 else 0.0
    mean_off = mean - mid
    bonus = "mean_off 与 skew 同号才采信"
    verdict = None
    if mean_off > 1e-6 and skew > 0:
        verdict = "+Z"
    elif mean_off < -1e-6 and skew < 0:
        verdict = "-Z"
    return {
        "n": n,
        "z_min": round(zmin, 4), "z_max": round(zmax, 4), "z_mid": round(mid, 4),
        "z_mean": round(mean, 4),
        "mean_off": round(mean_off, 5),
        "skew": round(skew, 4),
        "facing": verdict,
        "agree": verdict is not None,
        "note": bonus,
    }


def probe(path):
    doc, binc = read_glb(path)
    pts = collect_positions(doc, binc)
    if not pts:
        raise ValueError("没有顶点")
    ys = [p[1] for p in pts]
    ymin, ymax = min(ys), max(ys)
    h = ymax - ymin
    foot = band_asymmetry(pts, ymin, ymin + h * 0.12)
    head = band_asymmetry(pts, ymax - h * 0.12, ymax)
    res = {
        "file": path,
        "vertices": len(pts),
        "height_y": round(h, 4),
        "y_range": [round(ymin, 4), round(ymax, 4)],
        "foot_band": foot,
        "head_band": head,
    }
    agree = None
    facing = None
    if foot and head:
        agree = (foot["facing"] is not None and foot["facing"] == head["facing"])
        facing = foot["facing"] if agree else None
    res["facing"] = facing
    res["bands_agree"] = agree
    # 兜底：两个带里只要有一个给出方向就用它，但标注置信度
    if facing is None:
        votes = [b["facing"] for b in (foot, head) if b and b["facing"]]
        if votes:
            res["facing_weak"] = votes[0]
            res["confidence"] = "low"
    res["note"] = ("脚部带与头部带方向一致才判定；不一致=ambiguous" if not agree
                   else "质心偏移与偏度同号，两带同向 → 判定可用")
    return res


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("glb")
    ap.add_argument("--ref", default=None, help="已知朝向的参照资产")
    ap.add_argument("--json", default=None)
    args = ap.parse_args()
    out = {"target": probe(args.glb)}
    if args.ref:
        out["reference"] = probe(args.ref)
        t = out["target"].get("facing")
        r = out["reference"].get("facing")
        out["same_as_reference"] = (t is not None and t == r)
    text = json.dumps(out, ensure_ascii=False, indent=2)
    if args.json:
        open(args.json, "w", encoding="utf-8").write(text)
    print(text)
    return 0


if __name__ == "__main__":
    sys.exit(main())
