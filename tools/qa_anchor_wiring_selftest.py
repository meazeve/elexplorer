"""art2d —— `qa_anchor_wiring.py` 的自测（证明它真的会报错，不是永远 PASS 的摆设）。

做法：在临时目录里造一份"故意写错的接线"，跑检查器，断言每个被播种的错误都被抓到。
用法：python tools/qa_anchor_wiring_selftest.py
退出码：0 = 所有播种错误全部检出；1 = 检查器漏报（说明判据坏了，别信它的 PASS）
"""
from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CHECKER = ROOT / "tools/qa_anchor_wiring.py"

# 播种的错误：每个都对应检查器的一条判据
SEEDS = {
    "A1": "anchorToWorld 忘记 z 取负（three.z = pos[2] 而非 -pos[1]）",
    "A2": "直接用 anchors 的 pos 原值组 THREE.Vector3",
    "E1": "注册时用了非法 tier（'critical'，不在四档集合内）→ 必须 FAIL",
    "E3": "岛内 createInteraction3D 绑了主世界 scene / 没传 camera → 标签会画错 scene",
    "D2": "新增了 inventory 之外的 save key（inventory.song_page_total）",
    "C1": "剧本产出了进度旗标 scene_a_open（双生产者）",
    "F1": "有 guide 吞键遮罩但进岛前没 dismissGuide()（按键全丢）",
    "F2": "window.__adv 指向 self，但挂载口只挂在返回的 api 上（QA 读不到）",
}

BAD_SCENES = """
function anchorToWorld(pos) {
  return { x: Number(pos[0]) || 0, y: Number(pos[1]) || 0, z: Number(pos[2]) || 0 };
}
const v = new THREE.Vector3(a.pos[0], a.pos[1], a.pos[2]);
// 播种 A2（pos 原值直当 three 坐标）
ix.register({ id: 'anc_a_sheet_1', anchor: { x: a.pos[0], y: a.pos[1], z: a.pos[2] }, radius: 1.8, tier: 'main' });
// 播种 E1（非法 tier 'critical'）
ix.register({ id: 'anc_a_metronome', anchor: { x: 0, y: 1, z: 0 }, radius: 2.4, tier: 'critical' });
store.set('inventory.song_page_total', 3);
// 播种 F2：window.__adv 指向 self，但 self 上没有 mountIslands/islandsDebug（只在返回的 api 上）
const self = {
  talk: (id) => id,
  exit: () => 1,
};
window.__adv = self;
const api = { ...self, mountIslands: () => true, islandsDebug: () => ({}) };
// 播种 E3：岛内实例绑了主世界 scene 且没传 camera
const interact3d = createInteraction3D(worldScene, {});
"""

# 播种 F1：guide 遮罩吞键，但四岛侧没有任何 dismissGuide()/closeGuide() 调用
BAD_INTEGRATION = """
export function attachIslands(advApi) {
  // 没有 dismissGuide()：进岛时 guide 遮罩仍然吞掉所有按键
  return { ok: true };
}
"""

# 正向用例：中间态只接了 1 条 main 锚点（A 岛真实状态），E1 必须 PASS 而不是 FAIL。
# 这是 Lead 2026-11-18 指出的"判据过严导致假红"的回归保护——
# 判据既不能漏报错误，也不能把合法中间态误判成错误。
#
# C2 正向：只接了 anc_a_metronome + anc_a_desk，只产出 scene_a_metronome_done + scene_a_open，
#   B/C/D 的 6 个旗标一个都没有 → C2 必须 PASS（不能要求 8 个旗标齐全）。
GOOD_SCENES = """
function anchorToWorld(pos) {
  return { x: Number(pos[0]) || 0, y: Number(pos[2]) || 0, z: -(Number(pos[1]) || 0) };
}
const interact3d = createInteraction3D(scene, { camera });
interact3d.register({
  id: 'anc_a_metronome',
  anchor: { x: 0, y: 1.0, z: -0.2 },
  radius: 2.4,
  tier: 'main',
});
interact3d.register({
  id: 'anc_a_desk',
  anchor: { x: 3.6, y: 1.0, z: -0.4 },
  radius: 2.4,
  tier: 'main',
});
function onFinish(result) {
  if (result && result.pass) { flags['scene_a_open'] = true; }
}
function onMetronomeHit() { flags['scene_a_metronome_done'] = true; }
const triggers = createTriggers(scene);
"""

