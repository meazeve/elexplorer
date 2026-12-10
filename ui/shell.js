/**
 * ============================================================================
 *  ui/shell.js —— 《Elexplorer · 电子探索》全屏页面栈
 *  《琉璃留声》 Crystalline Gramophone
 * ----------------------------------------------------------------------------
 *  职责（docs/UI_REDESIGN_SPEC.md §4）：
 *    boot → title → select → play → (pause | result) → 回 title/select
 *
 *  设计纪律：
 *    · 纯 ESM、无框架、零第三方依赖、离线可用。
 *    · 只取 tokens.css 的变量做颜色/字阶/间距，本文件与 screens.css 里不写字面色值。
 *    · 不读 window.__bn：曲目/成绩数据全部由调用方（main.js）作为入参传入。
 *    · 不改 index.html：所有节点运行时创建，挂在自建的 #ui-root 上。
 *    · 只碰真实节点 #overlay / #overlay-title / #overlay-text / #btn-restart
 *      （暂停与结算模态的根），其余真实节点（file input 等）只做「代理点击」。
 *
 *  兼容契约（§3/§4）：
 *    · #overlay 的显示由 style.display='flex' 控制，隐藏为 'none'，语义不变。
 *    · #overlay-title / #overlay-text 仍承载与 main.js 等价的文本（旧 QA 靠它判分），
 *      绝不被设成 display:none。
 *
 *  QA 钩子：window.__ui.__qa（当前屏幕 / 根节点选择器 / 主组件选择器 / 热区清单）。
 * ============================================================================
 */

const SVGNS = 'http://www.w3.org/2000/svg';

/* ───────────────────────────── 极简工具 ───────────────────────────── */

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = String(text);
  return n;
}
function svgEl(tag, attrs) {
  const n = document.createElementNS(SVGNS, tag);
  if (attrs) for (const k in attrs) n.setAttribute(k, attrs[k]);
  return n;
}
function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
function num(v, dflt = 0) { const n = Number(v); return Number.isFinite(n) ? n : dflt; }
function reducedMotion() {
  try { return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); }
  catch (e) { return false; }
}
function fmtTime(sec) {
  const s = Math.max(0, Math.round(num(sec)));
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
}
function fmtInt(n) {
  const v = Math.round(num(n));
  return String(v).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}
function signed(n) { const v = Math.round(num(n)); return (v > 0 ? '+' : '') + v; }
function ratio(v, dflt = 0) {
  const n = Number(v);
  if (!Number.isFinite(n)) return dflt;
  return n > 1 ? n / 100 : n;      // 0..1 / 0..100 两种写法都吃
}
function safe(fn, ...args) {
  try { return typeof fn === 'function' ? fn(...args) : undefined; }
  catch (e) { console.warn('[ui] 回调抛错：', e && e.message); return undefined; }
}
function clickReal(id) {
  const n = document.getElementById(id);
  if (n && typeof n.click === 'function') { n.click(); return true; }
  return false;
}
function isTyping(t) {
  return !!t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable === true);
}
/** append 过滤空节点（兼容节点在极端情况下可能不存在） */
function appendNodes(parent, nodes) {
  for (let i = 0; i < nodes.length; i++) {
    if (nodes[i]) parent.appendChild(nodes[i]);
  }
  return parent;
}

/* 难度：数字 1..4 / 字符串都归一化到 0..3 */
const DIFF_NAMES = ['EASY', 'NORMAL', 'HARD', 'EXPERT'];
function diffIndex(d) {
  if (typeof d === 'number' && Number.isFinite(d)) return clamp(Math.round(d) - 1, 0, 3);
  const s = String(d == null ? '' : (d.label || d.name || d.id || d)).toUpperCase();
  const i = DIFF_NAMES.indexOf(s);
  if (i >= 0) return i;
  if (/专家|EXPERT/.test(s)) return 3;
  if (/困难|HARD/.test(s)) return 2;
  if (/普通|NORMAL/.test(s)) return 1;
  if (/简单|EASY/.test(s)) return 0;
  if (/CUSTOM|自制/.test(s)) return 2;
  return 1;
}
function diffLabel(d) {
  const raw = String(d == null ? '' : (d.label || d.name || d.id || d)).toUpperCase();
  if (raw && DIFF_NAMES.indexOf(raw) < 0) return raw.slice(0, 8);   // 例如 CUSTOM
  return DIFF_NAMES[diffIndex(d)];
}

/* ───────────────────────────── 全局状态 ───────────────────────────── */

const S = {
  inited: false,
  screen: 'play',              // 'boot'|'title'|'select'|'play'|'pause'|'result'|'adventure'
  root: null,
  pages: {},                   // boot / title / select
  refs: {},
  overlay: null,
  oTitle: null,
  oText: null,
  oRestart: null,
  modal: null,
  card: null,
  observer: null,
  lastCompat: { title: null, text: null },
  expect: { title: null, text: null },
  titleActions: {},
  account: null,
  select: { opts: null, tracks: [], idx: 0, diff: null },
  pause: null,
  result: null,  transLayer: null,
  toastLayer: null,
  restartHook: null,           // 当前模态里 #btn-restart 要走的回调（null = 交给 main.js 原生监听）
  lastFocus: null,             // 打开模态前的焦点（关闭时归还，§4.3）
};

/* ───────────────────────────── 根节点 / 样式 ───────────────────────────── */

/** 幂等创建 #ui-root（Lead 可能后续在 index.html 里预置，届时直接复用） */
function ensureRoot() {
  if (S.root && document.body.contains(S.root)) return S.root;
  let root = document.getElementById('ui-root');
  if (!root) {
    root = el('div', 's-root');
    root.id = 'ui-root';
    document.body.appendChild(root);
  }
  if (!root.classList.contains('s-root')) root.classList.add('s-root');
  S.root = root;
  return root;
}

/** 样式表守卫：index.html 已经 link 了 screens.css（正常路径下这里是 no-op） */
function ensureStylesheet() {
  try {
    const links = Array.prototype.slice.call(document.querySelectorAll('link[rel="stylesheet"]'));
    const has = links.some((l) => (l.getAttribute('href') || '').indexOf('screens.css') >= 0);
    if (has) return;
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = new URL('./screens.css', import.meta.url).href;
    link.setAttribute('data-ui-shell', '1');
    document.head.appendChild(link);
  } catch (e) { /* 样式缺失也不阻断功能 */ }
}

/* ───────────────────────────── 启动页 boot ───────────────────────────── */

function buildBoot() {
  const page = el('section', 's-page s-page--boot');
  page.id = 'ui-boot';
  page.dataset.screen = 'boot';
  page.setAttribute('aria-label', '启动');

  // 背景：唱片沟槽（伪元素）+ 12s 慢转同心环（单元素，装饰层不与内容争包围盒）
  const field = el('div', 's-boot__field');
  field.setAttribute('aria-hidden', 'true');
  const spin = el('div', 's-boot__spin');
  field.appendChild(spin);
  page.appendChild(field);

  const center = el('div', 's-boot__center');
  const brand = el('div', 's-brand s-brand--boot');
  brand.appendChild(el('span', 's-brand__word', 'ELEXPLORER'));
  brand.appendChild(el('span', 's-brand__zh', '《电子探索》'));
  center.appendChild(brand);
  page.appendChild(center);

  const foot = el('div', 's-boot__foot');
  foot.appendChild(el('div', 's-boot__wake', '正在唤醒世界之音'));
  const thread = el('div', 's-boot__thread');
  thread.setAttribute('role', 'progressbar');
  thread.setAttribute('aria-label', '资源加载进度');
  thread.setAttribute('aria-valuemin', '0');
  thread.setAttribute('aria-valuemax', '100');
  thread.setAttribute('aria-valuenow', '0');
  const fill = el('i', 's-boot__thread-fill');
  thread.appendChild(fill);
  foot.appendChild(thread);
  const pct = el('div', 's-boot__pct', '0%');
  foot.appendChild(pct);
  page.appendChild(foot);

  S.refs.bootFill = fill;
  S.refs.bootPct = pct;
  S.refs.bootThread = thread;
  return page;
}

function setBootProgress(p) {
  const v = clamp(num(p, 0), 0, 1);
  const pct = Math.round(v * 100);
  if (S.refs.bootFill) S.refs.bootFill.style.width = (v * 100).toFixed(1) + '%';
  if (S.refs.bootPct) S.refs.bootPct.textContent = pct + '%';
  if (S.refs.bootThread) S.refs.bootThread.setAttribute('aria-valuenow', String(pct));
}

/* ───────────────────────────── 标题页 title ───────────────────────────── */

const TITLE_MENU = [
  { act: 'start', label: '开始演绎', primary: true },
  { act: 'select', label: '自由选曲' },
  { act: 'adventure', label: '探索模式' },
  { act: 'settings', label: '设置' },
  { act: 'account', label: '账号' },
];

