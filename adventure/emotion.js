/**
 * ============================================================
 * 情绪模型（emotion.js）—— 喜怒哀乐（可负）+ 亲密度（独立权重）
 * ============================================================
 * 设计前提（用户 2026-11-16 明确要求）：
 *   1) 情绪必须是**有符号**的：喜/怒/哀/乐 各自 -100~+100，不为 0 截断。
 *      负值有语义：喜悦 -60 = 兴致被压下去；愤怒 +70 = 正在气头上。
 *   2) **亲密度是独立维度**，不跟情绪混在一起；它只当**权重**用 ——
 *      控制"同样的行为，对亲近的人 vs 陌生的人，情绪变化幅度不同"。
 *   3) 反馈必须**符合 rule 且不是"0 激活"**：
 *      ReLU 门控在阈值处严格为 0，只有越过阈值才开始激活；全部门控为 0 时
 *      只能给"最低限度的中性反馈"，不能给热情反馈。
 *
 * 三层值不要混：
 *   - 关系值（既有）：trust / favor / tension ∈ [0,100]  —— 结局/模板台词仍在用，保持不动
 *   - 情绪（本模块）：joy / anger / sorrow / delight ∈ [-100,100] —— 可负
 *   - 亲密度（本模块）：intimacy ∈ [0,100] —— 只做权重
 *
 * 2026-11-17 存档统一（task-11）：本模块的持久化**改走 `save.js` 的统一档**
 * （键 `emotion.state`），同时对旧键 `bn_adv_emotion` **双写**，
 * 这样降级回旧版本照样读得到（旧键永不删）。
 */

import { defaultStore } from './save.js';

export const EMOTION_KEYS = ['joy', 'anger', 'sorrow', 'delight'];
export const EMOTION_LABEL = { joy: '喜', anger: '怒', sorrow: '哀', delight: '乐' };
export const EMOTION_MIN = -100;
export const EMOTION_MAX = 100;
export const INTIMACY_MIN = 0;
export const INTIMACY_MAX = 100;

/** 旧键（保留双写，仅做降级兼容；读路径以统一档为准） */
const STORAGE_KEY = 'bn_adv_emotion';
/** 统一档里的键名 */
export const SAVE_KEY = 'emotion.state';

/** 初始情绪：全 0（既不高兴也不难过），亲密度 0（陌生人） */
export function defaultEmotionState() {
  return { joy: 0, anger: 0, sorrow: 0, delight: 0, intimacy: 0 };
}

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

/**
 * ReLU 门控：值必须**超过**阈值才激活，等于阈值时严格为 0。
 * 这是"不是 0 激活"的数学落点：gate(threshold) === 0。
 * @param {number} value 情绪值（有符号）
 * @param {number} threshold 阈值（正数，比较绝对值对应的方向）
 * @param {number} cap 上限（默认 100）
 * @param {'pos'|'neg'} dir pos = value 为正向时激活；neg = value 为负向时激活
 */
export function reluGate(value, threshold, cap = 100, dir = 'pos') {
  const v = num(value);
  const t = Math.max(0, num(threshold));
  const c = Math.max(t + 1e-6, num(cap));
  const over = dir === 'pos' ? v - t : -v - t;
  if (over <= 0) return 0;
  return Math.min(1, over / (c - t));
}

/**
 * 亲密度权重：同一行为，对陌生人影响小、对亲近的人影响大。
 * intimacy 0 → 0.35 倍；50 → 1.0 倍；100 → 1.65 倍（线性，可调）。
 */
export function intimacyWeight(intimacy) {
  const i = clamp(num(intimacy), INTIMACY_MIN, INTIMACY_MAX);
  return 0.35 + (i / 100) * 1.3;
}

/**
 * 行为表：不同行为对四种情绪的**基础**增量（尚未乘亲密度权重）。
 * 正负都有意义：例如「被冷落」会 joy/ delight 减、anger 加。
 * 数值是设计参数，不是拟合结果 —— 改这里就能整体调手感。
 */
