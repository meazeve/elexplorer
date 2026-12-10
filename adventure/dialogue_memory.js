/**
 * ============================================================
 * 冒险模式 —— 对话上下文记忆（每个 NPC 最近 N 轮）
 * ============================================================
 * 为什么要单独一个模块：
 *   dialogue.js 已经 700+ 行，而记忆这块是纯数据逻辑（存取 / 裁剪 / 摘要 / 统计），
 *   拆出来可以单独测、也让 prompt 拼装处只依赖一个 memoryDigest()。
 *
 * 持久化键：localStorage['bn_adv_dlg_memory']
 *   结构：{ luxi: [turn...], aliu: [...], lingyue: [...] }
 *   按 NPC 维度隔离 —— 律析那边聊过的东西不会污染聆月的上下文。
 *
 * turn = {
 *   at:number,          // 时间戳（ms）
 *   user:string,        // 玩家原话（截断到 60 字）
 *   reply:string,       // 她的回答（截断到 110 字；真 AI 到达后会用 AI 文本覆盖）
 *   source:'ai'|'local',// 这条回答是真 AI 还是本地兜底
 *   mainline:boolean,   // 是否命中主线锚点（后置校验结果）
 *   side:boolean,       // 是否给了支线线索
 *   degraded:boolean,   // 这一轮是否降级作答
 * }
 *
 * 设计取舍：
 *   · 存"轮"不存全量聊天记录 —— 目的只是让下一轮 prompt 有上下文，
 *     不是做聊天历史 UI；60/110 字截断足够表达"她刚才说了什么"。
 *   · 每 NPC 上限 6 轮（MAX_TURNS），进 prompt 只取最近 4 轮（PROMPT_TURNS），
 *     存储比 prompt 宽一档，方便以后做"回顾"类 UI 而不用改存储。
 *   · 所有 localStorage 访问都包 try/catch：隐私模式 / 配额满时游戏照常能玩。
 */

import { defaultStore } from './save.js';

export const MEMORY_KEY = 'bn_adv_dlg_memory';
// 轮数上限：2026-11-17 曾试过 6→3 / 4→2 想压 prompt token，实测只省 54 token
// （357→303），因为 prompt 固定部分（人设+锚点+JSON 说明）本就 ≈250 token，记忆只占 ~100。
// 那 54 token 换不来连贯性损失，于是回退成下面这组值（详见 dialogue.js 顶部的实测注释）。
export const MAX_TURNS = 6;      // 每 NPC 保留的轮数上限
export const PROMPT_TURNS = 3;   // 参与 prompt 的最近轮数（3 轮足够覆盖"刚才聊了什么"）

// ============================================================
// 存储层：统一档（save.js）为权威，旧 localStorage 键保留兼容
// ============================================================
// 为什么要接 save.js（task-8 第 7 项）：
//   原来这里直接读写 localStorage['bn_adv_dlg_memory']，而 save.js 那边做了一套
//   统一存档（含版本号、迁移、按 NPC 并集去重、按 at 正序重排）。
//   迁移侧早就做完、旧键也已纳入 LEGACY_KEYS —— 但**写入还走老路**，
//   结果就是"双写但不统一"：审计说已迁移，实际权威数据在旧键里。
//   现在：读走统一档（统一档没有会自动回落旧键，见 save.js get 的 legacyFallbackOn）；
//         **双写**：统一档（权威）+ 旧键（降级回旧版本仍能读）。
//   旧键**永不删除** —— 降级回旧版本也必须能读到记忆，否则玩家翻回去就"失忆"了。
//
// 注意：save.js 的 storage 键名是 'dialogue.memory'（在 LEGACY_KEYS 里映射到
// bn_adv_dlg_memory，type=json、merge=npcTurns）。对外仍暴露 MEMORY_KEY =
// 'bn_adv_dlg_memory'，保持既有调用方/QA 的契约不变。
const SAVE_KEY = 'dialogue.memory';

/** 懒取统一档：save.js 的 defaultStore() 是懒创建的单例，这里缓存一次 */
let _storeCache;
function saveStore() {
  if (_storeCache !== undefined) return _storeCache;
  try {
    _storeCache = defaultStore() || null;
  } catch (_) {
    _storeCache = null;
  }
  return _storeCache;
}

const USER_MAX = 60;
const REPLY_MAX = 110;
const NPC_IDS = ['luxi', 'aliu', 'lingyue'];