function buildTitle() {
  const page = el('section', 's-page s-page--title');
  page.id = 'ui-title';
  page.dataset.screen = 'title';
  page.setAttribute('aria-label', '标题');

  const left = el('div', 's-title__left');
  const brand = el('div', 's-brand s-brand--vert');
  brand.appendChild(el('span', 's-brand__word', 'ELEXPLORER'));
  brand.appendChild(el('span', 's-brand__zh', '电子探索'));
  brand.appendChild(el('span', 's-brand__meta', 'AI NPC · 4 键音游'));
  left.appendChild(brand);
  page.appendChild(left);

  const menu = el('nav', 's-menu');
  menu.setAttribute('aria-label', '主菜单');
  TITLE_MENU.forEach((item, i) => {
    const b = el('button', 's-menu__item' + (item.primary ? ' s-menu__item--primary' : ''), item.label);
    b.type = 'button';
    b.dataset.act = item.act;
    b.style.setProperty('--i', String(i));
    menu.appendChild(b);
  });
  page.appendChild(menu);

  const foot = el('div', 's-title__foot');
  const chip = el('span', 's-chip s-chip--mint', '未登录');
  chip.dataset.ref = 'account';
  const tip = el('span', 's-title__tip', '首次进入请先玩第一关');
  const ver = el('span', 's-title__ver', buildVersionText());
  foot.append(chip, tip, ver);
  page.appendChild(foot);

  S.refs.titleAccount = chip;
  S.refs.titleMenu = menu;
  S.refs.titleVer = ver;
  S.refs.titleMark = brand;
  return page;
}

function buildVersionText() {
  const b = (typeof window !== 'undefined' && window.__BUILD__) || '';
  return b ? 'BUILD ' + String(b) : 'BUILD dev';
}

function restartTitleAnimation() {
  const page = S.pages.title;
  const menu = S.refs.titleMenu;
  if (!page) return;
  page.classList.remove('is-in');
  if (menu) menu.classList.remove('is-in');
  // 强制回流，让进场动画可重复触发
  void page.offsetWidth;
  page.classList.add('is-in');
  if (menu) menu.classList.add('is-in');
}

/* ───────────────────────────── 选曲页 select ───────────────────────────── */

function buildSelect() {
  const page = el('section', 's-page s-page--select');
  page.id = 'ui-select';
  page.dataset.screen = 'select';
  page.setAttribute('aria-label', '选曲');

  /* 顶栏 */
  const bar = el('header', 's-select__bar');
  const back = el('button', 's-btn s-btn--ghost s-select__back', '‹ 返回');
  back.type = 'button';
  back.dataset.act = 'back';
  const heading = el('h2', 's-select__heading', '自由选曲');
  const count = el('span', 's-select__count', '');
  const keys = el('span', 's-select__keys s-select__keys--desktop', '↑↓ 选择 · Enter 开始 · Esc 返回');
  const touchHint = el('span', 's-select__keys s-select__keys--mobile', '点选曲目与难度，再点「开始演绎」');
  bar.append(back, heading, count, keys, touchHint);
  page.appendChild(bar);

  /* 主体：左 62% 曲目 / 右 38% 详情 */
  const body = el('div', 's-select__body');

  const listWrap = el('div', 's-select__listwrap');
  const list = el('ul', 's-tracks');
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', '曲目列表');
  list.tabIndex = 0;
  listWrap.appendChild(list);
  body.appendChild(listWrap);

  const detail = el('aside', 's-detail');
  const cover = el('div', 's-detail__cover');
  cover.appendChild(el('i', 's-detail__disc'));
  cover.setAttribute('aria-hidden', 'true');

  const dTitle = el('h3', 's-detail__title', '—');
  const dArtist = el('div', 's-detail__artist', '');
  const dMeta = el('div', 's-detail__meta', '');

  const seg = el('div', 's-seg');
  seg.setAttribute('role', 'group');
  seg.setAttribute('aria-label', '难度');
  const segItems = DIFF_NAMES.map((name, i) => {
    const b = el('button', 's-seg__item', name);
    b.type = 'button';
    b.dataset.diff = String(i);
    seg.appendChild(b);
    return b;
  });

  const bestWrap = el('div', 's-detail__best');
  const bestLabel = el('span', 's-detail__bestlabel', '最佳成绩');
  const bestRing = el('div', 's-detail__bestring');
  const bestText = el('span', 's-detail__besttext', '暂无记录');
  bestWrap.append(bestLabel, bestRing, bestText);

  const launch = el('button', 's-btn s-btn--primary s-detail__launch', '开始演绎');
  launch.type = 'button';
  launch.dataset.act = 'launch';

  detail.append(cover, dTitle, dArtist, dMeta, seg, bestWrap, launch);
  body.appendChild(detail);
  page.appendChild(body);

  /* 底部工具条（复用真实节点：不新造 input，只做代理点击） */
  const tools = el('footer', 's-select__tools');
  const toolAudio = el('button', 's-tool', '投放音频自动出谱');
  toolAudio.type = 'button'; toolAudio.dataset.act = 'import-audio';
  const toolOsu = el('button', 's-tool', '导入 .osu');
  toolOsu.type = 'button'; toolOsu.dataset.act = 'import-osu';
  const toolBms = el('button', 's-tool', '导出 .bms');
  toolBms.type = 'button'; toolBms.dataset.act = 'export-bms';
  const toolHidden = el('button', 's-tool s-tool--violet', '');
  toolHidden.type = 'button'; toolHidden.dataset.act = 'hidden';
  tools.append(toolAudio, toolOsu, toolBms, toolHidden);
  page.appendChild(tools);

  S.refs.selBarBack = back;
  S.refs.selHeading = heading;
  S.refs.selCount = count;
  S.refs.selList = list;
  S.refs.selDetail = detail;
  S.refs.selTitle = dTitle;
  S.refs.selArtist = dArtist;
  S.refs.selMeta = dMeta;
  S.refs.selSeg = seg;
  S.refs.selSegItems = segItems;
  S.refs.selBestRing = bestRing;
  S.refs.selBestText = bestText;
  S.refs.selLaunch = launch;
  S.refs.selToolHidden = toolHidden;
  return page;
}

/* SVG 圆环（准确率 / 最佳成绩）。颜色全走 CSS class，不写字面色值。 */
let ringSeq = 0;
function buildRing(pct, size, opts) {
  const o = opts || {};
  const stroke = o.stroke || 8;
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const p = clamp(ratio(pct, 0), 0, 1);
  const gid = 's-ring-grad-' + (++ringSeq);
  const root = svgEl('svg', {
    viewBox: '0 0 ' + size + ' ' + size,
    class: 's-ring' + (o.cls ? ' ' + o.cls : ''),
    role: 'img',
    'aria-label': o.label || ('进度 ' + Math.round(p * 100) + '%'),
  });
  const defs = svgEl('defs');
  const grad = svgEl('linearGradient', { id: gid, x1: '0', y1: '0', x2: '1', y2: '1' });
  grad.appendChild(svgEl('stop', { offset: '0', class: 's-ring__stopA' }));
  grad.appendChild(svgEl('stop', { offset: '1', class: 's-ring__stopB' }));
  defs.appendChild(grad);
  root.appendChild(defs);
  root.appendChild(svgEl('circle', {
    cx: size / 2, cy: size / 2, r,
    class: 's-ring__track', 'stroke-width': stroke, fill: 'none',
  }));
  root.appendChild(svgEl('circle', {
    cx: size / 2, cy: size / 2, r,
    class: 's-ring__bar', 'stroke-width': stroke, fill: 'none',
    stroke: 'url(#' + gid + ')',
    'stroke-dasharray': (c * p).toFixed(2) + ' ' + c.toFixed(2),
    'stroke-linecap': 'round',
    transform: 'rotate(-90 ' + size / 2 + ' ' + size / 2 + ')',
  }));
  root.dataset.pct = String(Math.round(p * 100));
  return root;
}

function bestOf(track) {
  const b = track && track.best;
  if (!b) return null;
  return { acc: num(b.acc, 0), grade: b.grade ? String(b.grade) : '', combo: num(b.combo, 0) };
}

function renderTracks() {
  const list = S.refs.selList;
  if (!list) return;
  list.textContent = '';
  S.refs.trackRows = [];
  const tracks = S.select.tracks;
  if (!tracks.length) {
    const empty = el('li', 's-tracks__empty', '暂无曲目。回到标题页投一份音频或 .osu 谱面再来。');
    empty.setAttribute('role', 'option');
    empty.setAttribute('aria-disabled', 'true');
    list.appendChild(empty);
    return;
  }
  tracks.forEach((t, i) => {
    const row = el('li', 's-track' + (t && t.locked ? ' is-locked' : ''));
    row.setAttribute('role', 'option');
    row.id = 's-track-' + i;
    row.dataset.index = String(i);
    if (i === S.select.idx) { row.classList.add('is-sel'); row.setAttribute('aria-selected', 'true'); }
    else row.setAttribute('aria-selected', 'false');

    row.appendChild(el('span', 's-track__idx', String(i + 1).padStart(2, '0')));

    const main = el('span', 's-track__main');
    main.appendChild(el('span', 's-track__title', (t && t.title) || '未命名曲目'));
    const metaBits = [];
    if (t && t.artist) metaBits.push(String(t.artist));
    if (t && t.bpm) metaBits.push('BPM ' + Math.round(num(t.bpm)));
    if (t && t.seconds) metaBits.push(fmtTime(t.seconds));
    main.appendChild(el('span', 's-track__meta', metaBits.join(' · ')));
    row.appendChild(main);

    const right = el('span', 's-track__right');
    row.appendChild(right);
    right.appendChild(el('span', 's-track__chip s-track__chip--diff', diffLabel(t && t.difficulty)));
    const b = bestOf(t);
    if (t && t.locked) {
      right.appendChild(el('span', 's-track__chip s-track__chip--lock', '🔒 未解锁'));
    } else if (b) {
      right.appendChild(el('span', 's-track__best', (b.grade ? b.grade + ' · ' : '') + b.acc.toFixed(1) + '%'));
    } else {
      right.appendChild(el('span', 's-track__best s-track__best--none', '—'));
    }
    list.appendChild(row);
    S.refs.trackRows.push(row);
  });
}

