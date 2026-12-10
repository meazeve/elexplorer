/**
 * ============================================================
 * 冒险模式 —— 统一存档（save.js）
 * ============================================================
 * 解决的问题（现状是真 bug，不是洁癖）：
 *   1) 进度散在 5+ 个 localStorage 键里，各模块各读各写：
 *        bn_adv_flags（对话 flag）/ bn_adv_stats（关系值）/ bn_adv_emotion（情绪）/
 *        bn_adv_inventory + bn_adv_taken（背包）/ bn_adv_clues + bn_adv_portal_unlocked（解密+传送）/
 *        bn_adv_rhythm_seen（打歌记录）
 *   2) 没有版本号 → 以后改存档结构只能祈祷兼容；
 *   3) 没有迁移 → 老玩家的档升级后等于丢；
 *   4) 没有清档 → 想重来只能手动 F12 删 key；
 *   5) 复活目标（respawn）**只在内存**，刷新就丢（parkour.js 的 respawn 是内存 Vector3）。
 *
 * 本模块给一个**单一入口**：createSaveStore({slot})，键名统一成二级命名
 * （'emotion.state' / 'inventory.counts' / 'parkour.respawn' …），
 * 全部塞进一个带版本号的 JSON：localStorage['bn_adv_save_v2:<slot>']。
 *
 * ------------------------------------------------------------------
 * 四条硬纪律（踩了会出事，别改）
 * ------------------------------------------------------------------
 * ① **迁移绝不删旧键**。旧键原样留在 localStorage 里，降级回旧版本还能读到。
 *    代价是"清档"时如果只是删新档，旧键会在下次迁移时把数据复活 —— 所以有墓碑机制（见 ③）。
 * ② **旧键只读兼容**：store.get(key) 在统一档里没有该键时，会去对应的旧键读一次
 *    （并记录 legacyHits）。这样"还没接线"的模块也能立刻吃到统一档的值。
 * ③ **墓碑（tombstone）**：reset() / remove() / import() 会把被清掉的键记进
 *    meta.removed，此后 get() 对该键**不再回落到旧键**。这样"清档"真的清干净，
 *    同时旧键本身没被删（守住 ①）。reset() 还会置 meta.migrated=true，
 *    防止"清完档下次启动又迁移一次"。
 * ④ **纯逻辑、零依赖**：不 import THREE、不碰 DOM、不直接摸 window。
 *    storage 可注入 → `node qa/save_qa.mjs` 不需要浏览器（五个 agent 并行时 CDP 端口很紧张）。
 */

export const SAVE_VERSION = 2;
export const NS = 'bn_adv_save_v2';
/** 单个档的体积上限（字符数）。超过就拒绝写入/导入，避免把 localStorage 配额打爆。 */
export const MAX_CHARS = 512 * 1024;

/** 槽位在 localStorage 里的键名 */
export const slotKey = (slot = 'default') => `${NS}:${slot}`;

/**
 * 统一键 → 旧键 的映射表。
 * 这张表是**迁移的唯一真相来源**：加一个旧键只改这里。
 * type:
 *   'json'  JSON.parse 出来的对象/数组
 *   'flag1' 旧代码里 '1' 表示 true（bn_adv_portal_unlocked 就是这样）
 * merge:
 *   'object'  对象浅合并（统一档赢，补齐旧键独有字段）
 *   'array'   数组并集去重
 *   'scalar'  统一档赢
 *   'npcTurns' 按 NPC 分组的轮次数组：每个 NPC 各自并集去重（对话记忆专用）
 * prefix:
 *   true 表示 legacy 是**前缀族**（如 bn_adv_course_* 一门课一个键），
 *   迁移时要扫存储里所有同前缀的键，而不是只读一个固定键名。
 */
