/**
 * ============================================================
 * ui2_assets.js —— UI2 素材接入层（清单驱动 + 缺图回退 + **主题感知**）
 * ============================================================
 * 职责：把 art 线（dsh）产出的 assets/ui2/** 素材接进游戏主流程，
 *       但**不假设任何一张图一定存在**——art 仍在出图，清单是活的。
 *
 * 设计原则（为什么这样做）：
 *   1. 清单驱动：素材清单 assets/ui2/_manifest_ui2.json 的 deliverables[] 是唯一真相源。
 *      新增素材只要 dsh 写进清单，本模块自动认得，代码侧不必改。
 *   2. 三级回退：清单不存在 / 图不存在 / 图解码失败 → 一律回退，调用方据此继续走
 *      原来的 CSS/canvas 绘制，游戏永远不会因为素材缺失而崩或空白。
 *   3. 只读契约：本模块**只读** assets/ui2/** 与清单，绝不写入——写是 art（dsh）的域。
 *   4. **主题感知（2026-11-18 新增，用户要求"贴图也跟着皮肤变"）**：
 *      同一逻辑槽位可有多套风格图；查找顺序 = 当前风格变体 → 基础款（玻璃）→ 无。
 *      换肤时重探并原地换图，调用方（main.js 每帧查 getImage / 每次查 getImageUrl）自动生效。
 *
 * 暴露：window.__ui2 —— 诊断口，QA 可读 status()/probe()/theme 验证在/缺两态。
 */

const MANIFEST_URL = './assets/ui2/_manifest_ui2.json';

// 逻辑槽位 → 素材文件名关键字。用「包含匹配」而非写死文件名，
// 这样 dsh 出 v2/v3 或改配色后缀也能认出来（取清单里第一个匹配项）。
const SLOT_MATCHERS = {
  judge_perfect: ['ui2_judge_perfect'],
  judge_good: ['ui2_judge_good'],
  judge_miss: ['ui2_judge_miss'],
  note_amber: ['ui2_note_tap_amber'],
  note_mint: ['ui2_note_tap_mint'],
  note_violet: ['ui2_note_tap_violet'],
  note_hold_head: ['ui2_note_hold_head'],
  keycap_d: ['ui2_keycap_d_'],
  keycap_f: ['ui2_keycap_f_'],
  keycap_j: ['ui2_keycap_j_'],
  keycap_k: ['ui2_keycap_k_'],
  keycap_e: ['ui2_keycap_e_'],
};

/* ============================================================================
   ★ 主题风格映射（与 art 对齐的命名规范）
   ----------------------------------------------------------------------------
     基础款（玻璃皮肤）: ui2_rank_s_v1.png       ui2_keycap_d_v1.png
     变体款            : ui2_rank_s_brass_v1.png ui2_keycap_d_brass_v1.png
     风格 token        : brass / ink / neon      （玻璃 = 基础款，无后缀）

   ⚠ 这里有个必须显式防的陷阱：旧实现的 pickFile 是**纯子串匹配**，
     而 `ui2_keycap_d_` 这个 needle 会**同时命中** `ui2_keycap_d_brass_v1.png`。
     如果不在基础轮排除变体，玻璃皮肤会随机变成黄铜款（且"看起来是绿的"）。
     因此基础轮一律 `!isVariantFile(file)`。
   ========================================================================== */
const THEME_STYLE = {
  'glass-amber': '',
  'brass-gramophone': 'brass',
  'ink-porcelain': 'ink',
  'neon-spectrum': 'neon',
};
const VARIANT_STYLES = ['brass', 'ink', 'neon'];

/**
 * CSS 驱动的贴图槽位（结算页评级底衬）。
 * 这些图由 `ui/screens.css` 的 background-image 使用、URL 走 `ui/tokens.css` §9.4 的
 * `--tex-rank-*` 令牌；本模块只负责：探测变体是否存在 → 在 <html> 上写行内变量。
 * 原因：CSS 没有"url() 加载失败就回退"的机制，变体 404 会直接空白，
 *       所以回退必须由 JS 探测后**行内覆盖**（行内优先级高于主题文件的 :root 规则）。
 */