function store() {
  try {
    if (typeof localStorage === 'undefined' || !localStorage) return null;
    return localStorage;
  } catch (_) {
    return null;   // 某些隐私模式下连访问 localStorage 都会抛
  }
}

function clip(s, n) {
  return String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, n);
}

/** 场景快照随回合保存；旧档缺失时保持为空。 */
export function normalizeEnvironment(env = {}) {
  const e = env && typeof env === 'object' ? env : {};
  return {
    island: clip(e.island, 40), stage: clip(e.stage, 80), scriptId: clip(e.scriptId, 80),
    flags: Array.isArray(e.flags) ? e.flags.slice(-24).map((x) => clip(x, 80)) : [],
  };
}

function normalizeTurn(t) {
  return {
    at: Number(t.at) || 0,
    user: clip(t.user, USER_MAX),
    reply: clip(t.reply, REPLY_MAX),
    source: t.source === 'ai' ? 'ai' : 'local',
    mainline: !!t.mainline,
    side: !!t.side,
    degraded: !!t.degraded,
    // ---- task-19 新增：让"记忆"不只存原话，还存**这句话想干什么** ----
    // 全为可选字段；旧存档（没有这些键）读取时给安全默认值，不报错、不丢记忆。
    intent: typeof t.intent === 'string' ? t.intent : '',
    emotion: typeof t.emotion === 'string' ? t.emotion : '',
    entities: Array.isArray(t.entities) ? t.entities.slice(0, 3).map((x) => clip(x, 24)) : [],
    topicId: typeof t.topicId === 'string' ? clip(t.topicId, 40) : '',
    turnId: clip(t.turnId, 100),
    environment: normalizeEnvironment(t.environment),
    upgraded: !!t.upgraded,
  };
}

function emptyAll() {
  const o = {};
  for (const k of NPC_IDS) o[k] = [];
  return o;
}

/**
 * 读全部记忆（永远返回对象，不会抛）。
 * 优先读统一档（save.js 的 'dialogue.memory'）：统一档里没有时会**自动回落旧键**
 * bn_adv_dlg_memory（见 save.js 的 get()：legacyFallbackOn + legacyHits），
 * 所以"旧档玩家升级后不丢记忆"是存储层保证的，这里不用自己判断。
 */
export function readAll() {
  let raw = null;
  const st = saveStore();
  if (st) {
    try { raw = st.get(SAVE_KEY, null); } catch (_) { raw = null; }
  }
  if (!raw) {
    // 统一档不可用（save.js 加载失败/被换掉）→ 退回直接读旧键，保证游戏能玩
    const s = store();
    if (!s) return emptyAll();
    try { raw = JSON.parse(s.getItem(MEMORY_KEY) || 'null'); } catch (_) { raw = null; }
  }
  const out = emptyAll();
  if (raw && typeof raw === 'object') {
    for (const k of Object.keys(raw)) {
      if (!Array.isArray(raw[k])) continue;
      out[k] = raw[k].filter((t) => t && typeof t === 'object')
        .slice(-MAX_TURNS)
        .map(normalizeTurn);
    }
  }
  return out;
}

/**
 * 写回全部记忆（失败静默：不因为存储写不进就打断对话）。
 * **双写**：统一档（权威） + 旧键（降级回旧版本仍能读）。
 * 旧键永不删除 —— 这是硬要求：玩家若回退到旧版本，记忆不能凭空消失。
 */
export function writeAll(all) {
  const payload = all || emptyAll();
  let ok = false;
  const st = saveStore();
  if (st) {
    try { st.set(SAVE_KEY, payload); ok = true; } catch (_) { /* 统一档失败不阻断旧键 */ }
  }
  const s = store();
  if (s) {
    try {
      s.setItem(MEMORY_KEY, JSON.stringify(payload));   // 旧键同步写，绝不删
      ok = true;
    } catch (_) { /* 配额满等：忽略 */ }
  }
  return ok;
}

/** 取某 NPC 的轮次（按时间正序） */
export function getTurns(npc, all) {
  const a = all || readAll();
  return (a[npc] || []).slice();
}

/**
 * 记一轮对话。
 * @returns {{npc:string, turns:number, total:number}}
 */