export const LEGACY_KEYS = {
  'dialogue.flags': { legacy: 'bn_adv_flags', type: 'json', merge: 'object' },
  'dialogue.stats': { legacy: 'bn_adv_stats', type: 'json', merge: 'object' },
  // 对话上下文记忆：{ luxi: [turn...], aliu: [...], lingyue: [...] }
  // 按 NPC 分组 → 每个 NPC 的轮次要各自合并，不能整对象覆盖（否则丢掉另一个 NPC 的历史）
  'dialogue.memory': { legacy: 'bn_adv_dlg_memory', type: 'json', merge: 'npcTurns' },
  'emotion.state': { legacy: 'bn_adv_emotion', type: 'json', merge: 'object' },
  'inventory.counts': { legacy: 'bn_adv_inventory', type: 'json', merge: 'object' },
  'inventory.taken': { legacy: 'bn_adv_taken', type: 'json', merge: 'array' },
  'parkour.clues': { legacy: 'bn_adv_clues', type: 'json', merge: 'object' },
  'parkour.portalUnlocked': { legacy: 'bn_adv_portal_unlocked', type: 'flag1', merge: 'scalar' },
  // 跑酷课程通关进度：**前缀族**，一门课一个键（bn_adv_course_<id>），值为字符串 '1'
  // 迁移结果统一成 { <courseId>: true, ... }
  'parkour.courses': { legacy: 'bn_adv_course_', type: 'flag1', merge: 'object', prefix: true },
  'rhythm.seen': { legacy: 'bn_adv_rhythm_seen', type: 'json', merge: 'object' },
};

/** 固定键名的旧键（不含前缀族） */
export const LEGACY_KEY_NAMES = Object.values(LEGACY_KEYS).filter((d) => !d.prefix).map((d) => d.legacy);
/** 前缀族旧键（一个前缀对应一族键） */
export const LEGACY_KEY_PREFIXES = Object.values(LEGACY_KEYS).filter((d) => d.prefix).map((d) => d.legacy);

// ============================================================
// storage 适配：浏览器用 localStorage，Node/隐私模式用内存 Map
// ============================================================

/** 内存版 storage（Node 测试兜底 + 隐私模式下浏览器兜底） */
export function memoryStorage() {
  const map = new Map();
  return {
    name: 'memory',
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
    keys: () => Array.from(map.keys()),
  };
}

/** 探测可用 storage：优先真 localStorage，访问抛错（隐私模式）就退回内存 */
function resolveStorage(explicit) {
  if (explicit) return explicit;
  try {
    if (typeof localStorage !== 'undefined' && localStorage) {
      // 真探一次：某些隐私模式连读都会抛
      const probe = '__bn_adv_probe__';
      localStorage.setItem(probe, '1');
      localStorage.removeItem(probe);
      return {
        name: 'localStorage',
        getItem: (k) => localStorage.getItem(k),
        setItem: (k, v) => localStorage.setItem(k, v),
        removeItem: (k) => localStorage.removeItem(k),
        keys: () => {
          const out = [];
          for (let i = 0; i < localStorage.length; i++) out.push(localStorage.key(i));
          return out;
        },
      };
    }
  } catch (e) { /* 隐私模式 → 回退内存 */ }
  return memoryStorage();
}

const byteLen = (s) => {
  try {
    if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(s).length;
  } catch (e) { /* 忽略 */ }
  return String(s).length * 2;
};

/** 安全 JSON.parse */
function tryParse(raw) {
  try { return { ok: true, value: JSON.parse(raw) }; } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
}

const isPlainObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * 冲突合并：统一档已有值 + 旧键也有值 → 合并。
 *   object：以统一档为准，补齐旧键里有、统一档里缺的字段（记 filled）
 *   array ：并集去重（统一档顺序优先，旧键独有项追加）
 *   scalar：以统一档为准（旧键丢弃，记 kept）
 * 返回 { value, filled, kept, added }
 */
function mergeValues(current, incoming, mode) {
  if (mode === 'array') {
    const a = Array.isArray(current) ? current.slice() : [];
    const b = Array.isArray(incoming) ? incoming : [];
    const seen = new Set(a.map((x) => JSON.stringify(x)));
    let added = 0;
    for (const x of b) {
      const sig = JSON.stringify(x);
      if (seen.has(sig)) continue;
      seen.add(sig);
      a.push(x);
      added++;
    }
    return { value: a, filled: added, kept: 0, added };
  }
  if (mode === 'npcTurns') {
    // 对话记忆：{ npc: [turn, ...] }，每个 NPC 的轮次数组各自并集去重（按 at+user 签名）
    // 不能整对象覆盖 —— 否则"统一档里已有 luxi，旧键里有 aliu"时会把 aliu 整段丢掉。
    const a = isPlainObject(current) ? { ...current } : {};
    const b = isPlainObject(incoming) ? incoming : {};
    let filled = 0;
    let added = 0;
    for (const npc of Object.keys(b)) {
      const listB = Array.isArray(b[npc]) ? b[npc] : [];
      if (!Array.isArray(a[npc])) {
        a[npc] = listB.slice();
        filled++;
        added += listB.length;
        continue;
      }
      const seen = new Set(a[npc].map((t) => `${Number(t && t.at) || 0}|${String((t && t.user) || '')}`));
      let n = 0;
      for (const t of listB) {
        const sig = `${Number(t && t.at) || 0}|${String((t && t.user) || '')}`;
        if (seen.has(sig)) continue;
        seen.add(sig);
        a[npc].push(t);
        n++;
      }
      if (n) {
        // 按时间正序（对话记忆本身是时间序，合并后要保持可读）
        a[npc].sort((x, y) => (Number(x && x.at) || 0) - (Number(y && y.at) || 0));
        added += n;
      }
    }
    return { value: a, filled, kept: 0, added };
  }
  if (mode === 'object') {
    const a = isPlainObject(current) ? { ...current } : {};
    const b = isPlainObject(incoming) ? incoming : {};
    let filled = 0;
    let kept = 0;
    for (const k of Object.keys(b)) {
      if (k in a) {
        if (JSON.stringify(a[k]) === JSON.stringify(b[k])) continue;   // 一致，不算冲突
        kept++;                                                       // 冲突：统一档赢
      } else {
        a[k] = b[k];
        filled++;
      }
    }
    return { value: a, filled, kept, added: 0 };
  }
  // scalar：统一档赢
  return { value: current, filled: 0, kept: 1, added: 0 };
}