function currentTrack() {
  return S.select.tracks[S.select.idx] || null;
}
function currentDiffIndex(track) {
  if (S.select.diff != null) return S.select.diff;
  return diffIndex(track && track.difficulty);
}

function renderDetail() {
  const t = currentTrack();
  const r = S.refs;
  if (!r.selTitle) return;
  if (!t) {
    r.selTitle.textContent = '—';
    r.selArtist.textContent = '';
    r.selMeta.textContent = '';
    r.selBestText.textContent = '暂无记录';
    if (r.selBestRing) { r.selBestRing.textContent = ''; }
    r.selLaunch.disabled = true;
    r.selLaunch.textContent = '开始演绎';
    return;
  }
  r.selTitle.textContent = t.title || '未命名曲目';
  r.selArtist.textContent = t.artist ? String(t.artist) : '';
  const diff = currentDiffIndex(t);
  const bits = [];
  if (t.bpm) bits.push('BPM ' + Math.round(num(t.bpm)));
  if (t.seconds) bits.push(fmtTime(t.seconds));
  bits.push(diffLabel(t.difficulty));
  r.selMeta.textContent = bits.join(' · ');

  (r.selSegItems || []).forEach((b, i) => {
    b.classList.toggle('is-on', i === diff);
    b.setAttribute('aria-pressed', i === diff ? 'true' : 'false');
  });

  const b = bestOf(t);
  if (r.selBestRing) { r.selBestRing.textContent = ''; }
  if (b) {
    if (r.selBestRing) r.selBestRing.appendChild(buildRing(b.acc, 84, { stroke: 6, cls: 's-ring--best', label: '最佳准确率 ' + b.acc.toFixed(1) + '%' }));
    r.selBestText.textContent = (b.grade ? b.grade + ' · ' : '') + b.acc.toFixed(1) + '%' + (b.combo ? ' · COMBO ' + b.combo : '');
  } else {
    r.selBestText.textContent = t.locked ? '尚未解锁' : '暂无记录';
  }

  r.selLaunch.disabled = !!t.locked;
  r.selLaunch.textContent = t.locked ? '尚未解锁' : '开始演绎';
  r.selLaunch.title = t.locked ? (t.lockHint || t.condition || '条件未达成') : '';
}

function renderSelectMeta() {
  const r = S.refs;
  if (r.selCount) r.selCount.textContent = S.select.tracks.length ? (S.select.tracks.length + ' 首曲目') : '';
  const list = r.selList;
  if (list) {
    const row = (r.trackRows || [])[S.select.idx];
    if (row) {
      list.setAttribute('aria-activedescendant', row.id);
      if (typeof row.scrollIntoView === 'function') {
        try { row.scrollIntoView({ block: 'nearest' }); } catch (e) { /* 老浏览器忽略 */ }
      }
    } else {
      list.removeAttribute('aria-activedescendant');
    }
  }
  renderToolbar();
}

function renderToolbar() {
  const btn = S.refs.selToolHidden;
  if (!btn) return;
  const hidden = S.select.tracks.find((t) => t && t.id === 'hidden');
  const hint = (hidden && (hidden.lockHint || hidden.condition)) || '信任 ≥ 60';
  const locked = hidden ? !!hidden.locked : true;
  btn.classList.toggle('is-locked', locked);
  btn.textContent = '';
  btn.appendChild(el('span', 's-tool__name', '隐藏曲《失声的指挥家》'));
  btn.appendChild(el('span', 's-tool__hint', locked ? '🔒 ' + hint : '✓ 已解锁'));
  btn.setAttribute('aria-disabled', locked ? 'true' : 'false');
  btn.title = locked ? ('锁定：' + hint) : '已解锁 · 可以开弹';
}

function selectMove(delta) {
  const n = S.select.tracks.length;
  if (!n) return;
  S.select.idx = (S.select.idx + delta + n) % n;
  S.select.diff = null;
  const rows = S.refs.trackRows || [];
  rows.forEach((row, i) => {
    const on = i === S.select.idx;
    row.classList.toggle('is-sel', on);
    row.setAttribute('aria-selected', on ? 'true' : 'false');
  });
  renderDetail();
  renderSelectMeta();
}

function selectTo(i) {
  const n = S.select.tracks.length;
  if (!n) return;
  const next = clamp(i, 0, n - 1);
  if (next === S.select.idx) return;
  S.select.idx = next;
  S.select.diff = null;
  const rows = S.refs.trackRows || [];
  rows.forEach((row, k) => {
    const on = k === S.select.idx;
    row.classList.toggle('is-sel', on);
    row.setAttribute('aria-selected', on ? 'true' : 'false');
  });
  renderDetail();
  renderSelectMeta();
}

/* ───────────────────────────── 模态：#overlay ───────────────────────────── */

/**
 * 取模态卡：#overlay 里由 hud.css 提供的 `.overlay-card`（切角玻璃 + 宽高约束）。
 * 找不到就自己补一个，保证任何 index.html 版本都能落地。
 */
function overlayCard() {
  if (!S.overlay) return null;
  let card = (S.card && document.documentElement.contains(S.card)) ? S.card : S.overlay.querySelector('.overlay-card');
  if (!card) {
    card = el('div', 'overlay-card s-card');
    S.overlay.appendChild(card);
  }
  S.card = card;
  return card;
}

/** 把三个兼容真实节点从旧布局里摘出来（不能删，只能搬） */
function compatDetach() {
  const nodes = [S.oTitle, S.oText, S.oRestart];
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    if (n && n.parentElement) n.parentElement.removeChild(n);
  }
}

/** 让 #overlay 里我的模态容器归零（兼容节点先摘出，再删容器） */
function clearModal() {
  compatDetach();
  if (S.modal && S.modal.parentElement) S.modal.parentElement.removeChild(S.modal);
  S.modal = null;
  S.restartHook = null;
}

function newModal(kind, label) {
  const card = overlayCard();
  clearModal();
  const m = el('div', 's-modal s-modal--' + kind);
  m.id = 'ui-modal';
  m.setAttribute('role', 'dialog');
  m.setAttribute('aria-modal', 'true');
  m.setAttribute('aria-label', label || '对话框');
  // 无障碍（docs/UI_无障碍审计.md §4.3）：对话框本身可落焦——
  // 万一里面没有可聚焦控件，焦点也不会漏回背后页面。
  m.setAttribute('tabindex', '-1');
  if (card) card.appendChild(m);
  S.modal = m;
  return m;
}

/* ───────────────── 模态无障碍：焦点进入 / 归还 / 背景隔离 / Tab 陷阱 ─────────────────
   审计出处 docs/UI_无障碍审计.md §4.3（三项）与 §4.5（Tab 被 ui.js 吞掉）。
   约束：只动 ui/shell.js 能碰到的真实节点属性，不改 index.html / ui.js / main.js 的结构。
   ───────────────────────────────────────────────────────────────────────────── */

const FOCUSABLE_SEL = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), ' +
  'select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** 模态是否真的开着（#overlay 的 display 由 main.js / shell 用 flex 打开） */
function modalOpen() {
  return !!(S.overlay && S.overlay.style.display === 'flex' && S.modal && S.modal.isConnected !== false);
}

/** 模态内可聚焦控件（过滤不可见/被 inert 的） */
function modalFocusables() {
  if (!S.modal) return [];
  const list = Array.prototype.slice.call(S.modal.querySelectorAll(FOCUSABLE_SEL));
  return list.filter((n) => {
    if (n.hasAttribute('disabled') || n.closest('[inert]')) return false;
    const r = n.getBoundingClientRect();
    if (!r.width && !r.height) return false;
    const cs = getComputedStyle(n);
    return cs.display !== 'none' && cs.visibility !== 'hidden';
  });
}

/**
 * 背景隔离（§4.3 第 3 条）——审计文档提醒过：给 #app 加 inert 会把 #overlay 一起禁掉，
 * 因为 #overlay 是 #stage 的子节点。所以这里精确到「#app 的各个子层 + #stage 内除
 * #overlay 外的所有子节点」，既做到读屏读不到舞台，又不动 DOM 结构。
 */
function isolationTargets() {
  const out = [];
  const app = document.getElementById('app');
  if (!app) return out;
  Array.prototype.forEach.call(app.children, (ch) => {
    if (ch.id === 'stage') {
      Array.prototype.forEach.call(ch.children, (gc) => {
        if (gc.id !== 'overlay') out.push(gc);   // 舞台内：只留 #overlay（它就是模态根）
      });
    } else {
      out.push(ch);                              // 顶栏 / 调音台 / 底栏 / 版本戳
    }
  });
  // 全屏页容器（暂停/结算时它自己已 display:none，但仍然兜一层）
  const root = document.getElementById('ui-root');
  if (root) out.push(root);
  return out;
}

