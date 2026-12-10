/* ============================================================================
   立绘收集体系 · gallery.js
   ----------------------------------------------------------------------------
   职责边界（很重要）：
     · 本模块只管「展示 + 解锁记录」，**不读任何玩法状态**；
       玩法状态由 main.js 通过 sync(state) 传进来（见 docs/UI_REDESIGN_SPEC.md §4 的 __ui 分层）。
     · 解锁判定是纯函数（checkUnlock），可单测。
     · 持久化通过 init({ store }) 注入的 store（main.js 传 brain.store，按账号隔离）。
   对外 API：window.__gallery = { open, close, toggle, isOpen, sync, list, progress, detail }
   ========================================================================== */

/* ───────────────────────── 1. 图鉴条目 ───────────────────────── */
/**
 * 命名与解锁条件都写死在这里，便于一眼审计。
 * unlock 类型：default | trust | favor | sessions | grade | hidden | ending | items
 * 说明：src 全部指向**仓库里已存在的** assets/ 文件（不引用未交付路径，避免 404 污染 console）。
 */
const ENTRIES = [
  // ── 角色立绘（真立绘，按「角色 × 情绪」拆条：4 角色 × 3 情绪 = 12 张；
  //    2026-11-18 补上「守铎人铎」「律析图书馆装」两张 → 图鉴内真立绘共 14 条）
  //    图源优先级：window.__ui2 预探测（清单驱动）→ 本文件 TACHIE_FILES 直连 → e.src 概念图兜底。
  //    稀有度口径：日常情绪 R / 有转折情绪 SR / 关键情绪（温柔·梦·睁眼·消散）SSR。
  //    解锁条件刻意分散在 default / trust / favor / sessions / grade / hidden / ending 七类上，
  //    避免"全部挂在信任值"导致前期一次全开、后期无事可做。
  { id: 'luxi_calm',    cat: 'tachie', r: 'R',   title: '律析 · 冷静',
    sub: '三少女之「律」· 冷静', src: 'assets/concept/views/luxi_front.png', tachie: 'luxi_calm',
    quote: '「先把呼吸放平。节拍会等你，我不等。」',
    unlock: { type: 'default' } },
  { id: 'luxi_stern',   cat: 'tachie', r: 'SR',  title: '律析 · 训斥',
    sub: '三少女之「律」· 训斥', src: 'assets/concept/views/luxi_front.png', tachie: 'luxi_stern',
    quote: '「第 43 小节你抢了半拍。不是手快，是心乱。重来。」',
    unlock: { type: 'trust', value: 55 } },
  { id: 'luxi_gentle',  cat: 'tachie', r: 'SSR', title: '律析 · 温柔',
    sub: '三少女之「律」· 温柔', src: 'assets/concept/views/luxi_front.png', tachie: 'luxi_gentle',
    quote: '「……今天不查错。你坐着，这一段我弹完。」',
    unlock: { type: 'trust_favor', trust: 75, favor: 60 } },

  { id: 'aliu_smile',   cat: 'tachie', r: 'R',   title: '阿琉 · 笑',
    sub: '三少女之「声」· 笑', src: 'assets/concept/views/aliu_front.png', tachie: 'aliu_smile',
    quote: '「听见没？风今天走的是这个调。」',
    unlock: { type: 'sessions', value: 1 } },
  { id: 'aliu_brash',   cat: 'tachie', r: 'SR',  title: '阿琉 · 冲撞',
    sub: '三少女之「声」· 冲撞', src: 'assets/concept/views/aliu_front.png', tachie: 'aliu_brash',
    quote: '「规矩？街上没有规矩，只有谁敢先开口。」',
    unlock: { type: 'favor', value: 40 } },
  { id: 'aliu_pensive', cat: 'tachie', r: 'SR',  title: '阿琉 · 出神',
    sub: '三少女之「声」· 出神', src: 'assets/concept/views/aliu_front.png', tachie: 'aliu_pensive',
    quote: '「我妈说风会唱歌。她走那天，风一句话也没说。」',
    unlock: { type: 'sessions', value: 9 } },

  { id: 'lingyue_quiet', cat: 'tachie', r: 'R',  title: '聆月 · 静',
    sub: '三少女之「忆」· 静', src: 'assets/concept/views/lingyue_front.png', tachie: 'lingyue_quiet',
    quote: '「我不太会说话。你听谱子就好。」',
    unlock: { type: 'grade', value: 'B' } },
  { id: 'lingyue_sad',  cat: 'tachie', r: 'SR',  title: '聆月 · 落泪',
    sub: '三少女之「忆」· 落泪', src: 'assets/concept/views/lingyue_front.png', tachie: 'lingyue_sad',
    quote: '「我记得所有人的声音，除了我自己的。」',
    unlock: { type: 'trust', value: 80 } },
  { id: 'lingyue_dream', cat: 'tachie', r: 'SSR', title: '聆月 · 梦',
    sub: '三少女之「忆」· 梦', src: 'assets/concept/views/lingyue_front.png', tachie: 'lingyue_dream',
    quote: '「梦里我们四个用同一支笔——醒来笔还在，人不在。」',
    unlock: { type: 'hidden' } },

  { id: 'singer_whisper', cat: 'tachie', r: 'R',  title: '无名歌者 · 低语',
    sub: '四者同源 · 低语', src: 'assets/concept/views/singer_front.png', tachie: 'singer_whisper',
    quote: '「……别怕。我一直在你耳边。」',
    unlock: { type: 'sessions', value: 6 } },
  { id: 'singer_awake', cat: 'tachie', r: 'SSR', title: '无名歌者 · 睁眼',
    sub: '四者同源 · 睁眼', src: 'assets/concept/views/singer_front.png', tachie: 'singer_awake',
    quote: '「睁眼第一件事，是确认你还在。」',
    unlock: { type: 'grade', value: 'S' } },
  { id: 'singer_fading', cat: 'tachie', r: 'SSR', title: '无名歌者 · 消散',
    sub: '四者同源 · 消散', src: 'assets/concept/views/singer_front.png', tachie: 'singer_fading',
    quote: '「如果我散了，就把这段旋律记住——那是我剩下的全部。」',
    unlock: { type: 'ending', value: 'resonance' } },

  // ── 其余立绘类条目（2026-11-18：原先这两条是概念图占位，art 已补真立绘，现改用 tachie）
  { id: 'duo',       cat: 'tachie', r: 'SR',  title: '守谱人 · 铎',
    sub: '遗迹的第一位读者', src: 'assets/concept/50_newnpc_front.png', tachie: 'duo_default',
    quote: '「谱子在，人就在。人不在，谱子还在。」',
    unlock: { type: 'favor', value: 65 } },
  { id: 'luxi_lib',  cat: 'tachie', r: 'SSR', title: '律析 · 图书馆装',
    sub: '安静得不像她', src: 'assets/concept/05_luxi_librarian_triview.png', tachie: 'luxi_library',
    quote: '「在这里我不指挥，只看。」',
    unlock: { type: 'trust_favor', trust: 70, favor: 70 } },

  // ── 设定图／表情
  { id: 'expr9',     cat: 'concept', r: 'R', title: '律析 · 表情九宫格', sub: '她其实很会翻白眼',
    src: 'assets/concept/02_luxi_expressions_9grid.png',
    quote: '「……别把我的表情当作素材。」',
    unlock: { type: 'sessions', value: 2 } },
  { id: 'notes8',    cat: 'concept', r: 'R', title: '音符造型八式', sub: '四分到三十二分',
    src: 'assets/concept/20_note_shapes_8.png',
    quote: '「形状不同，间隔不同，但都是同一口气。」',
    unlock: { type: 'grade', value: 'S' } },
  { id: 'instr6',    cat: 'concept', r: 'R', title: '赛博乐器六件', sub: '失落文明的遗产',
    src: 'assets/concept/21_cyber_instruments_6.png',
    quote: '「它们不是哑了，是等有人按下去。」',
    unlock: { type: 'items', value: 6 } },
  { id: 'puzzle6',   cat: 'concept', r: 'R', title: '解谜道具六件', sub: '琴键 / 齿轮 / 水晶',
    src: 'assets/concept/22_puzzle_items_6.png',
    quote: '「凑齐三样，门自己会开。」',
    unlock: { type: 'items', value: 3 } },

  // ── 卡司与封面
  { id: 'cast4',     cat: 'cast', r: 'SR', title: '卡司海报 · 四人', sub: '同一灵魂的四面',
    src: 'assets/concept/07_cast_poster_4girls.png',
    quote: '「四个人，一支笔。」',
    unlock: { type: 'sessions', value: 5 } },
  { id: 'cover4',    cat: 'cast', r: 'SSR', title: '封面 · 四人版', sub: '主视觉',
    src: 'assets/concept/30_cover_art_four.png',
    quote: '「别站在门口了，进来听。」',
    unlock: { type: 'grade', value: 'S' } },
  { id: 'cover3',    cat: 'cast', r: 'SR', title: '封面 · 三人版', sub: '另一张封面',
    src: 'assets/concept/31_cover_art_three.png',
    quote: '「三个人也很好。」',
    unlock: { type: 'grade', value: 'A' } },

  // ── 场景插画
  { id: 'ruins',     cat: 'scene', r: 'R', title: '浮空遗迹 · 主舞台', sub: '第一场演出',
    src: 'assets/concept/10_world_ruins_stage.png',
    quote: '「这里的回声比人多。」',
    unlock: { type: 'default' } },
  { id: 'library',   cat: 'scene', r: 'SR', title: '失声图书馆', sub: '所有曲谱的坟场',
    src: 'assets/concept/11_library_of_lost_sound.png',
    quote: '「书都在，字都不在了。」',
    unlock: { type: 'hidden' } },
  { id: 'street',    cat: 'scene', r: 'R', title: '街角舞台', sub: '阿琉的地盘',
    src: 'assets/concept/12_street_corner_stage.png',
    quote: '「街角风大，声音传得远。」',
    unlock: { type: 'trust', value: 45 } },
  { id: 'tavern',    cat: 'scene', r: 'R', title: '回声酒馆', sub: '点一杯安静的',
    src: 'assets/concept/13_echo_tavern.png',
    quote: '「这里的人都在等一首歌。」',
    unlock: { type: 'favor', value: 45 } },
  { id: 'finale',    cat: 'scene', r: 'SSR', title: '初演 · 终章', sub: '灵魂归合之地',
    src: 'assets/ui2/ui2_scene_true_end_v1.png',
    quote: '「三枚乐符同时亮起的时候，我听见了完整的声音。」',
    unlock: { type: 'ending', value: 'resonance' } },
  // ── 结局 / 隐藏曲插画（2026-11-18 接入 art 的 3 张 1024×576 真插画）
  { id: 'bad_end',   cat: 'scene', r: 'SR', title: '碎裂 · 三瓣',
    sub: 'BAD END', src: 'assets/ui2/ui2_scene_bad_end_v1.png',
    quote: '「挂坠碎成三瓣的时候，谁也没接住。」',
    unlock: { type: 'ending', value: 'broken' } },
  { id: 'hidden_song', cat: 'scene', r: 'SR', title: '无声的指挥家',
    sub: '隐藏曲 · 失声的指挥家', src: 'assets/ui2/ui2_scene_hidden_song_v1.png',
    quote: '「不是我听不见，是我已经唱完了。」',
    unlock: { type: 'hidden' } },
  { id: 'worldmap',  cat: 'scene', r: 'R', title: '世界地图', sub: '七座浮空岛',
    src: 'assets/concept/15_world_map.png',
    quote: '「地图上没标的地方，才是要去的。」',
    unlock: { type: 'default' } },

  // ── 换装
  { id: 'outfit_l',  cat: 'outfit', r: 'SR', title: '律析 · 便装', sub: '下班后的指挥家',
    src: 'assets/concept/60_outfit_luxi.png',
    quote: '「演出结束，我也是普通人。」',
    unlock: { type: 'trust', value: 60 } },
  { id: 'outfit_a',  cat: 'outfit', r: 'SR', title: '阿琉 · 便装', sub: '街头的那一身',
    src: 'assets/concept/61_outfit_aliu.png',
    quote: '「这身跑起来方便。」',
    unlock: { type: 'favor', value: 60 } },
  { id: 'outfit_y',  cat: 'outfit', r: 'SR', title: '聆月 · 便装', sub: '很少见她穿',
    src: 'assets/concept/62_outfit_lingyue.png',
    quote: '「……会不会太亮了。」',
    unlock: { type: 'trust_favor', trust: 50, favor: 50 } },
];