# C2 错误侧：anc_a_desk 已注册，但代码里没有任何进度旗标产出 → C2 必须 FAIL（功能断点）
BAD_C2_SCENES = """
function anchorToWorld(pos) {
  return { x: Number(pos[0]) || 0, y: Number(pos[2]) || 0, z: -(Number(pos[1]) || 0) };
}
const interact3d = createInteraction3D(scene, { camera });
interact3d.register({
  id: 'anc_a_desk',
  anchor: { x: 3.6, y: 1.0, z: -0.4 },
  radius: 2.4,
  tier: 'main',
});
function onFinish(result) { console.log('passed', result && result.pass); }
const triggers = createTriggers(scene);
"""

# guide 吞键监听放在 index.js（真实仓库也是这么写的）
BAD_INDEX = """
const guideKeyHandler = (e) => {
  if (guideClosed) return;
  e.preventDefault();
  e.stopPropagation();
};
window.addEventListener('keydown', guideKeyHandler, true);
"""

# 播种 C1：剧本产出进度旗标（双生产者）
BAD_SCRIPTS = """
export const ISLAND_SCRIPTS = {
  a_desk_pass: { id: 'a_desk_pass', npc: 'luxi', lines: [{ text: 'x', end: true, flag: 'scene_a_open' }] },
};
"""


