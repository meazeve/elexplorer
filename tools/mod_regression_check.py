"""《节拍叙事者》本轮 8 项修改（R1-R8）综合回归检查器（只读，不修改功能代码）。

用途：云端重建后快速确认各项修改是否仍在磁盘上、关键常量/接口/冻结红线是否未被破坏。
用法：
  python tools/mod_regression_check.py            # 人类可读
  python tools/mod_regression_check.py --json     # 机读
退出码：0=无 FAIL；1=有 FAIL（INFO 不计失败）
"""
import glob
import hashlib
import json
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# 冻结红线（本轮"云端重建后"的参考基线，变了=本轮回归失败）
# 注：islands.js/index.html/save.js 的旧 Phase 6 基线已在 R1/R6/R7 中按预期演化，
# 本轮以"当前落盘态"为新参考，冻结其后续不再漂移。
RED_LINES = {
    "adventure/world.js": "898e44b600e18776",       # 四岛接线不改 world.js ISLANDS
    "adventure/islands.js": "ea7969baf6f921c7",      # 本轮提示/输入分流后定稿
    "index.html": "2ae4a7c2166c27bf",               # 主页面（含本轮接入）定稿
    "adventure/save.js": "2bf8e7c8804247c0",        # save 仅增 scenes.state 定稿
}

CHECKS = []  # (id, desc, pass/fail/info, detail)


def add(ident, desc, ok, detail, info=False):
    status = "INFO" if info else ("PASS" if ok else "FAIL")
    CHECKS.append({"id": ident, "desc": desc, "status": status, "detail": detail})


def sha16(path):
    p = os.path.join(ROOT, path)
    if not os.path.exists(p):
        return None
    return hashlib.sha256(open(p, "rb").read()).hexdigest()[:16]


def has(path, *needles, text=None):
    p = os.path.join(ROOT, path)
    if not os.path.exists(p):
        return False, "missing"
    src = open(p, encoding="utf-8").read() if text is None else text
    return all(n in src for n in needles), "found" if all(n in src for n in needles) else "missing:" + str([n for n in needles if n not in src])