/**
 * 创建（或从 storage 加载）一个存档槽。
 *
 * @param {object} [opts]
 * @param {string} [opts.slot='default']            槽位名（多档隔离就靠它）
 * @param {object} [opts.storage]                   注入 storage（测试用；默认 localStorage→内存兜底）
 * @param {() => number} [opts.now]                 时间源（测试可注入固定值，保证可复现）
 * @param {boolean} [opts.migrateFromLegacy]        是否启动即迁移旧键；默认只有 'default' 槽才迁
 * @returns {object} store
 */
export function createSaveStore(opts = {}) {
  const slot = String(opts.slot || 'default');
  const KEY = slotKey(slot);
  const storage = resolveStorage(opts.storage);
  const now = typeof opts.now === 'function' ? opts.now : () => Date.now();
  const migrateFromLegacy = opts.migrateFromLegacy !== undefined
    ? !!opts.migrateFromLegacy
    : slot === 'default';
  // 旧键只读回落："默认槽"才允许（否则 slot 'b' 会把 default 槽的旧键当成自己的数据，多档隔离就破了）。
  // 它和"是否自动迁移"是**两个开关**：可以关掉自动迁移但仍能读到旧数据
  // （例如某个旧键迁移失败/坏 JSON 时，get 仍应回落到旧值）。
  const legacyFallbackOn = opts.legacyFallback !== undefined
    ? !!opts.legacyFallback
    : slot === 'default';

  /** 档内容（内存缓存） */
  let payload = {
    version: SAVE_VERSION,
    slot,
    createdAt: now(),
    updatedAt: now(),
    data: {},
    meta: { migrated: false, migratedAt: 0, removed: {}, legacyHits: 0, resetCount: 0, lastReport: null },
  };
  let loadError = null;
  let dirty = false;

  // ---------- 读盘 ----------
  function load() {
    const raw = storage.getItem(KEY);
    if (!raw) return { loaded: false };
    const p = tryParse(raw);
    if (!p.ok) { loadError = 'bad_json: ' + p.error; return { loaded: false }; }
    const o = p.value;
    if (!isPlainObject(o) || !isPlainObject(o.data)) { loadError = 'bad_shape'; return { loaded: false }; }
    // 版本更高的档：可能来自更新的版本，读不动就保持空档（不覆盖、不崩）
    const v = Number(o.version);
    if (Number.isFinite(v) && v > SAVE_VERSION) { loadError = 'future_version:' + v; return { loaded: false }; }
    const meta = isPlainObject(o.meta) ? o.meta : {};
    payload = {
      version: SAVE_VERSION,
      slot,
      createdAt: Number(o.createdAt) || now(),
      updatedAt: Number(o.updatedAt) || now(),
      data: { ...o.data },
      meta: {
        migrated: !!meta.migrated,
        migratedAt: Number(meta.migratedAt) || 0,
        removed: isPlainObject(meta.removed) ? { ...meta.removed } : {},
        legacyHits: Number(meta.legacyHits) || 0,
        resetCount: Number(meta.resetCount) || 0,
        // resetAt 必须读回来！否则刷新之后"清档"失效：
        // resetAt 一丢，get() 就会重新回落旧键，老的进度又活了（实测踩过）
        resetAt: Number(meta.resetAt) || 0,
        lastReport: meta.lastReport || null,
        // v1 → v2 升级留痕（v1 没有这些字段，此时补上）
        upgradedFrom: Number(o.version) < SAVE_VERSION ? Number(o.version) : (meta.upgradedFrom || null),
      },
    };
    if (Number(o.version) < SAVE_VERSION) dirty = true;
    return { loaded: true, fromVersion: Number(o.version) || 0 };
  }

  // ---------- 写盘 ----------
  function persist(force) {
    const str = JSON.stringify(payload);
    if (str.length > MAX_CHARS) {
      // 超限不写，避免配额异常；返回 false 让调用方知道没落盘
      return { ok: false, reason: 'too_large', chars: str.length, max: MAX_CHARS };
    }
    try {
      storage.setItem(KEY, str);
      dirty = false;
      return { ok: true, chars: str.length, bytes: byteLen(str) };
    } catch (e) {
      return { ok: false, reason: 'write_failed', error: String((e && e.message) || e) };
    }
  }

  const touch = () => { payload.updatedAt = now(); dirty = true; };

  // ============ 旧键迁移 ============
  /** 存储里所有 key（隐私模式/适配器不支持时返回空数组，不许抛） */
  function storageKeys() {
    try {
      if (typeof storage.keys === 'function') return storage.keys() || [];
      return [];
    } catch (e) { return []; }
  }

  /**
   * 读一个"前缀族"旧键（如 bn_adv_course_ 下的全部键）。
   * @returns {{hit:boolean, value?:object, scanned:number, hitKeys:string[]}}
   */
  function readLegacyPrefix(def) {
    const keys = storageKeys().filter((k) => typeof k === 'string' && k.startsWith(def.legacy));
    const out = {};
    const hitKeys = [];
    for (const k of keys) {
      let raw = null;
      try { raw = storage.getItem(k); } catch (e) { raw = null; }
      if (raw === null || raw === undefined || raw === '') continue;
      const shortId = k.slice(def.legacy.length);
      if (!shortId) continue;
      if (def.type === 'flag1') {
        if (raw === '1' || raw === 'true' || raw === 1) { out[shortId] = true; hitKeys.push(k); }
      } else {
        const p = tryParse(raw);
        if (p.ok) { out[shortId] = p.value; hitKeys.push(k); }
      }
    }
    return { hit: hitKeys.length > 0, value: out, scanned: keys.length, hitKeys };
  }

  /**
   * 把旧散键读进统一档。幂等：meta.migrated=true 后不再执行（除非 force）。
   * 返回逐条报告，供 QA/报告贴数字（迁了几条、合并几条、跳过几条及原因）。
   */
  function migrateLegacy(o = {}) {
    const force = !!o.force;
    if (payload.meta.migrated && !force) {
      const rep = payload.meta.lastReport || { ran: false, reason: 'already_migrated', entries: [] };
      return { ran: false, reason: 'already_migrated', entries: rep.entries || [], imported: 0, merged: 0, skipped: 0 };
    }
    const entries = [];
    let imported = 0;
    let merged = 0;
    let skipped = 0;

    for (const [key, def] of Object.entries(LEGACY_KEYS)) {
      // ---- 前缀族：扫存储里所有同前缀键（一门课一个键，不能只读第一条）----
      if (def.prefix) {
        if (payload.meta.removed && payload.meta.removed[key]) {
          entries.push({ key, legacy: def.legacy + '*', status: 'tombstoned', reason: '曾被 reset/remove 清掉，旧键不复活' });
          skipped++;
          continue;
        }
        const pr = readLegacyPrefix(def);
        if (!pr.hit) {
          entries.push({ key, legacy: def.legacy + '*', status: 'absent', scanned: pr.scanned });
          continue;
        }
        const existsP = Object.prototype.hasOwnProperty.call(payload.data, key);
        if (!existsP) {
          payload.data[key] = pr.value;
          entries.push({ key, legacy: def.legacy + '*', status: 'imported', scanned: pr.scanned, keys: pr.hitKeys });
          imported++;
        } else {
          const r = mergeValues(payload.data[key], pr.value, def.merge);
          payload.data[key] = r.value;
          entries.push({ key, legacy: def.legacy + '*', status: 'merged', scanned: pr.scanned, filled: r.filled, kept: r.kept, added: r.added });
          merged++;
        }
        continue;
      }

      const raw = (() => { try { return storage.getItem(def.legacy); } catch (e) { return null; } })();
      if (raw === null || raw === undefined || raw === '') {
        entries.push({ key, legacy: def.legacy, status: 'absent' });
        continue;
      }
      // 该键已被显式清掉（墓碑）→ 不许旧键复活
      if (payload.meta.removed && payload.meta.removed[key]) {
        entries.push({ key, legacy: def.legacy, status: 'tombstoned', reason: '曾被 reset/remove 清掉，旧键不复活' });
        skipped++;
        continue;
      }
      let value;
      if (def.type === 'flag1') {
        value = raw === '1' || raw === 'true' || raw === 1;
        if (!value) { entries.push({ key, legacy: def.legacy, status: 'skipped', reason: "值为 " + raw + "（不是 '1'）" }); skipped++; continue; }
      } else {
        const p = tryParse(raw);
        if (!p.ok) { entries.push({ key, legacy: def.legacy, status: 'skipped', reason: 'bad_json: ' + p.error }); skipped++; continue; }
        value = p.value;
        if (value === null || typeof value !== 'object') {
          entries.push({ key, legacy: def.legacy, status: 'skipped', reason: 'type=' + (value === null ? 'null' : typeof value) });
          skipped++;
          continue;
        }
      }
      const exists = Object.prototype.hasOwnProperty.call(payload.data, key);
      if (!exists) {
        payload.data[key] = value;
        entries.push({ key, legacy: def.legacy, status: 'imported' });
        imported++;
      } else {
        // 冲突合并
        const r = mergeValues(payload.data[key], value, def.merge);
        payload.data[key] = r.value;
        entries.push({
          key, legacy: def.legacy, status: 'merged',
          filled: r.filled, kept: r.kept, added: r.added,
        });
        merged++;
      }
    }

    payload.meta.migrated = true;
    payload.meta.migratedAt = now();
    const report = {
      ran: true, at: payload.meta.migratedAt,
      version: SAVE_VERSION, slot,
      total: entries.length, imported, merged, skipped,
      entries,
    };
    payload.meta.lastReport = report;
    touch();
    persist();
    return report;
  }

  // ---------- 旧键只读兼容 ----------
  /** 统一档里没有 → 去旧键读（仅当未被墓碑/未被 reset 拦住） */
  function readLegacy(key) {
    const def = LEGACY_KEYS[key];
    if (!def) return { hit: false };
    if (payload.meta.removed && payload.meta.removed[key]) return { hit: false, tombstoned: true };
    // 前缀族：把同前缀的键聚成一个对象
    if (def.prefix) {
      const pr = readLegacyPrefix(def);
      return pr.hit ? { hit: true, value: pr.value } : { hit: false };
    }
    let raw = null;
    try { raw = storage.getItem(def.legacy); } catch (e) { raw = null; }
    if (raw === null || raw === undefined || raw === '') return { hit: false };
    if (def.type === 'flag1') return { hit: true, value: raw === '1' || raw === 'true' };
    const p = tryParse(raw);
    if (!p.ok) return { hit: false, bad: true };
    return { hit: true, value: p.value };
  }

  // ============ 公开 API ============
  /** 读一个键；统一档没有就回落旧键（只读兼容），再没有就 fallback */
  function get(key, fallback = undefined) {
    if (Object.prototype.hasOwnProperty.call(payload.data, key)) return payload.data[key];
    // reset 之后整体禁止旧键回落（否则"清档"又会把老数据读回来）
    if (legacyFallbackOn && !payload.meta.resetAt) {
      const lg = readLegacy(key);
      if (lg.hit) {
        payload.meta.legacyHits = (payload.meta.legacyHits || 0) + 1;
        return lg.value;
      }
    }
    return fallback;
  }

  function has(key) {
    if (Object.prototype.hasOwnProperty.call(payload.data, key)) return true;
    if (legacyFallbackOn && !payload.meta.resetAt) return readLegacy(key).hit;
    return false;
  }

  /** 写一个键（自动清墓碑） */
  function set(key, value) {
    payload.data[key] = value;
    if (payload.meta.removed && payload.meta.removed[key]) delete payload.meta.removed[key];
    touch();
    return persist();
  }

  /** 批量写：patch({ 'a.b': 1, 'c.d': 2 }) */
  function patch(obj) {
    if (!isPlainObject(obj)) return { ok: false, reason: 'bad_patch' };
    for (const [k, v] of Object.entries(obj)) {
      payload.data[k] = v;
      if (payload.meta.removed && payload.meta.removed[k]) delete payload.meta.removed[k];
    }
    touch();
    return persist();
  }

  /** 删一个键（记墓碑：旧键不会把它复活） */
  function remove(key) {
    const existed = Object.prototype.hasOwnProperty.call(payload.data, key);
    delete payload.data[key];
    if (LEGACY_KEYS[key]) {
      payload.meta.removed = payload.meta.removed || {};
      payload.meta.removed[key] = now();
    }
    touch();
    const r = persist();
    return { ok: r.ok, existed };
  }

  /**
   * 清档：清空统一档全部数据，并禁止旧键复活。
   * 默认**不删旧键**（纪律 ①）—— 传 { legacy: true } 才会连旧键一起删。
   * @param {{legacy?:boolean, keepMeta?:boolean}} [o]
   */
  function reset(o = {}) {
    const removedLegacy = [];
    if (o.legacy) {
      for (const name of LEGACY_KEY_NAMES) {
        try { storage.removeItem(name); removedLegacy.push(name); } catch (e) { /* 忽略 */ }
      }
      // 前缀族：把同前缀的键全部删掉（否则"清档"之后课程进度还在）
      for (const prefix of LEGACY_KEY_PREFIXES) {
        for (const k of storageKeys()) {
          if (typeof k !== 'string' || !k.startsWith(prefix)) continue;
          try { storage.removeItem(k); removedLegacy.push(k); } catch (e) { /* 忽略 */ }
        }
      }
    }
    payload.data = {};
    payload.meta.removed = {};
    payload.meta.resetAt = now();
    payload.meta.resetCount = (payload.meta.resetCount || 0) + 1;
    // 置 migrated=true：下次启动不再把旧键搬回来
    payload.meta.migrated = true;
    payload.meta.migratedAt = payload.meta.migratedAt || now();
    payload.meta.lastReport = { ran: false, reason: 'reset', entries: [], total: 0, imported: 0, merged: 0, skipped: 0 };
    payload.updatedAt = now();
    const r = persist();
    return { ok: r.ok, resetCount: payload.meta.resetCount, removedLegacy };
  }

  /** 导出成 JSON 字符串（可写文件/复制给朋友） */
  function exportJSON() {
    return JSON.stringify({
      app: 'elexplorer-adventure',
      version: SAVE_VERSION,
      slot,
      exportedAt: now(),
      data: payload.data,
      meta: { migrated: payload.meta.migrated, resetCount: payload.meta.resetCount },
    });
  }

  /**
   * 导入。**坏档必须能被识别而不是崩**，所以这里一律不抛异常，返回 {ok, reason}。
   * 校验：JSON 可解析 / 版本不高于本机 / data 是对象 / 体积不超限。
   * 导入成功会置 resetAt 拦截旧键回落（导入的档是权威的）。
   */
  function importJSON(input) {
    let obj = input;
    if (typeof input === 'string') {
      const p = tryParse(input);
      if (!p.ok) return { ok: false, reason: 'not_json', detail: p.error };
      obj = p.value;
    }
    if (!isPlainObject(obj)) return { ok: false, reason: 'not_object' };
    const v = Number(obj.version);
    if (!Number.isFinite(v)) return { ok: false, reason: 'missing_version' };
    if (v > SAVE_VERSION) return { ok: false, reason: 'future_version', version: v, supported: SAVE_VERSION };
    if (v < 1) return { ok: false, reason: 'bad_version', version: v };
    if (!isPlainObject(obj.data)) return { ok: false, reason: 'bad_data', detail: 'data 必须是对象（不是数组/null）' };
    const str = JSON.stringify(obj);
    if (str.length > MAX_CHARS) return { ok: false, reason: 'too_large', chars: str.length, max: MAX_CHARS };

    // v1 → v2：v1 只有 data，没有 meta；结构兼容，补 meta 即可
    const before = Object.keys(payload.data).length;
    payload.data = { ...obj.data };
    payload.meta.removed = {};
    payload.meta.resetAt = now();         // 导入即权威，禁止旧键回落
    payload.meta.migrated = true;
    payload.meta.resetCount = (payload.meta.resetCount || 0) + 1;
    payload.meta.upgradedFrom = v < SAVE_VERSION ? v : payload.meta.upgradedFrom;
    touch();
    const r = persist();
    return {
      ok: !!r.ok, reason: r.ok ? 'imported' : r.reason,
      version: v, upgraded: v < SAVE_VERSION, entries: Object.keys(payload.data).length,
      replacedEntries: before,
    };
  }

  /** 诊断快照 */
  function state() {
    const str = JSON.stringify(payload);
    const keys = Object.keys(payload.data);
    return {
      slot,
      version: SAVE_VERSION,
      storage: storage.name,
      key: KEY,
      entries: keys.length,
      keys: keys.sort(),
      chars: str.length,
      bytes: byteLen(str),
      maxChars: MAX_CHARS,
      updatedAt: payload.updatedAt,
      createdAt: payload.createdAt,
      migrated: !!payload.meta.migrated,
      migratedAt: payload.meta.migratedAt || 0,
      migrationReport: payload.meta.lastReport,
      resetAt: payload.meta.resetAt || 0,
      resetCount: payload.meta.resetCount || 0,
      legacyFallback: legacyFallbackOn && !payload.meta.resetAt,
      legacyHits: payload.meta.legacyHits || 0,
      tombstoned: Object.keys(payload.meta.removed || {}),
      loadError,
      dirty,
    };
  }

  /** 内部只读视图（QA 断言用，别在业务里改它） */
  const raw = () => JSON.parse(JSON.stringify(payload));

  // ---------- 启动流程：读盘 → （默认槽）迁移旧键 ----------
  const loadInfo = load();
  let migration = null;
  if (migrateFromLegacy) migration = migrateLegacy();

  return {
    slot,
    key: KEY,
    storageName: storage.name,
    /**
     * 底层 storage 适配器（getItem/setItem/removeItem）。
     * 暴露它只为一件事：让 emotion.js / inventory.js 往**旧键**双写时走同一个适配器
     * —— 否则 Node 测试里没有 localStorage，双写会静默失效（实测踩过），
     * 而降级兼容正是靠这几个旧键。业务代码别用它存进度，进度一律走 set/patch。
     */
    storage,
    get,
    has,
    set,
    patch,
    remove,
    reset,
    export: exportJSON,
    import: importJSON,
    state,
    migrate: migrateLegacy,
    raw,
    loadInfo,
    migration,
    /** 时间源（测试可注入固定值） */
    now: () => now(),
    /** 写到盘上（一般不用手动调；批量 set 后想立刻落盘才用） */
    flush: () => persist(true),
  };
}