export const BEHAVIORS = {
  // ---- 玩家跳舞（按舞种风格分）----
  dance_showoff: { joy: 2, anger: 1, sorrow: -1, delight: 4 },   // 炫技（hip-hop / break）
  dance_lively: { joy: 5, anger: -1, sorrow: -2, delight: 5 },   // 活泼（latin / club）
  dance_soft: { joy: 3, anger: -2, sorrow: 1, delight: 3 },      // 柔软（soft / flowy）
  dance_jazz: { joy: 3, anger: 0, sorrow: -1, delight: 4 },      // 利落（jazz）

  // ---- 对话/互动 ----
  talk_kind: { joy: 4, anger: -6, sorrow: -2, delight: 3 },
  talk_rude: { joy: -5, anger: 8, sorrow: 0, delight: -4 },
  talk_honest: { joy: 2, anger: -3, sorrow: -1, delight: 2 },

  // ---- 音游表现 ----
  play_perfect: { joy: 4, anger: -1, sorrow: -1, delight: 6 },
  play_miss: { joy: -3, anger: 4, sorrow: 2, delight: -3 },
  play_combo: { joy: 3, anger: -1, sorrow: 0, delight: 4 },

  // ---- 世界互动 ----
  read_stele: { joy: 1, anger: 0, sorrow: 2, delight: 1 },       // 读碑会带来一点哀（碑文都挺苦）
  pickup_shard: { joy: 2, anger: 0, sorrow: 0, delight: 2 },
};

/**
 * 施加一次行为。
 * @param {object} state {joy,anger,sorrow,delight,intimacy}
 * @param {string} behaviorId BEHAVIORS 的键
 * @param {object} [opts] { scale=1, intimacyOverride }
 * @returns {{state:object, deltas:object, weight:number, behaviorId:string}}
 */
export function applyBehavior(state, behaviorId, opts = {}) {
  const src = BEHAVIORS[behaviorId];
  const base = state || defaultEmotionState();
  if (!src) {
    return { state: { ...base }, deltas: { joy: 0, anger: 0, sorrow: 0, delight: 0 }, weight: 1, behaviorId };
  }
  const intimacy = Number.isFinite(Number(opts.intimacyOverride))
    ? clamp(num(opts.intimacyOverride), INTIMACY_MIN, INTIMACY_MAX)
    : clamp(num(base.intimacy), INTIMACY_MIN, INTIMACY_MAX);
  const scale = Number.isFinite(Number(opts.scale)) ? num(opts.scale) : 1;
  const weight = intimacyWeight(intimacy) * scale;

  const next = { ...base, intimacy };
  const deltas = {};
  for (const k of EMOTION_KEYS) {
    const d = num(src[k]) * weight;
    deltas[k] = +d.toFixed(3);
    next[k] = +clamp(num(next[k]) + d, EMOTION_MIN, EMOTION_MAX).toFixed(3);
  }
  return { state: next, deltas, weight: +weight.toFixed(3), behaviorId };
}

/**
 * 亲密度自身的变化：跳舞/深入对话会提升，冷落/敷衍会下降。
 * 与情绪变化分开算（用户要求"亲密度分开"）。
 */
export function applyIntimacy(state, delta) {
  const base = state || defaultEmotionState();
  return {
    ...base,
    intimacy: +clamp(num(base.intimacy) + num(delta), INTIMACY_MIN, INTIMACY_MAX).toFixed(3),
  };
}

