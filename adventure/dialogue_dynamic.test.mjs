import assert from 'node:assert/strict';

class Element {
  constructor(tag) { this.tagName = tag; this.children = []; this.style = {}; this.dataset = {}; this.listeners = {}; this.value = ''; this.textContent = ''; this.classList = { toggle() {} }; }
  appendChild(el) { this.children.push(el); return el; }
  set innerHTML(value) { this.children = []; }
  addEventListener(type, cb) { (this.listeners[type] ||= []).push(cb); }
  querySelector(tag) { return this.children.find((e) => e.tagName === tag) || null; }
  querySelectorAll() { return this.children; }
  contains(el) { return this.children.includes(el); }
  focus() {}
}
const values = new Map();
globalThis.localStorage = { getItem: (k) => values.get(k) ?? null, setItem: (k, v) => values.set(k, String(v)), removeItem: (k) => values.delete(k), key: (i) => [...values.keys()][i] ?? null, get length() { return values.size; } };
globalThis.document = { createElement: (tag) => new Element(tag), body: new Element('body') };
const requests = [];
globalThis.fetch = async (url, options) => {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  requests.push({ body: JSON.parse(options.body), resolve });
  return promise;
};
const { createDialogue, SCRIPTS } = await import('./dialogue.js');
const memory = await import('./dialogue_memory.js');
const tick = () => new Promise((r) => setImmediate(r));
const answer = (index, text) => requests[index].resolve({ ok: true, status: 200, text: async () => JSON.stringify({ reply: text }) });
const dlg = createDialogue();
const choice = (script, slot, env) => { dlg.start(script, env); dlg.next(); dlg.next(); dlg.next(); assert.equal(dlg.state().lineIdx, 1); dlg.choose(slot); };

choice('luxi_first', 0, { island: 'west', stage: '西翼图书室' });
assert.equal(requests.length, 1, 'slot 1 must generate instead of jumping to fixed reply');
assert.equal(dlg.state().lineIdx, 1);
assert.equal(memory.getTurns('luxi').length, 1, 'pending turn is durable immediately');
assert.equal(memory.getTurns('luxi')[0].environment.island, 'west');
assert.match(requests[0].body.messages[1].content, /西翼图书室/);
assert.match(requests[0].body.messages[1].content, /来源：slot1/);
assert.doesNotMatch(requests[0].body.messages[1].content, /玩家：我来找乐符/, 'current input must not appear as prior memory');
answer(0, '你想找乐符，我可以陪你，小读者。');
await tick(); await tick();
assert.equal(memory.getTurns('luxi').length, 1, 'AI replaces the pending record');
assert.equal(memory.getTurns('luxi')[0].source, 'ai');
dlg.next(); dlg.next();
assert.equal(dlg.state().open, false);
assert.equal(dlg.state().stats.trust, 5, 'branch effect is preserved');
assert.ok(dlg.flags().luxi_honest);

choice('luxi_first', 1, { island: 'home' });
assert.equal(requests.length, 2, 'slot 2 also generates');
assert.match(requests[1].body.messages[1].content, /来源：slot2/);
assert.match(requests[1].body.messages[1].content, /西翼图书室/, 'prior environment remains in NPC history');
dlg.next(); dlg.next(); dlg.next(); // skip, finish draft, finish branch before upstream
assert.equal(dlg.state().open, false);
const before = memory.getTurns('luxi').length;
answer(1, '路过也可以停一会儿，小读者。');
await tick(); await tick();
assert.equal(memory.getTurns('luxi').length, before, 'late answer upgrades original turn');
assert.equal(dlg.state().open, false, 'late answer cannot reopen UI');
assert.equal(memory.getTurns('luxi').at(-1).source, 'ai');

choice('aliu_first', 2, { island: 'east', stage: '断桥' });
assert.equal(dlg.state().inputMode, true);
const inputWrap = dlg.el.children[0].children.at(-1);
const input = inputWrap.children[0];
input.value = '我有点累，想歇会儿';
inputWrap.children[1].listeners.click[0]();
assert.equal(requests.length, 3, 'slot 3 free text generates');
assert.match(requests[2].body.messages[1].content, /来源：slot3/);
assert.doesNotMatch(requests[2].body.messages[1].content, /西翼图书室/, 'NPC memory is isolated');
const localText = memory.getTurns('aliu')[0].reply;
requests[2].resolve({ ok: false, status: 503, text: async () => 'offline' });
await tick(); await tick();
assert.equal(memory.getTurns('aliu').length, 1);
assert.equal(memory.getTurns('aliu')[0].degraded, true);
assert.ok(localText);
dlg.next(); dlg.next();
assert.equal(dlg.state().open, false);