// ============================================================
// 岛内进度（四岛场景旗标）
// ============================================================
/**
 * 统一档键名。形状：{ flags: { [flagName]: true }, solved: { [islandId]: true } }
 * 只存"进度"（旗标 / 已解谜岛屿），不存坐标等临时状态。
 */
export const SAVE_SCENES_KEY = 'scenes.state';

/** 读岛内进度；缺省、坏形状、旧版本档都安全回落为空集合 */
export function loadScenesState(store) {
  const st = store || defaultStore();
  const v = st.get(SAVE_SCENES_KEY, null);
  const flags = (isPlainObject(v) && isPlainObject(v.flags)) ? { ...v.flags } : {};
  const solved = (isPlainObject(v) && isPlainObject(v.solved)) ? { ...v.solved } : {};
  return { flags, solved };
}

/** 写岛内进度（整体覆盖；调用方负责先合并） */
export function saveScenesState(store, state) {
  const st = store || defaultStore();
  const flags = (state && isPlainObject(state.flags)) ? state.flags : {};
  const solved = (state && isPlainObject(state.solved)) ? state.solved : {};
  return st.patch({ [SAVE_SCENES_KEY]: { flags, solved } });
}

// ============================================================
// 默认单例：让 emotion.js / inventory.js / 未来的 dialogue.js 共用同一个档
// ============================================================
let _default = null;

