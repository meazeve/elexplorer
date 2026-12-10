/**
 * 只读实测：真实玩家路径下，三槽选项行的 inputMode 是什么值，数字键是否生效。
 *
 * 要回答的核心问题（Lead 定）：
 *   玩家走真实路径（鼠标点 tab → 点探索模式）打开 luxi_first 第 2 行（三槽选项）时，
 *   inputMode = false 还是 true？
 *     false → 玩家按 1/2/3 正常，QA 的 FAIL 是 harness 问题
 *     true  → 真 bug（玩家按 1/2 也没反应）
 *
 * 做法：**完全绕开 createAdventure 直接建实例**，走真实 UI：
 *   点「曲目」tab → 点「探索模式」→ 真实按 E 触发对话 → 推进到三槽行 → 读状态 → 真实按 1/3
 *
 * 纪律：只读；[cdp-lock] 就等；跑完 api.close()
 */
import { launch } from '../qa/cdp.mjs';

const log = (...a) => console.log(...a);
const OUT = (t) => log('\n########## ' + t + ' ##########');

let api = null;
for (let i = 1; i <= 3 && !api; i++) {
  try { api = await launch('http://127.0.0.1:8000/index.html'); }
  catch (e) { log('CDP 连接失败(第' + i + '次): ' + e.message); if (i < 3) await new Promise(r => setTimeout(r, 30000)); }
}
if (!api) { console.log('SKIP: CDP 端口占用'); process.exit(0); }
await api.wait(1500);

const ev = (js) => api.eval(js);
const key = async (k, waitMs = 120) => { await api.key(k, 0); await api.wait(waitMs); };

OUT('0. 页面就绪 / 找到真实入口按钮');
const buttons = JSON.parse(await ev(`(()=>{
  const list = [...document.querySelectorAll('button,[role=button],.tab,.mode,.btn')]
    .map(el => ({ tag: el.tagName, id: el.id || '', cls: el.className || '', text: (el.textContent||'').trim().slice(0,20) }))
    .filter(x => x.text);
  return JSON.stringify(list.slice(0, 40));
})()`));
for (const b of buttons) log('  [' + b.tag + '] id=' + b.id + ' cls=' + b.cls + ' text=' + b.text);

OUT('1. 点「曲目」tab');
const tabRes = await ev(`(()=>{
  const els = [...document.querySelectorAll('button,[role=button],.tab,.mode,.btn')];
  const hit = els.find(el => /曲目|歌曲|曲库/.test((el.textContent||'').trim()));
  if (!hit) return JSON.stringify({ ok:false, why:'找不到曲目 tab' });
  hit.click();
  return JSON.stringify({ ok:true, clicked:(hit.textContent||'').trim().slice(0,20) });
})()`);
log('  ' + tabRes);
await api.wait(600);

OUT('2. 点「探索模式」');
const modeRes = await ev(`(()=>{
  const els = [...document.querySelectorAll('button,[role=button],.tab,.mode,.btn,a,li,div')];
  const cands = els.filter(el => {
    const t = (el.textContent||'').trim();
    return /探索/.test(t) && t.length <= 12;
  });
  const hit = cands[0];
  if (!hit) return JSON.stringify({ ok:false, why:'找不到探索模式', cands: cands.length });
  hit.click();
  return JSON.stringify({ ok:true, clicked:(hit.textContent||'').trim().slice(0,20), tag:hit.tagName });
})()`);
log('  ' + modeRes);
await api.wait(4000);   // 等 adventure 起来

OUT('3. 确认 adventure 实例真实存在（且不是我们手动建的）');
const advUp = await ev(`(()=>{
  const a = window.__adv;
  if (!a) return JSON.stringify({ up:false });
  const s = a.state ? (()=>{ try { return a.state(); } catch(e){ return null; } })() : null;
  return JSON.stringify({ up:true, mode: a.mode || null, hasState: !!s, renderMode: (window.renderMode||null) });
})()`);
log('  ' + advUp);