const CATS = [
  { key: 'all', label: '全部' },
  { key: 'tachie', label: '立绘' },
  { key: 'scene', label: '场景' },
  { key: 'cast', label: '卡司' },
  { key: 'concept', label: '设定' },
  { key: 'outfit', label: '换装' },
];

/* ───────────────────────── 2. 解锁判定（纯函数） ───────────────────────── */
function bestGradeRank(g) {
  return ({ S: 4, A: 3, B: 2, C: 1 })[g] || 0;
}

/** 返回 { ok:boolean, hint:string } */
export function checkUnlock(unlock, state) {
  const s = state || {};
  switch (unlock.type) {
    case 'default':
      return { ok: true, hint: '初始藏品' };
    case 'trust':
      return { ok: (s.trust || 0) >= unlock.value, hint: `信任 ≥ ${unlock.value}（现 ${Math.round(s.trust || 0)}）` };
    case 'favor':
      return { ok: (s.favor || 0) >= unlock.value, hint: `好感 ≥ ${unlock.value}（现 ${Math.round(s.favor || 0)}）` };
    case 'trust_favor':
      return {
        ok: (s.trust || 0) >= unlock.trust && (s.favor || 0) >= unlock.favor,
        hint: `信任 ≥ ${unlock.trust} 且好感 ≥ ${unlock.favor}`,
      };
    case 'sessions':
      return { ok: (s.sessions || 0) >= unlock.value, hint: `累计完成 ${unlock.value} 局（现 ${s.sessions || 0}）` };
    case 'grade':
      return {
        ok: bestGradeRank(s.bestGrade) >= bestGradeRank(unlock.value),
        hint: `获得过 ${unlock.value} 评级（现 ${s.bestGrade || '—'}）`,
      };
    case 'hidden':
      return { ok: !!s.hiddenUnlocked, hint: '解锁隐藏曲《失声的指挥家》（信任 ≥ 60 时向她讨要）' };
    case 'ending': {
      const list = s.endings || [];
      return { ok: list.indexOf(unlock.value) >= 0, hint: unlock.value === 'resonance' ? '达成 TRUE END · 共鸣线' : `达成结局：${unlock.value}` };
    }
    case 'items':
      return { ok: (s.adventureItems || 0) >= unlock.value, hint: `在探索模式收集 ${unlock.value} 件物品（现 ${s.adventureItems || 0}）` };
    default:
      return { ok: false, hint: '未知解锁条件' };
  }
}