/** 取全局默认档（懒创建，只建一次） */
export function defaultStore() {
  if (!_default) _default = createSaveStore({ slot: 'default' });
  return _default;
}

/** 换一个默认档实例（QA 用；返回旧实例） */
export function setDefaultStore(store) {
  const old = _default;
  _default = store || null;
  return old;
}

// ============================================================
// 复活点（respawn）持久化 —— 修「刷新后存档点丢失」那个真 bug
// ============================================================
export const RESPAWN_KEY = 'parkour.respawn';

/**
 * 读回持久化的复活点。返回 {x,y,z,saveId,savedAt} 或 null。
 * 注意：**本文件不改 parkour.js**（它归 dev-parkour），
 * 所以这里只提供"存取 + 校验 + 应用"的三件套，接线由整合步做（片段见报告）。
 */
export function readRespawn(store) {
  const raw = store.get(RESPAWN_KEY, null);
  if (!raw || typeof raw !== 'object') return null;
  // 2026-11-17 修的真 bug（qa/save_qa.mjs 4b 用例⑤ 抓到）：
  // JSON 里 NaN/Infinity 会被 stringify 成 null，而 Number(null) === 0，
  // 于是"坏坐标"会被**静默变成看起来合法的 (0,0,0)**，静悄悄把玩家的复活点
  // 挪到出生岛中心 —— 比直接失败更糟，因为它不报错、不回落，还没人发现。
  // 所以这里必须先判类型：只接受 number 或有限数字符串，null/''/布尔一律拒绝。
  const numOf = (v) => {
    if (typeof v === 'number') return Number.isFinite(v) ? v : NaN;
    if (typeof v === 'string' && v.trim() !== '') {
      const n = Number(v);
      return Number.isFinite(n) ? n : NaN;
    }
    return NaN;      // null / undefined / '' / {} / [] / true 全部当非法
  };
  const x = numOf(raw.x);
  const y = numOf(raw.y);
  const z = numOf(raw.z);
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null;
  // saveId 必须是字符串（或 null）：数字/对象当脏数据
  const sid = raw.saveId === null || raw.saveId === undefined
    ? null
    : (typeof raw.saveId === 'string' ? raw.saveId : null);
  if (raw.saveId !== null && raw.saveId !== undefined && sid === null) return null;
  return { x, y, z, saveId: sid, savedAt: Number(raw.savedAt) || 0 };
}

