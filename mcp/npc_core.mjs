/**
 * ============================================================
 * 《Elexplorer》NPC MCP —— 核心逻辑（纯函数 + 可注入 I/O）
 * ============================================================
 * 这是 NPC MCP 接口集的"大脑"，与协议层 server.mjs 分开，便于纯逻辑 QA。
 *
 * 三条设计约束（动它之前先读）：
 *   1) 世界观唯一真相源 = ../story_bible.js（只读 import，绝不复制人设）。
 *      这样 NPC 在 MCP 里说的话与游戏内 dialogue.js / npc_brain.js 同源，零漂移。
 *   2) 角色化 prompt / 后置校验忠实移植自 adventure/dialogue.js 的 buildMessages /
 *      validateReply（那两处是模块私有、且 createDialogue 绑 DOM，无法直接 import）。
 *      移植只搬"逻辑"，世界观/角色卡/语气/剧透闸门仍从 story_bible.js 取。
 *   3) 密钥绝不进源码：元宝搜索 key 只从工作区内 mcp/.env（YB_API_KEY，已 .gitignore）
 *      或进程环境读；LLM key 由 serve.py 的 llm.config.json 管理，本模块只调 HTTP。
 *      也不去刮全局 Qoder settings.json 里的凭据（越界）。
 *
 * 离线可用：serve.py 不在 → 本地模板兜底；搜索未配置 → 优雅降级，NPC 照样作答。
 */

import {
  WORLD_BRIEF, CHAR_CARDS, toneLine, SPOILER_GUARD,
} from '../story_bible.js';
// task-19：动态回答核心（零 DOM / 零存储，与浏览器侧 adventure/dialogue.js 共用同一份）
import {
  classifyIntent, buildContextFrame, composeLocalReply, localReplyFor,
  cluesForPrompt, capToSentences as coreCapSentences, MAX_SENTENCES as CORE_MAX_SENTENCES,
} from '../adventure/npc_reply_core.js';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn as nodeSpawn } from 'node:child_process';

const HERE = dirname(fileURLToPath(import.meta.url));

// ---------- 可注入 I/O（QA 用假 fetch/spawn/状态目录替换） ----------
let _spawnImpl = nodeSpawn;
export function _setSpawn(fn) { _spawnImpl = fn || nodeSpawn; }
function stateDir() {
  return process.env.ELEX_MCP_STATE_DIR || join(HERE, 'state');
}

// ============================================================
// 角色 / 关系 / 记忆
// ============================================================
const NPC_IDS = ['luxi', 'aliu', 'lingyue'];
const NAME_TO_ID = { 律析: 'luxi', 阿琉: 'aliu', 聆月: 'lingyue' };

export function normalizeNpc(npc) {
  const s = String(npc == null ? '' : npc).trim();
  if (NPC_IDS.includes(s)) return s;
  if (NAME_TO_ID[s]) return NAME_TO_ID[s];
  const lower = s.toLowerCase();
  if (NPC_IDS.includes(lower)) return lower;
  return null;
}

function termOf(npc, c) {
  const byNpc = { luxi: '小读者', aliu: '搭档', lingyue: '旅人' };
  return (c && c.term) || byNpc[npc] || '朋友';
}

export const MAX_TURNS = 6;      // 与 adventure/dialogue_memory.js 同口径
export const PROMPT_TURNS = 3;
const USER_MAX = 60;
const REPLY_MAX = 110;

function clip(s, n) {
  return String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, n);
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
  };
}
function emptyAll() { const o = {}; for (const k of NPC_IDS) o[k] = []; return o; }

function readJson(file, dflt) {
  try { return JSON.parse(readFileSync(file, 'utf-8')); } catch (_) { return dflt; }
}
function writeJson(file, obj) {
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(obj, null, 2), 'utf-8');
    return true;
  } catch (_) { return false; }
}
function memFile() { return join(stateDir(), 'npc_memory.json'); }
function statsFile() { return join(stateDir(), 'npc_stats.json'); }

export function readMemory() {
  const raw = readJson(memFile(), null);
  const out = emptyAll();
  if (raw && typeof raw === 'object') {
    for (const k of Object.keys(raw)) {
      if (!Array.isArray(raw[k])) continue;
      out[k] = raw[k].filter((t) => t && typeof t === 'object').slice(-MAX_TURNS).map(normalizeTurn);
    }
  }
  return out;
}
export function writeMemory(all) { return writeJson(memFile(), all || emptyAll()); }
export function getTurns(npc, all) { const a = all || readMemory(); return (a[npc] || []).slice(); }

export function rememberTurn(npc, turn) {
  const all = readMemory();
  const key = npc || 'unknown';
  const list = all[key] || (all[key] = []);
  list.push(normalizeTurn(turn || {}));
  while (list.length > MAX_TURNS) list.shift();
  writeMemory(all);
  return { npc: key, turns: list.length };
}

