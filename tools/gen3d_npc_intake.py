"""新 NPC 从「原始 GLB」到「可绑骨候选」的一键验收流水线。

用途：每拿到一版新 NPC 的生成结果，用同一条流水线跑完，
输出一份可对比的 JSON，避免每次手工敲命令或凭印象判断"这版比上版好"。

步骤：
  1. 形状画像（profile）：尺寸 / 高宽比 / 9 层水平半径 → 判断是否直立人形
  2. 归一化（mode=stele 复用）：总高压到目标、底面 y=0、XZ 居中
  3. 落地复核（measure）：从 GLB 重新读取，确认 min.y≈0、中心≈0
  4. 输出结构化结论，供 manifest/报告引用

用法：
  python tools/gen3d_npc_intake.py --in raw.glb --out norm.glb [--height 1.7]
"""
from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys

BLENDER = r"D:\Program Files\Blender Foundation\Blender 5.3\blender.exe"
PROJ = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
POST = os.path.join(PROJ, "tools", "gen3d_blender_post.py")


def run_blender(args):
    cmd = [BLENDER, "-b", "--factory-startup", "--python", POST, "--"] + args
    proc = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace")
    return proc


def load_json(path):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return None


def judge_profile(p):
    """把 profile 结果翻译成"是否像直立人形"的判据。

    注意：**不能用高宽比当主判据**。张开手臂的 T-Pose/A-Pose 臂展很大，
    高宽比天然会降到 1.2~1.5（本轮实测：npc5 绑骨姿态 1.213），
    而它恰恰是我们最想要的姿态。第一版判据因为把高宽比当门槛，
    把这个人形误判成"糊成团"，已修正。

    真正可靠的人形特征（与姿态无关）：
      1. 头明显收窄：顶部半径 / 髋部半径 < 0.75
      2. 腰部收窄：最小腰半径 / 髋部半径 < 0.85
      3. 下半身有支撑：脚部（最低层）半径 > 0
      4. 最宽层出现在中上部（肩/臂），而不是底部（那是墩子不是人）
    """
    size = p.get("size_xyz") or [0, 0, 0]
    hw = p.get("height_over_width")
    layers = p.get("layers_from_bottom") or []
    radii = [l.get("r_p50") or 0 for l in layers]
    radii_p95 = [l.get("r_p95") or 0 for l in layers]
    out = {"size_xyz": size, "height_over_width": hw, "layer_radii": radii,
           "layer_radii_p95": radii_p95}
    issues = []

    if len(radii) >= 6:
        head = min(radii[-3:]) if len(radii) >= 3 else radii[-1]
        foot = radii[0]
        hip = max(radii[1:4])
        waist = min(radii[2:6])
        widest_idx = int(max(range(len(radii_p95)), key=lambda i: radii_p95[i]))
        widest_layer_frac = widest_idx / max(1, len(radii) - 1)

        out["head_over_hip"] = round(head / max(1e-6, hip), 3)
        out["waist_over_hip"] = round(waist / max(1e-6, hip), 3)
        out["widest_layer_height_frac"] = round(widest_layer_frac, 2)

        if out["head_over_hip"] > 0.75:
            issues.append(f"头部未收窄（head/hip={out['head_over_hip']}，人形应 <0.75）")
        if out["waist_over_hip"] > 0.85:
            issues.append(f"腰部未收窄（waist/hip={out['waist_over_hip']}，人形应 <0.85）")
        if foot <= 0.02:
            issues.append(f"底部半径过小（{foot:.3f}），可能没有脚")
        # 最宽层应在身高 45%~90% 之间（肩/臂高度）；若在最底部说明是个墩子
        if not (0.45 <= widest_layer_frac <= 0.92):
            issues.append(f"最宽层位于身高 {widest_layer_frac:.0%} 处，"
                          f"不像是肩/臂（人形通常 55%~90%）")

        # 臂展特征：肩部 p95 明显大于髋部，说明手臂张开（这是绑骨想要的，不是缺陷）
        shoulder_p95 = radii_p95[6] if len(radii_p95) > 6 else 0
        hip_p95 = max(radii_p95[1:4]) if len(radii_p95) >= 4 else 0
        out["shoulder_p95_over_hip_p95"] = round(shoulder_p95 / max(1e-6, hip_p95), 3)
        out["arms_spread"] = out["shoulder_p95_over_hip_p95"] > 1.3

    out["looks_humanoid"] = len(issues) == 0
    out["issues"] = issues
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--in", dest="src", required=True)
    ap.add_argument("--out", dest="dst", required=True)
    ap.add_argument("--height", type=float, default=1.7)
    ap.add_argument("--json", dest="report", default=None)
    args = ap.parse_args()

    src = os.path.abspath(args.src)
    dst = os.path.abspath(args.dst)
    tmp_profile = dst + ".profile.json"
    tmp_measure = dst + ".measure.json"
    result = {"input": src, "output": dst, "target_height": args.height}

    # 1) 形状画像
    run_blender(["--in", src, "--mode", "profile", "--json", tmp_profile, "--no-export"])
    prof = load_json(tmp_profile)
    if prof:
        result["profile"] = prof
        result["humanoid_judgement"] = judge_profile(prof)
    else:
        result["profile"] = None
        result["humanoid_judgement"] = {"looks_humanoid": False, "issues": ["profile 未产出"]}

    # 2) 归一化（复用 stele 模式：总高压到目标 + 底面 0 + XZ 居中）
    run_blender(["--in", src, "--out", dst, "--mode", "stele",
                 "--height", str(args.height), "--json", tmp_measure])
    meas = load_json(tmp_measure)
    result["normalized"] = meas
    if not meas:
        result["ok"] = False
        print(json.dumps(result, ensure_ascii=False, indent=1))
        return 1

    # 3) 落地复核
    bmin = meas.get("bbox_min") or [0, 0, 0]
    bmax = meas.get("bbox_max") or [0, 0, 0]
    cxz = meas.get("center_xz") or [1, 1]
    checks = {
        "min_y_is_zero": abs(bmin[2]) < 1e-4,
        "height_matches": abs((bmax[2] - bmin[2]) - args.height) < 1e-3,
        "centered_xz": abs(cxz[0]) < 1e-4 and abs(cxz[1]) < 1e-4,
    }
    result["checks"] = checks
    result["ok"] = all(checks.values()) and result["humanoid_judgement"].get("looks_humanoid", False)

    if args.report:
        with open(args.report, "w", encoding="utf-8") as f:
            json.dump(result, f, ensure_ascii=False, indent=2)
    print(json.dumps(result, ensure_ascii=False, indent=1))
    return 0 if result["ok"] else 2


if __name__ == "__main__":
    sys.exit(main())