/** 写入复活点（接受 {x,y,z} 或 THREE.Vector3 或 parkour.state().respawn） */
export function writeRespawn(store, point, saveId = null) {
  if (!point) return { ok: false, reason: 'no_point' };
  const x = Number(point.x);
  const y = Number(point.y);
  const z = Number(point.z);
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
    return { ok: false, reason: 'bad_point' };
  }
  const at = (store && typeof store.now === 'function') ? store.now() : Date.now();
  const rec = { x, y, z, saveId: saveId || null, savedAt: at };
  const r = store.set(RESPAWN_KEY, rec);
  return { ok: !!r.ok, rec };
}

/**
 * 把持久化的复活点灌回一个"长得像 parkour"的对象（不依赖 THREE）：
 *   applyRespawnTo(store, parkour)
 * 做法：优先走 parkour.restoreRespawn（若 parkour 侧提供了这个钩子），
 * 否则直接改它的 respawnPoint 返回值不现实，只能提示接线方用 parkour 的 setter。
 * 为了**零侵入**，这里返回数据让接线方自己塞（见报告里的 4 行片段）。
 */
export function applyRespawnTo(store, parkourLike) {
  const rec = readRespawn(store);
  if (!rec) return null;
  if (parkourLike && typeof parkourLike.restoreRespawn === 'function') {
    try { parkourLike.restoreRespawn(rec); } catch (e) { /* 忽略：接线方实现有问题也不许影响启动 */ }
  }
  return rec;
}

