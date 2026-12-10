/**
 * ============================================================
 * 冒险模式 —— 背包与拾取
 * ============================================================
 * - 靠近物品（<1.6m）显示提示，按 E 拾取
 * - 按 I 开关背包
 * - 存档：统一走 `save.js` 的统一档（键 `inventory.counts` / `inventory.taken`），
 *         同时对旧键 `bn_adv_inventory` / `bn_adv_taken` 双写（降级回旧版本可读，旧键永不删）。
 *
 * 2026-11-17 存档统一（task-11）：
 *   持久化部分被抽成 `loadInventoryProgress / saveInventoryProgress / clearInventoryProgress`
 *   —— 这三个函数**不碰 DOM**，所以 `node qa/save_qa.mjs` 可以直接测（不占 CDP 端口）。
 */

import { PARAMS } from './config.js';
import { defaultStore } from './save.js';

const INV_KEY = 'bn_adv_inventory';
const TAKEN_KEY = 'bn_adv_taken';
/** 统一档里的键名 */
export const SAVE_COUNTS_KEY = 'inventory.counts';
export const SAVE_TAKEN_KEY = 'inventory.taken';

const ITEM_META = {
  note_shard: { label: '音符碎片', icon: '♪', color: '#6fe6ff' },
  pendant_shard: { label: '乐符挂坠碎片', icon: '◈', color: '#c9a24b' },
  song_page: { label: '失声乐谱残页', icon: '⌘', color: '#e8e0c8' },
  // C4：三件解谜道具。desc 会在背包格子的 tooltip 与拾取提示里显示。
  piano_key: {
    label: '先扬 · 钢琴琴键', icon: '▭', color: '#ffd166',
    desc: '第一声「先扬」。在音符锁里第一个使用。',
  },
  gear_part: {
    label: '后抑 · 节拍齿轮', icon: '⚙', color: '#b08d57',
    desc: '第二声「后抑」。在音符锁里第二个使用。',
  },
  echo_crystal: {
    label: '终归位 · 回声水晶', icon: '◇', color: '#9a7fd6',
    desc: '第三声「终归位」。在音符锁里最后使用。',
  },
};

// 拾取半径统一由 config.js 提供（__adv.setParams({pickupRange}) 可调）
const PICKUP_RANGE = () => PARAMS.pickupRange;

// ============================================================
// 持久化（无 DOM 依赖，可单测）
// ============================================================

/** 把任意来源的 counts 洗成 { type: 正整数 } */
function sanitizeCounts(o) {
  const out = {};
  if (!o || typeof o !== 'object' || Array.isArray(o)) return out;
  for (const [k, v] of Object.entries(o)) {
    const n = Math.floor(Number(v));
    if (String(k) && Number.isFinite(n) && n > 0) out[String(k)] = n;
  }
  return out;
}

