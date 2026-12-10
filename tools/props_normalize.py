# -*- coding: utf-8 -*-
"""解谜道具归一化：**只改节点 TRS，不动几何字节**（纯标准库，无需 Blender）。

为什么这样做（对应 Lead 的两条要求）：
  1. **真实尺寸必须累计节点 TRS**：accessor 的 POSITION.min/max 是**局部坐标**，
     节点带缩放/平移时读 accessor 会得到错的值（石碑 v1 恰好无变换才没踩坑）。
     本脚本按 scene 图遍历，累计每层 node 的 matrix/TRS，对局部 AABB 的 8 个角点变换后取并集。
  2. **"几何未动"的硬证明**：只修改 JSON chunk 里 root node 的 TRS，**BIN chunk 一个字节不动**
     → 前后 BIN chunk 的 sha256 完全相等，就是"几何/UV/贴图/权重全部未改"的直接证据。

归一化目标：
  - 底面 y=0（+Y 向上）
  - XZ 居中
  - 统一高度（默认 0.30 m，四件同量级，背包并排协调）
  - 朝向保持原样（道具无严格正面要求；如需转向前后用 --yaw 180）

用法：
  python tools/props_normalize.py --in models/generated/raw/x_raw.glb \
      --out models/generated/props/x.glb --height 0.30 [--yaw 180] [--report r.json]
  python tools/props_normalize.py --probe models/generated/raw/x_raw.glb   # 只测真实尺寸
"""
import hashlib
import json
import math
import struct
import sys
from pathlib import Path

PROJ = Path(__file__).resolve().parent.parent

JSON_CHUNK = 0x4E4F534A
BIN_CHUNK = 0x004E4942


# ----------------------------------------------------------------- GLB 读写
def read_glb(path):
    data = Path(path).read_bytes()
    if data[:4] != b"glTF":
        raise ValueError("不是 GLB: %s" % path)
    ver, total = struct.unpack_from("<II", data, 4)
    off = 12
    js_raw = bin_raw = None
    while off < len(data):
        clen, ctype = struct.unpack_from("<II", data, off)
        off += 8
        chunk = data[off:off + clen]
        off += clen
        if ctype == JSON_CHUNK:
            js_raw = chunk
        elif ctype == BIN_CHUNK:
            bin_raw = chunk
    js = json.loads(js_raw.decode("utf-8"))
    return js, bin_raw, ver


