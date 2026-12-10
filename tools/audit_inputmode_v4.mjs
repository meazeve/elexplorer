/**
 * 只读实测 v4（修正测试方法）：
 *   v3 的"回车推不动"是我的 harness bug —— qa/cdp.mjs 的 VK 表没有 'enter'，
 *   api.key('enter') 会 fallback 成 [69,'KeyE']，实际发的是 **E 键**而不是回车。
 *   本版改用 eval 派发标准 KeyboardEvent（key 值正确），仍走页面真实监听链。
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

// 正确的按键派发：直接用 KeyboardEvent，key 值符合规范
const press = async (k, ms = 250) => {
  await ev(`(()=>{
    const KEYS = { enter:{key:'Enter',code:'Enter',vk:13}, arrowup:{key:'ArrowUp',code:'ArrowUp',vk:38},
      arrowdown:{key:'ArrowDown',code:'ArrowDown',vk:40}, escape:{key:'Escape',code:'Escape',vk:27} };
    const m = KEYS[${JSON.stringify(k)}] || { key: ${JSON.stringify(k)}, code: 'Digit' + ${JSON.stringify(k)}, vk: 48 + Number(${JSON.stringify(k)}) };
    const e = new KeyboardEvent('keydown', { key: m.key, code: m.code, keyCode: m.vk, which: m.vk, bubbles: true, cancelable: true });
    window.dispatchEvent(e);
    const e2 = new KeyboardEvent('keyup', { key: m.key, code: m.code, keyCode: m.vk, which: m.vk, bubbles: true, cancelable: true });
    window.dispatchEvent(e2);
    return 1;
  })()`);
  await api.wait(ms);
};

const dlg = async () => JSON.parse(await ev(`(()=>{ const x=window.__adv.state().dialogue;
  return JSON.stringify({open:x.open,scriptId:x.scriptId,lineIdx:x.lineIdx,typing:x.typing,
    inputMode:x.inputMode,cursor:x.cursor,armed:x.armed,
    nChoices:(x.choices?(x.choices.length||Object.keys(x.choices).length):0), choices:x.choices}); })()`));

OUT('1. 真实路径进探索模式');
await ev(`(()=>{ const b=[...document.querySelectorAll('button')].find(e=>/曲目/.test(e.textContent||'')); b&&b.click(); return 1; })()`);
await api.wait(500);
await ev(`(()=>{ const b=[...document.querySelectorAll('button')].find(e=>/探索模式/.test(e.textContent||'')); b&&b.click(); return 1; })()`);
await api.wait(4000);

OUT('2. 靠近 luxi → 真实 E（用 cdp.key，VK 表里有 e? 没有，用 eval 派发）');
const info = JSON.parse(await ev(`(()=>{ const s=window.__adv.state(); const l=(s.npcs||[]).find(n=>n.girl==='luxi'); return JSON.stringify({pos:l?l.pos:null}); })()`));
const px = info.pos ? (info.pos.x ?? info.pos[0]) : -4.13;
const pz = info.pos ? (info.pos.z ?? info.pos[2]) : -0.6;
log('  luxi @ (' + px.toFixed(2) + ',' + pz.toFixed(2) + ')');
await ev(`(()=>{ window.__adv.teleport(${px},0.05,${pz+1.2}); return 1; })()`);
await api.wait(900);
await press('e', 900);
let s = await dlg();
log('  按 E → ' + JSON.stringify({open:s.open,script:s.scriptId,line:s.lineIdx,typing:s.typing,inputMode:s.inputMode,n:s.nChoices}));

OUT('3. 真实回车推进 act1_open（v3 的错误已修正）');
let guard = 0;
while (s.open && guard++ < 10) {
  await press('enter', 500);
  s = await dlg();
  log('    enter#' + guard + ': script=' + s.scriptId + ' line=' + s.lineIdx + ' typing=' + s.typing + ' n=' + s.nChoices + ' open=' + s.open);
  if (s.scriptId === 'luxi_first') break;
  if (!s.open) break;
}

OUT('4. 若还在 act1_open 且已关闭，重新按 E 触发 luxi_first');
if (!s.open) {
  await api.wait(700);
  await press('e', 900);
  s = await dlg();
  log('  再按 E → script=' + s.scriptId + ' line=' + s.lineIdx + ' open=' + s.open);
  guard = 0;
  while (s.open && s.scriptId !== 'luxi_first' && guard++ < 10) {
    await press('enter', 500);
    s = await dlg();
    log('    推进: script=' + s.scriptId + ' line=' + s.lineIdx);
  }
}

OUT('5. 推到 luxi_first 的 lineIdx=1（第 2 行，三槽）');
guard = 0;
while (s.open && s.scriptId === 'luxi_first' && s.lineIdx < 1 && guard++ < 6) {
  await press('enter', 550);
  s = await dlg();
  log('    line=' + s.lineIdx + ' typing=' + s.typing + ' n=' + s.nChoices);
}

OUT('6. ★核心测量');
log('  scriptId=' + s.scriptId + ' lineIdx=' + s.lineIdx);
log('  inputMode = ' + s.inputMode);
log('  typing    = ' + s.typing);
log('  nChoices  = ' + s.nChoices);
log('  choices   = ' + JSON.stringify(s.choices));

if (s.typing) { await press('enter', 600); s = await dlg(); log('  回车收尾打字 → typing=' + s.typing); }

const c0 = s.cursor;
await press('3', 400); const s3 = await dlg();
await press('1', 400); const s1 = await dlg();
await press('arrowdown', 400); const sA = await dlg();
log('  按 3 → cursor ' + c0 + ' → ' + s3.cursor + (s3.cursor !== c0 ? '  ✅ 生效' : '  ❌ 无反应'));
log('  按 1 → cursor ' + s3.cursor + ' → ' + s1.cursor + (s1.cursor !== s3.cursor ? '  ✅ 生效' : '  ❌ 无反应'));
log('  按 ↓ → cursor ' + s1.cursor + ' → ' + sA.cursor + (sA.cursor !== s1.cursor ? '  ✅ 生效' : '  ❌ 无反应'));

OUT('7. 诊断口对照');
const mv = await ev(`(()=>{ try { const r=window.__adv.move('3'); return JSON.stringify({ret:r,cursor:window.__adv.state().dialogue.cursor}); } catch(e){ return JSON.stringify({err:String(e)}); } })()`);
log('  adv.move("3") → ' + mv);

OUT('8. 选第三槽（打字框）后的行为');
await press('3', 250); await press('enter', 250); await press('enter', 800);
const sp = await dlg();
log('  选第三槽后: inputMode=' + sp.inputMode + ' typing=' + sp.typing + ' line=' + sp.lineIdx);
const elVis = await ev(`(()=>{ const els=[...document.querySelectorAll('input,textarea')];
  const vis = els.filter(e=>e.offsetParent!==null).map(e=>({id:e.id||'',cls:(e.className||'').slice(0,20),ph:(e.placeholder||'').slice(0,20)}));
  return JSON.stringify(vis); })()`);
log('  可见输入框: ' + elVis);
if (sp.inputMode) {
  const b4 = (await dlg()).cursor;
  await press('1', 400);
  const a4 = (await dlg()).cursor;
  log('  打字框开着时按 1: cursor ' + b4 + ' → ' + a4 + (a4 === b4 ? '  ✅ 如预期不响应' : '  ⚠️ 意外响应'));
}

OUT('9. 汇总');
log('  luxi_first 第2行 inputMode = ' + s.inputMode + ', typing = ' + s.typing);
log('  数字键生效: ' + (s3.cursor !== c0 || s1.cursor !== s3.cursor ? '是 ✅' : '否 ❌'));
const errs = api.c.logs.filter(l => l.kind === 'exception' || l.kind === 'log.error');
log('  控制台错误: ' + (errs.length ? JSON.stringify(errs).slice(0, 300) : '0'));

await api.close();
process.exit(0);
