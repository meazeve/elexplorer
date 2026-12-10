/**
 * 只读实测 v2：确认按键是否真的送达页面、是否到达 dialogue.move()。
 * 上一轮发现 cursor 不动，需要区分三种可能：
 *   A. 按键没送达页面（CDP 焦点问题）→ 测试方法问题
 *   B. 按键送达但 index.js:1716 没转发 → 路由问题
 *   C. 转发到了但 handleChoiceKey 内部吞掉 → 状态机问题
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
const key = async (k, ms = 150) => { await api.key(k, 0); await api.wait(ms); };

// 装探针：记录所有 keydown 与 dialogue.move 调用
OUT('0. 装按键探针');
await ev(`(()=>{
  window.__probe = { keydown: [], moveCalls: [], handleCalls: [] };
  window.addEventListener('keydown', (e) => {
    window.__probe.keydown.push({ key: e.key, defaultPrevented: e.defaultPrevented, t: performance.now() });
  }, true);   // 捕获阶段，最早看到
  return 1;
})()`);
log('  已装 keydown 捕获探针');

OUT('1. 真实路径进探索模式');
await ev(`(()=>{ const els=[...document.querySelectorAll('button')]; const t=els.find(e=>/曲目/.test(e.textContent||'')); t&&t.click(); return 1; })()`);
await api.wait(500);
await ev(`(()=>{ const els=[...document.querySelectorAll('button')]; const t=els.find(e=>/探索模式/.test(e.textContent||'')); t&&t.click(); return 1; })()`);
await api.wait(4000);

OUT('2. 读 luxi 坐标 → 贴近 → 真实按 E');
const npcInfo = JSON.parse(await ev(`(()=>{
  const s = window.__adv.state();
  const l = (s.npcs||[]).find(n=>n.girl==='luxi') || null;
  return JSON.stringify({ pos: l ? l.pos : null, state: l ? l.state : null });
})()`));
log('  luxi: ' + JSON.stringify(npcInfo));
const px = npcInfo.pos ? (npcInfo.pos.x ?? npcInfo.pos[0]) : -4.13;
const pz = npcInfo.pos ? (npcInfo.pos.z ?? npcInfo.pos[2]) : -0.6;
await ev(`(()=>{ window.__adv.teleport(${px}, 0.05, ${pz + 1.2}); return 1; })()`);
await api.wait(900);
await key('e', 1000);
let d = JSON.parse(await ev(`(()=>{ const x=window.__adv.state().dialogue; return JSON.stringify({open:x.open,scriptId:x.scriptId,lineIdx:x.lineIdx,typing:x.typing,inputMode:x.inputMode,cursor:x.cursor,n:(x.choices||[]).length||0}); })()`));
log('  按E后: ' + JSON.stringify(d));

OUT('3. 关键：先按一次回车"收尾打字"，再看 typing 是否变 false');
await key('enter', 800);
d = JSON.parse(await ev(`(()=>{ const x=window.__adv.state().dialogue; return JSON.stringify({open:x.open,lineIdx:x.lineIdx,typing:x.typing,inputMode:x.inputMode,cursor:x.cursor,n:(x.choices||[]).length||0}); })()`));
log('  回车后: ' + JSON.stringify(d));

OUT('4. 此时按 3 / 1，看 cursor 与 move 是否被调用');
const probe0 = JSON.parse(await ev(`JSON.stringify({kd:window.__probe.keydown.slice(-6), cursor:window.__adv.state().dialogue.cursor, typing:window.__adv.state().dialogue.typing, inputMode:window.__adv.state().dialogue.inputMode})`));
log('  按前: ' + JSON.stringify(probe0));
await key('3', 400);
const p3 = JSON.parse(await ev(`(()=>{ const x=window.__adv.state().dialogue; return JSON.stringify({cursor:x.cursor,armed:x.armed,typing:x.typing,inputMode:x.inputMode,kd:window.__probe.keydown.slice(-3)}); })()`));
log('  按3后: ' + JSON.stringify(p3));
await key('1', 400);
const p1 = JSON.parse(await ev(`(()=>{ const x=window.__adv.state().dialogue; return JSON.stringify({cursor:x.cursor,armed:x.armed,typing:x.typing,inputMode:x.inputMode,kd:window.__probe.keydown.slice(-3)}); })()`));
log('  按1后: ' + JSON.stringify(p1));

OUT('5. 直接调 dialogue.move() 对照（绕开键盘路由，验证状态机本身）');
const beforeMove = JSON.parse(await ev(`(()=>{ const x=window.__adv.state().dialogue; return JSON.stringify({cursor:x.cursor}); })()`));
const moveRes = await ev(`(()=>{ try { const r = window.__adv.move ? window.__adv.move('3') : 'no-adv-move'; return JSON.stringify({ret:r, cursor:window.__adv.state().dialogue.cursor}); } catch(e){ return JSON.stringify({err:String(e)}); } })()`);
log('  adv.move("3") → ' + moveRes + '（前 cursor=' + beforeMove.cursor + '）');

OUT('6. 探针汇总：按键有没有送达页面');
const kd = JSON.parse(await ev(`JSON.stringify(window.__probe.keydown)`));
log('  keydown 总次数: ' + kd.length);
for (const k of kd.slice(-10)) log('    key=' + JSON.stringify(k.key) + ' defaultPrevented=' + k.defaultPrevented + ' t=' + k.t.toFixed(0));

OUT('7. 结论要素');
log('  三槽行: inputMode=' + d.inputMode + ' typing=' + d.typing);
log('  按3 cursor 变化: ' + probe0.cursor + ' → ' + p3.cursor);
log('  按1 cursor 变化: ' + p3.cursor + ' → ' + p1.cursor);
log('  按键送达页面: ' + (kd.length > 0 ? '是（' + kd.length + ' 次）' : '否 ← 测试方法问题'));

await api.close();
process.exit(0);
