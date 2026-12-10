/**
 * ============================================================================
 * adventure/islands_integration.js —— 四岛关卡挂进 adventure 主流程的那一层
 * ----------------------------------------------------------------------------
 * 架构（Lead 已批准）：**同一 renderer、同一 rAF、换 scene**
 *   · 岛内容住在 `island_scenes.js` 自己的 THREE.Scene / 相机里；
 *   · `adventure/index.js` 的 `frame()` 在四岛模式下早退，改为
 *     `islandsMode.update(dt)` + `renderer.render(islands.scene, islands.camera)`；
 *   · 主世界那一帧完全不跑（不更新、不渲染），所以不存在两套世界叠画。
 *
 * 本文件只做四件事：
 *   1. 注入 `islands_main.css`（**唯一 id，重复 attach 不会重复插 link**）；
 *   2. 在 #adv-layer 里放一个「进入四岛」入口按钮 + 岛内 HUD 宿主；
 *   3. 管理「进入 / 离开」的状态机（engaged = 从点进入开始，到 leave 结束），
 *      并把控制器交给 index.js（`advApi.mountIslands(controller)`）；
 *   4. 暴露 `window.__islandsMain` 给 CDP 自测用（enter/leave/state/gpu）。
 *
 * 约定：
 *   · 只在 `engaged` 期间给 canvas 挂岛内输入监听，离开立刻摘掉（不常驻）；
 *   · 存档 / dialogue / triggers 的接线在后续里程碑挂到 `onEvent` 上，本层只负责转发。
 * ========================================================================== */

import { createIslandScenes, prefetchIslandsPlayerModel } from './island_scenes.js';
import { loadScenesState, saveScenesState } from './save.js';

const CSS_ID = 'islands-main-css';
const CSS_HREF = 'adventure/islands_main.css';

/** 幂等注入样式：同一个 id 只插一次（重复 mount / HMR / QA reboot 都安全） */
function ensureCss() {
  if (typeof document === 'undefined') return;
  if (document.getElementById(CSS_ID)) return;
  const link = document.createElement('link');
  link.id = CSS_ID;
  link.rel = 'stylesheet';
  link.href = CSS_HREF;
  document.head.appendChild(link);
}

/**
 * 把四岛挂到 adventure 实例上。
 * @param {object} advApi  createAdventure() 返回的 api（含 renderer / scene / camera / canvas / mountIslands）
 * @param {object} [opts]  { entryLabel, onEvent }
 * @returns {{ controller:object, enter:Function, leave:Function, dispose:Function, state:Function }}
 */