const CSS_SLOTS = {
  rank_s: { prop: '--tex-rank-s', needles: ['ui2_rank_s_'] },
  rank_a: { prop: '--tex-rank-a', needles: ['ui2_rank_a_'] },
  rank_b: { prop: '--tex-rank-b', needles: ['ui2_rank_b_'] },
  rank_c: { prop: '--tex-rank-c', needles: ['ui2_rank_c_'] },
};

// 图鉴立绘槽位不再写死：由清单 deliverables[] 动态发现（见 discoverTachieMids）。
// registry 的键就是 mid 本身（luxi_calm / aliu_smile / ...），与 gallery.js 的 tachie 字段天然对齐。
// 独立成一套 registry，不混进上面的 12 槽——既有 QA 断言槽位数=12，不能破坏。
// 只用基础款（排除 _full/_white 变体），兼容 dsh 出 v2/v3 或新增情绪条。
// ★ 立绘**不跟主题**（人物立绘换色等于换人设），applyTheme 不重探 tachie。

// slot → { url, img, w, h, state, themed, style, variantMissing }
// state: 'pending' | 'ready' | 'missing' | 'error'
const registry = new Map();
const tachieRegistry = new Map();

let manifestLoaded = false;
let initPromise = null;
let deliverables = [];                      // 清单 deliverables[]（唯一真相源）
const baseCache = new Map();                // slot → { meta, img }：基础款只解码一次
const variantProbe = new Map();             // `${style}:${slot}` → true/false（变体是否真的存在）
let currentTheme = 'glass-amber';
let appliedTheme = null;                    // 已真正落到素材上的主题（用于重复调用短路）
let pendingTheme = null;                    // 正在排队的主题（避免双触发重复重探）
let themeChain = Promise.resolve();         // 换肤重探串行化（防止并发竞态）

/* ────────────────────────── 小工具 ────────────────────────── */

function normalizeTheme(name) {
  const k = String(name == null ? '' : name).trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(THEME_STYLE, k) ? k : 'glass-amber';
}

function styleOf(theme = currentTheme) {
  return THEME_STYLE[theme] || '';
}

/** 该文件名是不是某个主题的变体（含 _brass_ / _ink_ / _neon_） */
function isVariantFile(file) {
  const f = String(file || '');
  return VARIANT_STYLES.some((s) => f.indexOf('_' + s + '_') >= 0);
}

/**
 * 该文件名是不是 art 的**辅助产物**（`_full` 满幅版 / `_white` 白底版）。
 * 为什么必须排除：art 每个槽位都会额外产出这两版（实测 rank 的基础款也有
 * `ui2_rank_s_v1_full.png`、`ui2_rank_s_v1_white.png`）。这三类文件名互为前缀，
 * 所以一旦它们进了清单且顺序靠前，`ui2_rank_s_brass_` 会命中 `_brass_v1_full.png`
 * → 屏上出现满幅版/白底版。与 `pickTachie` 里排除 `_full/_white` 同一策略。
 */
function isAuxFile(file) {
  const f = String(file || '');
  return /_full(\.[a-z0-9]+)?$/i.test(f) || /_white(\.[a-z0-9]+)?$/i.test(f);
}

/** 变体 needle：needle 可能以 _ 结尾（如 ui2_keycap_d_），也可能不带（如 ui2_note_tap_amber） */
function variantNeedle(needle, style) {
  return (needle.endsWith('_') ? needle : needle + '_') + style + '_';
}

function urlOf(meta) {
  const f = String(meta && meta.file ? meta.file : '');
  if (!f) return '';
  return (f.startsWith('http') || f.startsWith('./') || f.startsWith('/')) ? f : './' + f;
}

/**
 * 把清单里的相对路径转成**绝对 URL**。
 * 为什么必须绝对：实测（Chrome）——行内自定义属性里的 `url("./assets/…")`
 * 会按「使用该变量的样式表」解析（screens.css 在 /ui/ 下），于是算成 /ui/assets/…
 * → 404 → 评级底衬空白。绝对 URL 与基准路径无关，彻底避开这个坑。
 */
