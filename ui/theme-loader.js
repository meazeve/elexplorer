/* ============================================================================
   ui/theme-loader.js —— 整站皮肤切换器（task-13）
   ----------------------------------------------------------------------------
   四套主题全部是 `:root[data-ui-theme="<name>"] { --c-*: … }` 形式的**变量覆盖**，
   因此换肤 = 改一个属性值：不动 DOM、不改选择器、不触发重排，只在样式层重算变量。

   设计要点
   1. **自安装**：被 `<script type="module" src="./ui/theme-loader.js">` 引入即生效，
      不需要调用方做任何事。Lead 只在 index.html 加那一行。
   2. **零闪烁**：
      · 四套主题的 <link> 一次性全部注入（规则又以 [data-ui-theme] 互斥），
        切换时样式表**早已解析完毕**，只改属性 → 下一帧即生效，无网络、无 FOUC。
      · 首次加载若记住的主题不是默认，先把上次成功加载过的 CSS 文本从 localStorage
        同步注入 <style>，再让 <link> 接管 → 首帧就是目标主题（首次访问无缓存时回退默认基线）。
   3. **持久化**：localStorage 键 `elexplorer.ui-theme`。
   4. **API 稳定**：挂到 `window.__ui` 上（与 ui/shell.js 的 API 共存）：
        window.__ui.setTheme(name) -> boolean   // 未知名字返回 false，不抛错
        window.__ui.themes()       -> string[]  // 固定 4 个名字
        window.__ui.theme()        -> string    // 当前主题名
        window.__ui.themeInfo()    -> {name,label,zh}[]（附加，方便做选择器 UI）
      用属性访问器桥接：即使用户脚本顺序是 shell.js 之后才执行本文件，最后 `window.__ui = api`
      的那次赋值也会被 setter 接住并把主题方法合进去；反过来（本文件先执行）也不会挡住
      shell.js 的赋值（setter 里合并，不覆盖）。
   5. 其它：派发 `ui:themechange` 事件；任何异常都被吞掉且不破坏页面（换肤不该是致命能力）。
   ========================================================================== */

const THEMES = ['glass-amber', 'brass-gramophone', 'ink-porcelain', 'neon-spectrum'];
const DEFAULT_THEME = 'glass-amber';
const ATTR = 'data-ui-theme';
const STORAGE_KEY = 'elexplorer.ui-theme';
const CACHE_PREFIX = 'elexplorer.ui-theme-css:';
const SHEET_MARK = 'data-ui-theme-sheet';
const CACHE_MARK = 'data-ui-theme-cache';
const BRIDGE_MARK = '__uiThemeBridge';
const PICKER_MARK = 'data-ui-theme-picker-css';   // 选择器样式表 <link> 的标记
const PICKER_BOUND = 'data-ui-theme-picker-bound'; // 选择器已绑定事件的标记（防重复绑定）

const THEME_LABELS = {
  'glass-amber': { label: 'Glass Amber', zh: '琉璃留声（基线）' },
  'brass-gramophone': { label: 'Brass Gramophone', zh: '黄铜留声机' },
  'ink-porcelain': { label: 'Ink Porcelain', zh: '水墨青瓷' },
  'neon-spectrum': { label: 'Neon Spectrum', zh: '频谱霓虹' },
};

const state = { name: DEFAULT_THEME };

function isTheme(name) {
  return typeof name === 'string' && THEMES.indexOf(name.trim().toLowerCase()) >= 0;
}

function normalize(name) {
  const key = isTheme(name) ? name.trim().toLowerCase() : null;
  return key;
}

/* ───────────────────────────── 存储 ───────────────────────────── */

function save(name) {
  try { window.localStorage.setItem(STORAGE_KEY, name); } catch (e) { /* 隐私模式/配额满：忽略 */ }
}

function readCache(name) {
  try { return window.localStorage.getItem(CACHE_PREFIX + name) || ''; } catch (e) { return ''; }
}