function setModalIsolation(on) {
  const targets = isolationTargets();
  targets.forEach((n) => {
    try {
      if (on) {
        if (!n.hasAttribute('inert')) { n.setAttribute('inert', ''); n.setAttribute('data-ui-inert', '1'); }
      } else if (n.getAttribute('data-ui-inert') === '1') {
        n.removeAttribute('inert');
        n.removeAttribute('data-ui-inert');
      }
    } catch (e) { /* 忽略 */ }
  });
}

/** 焦点送进模态：优先主按钮，其次第一个可聚焦控件，最后对话框本身 */
function focusIntoModal() {
  if (!S.modal) return;
  const list = modalFocusables();
  const primary = list.filter((n) => n.classList.contains('s-btn--primary'))[0];
  const target = primary || list[0] || S.modal;
  requestAnimationFrame(() => {
    try { target.focus({ preventScroll: true }); } catch (e) { /* 忽略 */ }
  });
}

/**
 * 记录「打开模态的触发器」。必须在渲染新模态**之前**调用：
 * renderPause/renderResult 会先 clearModal() 摘掉旧节点，那时 activeElement 已经掉到 body，
 * 再读就丢触发器了。若当前焦点不可用（body / 已在被摘掉的旧模态里 / 已 inert），
 * 保留上一次记下的值——它仍然是要归还的目标。
 */
function captureTriggerFocus() {
  const a = document.activeElement;
  const usable = !!a && a !== document.body && a.isConnected &&
    !(S.modal && S.modal.contains(a)) && !(a.closest && a.closest('[inert]'));
  if (usable) S.lastFocus = a;
}

/** 打开模态：隔背景 → 送焦点（触发器由 captureTriggerFocus 预先记好） */
function beginModalA11y() {
  setModalIsolation(true);
  focusIntoModal();
}

/** 关闭模态：先撤定格（inert），再按需归还焦点给触发器
 *  restore=false 用于"模态被切换成别的屏"（showTitle/showSongSelect/showPlay/showBoot）：
 *  那种场景焦点该落在新屏里，不该先跳回旧触发器再跳走。 */
function endModalA11y(restore) {
  setModalIsolation(false);
  const back = S.lastFocus;
  S.lastFocus = null;
  if (restore !== false && back && back.isConnected && typeof back.focus === 'function') {
    try { back.focus({ preventScroll: true }); } catch (e) { /* 忽略 */ }
  }
}

/**
 * 模态内 Tab 陷阱。为什么必须自己做：ui.js 的全局 keydown 把 Tab 拿去「切调音台分页」，
 * 只有焦点在 #panel 内的表单控件时才让行（审计 §4.5）。用 window 捕获阶段抢先处理，
 * 既能循环焦点，也能挡住 ui.js 的切页（stopPropagation）。
 * 只在模态打开时生效 → 对 qa/panel_toggle_qa.mjs、qa/input_route_qa.mjs 无影响。
 */
function onModalKeyDown(e) {
  if (!modalOpen()) return;
  if (e.key !== 'Tab' || e.ctrlKey || e.altKey || e.metaKey) return;
  const list = modalFocusables();
  if (!list.length) {
    e.preventDefault();
    try { S.modal.focus({ preventScroll: true }); } catch (er) { /* 忽略 */ }
    e.stopPropagation();
    return;
  }
  const first = list[0], last = list[list.length - 1];
  const act = document.activeElement;
  const inside = !!(S.modal && S.modal.contains(act));
  if (e.shiftKey) {
    if (!inside || act === first) { e.preventDefault(); try { last.focus(); } catch (er) {} }
  } else if (!inside || act === last) {
    e.preventDefault(); try { first.focus(); } catch (er) {}
  }
  e.stopPropagation();     // 别让 ui.js 把 Tab 当「切分页」
}

/** 兜底：任何渲染异常都不许把兼容节点弄丢 */
function ensureCompatAttached() {
  if (!S.modal) return;
  const nodes = [S.oTitle, S.oText, S.oRestart];
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    if (n && !S.modal.contains(n)) S.modal.appendChild(n);
  }
}

/**
 * 决定 #overlay-title / #overlay-text 用谁写的文本。
 * 若这两节点上的文本是「外部刚写的」（main.js 直接写，带 game.log 等更完整信息），
 * 就保留外部文本；否则用我们算出的等价文本。两条路都保证旧 QA 读得到文本。
 * 拆成 pick / apply 两步：先取（读 DOM），搬完节点后再写回，避免自己被自己判成"外部"。
 */
function compatPick(fallbackTitle, fallbackText) {
  const curT = S.oTitle ? (S.oTitle.textContent || '') : '';
  const curX = S.oText ? (S.oText.textContent || '') : '';
  const external = curT !== S.lastCompat.title || curX !== S.lastCompat.text;
  return {
    external,
    title: (external && curT) ? curT : String(fallbackTitle == null ? '' : fallbackTitle),
    text: (external && curX) ? curX : String(fallbackText == null ? '' : fallbackText),
  };
}

function compatApply(pick) {
  if (S.oTitle) S.oTitle.textContent = pick.title;
  if (S.oText) S.oText.textContent = pick.text;
  S.lastCompat = { title: pick.title, text: pick.text };
  S.expect = { title: pick.title, text: pick.text };
}

/** 我的等价文本（main.js finishSong 的格式；gradeLog 可选补充） */
function resultCompatText(d, mobileTutorial) {
  const tutorial = !!(d.tutorial || d.tutorialMode);
  const acc = num(d.acc, 0);
  const st = d.stat || {};
  const P = num(st.Perfect, 0), G = num(st.Good, 0), M = num(st.Miss, 0);
  const combo = num(d.maxCombo, 0);
  const score = num(d.score, 0);
  const gap = num(d.gap, 0);
  const delta = d.delta || {};
  const now = d.now || {};
  if (tutorial) {
    return {
      title: (mobileTutorial ? '手机教程完成 · 准确率 ' : '第一关 · 教程完成 · 准确率 ') + acc.toFixed(1) + '%',
      text:
        'Perfect ' + P + ' · Good ' + G + ' · Miss ' + M +
        ' · 最大连击 ' + combo +
        '\n' + (d.text || '她把自己的徽章在你眼前晃了晃：「规矩记住了？那就开始正式对局吧。」') +
        (mobileTutorial ? '\n（好感 +2 · 正式关卡已解锁，点「进入正式对局」继续）' : '\n（好感 +2 · 正式关卡已解锁，按 Space 开始）'),
    };
  }
  const grade = d.grade ? String(d.grade) : 'C';
  const gradeStr = d.gradeLog ? ('评级 ' + grade + '（' + d.gradeLog + '）') : ('评级 ' + grade);
  return {
    title: (d.branchName || '对局结束') + ' · 准确率 ' + acc.toFixed(1) + '%',
    text:
      gradeStr + '  |  Perfect ' + P + ' · Good ' + G + ' · Miss ' + M +
      ' · 最大连击 ' + combo + ' · 得分 ' + score +
      '\n距理论满分还差 ' + gap + ' 分' +
      '\n信任 ' + signed(delta.dTrust) + ' / 好感 ' + signed(delta.dFavor) + ' / 张力 ' + signed(delta.dTension) +
      '（现 ' + Math.round(num(now.trust)) + ' / ' + Math.round(num(now.favor)) + ' / ' + Math.round(num(now.tension)) + '）' +
      '\n' + (d.text || ''),
  };
}

function pauseCompatText(o) {
  const hint = document.body.dataset.deviceMode === 'mobile'
    ? '舞台已冻结 · 点「继续」回到这一曲。'
    : '舞台已冻结 · 按 Esc 继续，或点「继续」回到这一曲。';
  return { title: '已暂停', text: o && o.text ? String(o.text) : hint };
}

/* ---------- 暂停模态 ---------- */

