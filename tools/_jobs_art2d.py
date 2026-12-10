"""art2d 出图任务定义（提示词原文集中在这里，便于复现与写进 manifest）。

产出命名（Lead 定的规格，不得改动）：
  A 扩展地图  40_island_platform_hero / 41_island_platform_top / 42_island_platform_side
  B 新 NPC    50_newnpc_front / 51_newnpc_side / 52_newnpc_back / 53_newnpc_concept(3/4 视角)
  C 换装      60_outfit_luxi / 61_outfit_aliu / 62_outfit_lingyue
  附加        54_newnpc_threequarter（直接取自 NPC 三视 sheet 的第 1 栏，供 gen3d 当首图）
              _wip/outfit_mat_* 纯服装材质参考（给材质重绘用，无头无手）

硬约束（来自 gen3d 实测，必须遵守）：
  * A-Pose：手臂自然垂下、微开 15~30°、掌心朝内；前伸/交叉/叉腰会 MODEL_NOT_RIGGABLE
  * 纯白底、单主体、无地面、无投影、无文字标注
  * 四周留白 >= 4%（贴边会被裁掉，重建缺件）
  * 材质/光影要写实可辨，不要平涂色块（否则 3D 贴图发灰）
  * 腿脚不能被裙摆/道具完全遮住
  * 换装走材质重绘：单主体白底、材质纹理清晰、写色号、不画脸

用法: python tools/_jobs_art2d.py <batch名>
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

WIP = "assets/concept/_wip"

# ================================================================ 风格锚点
# 取自 01/03/04（三少女三视图）与 10/15（浮空遗迹 / 世界地图）的共同语汇：
#   二次元赛璐璐 + 细线描边 + 银白/月白为底 + 青蓝(#6fe6ff)发光描边 + 深靛蓝阴影
#   但按 gen3d 要求，材质要"可辨"：在赛璐璐基底下加入织物纹理/皮革光泽/金属高光
STYLE_CHAR = (
    "anime cel-shaded game character art with clean thin ink lineart and crisp two-tone cel "
    "shading, moon-white and cool grey base palette, luminescent cyan (#6fe6ff) rim-light "
    "accents, deep indigo (#1b2340) shadows, "
    "materials rendered with readable detail: visible woven fabric texture, matte cotton, "
    "soft leather sheen, brushed brass specular highlights, hair strands individually drawn, "
    "professional character-sheet quality, 7-head proportion, slender 1.6 m build, "
    "correct human anatomy with five fingers"
)

STYLE_ISLAND = (
    "stylized anime cel-shaded game environment art, clean thin lineart, crisp two-tone cel "
    "shading, pale weathered white-grey marble slab stone with visible cracks and grain, "
    "layered grey-violet rock strata with readable angular facets, luminescent cyan "
    "(#6fe6ff) glowing musical stave lines and runic circuitry, deep indigo-violet shadows, "
    "readable surface material detail: stone pitting, moss dust, chipped edges, "
    "matte painterly finish"
)

# 背景/留白/无投影：gen3d 实测"贴边=188分 vs 居中=10分"，所以留白写死
BG_CLEAN = (
    "pure flat white seamless studio background (#ffffff), completely empty background, "
    "no ground plane, no floor, no cast shadow, no drop shadow, no reflection, no vignette, "
    "no gradient, no scenery, no props around the subject, "
    "the subject sits fully inside the frame with at least 8% empty white margin on the left, "
    "right, top and bottom edges, nothing is cropped or touching the image border"
)

NEG_BASE = (
    "text, words, letters, watermark, signature, logo, labels, arrows, measurement lines, "
    "UI overlay, border, frame, grid, multiple characters, multiple objects, duplication, "
    "ground shadow, cast shadow, floor, reflection, cropped feet, cut off head, "
    "extra limbs, extra fingers, deformed hands, mutated anatomy, blurry, lowres, "
    "flat untextured color blocks, photorealistic photo"
)

ISLAND_BODY = (
    "a single large floating island game asset, one object only: a broad flat circular "
    "walkable plateau on top surfaced with cracked pale marble paving slabs, a ring of broken "
    "fluted ancient pillars standing around the rim, glowing cyan five-line musical stave "
    "ribbons and a large glowing cyan runic circle inscribed across the plateau, "
    "below the plateau the island continues as layered strata of grey-violet rock tapering to "
    "a jagged weathered point, with several detached hanging rock shards floating underneath, "
    "faint grey-white mist wisps clinging to the rim edge, "
    "the body is monumental and heavy, silhouette clearly readable"
)

# 新 NPC：守谱人 铎（Duo）
NPC_NAME_CN = "铎"
NPC_TITLE_CN = "守谱人"
NPC_LOOK = (
    "one single anime girl, the Stavekeeper named Duo, age-18 build, 1.6 m tall, "
    "exactly 7-head proportion, "
    "short silver-white bob haircut with one long thin side braid on her left, the braid tied "
    "with a small brushed-brass tuning fork, pale moon-blue eyes, calm composed expression, "
    "her forearms wrapped in cream cloth bandages with graphite smudges, "
    "a deep indigo (#1b2340) high-collared conductor's long coat reaching mid-calf, "
    "cream (#efe6d2) inner robe underneath, five parallel luminescent cyan (#6fe6ff) stave "
    "lines running down the coat's left front panel, small brushed-brass buttons, "
    "a worn dark leather satchel strap across her body holding rolled torn sheet-music "
    "fragments, white cotton gloves with graphite-stained fingertips, "
    "dark indigo knee-high boots with a small treble-clef motif and a low heel, "
    "wearing on her chest a brass tuning-fork pendant next to a broken cracked "
    "musical-note pendant made of three shards"
)

# A-Pose：手臂微开 15~30°、掌心朝内、脚可见（gen3d 绑骨硬门槛）
A_POSE = (
    "standing in a strict A-pose: body facing the camera, back straight, shoulders relaxed, "
    "both arms hanging down naturally at her sides angled outward about 20 degrees away from "
    "the torso, elbows straight, palms facing inward toward her thighs, five fingers separated "
    "and visible, both legs straight and together, both feet flat and fully visible, "
    "no crossed arms, no hands on hips, no arm reaching forward, "
    "full body from top of head to soles of feet visible in frame"
)


# ================================================================ A 浮空岛
DIVIDER = (
    "The canvas is divided into exactly three equal vertical panels by two thin, straight, "
    "light grey vertical divider lines running from the top edge to the bottom edge of the "
    "canvas, at one third and two thirds of the width. Inside each panel there is exactly ONE "
    "view and nothing else. Each view is scaled to about 80% of the panel height, leaving "
    "clear empty white space above the head and below the feet, and it never touches the "
    "panel divider lines or the outer canvas border. Exactly three views total, never four."
)


def island_sheet_prompt() -> str:
    return (
        f"{STYLE_ISLAND}. Object turnaround reference sheet on one wide horizontal canvas. "
        f"{DIVIDER} "
        f"PANEL 1 (left): the single floating island seen in three-quarter view from about 30 "
        f"degrees above the horizon; "
        f"PANEL 2 (middle): the same island seen in straight top-down orthographic plan view, "
        f"its circular plateau reading as a clean disc; "
        f"PANEL 3 (right): the same island seen in orthographic side view, showing the plateau "
        f"thickness and the rock shards hanging beneath. {ISLAND_BODY}. "
        f"Even soft studio lighting. {BG_CLEAN}"
    )


def npc_sheet_prompt() -> str:
    return (
        f"{STYLE_CHAR}. Character turnaround reference sheet on one wide horizontal canvas. "
        f"{DIVIDER} "
        f"PANEL 1 (left): front view facing the camera; "
        f"PANEL 2 (middle): pure side profile view, body turned 90 degrees, facing left; "
        f"PANEL 3 (right): back view. "
        f"Identical design, identical colours, identical body height and identical head size "
        f"in all three panels. {NPC_LOOK}. {A_POSE}. "
        f"Even soft studio lighting, gentle ambient fill. {BG_CLEAN}"
    )


def npc_concept_prompt() -> str:
    """53：3/4 视角全身，gen3d 要的"首图"，同时验证设计方向。"""
    return (
        f"{STYLE_CHAR}. A single full-body character illustration of {NPC_LOOK}. "
        f"The camera looks at her from a three-quarter angle about 45 degrees off her front, "
        f"slight low angle so the whole silhouette reads clearly. {A_POSE}. "
        f"Soft directional studio light from upper left with a cool cyan rim light along her "
        f"right side and a faint violet fill from below, atmosphere of dust motes and a few "
        f"faint floating sheet-music fragments far behind her, slightly out of focus, "
        f"but the character herself is fully crisp and isolated. {BG_CLEAN}"
    )


# ================================================================ C 换装（材质重绘用）
def outfit_prompt(who: str) -> str:
    return (
        f"{STYLE_CHAR}. A single full-body character standing in a relaxed A-pose, "
        f"body facing the camera straight on, both arms hanging down at her sides angled "
        f"outward about 20 degrees, palms facing inward, legs straight together, both feet "
        f"visible, full body from top of head to soles of feet. {who} "
        f"Flat even diffuse studio lighting from the front, minimal shadows, colours and "
        f"fabric textures must read clearly and evenly across the whole costume, "
        f"no dramatic lighting, no dark mood lighting, no backlight rim, "
        f"every material property clearly visible: fabric weave, seams, stitching, "
        f"embroidery, leather grain, metal hardware. {BG_CLEAN}"
    )


OUTFIT_LUXI = (
    "The character is Luxi in her stage form: very long silver-white hair with blue-purple "
    "gradient tips, amethyst purple eyes, twin tails. "
    "She wears a newly designed 『校订者』conductor-tailcoat costume: a fitted deep navy "
    "(#1b2340) double-breasted tailcoat with long tails reaching the knee at the back, a "
    "crisp white high-collar shirt with a narrow cyan silk ribbon tie, "
    "asymmetric hem panel inlaid with alternating black and white piano-key blocks "
    "(#0d0d0d / #f5f5f5), luminescent cyan (#6fe6ff) piping along every seam and lapel edge, "
    "brushed brass buttons in a row, white opera gloves, a plaid charcoal-and-navy pleated "
    "skirt to mid-thigh, black patterned tights, and mid-calf black leather lace boots with a "
    "small silver treble-clef buckle. She wears a brass metronome-pendulum pendant and a "
    "broken cracked musical-note pendant made of three shards on a thin chain at her chest."
)

OUTFIT_ALIU = (
    "The character is Aliu: short messy orange hair with an undercut and a yellow streak, "
    "amber eyes, a tilted orange cap, a headset mic on one ear. "
    "She wears a newly designed 『夜场打碟手』busker costume: an oversized cropped varsity "
    "jacket in burnt orange (#e8722c) and off-white (#f2ede4) with chenille patch letters and "
    "graffiti scribbles, worn open over a fitted black band t-shirt printed with a distorted "
    "stave-line graphic in cyan (#6fe6ff), a rolled-hem dark denim mini skirt with a chain "
    "belt, a black-and-white striped cropped hoodie tied around her waist, "
    "black over-knee socks with two cyan stripes, chunky white-and-orange sneakers with "
    "marker scuffs, fingerless black gloves, a sticker-covered cassette on her hip, and a "
    "broken cracked musical-note pendant made of three shards at her collar."
)

OUTFIT_LINGYUE = (
    "The character is Lingyue: very long silver-white hair with a single side braid over her "
    "left shoulder, pale moon-blue eyes, gentle quiet expression. "
    "She wears a newly designed 『夜航听风』gown costume: a layered floor-length gown in mist "
    "blue (#a9c4d8) and cream (#efe6d2) gauze, with a high waisted fitted bodice embroidered "
    "with fine silver wave patterns and five parallel cyan (#6fe6ff) glowing stave lines "
    "running down the skirt, a translucent gauze shawl draped over both shoulders with "
    "embroidered wind-chime motifs, wide flowing bell sleeves, a woven silver cord belt with "
    "hanging glass beads, soft cream flat slippers with silver thread, a thin silver "
    "wind-chime bracelet on her right wrist, and a broken cracked musical-note pendant made of "
    "three shards on a fine chain at her neck."
)

MAT_SUFFIX = (
    "Show ONLY the costume itself worn on an invisible mannequin: no head, no face, no hair, "
    "no hands, no skin, just the garments and accessories floating in a neutral A-pose "
    "arrangement, spread flat and fully unobstructed so every fabric texture, seam, stitch, "
    "embroidery and hardware detail is clearly legible. Front view, flat even lighting."
)


def _job(out, prompt, *, size, seed, note, model="Tongyi-MAI/Z-Image-Turbo"):
    return {"out": out, "prompt": prompt, "negative": NEG_BASE, "model": model,
            "size": size, "seed": seed, "note": note}


def jobs_batch2() -> list[dict]:
    """A 浮空岛三视图 + B 新 NPC 三视图 + 53 的 3/4 视图。"""
    return [
        _job(f"{WIP}/_island_sheet_v1.png", island_sheet_prompt(), size="2048x1024",
             seed=20261116, note="island turnaround sheet cand1"),
        _job(f"{WIP}/_island_sheet_v2.png", island_sheet_prompt(), size="2048x1024",
             seed=428, note="island turnaround sheet cand2"),
        _job(f"{WIP}/_npc_sheet_v1.png", npc_sheet_prompt(), size="2048x1024",
             seed=428, note="npc turnaround sheet cand1"),
        _job(f"{WIP}/_npc_sheet_v2.png", npc_sheet_prompt(), size="2048x1024",
             seed=4288, note="npc turnaround sheet cand2"),
        _job(f"{WIP}/_npc_34_v1.png", npc_concept_prompt(), size="1024x1536",
             seed=428, note="53 concept 3/4 view"),
    ]


def jobs_batch3() -> list[dict]:
    """C 换装：每人 1 张全身（交付）+ 1 张纯服装材质参考（给材质重绘）。"""
    return [
        _job("assets/concept/60_outfit_luxi.png", outfit_prompt(OUTFIT_LUXI),
             size="1024x1536", seed=6001, note="outfit luxi"),
        _job("assets/concept/61_outfit_aliu.png", outfit_prompt(OUTFIT_ALIU),
             size="1024x1536", seed=6002, note="outfit aliu"),
        _job("assets/concept/62_outfit_lingyue.png", outfit_prompt(OUTFIT_LINGYUE),
             size="1024x1536", seed=6003, note="outfit lingyue"),
        _job(f"{WIP}/outfit_mat_luxi.png", outfit_prompt(OUTFIT_LUXI) + " " + MAT_SUFFIX,
             size="1024x1536", seed=6101, note="repaint material ref luxi"),
        _job(f"{WIP}/outfit_mat_aliu.png", outfit_prompt(OUTFIT_ALIU) + " " + MAT_SUFFIX,
             size="1024x1536", seed=6102, note="repaint material ref aliu"),
        _job(f"{WIP}/outfit_mat_lingyue.png", outfit_prompt(OUTFIT_LINGYUE) + " " + MAT_SUFFIX,
             size="1024x1536", seed=6103, note="repaint material ref lingyue"),
    ]


BATCHES = {"batch2": jobs_batch2, "batch3": jobs_batch3}


def main() -> int:
    name = sys.argv[1] if len(sys.argv) > 1 else "batch2"
    jobs = BATCHES[name]()
    Path(WIP).mkdir(parents=True, exist_ok=True)
    out = Path(f"tools/_jobs_{name}.json")
    out.write_text(json.dumps(jobs, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"写入 {out}（{len(jobs)} 个任务）")
    for j in jobs:
        print(" -", Path(j["out"]).name, "|", j.get("model"), j.get("size"), "seed", j.get("seed"))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