/** 四情绪的门控快照（诊断/审计用） */
export function emotionGates(state, thresholds = {}) {
  const s = state || defaultEmotionState();
  const t = {
    joy: 20, anger: 30, sorrow: 15, delight: 25, ...thresholds,
  };
  return {
    joy: +reluGate(s.joy, t.joy, EMOTION_MAX, 'pos').toFixed(3),
    delight: +reluGate(s.delight, t.delight, EMOTION_MAX, 'pos').toFixed(3),
    anger: +reluGate(s.anger, t.anger, EMOTION_MAX, 'pos').toFixed(3),
    sorrow: +reluGate(s.sorrow, t.sorrow, EMOTION_MAX, 'pos').toFixed(3),
    // 反向激活：喜悦被压到负值（扫兴）也算一种可辨状态
    gloom: +reluGate(s.joy, 15, EMOTION_MAX, 'neg').toFixed(3),
  };
}

/** 是否有任何门控被激活（= 反馈不是"0 激活"的必要条件） */
export function anyGateActive(gates) {
  const g = gates || {};
  return Object.values(g).some((v) => num(v) > 0);
}

/** 主导情绪（用于选择反馈气质） */
export function dominantEmotion(state) {
  const s = state || defaultEmotionState();
  let best = null;
  for (const k of EMOTION_KEYS) {
    const v = num(s[k]);
    if (best === null || Math.abs(v) > Math.abs(s[best])) best = k;
  }
  return { key: best, value: num(s[best]), label: EMOTION_LABEL[best] || best };
}

// ---------- 持久化（统一走 save.js；旧键双写做降级兼容） ----------
/** 把任意来源的对象夹成合法情绪状态（坏数据不许把游戏搞崩） */
function sanitize(o) {
  const s = defaultEmotionState();
  if (!o || typeof o !== 'object') return s;
  for (const k of EMOTION_KEYS) s[k] = +clamp(num(o[k]), EMOTION_MIN, EMOTION_MAX).toFixed(3);
  s.intimacy = +clamp(num(o.intimacy), INTIMACY_MIN, INTIMACY_MAX).toFixed(3);
  return s;
}

/** 旧键双写：走存档的 storage 适配器（Node 里没有 localStorage 也能工作，便于测试） */
function dualWriteLegacy(json) {
  try {
    const st = defaultStore();
    const s = st && st.storage;
    if (s && typeof s.setItem === 'function') s.setItem(STORAGE_KEY, json);
    else localStorage.setItem(STORAGE_KEY, json);
  } catch (e) { /* 配额/隐私模式：不许影响玩法 */ }
}

function dualRemoveLegacy() {
  try {
    const st = defaultStore();
    const s = st && st.storage;
    if (s && typeof s.removeItem === 'function') s.removeItem(STORAGE_KEY);
    else localStorage.removeItem(STORAGE_KEY);
  } catch (e) { /* 忽略 */ }
}

export function saveEmotion(state) {
  const clean = sanitize(state);
  try {
    defaultStore().set(SAVE_KEY, clean);        // 权威：统一档
  } catch (e) { /* 配额/隐私模式 */ }
  dualWriteLegacy(JSON.stringify(clean));       // 兼容：旧键双写（降级可读，永不删）
  return state;
}

export function loadEmotion() {
  try {
    // 统一档优先；档里没有时 save.js 会自动回落旧键（只读兼容），清档后则不回落
    const fromStore = defaultStore().get(SAVE_KEY, null);
    if (fromStore) return sanitize(fromStore);
  } catch (e) { /* 忽略 */ }
  // 兜底：老路径（例如 save.js 崩了）
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaultEmotionState();
    return sanitize(JSON.parse(raw));
  } catch (e) {
    return defaultEmotionState();
  }
}

export function resetEmotion() {
  try {
    // remove 会在统一档里留墓碑 → 旧键不会再被读回来（"清干净"）
    defaultStore().remove(SAVE_KEY);
    // 契约 2：按角色数据也一并清掉（新字段；旧存档没有它，清了不影响兼容）
    defaultStore().remove(GIRL_EMOTION_SAVE_KEY);
  } catch (e) { /* 忽略 */ }
  dualRemoveLegacy();
  return defaultEmotionState();
}

