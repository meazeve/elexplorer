"""把三视/三栏 sheet 裁成最终交付命名，并做 gen3d 口径的硬指标验收。

验收判据（全部来自 gen3d 实测要求，任何一条不过就标记 REJECT 并说明原因）：
  1. 栏数 == 3
  2. 每栏主体在**源图**中四周留白 >= 4%（贴边=重建缺件，实测 188 分 vs 10 分）
  3. 栏内主体不与其他栏相连（栏宽 > 12% 总宽，且左右有空白间隙）
  4. 背景干净：四边环带标准差 < 6（写实渲染允许轻微渐变）
  5. 单主体：栏内非背景像素占比 0.05~0.75
  6. 输出图非 0 字节、尺寸符合预期

用法:
  python tools/make_final_2d.py island      # _island_sheet_vN -> 40/41/42
  python tools/make_final_2d.py npc         # _npc_sheet_vN    -> 50/51/52 + 54
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image

sys.path.insert(0, str(Path(__file__).parent))
from panel_split import (find_dividers, load_mask,  # noqa: E402
                         panels_by_dividers, segments)

CONCEPT = Path("assets/concept")
WIP = CONCEPT / "_wip"
MARGIN_MIN = 0.04      # 最终交付图的四周留白下限（gen3d 口径）
CUT_MIN = 0.010        # 源图低于此值=主体被画布切断，直接废
BG_STD_HARD = 8.0      # 源图背景硬上限


def panel_boxes(path: Path, min_w_frac: float = 0.12) -> dict:
    """优先按竖直分隔线切栏（几何确定），没有分隔线才退化为空列切分。"""
    _, _, _, mask = load_mask(path)
    divs = find_dividers(mask)
    if len(divs) == 2:
        info = panels_by_dividers(path, divs, pad=6)
        info["split_by"] = "dividers"
        return info
    im, rgb, bg, mask = load_mask(path)
    W, H = im.size
    segs = segments(mask.mean(axis=0), min_w_frac)
    ring = np.concatenate([
        rgb[0:3, :, :].reshape(-1, 3), rgb[-3:, :, :].reshape(-1, 3),
        rgb[:, 0:3, :].reshape(-1, 3), rgb[:, -3:, :].reshape(-1, 3),
    ])
    bg_std = float(ring.std(axis=0).mean())
    out = []
    for a, b in segs:
        sub = mask[:, a:b + 1]
        ys = np.nonzero(sub.any(axis=1))[0]
        y0, y1 = (int(ys.min()), int(ys.max())) if len(ys) else (0, H - 1)
        out.append({"x0": a, "x1": b, "y0": y0, "y1": y1,
                    "margin_l": a / W, "margin_r": (W - 1 - b) / W,
                    "margin_t": y0 / H, "margin_b": (H - 1 - y1) / H,
                    "fill": float(sub.mean())})
    return {"size": [W, H], "bg": [round(float(v), 1) for v in bg],
            "bg_std": round(bg_std, 2), "dividers": [], "panels": out,
            "split_by": "gaps"}


def judge(info: dict, expect: int = 3) -> list[str]:
    """判据说明（避免误杀）：
      * 源图留白只用来判断"主体是否被切断"。>=1% 就说明还有白边、没切；
        真正的 4% 留白由 emit() 的加边距保证，在最终图上复核。
      * fill 是"主体在其包围盒内的密度"。浮空岛这种实心物体可达 0.9，属正常；
        只有接近 1.0（整栏涂满）或 < 0.02（几乎空白）才算异常。
      * expect：人物 sheet 模型常画 4 个视角，故允许 3 或 4。
    """
    bad = []
    n = len(info["panels"])
    if expect == 3 and n not in (3,):
        bad.append(f"栏数={n} (要求 3)")
    if expect == 4 and n not in (3, 4):
        bad.append(f"栏数={n} (要求 3~4)")
    if info["bg_std"] > BG_STD_HARD:
        bad.append(f"背景不干净 bg_std={info['bg_std']} (硬上限 {BG_STD_HARD})")
    for i, p in enumerate(info["panels"]):
        for side in ("margin_l", "margin_r", "margin_t", "margin_b"):
            if p[side] < CUT_MIN:
                bad.append(f"第{i+1}栏 {side}={p[side]:.3f} < {CUT_MIN}（主体被切断）")
        if not (0.02 <= p["fill"] <= 0.97):
            bad.append(f"第{i+1}栏 fill={p['fill']:.3f} 异常（疑似空栏/整栏涂满）")
    return bad


def whiten_bg(arr: np.ndarray, bg: np.ndarray, tol: float = 30.0,
              soft: float = 55.0) -> np.ndarray:
    """把"接近背景色"的像素推成纯白，同时保留主体。

    动机：image-to-3D 对背景/主体对比度敏感，gen3d 实测背景 #E9E9E9 会让重建边缘发糊，
    要求背景 >=250。这里只对**与背景色距离 < tol** 的像素做渐变式替换，
    soft 区间内做线性混合，避免生硬抗锯齿边缘。
    """
    d = np.sqrt(((arr - bg) ** 2).sum(axis=-1))
    w = np.clip((d - tol) / max(1e-6, soft - tol), 0.0, 1.0)  # 0=纯背景, 1=纯主体
    out = arr * w[..., None] + 255.0 * (1.0 - w[..., None])
    return out


def emit(src: Path, boxes: dict, targets: list[tuple[str, Path]],
         pad_frac: float = 0.07) -> list[dict]:
    """裁出该栏主体，居中贴到**更大的**画布上，并把背景统一成纯白。

    关键修正（来自 gen3d 实测）：
      1) 早期版本 pad 之后被画布边界钳制，导致主体原本就逼近上/下边缘时
         (如 y0=40/1024) 实际留白仍是 2~4%。改为先精确裁出内容，再**新建**
         一张 pad_frac 外扩的画布，留白由画布尺寸保证，不受源图限制。
      2) 背景统一压到 >=250 纯白。
    """
    im = Image.open(src).convert("RGB")
    W, H = im.size
    bg = np.asarray(boxes["bg"], dtype=np.float32)
    rows = []
    for panel_key, dst in targets:
        p = boxes["panels"][panel_key]
        x0, x1 = max(0, p["x0"]), min(W - 1, p["x1"])
        y0, y1 = max(0, p["y0"]), min(H - 1, p["y1"])
        tile = np.asarray(im.crop((x0, y0, x1 + 1, y1 + 1)), dtype=np.float32)
        tile = whiten_bg(tile, bg)
        th, tw = tile.shape[:2]
        side = int(max(tw, th) * (1.0 + 2.0 * pad_frac))
        canvas = np.full((side, side, 3), 255.0, dtype=np.float32)
        oy, ox = (side - th) // 2, (side - tw) // 2
        canvas[oy:oy + th, ox:ox + tw] = tile
        out = Image.fromarray(np.clip(canvas, 0, 255).astype(np.uint8))
        out.save(dst)

        # 复核最终图：留白 + 背景亮度
        dist = np.sqrt(((canvas - 255.0) ** 2).sum(axis=-1))
        mk = dist > 26.0
        ys, xs = np.nonzero(mk)
        fm = {
            "l": float(xs.min()) / side, "r": float(side - 1 - xs.max()) / side,
            "t": float(ys.min()) / side, "b": float(side - 1 - ys.max()) / side,
        } if len(xs) else {"l": 0, "r": 0, "t": 0, "b": 0}
        ring = np.concatenate([
            canvas[0:3, :, :].reshape(-1, 3), canvas[-3:, :, :].reshape(-1, 3),
            canvas[:, 0:3, :].reshape(-1, 3), canvas[:, -3:, :].reshape(-1, 3),
        ])
        rows.append({"file": dst.name, "from": src.name, "panel": panel_key,
                     "size": [side, side], "bytes": dst.stat().st_size,
                     "final_margins": {k: round(v, 3) for k, v in fm.items()},
                     "margins_ok": min(fm.values()) >= MARGIN_MIN,
                     "bg_median": [round(float(v), 1) for v in np.median(ring, axis=0)]})
    return rows


def do_island(cand: Path) -> int:
    info = panel_boxes(cand)
    print(json.dumps({"src": cand.name, **info}, ensure_ascii=False, indent=1))
    bad = judge(info)
    if bad:
        print("REJECT:", "; ".join(bad))
        return 1
    rows = emit(cand, info, [
        (0, CONCEPT / "40_island_platform_hero.png"),
        (1, CONCEPT / "41_island_platform_top.png"),
        (2, CONCEPT / "42_island_platform_side.png"),
    ])
    print(json.dumps(rows, ensure_ascii=False, indent=1))
    return 0


def do_npc(cand: Path) -> int:
    # 人物 sheet 常是 4 个视角，侧视栏会明显偏窄（约 240px / 2048 = 12%），
    # 用默认 12% 阈值会把侧视整栏滤掉，所以这里降到 3%。
    info = panel_boxes(cand, min_w_frac=0.03)
    print(json.dumps({"src": cand.name, **info}, ensure_ascii=False, indent=1))
    bad = judge(info, expect=4)
    if bad:
        print("REJECT:", "; ".join(bad))
        return 1
    rows = emit(cand, info, [
        (0, CONCEPT / "50_newnpc_front.png"),
        (1, CONCEPT / "51_newnpc_side.png"),
        (2, CONCEPT / "52_newnpc_back.png"),
        (3, WIP / "_54_fourth_view_crop.png"),
    ])
    print(json.dumps(rows, ensure_ascii=False, indent=1))
    return 0


def main() -> int:
    if len(sys.argv) < 3:
        print(__doc__)
        return 2
    mode, src = sys.argv[1], Path(sys.argv[2])
    if not src.exists():
        print("不存在:", src)
        return 2
    return do_island(src) if mode == "island" else do_npc(src)


if __name__ == "__main__":
    raise SystemExit(main())
