"""新 NPC「铎」三视图 —— v2（按 gen3d 实测的可绑骨标准重做）。

为什么重做（实测证据，不是猜）：
  auto-rig 对 v1 返回 MODEL_NOT_RIGGABLE：
    "主体为类人形角色，但双臂下垂，不符合可绑骨的 T-Pose 或 A-Pose 基础站姿要求。"
  注意方向变了：项目历史踩的是"手臂前伸"不合格，现在是"双臂下垂"也不合格 ——
  服务端要的是**手臂明显张开**的 T-Pose 或 45° A-Pose。

  另一个关键推断（gen3d 给出）：v1 的剪影分离度（89%、间隙 74px）并不比
  已知绑骨成功的律析（100%、71px）差，但 3D 里被拒 —— 最可能是**长外套**在
  实际网格上把手臂与躯干连成一体（2D 有缝、3D 无缝）。
  所以 v2 设计上必须：
    1) 手臂张开 >=45°，与躯干之间有明确空档
    2) **去掉长风衣/宽袖/披风**，改成短上衣 + 裸臂 + 窄护腕

产出：
  _wip/_npcv2_a45_{seed}.png   A-Pose 45°，1536x1024（4 视图 sheet）
  _wip/_npcv2_tpose_{seed}.png 真 T-Pose，1536x1024（4 视图 sheet）
"""
from __future__ import annotations

import json
import sys

sys.path.insert(0, "tools")
from _jobs_art2d import BG_CLEAN, NEG_BASE, STYLE_CHAR  # noqa: E402

# ---- v2 服装：短款、裸臂、窄护腕。刻意避开任何会包住上臂的形制 ----
LOOK_V2 = (
    "one single anime girl, the Stavekeeper named Duo, age-18 build, 1.6 m tall, "
    "exactly 7-head proportion, "
    "short silver-white bob haircut with one long thin side braid on her left, the braid tied "
    "with a small brushed-brass tuning fork, pale moon-blue eyes, calm composed expression, "
    "OUTFIT — a fitted deep indigo (#1b2340) cropped jacket with a high collar that ends at her "
    "waist, worn open, with NO long coat, NO tailcoat, NO cape, NO poncho, NO wide sleeves; "
    "underneath a fitted cream (#efe6d2) sleeveless bodice; "
    "her arms are completely BARE and exposed from the shoulder to the wrist, with no sleeve and "
    "no cloth covering them, except two narrow cream cloth wraps around her forearms only; "
    "white cotton gloves with graphite-stained fingertips on both hands; "
    "five parallel luminescent cyan (#6fe6ff) stave lines running vertically down the front of "
    "the fitted bodice; small brushed-brass buttons; "
    "a knee-length pleated indigo skirt; dark indigo knee-high lace boots with a small treble-clef "
    "motif and a low heel; "
    "a small worn dark leather satchel on her right hip held by one thin thin strap over her left "
    "shoulder; "
    "wearing on her chest a brass tuning-fork pendant next to a broken cracked musical-note "
    "pendant made of three shards"
)

# ---- A-Pose 45°：手臂明显张开、与腰侧有可见空档 ----
APOSE45 = (
    "standing in a wide A-pose: both arms straight, held out and down at exactly 45 degrees from "
    "her torso (a clear diagonal line from each shoulder to each hand), both hands well away from "
    "her hips and thighs, with a LARGE clearly visible empty gap between each arm and the side of "
    "her body, palms facing forward, all five fingers separated and spread slightly, "
    "shoulders level, both legs straight and slightly apart, both feet flat and fully visible, "
    "no crossed arms, no hands on hips, no arms touching the body, "
    "full body from top of head to soles of feet visible"
)

# ---- 真 T-Pose：手臂水平张开（服务端最没有歧义的姿势）----
TPOSE = (
    "standing in a strict T-pose: both arms held perfectly straight out horizontally to the "
    "sides at shoulder height, forming a clean letter T, arms fully extended and level, "
    "palms facing down, all five fingers separated and spread slightly, shoulders level, "
    "legs straight and together, both feet flat and fully visible, "
    "no crossed arms, no hands on hips, no arms touching the body, "
    "full body from top of head to hands and feet visible"
)

DIV4 = (
    "The canvas is divided into exactly four equal vertical panels by three thin, straight, "
    "light grey vertical divider lines running from the top edge to the bottom edge, at one "
    "quarter, one half and three quarters of the width. Inside each panel there is exactly ONE "
    "full-body view of the same character and nothing else. Each figure fits inside its panel "
    "with clear empty white space above the head and below the feet, and never touches the "
    "divider lines or the outer border. Exactly four views total, never five."
)


def sheet(pose: str) -> str:
    return (
        f"{STYLE_CHAR}. Character turnaround reference sheet on one wide horizontal canvas. {DIV4} "
        f"PANEL 1 (leftmost): front view facing the camera. "
        f"PANEL 2: pure side profile view, body turned 90 degrees, facing left. "
        f"PANEL 3: back view. "
        f"PANEL 4 (rightmost): three-quarter view turned about 45 degrees. "
        f"Identical design, identical colours, identical body height and head size in all four "
        f"panels. {LOOK_V2}. {pose}. "
        f"Even soft studio lighting, gentle ambient fill. {BG_CLEAN}"
    )


def main() -> int:
    jobs = []
    for s in (8101, 8102, 8103):
        jobs.append({
            "out": f"assets/concept/_wip/_npcv2_a45_{s}.png", "prompt": sheet(APOSE45),
            "negative": NEG_BASE, "model": "Tongyi-MAI/Z-Image-Turbo", "size": "2048x1024",
            "seed": s, "note": f"NPC v2 A-pose45 sheet seed {s}",
        })
    for s in (8201, 8202):
        jobs.append({
            "out": f"assets/concept/_wip/_npcv2_tpose_{s}.png", "prompt": sheet(TPOSE),
            "negative": NEG_BASE, "model": "Tongyi-MAI/Z-Image-Turbo", "size": "2048x1024",
            "seed": s, "note": f"NPC v2 T-pose sheet seed {s}",
        })
    out = "tools/_jobs_batch7.json"
    open(out, "w", encoding="utf-8").write(json.dumps(jobs, ensure_ascii=False, indent=1))
    print("写入", out, len(jobs), "个任务")
    for j in jobs:
        print(" -", j["out"].split("/")[-1], j["size"], "seed", j["seed"])
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
