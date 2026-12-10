"""验证两个 GLB 的拓扑/UV 是否一致（用于"贴图移植"方案的可行性判断）。

用途：材质重绘的输出会丢掉骨骼（实测 skins 1 → 0），但顶点数与拓扑可能不变。
若拓扑与 UV 完全一致，就可以把重绘后的贴图**移植回原始绑骨模型**，
既换装又保住 rig/animation。

用法：
  <python> tools/gen3d_topo_match.py <a.glb> <b.glb>
"""
from __future__ import annotations

import json
import struct
import sys
from pathlib import Path

import numpy as np

COMP = {5120: np.int8, 5121: np.uint8, 5122: np.int16, 5123: np.uint16,
        5125: np.uint32, 5126: np.float32}
NCOMP = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}


def load_glb(path: Path):
    data = path.read_bytes()
    off = 12
    js, bin_ = None, None
    while off < len(data):
        ln, tp = struct.unpack_from("<II", data, off)
        off += 8
        chunk = data[off:off + ln]
        off += ln
        if tp == 0x4E4F534A:
            js = json.loads(chunk.decode("utf-8", errors="replace"))
        elif tp == 0x004E4942:
            bin_ = chunk
    return js, bin_


def read_accessor(js, bin_, idx):
    acc = js["accessors"][idx]
    bv = js["bufferViews"][acc["bufferView"]]
    dt = COMP[acc["componentType"]]
    nc = NCOMP[acc["type"]]
    count = acc["count"]
    base = bv.get("byteOffset", 0) + acc.get("byteOffset", 0)
    stride = bv.get("byteStride") or (np.dtype(dt).itemsize * nc)
    out = np.zeros((count, nc), dtype=dt)
    itemsize = np.dtype(dt).itemsize
    if stride == itemsize * nc:
        out = np.frombuffer(bin_, dtype=dt, count=count * nc, offset=base).reshape(count, nc)
    else:
        for i in range(count):
            out[i] = np.frombuffer(bin_, dtype=dt, count=nc, offset=base + i * stride)
    return out


def first_primitive(js):
    m = js["meshes"][0]["primitives"][0]
    return m


def main() -> int:
    a, b = Path(sys.argv[1]), Path(sys.argv[2])
    ja, ba = load_glb(a)
    jb, bb = load_glb(b)
    pa, pb = first_primitive(ja), first_primitive(jb)

    def info(name, js, prim):
        attrs = prim.get("attributes", {})
        pos = read_accessor(js, ba if name == "A" else bb, attrs["POSITION"])
        uv = read_accessor(js, ba if name == "A" else bb, attrs["TEXCOORD_0"]) if "TEXCOORD_0" in attrs else None
        return pos, uv

    pos_a, uv_a = info("A", ja, pa)
    pos_b, uv_b = info("B", jb, pb)
    print(f"A={a.name}  verts={len(pos_a)}  uv={'有' if uv_a is not None else '无'}  "
          f"skins={len(ja.get('skins', []))}")
    print(f"B={b.name}  verts={len(pos_b)}  uv={'有' if uv_b is not None else '无'}  "
          f"skins={len(jb.get('skins', []))}")

    if len(pos_a) != len(pos_b):
        print(f"❌ 顶点数不同 → 拓扑变了，贴图移植不安全")
        return 1

    # 顶点位置一致性（允许顶点顺序不同：用排序后比较）
    sa = pos_a[np.lexsort(pos_a.T)]
    sb = pos_b[np.lexsort(pos_b.T)]
    dpos = float(np.abs(sa.astype(np.float64) - sb.astype(np.float64)).max())
    print(f"位置最大差：{dpos:.6f}")
    if uv_a is not None and uv_b is not None:
        ua = uv_a[np.lexsort(uv_a.T)]
        ub = uv_b[np.lexsort(uv_b.T)]
        duv = float(np.abs(ua.astype(np.float64) - ub.astype(np.float64)).max())
        print(f"UV 最大差：{duv:.6f}")
    else:
        duv = None

    ok = dpos < 1e-4 and (duv is None or duv < 1e-4)
    print("✅ 拓扑/UV 一致 → 可以把贴图移植回绑骨模型" if ok
          else "❌ 拓扑/UV 不一致 → 不能用简单贴图移植")
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