/** 把任意来源的 taken 洗成去重的 string[] */
function sanitizeTaken(a) {
  if (!Array.isArray(a)) return [];
  const seen = new Set();
  const out = [];
  for (const x of a) {
    const id = String(x == null ? '' : x);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/** 旧键双写：走存档的 storage 适配器（Node 里没有 localStorage 也能工作，便于测试） */
function dualWriteLegacy(st, counts, taken) {
  try {
    const s = (st && st.storage) || null;
    if (s && typeof s.setItem === 'function') {
      s.setItem(INV_KEY, JSON.stringify(counts));
      s.setItem(TAKEN_KEY, JSON.stringify(taken));
      return;
    }
    localStorage.setItem(INV_KEY, JSON.stringify(counts));
    localStorage.setItem(TAKEN_KEY, JSON.stringify(taken));
  } catch (e) { /* 配额/隐私模式：忽略 */ }
}

/**
 * 读取背包进度。统一档优先，档里没有时 save.js 会回落旧键（只读兼容），
 * 清档之后不再回落（"清档不许有残留"）。
 * @param {object} [store] 默认用全局默认档（测试可注入）
 */
export function loadInventoryProgress(store) {
  const st = store || defaultStore();
  const counts = sanitizeCounts(st.get(SAVE_COUNTS_KEY, null));
  const taken = sanitizeTaken(st.get(SAVE_TAKEN_KEY, null));
  return { counts, taken };
}

/** 写背包进度（统一档 + 旧键双写） */
export function saveInventoryProgress(store, { counts, taken } = {}) {
  const st = store || defaultStore();
  const c = sanitizeCounts(counts);
  const t = sanitizeTaken(taken);
  st.patch({ [SAVE_COUNTS_KEY]: c, [SAVE_TAKEN_KEY]: t });
  dualWriteLegacy(st, c, t);   // 兼容：旧键双写，降级回旧版本仍可读（旧键永不删）
  return { counts: c, taken: t };
}

/** 清背包进度（统一档里留墓碑，旧键也不会把它复活） */
export function clearInventoryProgress(store) {
  const st = store || defaultStore();
  st.remove(SAVE_COUNTS_KEY);
  st.remove(SAVE_TAKEN_KEY);
  dualWriteLegacy(st, {}, []);
  return { counts: {}, taken: [] };
}

export function createInventory({ items }) {
  const progress = loadInventoryProgress();
  /** @type {Record<string, number>} */
  let counts = progress.counts;
  /** @type {Set<string>} */
  let taken = new Set(progress.taken);

  // 恢复已拾取状态（刷新后物品不再出现）
  for (const it of items) {
    if (taken.has(it.id)) {
      it.taken = true;
      it.mesh.visible = false;
      if (it.halo) it.halo.visible = false;
    }
  }

  // ---------- UI ----------
  // 样式全部在 adventure/adventure-ui.css（class 前缀 adv-）。这里只建结构 + 文案。
  const ui = document.createElement('div');
  ui.id = 'adv-inventory';
  ui.className = 'adv-card adv-inv';

  const headEl = document.createElement('div');
  headEl.className = 'adv-inv__head';
  const titleEl = document.createElement('div');
  titleEl.className = 'adv-inv__title';
  titleEl.textContent = '背包';
  const subEl = document.createElement('div');
  subEl.className = 'adv-inv__sub';
  subEl.textContent = 'I 关闭';
  headEl.appendChild(titleEl);
  headEl.appendChild(subEl);
  ui.appendChild(headEl);

  const bodyEl = document.createElement('div');
  bodyEl.className = 'adv-inv__body';

  // 4 列 × 3 行 = 12 格：有物品的格子显示图标+数量，空格子是虚线沟槽（§5.8）
  const gridEl = document.createElement('div');
  gridEl.id = 'adv-inv-grid';
  gridEl.className = 'adv-inv__grid';

  // 选中项描述（右侧）
  const descEl = document.createElement('div');
  descEl.id = 'adv-inv-desc';
  descEl.className = 'adv-inv__desc';
  const descNameEl = document.createElement('div');
  descNameEl.className = 'adv-inv__desc-name';
  const descBodyEl = document.createElement('div');
  descBodyEl.className = 'adv-inv__desc-body';
  descEl.appendChild(descNameEl);
  descEl.appendChild(descBodyEl);

  bodyEl.appendChild(gridEl);
  bodyEl.appendChild(descEl);
  ui.appendChild(bodyEl);

  const hintEl = document.createElement('div');
  hintEl.className = 'adv-inv__hint';
  hintEl.textContent = 'I 关闭背包　·　点格子看说明';
  ui.appendChild(hintEl);

  // 拾取提示（底部居中：E 键帽 + 物品名 + 1.2s 呼吸）
  // 关键：必须挂在探索模式的覆盖层里（index.js 把它 append 进 #adv-overlay），
  // 这样退出探索模式、wrap 被移除时它一起被清掉，
  // 否则 #adv-pickup-prompt 会永久残留在 body 上（压力测试 10/10 抓到过）。
  const prompt = document.createElement('div');
  prompt.id = 'adv-pickup-prompt';
  prompt.className = 'adv-pickup';
  const promptKey = document.createElement('span');
  promptKey.className = 'adv-keycap adv-keycap--e';
  promptKey.textContent = 'E';
  const promptLabel = document.createElement('span');
  promptLabel.className = 'adv-pickup__label';
  prompt.appendChild(promptKey);
  prompt.appendChild(promptLabel);

  /** 12 = 4 列 × 3 行（空格子也要画出来，才是"网格"而不是"列表"） */
  const SLOT_TOTAL = 12;
  let visible = false;
  let nearItem = null;
  /** 当前在右侧显示描述的物品类型 */
  let selectedType = null;

  /** 右侧描述区：跟着 selectedType 走 */
  function paintDesc(entries) {
    const count = selectedType ? (counts[selectedType] || 0) : 0;
    const meta = selectedType ? (ITEM_META[selectedType] || { label: selectedType }) : null;
    if (meta && count > 0) {
      descNameEl.textContent = meta.label + ' ×' + count;
      descBodyEl.textContent = meta.desc || '……这件东西你还看不出用处。';
      return;
    }
    descNameEl.textContent = '未选择';
    descBodyEl.textContent = (entries && entries.length)
      ? '点左边的格子，我把它是什么告诉你。'
      : '还没有拾取任何物品。';
  }

  function render() {
    gridEl.innerHTML = '';
    const entries = Object.entries(counts).filter(([, c]) => c > 0);
    // 选中的东西被消耗/清档了 → 取消选中
    if (selectedType && !(counts[selectedType] > 0)) selectedType = null;
    if (!selectedType && entries.length) selectedType = entries[0][0];
    subEl.textContent = entries.length ? '共 ' + entries.reduce((a, [, c]) => a + c, 0) + ' 件' : 'I 关闭';
    for (let i = 0; i < SLOT_TOTAL; i++) {
      const entry = entries[i];
      const cell = document.createElement('div');
      cell.className = 'inv-cell';
      if (!entry) {
        // 空格子：虚线沟槽，不可点、不进 Tab 序
        cell.classList.add('is-empty');
        cell.setAttribute('aria-hidden', 'true');
        gridEl.appendChild(cell);
        continue;
      }
      const [type, count] = entry;
      const meta = ITEM_META[type] || { label: type, icon: '?' };
      cell.dataset.type = type;
      cell.tabIndex = 0;
      cell.setAttribute('role', 'button');
      cell.title = meta.label + (meta.desc ? ' — ' + meta.desc : '');
      if (type === selectedType) cell.classList.add('is-selected');
      const icon = document.createElement('span');
      icon.className = 'inv-cell__icon';
      icon.textContent = meta.icon;
      const badge = document.createElement('span');
      badge.className = 'inv-cell__count';
      badge.textContent = '×' + count;
      cell.appendChild(icon);
      cell.appendChild(badge);
      const select = () => {
        selectedType = type;
        render();
      };
      cell.addEventListener('click', select);
      cell.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); select(); }
      });
      gridEl.appendChild(cell);
    }
    paintDesc(entries);
  }

  function toggle(force) {
    visible = force === undefined ? !visible : !!force;
    ui.style.display = visible ? 'block' : 'none';
    if (visible) render();
    return visible;
  }

  /** 拾取一个物品（成功返回 true） */
  function pick(item) {
    if (!item || item.taken) return false;
    if (taken.has(item.id)) return false;
    taken.add(item.id);
    counts[item.type] = (counts[item.type] || 0) + 1;
    saveInventoryProgress(null, { counts, taken: Array.from(taken) });
    item.taken = true;
    item.mesh.visible = false;
    if (item.halo) item.halo.visible = false;
    if (visible) render();
    return true;
  }

  /** 每帧：找最近可拾取物，更新提示 */
  function update(playerPos) {
    let best = null;
    let bestD = Infinity;
    for (const it of items) {
      if (it.taken) continue;
      const dx = it.mesh.position.x - playerPos.x;
      const dz = it.mesh.position.z - playerPos.z;
      const dy = it.mesh.position.y - playerPos.y;
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (d < PICKUP_RANGE() && d < bestD) { bestD = d; best = it; }
    }
    nearItem = best;
    if (best) {
      const meta = ITEM_META[best.type] || { label: best.name };
      promptKey.textContent = 'E';
      promptLabel.innerHTML = '拾取 <b>' + meta.label + '</b>';
      prompt.style.display = 'flex';
    } else {
      prompt.style.display = 'none';
    }
    return best;
  }

  /** 按 E 时调用 */
  function tryPickup() {
    if (!nearItem) return false;
    const ok = pick(nearItem);
    if (ok) {
      promptKey.textContent = '✓';
      promptLabel.textContent = '已拾取：' + nearItem.name;
      setTimeout(() => { prompt.style.display = 'none'; }, 900);
      nearItem = null;
    }
    return ok;
  }

  function state() {
    return {
      counts: { ...counts },
      taken: Array.from(taken),
      visible,
      total: Object.values(counts).reduce((a, b) => a + b, 0),
      near: nearItem ? nearItem.id : null,
    };
  }

  /**
   * 直接入账（岛内奖励 / 剧情奖励等没有 world item 的来源）。
   * 与 pick() 的区别：不依赖场景里的物品对象，只累加类型计数。
   * @param {string} type 物品类型（须在 ITEM_META 里）
   * @param {number} [n=1] 数量
   * @param {string} [id] 去重 id（同一 id 只入账一次，写入 taken 并持久化）
   */
  function grant(type, n = 1, id) {
    const t = String(type || '');
    if (!t) return false;
    const key = id ? String(id) : null;
    if (key && taken.has(key)) return false;
    if (key) taken.add(key);
    counts[t] = (counts[t] || 0) + Math.max(1, Math.floor(Number(n) || 1));
    saveInventoryProgress(null, { counts, taken: Array.from(taken) });
    if (visible) render();
    return true;
  }

  function reset() {
    clearInventoryProgress(null);
    counts = {};
    taken = new Set();
    for (const it of items) {
      it.taken = false;
      it.mesh.visible = true;
      if (it.halo) it.halo.visible = true;
    }
    render();
  }

  return {
    el: ui,
    /** 拾取提示**单独**返回：结构上要和背包面板分家在屏幕底部居中。 */
    prompt,
    toggle,
    update,
    tryPickup,
    pick,
    grant,
    state,
    reset,
    render,
  };
}