function writeCache(name, text) {
  try {
    if (text && text.length < 200000) window.localStorage.setItem(CACHE_PREFIX + name, text);
  } catch (e) { /* ignore */ }
}

/* ─────────────────────────── 样式表注入 ─────────────────────────── */

function themeHref(name) {
  try { return new URL('./themes/' + name + '.css', import.meta.url).href; }
  catch (e) { return './themes/' + name + '.css'; }
}

/** 同步注入"上次加载过的主题 CSS 文本"，让首次绘制就是目标主题（无缓存则跳过）。 */
function injectCachedStyle(name) {
  if (!document.head) return;
  if (document.querySelector('style[' + CACHE_MARK + '="' + name + '"]')) return;
  const text = name === DEFAULT_THEME ? '' : readCache(name);
  if (!text) return;
  try {
    const style = document.createElement('style');
    style.setAttribute(CACHE_MARK, name);
    style.textContent = text;
    document.head.appendChild(style);
  } catch (e) { /* ignore */ }
}

/** 四套主题样式表一次性全部挂上（互斥规则，常驻不切换 → 换肤零网络、零闪烁）。 */
function ensureSheets() {
  if (!document.head) return;
  for (const name of THEMES) {
    const sel = 'link[' + SHEET_MARK + '="' + name + '"]';
    if (document.querySelector(sel)) continue;
    try {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.setAttribute(SHEET_MARK, name);
      link.href = themeHref(name);
      link.addEventListener('load', () => { cacheSheet(name, link); }, { once: true });
      document.head.appendChild(link);
    } catch (e) { /* ignore */ }
  }
}

/** 把某套主题的最终 CSS 文本缓存起来，供下次首帧同步使用。 */
function cacheSheet(name, link) {
  try {
    if (!window.fetch) return;
    fetch(link.href, { cache: 'no-store' })
      .then((r) => (r.ok ? r.text() : ''))
      .then((text) => { if (text) writeCache(name, text); })
      .catch(() => { /* ignore */ });
  } catch (e) { /* ignore */ }
}

/** 皮肤选择器的样式（task-21）：由换肤器自己注入，不占 index.html 的 <link> 顺序。 */
function ensurePickerSheet() {
  if (!document.head) return;
  if (document.querySelector('link[' + PICKER_MARK + ']')) return;
  try {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.setAttribute(PICKER_MARK, '1');
    link.href = new URL('./themes/theme-picker.css', import.meta.url).href;
    document.head.appendChild(link);
  } catch (e) { /* ignore */ }
}

/** 首次加载时缓存当前主题（用户上次选的那套），供下次首帧同步使用。 */
function refreshCache(name) {
  if (!document.head) return;
  if (name === DEFAULT_THEME) return;
  const link = document.querySelector('link[' + SHEET_MARK + '="' + name + '"]');
  if (link) cacheSheet(name, link);
}

/* ─────────────────────────── 应用 / 读取 ─────────────────────────── */

function apply(name) {
  state.name = name;
  const root = document.documentElement;
  if (root) {
    try { root.setAttribute(ATTR, name); } catch (e) { /* ignore */ }
  }
  // 可测性：换肤时刻打一个 performance mark（零视觉影响），QA 用它算"首帧是否已带主题"
  try { if (typeof performance !== 'undefined' && performance.mark) performance.mark('ui-theme-applied:' + name); } catch (e) { /* ignore */ }
  // 通知素材层：贴图也要跟着皮肤换（ui2_assets 重探变体 + 必要时把 --tex-rank-* 改写回基础款）
  // 未加载时静默跳过；ui2_assets 初始化时会自己读 <html data-ui-theme> 对齐。
  try {
    if (window.__ui2 && typeof window.__ui2.applyTheme === 'function') {
      void window.__ui2.applyTheme(name);
    }
  } catch (e) { /* ignore */ }
  try {
    document.dispatchEvent(new CustomEvent('ui:themechange', { detail: { name } }));
  } catch (e) { /* ignore */ }
  refreshCache(name);
}

function currentTheme() {
  return state.name;
}