/* ───────────────────────── 3. 运行时 ───────────────────────── */
const SAVE_KEY = 'gallery_v1';
let store = null;            // { get(k, d), set(k, v) }
let owned = {};              // { id: ts }
let fresh = {};              // { id: true } 新增未查看
let lastState = {};
let activeCat = 'all';
let root = null;
let detailEl = null;
let openFlag = false;
let curIndex = -1;

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

/**
 * 图片源解析：三级回退，任何一级失败都不产生 404 或空白卡面。
 *   ① window.__ui2.getTachieUrl(slot)：清单驱动的**预探测**结果（art 在清单里登记了才算数）；
 *   ② TACHIE_FILES[slot]：art 已交付、仓库里**已核实存在**的 14 张真立绘，直连文件名；
 *   ③ e.src：概念图 / 三视图（旧占位），永远可用的兜底。
 * 挂 window.__ui2 全局口（本模块不 import，沿用 window.__ui 的既有风格）。
 * 注意：__ui2 的 TACHIE_SLOTS 只登记了 4 个"默认情绪"槽位（那是我方接入层的既有契约，
 *      见 ui2_assets.js:40-45），另外 8 个情绪槽位在这里按文件名直连——
 *      这样既不动别人的文件，也不需要改它的槽位表现有 QA 断言。
 */