export function attachIslands(advApi, opts = {}) {
  const { entryLabel = '进入四岛', onEvent = null } = opts;

  if (!advApi || typeof advApi.mountIslands !== 'function') {
    console.warn('[islands] index.js 没有暴露 mountIslands()，跳过四岛挂载');
    return null;
  }

  ensureCss();

  // 挂在主世界时就预加载岛内玩家模型（19MB）：等玩家满足条件进岛时模型已就绪，
  // 不再出现「进岛先跑十几秒胶囊体」。
  try { prefetchIslandsPlayerModel(); } catch (e) { /* 预加载失败保留胶囊兜底 */ }

  const wrap = advApi.canvas ? advApi.canvas.parentElement : null;
  const renderer = advApi.renderer;

  /* ---------- 入口按钮（主世界里点一下进四岛） ---------- */
  let entryBtn = null;
  if (wrap && !wrap.querySelector('#islands-main-entry')) {
    entryBtn = document.createElement('button');
    entryBtn.id = 'islands-main-entry';
    entryBtn.type = 'button';
    entryBtn.className = 'islands-main-entry';
    entryBtn.title = '进入四岛关卡（Phase 6）；键盘快捷键 Z';
    entryBtn.textContent = entryLabel + ' · Z';
    wrap.appendChild(entryBtn);
  } else if (wrap) {
    entryBtn = wrap.querySelector('#islands-main-entry');
  }
  if (entryBtn) {
    entryBtn.title = '进入四岛关卡（Phase 6）；键盘快捷键 Z';
    entryBtn.textContent = entryLabel + ' · Z';
  }

  /* ---------- 进入门控：靠近律析 + 信任 / 收集达标，才允许进四岛 ---------- */
  // 产品规则（2026-11-18）：不再点按钮直接进；必须走到律析身边并满足条件。
  // 阈值集中在这里，后续调整只改这一处。
  const ENTRY_RULE = {
    npc: 'luxi',
    radius: 3.6,        // 与律析的水平距离 ≤ 3.6m
    minTrust: 10,       // 信任 ≥ 10
    minItems: 1,        // 已收集 ≥ 1 件
    hintRadius: 9,      // 距离 9m 内才显示条件面板，避免满屏常驻
  };

  let gateEl = null;
  if (wrap && !wrap.querySelector('#islands-main-gate')) {
    gateEl = document.createElement('div');
    gateEl.id = 'islands-main-gate';
    gateEl.className = 'islands-main-gate';
    gateEl.hidden = true;
    wrap.appendChild(gateEl);
  } else if (wrap) {
    gateEl = wrap.querySelector('#islands-main-gate');
  }

  const gate = { near: false, dist: Infinity, trust: 0, items: 0, eligible: false, reason: 'near', dialogueOpen: false };

  /** 从主世界状态里算一次门控条件（state() 比较重，所以按 400ms 轮询，不每帧跑） */
  function readGate() {
    let st = null;
    gate.dialogueOpen = false;   // 每次重算，避免上一次对话态残留
    try { st = typeof advApi.state === 'function' ? advApi.state() : null; } catch (e) { st = null; }
    if (!st || !st.player || !st.player.pos) return gate;
    gate.dialogueOpen = !!(st.dialogue && st.dialogue.open);   // 对话打开时避让四岛提示/按钮
    const p = st.player.pos;
    let dist = Infinity;
    for (const n of (st.npcList || [])) {
      if (n.girl !== ENTRY_RULE.npc) continue;
      dist = Math.min(dist, Math.hypot(n.x - p.x, n.z - p.z));
    }
    gate.dist = dist;
    gate.near = dist <= ENTRY_RULE.radius;
    gate.trust = (st.stats && st.stats.trust) || 0;
    gate.items = (st.inventory && st.inventory.total) || 0;
    gate.eligible = gate.near && gate.trust >= ENTRY_RULE.minTrust && gate.items >= ENTRY_RULE.minItems;
    gate.reason = !gate.near ? 'near' : (gate.trust < ENTRY_RULE.minTrust ? 'trust' : (gate.items < ENTRY_RULE.minItems ? 'items' : 'ok'));
    return gate;
  }

  // 玩家主动点右上 × 关闭后，本次靠近不再自动弹出；走远（超出 hintRadius）再靠近才恢复。
  let gateDismissed = false;
  function dismissGate() {
    gateDismissed = true;
    setGateHidden(true);
    if (entryBtn) entryBtn.hidden = true;
  }
  if (gateEl) {
    gateEl.addEventListener('dialogclose', dismissGate);
    // 面板每 400ms 用 innerHTML 重写，× 是新节点 → 用事件委托绑在容器上
    gateEl.addEventListener('click', (e) => {
      if (e.target && e.target.closest && e.target.closest('.islands-gate-close')) {
        e.preventDefault();
        e.stopPropagation();
        dismissGate();
      }
    });
  }

  function setGateHidden(hidden) {
    if (!gateEl) return;
    if (hidden) {
      gateEl.hidden = true;
      gateEl.style.setProperty('display', 'none', 'important');
    } else {
      gateEl.hidden = false;
      gateEl.style.removeProperty('display');
    }
  }

  function renderGate() {
    // 玩家已主动关闭：走出提示范围后自动解除 dismissed，允许下次靠近再显示
    if (gateDismissed && gate.dist > (ENTRY_RULE.hintRadius || 8) + 1) gateDismissed = false;
    if (gateDismissed) {
      setGateHidden(true);
      if (entryBtn) entryBtn.hidden = true;
      return;
    }
    if (engaged || entering || gate.dialogueOpen) {
      setGateHidden(true);
      if (entryBtn) entryBtn.hidden = true;
      return;
    }
    const show = gate.dist <= ENTRY_RULE.hintRadius;
    if (gateEl) {
      setGateHidden(!show);
      if (show) {
        const mark = (b) => (b ? '✓' : '·');
        gateEl.innerHTML =
          '<button type="button" class="dlg-close islands-gate-close" aria-label="关闭通行条件" title="关闭通行条件">×</button>'
          + '<div class="islands-main-gate__title">进入四岛 · 通行条件</div>'
          + '<div class="islands-main-gate__row' + (gate.near ? ' is-ok' : '') + '">'
          + mark(gate.near) + ' 靠近律析（' + (Number.isFinite(gate.dist) ? gate.dist.toFixed(1) : '—') + 'm / ' + ENTRY_RULE.radius + 'm）</div>'
          + '<div class="islands-main-gate__row' + (gate.trust >= ENTRY_RULE.minTrust ? ' is-ok' : '') + '">'
          + mark(gate.trust >= ENTRY_RULE.minTrust) + ' 信任 ≥ ' + ENTRY_RULE.minTrust + '（当前 ' + Math.round(gate.trust) + '）</div>'
          + '<div class="islands-main-gate__row' + (gate.items >= ENTRY_RULE.minItems ? ' is-ok' : '') + '">'
          + mark(gate.items >= ENTRY_RULE.minItems) + ' 收集 ≥ ' + ENTRY_RULE.minItems + ' 件（当前 ' + gate.items + '）</div>'
          + '<div class="islands-main-gate__hint">' + (gate.eligible ? '按 Z 进入四岛' : '条件未满足') + '</div>';
      }
    }
    // 按钮只在条件齐备时出现，避免"点一下就能进"
    if (entryBtn) entryBtn.hidden = !gate.eligible;
  }

  function onGateKey(e) {
    if (engaged || entering) return;
    if ((e.key || '').toLowerCase() !== 'z') return;
    const t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
    let st = null;
    try { st = typeof advApi.state === 'function' ? advApi.state() : null; } catch (err) { st = null; }
    if (st && st.dialogue && st.dialogue.open) return;   // 对话中不抢 Z
    if (!tryEnterIslands()) return;
    e.preventDefault();
  }
  window.addEventListener('keydown', onGateKey);
  const gateTimer = setInterval(() => {
    if (engaged || entering) return;
    readGate();
    renderGate();
  }, 400);

  /* ---------- 运行时（第一次进入时才建，避免无谓开销） ---------- */
  let runtime = null;      // createIslandScenes(...)
  let engaged = false;     // 从 enter 开始到 leave 结束；index.js 用它决定是否接管渲染
  let entering = false;

  function tryEnterIslands() {
    if (engaged || entering) return false;
    readGate();
    if (gate.dialogueOpen) return false;   // 对话中不进入四岛（与 onGateKey 守卫同口径）
    if (!gate.eligible) {
      renderGate();
      return false;
    }
    enter('a').catch(() => {});
    return true;
  }

  /* ---------- 岛内进度：读写 save.js 的 scenes.state ---------- */
  // 旗标是跨岛流程的依赖（C 的顺序门 → D 的拱门），必须落盘，
  // 否则刷新页面后 D 会永远提示"先过 C 岛"。
  let persistedFlags = new Set();
  const persistedSolved = {};   // { [islandId]: true }
  try {
    const saved = loadScenesState();
    persistedFlags = new Set(Object.keys(saved.flags || {}));
    for (const [k, v] of Object.entries(saved.solved || {})) {
      if (v) persistedSolved[k] = true;
    }
  } catch (e) {
    console.warn('[islands] 读取岛内进度失败:', e && e.message);
  }
  function persistProgress() {
    try {
      const flagsObj = {};
      for (const f of persistedFlags) flagsObj[f] = true;
      saveScenesState(null, { flags: flagsObj, solved: { ...persistedSolved } });
    } catch (e) {
      console.warn('[islands] 进度落盘失败:', e && e.message);
    }
  }

  function ensureRuntime() {
    if (runtime) return runtime;
    runtime = createIslandScenes({
      renderer,
      domHost: wrap || document.body,
      onExit: handleRuntimeExit,
      onEvent: (evt) => {
        // 进度旗标：先合并进本次会话的集合，再整份写回 scenes.state。
        // 只写 flag 事件；坐标/临时状态不落盘。
        if (evt && evt.type === 'flag' && evt.flag) {
          persistedFlags.add(String(evt.flag));
          persistProgress();
        } else if (evt && evt.type === 'solved' && evt.island) {
          persistedSolved[String(evt.island)] = true;
          persistProgress();
        }
        // 事件出口：后续里程碑在这里接 triggers / dialogue / save
        if (typeof onEvent === 'function') {
          try { onEvent(evt); } catch (e) { console.warn('[islands] onEvent 异常:', e && e.message); }
        }
      },
      onToast: (text, kind, ms) => {
        if (typeof onEvent === 'function') {
          try { onEvent({ type: 'toast', text, kind, ms }); } catch (e) { /* 忽略 */ }
        }
      },
    });
    // 回灌历史进度（必须在首次 enter 之前：进岛时 applyProgressGates 依赖这些旗标）
    try {
      runtime.restoreFlags(Array.from(persistedFlags));
      runtime.restoreSolved(persistedSolved);
    } catch (e) { console.warn('[islands] 回灌进度失败:', e && e.message); }
    if (renderer) renderer.renderLists.dispose();
    runtime.resize(wrap ? wrap.clientWidth : window.innerWidth, wrap ? wrap.clientHeight : window.innerHeight);
    return runtime;
  }

  /* ---------- 交给 index.js 的控制器 ---------- */
  const controller = {
    isActive: () => engaged,
    update: (dt) => {
      if (!engaged) return;
      if (runtime && runtime.isActive()) runtime.update(dt);
    },
    get scene() { return runtime ? runtime.scene : null; },
    get camera() { return runtime ? runtime.camera : null; },
    dispose: () => { try { detach(); } catch (e) { /* 忽略 */ } },
  };

  /**
   * 进岛前先关掉「探索模式 · 指引」遮罩。
   * 为什么必须做：index.js 给 #adv-guide 注册了 **capture 阶段** 的 keydown（:412-419），
   * 指引没关时它会 preventDefault + stopPropagation 掉所有按键 —— 玩家会看到岛内"画面在动但人不动"，
   * 以为是卡死。这里复用它的原生关闭方式（click → closeGuide）。
   */
  function dismissGuide() {
    const g = document.querySelector('#adv-guide');
    if (!g) return false;
    let visible = true;
    try { visible = getComputedStyle(g).display !== 'none'; } catch (e) { visible = true; }
    if (!visible) return false;
    try { g.click(); return true; } catch (e) { return false; }
  }

  /**
   * 藏 / 还主世界 HUD：用 inline display 而不是只靠 CSS 后代选择器 ——
   * #adv-hud 未必是 #adv-layer 的直接子节点（实际结构里它是），但 inline 更稳，
   * 也不会被后续别人改样式表影响。
   */
  const hudHidden = new Map();
  function hideMainHud(on) {
    if (!wrap) return;
    const targets = ['#adv-hud', '#adv-overlay'];
    for (const sel of targets) {
      const elx = wrap.querySelector(sel);
      if (!elx) continue;
      if (on) {
        if (!hudHidden.has(elx)) hudHidden.set(elx, elx.style.display);
        elx.style.display = 'none';
      } else if (hudHidden.has(elx)) {
        elx.style.display = hudHidden.get(elx) || '';
        hudHidden.delete(elx);
      }
    }
  }

  /* ---------- 进入 / 离开 ---------- */
  async function enter(key = 'a') {
    if (entering || engaged) return { ok: false, reason: entering ? 'busy' : 'already_in' };
    entering = true;
    let guideDismissed = false;
    try {
      guideDismissed = dismissGuide();   // 见 dismissGuide()：不关指引会吞键
      const rt = ensureRuntime();
      engaged = true;                     // 先接管渲染，载入进度条才盖得住主世界
      setGateHidden(true);
      if (wrap) wrap.classList.add('is-in-islands');
      hideMainHud(true);
      if (entryBtn) entryBtn.hidden = true;
      if (advApi.canvas) rt.attachInput(advApi.canvas);
      const r = await rt.enter(key);
      entering = false;
      if (!r.ok) { await leave('enter_failed'); return r; }
      return { ...r, guideDismissed };
    } catch (e) {
      entering = false;
      console.warn('[islands] enter 异常:', e && e.message);
      if (engaged) await leave('enter_error');
      else {
        readGate();
        renderGate();
      }
      return { ok: false, reason: 'exception', error: e && e.message };
    }
  }

  async function leave(reason = 'manual') {
    if (!engaged) return { ok: false, reason: 'not_in' };
    if (runtime) {
      try { runtime.detachInput(); } catch (e) { /* 忽略 */ }
      try { runtime.leave(reason); } catch (e) { /* 忽略 */ }
    }
    engaged = false;
    hideMainHud(false);
    if (wrap) wrap.classList.remove('is-in-islands');
    readGate();
    renderGate();
    return { ok: true };
  }

  /** 运行时自己调用 leave()（Esc / 传送失败）时，把 engaged 同步收回来 */
  function handleRuntimeExit(reason) {
    if (!engaged) return;
    engaged = false;
    if (runtime) { try { runtime.detachInput(); } catch (e) { /* 忽略 */ } }
    hideMainHud(false);
    if (wrap) wrap.classList.remove('is-in-islands');
    readGate();
    renderGate();
  }

  function detach() {
    if (engaged) leave('dispose');
    clearInterval(gateTimer);
    window.removeEventListener('keydown', onGateKey);
    window.removeEventListener('resize', onResize);
    if (gateEl && gateEl.parentElement) gateEl.parentElement.removeChild(gateEl);
    gateEl = null;
    if (runtime) { try { runtime.dispose(); } catch (e) { /* 忽略 */ } runtime = null; }
    if (entryBtn && entryBtn.parentElement) entryBtn.parentElement.removeChild(entryBtn);
    entryBtn = null;
    if (window.__islandsMain) delete window.__islandsMain;
  }

  /* ---------- 尺寸：跟随主流程的 resize ---------- */
  function onResize() {
    if (!runtime) return;
    runtime.resize(
      wrap ? wrap.clientWidth || window.innerWidth : window.innerWidth,
      wrap ? wrap.clientHeight || window.innerHeight : window.innerHeight,
    );
  }
  window.addEventListener('resize', onResize);

  if (entryBtn) entryBtn.addEventListener('click', tryEnterIslands);

  // 交给 index.js：frame() 用 controller 判断是否接管渲染
  advApi.mountIslands(controller);
  // 初始门控状态（条件未齐时按钮保持隐藏）
  readGate();
  renderGate();

  /* ---------- 调试 / QA 口 ---------- */
  window.__islandsMain = {
    version: 'phase6-m0',
    attach: true,
    enter,
    leave,
    isActive: () => engaged,
    state: () => ({
      engaged,
      entering,
      flags: Array.from(persistedFlags),
      solved: { ...persistedSolved },
      gate: {
        near: gate.near,
        dist: Number.isFinite(gate.dist) ? +gate.dist.toFixed(2) : null,
        trust: Math.round(gate.trust),
        items: gate.items,
        eligible: gate.eligible,
        reason: gate.reason,
        rule: { ...ENTRY_RULE },
      },
      runtime: runtime ? runtime.state() : null,
      entryVisible: !!(entryBtn && !entryBtn.hidden),
      cssInjected: !!document.getElementById(CSS_ID),
      wrapClass: wrap ? wrap.className : null,
      advHudDisplay: (() => { const e = wrap && wrap.querySelector('#adv-hud'); return e ? getComputedStyle(e).display : 'missing'; })(),
      inputBound: !!(runtime && runtime.state && runtime.state().inputBound),
      renderer: renderer && renderer.info ? {
        geometries: renderer.info.memory.geometries,
        textures: renderer.info.memory.textures,
        calls: renderer.info.render.calls,
      } : null,
    }),
    gpu: () => (renderer && renderer.info ? {
      geometries: renderer.info.memory.geometries,
      textures: renderer.info.memory.textures,
    } : null),
    clickEntry: () => { if (entryBtn) { entryBtn.click(); return true; } return false; },
    dismissGuide,
    islands: () => (runtime ? runtime.islands : []),
    dispose: () => detach(),
  };

  console.info('[islands] 四岛已挂载：走近律析并满足条件后按 Z 进入；Esc 回主世界。调试口 window.__islandsMain');

  return {
    controller,
    enter,
    leave,
    dispose: detach,
    state: () => window.__islandsMain.state(),
  };
}