/** 上下文摘要（移植 dialogue_memory.js memoryDigest，格式逐字一致） */
export function memoryDigest(npc, opts = {}) {
  const limit = Math.max(1, Math.min(MAX_TURNS, opts.limit || PROMPT_TURNS));
  const turns = getTurns(npc).slice(-limit);
  if (!turns.length) return '';
  return turns.map((t, i) => {
    const tag = t.mainline ? '（已拉回主线）' : '';
    const who = t.source === 'ai' ? '她' : '她(代答)';
    return `${i + 1}. 玩家：${t.user || '（沉默）'} → ${who}：${t.reply || '（没说完）'}${tag}`;
  }).join('\n');
}

export function memoryStats() {
  const all = readMemory();
  const perNpc = {}; let total = 0;
  for (const k of Object.keys(all)) { perNpc[k] = (all[k] || []).length; total += perNpc[k]; }
  return { maxTurns: MAX_TURNS, promptTurns: PROMPT_TURNS, total, perNpc, store: 'mcp/state/npc_memory.json' };
}
export function clearMemory(npc) {
  const all = readMemory();
  if (npc) all[npc] = []; else for (const k of Object.keys(all)) all[k] = [];
  writeMemory(all);
  return memoryStats();
}

// ---------- 关系值（驱动 toneLine，让"数值驱动性格反差"落到台词） ----------
function emptyStats() {
  const o = {}; for (const k of NPC_IDS) o[k] = { trust: 0, favor: 0, combo: 0 }; return o;
}
export function readStats(npc) {
  const all = readJson(statsFile(), null) || emptyStats();
  const s = (npc && all[npc]) || { trust: 0, favor: 0, combo: 0 };
  return { trust: Number(s.trust) || 0, favor: Number(s.favor) || 0, combo: Number(s.combo) || 0 };
}
export function setRelation(npc, patch = {}) {
  const all = readJson(statsFile(), null) || emptyStats();
  const cur = all[npc] || { trust: 0, favor: 0, combo: 0 };
  const next = {
    trust: clampNum(patch.trust != null ? patch.trust : cur.trust, 0, 100),
    favor: clampNum(patch.favor != null ? patch.favor : cur.favor, 0, 100),
    combo: clampNum(patch.combo != null ? patch.combo : cur.combo, 0, 999),
  };
  all[npc] = next;
  writeJson(statsFile(), all);
  return relationOf(npc, next);
}
function clampNum(v, lo, hi) { const n = Number(v); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : lo; }
export function relationOf(npc, stats) {
  const st = stats || readStats(npc);
  const tension = Math.max(0, Math.min(100, 100 - (Number(st.favor) || 0) * 0.6 - (Number(st.combo) || 0) * 1.2));
  return { trust: st.trust, favor: st.favor, combo: st.combo, tension, tone: toneLine({ trust: st.trust, favor: st.favor, tension }) };
}

