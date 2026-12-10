"""量"手臂张开度"——用于挑选真正能被 auto-rig 接受的姿势参考图。

背景（gen3d 实测）：
  服务端对"双臂下垂"返回 MODEL_NOT_RIGGABLE，要求 T-Pose 或明显张开的 A-Pose。
  而**剪影分离度不足以预测可绑骨性**（v1 的 89% 分离度、74px 间隙都被拒），
  所以这个工具**不能**用来断言"一定能绑骨"——它只用来：
    1) 在若干候选里挑"张得最开"的那张；
    2) 排除明显还是垂手的图（防止白提交）。
  真正的判据只有服务端。

指标（都在主体 bbox 内、按 bbox 高归一化）：
  span_ratio     每个纵向带的横向跨度 / bbox 高
  arm_zone_span  肩到肘区间（bbox 上 15%~45%）的**最大跨度**
  hip_span       髋部（bbox 55%~70%）的跨度
  openness       arm_zone_span / hip_span
                   T-Pose ≈ 1.9~2.6 ；A-Pose 45° ≈ 1.45~1.8 ；垂手 ≈ 0.9~1.15
  gap_rows       在 20%~50% 高度区间内，横向出现 >=3 段（躯干+左右臂分开）的行占比
  max_gap_px     左右两侧最大"臂-躯干"水平间隙（px）
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image

BG_DIST = 26.0


def runs_of(row: np.ndarray) -> list[tuple[int, int]]:
    """返回一行里连续 True 的区间列表。"""
    if not row.any():
        return []
    d = np.diff(np.concatenate(([0], row.astype(np.int8), [0])))
    starts = np.nonzero(d == 1)[0]
    ends = np.nonzero(d == -1)[0] - 1
    return list(zip(starts.tolist(), ends.tolist()))


def analyse_panel(mask: np.ndarray) -> dict:
    ys = np.nonzero(mask.any(axis=1))[0]
    if len(ys) == 0:
        return {"error": "空栏"}
    y0, y1 = int(ys.min()), int(ys.max())
    sub = mask[y0:y1 + 1, :]
    bh = sub.shape[0]
    cols = np.nonzero(sub.any(axis=0))[0]
    x0, x1 = int(cols.min()), int(cols.max())
    sub = sub[:, x0:x1 + 1]
    bw = sub.shape[1]

    def band_span(a: float, b: float) -> float:
        i, j = int(bh * a), max(int(bh * b), int(bh * a) + 1)
        blk = sub[i:j, :]
        c = np.nonzero(blk.any(axis=0))[0]
        return float((c.max() - c.min() + 1) / bh) if len(c) else 0.0

    arm = max(band_span(0.15, 0.25), band_span(0.25, 0.35), band_span(0.35, 0.45))
    hip = band_span(0.55, 0.70) or 1e-6
    openness = arm / hip

    gap_rows = 0
    rows_checked = 0
    max_gap = 0
    for r in range(int(bh * 0.20), int(bh * 0.50)):
        rs = runs_of(sub[r])
        rows_checked += 1
        if len(rs) >= 3:
            gap_rows += 1
            # 中间段（躯干）左右两侧的空隙
            for k in range(len(rs) - 1):
                max_gap = max(max_gap, rs[k + 1][0] - rs[k][1] - 1)

    return {
        "bbox_wh": [bw, bh],
        "span_arm_zone": round(arm, 3),
        "span_hip": round(hip, 3),
        "openness": round(openness, 3),
        "gap_row_ratio": round(gap_rows / max(1, rows_checked), 3),
        "max_gap_px": int(max_gap),
        "pose_guess": ("T-Pose/大幅张开" if openness >= 1.9 else
                       "A-Pose 张开" if openness >= 1.40 else
                       "偏垂手(可能被拒)" if openness >= 1.15 else
                       "垂手(会被拒)"),
    }


def load_mask(path: Path) -> np.ndarray:
    """背景色从四边环带估计，而不是硬编码白色。

    教训：早先版本直接按"距离纯白 255 > 26"取主体，遇到浅灰底（如 233）的图
    会把整张画布都判成主体，于是 bbox 铺满、openness 恒为 1.0 —— 看起来像"垂手"，
    其实是判据坏了。
    """
    im = Image.open(path).convert("RGB")
    arr = np.asarray(im, dtype=np.float32)
    ring = np.concatenate([
        arr[0:3, :, :].reshape(-1, 3), arr[-3:, :, :].reshape(-1, 3),
        arr[:, 0:3, :].reshape(-1, 3), arr[:, -3:, :].reshape(-1, 3),
    ])
    bg = np.median(ring, axis=0)
    d = np.sqrt(((arr - bg) ** 2).sum(axis=-1))
    return d > BG_DIST


def panels(path: Path, min_w_frac: float = 0.03) -> list[np.ndarray]:
    mask = load_mask(path)
    col = mask.mean(axis=0)
    occ = col > 0.01
    segs, st = [], None
    for i, o in enumerate(occ):
        if o and st is None:
            st = i
        elif not o and st is not None:
            segs.append((st, i - 1))
            st = None
    if st is not None:
        segs.append((st, len(occ) - 1))
    W = mask.shape[1]
    segs = [(a, b) for a, b in segs if (b - a + 1) >= W * min_w_frac]
    return [mask[:, a:b + 1] for a, b in segs]


def main() -> int:
    for a in sys.argv[1:]:
        p = Path(a)
        if not p.exists():
            continue
        ps = panels(p)
        rows = [analyse_panel(m) for m in ps]
        print(json.dumps({"file": p.name, "n_panels": len(ps), "panels": rows},
                         ensure_ascii=False))
        if rows:
            best = max(rows, key=lambda r: r.get("openness", 0))
            print(f"   → 最张开的一栏: openness={best['openness']} "
                  f"gap行占比={best['gap_row_ratio']} 最大间隙={best['max_gap_px']}px "
                  f"判定={best['pose_guess']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