OUT('4. 真实靠近 NPC 并按 E 触发对话（位置从运行时 world.npcs 读，不猜）');
const npcs = await ev(`(()=>{
  const a = window.__adv;
  let list = null;
  try { list = (a.state().npcs || a.state().npcList || null); } catch(e){}
  if (!list) {
    // 退回：从 state 里扫任何带 pos 的 npc 数组
    const s = a.state();
    for (const k of Object.keys(s)) {
      const v = s[k];
      if (Array.isArray(v) && v.length && v[0] && v[0].pos && (v[0].girl || v[0].id)) { list = v; break; }
    }
  }
  return JSON.stringify({ found: !!list, list: (list||[]).slice(0,6) });
})()`);
log('  NPC 列表: ' + npcs);
const npcArr = (JSON.parse(npcs).list || []);
const luxi = npcArr.find(n => (n.girl || n.id) === 'luxi') || npcArr[0];
if (luxi && luxi.pos) {
  const px = Number(luxi.pos.x ?? luxi.pos[0]);
  const pz = Number(luxi.pos.z ?? luxi.pos[2]);
  log('  目标 NPC: ' + (luxi.girl || luxi.id) + ' @ (' + px.toFixed(2) + ', ' + pz.toFixed(2) + ')');
  // 站到 NPC 正前方 1.2m（在 interactRadius=2.2 之内）
  const tele = await ev(`(()=>{ window.__adv.teleport(${px}, 0.05, ${pz + 1.2}); return JSON.stringify({ok:true}); })()`);
  log('  贴近: ' + tele);
} else {
  log('  ⚠️ 没拿到 NPC 坐标，退回固定点');
  await ev(`(()=>{ window.__adv.teleport(-2, 0.05, -4); return 1; })()`);
}
await api.wait(900);
await key('e', 1000);              // 真实按 E

const afterE = await ev(`(()=>{
  const a = window.__adv;
  const d = a.state().dialogue;
  return JSON.stringify({ open:d.open, scriptId:d.scriptId ?? null, lineIdx:d.lineIdx, typing:d.typing, inputMode:d.inputMode, nChoices:(d.choices?(d.choices.length||Object.keys(d.choices).length):0) });
})()`);
log('  按E后: ' + afterE);
if (!JSON.parse(afterE).open) {
  // 再试一次（NPC 可能刚走到别处）
  await api.wait(800);
  await key('e', 1200);
  const again = await ev(`(()=>{ const d = window.__adv.state().dialogue; return JSON.stringify({open:d.open,scriptId:d.scriptId??null,lineIdx:d.lineIdx,inputMode:d.inputMode}); })()`);
  log('  第二次按E后: ' + again);
}

OUT('5. 推进到有三槽选项的那一行（真实回车，不用 next() 诊断口）');
const trail = [];
for (let i = 0; i < 6; i++) {
  const st = JSON.parse(await ev(`(()=>{ const d = window.__adv.state().dialogue; return JSON.stringify({open:d.open,lineIdx:d.lineIdx,typing:d.typing,inputMode:d.inputMode,armed:d.armed,cursor:d.cursor,nChoices:(d.choices?(d.choices.length||Object.keys(d.choices).length):0)}); })()`));
  trail.push(st);
  log('  step' + i + ': ' + JSON.stringify(st));
  const n = st.nChoices || 0;
  if (n >= 3) { log('  → 到达三槽行（nChoices=' + n + '）'); break; }
  if (!st.open) { log('  → 对话已关闭，停止'); break; }
  await key('enter', 500);        // 真实回车推进
}

OUT('6. 核心测量：三槽行下的完整状态');
const core = await ev(`(()=>{
  const a = window.__adv;
  const d = a.state().dialogue;
  let tabs=[];
  try {
    const tv = a.state();
    if (tv.dialogue) for (const k of Object.keys(tv.dialogue)) if (/tab/i.test(k)) tabs.push(k);
  } catch(e){}
  return JSON.stringify({
    typing: d.typing, inputMode: d.inputMode, cursor: d.cursor, armed: d.armed,
    lineIdx: d.lineIdx, scriptId: d.scriptId ?? null,
    choicesRaw: d.choices, nChoices: (d.choices ? (d.choices.length || Object.keys(d.choices).length) : 0),
    inputVisible: (()=>{ const el=document.querySelector('#adv-dlg-input,[id*=dlg-input],input'); return el ? (el.offsetParent!==null) : null; })(),
    tabs,
  });
})()`);
log('  ' + core);
const c = JSON.parse(core);

