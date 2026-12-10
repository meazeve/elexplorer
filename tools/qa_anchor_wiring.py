"""art2d —— 四岛锚点接线的独立验收检查（Phase 6）

用途：webgl 交付「20 条锚点已接线」后，用它按 `models/scenes/layout/anchor_wiring.json`
那份规格**独立核对**，不依赖 webgl 的自测结论。

设计原则：**只读**（不写任何被验文件），且能区分两件事——
  · FAIL        ：做了但做错（坐标口径错、tier 错、旗标分工错……）
  · NOT_IMPLEMENTED：还没做到这一步（m0 阶段只有入口，锚点未接）

检查项（对应 Lead 指定的 5 条）：
  A. 坐标口径：16 条 register 的 anchor 必须等于 anchors 表的 world_pos（= [x, z, -y]），
     而不是 pos 原值；triggers 的区域必须用 binds.box_three（y 区间已取负互换）。
  B. trigger AABB：4 条到达锚点的 min/max 必须等于 box_three。
  C. 旗标分工：进度类旗标（scene_a_open 等）只能由玩法结算产出，剧本不得产出。
  D. needs_hook：3 条（inventory 2 条 + DJ 难度 1 条）是否真接上；
     inventory 必须复用既有 save key `inventory.counts`，不许新增 save key。
  E. tier 档位：main/pickup/side/ambient 必须与规格一致（防"全写 main"导致拾取抢主线）。

用法：
  python tools/qa_anchor_wiring.py            # 人类可读报告
  python tools/qa_anchor_wiring.py --json     # 机读
退出码：0 = 全部 PASS 或仅 NOT_IMPLEMENTED；1 = 存在 FAIL
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
WIRING = ROOT / "models/scenes/layout/anchor_wiring.json"
ANCHORS = ROOT / "models/scenes/layout/interaction_anchors.json"


def _apply_root_override() -> None:
    """--root <dir>：对着别的目录跑（用于自测本脚本是否会真的报错）。"""
    global ROOT, WIRING, ANCHORS
    if "--root" in sys.argv:
        ROOT = Path(sys.argv[sys.argv.index("--root") + 1]).resolve()
        WIRING = ROOT / "models/scenes/layout/anchor_wiring.json"
        ANCHORS = ROOT / "models/scenes/layout/interaction_anchors.json"

# 参与接线/可能误用坐标的运行时文件（只读）
RUNTIME_FILES = [
    "adventure/island_scenes.js",
    "adventure/islands_integration.js",
    "adventure/islands.js",
    "adventure/index.js",
    "adventure/interaction.js",
    "adventure/triggers.js",
]

PROGRESS_FLAGS = {
    "scene_a_metronome_done", "scene_a_open", "scene_b_warmup_done", "scene_b_clear",
    "scene_c_clue", "scene_c_order_213", "scene_d_gate_open", "scene_d_boss_clear",
}

PASS, FAIL, TODO, SKIP = "PASS", "FAIL", "NOT_IMPLEMENTED", "SKIP"


def read(p: Path) -> str:
    return p.read_text(encoding="utf-8", errors="replace") if p.exists() else ""


def strip_comments(js: str) -> str:
    """去掉 // 与 /* */ 注释，避免注释里的示例代码被当成实现。"""
    js = re.sub(r"/\*.*?\*/", "", js, flags=re.S)
    js = re.sub(r"(?m)^\s*//.*$", "", js)
    js = re.sub(r"\s//[^\n'\"]*$", "", js, flags=re.M)
    return js


