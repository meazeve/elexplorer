# -*- coding: utf-8 -*-
"""为 models/generated/ 与 models/dance/ 生成与四目录同格式的 manifest（台账补口）。

与 gen3d_manifest_dirs.py 的差异：
  - generated 有子目录（raw/norm/cal/selftest…），按"分组"输出而不是拍平
  - generated 里已有一份 _manifest_3d.json（23 条，人工维护、含 bbox/验收等），
    本脚本**不覆盖它**，而是生成 _manifest_generated_files.json 做"文件级全量台账"
  - dance 额外标记每支是否有 _opt 版本（供将来解锁 dance_lib.js:64 判据）

字段沿用四目录清单：file/bytes/mb/triangles/vertices/materials/textures/images/
draco/static/skins/bones/animations/animNames/sha256_16 + 分组与备注。

用法：
  python tools/gen3d_manifest_rest.py [--dry-run]
"""
import hashlib
import json
import struct
import sys
from datetime import datetime
from pathlib import Path

PROJ = Path(__file__).resolve().parent.parent
MODELS = PROJ / "models"


def read_glb_json(path: Path) -> dict:
    data = path.read_bytes()
    if data[:4] != b"glTF":
        raise ValueError("不是 GLB")
    off = 12
    while off < len(data):
        clen, ctype = struct.unpack_from("<II", data, off)
        off += 8
        chunk = data[off:off + clen]
        off += clen
        if ctype == 0x4E4F534A:
            return json.loads(chunk.decode("utf-8", errors="replace"))
    raise ValueError("无 JSON chunk")


def sha16(p: Path) -> str:
    h = hashlib.sha256()
    with p.open("rb") as f:
        for c in iter(lambda: f.read(1 << 20), b""):
            h.update(c)
    return h.hexdigest()[:16]


def stats(p: Path) -> dict:
    j = read_glb_json(p)
    accs = j.get("accessors", [])
    verts = tris = 0
    for m in j.get("meshes", []):
        for prim in m.get("primitives", []):
            pos = prim.get("attributes", {}).get("POSITION")
            if pos is not None:
                verts += accs[pos].get("count", 0)
            if prim.get("mode", 4) != 4:
                continue
            idx = prim.get("indices")
            if idx is not None:
                tris += accs[idx].get("count", 0) // 3
            elif pos is not None:
                tris += accs[pos].get("count", 0) // 3
    skins = j.get("skins", [])
    anims = j.get("animations", [])
    ext = [str(e).lower() for e in (j.get("extensionsUsed") or [])]
    st = p.stat()
    return {
        "bytes": st.st_size, "mb": round(st.st_size / 1048576, 2),
        "triangles": tris, "vertices": verts,
        "materials": len(j.get("materials", [])),
        "textures": len(j.get("textures", [])),
        "images": len(j.get("images", [])),
        "draco": any("draco" in e for e in ext),
        "skins": len(skins), "bones": sum(len(s.get("joints", [])) for s in skins),
        "animations": len(anims),
        "animNames": [a.get("name", "?") for a in anims],
        "static": (len(skins) == 0 and len(anims) == 0),
        "sha256_16": sha16(p),
    }


CONVENTIONS = {
    "units": "米", "up": "glTF +Y",
    "note": "字段与 models/{blockout,opening,island,rigged}/_manifest_*.json 完全一致，可合并查询",
}


def build_generated():
    root = MODELS / "generated"
    groups = {}
    for p in sorted(root.rglob("*.glb")):
        rel = p.relative_to(PROJ).as_posix()
        sub = p.parent.relative_to(root).as_posix()
        sub = "." if sub == "." else sub
        try:
            s = stats(p)
        except Exception as e:  # noqa: BLE001
            s = {"error": str(e)[:120], "bytes": p.stat().st_size,
                 "mb": round(p.stat().st_size / 1048576, 2)}
        groups.setdefault(sub, []).append({"key": p.stem, "file": rel, **s})

    # 已有的人工清单（23 条）不覆盖，只引用
    hand = root / "_manifest_3d.json"
    hand_info = {}
    if hand.exists():
        try:
            hd = json.loads(hand.read_text(encoding="utf-8"))
            for a in hd.get("assets", []):
                f = a.get("file")
                if f:
                    hand_info[f] = a.get("key")
        except Exception:
            pass

    total = sum(len(v) for v in groups.values())
    total_mb = sum(it["mb"] for v in groups.values() for it in v)
    return {
        "generatedAt": datetime.now().strftime("%Y-%m-%dT%H:%M:%S"),
        "schema": "与四目录 _manifest_*.json 一致",
        "project": "无事发生 / 浮空遗迹（《Elexplorer》3D 资产）",
        "scope": "models/generated/ —— 实验/中间产物目录（含子目录 raw/norm/cal/selftest）",
        "generatedBy": "tools/gen3d_manifest_rest.py（数字现场计算）",
        "relationToHandManifest": {
            "hand_manifest": "models/generated/_manifest_3d.json",
            "note": "该文件是人工维护的 23 条精选清单（含 bbox/验收/人眼复核），"
                    "本文件是**文件级全量台账**，两者互补、不覆盖。"
                    "hand_manifest 覆盖到的文件在下面标 hand_manifest_key。",
            "hand_manifest_entries": len(hand_info),
        },
        "conventions": CONVENTIONS,
        "summary": {"glb_total": total, "mb_total": round(total_mb, 2),
                    "groups": {k: len(v) for k, v in sorted(groups.items())}},
        "groups": {
            k: [{**it, "hand_manifest_key": hand_info.get(it["file"])} for it in v]
            for k, v in sorted(groups.items())
        },
    }


