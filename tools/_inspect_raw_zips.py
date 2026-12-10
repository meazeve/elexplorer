"""一次性：检查 models/raw_zips 下 6 个被误命名为 .png 的 ZIP 里的 GLB 属性。只读，产物不落地。"""
import json
import struct
import zipfile
from pathlib import Path

ROOT = Path(r"D:\Users\pyz86\Desktop\AI产品\无事发生")
ZIPS = ROOT / "models" / "raw_zips"
NAMES = ["1_floating_island", "2_pentagram_path", "3_scholar_island",
         "4_city_island", "5_tavern_island", "6_boss_island"]


def read_glb_json(data: bytes) -> dict:
    magic, ver, length = struct.unpack("<III", data[:12])
    if magic != 0x46546C67:
        raise ValueError("not a glb")
    clen, ctype = struct.unpack("<II", data[12:20])
    return json.loads(data[20:20 + clen].decode("utf-8"))


def main() -> None:
    for name in NAMES:
        zp = ZIPS / f"{name}.png"
        if not zp.exists():
            print(f"{name:22s} MISSING")
            continue
        with zipfile.ZipFile(zp) as z:
            glb_bytes = z.read("mesh/tex_mesh.glb")
        g = read_glb_json(glb_bytes)
        mins, maxs = [], []
        for a in g.get("accessors", []):
            if a.get("type") == "VEC3" and "min" in a and "max" in a:
                mins.append(a["min"])
                maxs.append(a["max"])
        size = None
        if mins:
            lo = [min(v[i] for v in mins) for i in range(3)]
            hi = [max(v[i] for v in maxs) for i in range(3)]
            size = [round(hi[i] - lo[i], 3) for i in range(3)]
        tris = 0
        for m in g.get("meshes", []):
            for pr in m.get("primitives", []):
                if "indices" in pr:
                    tris += g["accessors"][pr["indices"]]["count"] // 3
        print(f"{name:22s} size={size} tris={tris} "
              f"meshes={len(g.get('meshes', []))} nodes={len(g.get('nodes', []))} "
              f"materials={len(g.get('materials', []))} "
              f"glbMB={len(glb_bytes) / 1e6:.1f}")


if __name__ == "__main__":
    main()
