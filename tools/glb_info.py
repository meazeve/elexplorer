"""读取 GLB 头部 JSON，报告网格/材质/骨骼/动画数量与包围盒（不依赖第三方库）。
用法：python tools/glb_info.py <file.glb> [more.glb ...]
"""
import json
import struct
import sys
from pathlib import Path


def read_glb_json(path: Path) -> dict:
    data = path.read_bytes()
    if data[:4] != b"glTF":
        raise ValueError("不是 GLB")
    # header: magic(4) version(4) length(4)
    offset = 12
    while offset < len(data):
        chunk_len, chunk_type = struct.unpack_from("<II", data, offset)
        offset += 8
        chunk = data[offset:offset + chunk_len]
        offset += chunk_len
        if chunk_type == 0x4E4F534A:  # JSON
            return json.loads(chunk.decode("utf-8", errors="replace"))
    raise ValueError("无 JSON chunk")


def summarize(path: Path) -> dict:
    j = read_glb_json(path)
    meshes = j.get("meshes", [])
    prim_count = sum(len(m.get("primitives", [])) for m in meshes)
    verts = 0
    for m in meshes:
        for p in m.get("primitives", []):
            acc_i = p.get("attributes", {}).get("POSITION")
            if acc_i is not None:
                acc = j.get("accessors", [])[acc_i]
                verts += acc.get("count", 0)
    return {
        "file": path.name,
        "MB": round(path.stat().st_size / 1024 / 1024, 2),
        "nodes": len(j.get("nodes", [])),
        "meshes": len(meshes),
        "primitives": prim_count,
        "vertices": verts,
        "materials": len(j.get("materials", [])),
        "textures": len(j.get("textures", [])),
        "images": len(j.get("images", [])),
        "skins(骨骼)": len(j.get("skins", [])),
        "animations": len(j.get("animations", [])),
        "animNames": [a.get("name", "?") for a in j.get("animations", [])][:10],
    }


def main() -> int:
    if len(sys.argv) < 2:
        print(__doc__)
        return 2
    for arg in sys.argv[1:]:
        p = Path(arg)
        if not p.exists():
            print(f"缺失: {p}")
            continue
        try:
            info = summarize(p)
        except Exception as exc:  # noqa: BLE001
            print(f"{p.name}: 解析失败 {exc}")
            continue
        print(json.dumps(info, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