// ============================================================
// 角色化 prompt（忠实移植 adventure/dialogue.js buildMessages）
// 世界观/角色卡/语气/剧透闸门取自 story_bible.js（唯一真相源）。
// grounding 存在时追加"外界回声"用法（把搜索结果当岛上残响，绝不破第四面墙）。
// ============================================================
export function buildMessages(npc, userText, ctx = {}) {
  const c = CHAR_CARDS[npc];
  const term = termOf(npc, c);
  const roleText = c
    ? (c.name + '：' + c.card + ' 说话方式：' + c.voice + ' 称玩家「' + c.term + '」。')
    : '一位神秘歌者';
  const line = String(userText || '').trim().slice(0, 200);
  const digest = String(ctx.digest || '');
  const st = ctx.stats || readStats(npc);
  const tension = Math.max(0, Math.min(100, 100 - (Number(st.favor) || 0) * 0.6 - (Number(st.combo) || 0) * 1.2));
  const grounding = ctx.grounding ? String(ctx.grounding).trim() : '';
  const sys = [
    '你在扮演游戏《Elexplorer（电子探索）》里的角色：' + roleText,
    '世界背景：' + WORLD_BRIEF,
    '此刻你们的关系：' + toneLine({ trust: st.trust, favor: st.favor, tension }),
    '玩家刚对你说了一句话。你是在认真听他说话的伙伴，回答要让他觉得「她听进去了」：',
    '1) 认真回应玩家这句话的具体内容——针对他提到的情绪、问题或想法给出你的看法或感受，',
    '   要贴合他说的细节，别用「嗯」「我懂」这类空话敷衍，也别照抄他的原话；',
    '2) 把旅途近况自然地织进回应里——顺口提到「乐符碎片」「石碑」「乐台」或「歌者」这个词，',
    '   像随口提起身边的事，不要另起一句、更不要生硬罗列；玩家在聊别的，就先好好陪他聊完那一点，',
    '   让主线线索融在你对他说的话里；',
    '3) 全程符合角色语气，**最多 3 个句号级停顿**（把「。！？…」各算一次停顿），' +
      '超过就是违规——宁可少说也别堆；70 字以内。' +
      '（反例·违规：「嘿搭档！风在打拍子呢！你听！我跟你讲可多了！」= 4 个停顿，太长；' +
      '正例：「嘿搭档，风在打拍子呢，你听听。」= 1 个停顿。）',
    '4) 【称呼·强制】回答里**至少出现一次**你对对方的称呼（' + term + '）——把它自然地放进句子里，别漏；' +
      '**称呼放在句中或句尾也可以，不必每句都以称呼开头**，位置随语气自然变化；' +
      '（正例·聆月：「风把那段静默吹成了缺口，旅人。」／律析：「先把这一页还完，小读者。」／阿琉：「风在打拍子呢，搭档！」——称呼都不在句首）',
    '5) 【开头多样】开头随情绪/内容变化，**不要每句都用同一个口癖或同一个词起头**；' +
      '口癖（如律析的「啧」）只在情绪到位时偶尔用，不是每句的开场词；连着几轮对话时，刻意换不同的起头方式（先接话、先描景、先给态度都可以）。',
  ];
  if (grounding) {
    sys.push(
      '6) 【外界回声】下面「外界回声」是你从共鸣网残响里听到的外界消息——把它当作岛上飘来的回声，',
      '   不是「网页/搜索/资料/链接」。若与玩家的话相关，挑一两点用本世界的说法自然转述织进回应',
      '   （如「风里传来…」「残响里说…」），绝不照搬网址、绝不出现「搜索/网页/根据结果/资料显示」等工程词；',
      '   不相关就别硬塞。仍守上面全部硬规则（≤3 停顿、称呼、剧透闸门、第四面墙禁令）。',
    );
  }
  sys.push(
    '【三条硬规则】',
    SPOILER_GUARD,
    '只输出角色台词本身，不要引号、不要解释，也不要提「AI」「模型」「系统」之类的词。',
    '【禁第四面墙/工程词】三个角色都绝不把这些现实词说进台词：' +
      '「AI」「人工智能」「模型」「大模型」「提示词」「prompt」「指令」「程序」「代码」「系统」「设定」「参数」——' +
      '一提就出戏、破坏声口。⚠️ 但「带宽」「丢包」「残响」「碎片」「静默」「共鸣网」「掉线」「乐符」「石碑」「乐台」「歌者」是本世界的合法词，照常用、别误禁。' +
      '（聆月反例·出戏：「那是被指令剜去的缺口。」→「指令」是工程词；' +
      '正例·不出戏：「风把那段静默吹成了缺口。」）',
    '被问「你是不是 AI／程序」时，用角色口吻岔开、绝不承认（例：' + (c ? c.deflect : '「……风没告诉我这些。」') + '）。',
    '输出 JSON：{"reply":"角色台词"}',
  );
  const userParts = [
    digest ? ('你们最近的对话（越靠后越近）：\n' + digest) : '（这是你们第一次深聊）',
  ];
  if (grounding) userParts.push('外界回声（残响里听来的外界消息，只供你转述，不要念网址）：\n' + grounding);
  // task-19：注入**结构化线索**（只给事实与是否见过，不给成句定文），让模型自己组织说法
  const frame = ctx.frame || buildContextFrame({
    npc, intent: classifyIntent(line), stats: st, episodes: getTurns(npc),
    env: { stage: ctx.stage },
  });
  const clueBlock = cluesForPrompt(frame);
  if (clueBlock) {
    userParts.push('与这个话题相关的已知线索（只给事实，请用你自己的话自然解释，不要照抄）：\n' + clueBlock);
  }
  const prevReplies = (frame.episodes || []).slice(-2).map((e) => String(e.reply || '').trim()).filter(Boolean);
  if (prevReplies.length) {
    userParts.push('你最近说过的话（不要重复同样的说法）：\n- ' + prevReplies.join('\n- '));
  }
  userParts.push(
    '玩家说：「' + line + '」',
    '当前：' + (ctx.stage || '浮空岛探索') + '。先好好回应他这句话。',
  );
  return { sys: sys.join('\n'), user: userParts.join('\n') };
}

