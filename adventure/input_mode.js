/**
 * ============================================================
 * 输入模式检测（input_mode.js）—— task-18 移动端/桌面端分流
 * ============================================================
 * 纯逻辑模块：不 import THREE、不碰 canvas，可在 Node 里单测（用注入的 env）。
 *
 * 为什么需要它：本项目此前【零输入模式检测】——所有按键提示（HUD 速查、引导层、
 * 四岛键帽、对话 FOOT_DEFAULT）都是桌面键盘写死的，手机上会显示"按 E / 鼠标滚轮"这种
 * 按不了的操作；反过来桌面端也不该被提示"滑动转身"。
 *
 * 判定优先级（从硬到软）：
 *   1. 显式覆盖（QA / 用户可切换：?input=desktop|touch 或 setOverride）
 *   2. 指针精度 media query（pointer: coarse = 触屏为主，最准：iPad+妙控板、
 *      触屏笔记本都能被它区分，比 UA 靠谱）
 *   3. UA 移动关键词（Android/iPhone/iPad/Mobile）+ maxTouchPoints 兜底
 *   4. 兜底：desktop（桌面是"能处理触控提示"的安全侧？不——是"键盘提示"侧；
 *      两端都提供操作提示与真实输入，检测只影响显示哪一套提示）
 *
 * 双端约定（分流不破坏既有输入）：
 *   - 桌面：键盘 + 鼠标拖拽 + 滚轮（controller / islands.js 现状，不动）。
 *   - 移动：拖拽（Pointer Events 双端天然可用）+ 虚拟摇杆/触屏按键——
 *     虚拟控件【派发真实 KeyboardEvent 到 window】，由 controller.js / islands.js
 *     既有的 window keydown 监听接管，移动/跳跃/交互零改动、零回归。
 *   - html[data-input="desktop"|"touch"] + .input-desktop / .input-touch 互斥 class，
 *     CSS 负责提示文案互斥；JS 只负责写属性与通知重渲染。
 */

/** 从 window/navigator 里可抽出的检测输入（便于 Node 单测注入） */
function sniff(env = {}) {
  const win = env.window || (typeof window !== 'undefined' ? window : undefined);
  const nav = env.navigator || (typeof navigator !== 'undefined' ? navigator : undefined);

  // 1) 显式覆盖
  if (env.override === 'touch' || env.override === 'desktop') return env.override;

  // 2) 指针精度 media query（最准，支持触屏笔记本/平板+键盘的区分）
  try {
    const mq = win && typeof win.matchMedia === 'function' ? win.matchMedia : null;
    if (mq) {
      if (mq.call(win, '(pointer: coarse)').matches) return 'touch';
      if (mq.call(win, '(pointer: fine)').matches) return 'desktop';
    }
  } catch (e) { /* 老浏览器/注入环境无 matchMedia：往下走 */ }

  // 3) UA + 触摸点兜底
  const ua = String((nav && nav.userAgent) || '');
  const tp = Number((nav && nav.maxTouchPoints) || 0);
  const mobileUA = /Android|iPhone|iPad|iPod|Mobile|Silk|Opera Mini/i.test(ua);
  if (mobileUA && tp > 0) return 'touch';
  if (mobileUA) return 'touch';   // UA 明说移动端就信它（部分 WebView 不报 maxTouchPoints）
  if (tp > 1 && /Windows NT/.test(ua)) return 'desktop';  // 触屏 Windows 笔记本 = 桌面玩法（有实体键盘）

  // 4) 兜底：桌面
  return 'desktop';
}

/** 从 URL 读显式覆盖：?input=touch / ?input=desktop（QA 与"手机上想看桌面提示"用） */
function overrideFromSearch(search) {
  try {
    const q = new URLSearchParams(String(search || '').replace(/^\?/, ''));
    const v = (q.get('input') || q.get('inputmode') || '').toLowerCase();
    if (v === 'touch' || v === 'mobile') return 'touch';
    if (v === 'desktop') return 'desktop';
  } catch (e) { /* 非法 search 串忽略 */ }
  return null;
}

let current = null;               // 'touch' | 'desktop'
let override = null;              // 显式覆盖（null = 自动检测）
const listeners = new Set();      // (mode) => void
let bound = false;

function detectNow(env = {}) {
  const o = override !== null
    ? override
    : (env.override || overrideFromSearch((env.window || (typeof window !== 'undefined' ? window : undefined)) && window.location && window.location.search));
  return sniff({ ...env, override: o });
}

/** 写 html[data-input] —— CSS 互斥提示的唯一开关 */
function paint(mode) {
  try {
    const root = (typeof document !== 'undefined') && document.documentElement;
    if (root) root.setAttribute('data-input', mode);
  } catch (e) { /* 无 DOM（Node 单测）忽略 */ }
}

function emit() { for (const cb of listeners) { try { cb(current); } catch (e) { /* 监听器异常不拖垮模块 */ } } }

/** 绑定窗口级事件：跨设备插拔（触屏笔记本外接后变 desktop）、旋转/媒体查询变化 */
function bindLive(win) {
  if (bound || !win) return;
  bound = true;
  try {
    const mqCoarse = win.matchMedia && win.matchMedia('(pointer: coarse)');
    const onChange = () => { apply(detectNow({ window: win })); };
    if (mqCoarse && mqCoarse.addEventListener) mqCoarse.addEventListener('change', onChange);
    else if (mqCoarse && mqCoarse.addListener) mqCoarse.addListener(onChange);
  } catch (e) { /* 忽略 */ }
}

function apply(mode) {
  if (mode === current) return;
  current = mode;
  paint(mode);
  emit();
  syncGate();   // 门禁随模式自动开/关（touch 挂、desktop 卸）
}