function applyTheme(name, opts) {
  try {
    const key = normalize(name);
    if (!key) return false;                 // 未知名字：返回 false，不抛错、不改现状
    apply(key);
    if (!opts || opts.persist !== false) {
      save(key);
      // 立即把目标主题的 CSS 文本预热进缓存（下次首帧同步可用）
      const link = document.querySelector('link[' + SHEET_MARK + '="' + key + '"]');
      if (link) cacheSheet(key, link);
    }
    return true;
  } catch (e) {
    return false;                            // 换肤失败绝不把页面搞崩
  }
}

/* ─────────────────── 皮肤选择器（调音台「设置」分页）───────────────────
   HTML 约定（index.html 里静态存在，不是这里创建的）：
     .c-theme-picker[role=radiogroup] > button.c-theme[role=radio][data-theme]
     #theme-hint  ← 提示行（默认文案 / 失败文案）
   行为约定：
     · 点击即时生效（走 applyTheme，与 __ui.setTheme 同一实现）
     · aria-checked 唯一；roving tabindex（Tab 只落在选中项上，方向键在组内移动并选中）
     · 失败（applyTheme 返回 false）→ 不改 aria-checked，提示行报错，不抛错
     · 主题从别处改变（控制台 / 对照页）→ 监听 ui:themechange 同步
   ─────────────────────────────────────────────────────────────────── */

const HINT_DEFAULT = '切换即时生效，不需要刷新；选择会记住。';
const HINT_FAIL = '切换失败：这套皮肤没能载入（已保持原来的皮肤）。';

function pickerEls() {
  if (typeof document === 'undefined') return null;
  const group = document.querySelector('.c-theme-picker');
  if (!group) return null;
  const buttons = Array.prototype.slice.call(group.querySelectorAll('.c-theme[data-theme]'));
  if (!buttons.length) return null;
  return { group, buttons, hint: document.getElementById('theme-hint') };
}

function setHint(els, text, bad) {
  if (!els || !els.hint) return;
  els.hint.textContent = text;
  if (bad) els.hint.setAttribute('data-state', 'bad');
  else els.hint.removeAttribute('data-state');
}

/** 让 aria-checked / tabindex 跟随给定主题（不触发持久化、不触发换肤） */
function syncPicker(name) {
  const els = pickerEls();
  if (!els) return;
  let matched = false;
  for (const btn of els.buttons) {
    const on = btn.getAttribute('data-theme') === name;
    btn.setAttribute('aria-checked', on ? 'true' : 'false');
    btn.tabIndex = on ? 0 : -1;          // roving tabindex：Tab 只停在选中项
    if (on) matched = true;
  }
  if (!matched) {                        // 当前主题不在选择器里（脏值/未来新增）→ 不假装选中任何一项
    for (const btn of els.buttons) btn.setAttribute('aria-checked', 'false');
    els.buttons[0].tabIndex = 0;
  }
  setHint(els, HINT_DEFAULT, false);
}

/** 走公开 API：需求要求"点击 → __ui.setTheme(name)"；没有 __ui 时才退回内部实现。 */
function callSetTheme(name) {
  try {
    const ui = window.__ui;
    if (ui && typeof ui.setTheme === 'function') {
      // 公开 API 约定返回 boolean；返回非 true 一律视为失败
      return ui.setTheme(name) === true;
    }
  } catch (e) {
    return false;
  }
  return applyTheme(name) === true;
}

function selectFromPicker(name, focusBtn) {
  const ok = callSetTheme(name);
  if (!ok) {
    // 失败：状态不动（不把 aria-checked 挪到没生效的项上），只报错
    setHint(pickerEls(), HINT_FAIL, true);
    return false;
  }
  syncPicker(state.name);
  if (focusBtn) { try { focusBtn.focus({ preventScroll: true }); } catch (e) { /* ignore */ } }
  return true;
}