const TACHIE_FILES = {
  luxi_calm: 'assets/ui2/ui2_tachie_luxi_calm_v1.png',
  luxi_stern: 'assets/ui2/ui2_tachie_luxi_stern_v1.png',
  luxi_gentle: 'assets/ui2/ui2_tachie_luxi_gentle_v1.png',
  aliu_smile: 'assets/ui2/ui2_tachie_aliu_smile_v1.png',
  aliu_pensive: 'assets/ui2/ui2_tachie_aliu_pensive_v1.png',
  aliu_brash: 'assets/ui2/ui2_tachie_aliu_brash_v1.png',
  lingyue_quiet: 'assets/ui2/ui2_tachie_lingyue_quiet_v1.png',
  lingyue_sad: 'assets/ui2/ui2_tachie_lingyue_sad_v1.png',
  lingyue_dream: 'assets/ui2/ui2_tachie_lingyue_dream_v1.png',
  singer_whisper: 'assets/ui2/ui2_tachie_singer_whisper_v1.png',
  singer_awake: 'assets/ui2/ui2_tachie_singer_awake_v1.png',
  singer_fading: 'assets/ui2/ui2_tachie_singer_fading_v1.png',
  // 2026-11-18 补齐原「两个真缺口」：守谱人铎、律析图书馆装。
  // 接入前已逐张验证：768×1024 / 真 RGBA / 浏览器 onload 成功、complete=true、无 404。
  duo_default: 'assets/ui2/ui2_tachie_duo_default_v1.png',
  luxi_library: 'assets/ui2/ui2_tachie_luxi_library_v1.png',
};