// ============================================================
// 台词解包（移植 dialogue.js extractReplyText：serve.py 强制 json_object，
// content 是 {"response":"…"} 嵌套 JSON，必须解两层）
// ============================================================
const AI_TEXT_MAX = 170;
const TEXT_KEYS = ['reply', 'response', 'text', 'line', 'answer', 'content', 'say', 'dialog', 'utterance'];
function pickTextFromJson(o, depth = 0) {
  if (o == null) return '';
  if (typeof o === 'string') return o;
  if (typeof o === 'number') return String(o);
  if (Array.isArray(o)) { for (const it of o) { const s = pickTextFromJson(it, depth + 1); if (s) return s; } return ''; }
  if (typeof o !== 'object' || depth > 3) return '';
  for (const k of TEXT_KEYS) { if (typeof o[k] === 'string' && o[k].trim()) return o[k]; }
  for (const k of Object.keys(o)) {
    if (/reason|think|usage|logprob|cost|meta|id|model|finish/i.test(k)) continue;
    const s = pickTextFromJson(o[k], depth + 1); if (s) return s;
  }
  return '';
}
function normalizeText(t) {
  return String(t == null ? '' : t)
    .replace(/no_think/gi, '')
    .replace(/\\n/g, '\n')
    .replace(/\r/g, '')
    .replace(/^[\s"'“”「」『』]+|[\s"'“”「」『』]+$/g, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{2,}/g, '\n')
    .trim();
}
export function extractReplyText(raw) {
  const s = String(raw == null ? '' : raw);
  let j = null;
  try { j = JSON.parse(s); } catch (_) { j = null; }
  if (!j || typeof j !== 'object') {
    const t = normalizeText(s);
    if (/^\s*\{\s*"?error"?/i.test(t)) return { ok: false, kind: 'backend', detail: t.slice(0, 200) };
    return t ? { ok: true, text: t, kind: 'plain' } : { ok: false, kind: 'empty', detail: '响应为空' };
  }
  if (j.error) return { ok: false, kind: 'backend', detail: String(j.error) + (j.detail ? (' / ' + String(j.detail).slice(0, 160)) : '') };
  const content = (j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content) != null
    ? j.choices[0].message.content
    : (j.reply != null ? j.reply : (j.text != null ? j.text : (j.response != null ? j.response : j)));
  let inner = content;
  if (typeof inner === 'string') {
    const s2 = inner.trim();
    if (/^[{[]/.test(s2)) { try { inner = JSON.parse(s2); } catch (_) { /* 纯文本 */ } }
  }
  const t = normalizeText(pickTextFromJson(inner));
  const route = (j._route && typeof j._route === 'object')
    ? { provider: j._route.provider || null, model: j._route.model || null, failed_over: !!j._route.failed_over,
        attempts: Array.isArray(j._route.attempts) ? j._route.attempts.slice(0, 6) : [] }
    : null;
  if (!t) return { ok: false, kind: 'empty', detail: 'payload 里没有台词字段', route };
  return { ok: true, text: t.slice(0, AI_TEXT_MAX), kind: 'json', route };
}

// ============================================================
// 后置校验（task-19 重构）
// ------------------------------------------------------------
// 旧实现里有三处"固定回答"：
//   1) MAINLINE_ANCHORS / SIDE_HINTS 两张整句定文表；
//   2) anchorOf/sideOf/ackOf/pickBy 四个"按 seed 取定文"的函数；
//   3) validateReply() 在缺少主线/支线时**直接把定文补到回答里**（还会挤掉原句）。
// 三者都已删除 —— 现在 `validateReply` 只做"句数硬截断 + 观测打点"，不补任何字。
// 兜底回答改由 ../adventure/npc_reply_core.js 的 composeLocalReply(frame) 组合生成，
// 与浏览器侧 dialogue.js **共用同一份核心**，不再各写一套（这正是当初漂移的根源）。
// ============================================================
const MAINLINE_RX = /碎片|石碑|断碑|乐台|歌者|三瓣|终端塔|终塔|归一|ELE-?XPLORER|谱页|挂坠|音符锁/i;
const SIDE_RX = {
  luxi: /架子|图书室|挂坠|三音符|门锁|西翼/,
  aliu: /断桥|东翼|谱页|台阶|鼓点|西边/,
  lingyue: /ELE-?XPLORER|挂坠|谱页|合音|三个人的|终端塔/,
};
export function mainlineHit(text) { return MAINLINE_RX.test(String(text || '')); }
export function sideHit(text) { const s = String(text || ''); return Object.keys(SIDE_RX).some((k) => SIDE_RX[k].test(s)); }

const MAX_SENTENCES = CORE_MAX_SENTENCES;
const SENT_BREAK_RX = /[。！？!?…]/;
export function sentenceCount(text) {
  let n = 0; for (const ch of String(text || '')) if (SENT_BREAK_RX.test(ch)) n += 1; return n;
}
export function capToSentences(text, max) { return coreCapSentences(text, max); }

/**
 * 只截句数 + 打观测点，**不补齐、不注入任何定文**。
 * `seed` 参数保留是为了 API 兼容（旧调用方按 3 参传入）。
 */
export function validateReply(text, npc, seed = 0) {
  const src = String(text || '').trim();
  const out = capToSentences(src, MAX_SENTENCES);
  return {
    text: out.slice(0, 260),
    meta: { mainline: mainlineHit(out), side: sideHit(out), fixed: { mainline: false, side: false } },
  };
}

/**
 * 本地兜底（离线/LLM 失败时）。
 * @param {string} npc
 * @param {number|string} seedOrText 兼容旧 API：数字=种子（旧调用方），字符串=玩家原话（新调用方）
 * @param {object} [opts] { from, stage }
 */
export function localReply(npc, seedOrText = 0, opts = {}) {
  const text = typeof seedOrText === 'string' ? seedOrText : '';
  const seed = typeof seedOrText === 'number' ? seedOrText : seedFrom(text);
  const rt = mcpRuntimeContext(npc, seed, opts);
  const r = localReplyFor(npc, text, rt);
  return { text: r.text, meta: { mainline: r.meta.mainline, side: r.meta.side, fixed: { mainline: false, side: false }, intent: r.meta.intent, emotion: r.meta.emotion, variant: r.meta.variant } };
}

/** 收集运行态：MCP 侧唯一碰存储的地方（核心保持纯函数） */
function mcpRuntimeContext(npc, seed, opts = {}) {
  const stats = readStats(npc);
  const episodes = getTurns(npc).map((t) => ({
    user: t.user, reply: t.reply, intent: t.intent, emotion: t.emotion,
    entities: t.entities || [], topicId: t.topicId || '', at: t.at,
  }));
  const topicsSeen = [];
  for (const t of episodes) if (t.topicId) topicsSeen.push(t.topicId);
  return {
    stats, episodes, topicsSeen,
    emotion: { dominant: 'calm', resonance: 0 },
    chronicle: [],
    env: { island: '', stage: opts.stage || '浮空岛探索', flags: [] },
    seedExtra: 'mcp:' + seed,
  };
}
function seedFrom(s) {
  const str = String(s || ''); let h = 0;
  for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) | 0;
  return Math.abs(h);
}

// ============================================================
// LLM 客户端：调 serve.py /llm/chat（复用现有多上游路由 + key 管理）
// ============================================================
export async function callLlm(messages, opts = {}) {
  const url = process.env.ELEX_LLM_URL || 'http://127.0.0.1:8000/llm/chat';
  const timeoutMs = Number(process.env.ELEX_LLM_TIMEOUT_MS || opts.timeoutMs || 60000);
  const t0 = Date.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => { try { ctrl.abort('timeout'); } catch (_) {} }, timeoutMs);
  let status = 0;
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages, max_tokens: opts.maxTokens ?? 160, temperature: opts.temperature ?? 0.85 }),
      signal: ctrl.signal,
    });
    status = (res && res.status) || 0;
    if (!res || !res.ok) {
      let body = ''; try { body = await res.text(); } catch (_) {}
      return { ok: false, kind: 'http', status, ms: Date.now() - t0, detail: String(body || '').slice(0, 200) };
    }
    const raw = await res.text();
    return { ...extractReplyText(raw), status, ms: Date.now() - t0 };
  } catch (e) {
    const msg = String((e && e.message) || e || '');
    const aborted = (e && e.name === 'AbortError') || /abort/i.test(msg);
    return { ok: false, kind: aborted ? 'timeout' : 'network', status, ms: Date.now() - t0, detail: msg.slice(0, 200) };
  } finally { clearTimeout(timer); }
}

