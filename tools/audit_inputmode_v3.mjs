/**
 * 只读实测 v3：**精确复现 Lead 的问题** —— 真实路径打开 luxi_first 第 2 行（三槽），
 * 测 inputMode 与数字键。
 *
 * 上一轮教训（已写入）：
 *   - 我误测了 act1_open 的 line 0，而那一行**没有 choices 字段**（3 个是 slotsOf 的填充槽），
 *     所以 handleChoiceKey 在 `!line.choices.length` 就返回 false —— 数字键"不响应"是正确行为。
 *   - 真实路径下按 E 先触发的是 act1_open（触发器），要真实走完它才会到 luxi_first。
 *
 * 判据：
 *   inputMode=false 且数字键能改 cursor → 产品正常（QA FAIL 是 harness 问题）
 *   inputMode=true                 → 真 bug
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
const key = async (k, ms = 200) => { await api.key(k, 0); await api.wait(ms); };
const dlg = async () => JSON.parse(await ev(`(()=>{ const x=window.__adv.state().dialogue;
  return JSON.stringify({open:x.open,scriptId:x.scriptId,lineIdx:x.lineIdx,typing:x.typing,
    inputMode:x.inputMode,cursor:x.cursor,armed:x.armed,
    nChoices:(x.choices?(x.choices.length||Object.keys(x.choices).length):0),
    choices:x.choices}); })()`));

OUT('1. 真实路径：曲目 tab → 探索模式');
await ev(`(()=>{ const b=[...document.querySelectorAll('button')].find(e=>/曲目/.test(e.textContent||'')); b&&b.click(); return 1; })()`);
await api.wait(500);
await ev(`(()=>{ const b=[...document.querySelectorAll('button')].find(e=>/探索模式/.test(e.textContent||'')); b&&b.click(); return 1; })()`);
await api.wait(4000);

OUT('2. 靠近 luxi（运行时读坐标）→ 真实 E');
const info = JSON.parse(await ev(`(()=>{
  const s = window.__adv.state();
  const l = (s.npcs||[]).find(n=>n.girl==='luxi');
  return JSON.stringify({ pos: l?l.pos:null });
})()`));
const px = info.pos ? (info.pos.x ?? info.pos[0]) : -4.13;
const pz = info.pos ? (info.pos.z ?? info.pos[2]) : -0.6;
log('  luxi @ (' + px.toFixed(2) + ',' + pz.toFixed(2) + ')');
await ev(`(()=>{ window.__adv.teleport(${px},0.05,${pz+1.2}); return 1; })()`);
await api.wait(900);
await key('e', 1000);
let s = await dlg();
log('  按E → ' + JSON.stringify(s));

OUT('3. 若先触发 act1_open，真实走完它（回车推进直到关闭）');
let guard = 0;
while (s.open && s.scriptId !== 'luxi_first' && guard++ < 12) {
  await key('enter', 450);
  s = await dlg();
  log('    推进 ' + guard + ': script=' + s.scriptId + ' line=' + s.lineIdx + ' open=' + s.open + ' typing=' + s.typing + ' n=' + s.nChoices);
  if (!s.open) break;
}

OUT('4. 如果还没进 luxi_first，再真实按一次 E');
if (!s.open || s.scriptId !== 'luxi_first') {
  await api.wait(600);
  await key('e', 900);
  s = await dlg();
  log('  再按E → ' + JSON.stringify({open:s.open,scriptId:s.scriptId,lineIdx:s.lineIdx}));
  guard = 0;
  while (s.open && s.scriptId !== 'luxi_first' && guard++ < 8) {
    await key('enter', 450);
    s = await dlg();
  }
}

OUT('5. 进 luxi_first 后，真实回车推到 lineIdx=1（第 2 行，三槽）');
guard = 0;
while (s.open && s.scriptId === 'luxi_first' && s.lineIdx < 1 && guard++ < 6) {
  await key('enter', 500);
  s = await dlg();
  log('    line=' + s.lineIdx + ' typing=' + s.typing + ' inputMode=' + s.inputMode + ' n=' + s.nChoices);
}
log('  到达: ' + JSON.stringify({scriptId:s.scriptId, lineIdx:s.lineIdx, typing:s.typing, inputMode:s.inputMode, nChoices:s.nChoices}));

OUT('6. ★核心测量：第 2 行（三槽）下 inputMode 与数字键');
log('  inputMode = ' + s.inputMode + '   typing = ' + s.typing + '   choices=' + JSON.stringify(s.choices));

// 若 typing 还在，先真实回车收尾（这是玩家也会做的动作）
if (s.typing) {
  await key('enter', 600);
  s = await dlg();
  log('  回车收尾打字后: typing=' + s.typing + ' inputMode=' + s.inputMode + ' cursor=' + s.cursor);
}

const c0 = s.cursor;
await key('3', 350);
const s3 = await dlg();
await key('1', 350);
const s1 = await dlg();
await key('arrowdown', 350);
const sA = await dlg();
log('  按 3 → cursor ' + c0 + ' → ' + s3.cursor + (s3.cursor !== c0 ? '  ✅ 生效' : '  ❌ 无反应'));
log('  按 1 → cursor ' + s3.cursor + ' → ' + s1.cursor + (s1.cursor !== s3.cursor ? '  ✅ 生效' : '  ❌ 无反应'));
log('  按 ↓ → cursor ' + s1.cursor + ' → ' + sA.cursor + (sA.cursor !== s1.cursor ? '  ✅ 生效' : '  ❌ 无反应'));

OUT('7. 对照：直接调诊断口 move()（排除键盘路由因素）');
const mv = await ev(`(()=>{ try { const r=window.__adv.move('3'); return JSON.stringify({ret:r, cursor:window.__adv.state().dialogue.cursor}); } catch(e){ return JSON.stringify({err:String(e)}); } })()`);
log('  adv.move("3") → ' + mv);

OUT('8. 第三槽（打字框）之后的行为');
// 选第三槽：先 3 定位 → 回车暂定 → 回车确定
await key('3', 250); await key('enter', 250); await key('enter', 700);
const sPick = await dlg();
log('  选第三槽后: inputMode=' + sPick.inputMode + ' typing=' + sPick.typing + ' line=' + sPick.lineIdx);
const elVis = await ev(`(()=>{ const els=[...document.querySelectorAll('input,textarea')];
  const vis = els.filter(e=>e.offsetParent!==null).map(e=>({id:e.id||'',cls:e.className||'',ph:e.placeholder||''}));
  return JSON.stringify({visibleInputs:vis}); })()`);
log('  可见输入框: ' + elVis);
if (sPick.inputMode) {
  const b4 = (await dlg()).cursor;
  await key('1', 350);
  const a4 = (await dlg()).cursor;
  log('  打字框开着时按1: cursor ' + b4 + ' → ' + a4 + (a4 === b4 ? '  ✅ 如预期不响应（输入框接管）' : '  ⚠️ 意外响应'));
}

OUT('9. 汇总');
const errs = api.c.logs.filter(l => l.kind === 'exception' || l.kind === 'log.error');
log('  luxi_first 第2行: inputMode=' + s.inputMode + ' typing=' + s.typing + ' nChoices=' + s.nChoices);
log('  数字键是否生效: ' + (s3.cursor !== c0 || s1.cursor !== s3.cursor ? '是' : '否'));
log('  控制台错误: ' + (errs.length ? JSON.stringify(errs).slice(0, 300) : '0'));

await api.close();
process.exit(0);