function artSrc(e) {
  if (!e || !e.tachie) return e ? e.src : '';
  try {
    if (window.__ui2 && typeof window.__ui2.getTachieUrl === 'function') {
      const u = window.__ui2.getTachieUrl(e.tachie);
      if (u) return u;                       // ① 清单预探测已就绪
    }
  } catch (_) { /* 全局口异常 → 继续回退 */ }
  const direct = TACHIE_FILES[e.tachie];
  if (direct) return direct;                 // ② 直连已核实存在的文件
  return e.src;                              // ③ 概念图兜底
}

/** 该条目的图源类型（给 QA / 报告统计用）：tachie2=真立绘 / illustration=art 真插画 / concept=概念图占位 */
function artKind(e) {
  if (e && e.tachie && TACHIE_FILES[e.tachie]) return 'tachie2';
  // 真插画：art 交付的 ui2_scene_*（1024×576 16:9 横构图），与"概念图占位"要分开统计，
  // 否则 report 里的"概念图占位"数会把已经换成真插画的结局图也算进去（标签不准）。
  if (e && /assets\/ui2\/ui2_scene_/.test(String(e.src || ''))) return 'illustration';
  return 'concept';
}

/**
 * 单条目取景微调（**不要为了个别图去改全局 object-position**）。
 * 依据：实测 alpha 包围盒（2026-11-18）——
 *   14 张立绘统一用 `50% 10%`：顶部只吃掉原图高的 0.63%（≈6.4px），
 *   而各图顶部透明留白为 0~9.3%，足以吸收，因此当前**没有条目需要覆盖**。
 * 历史：`duo_default` v1 曾是"满幅不透明图"（不透明 96.1%、包围盒=整幅、内容从 y=0 起），
 *   没有透明边距吸收裁切，当时给它挂了 `fit:'top'`；art 重出的 v2 已是透明底抠图
 *   （不透明 35.1%、顶留白 9.1%）→ 已撤掉该字段，回到统一取景。
 * 用法：条目上加 `fit: 'top'`（或将来扩展 'bottom'/'center'）即可，CSS 见 gallery.css 的 `[data-fit]`。
 */
function artFit(e) {
  return e && e.fit ? String(e.fit) : '';
}

function loadOwned() {
  try {
    const raw = store ? store.get(SAVE_KEY, null) : null;
    owned = (raw && raw.owned) ? raw.owned : {};
    fresh = {};
  } catch (e) { owned = {}; fresh = {}; }
}

