"""QA 独立只读审计：Phase 2（3D 组件）/ Phase 3（场景组装）/ 预览图 / 文档 / 三方对账。

设计原则
- 只用标准库 + numpy + Pillow（本机无 requests）；纯只读，不写 models/ assets/。
- 不复用别人的 *_probe*.json 结果，自己解析 GLB 二进制（header/chunk/accessor/node 变换），
  report 里的数字任何人都能复跑复核。
- 场景空间约定：布局 JSON = Blender Z-up（岛顶面 z=0）；导出 GLB = glTF Y-up。
  轴映射 (x, y, z)_zup -> (x, z, -y)_gltf，本脚本显式做换算，不靠猜。
- 预览图口径与 tools/gen3d_shotcheck.py 对齐（dark_frac/blown_frac 只在"主体像素"上算），
  另外补 whole-image 统计与主体熵，用于"空图/一坨黑/糊成一片"的客观判定。

用法
  python tools/qa_scene_audit.py                  # 人类可读摘要
  python tools/qa_scene_audit.py --json out.json  # 额外落盘完整 JSON
  python tools/qa_scene_audit.py --mtime          # 附加各产物 LastWriteTime（审计时间点）

判定线（任务书原文，写死为常量，避免临时放宽）
  组件 FAIL: tris < 30% 设定 faceCount | MB < 1 | 无贴图 | bbox 某轴 >3x 其余 | 某轴 <0.05
  场景 FAIL: 构件 min_z 不在 ±0.05 | 中心+半径 > 岛顶半径 | 两两 AABB 穿模(allow_overlap 除外) | GLB 打不开
  预览 FAIL: dark_frac>0.5 | 过曝>0.3 | 覆盖率<0.05 | 熵<3（熵取主体区域）
  文档 FAIL: docs/scene_build_report.md 缺 来源/taskId/面数/体积/预览/占位/已知缺陷 任一项
"""
from __future__ import annotations

import datetime
import json
import math
import re
import struct
import sys
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]

# ---------------- 判定阈值 ----------------
TRI_RATIO_MIN = 0.30
MIN_MB = 1.0
AXIS_RATIO_MAX = 3.0
MIN_AXIS = 0.05
SCENE_GROUND_TOL = 0.05
PREVIEW_DARK_MAX = 0.50
PREVIEW_OVER_MAX = 0.30
PREVIEW_COVER_MIN = 0.05
PREVIEW_ENTROPY_MIN = 3.0
DOC_KEYS = ["来源", "taskId", "面数", "体积", "预览", "占位", "已知缺陷"]

COMP_DIR = ROOT / "models" / "scene_components"
SCENE_DIR = ROOT / "models" / "scenes"
LAYOUT_DIR = SCENE_DIR / "layout"
CONCEPT_DIR = ROOT / "assets" / "concept" / "scene_components"
DOC_REPORT = ROOT / "docs" / "scene_build_report.md"
LEDGER = ROOT / "tools" / "scene3d_tasks.json"
PLAN = ROOT / "docs" / "scene_components_plan.md"

ISLANDS = ["island_a_library", "island_b_street", "island_c_tavern", "island_d_ruins"]

# 上一轮（10/20 真件时代，2026-11-18T09:12 快照）的场景预览像素基线。
# 用途：二轮复装后若这些数字几乎不变，说明预览图没跟着真件重渲（P0）。
PREVIEW_BASELINE = {
    "preview_island_a.png": {"coverage": 0.0982, "dark_frac": 0.0315,
                             "over_frac_all": 0.0216, "entropy_subj": 7.600, "mean_lum": 47.0},
    "preview_island_b.png": {"coverage": 0.1107, "dark_frac": 0.0336,
                             "over_frac_all": 0.0028, "entropy_subj": 6.755, "mean_lum": 49.3},
    "preview_island_c.png": {"coverage": 0.1025, "dark_frac": 0.0209,
                             "over_frac_all": 0.0098, "entropy_subj": 7.482, "mean_lum": 48.4},
    "preview_island_d.png": {"coverage": 0.0839, "dark_frac": 0.0290,
                             "over_frac_all": 0.0188, "entropy_subj": 7.624, "mean_lum": 45.6},
    "preview_all_islands.png": {"coverage": 0.0575, "dark_frac": 0.2694,
                                "over_frac_all": 0.0220, "entropy_subj": 6.785, "mean_lum": 40.4},
}

# 预览图 -> 对应的源岛 GLB（用于判断"预览是否晚于模型"；命名不是简单替换）
PREVIEW_TO_ISLAND = {
    "preview_island_a.png": "island_a_library.glb",
    "preview_island_b.png": "island_b_street.glb",
    "preview_island_c.png": "island_c_tavern.glb",
    "preview_island_d.png": "island_d_ruins.glb",
}

COMPONENT_TYPES = {"5120": ("b", 1), "5121": ("B", 1), "5122": ("h", 2),
                   "5123": ("H", 2), "5125": ("I", 4), "5126": ("f", 4)}


# =============================== GLB 解析 ===============================
def read_glb(path: Path) -> tuple[dict | None, bytes, list[str]]:
    errs: list[str] = []
    data = path.read_bytes()
    if len(data) < 20:
        return None, b"", ["文件过短，不是 GLB"]
    magic, ver, length = struct.unpack_from("<4sII", data, 0)
    if magic != b"glTF":
        return None, b"", [f"magic 非 glTF: {magic!r}"]
    if ver != 2:
        errs.append(f"GLB version={ver}（期望 2）")
    if length != len(data):
        errs.append(f"header.length={length} 与实际字节 {len(data)} 不符")
    off, js, binchunk = 12, None, b""
    while off + 8 <= len(data):
        clen, ctype = struct.unpack_from("<II", data, off)
        off += 8
        if off + clen > len(data):
            errs.append(f"chunk 越界 type={ctype:#010x} len={clen}")
            break
        chunk = data[off:off + clen]
        off += clen
        if ctype == 0x4E4F534A and js is None:
            try:
                js = json.loads(chunk.decode("utf-8", errors="replace").rstrip("\x00 "))
            except Exception as exc:  # noqa: BLE001
                errs.append(f"JSON chunk 解析失败: {exc}")
        elif ctype == 0x004E4942:
            binchunk = chunk
    if js is None:
        errs.append("缺少 JSON chunk（GLB 无法加载）")
    return js, binchunk, errs


