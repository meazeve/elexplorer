// M2-A 岛内接线运行时实测（临时脚本，不属于交付物）
//   1) 进 A 岛 → trig_isl_a_arrive 是否 fire、a_arrive_intro 是否 start（岛内自建 dialogue 能否用）
//   2) 岛内对话是否真的显示（用 data-island-dialogue 标记，避开主世界同 id 节点）
//   3) 走到节拍器按 E 3 次 → metronomeHits / 解禁 log / scene_a_metronome_done 旗标
// 用法：node tools/_m2a_island_a_smoke.mjs [url]
import { launch } from '../qa/cdp.mjs';
import { writeFileSync } from 'node:fs';

const URL_ = process.argv[2] || 'http://127.0.0.1:8000/index.html';
const OUT = 'tools/_m2a_island_a_smoke.json';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const KEY = ['trig_isl_a_arrive', 'a_arrive_intro', '未知剧本', '[a-finish]', '[islands] flag', 'island-a'];

async function main() {
  const api = await launch(URL_);
  const report = { url: URL_, steps: {} };
  const grab = () => (api.c.logs || []).filter((l) => KEY.some((n) => l.text.includes(n)))
    .map((l) => l.kind + ' | ' + l.text);

  try {
    await api.waitFor('document.readyState === "complete"', 20000);
    await api.eval('window.__bn && window.__bn.adventure && window.__bn.adventure()');
    report.steps.adventureApi = await api.waitFor('!!(window.__adv && window.__adv.islandsDebug)', 30000);
    await api.waitFor('!!document.querySelector("#islands-main-entry")', 20000);
    await api.eval('document.querySelector("#islands-main-entry").click()');
    report.steps.islandsActive = await api.waitFor('!!(window.__adv.islandsDebug().active)', 90000);
    report.steps.islandsDebug = await api.eval('JSON.stringify(window.__adv.islandsDebug())');

    // 1) 到达触发 + 岛内对话
    await api.waitFor('!!document.querySelector("[data-island-dialogue]")', 15000);
    await sleep(800);
    const st = await api.eval(`(() => {
      const el = document.querySelector('[data-island-dialogue]');
      if (!el) return { exists: false };
      const cs = getComputedStyle(el);
      return {
        exists: true, display: cs.display, visible: cs.display !== 'none',
        parentTag: el.parentElement ? (el.parentElement.id || el.parentElement.className) : null,
        text: (el.innerText || '').replace(/\\s+/g, ' ').slice(0, 120),
      };
    })()`);
    report.steps.islandDialogue = st;
    report.steps.arriveLogs = grab();
    report.pass_arrive = !!st.exists && st.visible === true
      && report.steps.arriveLogs.some((l) => l.includes('trig_isl_a_arrive enter'));

    // 2) 关对话 → 走到节拍器 → 按 E 三次
    await api.key('Escape', 30);
    await sleep(400);
    report.steps.dialogueClosed = await api.eval(`(() => {
      const el = document.querySelector('[data-island-dialogue]');
      return !el || getComputedStyle(el).display === 'none';
    })()`);

    await api.keyDown('w');
    await sleep(1700);
    await api.keyUp('w');
    await sleep(200);
    for (let i = 0; i < 3; i++) { await api.key('e', 40); await sleep(500); }

    report.steps.hitLogs = grab();
    report.steps.flagLogs = (api.c.logs || []).filter((l) => l.text.includes('[islands] flag')).map((l) => l.text);
    report.steps.exceptions = (api.c.logs || []).filter((l) => l.kind === 'exception' || l.kind === 'console.error').map((l) => l.text).slice(0, 8);
    report.pass_metronome = report.steps.hitLogs.some((l) => l.includes('metronome hit'));
    report.pass_unlock = report.steps.hitLogs.some((l) => l.includes('unlocked'));

    await api.screenshot('tools/_m2a_island_a_smoke.png');
  } catch (e) {
    report.error = String((e && e.message) || e);
    report.steps.logsAtError = grab().slice(-20);
  } finally {
    writeFileSync(OUT, JSON.stringify(report, null, 2), 'utf8');
    console.log(JSON.stringify(report, null, 2));
    await api.close();
  }
}

main().catch((e) => { console.error('smoke 失败:', e); process.exit(1); });
