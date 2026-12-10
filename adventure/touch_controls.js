/**
 * ============================================================
 * 虚拟触屏控件（touch_controls.js）—— task-18 移动端输入 / task-3 直接调用重构
 * ============================================================
 * 设计核心：
 *   优先【直接调用游戏函数】（__adv.press/release → controller、__adv.rhythmHit → rhythm.hit），
 *   无法无侵入直接调用的（交互 E / 返回 Esc，以及四岛、独立岛页的移动/节奏）才退回
 *   派发合成 KeyboardEvent，并一律置 e.__synthetic=true —— 键盘门禁（input_mode.js，另有人做）
 *   在 touch 模式只放行 __synthetic 事件、拦截真实物理键盘，两端监听链一致但互不串扰。
 *
 *   桌面端不挂这套（input_mode 判 touch 才显示，CSS 互斥）。
 *
 * 控件清单：
 *   · 左下 摇杆 → 方向键（主世界走位 / 岛内走位，两套引擎的移动键都吃方向键）
 *   · 右下 E（交互，下沿触发一次）/ 空格（按住=长按跳跃）
 *   · 左上  返回（Esc：主世界兜底退出 / 岛内返回主世界）
 *   · 右中  ＋/－ 缩放（派发 WheelEvent 到当前画布，等价滚轮；桌面禁用滑动缩放的对偶）
 *   · 节奏三轨 A/S/D：仅当 #adv-rhythm 可见时出现（200ms 轻量轮询），按下即 down+up 一对
 *
 * 触屏防误操作：全部控件 touch-action:none；container 在 HUD 之上单独放 pointer-events。
 */
import { inputMode } from './input_mode.js';

const K_ARROWS = [
  { key: 'ArrowUp', label: '▲', cls: 'up' },
  { key: 'ArrowDown', label: '▼', cls: 'down' },
  { key: 'ArrowLeft', label: '◀', cls: 'left' },
  { key: 'ArrowRight', label: '▶', cls: 'right' },
];

/* ============================================================
 * 直接调用 vs 合成事件退路
 * ============================================================ */
/**
 * 判定当前运行形态，决定能否走 __adv 直接调用：
 *   'main'        —— 主世界（adventure/index.js：window.__adv 就绪，且未进四岛）
 *                    移动/跳跃可直调 controller.press/release、节奏可直调 rhythm.hit。
 *   'island'      —— 四岛关卡（mountIslands 激活：有独立的 controller / rhythm 实例，
 *                    不在 __adv 的击打范围）→ 只能走合成事件退路。
 *   'standalone'  —— 独立四岛页（adventure/islands.js：无 window.__adv）→ 只能走合成事件退路。
 */
function mode() {
  const isl = window.__islandsMain;
  if (isl && isl.isActive && isl.isActive()) return 'island';
  if (window.__adv) return 'main';
  return 'standalone';
}

/** 只有「移动/跳跃」有 controller 直接调用（__adv.press/release 覆盖的方向键与空格）。 */
const DIRECT_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', ' ']);

function directAvailable(keyName) {
  return mode() === 'main'
    && DIRECT_KEYS.has(keyName)
    && !!(window.__adv && typeof window.__adv.press === 'function' && typeof window.__adv.release === 'function');
}

/** 合成键盘事件退路（一律置 __synthetic=true，门禁放行；与真实键盘走同一条监听链） */
function key(keyName, type) {
  try {
    const ev = new KeyboardEvent(type, {
      key: keyName, code: keyCodeOf(keyName),
      bubbles: true, cancelable: true,
    });
    ev.__synthetic = true;                 // 键盘门禁放行标记（input_mode.js）
    window.dispatchEvent(ev);
  } catch (e) { /* 老环境无 KeyboardEvent 构造：忽略（不影响其它控件） */ }
}
function pressSynthetic(keyName) { key(keyName, 'keydown'); }
function releaseSynthetic(keyName) { key(keyName, 'keyup'); }
function tapSynthetic(keyName) { key(keyName, 'keydown'); setTimeout(() => key(keyName, 'keyup'), 60); }