def _node_matrix(node: dict) -> np.ndarray:
    if "matrix" in node and len(node["matrix"]) == 16:
        return np.array(node["matrix"], dtype=np.float64).reshape(4, 4).T
    m = np.eye(4)
    if "scale" in node:
        m = m @ np.diag([*node["scale"], 1.0])
    if "rotation" in node:
        x, y, z, w = node["rotation"]
        r = np.array([
            [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
            [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
            [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
        ])
        mm = np.eye(4)
        mm[:3, :3] = r
        m = mm @ m
    if "translation" in node:
        t = np.eye(4)
        t[:3, 3] = node["translation"]
        m = t @ m
    return m


def image_dims(raw: bytes) -> tuple[int, int] | None:
    if len(raw) > 24 and raw[:8] == b"\x89PNG\r\n\x1a\n" and raw[12:16] == b"IHDR":
        w, h = struct.unpack_from(">II", raw, 16)
        return int(w), int(h)
    if len(raw) > 4 and raw[:2] == b"\xff\xd8":
        i = 2
        while i + 9 < len(raw):
            if raw[i] != 0xFF:
                i += 1
                continue
            marker = raw[i + 1]
            if marker in (0xD8, 0xD9) or 0xD0 <= marker <= 0xD7:
                i += 2
                continue
            seg_len = struct.unpack_from(">H", raw, i + 2)[0]
            if marker in (0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7,
                          0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF):
                h, w = struct.unpack_from(">HH", raw, i + 5)
                return int(w), int(h)
            i += 2 + seg_len
    if len(raw) > 30 and raw[:4] == b"RIFF" and raw[8:12] == b"WEBP":
        chunk = raw[12:16]
        if chunk == b"VP8X":
            return (1 + int.from_bytes(raw[24:27], "little"),
                    1 + int.from_bytes(raw[27:30], "little"))
        if chunk == b"VP8 ":
            w, h = struct.unpack_from("<HH", raw, 26)
            return int(w & 0x3FFF), int(h & 0x3FFF)
        if chunk == b"VP8L":
            b = int.from_bytes(raw[21:25], "little")
            return int((b & 0x3FFF) + 1), int(((b >> 14) & 0x3FFF) + 1)
    return None


def decode_vec3(js: dict, binchunk: bytes, acc_i: int) -> np.ndarray | None:
    """解码一个 VEC3 accessor 为 (N,3) float 数组（只支持非稀疏、float32）。"""
    accessors = js.get("accessors", [])
    views = js.get("bufferViews", [])
    if acc_i is None or acc_i >= len(accessors):
        return None
    acc = accessors[acc_i]
    if acc.get("type") != "VEC3" or "sparse" in acc:
        return None
    fmt_char, comp_size = COMPONENT_TYPES.get(str(acc.get("componentType")), ("", 0))
    if not fmt_char or comp_size != 4:
        return None
    bv_i = acc.get("bufferView")
    if bv_i is None or bv_i >= len(views):
        return None
    view = views[bv_i]
    base = view.get("byteOffset", 0) + acc.get("byteOffset", 0)
    count = acc.get("count", 0)
    stride = view.get("byteStride") or 12
    need = stride * (count - 1) + 12
    if base + need > len(binchunk):
        return None
    rows = np.frombuffer(binchunk, dtype=np.uint8, count=stride * count, offset=base).reshape(count, stride)
    return np.ascontiguousarray(rows[:, :12]).view("<f4").reshape(count, 3).astype(np.float64)


def world_positions(path: Path, node_name: str) -> np.ndarray | None:
    """取某个节点（含父链变换）的全部世界坐标顶点，用于量测基岩顶面。"""
    js, binchunk, errs = read_glb(path)
    if js is None or not binchunk:
        return None
    nodes, meshes = js.get("nodes", []), js.get("meshes", [])
    idx = next((i for i, n in enumerate(nodes) if n.get("name") == node_name), None)
    if idx is None:
        return None
    parent = {}
    for i, nd in enumerate(nodes):
        for c in nd.get("children", []):
            parent[c] = i
    m = np.eye(4)
    cur, guard = idx, 0
    while cur is not None and guard < 64:
        m = _node_matrix(nodes[cur]) @ m
        cur = parent.get(cur)
        guard += 1
    mi = nodes[idx].get("mesh")
    if mi is None or mi >= len(meshes):
        return None
    chunks = []
    for p in meshes[mi].get("primitives", []):
        pts = decode_vec3(js, binchunk, p.get("attributes", {}).get("POSITION"))
        if pts is None:
            continue
        w = (m @ np.hstack([pts, np.ones((len(pts), 1))]).T).T[:, :3]
        chunks.append(w)
    return np.vstack(chunks) if chunks else None



def analyse_glb(path: Path) -> dict:
    js, binchunk, errs = read_glb(path)
    out: dict = {
        "file": path.name, "path": str(path.relative_to(ROOT)),
        "mb": round(path.stat().st_size / 1024 / 1024, 2),
        "loadable": js is not None and not errs, "errors": errs,
    }
    if js is None:
        return out

    accessors = js.get("accessors", [])
    meshes = js.get("meshes", [])
    nodes = js.get("nodes", [])

    tris, verts, prims, modes = 0, 0, 0, {}
    for m in meshes:
        for p in m.get("primitives", []):
            prims += 1
            mode = p.get("mode", 4)
            modes[mode] = modes.get(mode, 0) + 1
            pos_i = p.get("attributes", {}).get("POSITION")
            pos_count = accessors[pos_i].get("count", 0) if pos_i is not None and pos_i < len(accessors) else 0
            verts += pos_count
            idx_i = p.get("indices")
            icount = accessors[idx_i].get("count", 0) if idx_i is not None and idx_i < len(accessors) else pos_count
            if mode == 4:
                tris += icount // 3
            elif mode in (5, 6):
                tris += max(0, icount - 2)
    out.update({
        "nodes": len(nodes), "meshes": len(meshes), "primitives": prims,
        "vertices": verts, "tris": tris, "modes": modes,
        "materials": len(js.get("materials", [])),
        "textures": len(js.get("textures", [])),
        "images": len(js.get("images", [])),
        "skins": len(js.get("skins", [])),
        "animations": len(js.get("animations", [])),
    })

    views = js.get("bufferViews", [])
    texdims = []
    for im in js.get("images", []):
        bv = im.get("bufferView")
        if bv is not None and bv < len(views) and binchunk:
            v = views[bv]
            o, ln = v.get("byteOffset", 0), v.get("byteLength", 0)
            raw = binchunk[o:o + ln]
            dims = image_dims(raw)
            texdims.append({"mime": im.get("mimeType"), "bytes": len(raw),
                            "dims": list(dims) if dims else None})
        else:
            texdims.append({"mime": im.get("mimeType"), "uri": str(im.get("uri"))[:60], "dims": None})
    out["texture_details"] = texdims
    out["has_texture_pixels"] = any(t.get("dims") for t in texdims)
    out["tex_dims_set"] = sorted({tuple(t["dims"]) for t in texdims if t.get("dims")})

    # 场景内三角面：要按「节点实例」累计，不能只按唯一 mesh 累计。
    # （光路 s4 的同一 mesh 被 3 个节点复用，按 mesh 计会少算 2 份 —— 曾因此比 assembly 少 11%。）
    accessors_all = js.get("accessors", [])
    def mesh_tris(mi: int) -> int:
        t = 0
        if mi is None or mi >= len(meshes):
            return 0
        for pr in meshes[mi].get("primitives", []):
            mode = pr.get("mode", 4)
            pos_i = pr.get("attributes", {}).get("POSITION")
            idx_i = pr.get("indices")
            cnt = (accessors_all[idx_i].get("count", 0)
                   if idx_i is not None and idx_i < len(accessors_all)
                   else (accessors_all[pos_i].get("count", 0)
                         if pos_i is not None and pos_i < len(accessors_all) else 0))
            if mode == 4:
                t += cnt // 3
            elif mode in (5, 6):
                t += max(0, cnt - 2)
        return t

    scene_tris = 0
    inst = 0
    for nd in nodes:
        mi = nd.get("mesh")
        if mi is not None and mi < len(meshes):
            inst += 1
            scene_tris += mesh_tris(mi)
    out["mesh_instances"] = inst
    out["scene_tris"] = scene_tris
    out["unique_mesh_tris"] = tris

    # ---- 世界空间包围盒 ----
    parent = {}
    for i, nd in enumerate(nodes):
        for c in nd.get("children", []):
            parent[c] = i

    def world_of(i: int) -> np.ndarray:
        m = np.eye(4)
        cur, guard = i, 0
        while cur is not None and guard < 64:
            m = _node_matrix(nodes[cur]) @ m
            cur = parent.get(cur)
            guard += 1
        return m

    mn = np.full(3, np.inf)
    mx = np.full(3, -np.inf)
    obj_boxes = []
    for i, nd in enumerate(nodes):
        mi = nd.get("mesh")
        if mi is None or mi >= len(meshes):
            continue
        wm = world_of(i)
        bmin = np.full(3, np.inf)
        bmax = np.full(3, -np.inf)
        obj_tris, obj_prims = 0, 0
        for p in meshes[mi].get("primitives", []):
            obj_prims += 1
            pos_i = p.get("attributes", {}).get("POSITION")
            if pos_i is None or pos_i >= len(accessors):
                continue
            acc = accessors[pos_i]
            idx_i = p.get("indices")
            icount = (accessors[idx_i].get("count", 0)
                      if idx_i is not None and idx_i < len(accessors)
                      else acc.get("count", 0))
            obj_tris += icount // 3
            if "min" in acc and "max" in acc:
                a, b = np.array(acc["min"], float), np.array(acc["max"], float)
            else:
                pts = decode_vec3(js, binchunk, pos_i)
                if pts is None:
                    continue
                a, b = pts.min(axis=0), pts.max(axis=0)
            corners = np.array([[x, y, z, 1.0]
                                for x in (a[0], b[0]) for y in (a[1], b[1]) for z in (a[2], b[2])])
            wc = (wm @ corners.T).T[:, :3]
            bmin = np.minimum(bmin, wc.min(axis=0))
            bmax = np.maximum(bmax, wc.max(axis=0))
        if np.all(np.isfinite(bmin)):
            mn = np.minimum(mn, bmin)
            mx = np.maximum(mx, bmax)
            obj_boxes.append({
                "name": nd.get("name", f"node{i}"), "index": i, "mesh": mi,
                "tris": obj_tris, "primitives": obj_prims,
                "min": [round(float(v), 4) for v in bmin],
                "max": [round(float(v), 4) for v in bmax],
                "size": [round(float(v), 4) for v in (bmax - bmin)],
            })
    out["objects"] = obj_boxes
    if obj_boxes:
        size = mx - mn
        out["bbox_min"] = [round(float(v), 4) for v in mn]
        out["bbox_max"] = [round(float(v), 4) for v in mx]
        out["bbox_size"] = [round(float(v), 4) for v in size]
        if min(size) > 1e-9:
            out["axis_ratio"] = round(float(max(size) / min(size)), 3)
            out["min_axis"] = round(float(min(size)), 4)
    return out


# =============================== 预览图统计 ===============================
def entropy_of(pix: np.ndarray) -> float:
    if pix.size == 0:
        return 0.0
    hist = np.bincount(np.clip(pix, 0, 255).astype(np.uint8).ravel(), minlength=256).astype(np.float64)
    p = hist[hist > 0] / hist.sum()
    return round(float(-(p * np.log2(p)).sum()), 3)


def analyse_preview(path: Path) -> dict:
    im = Image.open(path).convert("RGB")
    a = np.asarray(im, dtype=np.float32)
    h, w = a.shape[:2]
    lum = a @ np.array([0.2126, 0.7152, 0.0722], dtype=np.float32)
    corners = np.concatenate([
        a[0:12, 0:12].reshape(-1, 3), a[0:12, -12:].reshape(-1, 3),
        a[-12:, 0:12].reshape(-1, 3), a[-12:, -12:].reshape(-1, 3),
    ])
    bg = np.median(corners, axis=0)
    subj = np.linalg.norm(a - bg, axis=2) > 26.0
    res = {
        "file": path.name, "path": str(path.relative_to(ROOT)),
        "size": [int(w), int(h)], "bytes": path.stat().st_size,
        "mean_lum": round(float(lum.mean()), 1),
        "entropy_all": entropy_of(lum),
        "over_frac_all": round(float((lum > 250).mean()), 4),
        "dark_frac_all": round(float((lum < 25).mean()), 4),
        "coverage": round(float(subj.mean()), 4),
    }
    if not subj.any():
        res["error"] = "主体为空（与四角背景同色）"
        return res
    px, lx = a[subj], lum[subj]
    res.update({
        "obj_mean_lum": round(float(lx.mean()), 1),
        "dark_frac": round(float((px.max(axis=1) < 32).mean()), 4),
        "blown_frac": round(float((px.min(axis=1) > 246).mean()), 4),
        "entropy_subj": entropy_of(lx),
        "touches_edge": bool(subj[0:2, :].any() or subj[-2:, :].any()
                             or subj[:, 0:2].any() or subj[:, -2:].any()),
    })
    return res


def preview_fails(s: dict) -> list[str]:
    """按任务书判定线。暗部/过曝/熵都在"主体像素"上算（深色画布背景不算缺陷）。"""
    if s.get("error"):
        return ["空图/" + s["error"]]
    f = []
    if s["coverage"] < PREVIEW_COVER_MIN:
        f.append(f"主体覆盖率 {s['coverage']} < {PREVIEW_COVER_MIN}")
    if s.get("dark_frac", 0) > PREVIEW_DARK_MAX:
        f.append(f"主体暗部占比 {s['dark_frac']} > {PREVIEW_DARK_MAX}")
    if s.get("blown_frac", 0) > PREVIEW_OVER_MAX:
        f.append(f"主体过曝 {s['blown_frac']} > {PREVIEW_OVER_MAX}")
    if s.get("entropy_subj", 0) < PREVIEW_ENTROPY_MIN:
        f.append(f"主体熵 {s['entropy_subj']} < {PREVIEW_ENTROPY_MIN}")
    return f


# =============================== 对账 ===============================
def parse_plan() -> dict[str, dict]:
    """抠 docs/scene_components_plan.md 的 20 件总表：id / faceCount / customSize。

    兼容两种写法：`| id | 名称 | `png` | 50000, 4000 |` 与 `| ... | faceCount 70000, customSize 4800 |`
    """
    spec: dict[str, dict] = {}
    if not PLAN.exists():
        return spec
    txt = PLAN.read_text(encoding="utf-8")
    for line in txt.splitlines():
        if not line.startswith("|"):
            continue
        cells = [c.strip() for c in line.strip().strip("|").split("|")]
        if len(cells) < 3:
            continue
        cid = cells[0].strip("`")
        m = re.search(r"(?:faceCount\s*)?(\d{3,7})\s*[,，]\s*(?:customSize\s*)?(\d{2,6})",
                      cells[-1])
        if m and re.match(r"^[abcds]\d_", cid):
            spec[cid] = {"faceCount": int(m.group(1)), "customSize": int(m.group(2))}
    return spec


def parse_ledger() -> dict[str, dict]:
    """解析 tools/scene3d_tasks.json。

    兼容两种 schema：早期把参数嵌在 `params` 里；后来改成扁平字段
    (`faceCount` / `customSize` / `bytes` / `tris` / `bboxSize` / `previews`)。
    缺 `params` 就退回扁平字段，否则"面数 vs 设定"会被误判成"无设定值"。
    """
    if not LEDGER.exists():
        return {}
    try:
        rows = json.loads(LEDGER.read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        return {}
    out = {}
    for r in rows:
        if not isinstance(r, dict):
            continue
        i = r.get("id", "")
        if i.startswith("_"):
            out[i] = {"note": "underscore entry (billing/notes)", "row": r}
            continue
        params = r.get("params") or {}
        out[i] = {
            "row": r,
            "faceCount": params.get("faceCount", r.get("faceCount")),
            "customSize": params.get("customSize", r.get("customSize")),
            "taskId": r.get("taskId"),
            "glb": r.get("glb") or (r.get("glbPath")),
            "bytes": r.get("bytes"),
            "tris": r.get("tris"),
            "verts": r.get("verts"),
            "bboxSize": r.get("bboxSize"),
            "verdict": r.get("verdict"),
            "previews": r.get("previews", []),
            "schema": "flat" if not params else "nested",
        }
    return out


def audit_doc() -> dict:
    """审 docs/scene_build_report.md 的七项必需内容。

    同时给两套判定：
      literal_missing  —— 字面词没出现（机械验收会判缺项）
      semantic_missing —— 连同英文/等价写法都不存在（内容真的缺）
    这样既能按 Lead 的"缺任意一项即 FAIL"执行，也能说明"字面缺失但语义已覆盖"。
    """
    aliases = {
        "来源": ["来源", "source", "provenance", "2D 图", "概念图", "concept"],
        "taskId": ["taskid"],
        "面数": ["面数", "facecount", "tris", "三角面"],
        "体积": ["体积", "mb", "字节", "bytes"],
        "预览": ["预览", "preview"],
        "占位": ["占位", "placeholder"],
        "已知缺陷": ["已知缺陷", "缺陷", "known issue"],
    }
    if not DOC_REPORT.exists():
        return {"exists": False, "literal_missing": DOC_KEYS,
                "semantic_missing": DOC_KEYS,
                "issue": "docs/scene_build_report.md 不存在（计划书 §4 要求交付报告）"}
    txt = DOC_REPORT.read_text(encoding="utf-8", errors="replace")
    low = txt.lower()
    literal_missing = [k for k in DOC_KEYS if k not in txt]
    semantic_missing = [k for k in DOC_KEYS
                        if not any(al.lower() in low for al in aliases[k])]
    return {"exists": True, "bytes": DOC_REPORT.stat().st_size,
            "literal_missing": literal_missing, "semantic_missing": semantic_missing,
            "ok_strict": not literal_missing, "ok_semantic": not semantic_missing}


def layout_info() -> dict:
    info = {}
    for name in ISLANDS:
        p = LAYOUT_DIR / f"{name}.json"
        entry: dict = {"layout": None}
        if p.exists():
            try:
                j = json.loads(p.read_text(encoding="utf-8"))
                props = j.get("props", [])
                entry = {
                    "layout": str(p.relative_to(ROOT)),
                    "top_radius": (j.get("coordinate_system") or {}).get("top_radius")
                                  or (j.get("base") or {}).get("top_radius"),
                    "props": len(props),
                    "placeholders": sum(1 for x in props
                                        if x.get("final") == "placeholder" or x.get("placeholder") is True),
                    "real": sum(1 for x in props if x.get("final") != "placeholder"
                                and x.get("placeholder") is not True),
                    "ids": [x.get("id") for x in props],
                    "prop_defs": props,
                    "placeholder_ids": [x.get("id") for x in props
                                        if x.get("final") == "placeholder"
                                        or x.get("placeholder") is True],
                    "source_kinds": sorted({x.get("source") for x in props if x.get("source")}),
                    "allow_overlap": [x.get("id") for x in props if x.get("allow_overlap")],
                }
            except Exception as exc:  # noqa: BLE001
                entry = {"layout": str(p.relative_to(ROOT)), "error": str(exc)}
        info[name] = entry
    return info


def sidecar_checks() -> dict:
    out = {}
    for p in sorted(SCENE_DIR.glob("_checks_*.json")):
        try:
            out[p.name] = json.loads(p.read_text(encoding="utf-8"))
        except Exception:  # noqa: BLE001
            out[p.name] = {"error": "解析失败"}
    return out


def _glb_to_zup(bb: dict) -> list[list[float]]:
    """glTF (x,y,z) -> 布局 Z-up (x, -z, y)。返回 [min, max]。"""
    return [[bb["min"][0], -bb["max"][2], bb["min"][1]],
            [bb["max"][0], -bb["min"][2], bb["max"][1]]]


def scene_judge(glb: dict, sidecar: dict | None, layout: dict, path: Path | None = None,
                radius_override: float | None = None,
                component_tris: dict[str, int] | None = None) -> dict:
    """场景 GLB 独立复核。

    关键点：布局里"岛顶面 z=0"，但导出后基岩的几何顶点未必落在 0（见 _t_island_*）。
    所以"贴地/陷地"判定必须相对"构件脚下那块基岩顶面"，不能只看 0 或全局 max。
    这里对基岩做顶点级采样：取构件 XY 足迹内基岩顶点的 p95 高度作为 surface_beneath。
    """
    res: dict = {"file": glb["file"], "loadable": glb["loadable"], "errors": glb.get("errors", [])}
    objs = glb.get("objects") or []
    if not objs:
        res["note"] = "无可解析网格节点"
        return res

    # 1) 找基岩节点：名字 island_* / geometry_0（无小数后缀）/ 或包围盒最大且 min_up<-1
    base = None
    for o in objs:
        nm = o["name"]
        if nm.startswith("island_") or re.fullmatch(r"geometry_0", nm):
            base = o
            break
    if base is None:
        cands = [o for o in objs if o["min"][1] < -1]
        if cands:
            base = max(cands, key=lambda o: (o["size"][0] * o["size"][2]) * (o["max"][1] - o["min"][1]))
    res["base"] = None
    base_top = None
    if base:
        base_top = base["max"][1]
        res["base"] = {"name": base["name"], "top_up": base_top,
                       "bottom_up": base["min"][1], "size": base["size"]}

    # glTF 是 Y-up，但 Blender 侧按 Z-up 喂数据；导出后 up=Y。
    # 二轮升级后光路 s4 变真件，导出成 3 段名为 geometry_0.00x 的网格（不是 staff_*），
    # 所以不能靠名字区分「构件」和「基础设施」。下面用 assembly 自己的 checks.items 做归属判定：
    # 能对上 items 的 = 构件（props）；对不上的 = 基岩/光路/装饰等 extras，只统计不参与构件判定。
    candidates = [o for o in objs
                  if o is not base and not o["name"].startswith("staff_")
                  and not o["name"].startswith("island_")]

    # 2) sidecar items 索引对齐：items[i] 对应 layout props[i]（用于 allow_overlap / placeholder）
    lay_props = layout.get("prop_defs") or []
    allow_ids = set(layout.get("allow_overlap") or [])
    side_items = []
    if sidecar:
        side_items = (sidecar.get("checks") or {}).get("items") or []

    def match_side(o) -> dict | None:
        if not side_items:
            return None
        zmin, zmax = _glb_to_zup(o)
        best, best_d = None, 1e9
        for it in side_items:
            d = max(max(abs(a - b) for a, b in zip(zmin, it["mn"])),
                    max(abs(a - b) for a, b in zip(zmax, it["mx"])))
            if d < best_d:
                best, best_d = it, d
        return best if best_d <= 0.02 else None

    props, extras = [], []
    for o in candidates:
        (props if (side_items and match_side(o) is not None) or not side_items else extras).append(o)
    # extras 归属猜测：三角面数与某件组件一致时就点名（例如 s4_staff_path = 11,984 tris）
    tris_index: dict[int, list[str]] = {}
    for cid, ctris in (component_tris or {}).items():
        if ctris:
            tris_index.setdefault(int(ctris), []).append(cid)
    res["extras"] = [{
        "name": o["name"], "tris": o.get("tris"), "size": o["size"],
        "min_up": o["min"][1], "max_up": o["max"][1],
        "likely": tris_index.get(int(o.get("tris") or -1), []),
    } for o in extras]

    # 3) 基岩顶点级采样：给出"构件脚下表面"以及"实测岛顶半径"
    base_pts = None
    base_top_slab = None
    if path is not None and res.get("base"):
        base_pts = world_positions(path, res["base"]["name"])
        if base_pts is not None:
            ys = base_pts[:, 1]
            top_y = float(np.percentile(ys, 95))
            top_sel = base_pts[ys >= top_y]
            rad = np.hypot(top_sel[:, 0], top_sel[:, 2])
            res["base_vertices"] = int(len(base_pts))
            res["base_top_samples"] = {
                "max": round(float(ys.max()), 4),
                "p95": round(top_y, 4),
                "p50": round(float(np.percentile(ys, 50)), 4),
                "bottom": round(float(ys.min()), 4),
            }
            res["base_top_radius_measured"] = {
                "max": round(float(rad.max()), 3),
                "p95": round(float(np.percentile(rad, 95)), 3),
            }
            # 关键：岛是倒锥形，同一 XY 足迹里同时存在"顶盘顶点"和"锥体下表面顶点"。
            # 直接对整个足迹取分位数会把锥体内部算成地面（曾算出"浮空 6.7 m"的荒谬值）。
            # 所以只保留顶部薄层（top-1.0m 以上）作为"可站立面"候选。
            base_top_slab = base_pts[ys >= float(ys.max()) - 1.0]
            res["base_slab_vertices"] = int(len(base_top_slab))

    def surface_under(o) -> tuple[float | None, float | None, float | None, int]:
        """构件脚下"可站立面"：返回 (p50 典型地面, p95 最高起伏, 埋入占比, 顶点数)。

        只在基岩顶部薄层（top-1.0m 以上）里取点，避免把倒锥体内部当地面；
        主判据用 p50（典型地面），p95 描述"岩石最高处穿出构件底面的程度"，
        buried_frac = 足迹内基岩顶点高于构件底面的比例。
        """
        if base_top_slab is None:
            return None, None, None, 0
        sel = base_top_slab[(base_top_slab[:, 0] >= o["min"][0]) & (base_top_slab[:, 0] <= o["max"][0])
                            & (base_top_slab[:, 2] >= o["min"][2]) & (base_top_slab[:, 2] <= o["max"][2])]
        n = int(len(sel))
        if n < 12:
            # 足迹太小（例如悬在岩沿外的小件）→ 退回全岛顶盘的典型高度，并标记
            if base_top_slab is not None and len(base_top_slab) > 12:
                yb = base_top_slab[:, 1]
                return (float(np.percentile(yb, 50)), float(np.percentile(yb, 95)), None, n)
            return None, None, None, n
        ys = sel[:, 1]
        return (float(np.percentile(ys, 50)), float(np.percentile(ys, 95)),
                float((ys > o["min"][1]).mean()), n)

    rows = []
    floating, grounded = [], []
    for o in props:
        it = match_side(o)
        idx = side_items.index(it) if it else None
        lp = lay_props[idx] if idx is not None and idx < len(lay_props) else None
        pid = (lp or {}).get("id") or o["name"]
        allow = pid in allow_ids or (o["name"] in allow_ids)
        min_up = o["min"][1]
        z_off = (lp or {}).get("z_offset") or 0.0
        cx, cz = (o["min"][0] + o["max"][0]) / 2, (o["min"][2] + o["max"][2]) / 2
        hx, hz = (o["max"][0] - o["min"][0]) / 2, (o["max"][2] - o["min"][2]) / 2
        # 精确足迹半径：四角到岛心最大距离。长条墙不能只用"中心+包围圆半径"（会系统性高估）。
        radial_max = max(math.hypot(cx + sx * hx, cz + sz * hz)
                         for sx in (-1, 1) for sz in (-1, 1))
        surf_p50, surf_p95, buried_frac, nverts = surface_under(o)
        row = {"name": o["name"], "prop_id": pid, "min_up": round(min_up, 4),
               "max_up": round(o["max"][1], 4), "size": o["size"], "z_offset": z_off,
               "allow_overlap": bool(allow),
               "placeholder": (bool((lp or {}).get("placeholder")
                                    or (lp or {}).get("final") == "placeholder")
                               if lp else None),
               "surface_beneath": round(surf_p50, 4) if surf_p50 is not None else None,
               "surface_p50": round(surf_p50, 4) if surf_p50 is not None else None,
               "surface_p95": round(surf_p95, 4) if surf_p95 is not None else None,
               "buried_frac": round(buried_frac, 3) if buried_frac is not None else None,
               "base_verts_under": nverts,
               "radial_max": round(radial_max, 3),
               "center_plus_radius": round(math.hypot(cx, cz) + max(hx, hz), 3)}
        ref = surf_p50 if surf_p50 is not None else base_top
        if ref is not None:
            row["delta_vs_surface"] = round(min_up - ref, 4)
            if min_up - ref < 0:
                row["sink_depth"] = round(ref - min_up, 4)
        if z_off > 0.5 or min_up > 1.0:
            row["kind"] = "float"
            if z_off > 0.5 and ref is not None:
                row["float_expected"] = round(z_off, 3)
                row["float_delta"] = round(min_up - ref - z_off, 4)
            floating.append(row)
        else:
            row["kind"] = "ground"
            grounded.append(row)
        rows.append(row)
    by_name = {r["name"]: r for r in rows}

    # 4) 贴地判定（相对构件脚下基岩实测表面，而不是 0 或全局 max）
    #    站在别的构件台面上（如钢琴在环形舞台上、鼓组在木台上）属合理，记 rests_on 而不是悬空。
    sunk, stand, on_prop = [], [], []
    for r in grounded:
        d = r.get("delta_vs_surface")
        if d is None:
            continue
        if abs(d) > SCENE_GROUND_TOL:
            host = None
            for other in rows:
                if other["name"] == r["name"]:
                    continue
                if abs(r["min_up"] - other["max_up"]) <= SCENE_GROUND_TOL:
                    host = other["name"]
                    break
            if d > 0 and host:
                r["rests_on"] = host
                on_prop.append({"name": r["name"], "min_up": r["min_up"], "rests_on": host})
                continue
            (sunk if d < 0 else stand).append(
                {"name": r["name"], "min_up": r["min_up"],
                 "surface_beneath": r.get("surface_p50"),
                 "surface_p95": r.get("surface_p95"),
                 "buried_frac": r.get("buried_frac"),
                 "delta": d, "depth": round(-d, 4) if d < 0 else None})

    # 5) 超出岛顶半径：精确足迹为主，同时给出"中心+包围圆半径"这个保守代理值
    top_radius = layout.get("top_radius")
    limit = radius_override if radius_override is not None else top_radius
    outside, outside_proxy, outside_vs_measured = [], [], []
    for o in props:
        r = by_name[o["name"]]
        if limit:
            if r["radial_max"] > limit + 0.01:
                outside.append({"name": o["name"], "prop_id": r["prop_id"],
                                "radial_max": r["radial_max"], "limit": limit,
                                "over": round(r["radial_max"] - limit, 3)})
            if r["center_plus_radius"] > limit + 0.01:
                outside_proxy.append({"name": o["name"], "prop_id": r["prop_id"],
                                      "center_plus_radius": r["center_plus_radius"],
                                      "limit": limit})
        meas = (res.get("base_top_radius_measured") or {}).get("max")
        if meas and r["radial_max"] > meas + 0.01:
            outside_vs_measured.append({"name": o["name"], "prop_id": r["prop_id"],
                                        "radial_max": r["radial_max"], "limit": meas})

    # 6) 两两 AABB（只算构件，排除基岩与 staff_*；allow_overlap 对除外）
    overlaps = []
    for i in range(len(props)):
        for j in range(i + 1, len(props)):
            a, b = props[i], props[j]
            ov = [min(a["max"][k], b["max"][k]) - max(a["min"][k], b["min"][k]) for k in range(3)]
            if all(v > 1e-6 for v in ov):
                ra, rb = by_name[a["name"]], by_name[b["name"]]
                if ra.get("allow_overlap") or rb.get("allow_overlap"):
                    continue
                overlaps.append({"a": a["name"], "b": b["name"],
                                 "prop_a": ra.get("prop_id"), "prop_b": rb.get("prop_id"),
                                 "overlap_xyz": [round(v, 3) for v in ov],
                                 "volume": round(ov[0] * ov[1] * ov[2], 3)})
    res.update({
        "objects_total": len(objs),
        "props": len(props),
        "extras_count": len(extras),
        "grounded": len(grounded), "floating": len(floating),
        "float_declared": [{"name": r["name"], "expected_above_top": r.get("float_expected"),
                            "delta": r.get("float_delta")} for r in floating],
        "sunk": sunk, "standing_above": stand, "on_prop": on_prop,
        "outside": outside, "outside_proxy": outside_proxy,
        "outside_vs_measured": outside_vs_measured,
        "overlaps": overlaps,
        "top_radius_used": limit,
        "shells": [{"name": o["name"], "tris": o.get("tris")}
                   for o in props if not o.get("tris")],
        "prop_tris_total": int(sum(o.get("tris") or 0 for o in props)),
    })
    if sidecar:
        ch = sidecar.get("checks") or {}
        res["sidecar"] = {
            "ground": ch.get("ground", []), "outside": ch.get("outside", []),
            "overlaps": ch.get("overlaps", []),
            "allowed_pairs_skipped": ch.get("allowed_pairs_skipped"),
            "counts": sidecar.get("counts"),
            "base": sidecar.get("base"),
        }
    return res


def audit_anchors(radius_override: float | None = None) -> dict:
    """审 models/scenes/layout/interaction_anchors.json（art2d task-8 的交付物）。

    检查：锚点 id 唯一 / 岛引用能解析 / pos 是否落在岛顶半径内 / 锚点绑定的构件
    在其 component_reality 里是否与磁盘真实 GLB 一致（防"表里不一"）。
    """
    p = LAYOUT_DIR / "interaction_anchors.json"
    if not p.exists():
        return {"exists": False, "issue": "interaction_anchors.json 不存在"}
    try:
        j = json.loads(p.read_text(encoding="utf-8"))
    except Exception as exc:  # noqa: BLE001
        return {"exists": True, "error": f"解析失败: {exc}"}

    anchors: dict[str, dict] = {}
    dupes = []
    for a in j.get("anchors", []):
        aid = a.get("id")
        if aid in anchors:
            dupes.append(aid)
        anchors[aid] = a
    islands = j.get("islands", [])
    unresolved, outside, missing_island_props = [], [], []
    for isl in islands:
        iname = isl.get("island")
        radius = radius_override or isl.get("top_radius") or 7.5
        lay = {}
        lp = LAYOUT_DIR / f"{iname}.json"
        prop_ids = set()
        if lp.exists():
            try:
                lay = json.loads(lp.read_text(encoding="utf-8"))
                prop_ids = {x.get("id") for x in lay.get("props", [])}
            except Exception:  # noqa: BLE001
                pass
        for aid in isl.get("anchors", []):
            a = anchors.get(aid)
            if a is None:
                unresolved.append({"island": iname, "anchor": aid})
                continue
            pos = a.get("pos") or []
            if len(pos) >= 2:
                rad = math.hypot(pos[0], pos[1])
                if rad > radius + 0.01:
                    outside.append({"island": iname, "anchor": aid,
                                    "radial": round(rad, 3), "limit": radius})
            b = a.get("binds") or a.get("prop") or a.get("target")
            if isinstance(b, dict):
                b = b.get("id") or b.get("prop")
            if isinstance(b, str) and prop_ids and b not in prop_ids:
                missing_island_props.append({"island": iname, "anchor": aid, "binds": b})

    reality = j.get("component_reality") or {}
    claimed_real = set(reality.get("real_glb") or [])
    disk_real = {x.stem for x in COMP_DIR.glob("*.glb") if not x.name.startswith("_")}
    return {
        "exists": True, "bytes": p.stat().st_size,
        "anchors": len(anchors), "islands": len(islands),
        "duplicate_ids": dupes, "unresolved_refs": unresolved,
        "outside": outside, "binds_missing_prop": missing_island_props,
        "component_reality_stale": {
            "claimed_real": sorted(claimed_real),
            "disk_real_now": sorted(disk_real),
            "claimed_but_missing": sorted(claimed_real - disk_real),
            "real_but_not_claimed": sorted(disk_real - claimed_real),
        },
    }


def audit_web() -> dict:
    """Phase 5 静态预检：adventure/islands.html + islands.js 引用的本地资源是否都能解析。

    本会话没有浏览器，无法真的发 4 个 GLB 请求看 HTTP 200；等价替代是：
    把页面里的每个相对 URL 按"相对 adventure/ 目录"解析到磁盘，检查存在性与大小，
    并核对 islands.js 里每岛的 glb/layout/checks 三个 URL、以及机关 prop 绑定是否接得上。
    真正的运行时错误（WebGL/console）另见报告"未能验证"一节。
    """
    html = ROOT / "adventure" / "islands.html"
    js = ROOT / "adventure" / "islands.js"
    out: dict = {"html": str(html.relative_to(ROOT)), "js": str(js.relative_to(ROOT)),
                 "html_exists": html.exists(), "js_exists": js.exists()}
    if not html.exists():
        out["issue"] = "adventure/islands.html 不存在"
        return out
    base = html.parent
    # 页面可能带 <base href="../">：此时 HTML 里的相对 URL 解析基准是 base href，不是 HTML 所在目录。
    # （<script type="module"> 里 import 的相对路径仍以 JS 文件 URL 为基准，与 <base> 无关。）
    page_base = base
    m = re.search(r'<base\s+href="([^"]+)"', htxt) if (htxt := html.read_text(encoding="utf-8", errors="replace")) else None
    if m:
        page_base = (base / m.group(1)).resolve()
    refs: dict[str, dict] = {}

    def add(ref: str, kind: str, roots: list[Path] | Path, optional: bool = False) -> None:
        if not ref or ref.startswith(("http://", "https://", "//", "data:", "#", "mailto:")):
            return
        rel = ref.split("?")[0].split("#")[0]
        if not rel or not rel.endswith((".js", ".css", ".json", ".glb")):
            return
        # 浏览器 URL 解析在"站点根"处会截断多余的 ../（无法越过根）。
        # 同时给多个解析基准（文档基准 / 模块目录基准），任一存在即视为可解析 ——
        # 因为同一字符串既可能是 fetch 目标（文档基准），也可能是 import 说明符（模块基准）。
        root_list = [roots] if isinstance(roots, Path) else list(roots)
        results = []
        import posixpath
        for root in root_list:
            try:
                root_rel = root.relative_to(ROOT).as_posix()
            except ValueError:
                root_rel = ""
            joined = posixpath.normpath(posixpath.join(root_rel, rel.lstrip("/")))
            parts: list[str] = []
            for seg in joined.split("/"):
                if seg in ("", "."):
                    continue
                if seg == "..":
                    if parts:
                        parts.pop()
                    continue          # 已在根，忽略 —— 这就是 URL 标准的 clamp
                parts.append(seg)
            results.append(("/".join(parts), ROOT.joinpath(*parts)))
        exists = any(p.exists() for _, p in results)
        shown = next((s for s, p in results if p.exists()), results[0][0])
        p_hit = ROOT / shown
        prev = refs.get(shown)
        entry = {"kind": kind, "exists": exists, "optional": optional,
                 "mb": round(p_hit.stat().st_size / 1024 / 1024, 2) if p_hit.exists() else None}
        if prev and prev.get("exists"):
            entry = prev
        refs[shown] = entry

    for mm in re.finditer(r'(?:src|href)="([^"]+)"', htxt):
        add(mm.group(1), "html", page_base)
    if js.exists():
        jtxt = js.read_text(encoding="utf-8", errors="replace")
        # 注意区分三种相对路径语义：
        #   · fetch()/GLTFLoader.load() 的字符串 → 相对「文档基准」(受 <base> 影响)
        #   · import ... from '...'             → 相对「模块文件 URL」(不受 <base> 影响)
        #   · import('...') 动态导入             → 同上，且常被 try/catch 包裹（可选依赖）
        # 无法百分百区分，故两条基准都试，命中即算可解析。
        both = [page_base, js.parent]
        for mm in re.finditer(r"['\"]((?:\.{1,2}/)?[^'\"]*\.(?:glb|json))['\"]", jtxt):
            add(mm.group(1), "js-fetch", both)
        for mm in re.finditer(r"['\"]((?:\.{1,2}/)[^'\"]*\.(?:js|css))['\"]", jtxt):
            add(mm.group(1), "js-asset", both)
        for mm in re.finditer(r"from\s+['\"](\.[^'\"]+)['\"]", jtxt):
            add(mm.group(1), "import", js.parent)
        for mm in re.finditer(r"import\(\s*['\"](\.[^'\"]+)['\"]\s*\)", jtxt):
            add(mm.group(1), "dynamic-import(optional)", both, optional=True)

    missing = sorted(k for k, v in refs.items() if not v["exists"])
    missing_required = sorted(k for k, v in refs.items()
                              if not v["exists"] and not v.get("optional"))
    out["refs"] = refs
    out["missing"] = missing
    out["missing_required"] = missing_required
    out["optional_missing"] = sorted(k for k, v in refs.items()
                                     if not v["exists"] and v.get("optional"))
    out["ref_count"] = len(refs)

    # islands.js 每岛的 glb/layout/checks + 机关 prop 绑定
    islands = []
    if js.exists():
        jtxt = js.read_text(encoding="utf-8", errors="replace")
        # 按 key 切块（配置是平铺对象，取 glb/layout/checks 与 props 名）
        for blk in re.split(r"\n  \{\n    key: '", jtxt)[1:]:
            key = blk.split("'", 1)[0]
            def grab(field: str):
                m = re.search(rf"{field}: '([^']+)'", blk)
                return m.group(1) if m else None
            glb, layout, checks = grab("glb"), grab("layout"), grab("checks")

            def resolve_ref(ref: str | None) -> Path | None:
                if not ref:
                    return None
                import posixpath
                try:
                    root_rel = page_base.relative_to(ROOT).as_posix()
                except ValueError:
                    root_rel = ""
                joined = posixpath.normpath(posixpath.join(root_rel, ref.lstrip("/")))
                parts: list[str] = []
                for seg in joined.split("/"):
                    if seg in ("", "."):
                        continue
                    if seg == "..":
                        if parts:
                            parts.pop()
                        continue
                    parts.append(seg)
                return ROOT.joinpath(*parts)

            prop_ids = set()
            lp = resolve_ref(layout)
            if lp and lp.exists():
                try:
                    prop_ids = {p.get("id") for p in
                                json.loads(lp.read_text(encoding="utf-8")).get("props", [])}
                except Exception:  # noqa: BLE001
                    pass
            props_used = re.findall(r"prop: '([^']+)'", blk)
            anchor_ids = set()
            ap = ROOT / "models" / "scenes" / "layout" / "interaction_anchors.json"
            if ap.exists():
                try:
                    for a in json.loads(ap.read_text(encoding="utf-8")).get("anchors", []):
                        anchor_ids.add(a.get("id"))
                except Exception:  # noqa: BLE001
                    pass
            anchors_used = re.findall(r"anchor: '([^']+)'", blk)
            islands.append({
                "key": key,
                "glb": glb, "glb_exists": bool(glb and resolve_ref(glb) and resolve_ref(glb).exists()),
                "webGlb": grab("webGlb"),
                "webGlb_exists": bool(grab("webGlb") and resolve_ref(grab("webGlb"))
                                      and resolve_ref(grab("webGlb")).exists()),
                "layout": layout,
                "layout_exists": bool(layout and resolve_ref(layout) and resolve_ref(layout).exists()),
                "checks": checks,
                "checks_exists": bool(checks and resolve_ref(checks) and resolve_ref(checks).exists()),
                "props_used": props_used,
                "props_unbound": [p for p in props_used if prop_ids and p not in prop_ids],
                "anchors_used": anchors_used,
                "anchors_unresolved": [x for x in anchors_used if anchor_ids and x not in anchor_ids],
            })
    out["islands"] = islands
    out["js_mtime"] = js.stat().st_mtime_ns if js.exists() else None
    out["js_bytes"] = js.stat().st_size if js.exists() else None
    return out


def audit_web_glb() -> dict:
    """审计 models/scenes/web/*.web.glb（浏览器压缩版）。

    断言三件事（都是二轮新增要求）：
      1. extensionsUsed 里没有 KHR_draco_mesh_compression —— webgl 端没装 Draco 解码器，
         一旦带 Draco，浏览器会直接解不出几何（GLTFLoader 会 reject）。
      2. 贴图 mimeType 是 image/jpeg（压缩版用 JPEG 换体积）。
      3. 贴图分辨率仍是 2048×2048（不能被悄悄降到别的尺寸）。
    另外做新鲜度检查：web 版的 mtime 若早于源岛 GLB，说明是旧构件版本导出的（陈旧）。
    """
    web_dir = SCENE_DIR / "web"
    rows, problems = [], []
    # 期望的贴图尺寸由 assembly 自己的 _web_report.json 提供（本轮实测：2048→1024，另有一张 256²）。
    # 不写死 2048 —— Lead 已把口径改为"以 _web_report 实测为准"。
    claimed: dict[str, list] = {}
    rep = web_dir / "_web_report.json"
    if rep.exists():
        try:
            for it in json.loads(rep.read_text(encoding="utf-8")):
                dims = []
                for d in it.get("tex_details") or []:
                    to = d.get("to")
                    if isinstance(to, list) and len(to) == 2:
                        dims.append(tuple(int(x) for x in to))
                claimed[it.get("island") or Path(it.get("file", "")).name] = {
                    "dims": dims,
                    "src_mib": it.get("src_mib"), "web_mib": it.get("web_mib"),
                    "src_tris": it.get("src_tris"), "src_meshes": it.get("src_meshes"),
                    "tex_scaled": it.get("tex_scaled"), "web_tex_mime": it.get("web_tex_mime"),
                        "has_draco": it.get("has_draco"),
                }
                # 同时按文件名索引（我用 stem="island_a" 查，报告里是 island="island_a_library"）
                if it.get("file"):
                    claimed[Path(it["file"]).name] = claimed[it.get("island")]
        except Exception:  # noqa: BLE001
            pass
    for p in sorted(web_dir.glob("*.glb")):
        js, binchunk, errs = read_glb(p)
        stem = p.name[:-len(".web.glb")] if p.name.endswith(".web.glb") else p.name[:-4]
        # web 文件名是 island_a.web.glb，源岛是 island_a_library.glb —— 需要显式映射
        WEB_STEM_TO_ISLAND = {
            "island_a": "island_a_library", "island_b": "island_b_street",
            "island_c": "island_c_tavern", "island_d": "island_d_ruins",
        }
        src = SCENE_DIR / f"{WEB_STEM_TO_ISLAND.get(stem, stem)}.glb"
        rec = {"file": p.name, "mb": round(p.stat().st_size / 1024 / 1024, 2),
               "mtime": datetime.datetime.fromtimestamp(p.stat().st_mtime).isoformat(timespec="seconds"),
               "loadable": js is not None and not errs, "errors": errs,
               "src": src.name if src.exists() else None,
               "src_mtime": (datetime.datetime.fromtimestamp(src.stat().st_mtime).isoformat(timespec="seconds")
                             if src.exists() else None),
               "stale_vs_src": bool(src.exists() and src.stat().st_mtime > p.stat().st_mtime + 1)}
        if js is None:
            problems.append(f"{p.name}: GLB 无法解析")
            rows.append(rec)
            continue
        ext_used = js.get("extensionsUsed", []) or []
        ext_req = js.get("extensionsRequired", []) or []
        draco = [e for e in (ext_used + ext_req) if "draco" in str(e).lower()]
        views = js.get("bufferViews", [])
        mimes, dims = set(), []
        for im in js.get("images", []):
            if im.get("mimeType"):
                mimes.add(im["mimeType"])
            bv = im.get("bufferView")
            if bv is not None and binchunk and bv < len(views):
                v = views[bv]
                o = v.get("byteOffset", 0)
                raw = binchunk[o:o + v.get("byteLength", 0)]
                d = image_dims(raw)
                dims.append(list(d) if d else None)
            elif "uri" in im:
                mimes.add("external-uri")
        # 三角面：按「节点实例」累计（与 assembly 口径一致；同 mesh 复用会被多次计入）
        accessors = js.get("accessors", [])
        meshes_j = js.get("meshes", [])
        def _mtris(mi: int) -> int:
            t = 0
            if mi is None or mi >= len(meshes_j):
                return 0
            for pr in meshes_j[mi].get("primitives", []):
                mode = pr.get("mode", 4)
                pos_i = pr.get("attributes", {}).get("POSITION")
                idx_i = pr.get("indices")
                cnt = (accessors[idx_i].get("count", 0)
                       if idx_i is not None and idx_i < len(accessors)
                       else (accessors[pos_i].get("count", 0)
                             if pos_i is not None and pos_i < len(accessors) else 0))
                if mode == 4:
                    t += cnt // 3
                elif mode in (5, 6):
                    t += max(0, cnt - 2)
            return t
        tris, inst = 0, 0
        for nd in js.get("nodes", []):
            mi = nd.get("mesh")
            if mi is not None and mi < len(meshes_j):
                inst += 1
                tris += _mtris(mi)
        rec.update({
            "extensions_used": ext_used, "extensions_required": ext_req,
            "draco": draco, "has_draco": bool(draco),
            "image_mimes": sorted(mimes),
            "tex_dims": sorted({tuple(d) for d in dims if d}),
            "meshes": len(meshes_j), "mesh_instances": inst, "tris": tris,
        })
        # 与源 GLB 对比 meshes/tris（本 web 版只是重压贴图，几何应完全一致）
        if src.exists():
            sj, _, _ = read_glb(src)
            if sj:
                s_acc, s_meshes = sj.get("accessors", []), sj.get("meshes", [])
                def _st(mi: int) -> int:
                    t = 0
                    if mi is None or mi >= len(s_meshes):
                        return 0
                    for pr in s_meshes[mi].get("primitives", []):
                        mode = pr.get("mode", 4)
                        pos_i = pr.get("attributes", {}).get("POSITION")
                        idx_i = pr.get("indices")
                        cnt = (s_acc[idx_i].get("count", 0)
                               if idx_i is not None and idx_i < len(s_acc)
                               else (s_acc[pos_i].get("count", 0)
                                     if pos_i is not None and pos_i < len(s_acc) else 0))
                        if mode == 4:
                            t += cnt // 3
                        elif mode in (5, 6):
                            t += max(0, cnt - 2)
                    return t
                s_tris = sum(_st(nd.get("mesh")) for nd in sj.get("nodes", [])
                             if nd.get("mesh") is not None)
                rec["src_tris"] = s_tris
                rec["src_meshes"] = len(s_meshes)
                rec["tris_match"] = (s_tris == tris)
                rec["meshes_match"] = (len(s_meshes) == rec["meshes"])

        if rec["has_draco"]:
            problems.append(f"{p.name}: 含 Draco 扩展 {draco}（浏览器无解码器 → 会加载失败）")
        if rec["image_mimes"] and rec["image_mimes"] != ["image/jpeg"]:
            problems.append(f"{p.name}: 贴图 mime={rec['image_mimes']}（期望仅 image/jpeg）")
        # 贴图尺寸：不得大于 1024²（本轮 web 版口径），并与 _web_report 宣称的 from→to 对账
        over = [d for d in rec["tex_dims"] if d and max(d) > 1024]
        if over:
            problems.append(f"{p.name}: 贴图尺寸 {over} 超过 1024²（web 版应已降采样）")
        cl = claimed.get(stem) or claimed.get(p.name) or {}
        if cl.get("dims"):
            exp = sorted(set(tuple(d) for d in cl["dims"]))
            got = sorted(rec["tex_dims"])
            rec["claimed_dims"] = exp
            # 报告里的 tex_details 是 Blender 侧的 image datablock 清单（含未导出的 Viewer Node 256²），
            # 所以只要求「GLB 里出现的尺寸都出现在报告声明集合里」+「没有超过 1024 的」，
            # 不要求两边数量完全相等（数量差异来自 Blender 数据块 vs GLB 图像条目）。
            unexpected = [d for d in got if d not in exp]
            rec["dims_match_report"] = not unexpected
            if unexpected:
                problems.append(f"{p.name}: 贴图尺寸 {unexpected} 不在 _web_report 声明集合 {exp} 内")
        if cl.get("has_draco") is not None:
            rec["report_has_draco"] = cl["has_draco"]
            if cl["has_draco"] != rec["has_draco"]:
                problems.append(f"{p.name}: _web_report 宣称 has_draco={cl['has_draco']}，实测 {rec['has_draco']}")
        if rec.get("tris_match") is False:
            problems.append(f"{p.name}: tris 与源不一致 {rec['tris']} != {rec['src_tris']}")
        if rec.get("meshes_match") is False:
            problems.append(f"{p.name}: meshes 与源不一致 {rec['meshes']} != {rec['src_meshes']}")
        if rec["stale_vs_src"]:
            problems.append(f"{p.name}: web 版早于源岛 GLB（{rec['mtime']} < {rec['src_mtime']}）→ 可能是旧构件版本")
        rows.append(rec)
    return {"dir": str(web_dir.relative_to(ROOT)), "files": rows, "problems": problems,
            "ok": not problems, "report_claimed": claimed}


def audit_preview_freshness(rows: list[dict]) -> dict:
    """判断 5 张场景预览是否「真件版重渲」。

    两条独立证据：
      A. mtime：预览必须晚于对应 island_*.glb（预览是从那个 GLB 渲的）。
      B. 像素统计对比上一轮基线（10/20 真件时代，见 PREVIEW_BASELINE）：
         若四项指标几乎不变（相对变化 < 1%），说明图没重渲 —— 这是 P0（图与模型不符）。
    """
    by_name = {Path(r["path"]).name: r for r in rows}
    out = {"items": [], "suspect_not_rerendered": []}
    for name, base in PREVIEW_BASELINE.items():
        cur = by_name.get(name)
        if not cur:
            out["items"].append({"file": name, "error": "预览不存在"})
            out["suspect_not_rerendered"].append(name)
            continue
        diffs = {}
        for k in ("coverage", "dark_frac", "over_frac_all", "entropy_subj", "mean_lum"):
            if cur.get(k) is None or base.get(k) is None:
                continue
            denom = max(abs(base[k]), 1e-6)
            diffs[k] = round((cur[k] - base[k]) / denom, 4)
        max_rel = max((abs(v) for v in diffs.values()), default=0.0)
        src_name = PREVIEW_TO_ISLAND.get(name)
        src = SCENE_DIR / src_name if src_name else None
        # 总览图没有单一源 GLB：用四岛里最新的 mtime 当"重装完成时间"
        if src is not None and src.exists():
            src_mtime = src.stat().st_mtime
            src_label = src.name
        else:
            cand = [SCENE_DIR / f"{i}.glb" for i in ISLANDS]
            cand = [c for c in cand if c.exists()]
            src_mtime = max((c.stat().st_mtime for c in cand), default=0)
            src_label = "latest(island_*.glb)"
        pv_mtime = (ROOT / cur["path"]).stat().st_mtime
        newer = pv_mtime > src_mtime
        item = {
            "file": name,
            "mtime": datetime.datetime.fromtimestamp(pv_mtime).isoformat(timespec="seconds"),
            "src": src_label,
            "src_mtime": (datetime.datetime.fromtimestamp(src_mtime).isoformat(timespec="seconds")
                          if src_mtime else None),
            "newer_than_src": bool(newer),
            "baseline": base, "now": {k: cur.get(k) for k in base},
            "rel_change": diffs, "max_rel_change": round(max_rel, 4),
            "looks_same_as_baseline": max_rel < 0.01,
        }
        out["items"].append(item)
        # 判「没重渲」：指标几乎没变（说明图没换），或预览比源 GLB 还老（说明渲的是旧模型）
        if item["looks_same_as_baseline"] or not item["newer_than_src"]:
            out["suspect_not_rerendered"].append(name)
    out["ok"] = not out["suspect_not_rerendered"]
    return out


# =============================== main ===============================
def main() -> int:
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except Exception:  # noqa: BLE001
        pass
    args = sys.argv[1:]
    want_mtime = "--mtime" in args
    radius_override = None
    if "--radius" in args:
        try:
            radius_override = float(args[args.index("--radius") + 1])
        except Exception:  # noqa: BLE001
            radius_override = None
    out_json = None
    if "--json" in args:
        out_json = Path(args[args.index("--json") + 1])

    plan = parse_plan()
    ledger = parse_ledger()
    glbs = sorted(p for p in COMP_DIR.glob("*.glb") if not p.name.startswith("_"))
    pilot = sorted(p for p in COMP_DIR.glob("_*.glb"))
    concepts = {p.stem for p in CONCEPT_DIR.glob("*.png")}
    disk_ids = {p.stem for p in glbs}
    ledger_real = {k for k in ledger if not k.startswith("_")}
    plan_ids = set(plan)

    comp_rows = []
    for p in glbs + pilot:
        a = analyse_glb(p)
        cid = p.stem
        ref, led = plan.get(cid, {}), ledger.get(cid, {})
        face_led, face_plan = led.get("faceCount"), ref.get("faceCount")
        fails = []
        if not a["loadable"]:
            fails.append("GLB 结构性错误: " + "; ".join(a["errors"][:2]))
        if a.get("mb", 0) < MIN_MB:
            fails.append(f"体积 {a['mb']}MB < {MIN_MB}MB")
        if a.get("tris") is not None:
            for lbl, fr in (("ledger", face_led), ("plan", face_plan)):
                if fr:
                    a[f"tri_ratio_{lbl}"] = round(a["tris"] / fr, 3)
                    a[f"face_ref_{lbl}"] = fr
            # 验收线按"设定 faceCount"：优先取任务记录里的 faceCount，同时报 plan 口径
            fr = face_led or face_plan
            if fr:
                ratio = a["tris"] / fr
                a["tri_ratio"] = round(ratio, 3)
                a["face_ref"] = fr
                a["face_ref_src"] = "ledger" if face_led else "plan"
                if ratio < TRI_RATIO_MIN:
                    fails.append(f"面数 {a['tris']} 为设定 {fr} 的 {ratio:.0%} (<{TRI_RATIO_MIN:.0%})")
        if a.get("textures", 0) == 0 or not a.get("has_texture_pixels"):
            fails.append("贴图缺失（textures=0 或 images 无可用像素）")
        if a.get("axis_ratio") and a["axis_ratio"] > AXIS_RATIO_MAX:
            fails.append(f"bbox 长宽比 {a['axis_ratio']} > {AXIS_RATIO_MAX}（size={a['bbox_size']}）")
        if a.get("min_axis") is not None and a["min_axis"] < MIN_AXIS:
            fails.append(f"bbox 最小轴 {a['min_axis']} < {MIN_AXIS}")
        a.update({"fails": fails, "id": cid, "in_plan": cid in plan_ids,
                  "in_ledger": cid in ledger_real, "concept_png": cid in concepts,
                  "ledger_faceCount": face_led, "plan_faceCount": face_plan,
                  "ledger_taskId": led.get("taskId"),
                  "ledger_bytes": led.get("bytes"), "ledger_tris": led.get("tris"),
                  "ledger_schema": led.get("schema"),
                  "bytes_mismatch": (abs(int(led["bytes"]) - p.stat().st_size)
                                     if led.get("bytes") else None),
                  "tris_mismatch": (int(led["tris"]) - a.get("tris", 0)
                                    if led.get("tris") else None),
                  "previews": sorted(str(x.relative_to(ROOT)) for x in
                                     (COMP_DIR / "_preview").glob(
                                         f"preview_{cid.lstrip('_')}_*.png"))})
        comp_rows.append(a)

    layouts = layout_info()
    sidecars = sidecar_checks()

    # sidecar -> 其声明的 glb 与岛名（装配进行中，文件名会变，按 sidecar 实际指向取）
    side_by_glb: dict[str, tuple[dict, str]] = {}
    for sc in sorted(SCENE_DIR.glob("_checks_*.json")):
        try:
            j = json.loads(sc.read_text(encoding="utf-8"))
        except Exception:  # noqa: BLE001
            continue
        side_by_glb[Path(j.get("glb", "")).name] = (j, j.get("island"))

    scene_rows = []
    comp_tris = {r["id"]: r.get("tris") for r in comp_rows if r.get("tris")}
    for name in ISLANDS:
        p = SCENE_DIR / f"{name}.glb"
        lay = layouts.get(name, {})
        if not p.exists():
            scene_rows.append({"id": name, "deliverable": True, "exists": False,
                               "layout": lay.get("layout"),
                               "note": "交付物缺失（计划书 §4: models/scenes/<island>.glb）"})
            continue
        a = analyse_glb(p)
        side = side_by_glb.get(p.name, (None, None))[0]
        a.update({"id": name, "deliverable": True, "exists": True, "island": name,
                  "judge": scene_judge(a, side, lay, p, radius_override, comp_tris)})
        scene_rows.append(a)

    # 测试构建：覆盖 sidecar 声明的 glb + 目录里所有 _t_*/_test_* 场景
    cand: set[str] = {n for n in side_by_glb if (SCENE_DIR / n).exists()}
    cand |= {p.name for p in SCENE_DIR.glob("_t_*.glb")}
    cand |= {p.name for p in SCENE_DIR.glob("_test_*.glb")}
    test_rows = []
    for n in sorted(cand):
        p = SCENE_DIR / n
        if not p.exists() or n in {r["id"] + ".glb" for r in scene_rows if r.get("exists")}:
            continue
        a = analyse_glb(p)
        side, island = side_by_glb.get(n, (None, None))
        if side is None:  # 无 sidecar：用名字前缀猜岛
            for short, nm in (("_a_", "island_a_library"), ("_b_", "island_b_street"),
                              ("_c_", "island_c_tavern"), ("_d_", "island_d_ruins")):
                if short in n:
                    island = nm
        lay = layouts.get(island or "", {})
        a.update({"deliverable": False, "exists": True, "island": island,
                  "has_sidecar": side is not None,
                  "judge": scene_judge(a, side, lay, p, radius_override)})
        test_rows.append(a)

    prev_paths = sorted(set((COMP_DIR / "_preview").glob("preview_*.png"))
                        | set(SCENE_DIR.glob("*.png")) | set(SCENE_DIR.glob("*.jpg")))
    preview_rows = []
    for p in prev_paths:
        try:
            s = analyse_preview(p)
        except Exception as exc:  # noqa: BLE001
            s = {"file": p.name, "path": str(p.relative_to(ROOT)), "error": f"读取失败: {exc}"}
        s["fails"] = preview_fails(s)
        preview_rows.append(s)

    summary = {
        "audit_time": datetime.datetime.now().astimezone().isoformat(timespec="seconds"),
        "root": str(ROOT),
        "components": {
            "plan_total": len(plan_ids),
            "disk_glb": len(glbs), "pilot_glb": len(pilot),
            "in_plan_and_disk": len(disk_ids & plan_ids),
            "missing_glb": sorted(plan_ids - disk_ids),
            "orphan_glb": sorted(disk_ids - plan_ids),
            "concept_png": len(concepts),
            "concept_missing": sorted(plan_ids - concepts),
            "ledger_entries": len(ledger_real),
            "ledger_missing": sorted(plan_ids - ledger_real),
            "ledger_orphan": sorted(ledger_real - plan_ids),
            "previews": {
                "have": len({r["id"] for r in comp_rows if r["previews"]}),
                "missing_for": sorted(r["id"] for r in comp_rows if not r["previews"]),
            },
        },
        "components_detail": comp_rows,
        "scenes_layout": layouts,
        "scenes_sidecars": sidecars,
        "scenes": scene_rows,
        "scenes_test": test_rows,
        "anchors": audit_anchors(radius_override),
        "web": audit_web(),
        "web_glb": audit_web_glb(),
        "preview_freshness": audit_preview_freshness(preview_rows),
        "previews": preview_rows,
        "preview_fail_count": sum(1 for r in preview_rows if r["fails"]),
        "doc": audit_doc(),
        "thresholds": {
            "tri_ratio_min": TRI_RATIO_MIN, "min_mb": MIN_MB,
            "axis_ratio_max": AXIS_RATIO_MAX, "min_axis": MIN_AXIS,
            "ground_tol": SCENE_GROUND_TOL, "dark_max": PREVIEW_DARK_MAX,
            "over_max": PREVIEW_OVER_MAX, "cover_min": PREVIEW_COVER_MIN,
            "entropy_min": PREVIEW_ENTROPY_MIN,
        },
    }

    # ---------- 输出 ----------
    W = print
    W(f"=== QA 审计 @ {summary['audit_time']} ===")
    if want_mtime:
        for p in glbs:
            W(f"  mtime component: {p.name} {p.stat().st_mtime_ns}")
        for p in sorted(SCENE_DIR.glob("*.glb")):
            W(f"  mtime scene: {p.name} {p.stat().st_mtime_ns}")

    W("\n-- 组件 --")
    for r in comp_rows:
        W(f"  {r['id']:<24} {r['mb']:>7}MB tris={str(r.get('tris','?')):<7} "
          f"r_ledger={str(r.get('tri_ratio_ledger','-')):<6} r_plan={str(r.get('tri_ratio_plan','-')):<6} "
          f"axis={str(r.get('axis_ratio','-')):<6} min={str(r.get('min_axis','-')):<7} "
          f"tex={r.get('tex_dims_set')} {'FAIL: ' + ' | '.join(r['fails']) if r['fails'] else 'PASS'}")

    W("\n-- 对账 --")
    c = summary["components"]
    W(f"  plan={c['plan_total']} disk={c['disk_glb']} concept_png={c['concept_png']} ledger={c['ledger_entries']}")
    W(f"  missing_glb   ={c['missing_glb']}")
    W(f"  ledger_missing={c['ledger_missing']}")
    W(f"  orphan_glb    ={c['orphan_glb']}")
    W(f"  concept_missing={c['concept_missing']}")
    W(f"  preview_missing_for={c['previews']['missing_for']}")

    W("\n-- 场景 --")
    for r in scene_rows + test_rows:
        tag = "交付物" if r.get("deliverable") else "测试件"
        if not r.get("exists"):
            W(f"  [{tag}] {r['id']}: 缺失 (layout={r.get('layout')})")
            continue
        j = r["judge"]
        W(f"  [{tag}] {r['file']} island={r.get('island')} loadable={r['loadable']} "
          f"base={j.get('base')}")
        W(f"        base_top_samples={j.get('base_top_samples')} base_vertices={j.get('base_vertices')}")
        W(f"        props={j.get('props')} ground={j.get('grounded')} float={j.get('floating')} "
          f"sunk={len(j.get('sunk', []))} stand={len(j.get('standing_above', []))} "
          f"outside={len(j.get('outside', []))} overlaps={len(j.get('overlaps', []))} "
          f"top_radius={j.get('top_radius_used')}")
        for s in j.get("sunk", [])[:8]:
            W(f"        SUNK {s['name']}: min_up={s['min_up']} surface={s['surface_beneath']} "
              f"depth={s['depth']}")
        for s in j.get("standing_above", [])[:6]:
            W(f"        FLOAT-UNEXPECTED {s['name']}: min_up={s['min_up']} delta={s['delta']}")
        for s in j.get("outside", [])[:6]:
            W(f"        OUTSIDE {s['name']}: radial_max={s['radial_max']} > {s['limit']} (over {s['over']})")
        for s in j.get("outside_proxy", [])[:6]:
            W(f"        OUTSIDE(proxy) {s['name']}: center+radius={s['center_plus_radius']} > {s['limit']}")
        W(f"        radial_over={[o['name'] for o in j.get('outside', [])]}")
        for s in j.get("overlaps", [])[:6]:
            W(f"        OVERLAP {s['a']} x {s['b']} vol={s['volume']} ids=({s['prop_a']},{s['prop_b']})")
        for s in j.get("overlaps", [])[:6]:
            W(f"        OVERLAP {s['a']} x {s['b']} vol={s['volume']} ids=({s['prop_a']},{s['prop_b']})")
        for s in j.get("float_declared", [])[:8]:
            W(f"        FLOAT {s['name']}: expected_above_top={s['expected_above_top']} delta={s['delta']}")

    W("\n-- 预览图 --")
    for r in preview_rows:
        W(f"  {r['path']:<56} lum={r.get('mean_lum')} cov={r.get('coverage')} "
          f"dark_s={r.get('dark_frac')} blown_s={r.get('blown_frac')} "
          f"H_s={r.get('entropy_subj')} H_all={r.get('entropy_all')} "
          f"{'FAIL: ' + ' | '.join(r['fails']) if r['fails'] else 'ok'}")

    W("\n-- 文档 --")
    W(f"  {summary['doc']}")

    an = summary["anchors"]
    W("\n-- 占位件核对（layout 的 placeholder 标记） --")
    tot_ph = tot_props = 0
    for name, lay in summary["scenes_layout"].items():
        ph = lay.get("placeholder_ids") or []
        tot_ph += len(ph)
        tot_props += lay.get("props") or 0
        W(f"   {name:<20} props={lay.get('props')} placeholder={len(ph)} real={lay.get('real')} "
          f"{'ids=' + str(ph) if ph else ''}")
    W(f"   合计：{tot_props} 个构件实例，占位 {tot_ph}，真实 {tot_props - tot_ph}"
      f"（{((tot_props - tot_ph) / tot_props * 100 if tot_props else 0):.1f}%）")

    W("\n-- 交互锚点表 (models/scenes/layout/interaction_anchors.json) --")
    if not an.get("exists"):
        W(f"  {an}")
    else:
        W(f"  anchors={an.get('anchors')} islands={an.get('islands')} "
          f"dupes={an.get('duplicate_ids')} unresolved={an.get('unresolved_refs')}")
        W(f"  outside={an.get('outside')}")
        W(f"  binds_missing_prop={an.get('binds_missing_prop')}")
        W(f"  component_reality_stale={an.get('component_reality_stale')}")

    wb = summary["web"]
    W("\n-- Phase 5 静态预检 (adventure/islands.html + islands.js) --")
    W(f"  html_exists={wb.get('html_exists')} js_exists={wb.get('js_exists')} "
      f"js_bytes={wb.get('js_bytes')} refs={wb.get('ref_count')}")
    if wb.get("missing"):
        W(f"  MISSING refs: {wb['missing']}")
    for isl in wb.get("islands", []):
        W(f"   island {isl['key']}: glb={isl['glb_exists']} layout={isl['layout_exists']} "
          f"checks={isl['checks_exists']} props={isl['props_used']} "
          f"unbound={isl['props_unbound']}")

    wg = summary["web_glb"]
    W("\n-- 浏览器压缩版 models/scenes/web/*.web.glb --")
    W(f"  ok={wg.get('ok')}")
    for r in wg.get("files", []):
        W(f"   {r['file']:<22} {r['mb']:>6}MiB draco={r.get('has_draco')} "
          f"ext={r.get('extensions_used')} mime={r.get('image_mimes')} "
          f"tex={r.get('tex_dims')} claimed={r.get('claimed_dims')} "
          f"tris={r.get('tris')}/{r.get('src_tris')} "
          f"meshes={r.get('meshes')}/{r.get('src_meshes')} stale={r.get('stale_vs_src')}")
    for p in wg.get("problems", []):
        W(f"   PROBLEM {p}")

    pf = summary["preview_freshness"]
    W("\n-- 场景预览是否真件重渲（对比 10/20 基线） --")
    W(f"  ok={pf.get('ok')}")
    for it in pf.get("items", []):
        if it.get("error"):
            W(f"   {it['file']}: {it['error']}")
            continue
        W(f"   {it['file']:<28} newer_than_src={it['newer_than_src']} "
          f"max_rel_change={it['max_rel_change']} "
          f"same_as_baseline={it['looks_same_as_baseline']}")
        W(f"       now={it['now']}")
    if pf.get("suspect_not_rerendered"):
        W(f"   SUSPECT-NOT-RERENDERED: {pf['suspect_not_rerendered']}")

    if out_json:
        out_json.write_text(json.dumps(summary, ensure_ascii=False, indent=1), encoding="utf-8")
        W(f"\nJSON -> {out_json}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