def main() -> int:
    tmp = Path(tempfile.mkdtemp(prefix="qa_wiring_selftest_"))
    try:
        (tmp / "models/scenes/layout").mkdir(parents=True)
        (tmp / "adventure").mkdir()
        for f in ("interaction_anchors.json", "anchor_wiring.json"):
            shutil.copyfile(ROOT / "models/scenes/layout" / f, tmp / "models/scenes/layout" / f)
        (tmp / "adventure/island_scenes.js").write_text(BAD_SCENES, encoding="utf-8")
        (tmp / "adventure/island_scripts.js").write_text(BAD_SCRIPTS, encoding="utf-8")
        (tmp / "adventure/islands_integration.js").write_text(BAD_INTEGRATION, encoding="utf-8")
        (tmp / "adventure/index.js").write_text(BAD_INDEX, encoding="utf-8")

        # Windows 下子进程 stdout 默认走当地区 codepage（中文会变 GBK），强制 UTF-8 才能可靠解析
        env = dict(os.environ)
        env["PYTHONIOENCODING"] = "utf-8"
        proc = subprocess.run(
            [sys.executable, str(CHECKER), "--root", str(tmp), "--json"],
            capture_output=True, text=True, encoding="utf-8", errors="replace", env=env,
        )
        if proc.returncode not in (0, 1):
            print("检查器自身崩了：", (proc.stderr or "")[:500])
            return 1
        if not proc.stdout or not proc.stdout.strip():
            print("检查器没有输出 stdout：", (proc.stderr or "")[:500])
            return 1
        data = json.loads(proc.stdout)
        failed = {r["item"][:2] for r in data["rows"] if r["verdict"] == "FAIL"}

        print("=" * 78)
        print(f"qa_anchor_wiring.py 自测：播种 {len(SEEDS)} 个错误，看检查器能否全部检出")
        print("=" * 78)
        miss = []
        for k, desc in SEEDS.items():
            hit = k in failed
            print(f"  [{'检出' if hit else '漏报'}] {k}: {desc}")
            if not hit:
                miss.append(k)
        print("-" * 78)
        print(f"检出 {len(SEEDS) - len(miss)}/{len(SEEDS)}；检查器退出码 {proc.returncode}（期望 1）")
        if miss:
            print(f"\n漏报项 {miss} —— 判据需要修，修好前不要拿它的 PASS 当结论。")
            return 1
        print("\n自测通过：检查器对所有被播种的典型错误全部敏感。")

        # ---- 正向回归：中间态只接 1 条 main，E1 必须 PASS（防"判据过严导致假红"复发）----
        # Lead 2026-11-18：要求"四档齐全"会让增量开发永远红着，这是同一类错误（信号与事实不符）。
        tmp2 = Path(tempfile.mkdtemp(prefix="qa_wiring_positive_"))
        try:
            (tmp2 / "models/scenes/layout").mkdir(parents=True)
            (tmp2 / "adventure").mkdir()
            for f in ("interaction_anchors.json", "anchor_wiring.json"):
                shutil.copyfile(ROOT / "models/scenes/layout" / f, tmp2 / "models/scenes/layout" / f)
            (tmp2 / "adventure/island_scenes.js").write_text(GOOD_SCENES, encoding="utf-8")
            (tmp2 / "adventure/island_scripts.js").write_text("export const ISLAND_SCRIPTS = {};\n", encoding="utf-8")
            (tmp2 / "adventure/islands_integration.js").write_text("export function attachIslands(){}\n", encoding="utf-8")
            (tmp2 / "adventure/index.js").write_text("const guideKeyHandler = () => {};\n", encoding="utf-8")
            env2 = dict(os.environ)
            env2["PYTHONIOENCODING"] = "utf-8"
            p2 = subprocess.run(
                [sys.executable, str(CHECKER), "--root", str(tmp2), "--json"],
                capture_output=True, text=True, encoding="utf-8", errors="replace", env=env2,
            )
            d2 = json.loads(p2.stdout)
            e1 = next((r for r in d2["rows"] if r["item"].startswith("E1 ")), None)
            e3 = next((r for r in d2["rows"] if r["item"].startswith("E3")), None)
            c2 = next((r for r in d2["rows"] if r["item"].startswith("C2")), None)
            ok_pos = bool(
                e1 and e1["verdict"] == "PASS"
                and e3 and e3["verdict"] == "PASS"
                and c2 and c2["verdict"] == "PASS"      # 只产 2 个旗标、B/C/D 全缺 → 也必须 PASS
                and d2["fail"] == 0
            )
            print(f"\n[正向回归] 中间态只接 A 岛 2 条（无 pickup/side/ambient；进度旗标只产 2 个，B/C/D 全缺）：")
            print(f"  E1 = {e1['verdict'] if e1 else '缺失'}（期望 PASS）· "
                  f"E3 = {e3['verdict'] if e3 else '缺失'}（期望 PASS）· "
                  f"C2 = {c2['verdict'] if c2 else '缺失'}（期望 PASS，不要求 8 旗标齐全）· "
                  f"总 FAIL = {d2['fail']}（期望 0）")
            if not ok_pos:
                print("  正向回归失败：判据在合法中间态下误报 —— 必须修（这不是接线问题）")
                return 1
            print("  正向回归通过：合法中间态不会被误判成 FAIL。")
        finally:
            shutil.rmtree(tmp2, ignore_errors=True)

        # ---- C2 错误侧回归：锚点已注册但完全不产进度旗标 → C2 必须 FAIL（功能断点）----
        tmp3 = Path(tempfile.mkdtemp(prefix="qa_wiring_c2bad_"))
        try:
            (tmp3 / "models/scenes/layout").mkdir(parents=True)
            (tmp3 / "adventure").mkdir()
            for f in ("interaction_anchors.json", "anchor_wiring.json"):
                shutil.copyfile(ROOT / "models/scenes/layout" / f, tmp3 / "models/scenes/layout" / f)
            (tmp3 / "adventure/island_scenes.js").write_text(BAD_C2_SCENES, encoding="utf-8")
            (tmp3 / "adventure/island_scripts.js").write_text("export const ISLAND_SCRIPTS = {};\n", encoding="utf-8")
            (tmp3 / "adventure/islands_integration.js").write_text("export function attachIslands(){}\n", encoding="utf-8")
            (tmp3 / "adventure/index.js").write_text("const guideKeyHandler = () => {};\n", encoding="utf-8")
            p3 = subprocess.run(
                [sys.executable, str(CHECKER), "--root", str(tmp3), "--json"],
                capture_output=True, text=True, encoding="utf-8", errors="replace", env=env2,
            )
            d3 = json.loads(p3.stdout)
            c2b = next((r for r in d3["rows"] if r["item"].startswith("C2")), None)
            ok_c2bad = bool(c2b and c2b["verdict"] == "FAIL")
            print(f"\n[C2 错误侧] anc_a_desk 已注册但不产任何进度旗标：")
            print(f"  C2 = {c2b['verdict'] if c2b else '缺失'}（期望 FAIL = 检出功能断点）")
            if not ok_c2bad:
                print("  C2 错误侧回归失败：功能断点（应产旗标却没产）没有被检出 —— 判据太松")
                return 1
            print("  C2 错误侧通过：功能断点会被判 FAIL。")
        finally:
            shutil.rmtree(tmp3, ignore_errors=True)

        print("\n自测全部通过：既能检出错误，也不会把合法中间态误判成错误。")
        return 0
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    raise SystemExit(main())