function absoluteUrl(rel) {
  if (!rel) return '';
  try {
    if (typeof document !== 'undefined' && document.baseURI) return new URL(rel, document.baseURI).href;
  } catch (e) { /* ignore */ }
  return rel;
}

function loadImage(url) {
  return new Promise((resolve) => {
    if (!url || typeof Image === 'undefined') return resolve(null);
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

/**
 * 只找**当前风格的变体**（严格：绝不返回基础款）。
 * 为什么必须单独一个函数：如果"变体查找"也带基础款回退，调用方就无法区分
 * "用了变体" 与 "回退到基础款"，会把基础款误标成 themed=true（实测踩过）。
 * @returns {object|null}
 */
function pickVariant(list, needles, style) {
  if (!style) return null;
  const arr = Array.isArray(list) ? list : [];
  for (const d of arr) {
    const file = String(d.file || '');
    if (isAuxFile(file)) continue;                       // 排除 _full/_white 辅助产物
    if (needles.every((n) => file.indexOf(variantNeedle(n, style)) >= 0)) return d;
  }
  return null;
}

/**
 * 从清单 deliverables[] 里为某槽位挑一张图（变体 → 基础款）。
 * @param {Array} list 清单条目
 * @param {string[]} needles 必须全部命中的关键字
 * @param {string} [style] 当前风格（brass/ink/neon）；空串 = 玻璃基础款
 * @returns {object|null}
 */
function pickFile(list, needles, style = '') {
  const v = pickVariant(list, needles, style);
  if (v) return v;
  // 基础款 —— **排除所有变体**（否则 ui2_keycap_d_ 会把黄铜款当基础款）
  // 同时排除 _full/_white 辅助产物（见 isAuxFile）。
  const arr = Array.isArray(list) ? list : [];
  for (const d of arr) {
    const file = String(d.file || '');
    if (isAuxFile(file)) continue;
    if (needles.every((n) => file.indexOf(n) >= 0) && !isVariantFile(file)) return d;
  }
  return null;
}

/** 图鉴立绘专用：按「角色_情绪」挑基础款，跳过 _full/_white 变体 */
function pickTachie(list, mid) {
  for (const d of list) {
    const file = String(d.file || '');
    if (file.includes('ui2_tachie_' + mid) && !file.includes('_full') && !file.includes('_white')) return d;
  }
  return null;
}

/**
 * 从清单 deliverables[] 动态发现所有立绘 mid（清单驱动，零代码维护）。
 * 扫描 file 含 ui2_tachie_ 且不含 _full/_white 的基础款，从文件名提取 mid：
 *   ui2_tachie_luxi_calm_v1.png → luxi_calm
 * 正则兼容 dsh 出 v2/v3，并容忍无版本号；seen 去重防止清单重复条目。
 * @returns {string[]} mid 列表（如 luxi_calm / aliu_smile / ...），与 gallery.js 的 tachie 字段同口径
 */
function discoverTachieMids(list) {
  const mids = [];
  const seen = new Set();
  for (const d of list) {
    const file = String(d.file || '');
    if (!file.includes('ui2_tachie_') || file.includes('_full') || file.includes('_white')) continue;
    const m = /ui2_tachie_(.+?)(?:_v\d+)?\.png$/.exec(file);
    if (!m) continue;
    const mid = m[1];
    if (!seen.has(mid)) { seen.add(mid); mids.push(mid); }
  }
  return mids;
}

/** 预探测一张图：Image 解码成功记 ready，否则 missing/error。写入指定的 registry */
function probeOne(slot, meta, target = registry) {
  return new Promise((resolve) => {
    const url = urlOf(meta);
    if (!url) {
      target.set(slot, { slot, url: '', img: null, w: 0, h: 0, state: 'missing' });
      return resolve(null);
    }
    const img = new Image();
    img.onload = () => {
      target.set(slot, { slot, url, img, w: img.naturalWidth, h: img.naturalHeight, state: 'ready' });
      resolve(img);
    };
    img.onerror = () => {
      target.set(slot, { slot, url, img: null, w: 0, h: 0, state: 'error' });
      resolve(null);
    };
    img.src = url;
  });
}

/* ────────────────────── 主题解析（变体 → 基础 → 无） ────────────────────── */

function variantExists(style, slotKey) {
  if (!style) return false;
  return variantProbe.get(style + ':' + slotKey) === true;
}

/**
 * 解析一个 JS 槽位在当前主题下的图：变体优先，变体缺失则用基础款。
 * @returns {Promise<object>} registry 条目（state 一定是 ready/missing/error 之一）
 */
async function resolveSlot(slot) {
  const needles = SLOT_MATCHERS[slot];
  const style = styleOf();
  const base = baseCache.get(slot) || { meta: pickFile(deliverables, needles, ''), img: null };
  const entry = {
    slot, url: '', img: null, w: 0, h: 0,
    state: 'missing', themed: false, style, variantMissing: false,
  };

  if (style) {
    const vMeta = pickVariant(deliverables, needles, style);   // 严格变体，不回退基础款
    const vUrl = urlOf(vMeta);
    if (vUrl) {
      const key = style + ':' + slot;
      let ok = variantProbe.has(key) ? variantProbe.get(key) : null;
      let img = null;
      if (ok === null) {
        img = await loadImage(vUrl);
        ok = !!img;
        variantProbe.set(key, ok);
      } else if (ok) {
        img = await loadImage(vUrl);
      }
      if (ok && img) {
        entry.url = vUrl; entry.img = img; entry.w = img.naturalWidth; entry.h = img.naturalHeight;
        entry.state = 'ready'; entry.themed = true; entry.variantMissing = false;
        registry.set(slot, entry);
        return entry;
      }
      entry.variantMissing = true;      // 变体声明了但没到货/解码失败 → 回退基础款
    }
  }

  // 基础款（玻璃）回退：基础款在 init 时已解码缓存，这里直接复用
  if (base.img) {
    entry.url = urlOf(base.meta); entry.img = base.img;
    entry.w = base.img.naturalWidth; entry.h = base.img.naturalHeight;
    entry.state = 'ready'; entry.themed = false;
  } else if (base.meta) {
    const img = await loadImage(urlOf(base.meta));
    if (img) {
      base.img = img; baseCache.set(slot, base);
      entry.url = urlOf(base.meta); entry.img = img;
      entry.w = img.naturalWidth; entry.h = img.naturalHeight; entry.state = 'ready';
    } else {
      entry.state = 'error';
    }
  } else {
    entry.state = 'missing';
  }
  registry.set(slot, entry);
  return entry;
}

/**
 * CSS 槽位（评级底衬）：探测变体是否存在，并在 <html> 上写行内自定义属性。
 * · 变体存在 → 行内 = 变体 URL（与主题文件声明一致，但显式化）
 * · 变体缺失 → 行内 = 基础 URL（**回退的关键**：不加这句，404 会让评级字母空白）
 * · 非浏览器环境 / 无 document → 静默跳过
 */
async function applyCssTheme() {
  if (typeof document === 'undefined' || !document.documentElement) return;
  const style = styleOf();
  const rootStyle = document.documentElement.style;
  const out = {};
  for (const [slot, cfg] of Object.entries(CSS_SLOTS)) {
    const baseMeta = pickFile(deliverables, cfg.needles, '');
    const baseUrl = urlOf(baseMeta);
    let finalUrl = baseUrl;
    let themed = false;
    if (style) {
      const vMeta = pickVariant(deliverables, cfg.needles, style);   // 严格变体
      const vUrl = urlOf(vMeta);
      if (vUrl) {
        const img = await loadImage(vUrl);
        if (img) { finalUrl = vUrl; themed = true; }
      }
    }
    if (finalUrl) {
      // ★ 必须写绝对 URL：见 absoluteUrl() 上方注释（行内相对 URL 会被按使用方样式表解析）
      try { rootStyle.setProperty(cfg.prop, 'url("' + absoluteUrl(finalUrl) + '")'); } catch (e) { /* ignore */ }
    } else {
      try { rootStyle.removeProperty(cfg.prop); } catch (e) { /* ignore */ }
    }
    out[slot] = { prop: cfg.prop, url: finalUrl, absoluteUrl: finalUrl ? absoluteUrl(finalUrl) : '', themed, baseUrl };
  }
  cssSlotsState = out;
}
let cssSlotsState = {};

/* ───────────────────────────── 初始化 ───────────────────────────── */

async function loadDeliverables() {
  try {
    const res = await fetch(MANIFEST_URL, { cache: 'no-store' });
    if (!res.ok) return [];
    const data = await res.json();
    manifestLoaded = true;
    return Array.isArray(data.deliverables) ? data.deliverables : [];
  } catch (_) {
    // 清单不存在（art 还没开始 / file:// 直开）→ 全部回退，属于预期情况
    return [];
  }
}

/**
 * 初始化：拉清单 → 基础款解码缓存 → 按当前主题解析 12 个 JS 槽位 → 写 CSS 变量。
 * 幂等：多次调用返回同一个 promise。清单/网络失败时静默把所有槽位标记 missing。
 */
export function initUi2Assets() {
  if (initPromise) return initPromise;
  initPromise = (async () => {
    // 初始主题：以 <html data-ui-theme> 为准（theme-loader 在首帧前就写好了）
    if (typeof document !== 'undefined' && document.documentElement) {
      currentTheme = normalizeTheme(document.documentElement.getAttribute('data-ui-theme') || currentTheme);
    }
    deliverables = await loadDeliverables();

    baseCache.clear();
    for (const [slot, needles] of Object.entries(SLOT_MATCHERS)) {
      const meta = pickFile(deliverables, needles, '');
      baseCache.set(slot, { meta, img: meta ? await loadImage(urlOf(meta)) : null });
    }

    for (const slot of Object.keys(SLOT_MATCHERS)) {
      registry.set(slot, { slot, url: '', img: null, w: 0, h: 0, state: 'pending', themed: false, style: styleOf() });
    }
    // 清单驱动：扫描基础款立绘，按 mid 本身登记槽（与 gallery.js 的 tachie 字段一致）
    for (const mid of discoverTachieMids(deliverables)) {
      const meta = pickTachie(deliverables, mid);
      tachieRegistry.set(mid, { slot: mid, url: '', img: null, w: 0, h: 0, state: 'pending', meta });
    }

    await Promise.all([
      ...[...registry.keys()].map((slot) => resolveSlot(slot)),
      ...[...tachieRegistry.keys()].map((id) => probeOne(id, tachieRegistry.get(id).meta, tachieRegistry)),
    ]);
    await applyCssTheme();
    appliedTheme = currentTheme;
    return snapshot();
  })();
  return initPromise;
}

/**
 * 换肤：重探受主题影响的槽位（12 个 JS 槽位 + 4 个 CSS 槽位），**不动 tachie 立绘**。
 * 可重复调用；内部串行化，避免快速连点导致旧结果覆盖新结果。
 * @param {string} themeName 主题名（未知值按 glass-amber 处理）
 * @returns {Promise<object>} 解析后的 snapshot()
 */
export function applyTheme(themeName) {
  const next = normalizeTheme(themeName);
  // 幂等短路：同一主题重复调用（theme-loader 显式调用 + ui:themechange 监听 会各来一次）
  // 已应用或已在队列里 → 直接返回同一条链，不做第二次全量重探。
  if (next === currentTheme && (appliedTheme === next || pendingTheme === next)) return themeChain;
  currentTheme = next;
  pendingTheme = next;
  themeChain = themeChain.then(async () => {
    if (!initPromise) { pendingTheme = null; return null; }   // 还没初始化：init 会按 currentTheme 解析
    await initPromise;
    await Promise.all([...registry.keys()].map((slot) => resolveSlot(slot)));
    await applyCssTheme();
    appliedTheme = next;
    pendingTheme = null;
    return snapshot();
  }).catch(() => { pendingTheme = null; return null; });
  return themeChain;
}

/** 等待素材层当前所有换肤工作完成（QA 断言用：避免读到中间态） */
export function idle() {
  return themeChain;
}

/** 当前主题 / 风格（诊断用） */
export function getTheme() {
  return { theme: currentTheme, style: styleOf() };
}

/* ───────────────────────────── 读取 ───────────────────────────── */

/** 取一张已就绪的图；未就绪返回 null，调用方据此回退 */
export function getImage(slot) {
  const e = registry.get(slot);
  return e && e.state === 'ready' ? e.img : null;
}

/** 取素材 URL（给 CSS background-image 用）；未就绪返回 '' */
export function getImageUrl(slot) {
  const e = registry.get(slot);
  return e && e.state === 'ready' ? e.url : '';
}

/** 素材是否存在（0 依赖调用方的真值判断） */
export function has(slot) {
  return getImage(slot) !== null;
}

/** 图鉴立绘 URL（给 <img src> 用）；未就绪返回 ''，调用方据此回退概念图 */
export function getTachieUrl(id) {
  const e = tachieRegistry.get(id);
  return e && e.state === 'ready' ? e.url : '';
}

/** 图鉴立绘是否存在 */
export function hasTachie(id) {
  return getTachieUrl(id) !== '';
}

/**
 * 诊断快照：QA 用它断言"在/缺两态" + 主题映射。
 * · slots：12 个 JS 槽位（**数量恒为 12，既有断言依赖它**）
 * · cssSlots：4 个 CSS 槽位（评级底衬）最终 URL 与是否用了变体
 * · theme/style：当前主题与风格 token
 * · variantProbe：变体探测结果缓存（便于 QA 判"没探到"还是"探到但解码失败"）
 */
export function snapshot() {
  const out = {};
  for (const [slot, e] of registry) {
    out[slot] = { state: e.state, url: e.url, w: e.w, h: e.h, themed: !!e.themed, variantMissing: !!e.variantMissing };
  }
  const tachie = {};
  for (const [id, e] of tachieRegistry) {
    tachie[id] = { state: e.state, url: e.url, w: e.w, h: e.h };
  }
  const probes = {};
  for (const [k, v] of variantProbe) probes[k] = v;
  return {
    manifestLoaded,
    theme: currentTheme,
    style: styleOf(),
    slots: out,
    cssSlots: cssSlotsState,
    variantProbe: probes,
    tachie,
  };
}

/* ───────────────────────── 诊断口 + 自接线 ───────────────────────── */

// 挂诊断口（浏览器环境）。只读，不改任何游戏状态。
if (typeof window !== 'undefined') {
  window.__ui2 = {
    init: initUi2Assets,
    getImage,
    getImageUrl,
    has,
    getTachieUrl,
    hasTachie,
    status: snapshot,
    /** 主题感知：由 theme-loader 或 ui:themechange 调用 */
    applyTheme,
    /** 等待换肤重探全部完成（QA 断言用） */
    idle,
    getTheme,
    /** 命名规范（给 art / QA 对表） */
    NAMING: {
      base: 'ui2_<slot>_v1.png',
      variant: 'ui2_<slot>_<style>_v1.png',
      styles: VARIANT_STYLES,
      themeStyle: THEME_STYLE,
    },
    /** 供 QA 模拟"素材缺失"：临时把一个槽位标记为 error，验证回退路径 */
    _forceMissing(slot) {
      const e = registry.get(slot);
      if (e) registry.set(slot, { ...e, img: null, state: 'error' });
    },
    /** 供 QA 模拟图鉴立绘缺失 */
    _forceMissingTachie(id) {
      const e = tachieRegistry.get(id);
      if (e) tachieRegistry.set(id, { ...e, img: null, state: 'error' });
    },
  };

  // 自接线：换肤事件 → 重探素材（theme-loader 也会直接调 applyTheme，两条路都通；
  // applyTheme 幂等且串行化，重复调用无副作用）
  try {
    document.addEventListener('ui:themechange', (ev) => {
      const name = ev && ev.detail && ev.detail.name ? ev.detail.name : null;
      if (name) void applyTheme(name);
    });
  } catch (_) { /* ignore */ }
}
