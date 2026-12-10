"""判断角色三视图的姿势与构图，预判能否绑骨（A-Pose / T-Pose / 手臂前伸）。

为什么要做：Lux3D 的 auto-rig 只接受 T-Pose / A-Pose，手臂前伸会返回
MODEL_NOT_RIGGABLE（项目历史踩过两次）。本会话不能看图，所以用剪影几何反推姿态。

判据（基于正面剪影的"逐行宽度剖面"）：
  1. arm_span_ratio = 最大行宽 / 髋部行宽
     - T-Pose：手臂水平张开 → 最大宽度在肩高，比值通常 > 2.0
     - A-Pose：手臂下垂外张 → 比值 1.25~1.9
     - 手臂前伸：从正面看手臂与躯干重叠 → 比值 < 1.25（且侧视会更宽）
  2. max_width_height_frac = 最大行宽出现在身高的哪个位置（从底部算）
     - T-Pose：≈0.72~0.85（肩/腋下高度）
     - A-Pose：≈0.70~0.80，但下半身也较宽（手在髋附近）
  3. 左右对称性（镜像差）：A/T-Pose 应高度对称
  4. 侧视/正视宽度比：手臂前伸时侧视明显变宽（>0.55），A/T-Pose 侧视较窄（0.25~0.45）

用法：
  <python> tools/gen3d_pose_check.py assets/concept/50_newnpc_front.png \
      [--side assets/concept/51_newnpc_side.png]
"""
from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
from PIL import Image


def silhouette(path: Path):
    a = np.asarray(Image.open(path).convert("RGB"), dtype=np.int16)
    h, w = a.shape[:2]
    # 背景色用"四角中位色"自适应（art2d 出的图背景是 #E9E9E9 浅灰，不是纯白；
    # 之前按纯白判定导致 coverage=0.9997、margin=0 —— 踩过一次）
    corners = np.concatenate([
        a[0:16, 0:16].reshape(-1, 3), a[0:16, -16:].reshape(-1, 3),
        a[-16:, 0:16].reshape(-1, 3), a[-16:, -16:].reshape(-1, 3),
    ])
    bg = np.median(corners, axis=0)
    subj = np.linalg.norm(a - bg, axis=2) >= 24
    ys, xs = np.where(subj)
    if len(ys) == 0:
        return None
    y0, y1, x0, x1 = int(ys.min()), int(ys.max()), int(xs.min()), int(xs.max())
    return {"subj": subj, "box": (x0, y0, x1, y1), "wh": (w, h),
            "bg": [int(v) for v in bg]}


def analyze(path: Path, side: Path | None = None) -> dict:
    s = silhouette(path)
    if s is None:
        return {"file": path.name, "error": "全白/无主体"}
    subj = s["subj"]
    x0, y0, x1, y1 = s["box"]
    W, H = s["wh"]
    body_h = y1 - y0 + 1
    widths = []
    for y in range(y0, y1 + 1):
        row = np.where(subj[y])[0]
        widths.append(0 if len(row) == 0 else int(row.max() - row.min() + 1))
    widths = np.array(widths)
    max_w = int(widths.max())
    max_idx = int(np.argmax(widths))
    # 从底部算的相对高度（0=脚，1=头）
    max_height_frac = 1.0 - max_idx / max(1, len(widths) - 1)
    # 髋部：身高 42%~52% 处（从底部算）
    def band_median(lo, hi):
        i0 = int(len(widths) * (1 - hi))
        i1 = int(len(widths) * (1 - lo))
        seg = widths[max(0, i0):max(1, i1)]
        return float(np.median(seg)) if len(seg) else 0.0
    hip_w = band_median(0.40, 0.52)
    shoulder_w = band_median(0.72, 0.84)
    arm_span_ratio = max_w / max(1.0, hip_w)

    # 左右对称性
    sub = subj[y0:y1 + 1, x0:x1 + 1]
    flip = sub[:, ::-1]
    sym = float((sub == flip).mean())

    res = {
        "file": path.name,
        "bbox_wh": [int(x1 - x0 + 1), int(body_h)],
        "aspect_w_over_h": round((x1 - x0 + 1) / body_h, 3),
        "coverage": round(float(subj.mean()), 4),
        "margin_px": [x0, y0, W - 1 - x1, H - 1 - y1],
        "arm_span_ratio": round(arm_span_ratio, 3),
        "hip_width_px": round(hip_w, 1),
        "shoulder_width_px": round(shoulder_w, 1),
        "max_width_height_frac": round(max_height_frac, 3),
        "mirror_symmetry": round(sym, 4),
    }
    # 姿势判定
    if arm_span_ratio >= 2.0 and max_height_frac > 0.62:
        pose = "T-Pose（臂水平张开）"
    elif 1.20 <= arm_span_ratio < 2.0:
        pose = "A-Pose（臂下垂外张）"
    else:
        pose = "疑似手臂前伸/贴身（可能 MODEL_NOT_RIGGABLE）"
    res["pose_guess"] = pose

    if side and side.exists():
        s2 = silhouette(side)
        if s2:
            sx0, sy0, sx1, sy1 = s2["box"]
            side_w = sx1 - sx0 + 1
            side_h = sy1 - sy0 + 1
            res["side_aspect_w_over_h"] = round(side_w / side_h, 3)
            res["side_over_front_width"] = round(side_w / max(1, x1 - x0 + 1), 3)
    return res


def main() -> int:
    if len(sys.argv) < 2:
        print(__doc__)
        return 2
    front = Path(sys.argv[1])
    side = None
    if "--side" in sys.argv:
        side = Path(sys.argv[sys.argv.index("--side") + 1])
    r = analyze(front, side)
    for k, v in r.items():
        print(f"  {k}: {v}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