// ============================================================
// 全局键盘门禁（规格一）—— 只改本文件
// ------------------------------------------------------------
// 设计：
//   - touch 模式下，在 window 注册 capture 阶段的 keydown/keyup 监听。
//     capture 阶段且首个触发，stopPropagation/stopImmediatePropagation 会让
//     main.js / ui.js / adventure/controller.js / islands.js 等在 window 上的
//     既有键盘监听（多为 bubble 阶段）完全收不到物理键盘事件。
//   - 放行规则：只有 e.__synthetic === true 的【合成事件】放行（本项目虚拟按键层
//     派发合成 KeyboardEvent 时置该 flag）；真实物理键盘（isTrusted===true 且无
//     __synthetic）在 touch 模式一律拦截。
//   - 文本输入豁免（必须）：事件 target 是文本录入控件（INPUT/TEXTAREA/SELECT/
//     contentEditable）时直接放行。手机软键盘打字产生的是【真实】keydown/keyup
//     （isTrusted、无 __synthetic），若被门禁吞掉，keydown 上 preventDefault 会
//     阻止字符插入，对话自由输入框/追问框在手机上就完全无法打字、无法回车发送。
//     豁免只看 e.target（软键盘事件的 target 就是输入框本身），不看
//     document.activeElement——合成事件从 window 派发时 activeElement 可能恰好
//     落在输入框，按 activeElement 判定会误放行物理键盘。
//   - 门禁状态：gated（是否已挂监听）、gatePaused（pauseKeyboard 临时关门禁）。
//   - 门禁随 inputMode 模式变化自动开/关：apply() 里调 syncGate()；desktop（含
//     ?input=desktop 覆盖）时 current === 'desktop'，不挂门禁。
let gated = false;        // 门禁是否已挂到 window
let gatePaused = false;   // pauseKeyboard(true) 临时关门禁（调试用）
let synthetic = false;    // signalSynthetic 窗口期标记（派发合成事件前置位，派发后清位）

function onGateKey(e) {
  // 文本输入豁免：target 是文本录入控件（INPUT/TEXTAREA/SELECT/contentEditable）时
  // 直接放行。手机软键盘打字是真实 keydown（无 __synthetic），preventDefault 会
  // 阻止字符插入，吞掉它输入框就没法打字/回车。只看 e.target，不看
  // document.activeElement（合成事件从 window 派发时 activeElement 可能恰在输入框，
  // 按 activeElement 判定会误放行物理键盘）。keydown/keyup 两监听共用本函数，均走此豁免。
  const t = e && e.target;
  if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
  // 只放行 __synthetic 合成事件；其余（真实物理键盘等）在 touch 模式全部拦截
  if (e && e.__synthetic === true) return;
  try {
    e.preventDefault();
    e.stopPropagation();
    if (e.stopImmediatePropagation) e.stopImmediatePropagation();
  } catch (err) { /* 个别事件对象可能只读，忽略 */ }
}

function attachGate() {
  if (gated) return;
  const win = (typeof window !== 'undefined') ? window : undefined;
  if (!win || !win.addEventListener) return;
  try {
    win.addEventListener('keydown', onGateKey, true);
    win.addEventListener('keyup', onGateKey, true);
    gated = true;
  } catch (e) { /* 无 DOM（Node 单测）忽略 */ }
}

function detachGate() {
  if (!gated) return;
  const win = (typeof window !== 'undefined') ? window : undefined;
  if (win && win.removeEventListener) {
    try {
      win.removeEventListener('keydown', onGateKey, true);
      win.removeEventListener('keyup', onGateKey, true);
    } catch (e) { /* 忽略 */ }
  }
  gated = false;
}

// 依据当前模式 + 暂停态同步门禁开闭；apply() 与 pauseKeyboard() 都会调它
function syncGate() {
  const want = (current === 'touch') && !gatePaused;
  if (want) attachGate(); else detachGate();
}

export const inputMode = {
  /** 当前模式（首次调用触发检测；无 DOM 环境也可调用） */
  get: () => (current || apply(detectNow()) || current),
  /** 'touch' | 'desktop' */
  isTouch: () => inputMode.get() === 'touch',
  isDesktop: () => inputMode.get() === 'desktop',
  /** 显式覆盖或恢复自动：setOverride('touch'|'desktop'|null) */
  setOverride(mode) {
    override = (mode === 'touch' || mode === 'desktop') ? mode : null;
    apply(detectNow());
    return override;
  },
  getOverride: () => override,
  /** 订阅变化（提示层重渲染用），返回退订函数 */
  onChange(cb) {
    if (typeof cb === 'function') listeners.add(cb);
    return () => listeners.delete(cb);
  },
  // ---- 全局键盘门禁（规格一） ----
  /** 开关门禁（调试）：true 临时关门禁（放行所有键盘事件），false 恢复按模式门禁 */
  pauseKeyboard(bool) {
    gatePaused = !!bool;
    syncGate();
    return gatePaused;
  },
  /** 门禁当前是否已挂到 window（touch 模式且未暂停时为 true） */
  isKeyboardGated: () => gated,
  /** 合成窗口期置位：虚拟按键层派发合成 KeyboardEvent 前 signalSynthetic(true)、派发后
   *  false；放行与否最终以事件上 e.__synthetic === true 为准（二者用其一即可）。 */
  signalSynthetic(bool) { synthetic = !!bool; return synthetic; },
  /** 页面加载时调用一次：检测 + 写属性 + 绑媒体查询 */
  init() {
    apply(detectNow());
    try { bindLive(typeof window !== 'undefined' ? window : undefined); } catch (e) { /* 忽略 */ }
    return current;
  },
  // ---- 测试注入口（不参与运行时） ----
  _sniff: sniff,
  _overrideFromSearch: overrideFromSearch,
};

export default inputMode;