function renderPause(o) {
  const m = newModal('pause', '已暂停');
  const card = el('div', 's-pause');
  m.appendChild(card);

  /* 标题（复用 #overlay-title / #overlay-text：一屏一焦点，大标就是它） */
  const head = el('div', 's-pause__head');
  head.append(S.oTitle, S.oText);
  card.appendChild(head);

  /* 律析的冷话 */
  const quote = el('div', 's-quote');
  quote.appendChild(el('i', 's-quote__dot'));
  quote.appendChild(el('p', 's-quote__text', o.quote || '世界停了一秒。节拍器还在等你。'));
  card.appendChild(quote);

  /* 4 个动作：继续 / 重开 / 设置 / 退出到主菜单 */
  const actions = el('div', 's-actions s-pause__actions');
  const btnResume = el('button', 's-btn s-btn--primary', '继续');
  btnResume.type = 'button'; btnResume.dataset.act = 'resume';
  actions.appendChild(btnResume);

  S.oRestart.textContent = '重开';
  S.oRestart.className = 's-btn s-btn--ghost';
  S.oRestart.type = 'button';
  actions.appendChild(S.oRestart);
  S.restartHook = () => safe(o.onRestart);

  const btnSettings = el('button', 's-btn s-btn--ghost', '设置');
  btnSettings.type = 'button'; btnSettings.dataset.act = 'settings';
  btnSettings.setAttribute('aria-expanded', 'false');
  actions.appendChild(btnSettings);

  const btnQuit = el('button', 's-btn s-btn--ghost', '退出到主菜单');
  btnQuit.type = 'button'; btnQuit.dataset.act = 'quit';
  actions.appendChild(btnQuit);

  card.appendChild(actions);

  /* 行内设置区（不新开页，与侧栏设置面板共享状态） */
  const settings = el('div', 's-pause__settings');
  settings.hidden = true;

  const mkField = (label, node, hintText) => {
    const f = el('div', 's-field');
    const top = el('div', 's-field__top');
    top.appendChild(el('span', 's-field__label', label));
    if (hintText != null) top.appendChild(el('span', 's-field__val', hintText));
    f.append(top, node);
    return f;
  };

  /* 判定偏移 -100..100ms */
  const offsetReal = document.getElementById('offset-slider');
  const offsetVal = num(o.offsetMs != null ? o.offsetMs : (offsetReal ? offsetReal.value : 0), 0);
  const offsetRange = el('input', 's-range');
  offsetRange.type = 'range';
  offsetRange.min = '-100'; offsetRange.max = '100'; offsetRange.step = '5';
  offsetRange.value = String(clamp(Math.round(offsetVal), -100, 100));
  offsetRange.setAttribute('aria-label', '判定偏移（毫秒）');
  const offsetOut = el('span', 's-field__val', '判定偏移 ' + Math.round(offsetVal) + ' ms');
  offsetRange.addEventListener('input', () => {
    const v = Math.round(num(offsetRange.value, 0));
    offsetOut.textContent = '判定偏移 ' + v + ' ms';
    const real = document.getElementById('offset-slider');
    if (real && String(real.value) !== String(v)) real.value = String(v);
    safe(o.onOffset, v);
  });
  const offsetField = el('div', 's-field');
  const offsetTop = el('div', 's-field__top');
  offsetTop.append(el('span', 's-field__label', '判定偏移'), offsetOut);
  offsetField.append(offsetTop, offsetRange);
  const offsetHint = el('div', 's-field__hint', '音频输出延迟补偿 · 正值=判定偏晚 · 负值=偏早');
  offsetField.appendChild(offsetHint);
  settings.appendChild(offsetField);

  /* BGM 音量（0..100 显示；回调给 0..1） */
  const volReal = document.getElementById('bgm-vol');
  const volInit = Math.round(ratio(o.bgmVol != null ? o.bgmVol : (volReal ? volReal.value : 35), 0.35) * 100);
  const volRange = el('input', 's-range');
  volRange.type = 'range'; volRange.min = '0'; volRange.max = '100'; volRange.step = '5';
  volRange.value = String(clamp(volInit, 0, 100));
  volRange.setAttribute('aria-label', 'BGM 音量');
  const volOut = el('span', 's-field__val', 'BGM ' + volRange.value + '%');
  volRange.addEventListener('input', () => {
    const v = Math.round(num(volRange.value, 0));
    volOut.textContent = 'BGM ' + v + '%';
    const real = document.getElementById('bgm-vol');
    if (real && String(real.value) !== String(v)) real.value = String(v);
    safe(o.onVol, v / 100);
  });
  const volField = el('div', 's-field');
  const volTop = el('div', 's-field__top');
  volTop.append(el('span', 's-field__label', '背景音乐'), volOut);
  volField.append(volTop, volRange);
  settings.appendChild(volField);

  /* 渲染模式 3D/2D */
  const renderReal = document.getElementById('render-mode');
  const curRender = (o.renderMode || (renderReal && renderReal.value) || '3d') === '2d' ? '2d' : '3d';
  const seg = el('div', 's-seg s-seg--inline');
  seg.setAttribute('role', 'group');
  seg.setAttribute('aria-label', '渲染模式');
  [['3d', '3D 舞台'], ['2d', '2D 兼容']].forEach(([val, label]) => {
    const b = el('button', 's-seg__item' + (val === curRender ? ' is-on' : ''), label);
    b.type = 'button';
    b.dataset.render = val;
    b.setAttribute('aria-pressed', val === curRender ? 'true' : 'false');
    b.addEventListener('click', () => {
      seg.querySelectorAll('.s-seg__item').forEach((x) => {
        const on = x === b;
        x.classList.toggle('is-on', on);
        x.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
      const real = document.getElementById('render-mode');
      if (real && real.value !== val) real.value = val;
      safe(o.onRender, val);
    });
    seg.appendChild(b);
  });
  const renderField = mkField('渲染模式', seg, null);
  renderField.appendChild(el('div', 's-field__hint', '3D 默认 · 2D 兼容低端设备'));
  settings.appendChild(renderField);

  /* 音符造型（与侧栏 #note-style 共享状态；有回调才显示，避免死控件） */
  const styleReal = document.getElementById('note-style');
  if (typeof o.onNoteStyle === 'function' || styleReal) {
    const sel = el('select', 's-select');
    [['music', '立体音符 ♪'], ['gem', '宝石'], ['star', '星星'], ['crystal', '水晶']].forEach(([v, label]) => {
      const op = el('option', null, label);
      op.value = v;
      sel.appendChild(op);
    });
    if (styleReal) sel.value = styleReal.value; else sel.value = 'music';
    sel.setAttribute('aria-label', '音符造型');
    sel.addEventListener('change', () => {
      const real = document.getElementById('note-style');
      if (real && real.value !== sel.value) real.value = sel.value;
      safe(o.onNoteStyle, sel.value);
    });
    settings.appendChild(mkField('音符造型', sel, null));
  }

  card.appendChild(settings);

  /* 事件委托（暂停卡） */
  m.addEventListener('click', (e) => {
    const t = e.target instanceof Element ? e.target.closest('[data-act]') : null;
    if (!t) return;
    const act = t.dataset.act;
    if (act === 'resume') safe(o.onResume);
    else if (act === 'quit') safe(o.onQuit);
    else if (act === 'settings') {
      const open = settings.hidden;
      settings.hidden = !open;
      btnSettings.setAttribute('aria-expanded', open ? 'true' : 'false');
      btnSettings.classList.toggle('is-on', open);
    }
  });
}

/* ---------- 结算模态 ---------- */

function renderResult(d) {
  const tutorial = !!(d.tutorial || d.tutorialMode);
  const failed = !!d.failed;
  const acc = clamp(num(d.acc, 0), 0, 100);
  const grade = failed ? 'FAIL' : (d.grade ? String(d.grade) : 'C');
  const st = d.stat || {};
  const delta = d.delta || {};
  const now = d.now || {};

  const m = newModal('result', tutorial ? '教程结算' : '结算');
  m.classList.toggle('is-tutorial', tutorial);
  m.classList.toggle('is-fail', failed);

  const wrap = el('div', 's-res');

  /* 左：评级 */
  const rank = el('div', 's-res__rank');
  if (d.isNewBest && !tutorial && !failed) {
    const nb = el('span', 's-res__newbest', 'NEW RECORD');
    rank.appendChild(nb);
  }
  const letter = el('div', 's-res__letter', tutorial ? '教程完成' : grade);
  letter.dataset.grade = tutorial ? 'tutorial' : grade.toLowerCase();
  rank.appendChild(letter);
  // 结算页去重：只保留评级大字母（FAIL/S/A/B/C）+ 右侧准确率环，
  // 移除「挑战失败/评级」副标题与左侧重复准确率，避免三重冗余。
  wrap.appendChild(rank);

  /* 右：数据区 */
  const data = el('div', 's-res__data');

  /* 兼容标题（#overlay-title）放在数据区顶端 */
  const head = el('div', 's-res__head');
  head.appendChild(S.oTitle);
  data.appendChild(head);

  /* 准确率环 + 三段判定 */
  const ringRow = el('div', 's-res__ringrow');
  const ringBox = el('div', 's-res__ringbox');
  ringBox.appendChild(buildRing(acc, 132, { stroke: 9, cls: 's-ring--acc', label: '准确率 ' + acc.toFixed(1) + '%' }));
  const ringVal = el('div', 's-res__ringval', acc.toFixed(1) + '%');
  ringBox.appendChild(ringVal);
  ringRow.appendChild(ringBox);

  const judges = el('div', 's-res__judges');
  [['Perfect', num(st.Perfect, 0), 'perfect'],
   ['Good', num(st.Good, 0), 'good'],
   ['Miss', num(st.Miss, 0), 'miss']].forEach(([label, val, kind]) => {
    const row = el('div', 's-judge s-judge--' + kind);
    row.appendChild(el('span', 's-judge__name', label));
    row.appendChild(el('span', 's-judge__val', fmtInt(val)));
    judges.appendChild(row);
  });
  ringRow.appendChild(judges);
  data.appendChild(ringRow);

  /* 连击 / 得分 / 差值 */
  const stats = el('div', 's-res__stats');
  [['最大连击', fmtInt(d.maxCombo), ''],
   ['得分', fmtInt(d.score), ''],
   ['距满分', fmtInt(d.gap) + ' 分', 's-stat--gap']].forEach(([label, val, cls]) => {
    const box = el('div', 's-stat' + (cls ? ' ' + cls : ''));
    box.appendChild(el('span', 's-stat__label', label));
    box.appendChild(el('span', 's-stat__val', val));
    stats.appendChild(box);
  });
  data.appendChild(stats);

  /* 律析的引文 */
  if (d.text) {
    const quote = el('div', 's-quote s-quote--result');
    quote.appendChild(el('i', 's-quote__dot'));
    quote.appendChild(el('p', 's-quote__text', d.text));
    data.appendChild(quote);
  }

  /* 三态增量 */
  const deltas = el('div', 's-res__deltas');
  [['信任', num(delta.dTrust, 0), num(now.trust, 0)],
   ['好感', num(delta.dFavor, 0), num(now.favor, 0)],
   ['张力', num(delta.dTension, 0), num(now.tension, 0)]].forEach(([label, dv, nv]) => {
    const row = el('div', 's-delta' + (dv > 0 ? ' is-up' : dv < 0 ? ' is-down' : ''));
    row.appendChild(el('span', 's-delta__name', label));
    row.appendChild(el('span', 's-delta__v', signed(dv)));
    row.appendChild(el('span', 's-delta__now', '现 ' + Math.round(nv)));
    deltas.appendChild(row);
  });
  data.appendChild(deltas);

  /* 按钮：再来一次 / 查看调音台 / 退出到主菜单 */
  const actions = el('div', 's-actions s-res__actions');
  if (tutorial) {
    S.oRestart.textContent = '进入正式对局';
  } else {
    const label = el('span', '', '再来一次');
    label.appendChild(el('span', 's-res__desktop-shortcut', ' (Space)'));
    S.oRestart.replaceChildren(label);
  }
  S.oRestart.className = 's-btn s-btn--primary';
  S.oRestart.type = 'button';
  actions.appendChild(S.oRestart);
  S.restartHook = () => safe(d.onRetry);

  const btnPanel = el('button', 's-btn s-btn--ghost', '查看调音台');
  btnPanel.type = 'button'; btnPanel.dataset.act = 'panel';
  actions.appendChild(btnPanel);

  const btnQuit = el('button', 's-btn s-btn--ghost', '退出到主菜单');
  btnQuit.type = 'button'; btnQuit.dataset.act = 'quit';
  actions.appendChild(btnQuit);
  data.appendChild(actions);

  /* 兼容正文（#overlay-text）：作为"本局明细"常显，信息不丢、也不藏成 display:none */
  const detail = el('div', 's-res__detail');
  detail.appendChild(el('span', 's-res__detail-label', '本局明细'));
  detail.appendChild(S.oText);
  data.appendChild(detail);

  wrap.appendChild(data);
  m.appendChild(wrap);

  m.addEventListener('click', (e) => {
    const t = e.target instanceof Element ? e.target.closest('[data-act]') : null;
    if (!t) return;
    if (t.dataset.act === 'panel') safe(d.onOpenPanel, 'score');
    else if (t.dataset.act === 'quit') safe(d.onQuit);
  });
}

/* ---------- 通知（main.js 直接写 #overlay-title/#overlay-text 时兜底） ---------- */

function renderNotice() {
  const title = S.oTitle ? (S.oTitle.textContent || '') : '';
  const text = S.oText ? (S.oText.textContent || '') : '';
  if (!title && !text) return;
  captureTriggerFocus();          // ★ 同样先记触发器
  const m = newModal('notice', title || '提示');
  const card = el('div', 's-notice');
  card.appendChild(S.oTitle);
  card.appendChild(S.oText);
  const label = el('span', '', '回到舞台');
  label.appendChild(el('span', 's-res__desktop-shortcut', ' (Space)'));
  S.oRestart.replaceChildren(label);
  S.oRestart.className = 's-btn s-btn--primary';
  S.oRestart.type = 'button';
  const actions = el('div', 's-actions');
  actions.appendChild(S.oRestart);
  card.appendChild(actions);
  m.appendChild(card);
  ensureCompatAttached();
  S.restartHook = null;              // 通知场景交回 main.js 原生监听（startGame）
  S.expect = { title, text };
  S.lastCompat = { title, text };
  S.screen = 'result';
  if (S.root) S.root.dataset.screen = 'result';
  // 无障碍：通知也是模态，同样要隔背景 + 送焦点（§4.3）
  beginModalA11y();
}

function watchOverlay() {
  if (!S.overlay || S.observer || typeof MutationObserver === 'undefined') return;
  const mo = new MutationObserver(() => {
    if (!S.overlay) return;
    if (S.overlay.style.display !== 'flex') return;
    const t = S.oTitle ? (S.oTitle.textContent || '') : '';
    const x = S.oText ? (S.oText.textContent || '') : '';
    if (t === S.expect.title && x === S.expect.text) return;   // 自己写的，忽略
    renderNotice();                                            // main.js 直接写文本：兜底重排
  });
  mo.observe(S.overlay, { attributes: true, attributeFilter: ['style', 'class'] });
  if (S.oTitle) mo.observe(S.oTitle, { childList: true, characterData: true, subtree: true });
  if (S.oText) mo.observe(S.oText, { childList: true, characterData: true, subtree: true });
  S.observer = mo;
}

/* ───────────────────────────── 屏幕切换 ───────────────────────────── */

function hidePagesInstant(except) {
  for (const k in S.pages) {
    const p = S.pages[k];
    if (!p || p === except) continue;
    clearPageExitTimer(p);
    p.classList.remove('is-active', 'is-leaving', 'is-in');
    p.setAttribute('aria-hidden', 'true');
  }
}

/* 退场计时器挂在元素上（不引入额外全局状态） */
function clearPageExitTimer(p) {
  if (p && p.__uiExitTimer) {
    clearTimeout(p.__uiExitTimer);
    p.__uiExitTimer = null;
  }
}

/**
 * 切页。
 * ⚠ 关键顺序（ui-motion 抓到的死代码 bug）：**必须先给上一页加 .is-leaving，
 * 再摘它的 .is-active**。因为 `.s-page` 的可见性由 `.is-active`（display:flex/grid）
 * 决定，先摘 .is-active 就等于先 display:none，之后加 .is-leaving 时元素已经不在
 * 渲染树里，退场动画/过渡永远不会跑（表现为"旧页啪一下消失"）。
 * 退场期间保留 .is-active → display 仍可见 → motion.css 的 ui-page-out 动画生效；
 * 计时结束后才摘干净。若期间该页又被激活，计时器会被清掉（见 clearPageExitTimer）。
 */
function activatePage(page, name, exitMs) {
  const prev = S.pages[S.screen];
  const ms = (prev && prev !== page && !reducedMotion()) ? (exitMs || 0) : 0;

  /* 1) 上一页：要淡出就只加 .is-leaving，**保留 .is-active**；不淡出的立刻摘干净 */
  if (prev && prev !== page) {
    if (ms > 0) {
      clearPageExitTimer(prev);
      prev.classList.remove('is-in');          // 停掉进场动画，别和退场打架
      prev.classList.add('is-leaving');        // display 仍为 flex/grid
      prev.setAttribute('aria-hidden', 'true');
      prev.__uiExitTimer = setTimeout(() => {
        prev.__uiExitTimer = null;
        // 期间又被激活了就别摘（防快速来回切页把新页摘掉）
        if (S.pages[S.screen] === prev && prev.classList.contains('is-active')) return;
        prev.classList.remove('is-active', 'is-leaving');
      }, ms);
    } else {
      clearPageExitTimer(prev);
      prev.classList.remove('is-active', 'is-leaving', 'is-in');
      prev.setAttribute('aria-hidden', 'true');
    }
  }

  /* 2) 其余页（既不是上一页也不是目标页）立刻收起 */
  for (const k in S.pages) {
    const p = S.pages[k];
    if (!p || p === page || p === prev) continue;
    clearPageExitTimer(p);
    p.classList.remove('is-active', 'is-leaving', 'is-in');
    p.setAttribute('aria-hidden', 'true');
  }

  /* 3) 目标页接管（先清掉它自己可能挂着的退场计时器） */
  clearPageExitTimer(page);
  page.classList.remove('is-leaving');
  page.classList.add('is-active');
  page.removeAttribute('aria-hidden');
  if (S.root) {
    S.root.dataset.screen = name;
    S.root.classList.add('is-showing');
  }
  S.screen = name;
}

function hideOverlayInternal(restoreFocus) {
  if (!S.overlay) return;
  // 无障碍：先撤背景 inert，再按需把焦点还给打开模态的那颗控件（§4.3）
  endModalA11y(restoreFocus);
  S.overlay.style.display = 'none';
  S.overlay.classList.remove('is-pause', 'is-result');
  S.restartHook = null;
}

/* ───────────────────────────── 键盘（选曲页） ───────────────────────────── */

function onKeyDown(e) {
  if (S.screen !== 'select') return;
  if (e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey) return;
  if (isTyping(e.target)) return;
  const k = e.key;
  let handled = true;
  if (k === 'ArrowDown') selectMove(1);
  else if (k === 'ArrowUp') selectMove(-1);
  else if (k === 'Home') selectTo(0);
  else if (k === 'End') selectTo(S.select.tracks.length - 1);
  else if (k === 'Enter' || k === ' ' || k === 'Spacebar') launchSelected();
  else if (k === 'Escape') selectBack();
  else handled = false;
  if (handled) {
    e.preventDefault();
    e.stopPropagation();     // 别让 main.js / ui.js 的同名键位抢动作（Space=开局、Esc=暂停）
  }
}

function selectBack() {
  const o = S.select.opts || {};
  const fn = o.onBack;
  if (typeof fn === 'function') { safe(fn); return; }
  if (S.select.tracks.length && S.select.opts) { return; }   // 等调用方给 onBack
  showTitle({ account: S.account, actions: S.titleActions });
}

function launchSelected() {
  const t = currentTrack();
  const o = S.select.opts || {};
  if (!t) { toast('没有可选曲目', 'info'); return; }
  if (t.locked) { toast('这首还锁着：' + (t.lockHint || t.condition || '条件未达成'), 'info'); return; }
  const diff = currentDiffIndex(t);
  if (typeof o.onLaunch === 'function') safe(o.onLaunch, t.id, diff);
  else if (!clickReal('btn-start')) toast('开局入口未就绪', 'bad');
  showPlay();
}

/* ───────────────────────────── 初始化 ───────────────────────────── */

function init() {
  if (S.inited) return;
  if (typeof document === 'undefined') return;
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
    return;
  }
  S.inited = true;
  ensureStylesheet();
  ensureRoot();

  S.pages.boot = buildBoot();
  S.pages.title = buildTitle();
  S.pages.select = buildSelect();
  S.root.append(S.pages.boot, S.pages.title, S.pages.select);

  /* 事件委托：标题页 */
  S.pages.title.addEventListener('click', (e) => {
    const t = e.target instanceof Element ? e.target.closest('[data-act]') : null;
    if (!t) return;
    const act = t.dataset.act;
    const A = S.titleActions || {};
    if (act === 'start') {
      if (typeof A.onStart === 'function') safe(A.onStart);
      else if (!clickReal('btn-start')) toast('开局入口未就绪', 'bad');
      showPlay();
    } else if (act === 'select') {
      if (typeof A.onSelect === 'function') safe(A.onSelect);
      else if (S.select.opts) showSongSelect(S.select.opts);
      else { openPanelTab('chart'); showPlay(); }
    } else if (act === 'adventure') {
      if (typeof A.onAdventure === 'function') safe(A.onAdventure);
      else { clickReal('btn-adventure'); showPlay(); }
    } else if (act === 'settings') {
      if (typeof A.onSettings === 'function') safe(A.onSettings);
      else openPanelTab('settings');
      showPlay();
    } else if (act === 'account') {
      if (typeof A.onAccount === 'function') safe(A.onAccount);
      else openPanelTab('account');
      showPlay();
    }
  });

  /* 事件委托：选曲页 */
  S.pages.select.addEventListener('click', (e) => {
    const hit = e.target instanceof Element ? e.target.closest('[data-act], [data-index], [data-diff]') : null;
    if (!hit) return;
    const o = S.select.opts || {};
    if (hit.dataset.diff != null) {
      S.select.diff = clamp(parseInt(hit.dataset.diff, 10) || 0, 0, 3);
      renderDetail();
      return;
    }
    if (hit.dataset.index != null && !hit.dataset.act) {
      selectTo(parseInt(hit.dataset.index, 10) || 0);
      return;
    }
    const act = hit.dataset.act;
    if (act === 'back') {
      if (typeof o.onBack === 'function') safe(o.onBack);
      else showTitle({ account: S.account, actions: S.titleActions });
    } else if (act === 'launch') launchSelected();
    else if (act === 'import-audio') {
      if (typeof o.onImportAudio === 'function') safe(o.onImportAudio);
      else clickReal('audio-file');
    } else if (act === 'import-osu') {
      if (typeof o.onImportOsu === 'function') safe(o.onImportOsu);
      else clickReal('osu-file');
    } else if (act === 'export-bms') {
      if (typeof o.onExportBms === 'function') safe(o.onExportBms);
      else clickReal('bms-export');
    } else if (act === 'hidden') {
      const hidden = S.select.tracks.find((t) => t && t.id === 'hidden');
      if (typeof o.onHidden === 'function') safe(o.onHidden);
      else if (!clickReal('btn-hidden')) toast('隐藏曲入口未就绪', 'bad');
      else if (hidden && hidden.locked) toast('讨要徽章：' + (hidden.lockHint || '信任 ≥ 60'), 'info');
    }
  });

  /* 选曲页键盘（capture：先于 ui.js/main.js 的全局键位） */
  document.addEventListener('keydown', onKeyDown, true);
  /* 模态内 Tab 陷阱（window 捕获：抢在 ui.js 的「Tab 切分页」之前，§4.3/§4.5） */
  window.addEventListener('keydown', onModalKeyDown, true);

  /* 动态区域（审计 §4.6）：律析台词该被读屏念出来。
     #bubble 在 index.html 里，属 Lead/ui-core 域 —— 这里只做幂等的属性补挂，
     若别处已设 aria-live 就完全不动它。 */
  try {
    const bubble = document.getElementById('bubble');
    if (bubble && !bubble.hasAttribute('aria-live')) {
      bubble.setAttribute('aria-live', 'polite');
      bubble.setAttribute('aria-atomic', 'true');
      bubble.setAttribute('data-ui-shell-a11y', '1');
    }
  } catch (e) { /* 忽略 */ }

  /* 模态根：只取不造（显示语义 display:flex|none 由 main.js 与我共同保持） */
  S.overlay = document.getElementById('overlay');
  S.oTitle = document.getElementById('overlay-title');
  S.oText = document.getElementById('overlay-text');
  S.oRestart = document.getElementById('btn-restart');
  S.card = S.overlay ? S.overlay.querySelector('.overlay-card') : null;
  // 首帧兜底：hud.css 没给 #overlay 默认 display，这里显式收起来，避免空卡片压在舞台上
  if (S.overlay && !S.overlay.style.display) S.overlay.style.display = 'none';

  /* #btn-restart 是真实节点：main.js 已经给它挂了 startGame()。
     当调用方给了 onRetry / onRestart 时，用 capture 阶段拦下并走回调（避免 startGame 被调两次）。 */
  if (S.overlay) {
    S.overlay.addEventListener('click', (e) => {
      if (!S.restartHook) return;
      if (!(e.target instanceof Element) || !S.oRestart) return;
      if (e.target !== S.oRestart && !S.oRestart.contains(e.target)) return;
      e.preventDefault();
      e.stopPropagation();     // capture 阶段拦住，main.js 的原生监听不会再触发
      const fn = S.restartHook;
      S.restartHook = null;
      safe(fn);
    }, true);
  }
  watchOverlay();
}

/** 打开调音台分页（无回调时的降级路径） */
function openPanelTab(tab) {
  try {
    const panel = document.getElementById('panel');
    if (panel && panel.classList.contains('collapsed')) {
      const t = document.getElementById('panel-toggle');
      if (t) t.click();
    }
    const btn = document.querySelector('.tab[data-tab="' + tab + '"]');
    if (btn) btn.click();
  } catch (e) { /* 忽略 */ }
}

/* ───────────────────────────── 对外 API ───────────────────────────── */

function screen() { return S.screen; }

function showBoot(p) {
  init();
  setBootProgress(p);
  if (S.screen === 'boot' && S.pages.boot && S.pages.boot.classList.contains('is-active')) return;
  hideOverlayInternal(false);   // 切屏：不归还焦点，焦点归新屏
  activatePage(S.pages.boot, 'boot', 0);
}

function showTitle(opts) {
  init();
  const o = opts || {};
  if (o.account !== undefined) S.account = o.account || null;
  const actions = o.actions || (o.onStart || o.onSelect || o.onAdventure || o.onSettings || o.onAccount ? o : null);
  if (actions) {
    S.titleActions = {
      onStart: actions.onStart, onSelect: actions.onSelect, onAdventure: actions.onAdventure,
      onSettings: actions.onSettings, onAccount: actions.onAccount,
    };
  }
  if (S.refs.titleAccount) {
    const a = S.account;
    S.refs.titleAccount.textContent = a ? (a.guest ? '游客 · ' + (a.name || '未登录') : (a.name || '已登录')) : '未登录';
  }
  hideOverlayInternal(false);   // 切屏：不归还焦点，焦点归新屏
  activatePage(S.pages.title, 'title', 320);
  restartTitleAnimation();
}

function showSongSelect(opts) {
  init();
  const o = opts || {};
  S.select.opts = o;
  S.select.tracks = Array.isArray(o.tracks) ? o.tracks.slice() : [];
  S.select.idx = S.select.tracks.length ? clamp(num(o.index, 0), 0, S.select.tracks.length - 1) : 0;
  S.select.diff = null;
  hideOverlayInternal(false);   // 切屏：不归还焦点，焦点归新屏
  renderTracks();
  renderDetail();
  renderSelectMeta();
  activatePage(S.pages.select, 'select', 320);
  // Esc 之外的交互都靠委托；把焦点放到列表上，键盘/焦点环都成立
  try { if (S.refs.selList) S.refs.selList.focus({ preventScroll: true }); } catch (e) { /* 忽略 */ }
}

function showPlay() {
  init();
  hidePagesInstant();
  hideOverlayInternal(false);   // 切屏：不归还焦点，焦点归新屏
  S.screen = 'play';
  if (S.root) {
    S.root.dataset.screen = 'play';
    S.root.classList.remove('is-showing');
  }
}

function showPause(opts) {
  init();
  const o = opts || {};
  S.pause = o;
  captureTriggerFocus();          // ★ 必须在 renderPause 之前（它会摘掉旧模态节点）
  hidePagesInstant();
  if (S.overlay) {
    S.overlay.classList.remove('is-result');
    S.overlay.classList.add('is-pause');
  }
  const c = pauseCompatText(o);
  const pick = compatPick(c.title, c.text);
  if (document.body.dataset.deviceMode === 'mobile') pick.text = c.text;
  renderPause(o);
  ensureCompatAttached();
  if (S.oTitle) S.oTitle.className = 's-pause__title';
  if (S.oText) S.oText.className = 's-pause__sub';
  compatApply(pick);
  // aria-labelledby 指向真标题，读屏念的是「已暂停」而不是泛泛的 aria-label
  if (S.modal && S.oTitle) { S.modal.setAttribute('aria-labelledby', 'overlay-title'); S.modal.removeAttribute('aria-label'); }
  if (S.overlay) S.overlay.style.display = 'flex';
  S.screen = 'pause';
  if (S.root) { S.root.dataset.screen = 'pause'; S.root.classList.remove('is-showing'); }
  beginModalA11y();
}

function showResults(data) {
  init();
  const d = data || {};
  S.result = d;
  captureTriggerFocus();          // ★ 同上：先记触发器再渲染
  hidePagesInstant();
  if (S.overlay) {
    S.overlay.classList.remove('is-pause');
    S.overlay.classList.add('is-result');
  }
  const mobileTutorial = (d.tutorialMode || (d.tutorial ? document.body.dataset.deviceMode : '')) === 'mobile';
  const c = resultCompatText(d, mobileTutorial);
  const pick = compatPick(c.title, c.text);
  if (mobileTutorial) pick.text = c.text;
  renderResult(d);
  ensureCompatAttached();
  if (S.oTitle) S.oTitle.className = 's-res__title';
  if (S.oText) S.oText.className = 's-res__detail-body';
  compatApply(pick);
  if (S.modal && S.oTitle) { S.modal.setAttribute('aria-labelledby', 'overlay-title'); S.modal.removeAttribute('aria-label'); }
  if (S.overlay) S.overlay.style.display = 'flex';
  S.screen = 'result';
  if (S.root) { S.root.dataset.screen = 'result'; S.root.classList.remove('is-showing'); }
  beginModalA11y();
}

function hideOverlay() {
  init();
  hideOverlayInternal();
  if (S.screen === 'pause' || S.screen === 'result') {
    S.screen = 'play';
    if (S.root) S.root.dataset.screen = 'play';
  }
}

function toast(text, kind) {
  init();
  try {
    if (!S.toastLayer) {
      S.toastLayer = el('div', 's-toast-layer');
      S.toastLayer.id = 'ui-toast-layer';
      S.toastLayer.setAttribute('role', 'status');
      S.toastLayer.setAttribute('aria-live', 'polite');
      document.body.appendChild(S.toastLayer);
    }
    const k = kind === 'good' ? 'good' : kind === 'bad' ? 'bad' : 'info';
    const t = el('div', 's-toast s-toast--' + k, String(text == null ? '' : text));
    S.toastLayer.appendChild(t);
    requestAnimationFrame(() => t.classList.add('is-in'));
    setTimeout(() => {
      t.classList.add('is-out');
      setTimeout(() => { if (t.parentElement) t.parentElement.removeChild(t); }, 240);
    }, 2400);
    return t;
  } catch (e) { return null; }
}

function transition() {
  init();
  if (reducedMotion()) return;              // 降级：瞬时，不做任何视觉层
  if (S.transLayer) return;                 // 不叠层
  const layer = el('div', 's-trans');
  layer.id = 'ui-trans';
  layer.setAttribute('aria-hidden', 'true');
  const COLS = 4, ROWS = 3;
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      const shard = el('i', 's-shard');
      shard.style.left = (c * (100 / COLS)) + '%';
      shard.style.top = (r * (100 / ROWS)) + '%';
      shard.style.width = (100 / COLS) + '%';
      shard.style.height = (100 / ROWS) + '%';
      const dx = (c - (COLS - 1) / 2) * 46 + ((r % 2) ? 10 : -10);
      const dy = (r - (ROWS - 1) / 2) * 58;
      shard.style.setProperty('--dx', dx + 'px');
      shard.style.setProperty('--dy', dy + 'px');
      shard.style.setProperty('--rot', (((r * COLS + c) % 7) - 3) * 2.5 + 'deg');
      shard.style.animationDelay = (((r * COLS + c) % 5) * 16) + 'ms';
      layer.appendChild(shard);
    }
  }
  document.body.appendChild(layer);
  S.transLayer = layer;
  requestAnimationFrame(() => layer.classList.add('is-burst'));
  setTimeout(() => {
    if (layer.parentElement) layer.parentElement.removeChild(layer);
    if (S.transLayer === layer) S.transLayer = null;
  }, 520);
}