function saveOwned() {
  try { if (store) store.set(SAVE_KEY, { owned, v: 1 }); } catch (e) { /* 忽略 */ }
}

function visibleEntries() {
  return ENTRIES.filter((e) => activeCat === 'all' || e.cat === activeCat);
}

/* ── DOM 构建 ── */
function ensureDom() {
  if (root && document.body.contains(root)) return;
  root = document.getElementById('ui-gallery');
  if (!root) {
    root = document.createElement('div');
    root.id = 'ui-gallery';
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-modal', 'true');
    root.setAttribute('aria-label', '立绘图鉴');
    document.body.appendChild(root);
  }
  if (!detailEl) {
    detailEl = document.getElementById('ui-gallery-detail');
    if (!detailEl) {
      detailEl = document.createElement('div');
      detailEl.id = 'ui-gallery-detail';
      document.body.appendChild(detailEl);
    }
  }
  if (!root.dataset.wired) {
    root.dataset.wired = '1';
    root.addEventListener('click', onRootClick);
    detailEl.addEventListener('click', onDetailClick);
    document.addEventListener('keydown', onKey, true);
    // 图片加载失败兜底：真立绘文件缺失/损坏时回退到 e.src 概念图，卡面不留白。
    // error 事件不冒泡 → 必须用捕获阶段挂在容器上。
    const onImgError = (ev) => {
      const t = ev.target;
      if (!t || t.tagName !== 'IMG') return;
      const fb = t.getAttribute('data-src-fallback');
      if (fb && t.getAttribute('src') !== fb) {
        t.setAttribute('src', fb);
        t.setAttribute('data-art', 'concept-fallback');
      }
    };
    root.addEventListener('error', onImgError, true);
    detailEl.addEventListener('error', onImgError, true);
  }
}

function render() {
  ensureDom();
  const total = ENTRIES.length;
  const got = Object.keys(owned).length;
  const pct = total ? got / total : 0;
  const R = 17;
  const circ = 2 * Math.PI * R;

  const chips = CATS.map((c) => {
    const n = c.key === 'all' ? total : ENTRIES.filter((e) => e.cat === c.key).length;
    const have = c.key === 'all' ? got : ENTRIES.filter((e) => e.cat === c.key && owned[e.id]).length;
    return `<button class="g-chip" role="button" aria-pressed="${activeCat === c.key}" data-cat="${c.key}">
      ${esc(c.label)}<i>${have}/${n}</i></button>`;
  }).join('');

  const cards = visibleEntries().map((e, i) => {
    const chk = checkUnlock(e.unlock, lastState);
    const isOwned = !!owned[e.id];
    const isNew = !!fresh[e.id];
    const state = isNew ? 'new' : isOwned ? 'owned' : 'locked';
    const art = isOwned
      ? `<img src="${esc(artSrc(e))}" alt="${esc(e.title)}" loading="lazy" decoding="async"
              data-art="${artKind(e)}" data-fit="${esc(artFit(e))}" data-src-fallback="${esc(e.src)}">`
      : `<img src="${esc(artSrc(e))}" alt="" loading="lazy" decoding="async" aria-hidden="true"
              data-art="${artKind(e)}" data-fit="${esc(artFit(e))}" data-src-fallback="${esc(e.src)}">
         <span class="g-lock"><span class="g-lock__inner">
           <span class="g-lock__icon" aria-hidden="true">🔒</span>
           <span class="g-lock__hint">${esc(chk.hint)}</span>
         </span></span>`;
    return `<button class="g-card" data-state="${state}" data-id="${esc(e.id)}" data-index="${i}"
              aria-label="${esc(e.title)}${isOwned ? '' : '（未解锁：' + chk.hint + '）'}">
      <span class="g-card__art">
        <span class="g-rarity" data-r="${esc(e.r)}">${esc(e.r)}</span>
        ${art}
      </span>
      <span class="g-card__bar">
        <span class="g-card__title">${esc(isOwned ? e.title : '未解锁')}</span>
        <span class="g-card__meta">${esc(isOwned ? e.sub : e.r + ' · ' + catLabel(e.cat))}</span>
      </span>
    </button>`;
  }).join('');

  root.innerHTML = `
    <div class="g-head">
      <div>
        <h2 class="g-head__title">立繪圖鑑<span>Crystalline Collection</span></h2>
        <div class="g-head__sub">共 ${total} 件藏品 · 已收集 ${got} 件 · 每件的解锁条件都写在卡面上，不会让你猜</div>
      </div>
      <div class="g-head__spacer"></div>
      <div class="g-progress" role="img" aria-label="收集进度 ${Math.round(pct * 100)}%">
        <svg class="g-progress__ring" viewBox="0 0 40 40" aria-hidden="true">
          <circle class="track" cx="20" cy="20" r="${R}" fill="none" stroke-width="3"></circle>
          <circle class="fill" cx="20" cy="20" r="${R}" fill="none" stroke-width="3"
                  stroke-linecap="round" transform="rotate(-90 20 20)"
                  stroke-dasharray="${circ.toFixed(1)}" stroke-dashoffset="${(circ * (1 - pct)).toFixed(1)}"></circle>
        </svg>
        <span class="g-progress__text">${got}/${total}<i>${Math.round(pct * 100)}%</i></span>
      </div>
      <button class="g-close" data-act="close" aria-label="关闭图鉴">✕</button>
    </div>
    <div class="g-filters" role="group" aria-label="分类筛选">${chips}</div>
    <div class="g-grid">${cards || '<div class="g-empty">这个分类还没有藏品。</div>'}</div>
  `;
}