def build_dance():
    root = MODELS / "dance"
    files = sorted(root.glob("*.glb"))
    orig = [f for f in files if not f.stem.endswith("_opt")]
    opts = {f.stem[: -len("_opt")]: f for f in files if f.stem.endswith("_opt")}

    assets = []
    for p in orig:
        s = stats(p)
        opt = opts.get(p.stem)
        assets.append({
            "key": p.stem, "file": p.relative_to(PROJ).as_posix(),
            **s,
            "opt_ready": bool(opt),
            "opt_file": opt.relative_to(PROJ).as_posix() if opt else None,
            "opt_mb": round(opt.stat().st_size / 1048576, 2) if opt else None,
            "opt_saving_mb": round(s["mb"] - opt.stat().st_size / 1048576, 2) if opt else None,
        })

    ready = sum(1 for a in assets if a["opt_ready"])
    orig_mb = sum(a["mb"] for a in assets)
    # 口径修正（2026-11-17）：不能用"已优化的用 _opt、未优化的用原始"混合值当成"全 _opt 后"，
    # 那只是**当前状态值**。真正想要的"全部 14 支都优化后"应**按已优化样本的压缩比外推**。
    opt_ready_mb = sum(a["mb"] for a in assets if a["opt_ready"])
    opt_ready_opt_mb = sum(a["opt_mb"] for a in assets if a["opt_ready"])
    ratio = (opt_ready_opt_mb / opt_ready_mb) if opt_ready_mb > 0 else None
    projected = round(orig_mb * ratio, 2) if ratio else None
    return {
        "generatedAt": datetime.now().strftime("%Y-%m-%dT%H:%M:%S"),
        "schema": "与四目录 _manifest_*.json 一致",
        "project": "无事发生 / 浮空遗迹（《Elexplorer》3D 资产）",
        "scope": "models/dance/ —— 律析 Mixamo 舞蹈 clip 烘焙件（14 支，各自含完整角色几何+同一套贴图）",
        "generatedBy": "tools/gen3d_manifest_rest.py（数字现场计算）",
        "conventions": CONVENTIONS,
        "optStatus": {
            "ready": ready, "total": len(assets),
            "unlock_dance_lib": ready == len(assets),
            "note": "dance_lib.js:64 改成 _opt 后缀的前提是**全部 14 支**都有 _opt；"
                    "否则未优化那几支会 404。本字段供将来解锁判断，直接查 optStatus.unlock_dance_lib。",
        },
        "summary": {
            "count": len(assets),
            "mb_original": round(orig_mb, 2),
            "mb_opt_ready_now": round(opt_ready_opt_mb, 2),
            "mb_current_mixed": round(opt_ready_opt_mb + (orig_mb - opt_ready_mb), 2),
            "compression_ratio_observed": round(ratio, 4) if ratio else None,
            "mb_projected_all_opt": projected,
            "mb_saving_projected": round(orig_mb - projected, 2) if projected else None,
            "projection_method": "按**已优化样本**的实测压缩比（mb_opt_ready_now / 已优化样本原始体积）外推全 14 支；"
                                 "这是**外推估算**，不是实测值。全部优化完后以实际数字为准。",
        },
        "assets": assets,
    }


def main():
    dry = "--dry-run" in sys.argv
    outs = [
        (MODELS / "generated" / "_manifest_generated_files.json", build_generated()),
        (MODELS / "dance" / "_manifest_dance_all.json", build_dance()),
    ]
    for path, data in outs:
        if "groups" in data:
            sm = data["summary"]
            print("[generated] glb %d 个 / %.2f MB，分组 %s"
                  % (sm["glb_total"], sm["mb_total"], sm["groups"]))
        else:
            sm = data["summary"]
            st = data["optStatus"]
            print("[dance] %d 支 / 原始实测 %.2f MB" % (sm["count"], sm["mb_original"]))
            print("        当前状态（%d 支已优化 + %d 支未优化）: %.2f MB"
                  % (st["ready"], st["total"] - st["ready"], sm["mb_current_mixed"]))
            if sm.get("mb_projected_all_opt") is not None:
                print("        全部优化后【外推估算】: %.2f MB（省 %.2f MB）— 按已优化样本压缩比 %.4f 外推，非实测"
                      % (sm["mb_projected_all_opt"], sm["mb_saving_projected"],
                         sm["compression_ratio_observed"]))
            print("        _opt 就绪 %d/%d  → dance_lib 可解锁: %s"
                  % (st["ready"], st["total"], st["unlock_dance_lib"]))
        if dry:
            print("        [dry-run] 未写 %s" % path.name)
            continue
        path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
        print("        写出 %s（%d 字节）" % (path.relative_to(PROJ).as_posix(), path.stat().st_size))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