function setAdventureHud(on) {
  init();
  const v = !!on;
  // class 驱动，两个都挂：body.is-adventure（对外契约）+ html.ui-adv（历史兼容）
  document.documentElement.classList.toggle('ui-adv', v);
  if (document.body) document.body.classList.toggle('is-adventure', v);
  if (v) {
    hidePagesInstant();
    hideOverlayInternal(false);   // 切屏：不归还焦点，焦点归新屏
    S.screen = 'adventure';
    if (S.root) { S.root.dataset.screen = 'adventure'; S.root.classList.remove('is-showing'); }
  } else if (S.screen === 'adventure') {
    S.screen = 'play';
    if (S.root) S.root.dataset.screen = 'play';
  }
}

/* ───────────────────────────── QA 钩子 ───────────────────────────── */

const QA_SELECTORS = {
  boot: ['#ui-boot', '#ui-boot .s-brand', '#ui-boot .s-boot__foot'],
  title: ['#ui-title', '#ui-title .s-brand--vert', '#ui-title .s-menu__item', '#ui-title .s-title__foot'],
  select: ['#ui-select', '#ui-select .s-select__bar', '#ui-select .s-tracks', '#ui-select .s-track',
           '#ui-select .s-detail', '#ui-select .s-select__tools'],
  pause: ['#overlay.is-pause', '#ui-modal', '#ui-modal .s-pause', '#ui-modal .s-btn'],
  result: ['#overlay.is-result', '#ui-modal', '#ui-modal .s-res', '#ui-modal .s-res__letter',
           '#ui-modal .s-ring--acc', '#ui-modal .s-btn'],
};