def main() -> int:
    _apply_root_override()
    as_json = "--json" in sys.argv
    W = json.loads(WIRING.read_text(encoding="utf-8"))
    A = json.loads(ANCHORS.read_text(encoding="utf-8"))
    by_id = {a["id"]: a for a in A["anchors"]}
    entries = [e for i in W["islands"] for e in i["anchors"]]
    reg = [e for e in entries if e["wiring"]["api"] == "interaction.register"]
    trg = [e for e in entries if e["wiring"]["api"] == "triggers.add"]

    files = {rel: read(ROOT / rel) for rel in RUNTIME_FILES}
    code = {rel: strip_comments(src) for rel, src in files.items()}
    joined = "\n".join(code.values())

    rows: list[dict] = []

    def add(item, verdict, detail):
        rows.append({"item": item, "verdict": verdict, "detail": detail})

    # ---------------------------------------------------------------- 规格自检
    # （先验自己的表没问题，否则后面都在验错的基准上）
    spec_bad = []
    for e in reg:
        wp = by_id[e["anchor_id"]]["world_pos"]
        a = e["wiring"]["kinds"]["anchor"]
        if [a["x"], a["y"], a["z"]] != wp:
            spec_bad.append(f'{e["anchor_id"]}: 表内 anchor != world_pos')
    for e in trg:
        bt = by_id[e["anchor_id"]]["binds"].get("box_three") or {}
        k = e["wiring"]["kinds"]
        if k["min"] != bt.get("min") or k["max"] != bt.get("max"):
            spec_bad.append(f'{e["anchor_id"]}: 表内 trigger 盒 != box_three')
    add("规格自检（anchor_wiring vs interaction_anchors）",
        FAIL if spec_bad else PASS,
        "; ".join(spec_bad) if spec_bad else f"{len(entries)} 条锚点、{len(reg)} register + {len(trg)} trigger 全部自洽")

    # ---------------------------------------------------------------- A. 坐标口径
    is_formula_ok = {}
    for rel, src in code.items():
        if "anchorToWorld" in src:
            m = re.search(r"function anchorToWorld\([^)]*\)\s*\{(.{0,400}?)\n\s*\}", src, re.S)
            if m:
                body = m.group(1)
                z_neg = bool(re.search(r"z:\s*-\s*\(?\s*Number\(\s*pos\[1\]", body)
                             or re.search(r"z:\s*-\s*\(?\s*pos\[1\]", body)
                             or re.search(r"z:\s*-\s*\(?\s*Number\(pos\[1\]", body))
                # y 必须取 pos[2]；允许带可选高度覆盖（island_scenes.js 的 height 参数写法）
                y_ok = bool(re.search(r"y:\s*[^\n]*pos\[2\]", body))
                is_formula_ok[rel] = (z_neg, y_ok, body.strip()[:160])
    ok_rel = [r for r, v in is_formula_ok.items() if v[0] and v[1]]
    bad_rel = [r for r, v in is_formula_ok.items() if not (v[0] and v[1])]
    if bad_rel:
        add("A1 anchorToWorld 公式（three.z = -pos[1], three.y = pos[2]）", FAIL,
            "公式错: " + "; ".join(f"{r}: {is_formula_ok[r][2]}" for r in bad_rel))
    elif ok_rel:
        add("A1 anchorToWorld 公式（three.z = -pos[1], three.y = pos[2]）", PASS, "正确实现于: " + ", ".join(ok_rel))
    else:
        add("A1 anchorToWorld 公式", TODO, "未找到 anchorToWorld() 实现")

    # A2: 是否把 anchors 的 pos 原值直接当 three 坐标用（最危险的错法）。
    #     只在【锚点消费方】里查：island_scenes.js / islands_integration.js。
    #     不能扫 index.js —— 那里 `world.islands[].pos` 本身就是 three 坐标（tower 岛），是合法用法。
    ANCHOR_CONSUMERS = ["adventure/island_scenes.js", "adventure/islands_integration.js"]
    misuse = []
    for rel in ANCHOR_CONSUMERS:
        src = code.get(rel, "")
        # 形如 x: Number(a.pos[0]), y: a.pos[1], z: a.pos[2]  —— pos 原值直当 three 坐标
        for m in re.finditer(r"new THREE\.Vector3\([^)]*\.pos\[0\][^)]*\.pos\[1\][^)]*\)", src):
            misuse.append(f"{rel}: {m.group(0)[:80]}")
        for m in re.finditer(r"\{\s*x:\s*[^,{}]*\.pos\[0\][^,{}]*,\s*y:\s*[^,{}]*\.pos\[1\][^,{}]*,\s*z:\s*[^,{}]*\.pos\[2\]", src):
            misuse.append(f"{rel}: {m.group(0)[:80]}")
        # 单独一个 y: ...pos[1] 也是错的（anchors 的 y 是纵深，不是高度）
        for m in re.finditer(r"\by:\s*[^\n,;{}]*\.pos\[1\]", src):
            misuse.append(f"{rel}: {m.group(0)[:80]}")
    add("A2 不把 anchors.pos 原值直接当 three 坐标", FAIL if misuse else PASS,
        "; ".join(misuse[:6]) if misuse else
        "锚点消费方（island_scenes / islands_integration）未发现 pos→three 的直接误用（index.js 的 world.islands[].pos 是 three 原生坐标，不参与本项）")

    # A3: 走 world_pos 还是自己换算（两种都接受，但必须一致）
    uses_wp = "world_pos" in joined or "worldPos" in joined
    add("A3 是否交叉校验 world_pos", PASS if uses_wp else TODO,
        "代码里保留/读取了 world_pos" if uses_wp else "没有任何 world_pos 交叉校验")

    # ---------------------------------------------------------------- B. trigger AABB
    box_three_used = "box_three" in joined
    add("B1 triggers 使用 binds.box_three（y 已取负互换）", PASS if box_three_used else TODO,
        "引用 box_three" if box_three_used else "未引用 box_three（若自行换算需人工复核 y 端点互换）")

    # B2: 4 条到达锚点要接区域触发。
    #     ⚠ 必须只看【四岛接线文件】：主世界 index.js 本来就有 createTriggers/triggers.add
    #     （世界模式的石碑/传送门触发器），把它算进来会得到一个假 PASS。
    trig_in_fs = []
    for rel in ANCHOR_CONSUMERS:
        src = code.get(rel, "")
        n = len(re.findall(r"triggers\.add\(", src)) + len(re.findall(r"createTriggers\(", src))
        if n:
            trig_in_fs.append(f"{rel}: {n} 处")
    arrival_trig = "trig_isl_" in joined
    if trig_in_fs:
        # 只要四岛文件里真的接入了触发器，就说明 B 类机制已落地。
        # ⚠ 不能因为"没写 trig_isl_* 字面量"就判 FAIL：中间态可能只接按键锚点、还没接到达触发，
        #   那属于"部分实现"，不是错误（这正是 E1 学到的教训，B2 一开始也犯了同样的错）。
        add("B2 triggers.add / createTriggers 已接入（四岛文件）", PASS,
            "四岛文件里有触发器调用: " + ", ".join(trig_in_fs)
            + ("；且引用了 trig_isl_* 到达触发器 id" if arrival_trig
               else "；暂未见 trig_isl_* 到达触发器 id（到达锚点可能尚未接线，属部分实现，不判失败）"))
    else:
        add("B2 triggers.add / createTriggers 已接入（四岛文件）", TODO,
            "island_scenes.js / islands_integration.js 里都没有 triggers.add/createTriggers"
            "（主世界 index.js 的 4 处触发器是世界模式的，不计入本项）")

    # ---------------------------------------------------------------- E. tier 档位
    # E1 判据原则（Lead 2026-11-18 修正）：
    #   检查「已注册的锚点，其 tier 是否合法且与规格一致」，**不要求四档齐全**。
    #   原因：里程碑中间态下本来就只接了一两条（A 岛先只接 anc_a_metronome，tier=main），
    #   若要求 pickup/side/ambient 都出现，增量开发会永远红着 —— 那是"判据过严导致的假红"，
    #   和"假 PASS"是同一类错误：判据给出与事实不符的信号。
    VALID_TIERS = {"main", "pickup", "side", "ambient"}
    tiers_want = {}
    for e in reg:
        t = e["wiring"]["kinds"].get("tier")
        if t:
            tiers_want[e["anchor_id"]] = t

    def _register_bodies(src: str):
        """取每个 register({...}) 的实参本体（花括号配平），并解析 id/tier/radius。"""
        out = []
        for m in re.finditer(r"register\(\s*\{", src):
            i, depth, j = m.end() - 1, 0, m.end() - 1
            while j < len(src):
                if src[j] == '{':
                    depth += 1
                elif src[j] == '}':
                    depth -= 1
                    if depth == 0:
                        break
                j += 1
            body = src[i:j + 1]
            aid = re.search(r"id\s*:\s*['\"]([a-z0-9_#]+)['\"]", body)
            tier = re.search(r"tier\s*:\s*['\"]([a-z]+)['\"]", body)
            rad = re.search(r"radius\s*:\s*([\d.]+)", body)
            out.append({
                "id": aid.group(1) if aid else None,
                "tier": tier.group(1) if tier else None,
                "radius": float(rad.group(1)) if rad else None,
            })
        return out

    tiers_seen = set()
    reg_files = []
    regs = []
    # 只看【四岛接线文件】里的 register：主世界 index.js 的 NPC 也用 interaction.register
    # （配 tier:'side'），与本表 20 条锚点无关，混进来会误报。
    for rel in ANCHOR_CONSUMERS:
        src = code.get(rel, "")
        if re.search(r"\.register\(\s*\{|\bregister\(\s*\{", src):
            reg_files.append(rel)
            tiers_seen |= set(re.findall(r"tier\s*:\s*['\"]([a-z]+)['\"]", src))
            regs += _register_bodies(src)

    if not reg_files:
        add("E1 tier 合法且与规格一致（不要求四档齐全）", TODO,
            "四岛接线文件里没有 .register({...}) 调用：锚点注册尚未接线"
            "（主世界 index.js 的 NPC register 与 islands.js 自建 hotspot 的 tier 均不计入本项）")
    elif not tiers_seen:
        add("E1 tier 合法且与规格一致（不要求四档齐全）", TODO,
            "有 register 调用但没有 tier: 字面量（若用常量表映射请人工确认）")
    else:
        illegal = sorted(t for t in tiers_seen if t not in VALID_TIERS)
        mismatched = []
        for r in regs:
            if not r["id"] or not r["tier"]:
                continue
            want_t = tiers_want.get(r["id"])
            if want_t and r["tier"] != want_t:
                mismatched.append(f'{r["id"]}: 实际 {r["tier"]} ≠ 规格 {want_t}')
        if illegal:
            add("E1 tier 合法且与规格一致（不要求四档齐全）", FAIL,
                f"出现非法 tier {illegal}（合法集合 {sorted(VALID_TIERS)}）")
        elif mismatched:
            add("E1 tier 合法且与规格一致（不要求四档齐全）", FAIL,
                "已注册锚点 tier 与规格不一致：" + "; ".join(mismatched))
        else:
            named = [r for r in regs if r["id"]]
            add("E1 tier 合法且与规格一致（不要求四档齐全）", PASS,
                f"已注册 {len(regs)} 条（其中 {len(named)} 条可解析 id），tier 均在合法集合内且与规格一致；"
                f"当前出现的档位 {sorted(tiers_seen)} —— 未出现的档位不算失败（中间态本就只接了一部分）")

    # E1b（提示项，**不判 FAIL**）：main 与 pickup 并存时，pickup 半径应更小，
    #   否则拾取物会与主线抢选。这是原 E1 里 "pickup/1.8" 的本意，拆出来只提示。
    mains = [r["radius"] for r in regs if r["tier"] == "main" and r["radius"]]
    picks = [(r["id"], r["radius"]) for r in regs if r["tier"] == "pickup" and r["radius"]]
    if mains and picks:
        too_big = [f"{k}: {rad} ≥ main 最小 {min(mains)}" for k, rad in picks if rad >= min(mains)]
        add("E1b（提示）pickup 半径应小于 main，避免与主线抢选", PASS if not too_big else TODO,
            "; ".join(too_big) if too_big
            else f"pickup 半径 {[rad for _, rad in picks]} < main 最小 {min(mains)}，符合预期")
    else:
        add("E1b（提示）pickup 半径应小于 main", SKIP,
            f"当前无 main+pickup 并存（main {len(mains)} 条 / pickup {len(picks)} 条），本项不适用")

    # E3（Lead 授权新增）：B 方案＝岛内自建 createInteraction3D 实例，
    #   必须绑【岛自己的 scene/camera】，否则交互标签会画到主世界的 scene 上（看不见或错位）。
    ci3d = re.findall(r"createInteraction3D\(\s*([A-Za-z0-9_$.]+)\s*(?:,\s*(\{[^)]*\}))?", joined)
    if not ci3d:
        add("E3 岛内 createInteraction3D 绑定岛自己的 scene/camera", SKIP,
            "未使用 createInteraction3D（若走主流程 interaction.register 则本项不适用）")
    else:
        bad_bind = []
        for scene_arg, opts in ci3d:
            sc = scene_arg.strip()
            # scene 不能是主世界那个（常见误写：world.scene / mainScene / advApi.scene）
            looks_main = bool(re.search(r"(world|main|advApi|root)", sc, re.I))
            # opts 里应显式带 camera
            has_cam = bool(opts and re.search(r"\bcamera\b", opts))
            if looks_main or not has_cam:
                bad_bind.append(f"createInteraction3D({sc}, {opts or '无 opts'})")
        add("E3 岛内 createInteraction3D 绑定岛自己的 scene/camera", FAIL if bad_bind else PASS,
            "; ".join(bad_bind) if bad_bind
            else f"绑定正确：{ci3d[0][0]}（+ camera）—— 岛内实例不共享主世界 scene")

    # ---------------------------------------------------------------- D. needs_hook
    nh = [e for e in entries if e["status"] == "needs_hook"]
    inv_used = "inventory.counts" in joined or "SAVE_COUNTS_KEY" in joined
    inv_new_key = re.findall(r"(?:set|get)\(\s*['\"](inventory\.[a-z_.]+)['\"]", joined)
    bad_keys = [k for k in set(inv_new_key) if k not in ("inventory.counts", "inventory.taken")]
    add("D1 inventory 复用既有 save key（inventory.counts）", PASS if inv_used else TODO,
        "已用 inventory.counts" if inv_used else "未接入 inventory（3 条 needs_hook 之一）")
    add("D2 未新增 inventory.* save key", FAIL if bad_keys else PASS,
        f"发现新 key: {bad_keys}" if bad_keys else "无新增 key")
    add("D3 needs_hook 三条现状（参考）", TODO if nh else PASS,
        "; ".join(f'{e["anchor_id"]}: {(e["status_reason"] or "")[:40]}' for e in nh))

    # ---------------------------------------------------------------- C. 旗标分工
    # 剧本侧不得产出进度旗标
    scr_src = read(ROOT / "adventure/island_scripts.js")
    scr_flags = set(re.findall(r"flag:\s*'([a-z0-9_]+)'", scr_src))
    leaked = scr_flags & PROGRESS_FLAGS
    add("C1 剧本不产出进度旗标（防双生产者）", FAIL if leaked else PASS,
        f"剧本产出进度旗标: {sorted(leaked)}" if leaked else f"剧本仅产事件旗标（{len(scr_flags)} 个）")

    # C2 判据原则（Lead 2026-11-18 批准）：
    #   **逐条核「已实现锚点」自己的 flags_on_pass / produces**，绝不要求"8 个进度旗标齐全"。
    #   理由：C2 极易重犯 E1 那个错（全量判据）——B/C/D 还没接时要求 scene_b_clear 出现，
    #   会让增量开发永远红着。正确语义：
    #     · 锚点【已注册】但规格要求它产旗标、代码里却找不到该旗标 → FAIL（功能断点）
    #     · 锚点【未注册】（还没接线）→ 不参与判定，只计数
    #     · 已注册锚点的旗标全部具备 → PASS（哪怕只有 1 条）
    prog_spec = {}          # anchor_id -> [要产出的旗标]
    for e in entries:
        ps = []
        for f in ((e.get("flags") or {}).get("produces") or []):
            if isinstance(f, str) and "|" not in f and f in PROGRESS_FLAGS:
                ps.append(f)
        if ps:
            prog_spec[e["anchor_id"]] = ps

    registered_ids = {r["id"] for r in regs if r["id"]}
    implemented = [aid for aid in prog_spec if aid in registered_ids]
    pending = [aid for aid in prog_spec if aid not in registered_ids]

    missing_flags = []
    for aid in implemented:
        for f in prog_spec[aid]:
            if f not in joined:
                missing_flags.append(f"{aid} 应产 {f} 但代码里没有")

    if not registered_ids:
        add("C2 已注册锚点的进度旗标产出（逐条核，不要求齐全）", TODO,
            f"还没有任何锚点注册；规格里 {len(prog_spec)} 条锚点待接线")
    elif not implemented:
        add("C2 已注册锚点的进度旗标产出（逐条核，不要求齐全）", TODO,
            f"已注册 {len(registered_ids)} 条，但都不是产出进度旗标的锚点"
            f"（待接线的产旗标锚点：{pending[:5]}）")
    elif missing_flags:
        add("C2 已注册锚点的进度旗标产出（逐条核，不要求齐全）", FAIL,
            "功能断点：" + "; ".join(missing_flags)
            + f" | 已注册且应产旗标的锚点 {implemented}；未接线（不参与判定）{len(pending)} 条")
    else:
        add("C2 已注册锚点的进度旗标产出（逐条核，不要求齐全）", PASS,
            f"已注册且应产旗标的 {len(implemented)} 条锚点全部具备：" 
            + ", ".join(f"{aid}→{prog_spec[aid]}" for aid in implemented)
            + f"；未接线 {len(pending)} 条不参与判定（B/C/D 尚未接，不算失败）")

    # ---------------------------------------------------------------- F. 主流程挂载契约（Lead 追加的两个坑）
    # F1：`#adv-guide` 指引遮罩在 capture 阶段 preventDefault+stopPropagation 吞按键
    #     （实测 index.js:419 `window.addEventListener('keydown', guideKeyHandler, true)`，
    #       handler 内同时 preventDefault + stopPropagation 且靠 guideClosed 判断）。
    #     判据：进岛路径上必须调 dismissGuide()（islands_integration.js 的 g.click() → closeGuide）。
    guide_mask = []
    for rel, src in code.items():
        # 找所有 capture keydown 监听（第三参 true），再看它的 handler 是否吞键
        for m in re.finditer(r"addEventListener\(\s*['\"]keydown['\"]\s*,\s*(\w+)\s*,\s*true\s*\)", src):
            handler = m.group(1)
            hm = re.search(r"(?:const|let|var|function)\s+" + re.escape(handler) + r"\b[^\n]*", src)
            seg = src[hm.start():hm.start() + 700] if hm else src[max(0, m.start() - 700):m.start()]
            swallows = ("preventDefault" in seg) and ("stopPropagation" in seg)
            # 该 handler 与 guide 相关（guideClosed / guide / adv-guide 任一出现）
            is_guide = any(t in seg for t in ("guideClosed", "adv-guide", "closeGuide", "guide."))
            if swallows and is_guide:
                guide_mask.append(f"{rel}:{handler}")
    guide_dismissed = bool(
        re.search(r"dismissGuide\(", joined)
        or re.search(r"adv-guide[^\n]*\.click\(\)", joined)
        or re.search(r"closeGuide\(\)", joined)
    )
    if not guide_mask:
        add("F1 岛内进入前关闭 #adv-guide 指引遮罩（否则按键全丢）", PASS,
            "未发现 guide 类 capture 吞键监听（该坑不存在）")
    elif guide_dismissed:
        add("F1 岛内进入前关闭 #adv-guide 指引遮罩（否则按键全丢）", PASS,
            f"吞键监听: {', '.join(guide_mask)}；四岛侧已调 dismissGuide()（g.click() → closeGuide）")
    else:
        # 遮罩存在但进岛路径没关它 —— 这不是"还没做"，而是"做了会立刻崩"（按键全丢），必须 FAIL
        add("F1 岛内进入前关闭 #adv-guide 指引遮罩（否则按键全丢）", FAIL,
            f"吞键监听: {', '.join(guide_mask)}，但四岛侧没有 dismissGuide()/closeGuide() 调用"
            f" → 进岛后画面在动、人不动（按键被 capture 阶段吞掉）")

    # F2：window.__adv 指向 self（index.js 末尾 window.__adv = self），
    #     挂载口必须挂在 self 上，否则 QA 从全局读 __adv.mountIslands / islandsDebug 会读不到。
    adv_assign = bool(re.search(r"window\.__adv\s*=\s*self", joined))
    on_self = rel_self = False
    for rel, src in code.items():
        if not src:
            continue
        m = re.search(r"const\s+self\s*=\s*\{", src)
        if not m:
            continue
        rel_self = True
        # 用花括号配平取【self 对象字面量本体】，不能靠固定缩进的 "\n  };" 找结束：
        # 找不到就会把后面的 api 对象也算进来，从而误判 "self 上有 mountIslands"（假 PASS）
        i = m.end() - 1          # 指向 '{'
        depth, j = 0, i
        while j < len(src):
            if src[j] == '{':
                depth += 1
            elif src[j] == '}':
                depth -= 1
                if depth == 0:
                    break
            j += 1
        body = src[i:j + 1] if depth == 0 else src[i:i + 40000]
        # 只认【直接键名】或 "key:" 形式，避免把注释/字符串里的词算进来
        if re.search(r"\b(mountIslands|islandsDebug)\s*[:(]", body):
            on_self = True
    glob_readable = on_self and adv_assign
    if not adv_assign and not rel_self:
        add("F2 挂载 API 可从全局 window.__adv 读到（mountIslands/islandsDebug）", TODO,
            "未找到 window.__adv = self 与 self 对象定义，无法判定")
    elif glob_readable:
        add("F2 挂载 API 可从全局 window.__adv 读到（mountIslands/islandsDebug）", PASS,
            "self 上含 mountIslands/islandsDebug，且 window.__adv = self（全局可读，不只在返回的 api 上）")
    else:
        add("F2 挂载 API 可从全局 window.__adv 读到（mountIslands/islandsDebug）", FAIL,
            "window.__adv 指向 self，但挂载口不在 self 上（只在返回的 api 上）→ QA 读 __adv.mountIslands 会 undefined")

    # ---------------------------------------------------------------- 汇总
    fails = [r for r in rows if r["verdict"] == FAIL]
    todos = [r for r in rows if r["verdict"] == TODO]

    if as_json:
        print(json.dumps({"rows": rows, "fail": len(fails), "todo": len(todos)}, ensure_ascii=False, indent=1))
    else:
        icon = {PASS: "PASS", FAIL: "FAIL", TODO: "TODO", SKIP: "SKIP"}
        print("=" * 100)
        print("四岛锚点接线 —— 独立验收（art2d）")
        print("=" * 100)
        for r in rows:
            print(f"[{icon[r['verdict']]:<5}] {r['item']}")
            print(f"        {r['detail']}")
        print("-" * 100)
        print(f"合计 {len(rows)} 项：PASS {len(rows)-len(fails)-len(todos)} · FAIL {len(fails)} · TODO {len(todos)}")
        if todos:
            print("\nTODO 说明：m0 阶段（islands_integration.js 注释 line 20/84）只做了入口，"
                  "锚点/triggers/dialogue/save 接线属后续里程碑。接线到位后重跑本脚本即可判 PASS/FAIL。")
    return 1 if fails else 0


if __name__ == "__main__":
    raise SystemExit(main())