export function rememberTurn(npc, turn) {
  const all = readAll();
  const key = npc || 'unknown';
  const list = all[key] || (all[key] = []);
  const next = normalizeTurn(turn || {});
  const existing = next.turnId ? list.findIndex((t) => t.turnId === next.turnId) : -1;
  if (existing >= 0) {
    // 同一回合的迟到 AI 只升级原记录，不挤掉新回合，也不伪装成刚聊过。
    list[existing] = { ...next, at: list[existing].at };
  } else if (!(next.upgraded && next.turnId)) {
    list.push(next);
  }
  while (list.length > MAX_TURNS) list.shift();
  writeAll(all);
  return { npc: key, turns: list.length, total: totalTurns(all) };
}

export function totalTurns(all) {
  const a = all || readAll();
  return Object.keys(a).reduce((n, k) => n + ((a[k] || []).length), 0);
}

/**
 * 生成给 prompt 用的上下文摘要（最近 limit 轮）。
 * 没有任何历史时返回空串 —— 调用方据此说"这是第一次深聊"。
 *
 * task-19：在原有"玩家/她"原话之外，**多带一个意图标签**（若有），
 * 让模型知道"上一次她是在安慰 / 在问路"，从而能延续或换个角度；
 * 没有 intent 的旧存档输出与旧版**逐字一致**（向后兼容）。
 */
export function memoryDigest(npc, opts = {}) {
  const limit = Math.max(1, Math.min(MAX_TURNS, opts.limit || PROMPT_TURNS));
  const turns = getTurns(npc).slice(-limit);
  if (!turns.length) return '';
  return turns.map((t, i) => {
    const tag = t.mainline ? '（已拉回主线）' : '';
    const who = t.source === 'ai' ? '她' : '她(代答)';
    const it = t.intent && INTENT_LABEL[t.intent] ? ' [' + INTENT_LABEL[t.intent] + ']' : '';
    const em = t.emotion && EMOTION_LABEL[t.emotion] ? '·' + EMOTION_LABEL[t.emotion] : '';
    const env = t.environment;
    const where = env && (env.island || env.stage) ? ` [场景:${env.island || ''}/${env.stage || ''}]` : '';
    return `${i + 1}. 玩家：${t.user || '（沉默）'}${it}${em}${where} → ${who}：${t.reply || '（没说完）'}${tag}`;
  }).join('\n');
}

/** 意图/情绪的中文短标签（只用于 prompt 可读性，不参与生成决策） */
const INTENT_LABEL = {
  ask: '问路/求助', share: '倾诉/分享', probe_past: '追问过去', comfort: '求安慰',
  joke: '玩笑', greet: '寒暄', refuse: '拒绝', silent: '沉默', unknown: '',
};
const EMOTION_LABEL = {
  tired: '累', afraid: '怕', sad: '难过', happy: '高兴', calm: '平静', angry: '气',
};

/**
 * 给生成核心用的「近期回合」投影（task-19 新增）。
 * 与 memoryDigest 的区别：这是**结构化**的，供 buildContextFrame 用。
 */
export function episodesFor(npc, limit = PROMPT_TURNS) {
  return getTurns(npc).slice(-Math.max(1, limit)).map((t) => ({
    user: t.user, reply: t.reply, intent: t.intent, emotion: t.emotion,
    entities: t.entities || [], topicId: t.topicId || '', at: t.at, environment: t.environment,
  }));
}

/** 已经聊过的话题集合（用于"这个话题聊过了就换个角度"） */
export function topicsSeen(npc) {
  const set = [];
  for (const t of getTurns(npc)) {
    if (t.topicId && !set.includes(t.topicId)) set.push(t.topicId);
  }
  return set;
}

/**
 * 记忆概况（给 state() / QA 看的，也是"持久化键名"的证据）。
 * key 保留旧键名（既有 QA 与调用方契约不变）；另给 saveKey 说明统一档位置。
 */
export function memoryStats() {
  const all = readAll();
  const perNpc = {};
  let total = 0;
  for (const k of Object.keys(all)) {
    perNpc[k] = (all[k] || []).length;
    total += perNpc[k];
  }
  return {
    key: MEMORY_KEY, saveKey: SAVE_KEY, store: saveStore() ? 'save.js' : 'localStorage',
    maxTurns: MAX_TURNS, promptTurns: PROMPT_TURNS, total, perNpc,
  };
}

/** 清空记忆（不传 npc 就全清） */
export function clearMemory(npc) {
  const all = readAll();
  if (npc) all[npc] = [];
  else for (const k of Object.keys(all)) all[k] = [];
  writeAll(all);
  return memoryStats();
}