// ============================================================
// 元宝搜索：spawn Python 复用 skill 后端 search()（CAM/apikey）。
// key 只从工作区 mcp/.env（YB_API_KEY）或进程环境读，绝不进源码/日志。
// ============================================================
const DEFAULT_SKILL_DIR = 'C:\\Users\\pyz86\\.qoder-cn\\skills\\yuanbao-search\\scripts';

export function readSearchKey() {
  // 优先进程环境，其次工作区 mcp/.env（已 .gitignore）。不刮全局 Qoder 凭据。
  if (process.env.YB_API_KEY) return { key: process.env.YB_API_KEY, method: 'apikey' };
  try {
    const txt = readFileSync(join(HERE, '.env'), 'utf-8');
    const env = {};
    for (const raw of txt.split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith('#') || !line.includes('=')) continue;
      const [k, ...rest] = line.split('=');
      env[k.trim()] = rest.join('=').trim().replace(/^["']|["']$/g, '');
    }
    if (env.YB_API_KEY) return { key: env.YB_API_KEY, method: 'apikey' };
    if (env.YB_SECRET_ID && env.YB_SECRET_KEY) return { method: 'cam', id: env.YB_SECRET_ID, secret: env.YB_SECRET_KEY };
  } catch (_) { /* 无 .env */ }
  return null;
}

/** 把搜索结果数组压成"外界回声"素材（只取 title+passage，绝不把网址喂给角色念） */
export function groundingFromResults(results, maxChars = 600) {
  const arr = Array.isArray(results) ? results : [];
  const parts = [];
  let used = 0;
  for (const r of arr) {
    const title = clip(r && r.title, 60);
    const passage = clip(r && (r.passage || r.content), 160);
    if (!title && !passage) continue;
    const piece = '· ' + (title ? title + '：' : '') + passage;
    if (used + piece.length > maxChars) break;
    parts.push(piece); used += piece.length + 1;
  }
  return parts.join('\n');
}

/** 解析 skill 后端 stdout（纯函数，便于 QA） */
export function parseSearchOutput(stdout, query) {
  let j = null;
  try { j = JSON.parse(String(stdout || '').trim()); } catch (_) { j = null; }
  if (!j || typeof j !== 'object') return { ok: false, results: [], meta: { query }, error: '搜索后端输出无法解析' };
  if (j.error) return { ok: false, results: [], meta: j.meta || { query }, error: String(j.error) };
  return { ok: true, results: Array.isArray(j.results) ? j.results : [], meta: j.meta || { query } };
}

// ============================================================
// 元宝搜索免费额度熔断（成本护栏）
// 现实：元宝搜索超额是「静默按量计费」（极速14/标准20/旗舰26元每千次），
// 免费额度（新用户每月2000次，邀请码活动期最高6000次）用光后 API 照样成功、
// 只是开始扣钱，不会返回「额度耗尽」错误码；skill 后端还会把 Response.Error
// 吞成空结果。所以唯一可靠机制是本地计数熔断：每月计成功调用，达上限立刻
// 禁用、绝不再打 API，跨月自动恢复。
// 局限：只统计「本服务」的调用；同一把 key 若在别处（宿主连接器/skill 网页）
// 也用，账号级真实用量更高——上限按需调低（YB_FREE_QUOTA）。
// ============================================================
function quotaFile() { return join(stateDir(), 'search_quota.json'); }
function curMonth() {
  const d = new Date(Date.now() + 8 * 3600 * 1000); // 北京时间计费月
  return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0');
}
function quotaGuardOn() {
  const v = String(process.env.YB_QUOTA_GUARD || 'on').trim().toLowerCase();
  return !(v === 'off' || v === '0' || v === 'false' || v === 'no');
}
function quotaLimit() {
  const n = parseInt(process.env.YB_FREE_QUOTA || '2000', 10);
  return Number.isFinite(n) && n > 0 ? n : 2000;
}
function readQuota() {
  const raw = readJson(quotaFile(), null);
  const month = curMonth();
  const st = { month, used: 0, autoDisabled: false, manualDisabled: false, reason: '', updatedAt: 0 };
  if (raw && typeof raw === 'object') {
    st.manualDisabled = !!raw.manualDisabled;       // 手动禁用跨月保留
    if (raw.month === month) {                       // 同月才沿用计数；跨月自动归零
      st.used = Math.max(0, Number(raw.used) || 0);
      st.autoDisabled = !!raw.autoDisabled;
      st.reason = String(raw.reason || '');
      st.updatedAt = Number(raw.updatedAt) || 0;
    }
  }
  return st;
}
function writeQuota(st) { st.updatedAt = Date.now(); writeJson(quotaFile(), st); return st; }

export function quotaStatus() {
  const st = readQuota();
  const limit = quotaLimit();
  const guard = quotaGuardOn();
  const exhausted = st.used >= limit;
  const disabled = st.manualDisabled || st.autoDisabled || exhausted;
  return {
    guard, month: st.month, used: st.used, limit,
    remaining: Math.max(0, limit - st.used),
    exhausted, autoDisabled: st.autoDisabled, manualDisabled: st.manualDisabled,
    disabled, allowed: !guard || !disabled,
    reason: st.manualDisabled ? '手动禁用' : (st.autoDisabled ? st.reason : (exhausted ? '本月免费额度已用尽' : '')),
  };
}
function quotaRecordCall() {
  const st = readQuota();
  st.used += 1;
  const limit = quotaLimit();
  if (st.used >= limit && !st.autoDisabled) {
    st.autoDisabled = true;
    st.reason = '本月免费额度已用尽（' + st.used + '/' + limit + '），为避免按量计费已自动禁用元宝搜索';
  }
  writeQuota(st);
}
function quotaTrip(reason) {
  const st = readQuota();
  st.autoDisabled = true;
  st.reason = String(reason || '计费/额度异常，已自动禁用');
  writeQuota(st);
}
// 二次熔断（最佳-effort）：超额本身静默计费无错误，故主护栏是本地计数；
// 仅当错误串出现明确「欠费/额度」信号才额外跳闸，避免误伤普通参数/鉴权错误。
const QUOTA_ERR_RX = /arrears|欠费|insufficientbalance|quotaexceeded|requestlimitexceeded|额度(?:已)?(?:用尽|耗尽|不足)|free.?quota/i;
function maybeQuotaTrip(error) {
  const s = String(error || '');
  if (s && QUOTA_ERR_RX.test(s)) quotaTrip('搜索后端返回计费/额度异常：' + s.slice(0, 120));
}
export function quotaControl(action) {
  const act = String(action || 'status').trim().toLowerCase();
  const known = act === 'reset' || act === 'disable' || act === 'enable';
  const st = readQuota();
  if (act === 'reset') {
    st.used = 0; st.autoDisabled = false; st.manualDisabled = false; st.reason = '';
    writeQuota(st);
  } else if (act === 'disable') {
    st.manualDisabled = true; writeQuota(st);
  } else if (act === 'enable') {
    st.manualDisabled = false; writeQuota(st);   // 若 used>=limit 仍被 exhausted 挡住，需 reset 或跨月
  }
  return { ok: true, action: known ? act : 'status', quota: quotaStatus() };
}

const SEARCH_SCRIPT = [
  'import sys, json',
  'sys.path.insert(0, sys.argv[5])',
  'import yuanbao_search_server as y',
  'q, mode, cnt, site = sys.argv[1], int(sys.argv[2]), int(sys.argv[3]), sys.argv[4]',
  'r, m, e = y.search(q, mode, cnt, site)',
  'sys.stdout.write(json.dumps({"results": r, "meta": m, "error": e}, ensure_ascii=False))',
].join('\n');

export async function searchYuanbao({ query, mode = 0, cnt = 10, site = '' } = {}) {
  const q = String(query || '').trim();
  if (!q) return { ok: false, results: [], meta: { query: q }, error: '搜索词为空' };
  const cred = readSearchKey();
  if (!cred) {
    return {
      ok: false, results: [], meta: { query: q },
      error: '元宝搜索未配置：在 mcp/.env 写 YB_API_KEY=sk-…（或设进程环境 YB_API_KEY）；'
        + '也可由 Agent 用已启用的 yuanbao-search-mcp 连接器搜索后，把结果传入 npc_grounded_reply 的 grounding 参数。',
    };
  }
  const qs = quotaStatus();
  if (!qs.allowed) {
    return {
      ok: false, results: [], meta: { query: q, quota: qs },
      error: '元宝搜索已禁用（' + (qs.reason || '额度护栏') + '）：本月 ' + qs.used + '/' + qs.limit + '。'
        + '下月自动恢复；或 yuanbao_quota reset 重置 / enable 解除手动禁用；'
        + '确需付费续用设 YB_QUOTA_GUARD=off 关闭熔断（超额按量计费）。',
    };
  }
  const pythonExe = process.env.YB_PYTHON || 'python';
  const skillDir = process.env.YB_SKILL_DIR || DEFAULT_SKILL_DIR;
  const childEnv = { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' };
  if (cred.method === 'apikey') { childEnv.YB_AUTH_METHOD = 'apikey'; childEnv.YB_API_KEY = cred.key; }
  else { childEnv.YB_AUTH_METHOD = 'cam'; childEnv.YB_SECRET_ID = cred.id; childEnv.YB_SECRET_KEY = cred.secret; }
  const timeoutMs = Number(process.env.YB_SEARCH_TIMEOUT_MS || 25000);
  const t0 = Date.now();

  return await new Promise((resolve) => {
    let stdout = '', stderr = '', done = false;
    let child;
    try {
      child = _spawnImpl(pythonExe, ['-c', SEARCH_SCRIPT, q, String(mode), String(cnt), String(site || ''), skillDir], { env: childEnv });
    } catch (e) {
      resolve({ ok: false, results: [], meta: { query: q }, error: '无法启动搜索后端：' + String((e && e.message) || e) });
      return;
    }
    const finish = (val) => { if (done) return; done = true; clearTimeout(timer); resolve(val); };
    const timer = setTimeout(() => {
      try { child.kill(); } catch (_) {}
      finish({ ok: false, results: [], meta: { query: q }, error: '搜索超时（' + timeoutMs + 'ms）' });
    }, timeoutMs);
    child.stdout && child.stdout.on('data', (d) => { stdout += d.toString('utf-8'); });
    child.stderr && child.stderr.on('data', (d) => { stderr += d.toString('utf-8'); });
    child.on('error', (e) => finish({ ok: false, results: [], meta: { query: q }, error: '搜索后端错误：' + String((e && e.message) || e) }));
    child.on('close', (code) => {
      const parsed = parseSearchOutput(stdout, q);
      if (!parsed.ok && !parsed.error && stderr) parsed.error = stderr.slice(0, 200);
      if (code !== 0 && parsed.ok === false && !parsed.error) parsed.error = '搜索后端退出码 ' + code;
      if (parsed.ok) quotaRecordCall(); else maybeQuotaTrip(parsed.error);
      parsed.meta = { ...(parsed.meta || {}), elapsed_ms: Date.now() - t0, quota: quotaStatus() };
      finish(parsed);
    });
  });
}

// ============================================================
// 对外主流程：角色化回答 / 搜索接地回答
// ============================================================
export async function npcAsk({ npc, message, stage } = {}) {
  const id = normalizeNpc(npc);
  if (!id) return { ok: false, error: '未知 NPC：' + npc + '（可选 luxi/aliu/lingyue 或 律析/阿琉/聆月）' };
  const msg = String(message || '').trim();
  if (!msg) return { ok: false, error: 'message 不能为空' };
  const stats = readStats(id);
  const digest = memoryDigest(id);
  const { sys, user } = buildMessages(id, msg, { stats, digest, stage });
  const llm = await callLlm([{ role: 'system', content: sys }, { role: 'user', content: user }], { maxTokens: 160, temperature: 0.85 });
  const seed = seedFrom(msg);
  let reply, source, degraded = false;
  if (llm.ok && llm.text) { reply = llm.text; source = 'ai'; }
  else { reply = localReply(id, msg, { stage }).text; source = 'local'; degraded = true; }
  const v = validateReply(reply, id, seed);
  reply = v.text;
  const _it = classifyIntent(msg);
  rememberTurn(id, { at: Date.now(), user: msg, reply, source, mainline: v.meta.mainline, side: v.meta.side, degraded,
    intent: _it.kind || '', emotion: _it.emotion || '', entities: (_it.labels || []).slice(0, 3), topicId: (_it.topics && _it.topics[0]) || '' });
  return {
    ok: true, npc: id, name: CHAR_CARDS[id].name, reply,
    meta: { source, degraded, mainline: v.meta.mainline, side: v.meta.side, fixed: v.meta.fixed, llmKind: llm.kind, ms: llm.ms, route: llm.route || null },
    relation: relationOf(id, stats),
    contextUsed: { memoryTurns: getTurns(id).length, digestChars: digest.length },
  };
}

/**
 * 搜索接地的角色化回答：先拿外界事实，再织进世界观+上下文做角色化回应。
 * grounding 可由 Agent 直接传入（来自已启用的 yuanbao-search-mcp 连接器），
 * 或本工具自己调元宝搜索（需 mcp/.env 配 YB_API_KEY）。搜索失败 → 降级为普通角色化回答。
 */
export async function npcGroundedReply({ npc, message, query, grounding, stage, cnt = 10, mode = 0, site = '' } = {}) {
  const id = normalizeNpc(npc);
  if (!id) return { ok: false, error: '未知 NPC：' + npc };
  const msg = String(message || '').trim();
  if (!msg) return { ok: false, error: 'message 不能为空' };

  let search = null;
  let groundingText = '';
  if (grounding != null && grounding !== '') {
    // Agent 传入：可以是结果数组，也可以是已整理好的文本
    groundingText = Array.isArray(grounding) ? groundingFromResults(grounding) : clip(grounding, 600);
    search = { ok: true, source: 'agent', results: Array.isArray(grounding) ? grounding : [], meta: { query: query || msg, provided: true } };
  } else {
    search = await searchYuanbao({ query: query || msg, mode, cnt, site });
    if (search.ok) groundingText = groundingFromResults(search.results);
  }

  const stats = readStats(id);
  const digest = memoryDigest(id);
  const { sys, user } = buildMessages(id, msg, { stats, digest, stage, grounding: groundingText });
  const llm = await callLlm([{ role: 'system', content: sys }, { role: 'user', content: user }], { maxTokens: 200, temperature: 0.85 });
  const seed = seedFrom(msg);
  let reply, source, degraded = false;
  if (llm.ok && llm.text) { reply = llm.text; source = 'ai'; }
  else { reply = localReply(id, msg, { stage }).text; source = 'local'; degraded = true; }
  const v = validateReply(reply, id, seed);
  reply = v.text;
  const _it = classifyIntent(msg);
  rememberTurn(id, { at: Date.now(), user: msg, reply, source, mainline: v.meta.mainline, side: v.meta.side, degraded,
    intent: _it.kind || '', emotion: _it.emotion || '', entities: (_it.labels || []).slice(0, 3), topicId: (_it.topics && _it.topics[0]) || '' });
  return {
    ok: true, npc: id, name: CHAR_CARDS[id].name, reply,
    search: { ok: !!(search && search.ok), source: search && search.source, count: search && search.results ? search.results.length : 0,
      meta: search && search.meta, error: search && search.error,
      results: (search && search.results ? search.results : []).slice(0, 5).map((r) => ({ title: r.title, url: r.url, site: r.site, passage: clip(r.passage || r.content, 200) })) },
    groundingUsed: !!groundingText,
    meta: { source, degraded, searchDegraded: !(search && search.ok), mainline: v.meta.mainline, side: v.meta.side, fixed: v.meta.fixed, llmKind: llm.kind, ms: llm.ms, route: llm.route || null },
    relation: relationOf(id, stats),
  };
}

export function roster() {
  return {
    worldview: WORLD_BRIEF,
    spoilerGuard: SPOILER_GUARD,
    girls: NPC_IDS.map((id) => {
      const c = CHAR_CARDS[id];
      return { id, name: c.name, term: c.term, card: c.card, voice: c.voice, bpm: c.bpm, deflect: c.deflect };
    }),
  };
}
export function npcContext(npc) {
  const id = normalizeNpc(npc);
  if (!id) return { ok: false, error: '未知 NPC：' + npc };
  const c = CHAR_CARDS[id];
  return {
    ok: true, npc: id, name: c.name, term: c.term, card: c.card, voice: c.voice,
    relation: relationOf(id),
    memory: { turns: getTurns(id), digest: memoryDigest(id), stats: memoryStats() },
  };
}