OUT('7. 真实按 1 / 3，看 cursor 是否变化');
const before = JSON.parse(await ev(`(()=>{ const d=window.__adv.state().dialogue; return JSON.stringify({cursor:d.cursor,armed:d.armed}); })()`));
await key('3', 300);
const after3 = JSON.parse(await ev(`(()=>{ const d=window.__adv.state().dialogue; return JSON.stringify({cursor:d.cursor,armed:d.armed}); })()`));
await key('1', 300);
const after1 = JSON.parse(await ev(`(()=>{ const d=window.__adv.state().dialogue; return JSON.stringify({cursor:d.cursor,armed:d.armed}); })()`));
log('  初始: ' + JSON.stringify(before));
log('  按3后: ' + JSON.stringify(after3) + (after3.cursor !== before.cursor ? '  ✅ 变了' : '  ❌ 没变'));
log('  按1后: ' + JSON.stringify(after1) + (after1.cursor !== after3.cursor ? '  ✅ 变了' : '  ❌ 没变'));

OUT('8. 真实按方向键对照（验证"方向键能动、数字键不动"是否成立）');
const beforeArrow = JSON.parse(await ev(`(()=>{ const d=window.__adv.state().dialogue; return JSON.stringify({cursor:d.cursor}); })()`));
await key('arrowdown', 300);
const afterArrow = JSON.parse(await ev(`(()=>{ const d=window.__adv.state().dialogue; return JSON.stringify({cursor:d.cursor}); })()`));
log('  ↑↓: ' + JSON.stringify(beforeArrow) + ' → ' + JSON.stringify(afterArrow)
  + (afterArrow.cursor !== beforeArrow.cursor ? '  ✅ 方向键生效' : '  ❌ 方向键也没反应（说明 inputMode 拦了全部）'));

OUT('9. 选了第三槽（打字框）之后，inputMode 与数字键的行为');
const pick3 = await ev(`(()=>{
  const a = window.__adv;
  const d0 = a.state().dialogue;
  // 真实按键选第三槽并提交：先按 3 定位，再两次回车
  return JSON.stringify({ before:{cursor:d0.cursor, inputMode:d0.inputMode} });
})()`);
log('  ' + pick3);
await key('3', 200);
await key('enter', 200);   // 暂定
await key('enter', 600);   // 确定 → 若第三槽是 __free，应打开打字框
const afterPick = JSON.parse(await ev(`(()=>{ const d=window.__adv.state().dialogue; const el=document.querySelector('#adv-dlg-input,[id*=dlg-input]'); return JSON.stringify({inputMode:d.inputMode, typing:d.typing, inputVisible: el?el.offsetParent!==null:null, lineIdx:d.lineIdx, cursor:d.cursor}); })()`));
log('  选第三槽后: ' + JSON.stringify(afterPick));
if (afterPick.inputMode) {
  const b4 = JSON.parse(await ev(`(()=>{ const d=window.__adv.state().dialogue; return JSON.stringify({cursor:d.cursor}); })()`));
  await key('1', 300);
  const a4 = JSON.parse(await ev(`(()=>{ const d=window.__adv.state().dialogue; return JSON.stringify({cursor:d.cursor}); })()`));
  log('  打字框打开时按1: ' + JSON.stringify(b4) + ' → ' + JSON.stringify(a4)
    + (a4.cursor === b4.cursor ? '  ✅ 如预期不响应（输入框接管）' : '  ⚠️ 居然响应了'));
  log('  → 此时 inputMode=true 是**正确语义**（打字框真的开着）');
} else {
  log('  → 没打开打字框（第三槽可能不是 __free，或已用别的方式提交）');
}

OUT('10. 结论要素汇总');
const errs = api.c.logs.filter(l => l.kind === 'exception' || l.kind === 'log.error');
log('  三槽行 inputMode = ' + c.inputMode);
log('  按3 cursor: ' + before.cursor + ' → ' + after3.cursor);
log('  按1 cursor: ' + after3.cursor + ' → ' + after1.cursor);
log('  方向键 cursor: ' + beforeArrow.cursor + ' → ' + afterArrow.cursor);
log('  控制台错误: ' + (errs.length ? JSON.stringify(errs).slice(0, 300) : '0'));

await api.close();
process.exit(0);