function initThemePicker() {
  if (typeof document === 'undefined') return;
  const els = pickerEls();
  if (!els) return;
  if (els.group.getAttribute(PICKER_BOUND) === '1') { syncPicker(state.name); return; }
  els.group.setAttribute(PICKER_BOUND, '1');

  // 点击：事件委托（面板里将来增删按钮也不用重新绑定）
  els.group.addEventListener('click', (ev) => {
    const target = ev.target && ev.target.closest ? ev.target.closest('.c-theme[data-theme]') : null;
    if (!target || !els.group.contains(target)) return;
    ev.preventDefault();
    selectFromPicker(target.getAttribute('data-theme'), target);
  });

  // 键盘：方向键/Home/End 在组内移动并即时选中（WAI-ARIA radiogroup 惯例）；
  // Enter/Space 交给按钮原生行为（会触发上面的 click）。
  els.group.addEventListener('keydown', (ev) => {
    const cur = pickerEls();
    if (!cur) return;
    const keys = ['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp', 'Home', 'End'];
    if (keys.indexOf(ev.key) < 0) return;
    const list = cur.buttons;
    const n = list.length;
    const from = list.indexOf(document.activeElement);
    let to = from;
    if (ev.key === 'Home') to = 0;
    else if (ev.key === 'End') to = n - 1;
    else if (ev.key === 'ArrowRight' || ev.key === 'ArrowDown') to = (from < 0 ? 0 : (from + 1) % n);
    else to = (from < 0 ? n - 1 : (from - 1 + n) % n);
    ev.preventDefault();
    const target = list[to];
    if (!target) return;
    target.focus({ preventScroll: true });
    selectFromPicker(target.getAttribute('data-theme'), null);
  });

  // 别处改了主题（控制台 / 对照页按钮）→ 同步选择器
  document.addEventListener('ui:themechange', (ev) => {
    const name = ev && ev.detail && ev.detail.name ? ev.detail.name : state.name;
    syncPicker(name);
  });

  syncPicker(state.name);
}

/* ─────────────────────────── window.__ui 桥 ─────────────────────────── */

function decorate(api) {
  if (!api || (typeof api !== 'object' && typeof api !== 'function')) return api;
  const def = (key, value) => {
    try {
      Object.defineProperty(api, key, { configurable: true, enumerable: false, writable: true, value });
    } catch (e) {
      try { api[key] = value; } catch (e2) { /* ignore */ }
    }
  };
  def('setTheme', function setTheme(name, opts) { return applyTheme(name, opts); });
  def('themes', function themes() { return THEMES.slice(); });
  def('theme', function theme() { return currentTheme(); });
  def('themeInfo', function themeInfo() {
    return THEMES.map((name) => ({
      name,
      label: (THEME_LABELS[name] && THEME_LABELS[name].label) || name,
      zh: (THEME_LABELS[name] && THEME_LABELS[name].zh) || name,
    }));
  });
  return api;
}

function installBridge() {
  let desc = null;
  try { desc = Object.getOwnPropertyDescriptor(window, '__ui'); } catch (e) { desc = null; }

  // 已经装过桥（configurable 的访问器且带标记）→ 只补装饰，不重复定义
  if (desc && desc.get && desc.get[BRIDGE_MARK]) {
    try { if (window.__ui) decorate(window.__ui); } catch (e) { /* ignore */ }
    return;
  }

  // 无法重定义：尽力直接装饰现有对象，并在 load 后再补一次
  if (desc && desc.configurable === false) {
    try { if (desc.value) decorate(desc.value); } catch (e) { /* ignore */ }
    return;
  }

  // ★ 关键：页面里可能已经有别人（如 QA 首帧探针 / 埋点）给 window.__ui 装了访问器。
  //   我们必须**串接**它（读它的值、写的时侯也转发给它），绝不能把它包着的 api 弄丢。
  const prevGet = desc && typeof desc.get === 'function' ? desc.get : null;
  const prevSet = desc && typeof desc.set === 'function' ? desc.set : null;
  const hasValue = !!desc && Object.prototype.hasOwnProperty.call(desc, 'value');

  const readPrev = () => {
    try {
      if (hasValue) return desc.value;
      if (prevGet) return prevGet.call(window);
    } catch (e) { /* ignore */ }
    return null;
  };

  let holder = readPrev();
  if (holder) decorate(holder);

  const getter = function () {
    if (holder) return holder;
    return readPrev();               // 兼容"后来才被赋值"的情况
  };
  getter[BRIDGE_MARK] = true;
  const setter = function (value) {
    if (prevSet) { try { prevSet.call(window, value); } catch (e) { /* ignore */ } }
    const decorated = decorate(value);
    holder = decorated || readPrev() || null;
  };

  try {
    Object.defineProperty(window, '__ui', {
      configurable: true,
      enumerable: true,
      get: getter,
      set: setter,
    });
  } catch (e) { /* ignore */ }

  // 兜底：有脚本用 defineProperty 覆盖了访问器时，load / DOMContentLoaded 后再合一次
  const lateDecorate = () => { try { if (window.__ui) decorate(window.__ui); } catch (e) { /* ignore */ } };
  try { window.addEventListener('load', lateDecorate, { once: true }); } catch (e) { /* ignore */ }
  try {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', lateDecorate, { once: true });
  } catch (e) { /* ignore */ }
}