/** 按下：能直调 controller 就直调，否则合成事件退路（__synthetic=true） */
function pressKey(keyName) {
  if (directAvailable(keyName)) {
    try { window.__adv.press(keyName); return; } catch (e) { /* 落到退路 */ }
  }
  pressSynthetic(keyName);
}
function releaseKey(keyName) {
  if (directAvailable(keyName)) {
    try { window.__adv.release(keyName); return; } catch (e) { /* 落到退路 */ }
  }
  releaseSynthetic(keyName);
}
function tapKey(keyName) { pressKey(keyName); setTimeout(() => releaseKey(keyName), 60); }

/** 节奏三轨 A/S/D（lane 0/1/2）：
 *   主世界直接用 __adv.rhythmHit(lane)（→ 主世界 rhythm.hit，判定逻辑与键盘一致）；
 *   四岛 / 独立岛页有各自独立的 rhythm 实例，不在 __adv 范围 → 合成事件退路，
 *   rhythm_stage 的 capture 阶段监听自会路由到当前激活实例。 */
const RHYTHM_LANE_KEY = ['a', 's', 'd'];
function rhythmHit(lane) {
  if (mode() === 'main' && window.__adv && typeof window.__adv.rhythmHit === 'function') {
    try { window.__adv.rhythmHit(lane); return; } catch (e) { /* 落到退路 */ }
  }
  tapSynthetic(RHYTHM_LANE_KEY[lane] || 'a');   // down+up 一对，与真实按键同语义
}

function keyCodeOf(keyName) {
  return ({
    ArrowUp: 'ArrowUp', ArrowDown: 'ArrowDown', ArrowLeft: 'ArrowLeft', ArrowRight: 'ArrowRight',
    ' ': 'Space', Escape: 'Escape', e: 'KeyE', a: 'KeyA', s: 'KeyS', d: 'KeyD',
  })[keyName] || keyName;
}

/** 缩放：派发 WheelEvent 到当前生效画布（主世界 adv-canvas / 四岛 isl-canvas），等价滚轮 */
function zoom(deltaSign) {
  const canvas = document.querySelector('canvas.adv-canvas')
    || document.querySelector('#isl-canvas')
    || document.querySelector('canvas');
  if (!canvas) return;
  try {
    canvas.dispatchEvent(new WheelEvent('wheel', {
      deltaY: deltaSign > 0 ? 120 : -120,
      bubbles: true, cancelable: true,
    }));
  } catch (e) { /* 忽略 */ }
}

/** 找当前节奏关根节点（#adv-rhythm 由 rhythm_stage 注入，两套壳共用同一 id） */
function rhythmVisible() {
  const r = document.getElementById('adv-rhythm');
  return !!r && r.getClientRects().length > 0;
}

/** 摇杆：以按下点为圆心，向量归一化 → 维持一组方向键按下状态 */
function makeJoystick() {
  const pad = document.createElement('div');
  pad.className = 'tc-joystick';
  pad.setAttribute('aria-label', '移动摇杆');
  const knob = document.createElement('div');
  knob.className = 'tc-joystick__knob';
  pad.appendChild(knob);

  let activeId = null;
  let held = new Set();          // 当前按住的方向键
  const RADIUS = 44;              // 像素死区/行程
  const DEAD = 0.35;               // 归一化死区

  function setHeld(next) {
    for (const k of [...held]) if (!next.has(k)) { releaseKey(k); held.delete(k); }
    for (const k of next) if (!held.has(k)) { pressKey(k); held.add(k); }
  }

  function vecOf(clientX, clientY) {
    const r = pad.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    let dx = (clientX - cx) / RADIUS;
    let dy = (clientY - cy) / RADIUS;
    const len = Math.hypot(dx, dy);
    if (len > 1) { dx /= len; dy /= len; }
    return { dx, dy };
  }

  function applyVec(clientX, clientY) {
    const { dx, dy } = vecOf(clientX, clientY);
    knob.style.transform = 'translate(' + (dx * RADIUS).toFixed(1) + 'px,' + (dy * RADIUS).toFixed(1) + 'px)';
    const next = new Set();
    if (dy < -DEAD) next.add('ArrowUp');
    if (dy > DEAD) next.add('ArrowDown');
    if (dx < -DEAD) next.add('ArrowLeft');
    if (dx > DEAD) next.add('ArrowRight');
    setHeld(next);
  }

  function end() {
    activeId = null;
    setHeld(new Set());
    knob.style.transform = 'translate(0,0)';
  }

  pad.addEventListener('pointerdown', (e) => {
    activeId = e.pointerId;
    try { pad.setPointerCapture(e.pointerId); } catch (err) { /* 忽略 */ }
    applyVec(e.clientX, e.clientY);
    e.preventDefault();
  });
  pad.addEventListener('pointermove', (e) => {
    if (activeId === null || e.pointerId !== activeId) return;
    applyVec(e.clientX, e.clientY);
    e.preventDefault();
  });
  pad.addEventListener('pointerup', end);
  pad.addEventListener('pointercancel', end);
  pad.addEventListener('lostpointercapture', end);

  return { el: pad, destroy: end };
}

