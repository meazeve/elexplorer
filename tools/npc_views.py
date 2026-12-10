"""四栏人物 sheet 的视角判定（无目视能力时的可复核启发式）。

判据来源（都可用数字复核）：
  1) 侧视：轮廓横向跨度显著小于其他栏（侧面投影窄）→ 取"栏宽/身高"最小者。
  2) 背面：头部区域"面部特征"最少 —— 正面/3-4 有眼睛高光与五官暗块；
     背面只有头发。用头部带的 暗像素率 与 高饱和彩色像素率 衡量，最小者=背面。
  3) 正面 vs 3-4：正面轮廓左右更对称（正面几乎镜像对称）；
     3-4 视角必然不对称。取剩余两栏中 对称度 高者为正面，低者为 3-4。

输出每栏的指标 + 判定，并把置信度标出来（这是启发式，最终仍需人眼确认）。
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).parent))
from panel_split import load_mask  # noqa: E402


def panel_metrics(path: Path, n_expect: int = 4) -> dict:
    im, rgb, bg, mask = load_mask(path)
    H, W = mask.shape
    col = mask.mean(axis=0)
    # 用 1% 阈值找栏，避免窄的侧视栏被 12% 阈值滤掉
    occ = col > 0.01
    segs, start = [], None
    for i, o in enumerate(occ):
        if o and start is None:
            start = i
        elif not o and start is not None:
            segs.append((start, i - 1))
            start = None
    if start is not None:
        segs.append((start, W - 1))
    segs = [(a, b) for a, b in segs if (b - a + 1) >= W * 0.03]

    dist = np.sqrt(((rgb - bg) ** 2).sum(axis=-1))
    mx = rgb.max(axis=-1)
    mn = rgb.min(axis=-1)
    sat = np.where(mx > 0, (mx - mn) / np.maximum(mx, 1e-6), 0)
    gray = rgb @ np.array([0.299, 0.587, 0.114], dtype=np.float32)

    panels = []
    for a, b in segs:
        sub = mask[:, a:b + 1]
        ys = np.nonzero(sub.any(axis=1))[0]
        if len(ys) == 0:
            continue
        y0, y1 = int(ys.min()), int(ys.max())
        bh = y1 - y0 + 1
        # 头部带 = 主体上 20%（脸部所在）
        hy1 = y0 + max(6, int(bh * 0.20))
        head = sub[y0:hy1, :]
        head_rgb = rgb[y0:hy1, a:b + 1]
        head_gray = gray[y0:hy1, a:b + 1]
        head_sat = sat[y0:hy1, a:b + 1]
        hsel = head & (head_gray < 90)          # 五官暗块
        hcol = head & (head_sat > 0.35)          # 眼睛/发饰的高饱和彩色
        head_dark = float(hsel.sum()) / max(1, int(head.sum()))
        head_colr = float(hcol.sum()) / max(1, int(head.sum()))

        # ---- 肤色：正/3-4 视角有大片脸部肤色，背面几乎没有 ----
        # 判据：R>G>B 且 R 较高、饱和中等、色相落 0~50°
        # 注意 sat 是全图尺寸，必须切片到与 head 相同的 (行, 列) 才能做与运算
        r = head_rgb[..., 0]
        g = head_rgb[..., 1]
        bl = head_rgb[..., 2]
        skin = (head & (r > 150) & (r > g) & (g > bl) &
                (head_sat > 0.10) & (head_sat < 0.62) &
                ((r - bl) > 18) & ((r - bl) < 95))
        skin_ratio = float(skin.sum()) / max(1, int(head.sum()))

        # 轮廓左右对称度：把 bbox 裁出后与自身水平镜像比 IoU
        bbox = sub[y0:y1 + 1, :]
        cols = np.nonzero(bbox.any(axis=0))[0]
        cbox = bbox[:, cols.min():cols.max() + 1]
        mir = cbox[:, ::-1]
        inter = np.logical_and(cbox, mir).sum()
        union = np.logical_or(cbox, mir).sum()
        sym = float(inter) / max(1, int(union))
        panels.append({
            "x": [int(a), int(b)], "w": int(b - a + 1), "h": int(bh),
            "narrowness": round((b - a + 1) / bh, 3),
            "fill": round(float(sub.mean()), 3),
            "skin_ratio": round(skin_ratio, 4),
            "head_dark": round(head_dark, 4),
            "head_color": round(head_colr, 4),
            "symmetry": round(sym, 3),
        })
    return {"file": path.name, "size": [W, H],
            "bg": [round(float(v), 1) for v in bg], "panels": panels}


def classify(m: dict) -> dict:
    """判定顺序：侧面→背面→正面→3-4。

    侧面：轮廓最窄（侧面投影必然窄），最可靠。
    背面：头部带肤色占比最低（背面看不到脸）。
    正面：剩余两栏中 肤色更多 且 左右更对称 的一栏。
    3-4 ：另一栏（肤色偏少、明显不对称）。
    """
    ps = m["panels"]
    if len(ps) < 4:
        return {"error": f"只找到 {len(ps)} 栏"}
    idx = list(range(len(ps)))
    side_i = min(idx, key=lambda i: ps[i]["narrowness"])
    rest = [i for i in idx if i != side_i]
    back_i = min(rest, key=lambda i: ps[i]["skin_ratio"])
    left = [i for i in rest if i != back_i]
    if len(left) == 2:
        # 正面的两个特征都更高：肤色面积大 + 对称度高；用排序和取较大者
        score = {i: ps[i]["skin_ratio"] + 0.5 * ps[i]["symmetry"] for i in left}
        front_i = max(score, key=score.get)
        tq_i = min(score, key=score.get)
    else:
        front_i = tq_i = left[0]
    gaps = [ps[back_i]["skin_ratio"], ps[front_i]["skin_ratio"]]
    conf = "high" if (max(gaps) - min(gaps)) > 0.02 else "low"
    return {"front": front_i, "side": side_i, "back": back_i, "threequarter": tq_i,
            "confidence": conf,
            "note": "启发式：最窄=侧面；头部肤色最少=背面；剩余中肤色+对称度更高=正面，另一栏=3/4。仍需人眼确认。"}


def main() -> int:
    for a in sys.argv[1:]:
        p = Path(a)
        if not p.exists():
            continue
        m = panel_metrics(p)
        m["assign"] = classify(m)
        print(json.dumps(m, ensure_ascii=False, indent=1))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