/** QA 热区清单（V4）：这些节点的命中盒必须 ≥44×44 */
const QA_INTERACTIVE = [
  '#ui-root .s-menu__item', '#ui-root .s-btn', '#ui-root .s-tool',
  '#ui-root .s-track', '#ui-root .s-seg__item',
  '#overlay .s-btn', '#overlay #btn-restart', '#overlay .s-seg__item',
  '#overlay input[type="range"]', '#overlay select',
];

const QA_ROOTS = {
  boot: '#ui-boot',
  title: '#ui-title',
  select: '#ui-select',
  play: '#stage',
  pause: '#overlay.is-pause',
  result: '#overlay.is-result',
  adventure: '#app',
};

function qaInfo() {
  return {
    screen: S.screen,
    root: '#ui-root',
    screenRoot: QA_ROOTS[S.screen] || '#ui-root',
    components: QA_SELECTORS[S.screen] || [],
    hotTargets: QA_INTERACTIVE.slice(),
    overlayDisplay: S.overlay ? S.overlay.style.display : null,
    compat: {
      title: S.oTitle ? S.oTitle.textContent : null,
      text: S.oText ? S.oText.textContent : null,
      titleDisplay: S.oTitle ? getComputedStyle(S.oTitle).display : null,
      textDisplay: S.oText ? getComputedStyle(S.oText).display : null,
    },
    tracks: S.select.tracks.length,
    version: buildVersionText(),
  };
}