/** 通用按键按钮：mode=hold（按下保持，如空格）/ tap（下沿触发一次，如 E） */
function makeKeyButton(label, keyName, cls, mode) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'tc-btn ' + cls;
  b.textContent = label;
  b.setAttribute('aria-label', label);
  b.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    if (!keyName) return;   // 无绑定键的按钮（如 ＋－ 缩放）只 preventDefault，不派发 key:null 垃圾事件
    if (mode === 'hold') pressKey(keyName); else tapKey(keyName);
  });
  const up = () => { if (mode === 'hold') releaseKey(keyName); };
  b.addEventListener('pointerup', up);
  b.addEventListener('pointercancel', up);
  b.addEventListener('pointerleave', up);
  return b;
}

/**
 * 挂载虚拟控件。host = 宿主层（主世界 #adv-layer / 四岛 #isl-layer）。
 * 返回 { destroy() }。重复挂载（同 host 已有 #touch-controls）时复用旧实例。
 */
export function attachTouchControls(host) {
  if (!host) return { destroy() {} };
  const prev = host.querySelector('#touch-controls');
  if (prev) return { destroy() { prev.remove(); } };

  const root = document.createElement('div');
  root.id = 'touch-controls';
  root.className = 'touch-ctl';

  // ---- 左上：返回（Esc）----
  const back = makeKeyButton('⌂ 返回', 'Escape', 'tc-btn--back tap');
  root.appendChild(back);

  // ---- 左下：摇杆 ----
  const joy = makeJoystick();
  root.appendChild(joy.el);

  // ---- 右下：E + 空格 + 缩放 ----
  const right = document.createElement('div');
  right.className = 'tc-right';
  const btnE = makeKeyButton('E', 'e', 'tc-btn--e tap');
  const btnJump = makeKeyButton('跳', ' ', 'tc-btn--jump hold');
  const zoomIn = makeKeyButton('＋', null, 'tc-btn--zoom tap');
  const zoomOut = makeKeyButton('－', null, 'tc-btn--zoom tap');
  zoomIn.addEventListener('pointerdown', (e) => { e.preventDefault(); zoom(-1); }, { passive: false });
  zoomOut.addEventListener('pointerdown', (e) => { e.preventDefault(); zoom(1); }, { passive: false });
  right.append(zoomIn, zoomOut, btnJump, btnE);
  root.appendChild(right);

  // ---- 节奏三轨（仅 #adv-rhythm 可见时出现；down+up 一对，与真实按键同语义）----
  const lanes = document.createElement('div');
  lanes.className = 'tc-lanes';
  let laneIdx = 0;   // 0/1/2（A/S/D）
  for (const spec of [['A', 'a'], ['S', 's'], ['D', 'd']]) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'tc-btn tc-btn--lane';
    b.textContent = spec[0];
    b.setAttribute('aria-label', '节奏轨 ' + spec[0]);
    const lane = laneIdx++;
    b.addEventListener('pointerdown', (e) => { e.preventDefault(); rhythmHit(lane); });
    lanes.appendChild(b);
  }
  root.appendChild(lanes);

  host.appendChild(root);

  // 节奏层显隐轮询：200ms 只查一个 getClientRects，开销可忽略；避免为这个引入观察者复杂度
  const laneTimer = setInterval(() => {
    if (!root.isConnected) { clearInterval(laneTimer); return; }
    lanes.classList.toggle('on', rhythmVisible());
  }, 200);

  function destroy() {
    clearInterval(laneTimer);
    joy.destroy();
    if (root.parentNode) root.parentNode.removeChild(root);
  }
  return { destroy };
}

/** 仅 touch 模式挂载的门面（index.js / islands.html 各调一次） */
export function attachTouchControlsIfTouch(host) {
  if (inputMode.get() !== 'touch') return { destroy() {} };
  return attachTouchControls(host);
}

export default attachTouchControls;
