// B/C/D 到达触发 + 布局运行时实测（临时脚本，不属于交付物）
// 链路：进 A 岛 → Esc 关对话 → 在落点按 E（anc_*_arrive 传送）→ B → C → D
// 每岛检查：console 里 [islands] trig_isl_<k>_arrive enter · <k>_arrive_intro started=true + 对话可见
//
// v2（R1 修正，2026-11-20）：
//   - 全部固定 sleep(1200/400/2500) 改为基于状态的 waitFor（等 window.__adv / window.__islands /
//     window.__islandsMain / #islands-main-entry / [data-island-dialogue] 的真实条件）+ 更长超时。
//   - 用 window.__islands.state().island 判断"当前是哪一岛"——原来只等 islandsDebug().active 恒真，
//     按 E 后立刻复查 active 仍为 true，会把上一岛的对话当成新岛（假通过）。
//   - 整条 A→B→C→D 链路最多跑 3 轮；同一岛断言连续 3 轮都红才算"真失败"，否则记为 flaky。
//   - 不改任何游戏源码。
// 用法：node tools/_m2a_bcd_smoke.mjs [url]
import { launch } from '../qa/cdp.mjs';
import { writeFileSync } from 'node:fs';

const URL_ = process.argv[2] || 'http://127.0.0.1:8080/index.html';
const OUT = 'tools/_m2a_bcd_smoke.json';
const ISLANDS = ['a', 'b', 'c', 'd'];
const NEXT = { a: 'b', b: 'c', c: 'd' };

// 当前岛状态的唯一真相源：window.__islandsMain.state().runtime（island_scenes.js snapshot()）。
// 注意 window.__islands 是独立预览页 islands.html 的口，四岛集成模式下为 null，不能用。
const rtExpr = `(window.__islandsMain && window.__islandsMain.state && window.__islandsMain.state().runtime)`;
const islState = `(() => {
  const r = ${rtExpr};
  if (!r) return null;
  return { island: r.key, active: r.active, loading: r.loading, progress: r.progress,
           error: r.error, near: r.near ? r.near.id : null,
           teleports: r.teleports, visited: r.visited };
})()`;

const dlgText = `(() => {
  const el = document.querySelector('[data-island-dialogue]');
  if (!el) return null;
  const cs = getComputedStyle(el);
  return { visible: cs.display !== 'none' && !!el.textContent.trim(),
           text: (el.innerText || '').replace(/\\s+/g, ' ').slice(0, 90) };
})()`;

/** 等当前岛 == key 且 active && 非 loading（真实条件，不靠固定 sleep 读上一岛） */
async function waitIsland(api, key, timeout = 90000) {
  return api.waitFor(
    `(() => { const s = ${rtExpr};
      return !!(s && s.active === true && s.loading === false && s.key === ${JSON.stringify(key)}); })()`,
    timeout
  );
}

/** 等对话可见且非空 */
async function waitDialogue(api, timeout = 20000) {
  return api.waitFor(
    `(() => { const el = document.querySelector('[data-island-dialogue]');
      return !!(el && getComputedStyle(el).display !== 'none' && el.textContent.trim()); })()`,
    timeout
  );
}

/** 等对话关闭（display:none 或空） */
async function waitDialogueGone(api, timeout = 15000) {
  return api.waitFor(
    `(() => { const el = document.querySelector('[data-island-dialogue]');
      return !el || getComputedStyle(el).display === 'none' || !el.textContent.trim(); })()`,
    timeout
  );
}