// Repeating a question after saved context must be able to change the local answer.
choice('aliu_first', 2, { island: 'east', stage: '断桥' });
input.value = '我有点累，想歇会儿';
inputWrap.children[1].listeners.click[0]();
assert.notEqual(memory.getTurns('aliu').at(-1).reply, localText);
answer(3, '累了就坐下，搭档，我在这儿。');
await tick(); await tick(); dlg.close();

// Old saves and independent environment snapshots survive read/write.
memory.rememberTurn('legacy', { at: 1, user: '你好', reply: '你好' });
assert.equal(memory.getTurns('legacy')[0].environment.island, '');
for (let i = 0; i < 8; i++) memory.rememberTurn('bounded', { at: i + 1, turnId: 'b' + i, user: '问路', reply: '回答' });
assert.equal(memory.getTurns('bounded').length, memory.MAX_TURNS);
memory.rememberTurn('bounded', { turnId: 'b0', upgraded: true, source: 'ai', reply: '过时回答' });
assert.equal(memory.getTurns('bounded').length, memory.MAX_TURNS);
assert.ok(!memory.getTurns('bounded').some((t) => t.turnId === 'b0'), 'evicted late response must not displace newer memory');

// Dynamic response skips only its scripted answer, then preserves the shared continuation.
dlg.registerScripts({ multi: { id: 'multi', npc: 'yanchi', lines: [
  { text: '开场' }, { text: '你想问什么', choices: [{ text: '石头在说什么？', next: 2, flag: 'multi_chosen' }] },
  { text: '固定回答', effect: { trust: 2 }, next: 3 }, { text: '共同线索', flag: 'multi_hint' }, { text: '结束', end: true },
] } });
choice('multi', 0, { island: 'west' });
answer(4, '石头记着那些名字，朋友。'); await tick(); await tick();
dlg.next(); dlg.next();
assert.equal(dlg.state().lineIdx, 3);
dlg.next(); dlg.next();
assert.ok(dlg.flags().multi_hint);
dlg.close();

// Hard ending choices keep deterministic progression.
dlg.registerScripts({ act3_final_choice: { id: 'act3_final_choice', npc: 'luxi', lines: [{ text: '选择', choices: [{ text: '连通', next: 1, flag: 'ending_connect' }] }, { text: '结局', end: true }] } });
dlg.start('act3_final_choice'); dlg.next(); dlg.choose(0);
assert.equal(requests.length, 5);
assert.equal(dlg.state().lineIdx, 1);
dlg.close();
// ---- R7：实时 getEnvironment 覆盖 startEnvironment（即便 start() 不带 env） ----
const liveDlg = createDialogue({ getEnvironment: () => ({ island: 'd', stage: 'D 终局岛' }) });
liveDlg.start('luxi_first');   // 故意不带 env
liveDlg.next(); liveDlg.next(); liveDlg.next();
assert.equal(liveDlg.state().lineIdx, 1);
liveDlg.choose(0);             // slot1 触发动态回合，此时把环境写入记忆
const latestLuxi = memory.getTurns('luxi').at(-1);
assert.equal(latestLuxi.environment.island, 'd', 'live getEnvironment must override startEnvironment');
assert.equal(latestLuxi.environment.stage, 'D 终局岛', 'live stage must override startEnvironment');
if (requests.length) requests.at(-1).resolve({ ok: false, status: 503, text: async () => 'offline' }); // 收掉悬挂 fetch
await tick(); await tick();
liveDlg.close();

// ---- R6：触屏脚注分叉（触屏文案不含"回车暂定 / 再回车确定"） ----
const { inputMode: im } = await import('./input_mode.js');
const footElOf = (d) => d.el.children[0].children.find((e) => e.id === 'adv-dlg-foot');
const TOUCH_FOOT = '点按选项选择　点台词区继续';
const DESKTOP_FOOT = '↑↓/1-3 预选　回车暂定　再回车确定　空格/点击继续';
assert.equal(footElOf(dlg).textContent, DESKTOP_FOOT, 'default foot is desktop');
im.setOverride('touch');
const touchDlg = createDialogue();
assert.equal(footElOf(touchDlg).textContent, TOUCH_FOOT, 'touch foot must use FOOT_TOUCH');
touchDlg.start('luxi_first');
assert.equal(footElOf(touchDlg).textContent, TOUCH_FOOT, 'start() re-renders foot by current input mode');
im.setOverride(null);          // 复位，避免污染其他测试
touchDlg.close();
const backDlg = createDialogue();
assert.equal(footElOf(backDlg).textContent, DESKTOP_FOOT, 'foot returns to desktop after override reset');
backDlg.close();

console.log('PASS: dynamic slots 1/2/3, shared intent/context, branch effects, offline variation, NPC/environment memory, late upgrades, bounded legacy saves, ending progression, live getEnvironment override and R6 touch foot fork');