// ============================================================
// 契约 2：三少女独立情绪 + 共鸣度（纯新增，既有导出签名/语义一律不变）
// ============================================================
// 数据放在统一档的新键 `emotion.girls`（无旧键映射 → 旧存档读不到即为空），
// 结构 { luxi:{joy,anger,sorrow,delight,intimacy,resonance}, aliu:{...}, lingyue:{...} }。
// 三个角色各自一层，互不干扰；某角色没有记录时 getGirlEmotion 回落到全局 loadEmotion 的值。

/** 按角色 API 接受的角色 id（与 NPC / 结局里的 id 一致） */
export const GIRL_IDS = ['luxi', 'aliu', 'lingyue'];
/** 统一档里的新键：三角色独立情绪 + 共鸣度 */
export const GIRL_EMOTION_SAVE_KEY = 'emotion.girls';
export const RESONANCE_MIN = 0;
export const RESONANCE_MAX = 100;

/**
 * 每个行为对共鸣度的增量（正数结缘、负数伤缘）；未列出的行为默认 +1。
 * 数值是设计参数：打歌完美 +5、连击 +4、跳舞 +3~4、冷落 -2。
 */
const RESONANCE_GAIN = {
  dance_showoff: 3, dance_lively: 4, dance_soft: 4, dance_jazz: 3,
  talk_kind: 4, talk_rude: -2, talk_honest: 3,
  play_perfect: 5, play_miss: -2, play_combo: 4,
  read_stele: 1, pickup_shard: 1,
};

function normalizeGirl(girl) {
  const g = String(girl == null ? '' : girl).trim().toLowerCase();
  return GIRL_IDS.includes(g) ? g : null;
}

function defaultGirlState() {
  return { ...defaultEmotionState(), resonance: 0 };
}

/** 坏数据不许把游戏搞崩：三角色各字段各自钳制，缺字段补默认值 */
function sanitizeGirlState(o) {
  const s = defaultGirlState();
  if (!o || typeof o !== 'object' || Array.isArray(o)) return s;
  for (const k of EMOTION_KEYS) s[k] = +clamp(num(o[k]), EMOTION_MIN, EMOTION_MAX).toFixed(3);
  s.intimacy = +clamp(num(o.intimacy), INTIMACY_MIN, INTIMACY_MAX).toFixed(3);
  s.resonance = +clamp(num(o.resonance), RESONANCE_MIN, RESONANCE_MAX).toFixed(3);
  return s;
}

/** 读三份独立状态，同时返回原始 seeded（用来判断"某角色是否已有记录"） */
function loadGirlStates() {
  let raw = null;
  try { raw = defaultStore().get(GIRL_EMOTION_SAVE_KEY, null); } catch (e) { raw = null; }
  const seeded = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const states = {};
  for (const g of GIRL_IDS) {
    states[g] = Object.prototype.hasOwnProperty.call(seeded, g)
      ? sanitizeGirlState(seeded[g])
      : defaultGirlState();
  }
  return { states, seeded };
}

function hasGirlRecord(seeded, g) {
  return !!(seeded && Object.prototype.hasOwnProperty.call(seeded, g));
}

/** 写回独立状态（先各自 sanitize，再整包写；写失败不影响玩法）。
 *  只写 states 里实际给出的键：没有记录的少女绝不能被补成零写进档里，
 *  否则会破坏"无记录 → 回落全局情绪"的契约（emotionOf / 243 行注释）。 */
function saveGirlStates(states) {
  const clean = {};
  for (const g of GIRL_IDS) {
    if (Object.prototype.hasOwnProperty.call(states, g)) clean[g] = sanitizeGirlState(states[g]);
  }
  try { defaultStore().set(GIRL_EMOTION_SAVE_KEY, clean); } catch (e) { /* 忽略 */ }
  return clean;
}