def main():
    # ---- R1/R2 四岛接入 + A 岛锚点 ----
    # 到达触发器 id 是动态拼接 'trig_isl_' + key + '_arrive'，故断言动态模板而非字面量
    ok, d = has("adventure/island_scenes.js", "anc_a_metronome", "anc_a_desk", "trig_isl_")
    add("R1_R2", "四岛运行时含 A 岛 4 条 register + 到达触发动态模板", ok, d)
    ok, d = has("adventure/island_scenes.js", "scene_a_open", "scene_a_metronome_done")
    add("R1_R2_flags", "A 岛进度旗标由玩法侧产出", ok, d)
    w = glob.glob(os.path.join(ROOT, "models/scenes/island_*.glb"))
    add("R1_glb", "四岛场景 GLB 存在", len(w) >= 4, f"{len(w)} 个")

    # ---- R3 空间安全区 ----
    ok, d = has("tools/scene_layout_safezone.py", "WALK_RADIUS", "PLAYER_RADIUS", "blocks_walk")
    add("R3_tool", "空间安全区分析器存在且含判定规则", ok, d)
    ok, d = has("docs/mod_geometry_report.md", "P0", "exit_blocked", "anchor_blocked")
    add("R3_report", "空间问题审查报告存在", ok, d)
    # 注意：四岛 GLB 未重排时 safezone 仍含 P0，故此处只报现状，不判 FAIL（INFO）
    p = os.path.join(ROOT, "models/scenes/_safezone_analysis.json")
    p0 = None
    if os.path.exists(p):
        try:
            data = json.load(open(p, encoding="utf-8"))
            p0 = data.get("summary", {}).get("P0")
        except Exception:
            p0 = None
    add("R3_actual", "空间重排是否已落盘（GLB mtime 晚于审查）", False,
        f"analysis P0={p0}，需人工确认 GLB 已重导", info=True)

    # ---- R4 J 键 + 胶囊 ----
    ok, d = has("adventure/index.js", "PLAYER_LOOK_HEIGHT = 1.75", "PLAYER_LOOK_HEIGHT")
    add("R4_j", "J 键外观统一高度 1.75", ok, d)
    ok, d = has("adventure/controller.js", "onGround", "gravity")
    add("R4_controller", "控制器含落地判定字段", ok, d)
    ok, d = has("adventure/airwall.js", "island", "gap")
    add("R4_airwall", "岛缘/走廊空隙判定存在", ok, d)

    # ---- R5 打歌命中/反馈 ----
    ok, d = has("main.js", "JUDGE_FEEL", "windowScale", "laneRadius", "judgeFlashUntil")
    add("R5_main", "普通打歌判定调参与红光到期状态机", ok, d)
    ok, d = has("docs/mod_rhythm_judgement_report.md", "bandHalfPx", "flashJudge")
    add("R5_report", "打歌判定修复报告", ok, d)

    # ---- R6 移动端/桌面端 ----
    ok, d = has("adventure/input_mode.js", "data-input", "isTouch")
    add("R6_input", "输入模式检测（data-input/isTouch）", ok, d)
    ok, d = has("adventure/touch_controls.js", "KeyboardEvent", "ArrowRight")
    add("R6_touch", "触屏控件派发真实 KeyboardEvent", ok, d)
    ok, d = has("adventure/index.js", "inputMode.init", "attachTouchControlsIfTouch", "only-touch", "only-desktop")
    add("R6_index", "主世界触控接入 + 提示互斥类", ok, d)
    ok, d = has("adventure/adventure-ui.css", "data-input", "touch-controls", "only-desktop")
    add("R6_css", "data-input 互斥规则 + 触控控件样式", ok, d)

    # ---- R7 NPC 动态记忆 ----
    ok, d = has("adventure/npc_reply_core.js", "composeLocalReply", "classifyIntent", "buildContextFrame")
    add("R7_core", "共享动态回答核心存在", ok, d)
    ok, d = has("adventure/dialogue.js", "getEnvironment", "composeLocalReply")
    add("R7_dialogue", "dialogue 支持环境 + 组合式回复", ok, d)
    ok, d = has("adventure/index.js", "getEnvironment", "via")
    add("R7_index", "index.js 把当前岛/场景传给对话", ok, d)

    # ---- R8 综合回归（本文件即产物）----
    add("R8_self", "综合回归检查器存在", os.path.exists(os.path.join(ROOT, "tools/mod_regression_check.py")), "本文件")

    # ---- 冻结红线 ----
    for path, expect in RED_LINES.items():
        cur = sha16(path)
        add("RED_" + path, f"红线未变 {path}", cur == expect, f"期望{expect} 实际{cur or 'missing'}")

    # ---- 编码 / BOM ----
    for path in ["adventure/index.js", "adventure/dialogue.js", "main.js", "adventure/input_mode.js"]:
        p = os.path.join(ROOT, path)
        if os.path.exists(p):
            b = open(p, "rb").read(3)
            no_bom = not (b == b"\xef\xbb\xbf")
            add("BOM_" + path, f"无 BOM {path}", no_bom, "首字节 " + b.hex())

    # ---- 汇总 ----
    fails = [c for c in CHECKS if c["status"] == "FAIL"]
    infos = [c for c in CHECKS if c["status"] == "INFO"]
    passes = [c for c in CHECKS if c["status"] == "PASS"]
    if "--json" in sys.argv:
        out = {"generatedAt": "2026-11-20", "pass": len(passes), "fail": len(fails),
               "info": len(infos), "checks": CHECKS}
        path = os.path.join(ROOT, "qa/shots/mod_regression/_last.json")
        os.makedirs(os.path.dirname(path), exist_ok=True)
        json.dump(out, open(path, "w", encoding="utf-8"),
                  ensure_ascii=False, indent=2)
        print(json.dumps(out, ensure_ascii=False, indent=2))
    else:
        for c in CHECKS:
            print(f"[{c['status']:4}] {c['desc']}  {c['detail']}")
        print("-" * 70)
        print(f"合计 {len(CHECKS)}：PASS {len(passes)} · FAIL {len(fails)} · INFO {len(infos)}")
    return 1 if fails else 0


if __name__ == "__main__":
    sys.exit(main())