/**
 * 每帧对齐用的轻量桥：检测 parkour 的存档点变化 → 落到统一档。
 * 接线方只需要在每帧调一次（或在 state 变化时调），**不需要给 parkour.js 加钩子**：
 *   const bridge = createRespawnBridge({ store });
 *   // 主循环里：
 *   bridge.sync(parkour.state());
 * 它内部用 lastSaveId + 坐标做变化检测，重复调用不写盘。
 */
export function createRespawnBridge({ store = null, onSave = null } = {}) {
  const st = store || defaultStore();
  let last = null;
  return {
    /** @param {{respawn?:{x,y,z}, lastSaveId?:string}} parkourState */
    sync(parkourState) {
      if (!parkourState || !parkourState.respawn) return null;
      const r = parkourState.respawn;
      const sig = `${r.x.toFixed(2)}|${r.y.toFixed(2)}|${r.z.toFixed(2)}|${parkourState.lastSaveId || ''}`;
      if (sig === last) return null;
      last = sig;
      const prev = readRespawn(st);
      // 首次同步且盘上已有更"新"的档：不要用内存里的出生岛覆盖玩家上次的存档点
      if (!prev || prev.saveId !== (parkourState.lastSaveId || null)) {
        const w = writeRespawn(st, r, parkourState.lastSaveId || null);
        if (w.ok && typeof onSave === 'function') {
          try { onSave(w.rec); } catch (e) { /* 忽略 */ }
        }
        return w.rec;
      }
      return null;
    },
    /** 盘上已有的复活点（启动时用它覆盖 parkour 的初始值） */
    restore: () => readRespawn(st),
  };
}