/** 有记录读记录，没记录回落到全局值（契约 2 的"缺省回落"） */
function emotionOf(g, states, seeded) {
  if (hasGirlRecord(seeded, g)) {
    const s = states[g];
    return { joy: s.joy, anger: s.anger, sorrow: s.sorrow, delight: s.delight, intimacy: s.intimacy };
  }
  const global = loadEmotion();
  return { joy: global.joy, anger: global.anger, sorrow: global.sorrow, delight: global.delight, intimacy: global.intimacy };
}

/**
 * 取某个少女的独立情绪（不含 resonance，形状与全局 loadEmotion 一致，便于复用现有逻辑）。
 * girl 非法 / 无记录 → 回落全局值。
 */
export function getGirlEmotion(girl) {
  const g = normalizeGirl(girl);
  if (!g) return defaultEmotionState();
  const { states, seeded } = loadGirlStates();
  return emotionOf(g, states, seeded);
}

/**
 * 给某个少女施加一次行为，并累加她的共鸣度；其它两人的状态完全不动。
 * 复用 applyBehavior 的情绪/亲密度权重逻辑（不改既有函数），只额外维护 resonance。
 * @param {'luxi'|'aliu'|'lingyue'} girl
 * @param {string} behaviorId BEHAVIORS 的键
 * @param {object} [opts] 同 applyBehavior，另可传 { resonanceDelta } 覆盖共鸣增量
 * @returns {{state:object, deltas:object, weight:number, behaviorId:string, girl:string, resonance:number, gain:number}}
 */
export function applyGirlBehavior(girl, behaviorId, opts = {}) {
  const g = normalizeGirl(girl);
  if (!g) {
    return {
      state: defaultGirlState(),
      deltas: { joy: 0, anger: 0, sorrow: 0, delight: 0 },
      weight: 1, behaviorId, girl: String(girl), resonance: 0, gain: 0,
    };
  }
  const { states, seeded } = loadGirlStates();
  // 首次为该角色写入：拿当前全局情绪当种子，之后各自演化、互不干扰
  if (!hasGirlRecord(seeded, g)) states[g] = { ...emotionOf(g, states, seeded), resonance: 0 };

  const applied = applyBehavior(states[g], behaviorId, opts);
  const scale = Number.isFinite(Number(opts.scale)) ? num(opts.scale) : 1;
  const baseGain = opts.resonanceDelta !== undefined
    ? num(opts.resonanceDelta)
    : (Object.prototype.hasOwnProperty.call(RESONANCE_GAIN, behaviorId) ? RESONANCE_GAIN[behaviorId] : 1);
  const gain = +(baseGain * scale).toFixed(3);
  const resonance = +clamp(num(applied.state.resonance) + gain, RESONANCE_MIN, RESONANCE_MAX).toFixed(3);
  const next = { ...applied.state, resonance };
  states[g] = next;
  // 只持久化「已有记录的少女 + 本次更新的这位」：loadGirlStates 会给无记录者
  // 填 defaultGirlState，但那只是读侧的临时值，写进档就等于把她们钉死在全 0，
  // 破坏"无记录 → 回落全局"的契约（2026-11 审计确认的真 bug）。
  const toSave = {};
  for (const id of GIRL_IDS) {
    if (id === g || hasGirlRecord(seeded, id)) toSave[id] = states[id];
  }
  saveGirlStates(toSave);
  return {
    state: next, deltas: applied.deltas, weight: applied.weight,
    behaviorId, girl: g, resonance, gain,
  };
}

/** 取某个少女的共鸣度（0~100）；没有记录时默认 0 */
export function getResonance(girl) {
  const g = normalizeGirl(girl);
  if (!g) return 0;
  const { states } = loadGirlStates();
  return states[g].resonance;
}

/** 一次性取三人共鸣度，形如 {luxi,aliu,lingyue}，供 evaluateEnding 的 stats.resonance 使用 */
export function getAllResonance() {
  const { states } = loadGirlStates();
  const out = {};
  for (const g of GIRL_IDS) out[g] = states[g].resonance;
  return out;
}