async function main() {
  const api = await launch(URL_);
  const report = { url: URL_, rounds: [], islands: {}, steps: {}, flaky: [], trueFailures: [] };
  const logs = () => api.c.logs || [];
  const trig = (k) => logs().filter((l) => l.text.includes('trig_isl_' + k + '_arrive'))
    .map((l) => l.kind + ' | ' + l.text);

  try {
    await api.waitFor('document.readyState === "complete"', 20000);
    await api.waitFor('!!(window.__bn && window.__bn.adventure)', 20000);
    report.steps.adventureApi = true;

    for (let round = 1; round <= 3; round++) {
      const rec = { round, islands: {}, transitions: {}, notes: [] };
      try {
        // 每轮从干净页面开始（reload → 进冒险 → 进四岛 A）
        await api.eval('location.reload()');
        await api.waitFor('document.readyState === "complete"', 20000);
        await api.waitFor('!!(window.__bn && window.__bn.adventure)', 20000);
        await api.eval('window.__bn.adventure()');
        const okAdv = await api.waitFor('!!(window.__adv && window.__adv.islandsDebug)', 30000);
        const okMain = await api.waitFor('!!(window.__islandsMain && window.__islandsMain.state)', 30000);
        const okBtn = await api.waitFor('!!document.querySelector("#islands-main-entry")', 20000);
        rec.notes.push({ okAdv, okMain, okBtn });
        if (!okAdv || !okMain) throw new Error('__adv/__islandsMain 未就绪');

        // 进 A：门控可能隐藏入口按钮 → 用 QA 口 __islandsMain.enter('a') 绕过（门控非本验证目标）
        const gate = await api.eval('JSON.stringify(window.__islandsMain.state().gate)').then((s) => JSON.parse(s)).catch(() => null);
        rec.gate = gate;
        rec.enterRet = await api.eval(`window.__islandsMain.enter('a').then(function(r){return JSON.stringify(r);})`)
          .then((s) => { try { return JSON.parse(s); } catch { return s; } }).catch((e) => ({ error: String(e && e.message || e) }));
        const inA = await waitIsland(api, 'a', 90000);
        rec.notes.push({ inA });
        if (!inA) throw new Error('进 A 岛失败（runtime.key!=a 或 active!=true）');

        for (const k of ISLANDS) {
          const live = await waitIsland(api, k, 90000);
          const dlg = await waitDialogue(api, 20000);
          await api.wait(300);   // 让 DOM 文本稳定（非判定性等待，仅消抖）
          const t = await api.eval(dlgText);
          const rt = await api.eval(islState).then((s) => { try { return JSON.parse(s); } catch { return s; } });
          const tg = trig(k);
          const pass = !!t && t.visible === true && live
            && tg.some((l) => l.includes('started=true'));
          rec.islands[k] = { live, dialogueVisible: dlg, dialogue: t, runtime: rt, trigLogs: tg, pass };

          if (k === 'd') break;

          // 关对话 → 在落点按 E（arrive 锚点 = 传送下一岛），全部基于状态等待
          await api.key('Escape', 30);
          await waitDialogueGone(api, 15000);
          const nxt = NEXT[k];
          const before = await api.eval(`(() => { const s = ${rtExpr}; return s && s.key; })()`);
          await api.key('e', 40);
          const changed = await api.waitFor(
            `(() => { const s = ${rtExpr};
              return !!(s && s.active === true && s.key === ${JSON.stringify(nxt)}); })()`,
            90000
          );
          const after = await api.eval(`(() => { const s = ${rtExpr}; return s && s.key; })()`);
          rec.transitions[k] = { from: before, to: after, expect: nxt, changed };
          if (!changed) rec.notes.push({ warn: `按 E 后未切到 ${nxt}（from=${before}, to=${after}）` });
        }
      } catch (e) {
        rec.error = String(e && e.message || e);
      }
      report.rounds.push(rec);
    }

    // 聚合：某岛 3 轮全 pass → PASS；全 red → 真失败；有红有绿 → flaky
    for (const k of ISLANDS) {
      const perRound = report.rounds.map((r) => (r.islands[k] && r.islands[k].pass) || false);
      report.islands[k] = {
        perRound,
        status: perRound.every(Boolean) ? 'PASS' : (perRound.some(Boolean) ? 'FLAKY' : 'TRUE_FAILURE'),
      };
      if (report.islands[k].status === 'FLAKY') report.flaky.push(k);
      if (report.islands[k].status === 'TRUE_FAILURE') report.trueFailures.push(k);
    }

    // JS 报错（全局累计）：冒险模块解析失败会走 console.warn('[探索] 启动失败：...')，
    // 不是 exception/console.error，故单独抓一类，便于区分"真失败(红)"与"时序 flaky"。
    report.steps.exceptions = logs().filter((l) => l.kind === 'exception' || l.kind === 'console.error')
      .map((l) => l.text.slice(0, 200)).slice(0, 10);
    report.steps.adventureStartupLogs = logs().filter((l) => l.text.includes('[探索] 启动失败'))
      .map((l) => l.text.slice(0, 300)).slice(0, 5);
    if (report.steps.adventureStartupLogs.length) {
      report.rootCause = '冒险模块启动失败：' + report.steps.adventureStartupLogs[0]
        + '；A~D 全岛连测因此不可达（__adv/__islandsMain 未创建），属真失败而非时序 flaky。';
    }
    await api.screenshot('tools/_m2a_bcd_smoke.png').catch(() => {});
  } catch (e) {
    report.error = String((e && e.message) || e);
  } finally {
    writeFileSync(OUT, JSON.stringify(report, null, 2), 'utf8');
    console.log(JSON.stringify(report, null, 2));
    await api.close();   // 关浏览器 + 释放锁
  }
}

main().catch((e) => { console.error('smoke 失败:', e); process.exit(1); });