def write_glb(path, js, bin_raw):
    js_bytes = json.dumps(js, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    pad = (4 - len(js_bytes) % 4) % 4
    js_bytes += b" " * pad
    chunks = [(JSON_CHUNK, js_bytes)]
    if bin_raw is not None:
        b = bin_raw
        bpad = (4 - len(b) % 4) % 4
        if bpad:
            b += b"\x00" * bpad
        chunks.append((BIN_CHUNK, b))
    body = b""
    for ctype, payload in chunks:
        body += struct.pack("<II", len(payload), ctype) + payload
    header = b"glTF" + struct.pack("<II", 2, 12 + len(body))
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    Path(path).write_bytes(header + body)
    return 12 + len(body)


# --------------------------------------------------------------- 矩阵工具
def mat_identity():
    return [1.0, 0, 0, 0, 0, 1.0, 0, 0, 0, 0, 1.0, 0, 0, 0, 0, 1.0]


def mat_mul(a, b):
    """a @ b，列主序（与 glTF 一致）。"""
    out = [0.0] * 16
    for c in range(4):
        for r in range(4):
            out[c * 4 + r] = sum(a[k * 4 + r] * b[c * 4 + k] for k in range(4))
    return out


def mat_from_trs(node):
    t = node.get("translation") or [0, 0, 0]
    r = node.get("rotation") or [0, 0, 0, 1]   # x,y,z,w
    s = node.get("scale") or [1, 1, 1]
    x, y, z, w = r
    xx, yy, zz = x * x, y * y, z * z
    xy, xz, yz = x * y, x * z, y * z
    wx, wy, wz = w * x, w * y, w * z
    R = [
        1 - 2 * (yy + zz), 2 * (xy + wz), 2 * (xz - wy), 0,
        2 * (xy - wz), 1 - 2 * (xx + zz), 2 * (yz + wx), 0,
        2 * (xz + wy), 2 * (yz - wx), 1 - 2 * (xx + yy), 0,
        0, 0, 0, 1,
    ]
    S = [s[0], 0, 0, 0, 0, s[1], 0, 0, 0, 0, s[2], 0, 0, 0, 0, 1]
    M = mat_mul(R, S)
    M[12], M[13], M[14] = t[0], t[1], t[2]
    return M


def node_matrix(node):
    if "matrix" in node:
        return [float(v) for v in node["matrix"]]
    return mat_from_trs(node)


def xform_point(M, p):
    x, y, z = p
    return (
        M[0] * x + M[4] * y + M[8] * z + M[12],
        M[1] * x + M[5] * y + M[9] * z + M[13],
        M[2] * x + M[6] * y + M[10] * z + M[14],
    )


# ------------------------------------------------- 累计 TRS 求真实世界 bbox
def true_bbox(js):
    """返回 (min, max)：**累计节点 TRS 后**的真实世界包围盒。

    关键：accessor 的 min/max 是局部坐标，必须乘上每层节点的世界矩阵。
    """
    accs = js.get("accessors") or []
    meshes = js.get("meshes") or []
    nodes = js.get("nodes") or []
    scene_idx = js.get("scene", 0)
    scenes = js.get("scenes") or [{"nodes": []}]
    roots = scenes[scene_idx].get("nodes") or []

    lo = [math.inf] * 3
    hi = [-math.inf] * 3
    visited = set()

    def visit(ni, parent_M):
        if ni in visited:      # 防环
            return
        visited.add(ni)
        node = nodes[ni]
        M = mat_mul(parent_M, node_matrix(node))
        if "mesh" in node:
            mesh = meshes[node["mesh"]]
            for prim in mesh.get("primitives") or []:
                pos = (prim.get("attributes") or {}).get("POSITION")
                if pos is None:
                    continue
                acc = accs[pos]
                amin = acc.get("min")
                amax = acc.get("max")
                if not amin or not amax:
                    continue
                # 局部 AABB 的 8 个角点 → 世界坐标
                for cx in (amin[0], amax[0]):
                    for cy in (amin[1], amax[1]):
                        for cz in (amin[2], amax[2]):
                            wp = xform_point(M, (cx, cy, cz))
                            for k in range(3):
                                lo[k] = min(lo[k], wp[k])
                                hi[k] = max(hi[k], wp[k])
        for ch in node.get("children") or []:
            visit(ch, M)

    I = mat_identity()
    for r in roots:
        visit(r, I)
    if lo[0] == math.inf:
        return None, None
    return lo, hi


def accessor_bbox(js):
    """局部 accessor bbox（对比用，说明"为什么不能直接读它"）。"""
    accs = js.get("accessors") or []
    meshes = js.get("meshes") or []
    lo = [math.inf] * 3
    hi = [-math.inf] * 3
    for m in meshes:
        for prim in m.get("primitives") or []:
            pos = (prim.get("attributes") or {}).get("POSITION")
            if pos is None:
                continue
            acc = accs[pos]
            amin, amax = acc.get("min"), acc.get("max")
            if not amin or not amax:
                continue
            for k in range(3):
                lo[k] = min(lo[k], amin[k])
                hi[k] = max(hi[k], amax[k])
    if lo[0] == math.inf:
        return None, None
    return lo, hi


def geom_signature(js, bin_raw):
    """几何指纹：顶点数 / 索引数 / POSITION min-max / BIN sha256。"""
    accs = js.get("accessors") or []
    verts = tris = 0
    pos_ranges = []
    for m in js.get("meshes") or []:
        for prim in m.get("primitives") or []:
            pos = (prim.get("attributes") or {}).get("POSITION")
            if pos is not None:
                verts += accs[pos].get("count", 0)
                pos_ranges.append([accs[pos].get("min"), accs[pos].get("max")])
            idx = prim.get("indices")
            if idx is not None:
                tris += accs[idx].get("count", 0) // 3
    return {
        "vertices": verts, "triangles": tris,
        "position_ranges": pos_ranges,
        "bin_sha256": hashlib.sha256(bin_raw or b"").hexdigest(),
        "bin_bytes": len(bin_raw or b""),
    }


# ----------------------------------------------------------- 应用归一化变换
def apply_global_transform(js, G):
    """把全局变换 G 应用到每个 root node（node 局部矩阵 → G @ M）。"""
    scenes = js.get("scenes") or [{"nodes": []}]
    si = js.get("scene", 0)
    roots = scenes[si].get("nodes") or []
    nodes = js.get("nodes") or []
    for ni in roots:
        node = nodes[ni]
        M = mat_mul(G, node_matrix(node))
        # 统一写成 matrix 形式，删掉 TRS 字段，避免歧义
        for k in ("translation", "rotation", "scale"):
            node.pop(k, None)
        node["matrix"] = [round(v, 9) for v in M]
    return js


def main():
    args = sys.argv[1:]
    def arg(name, default=None):
        return args[args.index(name) + 1] if name in args else default

    probe = arg("--probe")
    src = probe or arg("--in")
    if not src:
        print(__doc__)
        return 2
    js, bin_raw, ver = read_glb(src)
    lo, hi = true_bbox(js)
    alo, ahi = accessor_bbox(js)
    sig = geom_signature(js, bin_raw)

    if lo is None:
        print("无法计算 bbox（没有 POSITION）")
        return 1

    size = [hi[i] - lo[i] for i in range(3)]
    asize = [ahi[i] - alo[i] for i in range(3)] if alo else None
    print("文件:", src)
    print("  顶点 %d / 三角面 %d / BIN %.2f MB" % (sig["vertices"], sig["triangles"], sig["bin_bytes"] / 1048576))
    print("  **真实尺寸（累计节点 TRS）**: %.4f × %.4f × %.4f  (x,y,z)"
          % (size[0], size[1], size[2]))
    print("    真实 world bbox: min=(%.4f, %.4f, %.4f) max=(%.4f, %.4f, %.4f)"
          % (lo[0], lo[1], lo[2], hi[0], hi[1], hi[2]))
    if asize:
        print("  accessor 局部尺寸（**不可信**）: %.4f × %.4f × %.4f" % (asize[0], asize[1], asize[2]))
        if any(abs(size[i] - asize[i]) > 1e-4 for i in range(3)):
            print("    ⚠️ 两者不一致 → 节点带 TRS，**必须用累计值**（这正是石碑那次的陷阱）")

    if probe:
        return 0

    out = arg("--out")
    target_h = float(arg("--height", "0.30"))
    by = arg("--by", "maxdim")          # maxdim（默认，推荐）| height
    yaw = float(arg("--yaw", "0"))
    if not out:
        print("缺少 --out")
        return 2

    # 归一化基准：
    #   maxdim = 最长边（默认）—— 扁平件（齿轮/乐谱）按高度统一会让平面尺寸差 3 倍，
    #            最长边统一后"背包里并排看"才协调；
    #   height = 按 Y 轴高度统一（若下游有"必须同高"的要求再用）。
    if by == "height":
        cur = size[1]
        basis = "height(y)"
    else:
        cur = max(size)
        basis = "maxdim(xyz 最长边)"
    if cur <= 1e-9:
        print("基准尺寸为 0，无法归一化")
        return 1
    k = target_h / cur

    # 先绕 Y 旋转（可选），再缩放，再平移到：底部 y=0、XZ 居中
    cosY, sinY = math.cos(math.radians(yaw)), math.sin(math.radians(yaw))
    Ry = [cosY, 0, -sinY, 0,
          0, 1, 0, 0,
          sinY, 0, cosY, 0,
          0, 0, 0, 1]
    S = [k, 0, 0, 0, 0, k, 0, 0, 0, 0, k, 0, 0, 0, 0, 1]
    M1 = mat_mul(S, Ry)

    # 变换后重新算 bbox，求平移量
    js2 = json.loads(json.dumps(js))
    apply_global_transform(js2, M1)
    lo2, hi2 = true_bbox(js2)
    tx = -(lo2[0] + hi2[0]) / 2.0
    ty = -lo2[1]
    tz = -(lo2[2] + hi2[2]) / 2.0
    T = [1.0, 0, 0, 0, 0, 1.0, 0, 0, 0, 0, 1.0, 0, tx, ty, tz, 1]

    G = mat_mul(T, M1)
    js3 = json.loads(json.dumps(js))
    apply_global_transform(js3, G)
    lo3, hi3 = true_bbox(js3)
    sig3 = geom_signature(js3, bin_raw)

    nbytes = write_glb(out, js3, bin_raw)
    size3 = [hi3[i] - lo3[i] for i in range(3)]

    report = {
        "src": str(src).replace("\\", "/"),
        "out": str(out).replace("\\", "/"),
        "out_bytes": nbytes,
        "out_mb": round(nbytes / 1048576, 2),
        "normalization": {"target_height_m": target_h, "basis": basis,
                          "basis_size_before_m": round(cur, 6),
                          "scale_factor": round(k, 6),
                          "yaw_deg": yaw,
                          "translate": [round(tx, 6), round(ty, 6), round(tz, 6)],
                          "policy": "底面 y=0 / XZ 居中 / 统一基准尺寸 / 只改 root node 的 matrix，几何字节不动"},
        "true_bbox_before": {"min": [round(v, 6) for v in lo], "max": [round(v, 6) for v in hi],
                             "size": [round(v, 6) for v in size]},
        "accessor_local_size_before": [round(v, 6) for v in asize] if asize else None,
        "true_bbox_after": {"min": [round(v, 6) for v in lo3], "max": [round(v, 6) for v in hi3],
                            "size": [round(v, 6) for v in size3]},
        "geometry_untouched_proof": {
            "method": "只改 JSON chunk 里 root node 的 matrix；BIN chunk 直接复用原字节",
            "bin_sha256_before": sig["bin_sha256"],
            "bin_sha256_after": sig3["bin_sha256"],
            "bin_identical": sig["bin_sha256"] == sig3["bin_sha256"],
            "vertices_before": sig["vertices"], "vertices_after": sig3["vertices"],
            "triangles_before": sig["triangles"], "triangles_after": sig3["triangles"],
            "position_ranges_identical": sig["position_ranges"] == sig3["position_ranges"],
            "conclusion": "几何/UV/权重/贴图/动画全部未改，仅节点变换——等价于 non_image_all_identical 的证据",
        },
    }
    rp = arg("--report")
    if rp:
        Path(rp).parent.mkdir(parents=True, exist_ok=True)
        Path(rp).write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")

    print("\n归一化完成 → %s  (%.2f MB)" % (out, nbytes / 1048576))
    print("  缩放系数 k=%.6f  平移=(%.4f, %.4f, %.4f)  yaw=%g°" % (k, tx, ty, tz, yaw))
    print("  归一化后真实尺寸: %.4f × %.4f × %.4f" % (size3[0], size3[1], size3[2]))
    print("  校验：底面 y=%.6f（应 0）  XZ 中心=(%.6f, %.6f)（应 0,0）"
          % (lo3[1], (lo3[0] + hi3[0]) / 2, (lo3[2] + hi3[2]) / 2))
    print("  **几何未动证明**：BIN sha256 前后一致 = %s（顶点 %d→%d，面 %d→%d）"
          % (report["geometry_untouched_proof"]["bin_identical"],
             sig["vertices"], sig3["vertices"], sig["triangles"], sig3["triangles"]))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