/* ───────────────────────────── 自安装 ───────────────────────────── */

function boot() {
  if (typeof document === 'undefined' || typeof window === 'undefined') return;

  let rawSaved = null;
  try { rawSaved = window.localStorage.getItem(STORAGE_KEY); } catch (e) { rawSaved = null; }
  const saved = normalize(rawSaved) || DEFAULT_THEME;
  // 存了脏值（手改/旧版本留下的）→ 回退默认，并把脏值清成默认，避免每次启动都走回退分支
  if (rawSaved && !normalize(rawSaved)) save(DEFAULT_THEME);

  // 1) 首帧同步：先注入上次主题的 CSS 文本（无缓存时留空 → 用基线，基线 == glass-amber）
  injectCachedStyle(saved);

  // 2) 立刻确定属性（属性变化不触发重排；样式表还没到时也已经是"语义正确"的状态）
  apply(saved);

  // 3) 四套样式表常驻（切换只改属性）+ 选择器样式
  ensureSheets();
  ensurePickerSheet();

  // 4) 挂 API
  installBridge();

  // 4b) 皮肤选择器（调音台「设置」分页里那段静态 HTML 若存在就绑定）
  initThemePicker();
  // 面板可能是后插入的（或本文件早于 body 完成）：DOMContentLoaded / load 再兜一次，幂等
  try {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', () => { ensurePickerSheet(); initThemePicker(); }, { once: true });
    }
    window.addEventListener('load', () => { ensurePickerSheet(); initThemePicker(); }, { once: true });
  } catch (e) { /* ignore */ }

  // 5) 对外兜底出口（__ui 被别的东西整体替换时也能用）
  try {
    window.__uiTheme = {
      setTheme: (name, opts) => applyTheme(name, opts),
      themes: () => THEMES.slice(),
      theme: () => currentTheme(),
      themeInfo: () => THEME_LABELS,
      syncPicker: () => syncPicker(state.name),
    };
  } catch (e) { /* ignore */ }

  // 6) 素材层对齐：__ui2 可能在本次 apply() 之后才被 import（main.js → ui2_assets.js）。
  //    它 init 时会读 data-ui-theme，但 if 顺序反过来（素材先就绪、主题后挂）也得对齐一次。
  const syncAssets = () => {
    try { if (window.__ui2 && typeof window.__ui2.applyTheme === 'function') void window.__ui2.applyTheme(state.name); } catch (e) { /* ignore */ }
  };
  syncAssets();
  try { window.addEventListener('load', syncAssets, { once: true }); } catch (e) { /* ignore */ }
}

boot();

const themeApi = {
  setTheme: (name, opts) => applyTheme(name, opts),
  themes: () => THEMES.slice(),
  theme: () => currentTheme(),
};

export default themeApi;
export { applyTheme as setTheme, THEMES, DEFAULT_THEME };