function catLabel(k) {
  const c = CATS.find((x) => x.key === k);
  return c ? c.label : k;
}

/* ── 详情 ── */
function showDetail(index) {
  const list = visibleEntries();
  if (!list.length) return;
  curIndex = ((index % list.length) + list.length) % list.length;
  const e = list[curIndex];
  const isOwned = !!owned[e.id];
  const chk = checkUnlock(e.unlock, lastState);
  fresh[e.id] = false;   // 看过就不再是"新"

  detailEl.innerHTML = `
    <div class="g-detail" role="dialog" aria-modal="true" aria-label="${esc(e.title)}">
      <button class="g-detail__close" data-act="detail-close" aria-label="关闭详情">✕</button>
      <div class="g-detail__art">
        <img src="${esc(artSrc(e))}" alt="${esc(e.title)}"
             data-art="${artKind(e)}" data-fit="${esc(artFit(e))}" data-src-fallback="${esc(e.src)}">
      </div>
      <div class="g-detail__body">
        <div class="g-detail__cat">${esc(catLabel(e.cat))} · ${esc(e.r)}</div>
        <h3 class="g-detail__title">${esc(e.title)}</h3>
        <div class="g-detail__sub">${esc(e.sub)}</div>
        <div class="g-detail__quote">${esc(e.quote)}</div>
        <div class="g-detail__unlock">
          ${isOwned ? '已收入图鉴。' : `未解锁 —— <b>${esc(chk.hint)}</b>`}
          <br>第 ${curIndex + 1} / ${list.length} 件
        </div>
        <div class="g-detail__nav">
          <button data-act="prev" aria-label="上一件">‹ 上一件</button>
          <button data-act="next" aria-label="下一件">下一件 ›</button>
        </div>
      </div>
    </div>`;
  detailEl.classList.add('is-open');
  saveOwned();
  render();               // 让 NEW 角标消失
}

function hideDetail() {
  if (detailEl) { detailEl.classList.remove('is-open'); detailEl.innerHTML = ''; }
}

/* ── 事件 ── */
function onRootClick(ev) {
  const t = ev.target.closest('[data-act], .g-card, .g-chip');
  if (!t) return;
  const act = t.dataset.act;
  if (act === 'close') { close(); return; }
  if (t.classList.contains('g-chip')) {
    activeCat = t.dataset.cat;
    render();
    return;
  }
  if (t.classList.contains('g-card')) {
    const idx = Number(t.dataset.index);
    const list = visibleEntries();
    const e = list[idx];
    if (!e) return;
    if (!owned[e.id]) {
      // 未解锁：不打开详情，只提示条件（避免"点开一个空壳"）
      const chk = checkUnlock(e.unlock, lastState);
      toast('未解锁：' + chk.hint, 'info');
      return;
    }
    showDetail(idx);
  }
}