/* __ui.__qa —— 与 qa/ui_verify.mjs 的契约（rootSelector / selectors / interactive）。
   既支持 rootSelector(screen) 调用，也支持 rootSelector[screen] 取值。 */
function qaRootSelector(screenName) {
  return QA_ROOTS[screenName] || QA_ROOTS[S.screen] || '#ui-root';
}
qaRootSelector.boot = QA_ROOTS.boot;
qaRootSelector.title = QA_ROOTS.title;
qaRootSelector.select = QA_ROOTS.select;
qaRootSelector.play = QA_ROOTS.play;
qaRootSelector.pause = QA_ROOTS.pause;
qaRootSelector.result = QA_ROOTS.result;
qaRootSelector.adventure = QA_ROOTS.adventure;

const QA = {
  rootSelector: qaRootSelector,
  selectors: QA_SELECTORS,
  interactive: QA_INTERACTIVE,
  screen: () => S.screen,
  screenRoot: () => QA_ROOTS[S.screen] || '#ui-root',
  info: qaInfo,
  /** 屏幕名 → 根节点（DOM 引用，方便 qa 脚本兜底） */
  node: (screenName) => {
    const sel = QA_ROOTS[screenName || S.screen];
    try { return sel ? document.querySelector(sel) : null; } catch (e) { return null; }
  },
  version: '4.0.0',
};

/* ───────────────────────────── 挂载 ───────────────────────────── */

const api = {
  screen,
  showBoot,
  setBootProgress,
  showTitle,
  showSongSelect,
  showPlay,
  showPause,
  showResults,
  hideOverlay,
  toast,
  transition,
  setAdventureHud,
  __qa: QA,
  __version: '4.0.0',
};

try {
  window.__ui = api;
} catch (e) { /* 非浏览器环境忽略 */ }

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
  else init();
}

export default api;
export {
  screen, showBoot, setBootProgress, showTitle, showSongSelect, showPlay, showPause,
  showResults, hideOverlay, toast, transition, setAdventureHud,
};