function onDetailClick(ev) {
  const t = ev.target.closest('[data-act]');
  if (!t) {
    if (ev.target === detailEl) hideDetail();
    return;
  }
  if (t.dataset.act === 'detail-close') { hideDetail(); return; }
  if (t.dataset.act === 'prev') { showDetail(curIndex - 1); return; }
  if (t.dataset.act === 'next') { showDetail(curIndex + 1); return; }
}

function onKey(e) {
  if (!openFlag) return;
  const k = e.key;
  if (k === 'Escape') {
    if (detailEl && detailEl.classList.contains('is-open')) { e.preventDefault(); e.stopImmediatePropagation(); hideDetail(); return; }
    e.preventDefault(); e.stopImmediatePropagation(); close(); return;
  }
  if (detailEl && detailEl.classList.contains('is-open')) {
    if (k === 'ArrowLeft') { e.preventDefault(); showDetail(curIndex - 1); return; }
    if (k === 'ArrowRight') { e.preventDefault(); showDetail(curIndex + 1); return; }
  }
}

function toast(text, kind) {
  try {
    if (window.__ui && typeof window.__ui.toast === 'function') { window.__ui.toast(text, kind); return; }
  } catch (e) { /* 忽略 */ }
}

/* ── 公共 API ── */
export function init(opts) {
  store = (opts && opts.store) || null;
  loadOwned();
  ensureDom();
  return api;
}

export function open() {
  ensureDom();
  lastState = lastState || {};
  openFlag = true;
  render();
  root.classList.add('is-open');
  requestAnimationFrame(() => root.classList.add('is-in'));
  document.body.classList.add('is-gallery-open');
  // 焦点进入图鉴，关闭时可归还（a11y）
  const first = root.querySelector('.g-card, .g-close');
  if (first) try { first.focus({ preventScroll: true }); } catch (e) { /* 忽略 */ }
}

export function close() {
  if (!root) return;
  openFlag = false;
  hideDetail();
  root.classList.remove('is-in');
  document.body.classList.remove('is-gallery-open');
  setTimeout(() => { if (!openFlag && root) root.classList.remove('is-open'); }, 320);
}

export function toggle() { openFlag ? close() : open(); }
export function isOpen() { return openFlag; }

/** 传入玩法快照 → 解锁新藏品 → 返回本次新解锁的条目（供 main.js 弹提示） */
export function sync(state) {
  lastState = state || {};
  ensureDom();
  const newly = [];
  for (const e of ENTRIES) {
    if (owned[e.id]) continue;
    if (checkUnlock(e.unlock, lastState).ok) {
      owned[e.id] = Date.now();
      fresh[e.id] = true;
      newly.push({ id: e.id, title: e.title, r: e.r });
    }
  }
  if (newly.length) {
    saveOwned();
    if (openFlag) render();
    try {
      window.dispatchEvent(new CustomEvent('gallery:unlock', { detail: { items: newly } }));
    } catch (e) { /* 忽略 */ }
  }
  return newly;
}

export function list() {
  return ENTRIES.map((e) => ({
    id: e.id, title: e.title, cat: e.cat, r: e.r, owned: !!owned[e.id],
    unlock: e.unlock, hint: checkUnlock(e.unlock, lastState).hint,
    // 给 QA / 报告用：这一条当前用的是真立绘还是概念图占位
    art: artKind(e), tachie: e.tachie || null, src: artSrc(e),
  }));
}

export function progress() {
  return { got: Object.keys(owned).length, total: ENTRIES.length };
}

export function detail(id) {
  const idx = visibleEntries().findIndex((e) => e.id === id);
  if (idx < 0) return false;
  open();
  showDetail(idx);
  return true;
}

const api = { open, close, toggle, isOpen, sync, list, progress, detail, init, ENTRIES, checkUnlock };

// 自安装：ESM 被 import 后即挂到 window，供 main.js / 控制台调用
if (typeof window !== 'undefined') {
  window.__gallery = api;
}

export default api;
