/**
 * ============================================================
 * 冒险模式 —— 对话 UI 与分支逻辑
 * ============================================================
 * 数据驱动：剧本是纯对象，line 里带 choices，choice 指向 next 行号。
 * 选项可写 flag（写入 localStorage 'bn_adv_flags'），供后续剧情判定。
 *
 * 快捷键：1/2/3 选择，空格/回车 推进，Esc 关闭。
 */

import { GIRLS } from '../npc_engine.js';
import { chatEndpoint } from '../ai_config.js';
import { CHAR_CARDS, WORLD_BRIEF, toneLine, SPOILER_GUARD } from '../story_bible.js';
// 表情头像要"按对话情绪切换"：只读取独立情绪/全局情绪，不写盘、不改玩法数值。
import { getGirlEmotion, loadEmotion } from './emotion.js';
import {
  MEMORY_KEY, rememberTurn, memoryDigest, memoryStats, getTurns,
} from './dialogue_memory.js';
// task-19：动态记忆驱动的回答生成核心（零 DOM 纯函数，浏览器与 MCP 两侧共用同一份）
import {
  classifyIntent, buildContextFrame, composeLocalReply, localReplyFor,
  extractEntities, cluesForPrompt, capToSentences as coreCapSentences, MAX_SENTENCES as CORE_MAX_SENTENCES,
} from './npc_reply_core.js';
// R6 脚注触控分叉：读取输入模式（零 import，dialogue.js → input_mode.js 单向无环）。
// 用别名，避免与 createDialogue 内局部变量 inputMode（选项3打字框布尔状态）遮蔽混淆。
import { inputMode as inputModeUtil } from './input_mode.js';

// ============================================================
// 自由输入（选项3）的 AI 应答：真 AI 异步接入 + 渐进降级 + 上下文记忆 + 主线校验
// ============================================================
// 这条链路上真实踩过的三个坑（动它之前先读）：
//   1) 上游 Qwen3.8-27B 实测 17~60s 才回（2026-11-17 自测 17.4s / HTTP 200），而旧实现
//      fetch 只等 4s → 必然 AbortError；QA 里被当成"AI 应答"的其实是本地模板拼的句子。
//   2) serve.py 代理强制 response_format=json_object，上游 content 是
//      {"response":"…"} 这种嵌套 JSON 字符串；旧实现把整段 JSON 当台词显示 → 就算回来了也是乱码。
//   3) 于是现在的时序是：提交即打字态（不阻塞输入）→ 1.2s 给本地草稿（先有反应）
//      → 8s 仍未回则 meta.degraded=true（正式降级）→ 真 AI 回来替换并做后置主线/支线校验
//      → 硬超时 78s。迟到（回合已翻页/对话已关闭）的回复进 lateReplies 缓存，不回写 UI。
// 时间轴常量对外导出：QA 与代码读同一份，避免"文档写一套、代码跑另一套"。
//
// ------------------------------------------------------------
// 为什么 draftMs = 1200 而**不是** 3000 / 8000（改之前请先读完）
// ------------------------------------------------------------
// 2026-11-17 做过一轮受控 A/B 对照（同 max_tokens=320、同温度、同串行间隔 1.5s，
// 只变 prompt 长度；串行打 :8000/llm/chat，全部 _route.model=Gemma-4-31B-IT、
// failed_over=false，chrome-headless-shell 全程 5 个、CPU 50%）：
//
//   A 组：极短 prompt（sys+usr = 37 字符，模拟"8 token 级基准"）
//         墙钟 2044 / 2125 / 2663 / 5993 / 5997 ms  → p50 2663ms
//   B 组：**本文件真实 prompt**（sys+usr = 447 字符，含人设 + 主线锚点 + 4 轮记忆摘要）
//         墙钟 2254 / 3669 / 4116 / 5269 / 5325 ms  → p50 4116ms
//
// 三条结论（数据支撑，别凭感觉推翻）：
//   1) **prompt 长度是真变量**：B 比 A 的 p50 慢 +1453ms（约 +55%）。长 prefill 在 Gemma 上确实肉。
//   2) 曾经观测到 7.6~32.7s 的样本，那是**环境噪声**（当时 CPU 99%、8 个 agent 并发、
//      还有人正在重启 serve.py），不是模型属性。按那一组把 degradeMs 设到 15s 是错的。
//   3) 因此参数要**按 B 组（真实 prompt）定，不能按 A 组（基准短句）定**。
//
// 所以：
//   · draftMs = 1200 —— 这不是"因为上游很快"，而是**护栏要求**：
//     `qa/parkour_new_qa.mjs` 第 6 项只等 4800ms 就断言 aiReply 非空，而它是 5 条并行
//     开发线共用的基线。草稿必须远早于 4800ms 落定，否则基线会随上游快慢抖动。
//     且已做成**确定性**：草稿文本在提交瞬间就算好，state() 里还有惰性兜底
//     （过了 draftMs 读 state 必定非空），不依赖 setTimeout 是否被主线程推迟。
//   · **不要改成 3000**：B 组 p50 已经 4116ms > 3000ms，改成 3000 会让**多数真实请求**
//     走"草稿→被替换"的闪烁路径（先闪一段本地文本再变）——这正是要避免的观感问题。
//     1200 反而让草稿稳定显示 3~4 秒后才被真 AI 替换。
//   · degradeMs = 8000 —— B 组 max 5.3s，8s 只对慢样本生效，不会频繁误降级。
//
// 若将来对话**太慢**要调优，先读下面这三条实测结论 —— 它们否掉了"在 token 上抠"这条路：
// ------------------------------------------------------------
// 【三次实测的最终结论 · 2026-11-17，防止后人（包括当时的我们）重复踩】
//
// ① max_tokens **不是**提速杠杆。
//    320→160 实测 prompt_tokens **357→357 一字不差**；上游 completion 本来就只有
//    39~44 token，根本没碰到 160 的天花板。它只限制"最多能吐多少"，台词本就短。
//    （现在仍取 160：无收益但也无害，语义更贴台词长度。别指望它提速。）
//
// ② 记忆**不是**主要 token 消耗。
//    4 轮→2 轮只省 **54 token**（357→303）。prompt 固定部分（人设 + 4 条主线锚点 +
//    输出 JSON 要求）本就 ≈250 token，记忆只占 ~100。所以"砍记忆来提速"的收益
//    被高估了约 4 倍 —— 现在已经回退到 PROMPT_TURNS=3 / MAX_TURNS=6。
//    旧需求曾要求每轮补锚点；当前优先规则允许不含线索，相关追问才给提示。
//
// ③ **任何 <1s 的"优化"在这台机器上都不可归因**。
//    组内抖动实测可达 4~34 倍（同 prompt_tokens 完全相同的两次请求，
//    分别 8334ms 与 62039ms）。曾观测到 p50 从 4637→3447ms，但改前那组自己
//    就从 1751 抖到 7360 —— 34 token 的差**解释不了 1190ms**，
//    所以**不要把这种差异记成优化成果**。
//    尾部抖动的真因是**上游排队**（账号级 20 req/min），换模型能改善 p50
//    但**消不掉尾部**。
//    补充（ai-3d 复测）：**那个 62 秒尾部不可复现** —— 同模型、同 481 token，
//    另一轮 5 次 max 仅 2395ms。所以尾部是**当时上游排队的瞬时现象**，
//    不是模型/长度的固有属性。**别为了躲尾部去改架构**，降级机制已经够用。
//
// 结论：真正的杠杆只有两个 ——
//   (a) **降级架构**（draft/degrade/替换）。面对重尾，"降级"比"等待"可靠，
//       所以 degradeMs=8000 与整套架构**不要动**，更不要改成"纯等待"。
//   (b) 换掉重尾本身（换模型未必有用，见上）。
//   **不要在 token 数上继续抠**；也不要把上面那张 A/B 表的 p50 差异当成可复现的优化目标。
// ------------------------------------------------------------
// 若将来对话**太慢**要调优，第一刀该砍的是**记忆轮数 / max_tokens**，而不是先换模型：
// （↑ 这句是当时的判断，已被上面 ①② 否定，保留它只为记录"我们曾经这么想"）
// ------------------------------------------------------------
// 【重尾结论 · 2026-11-17 第二次受控实验，比上面那张表更关键】
// 两组**组内 prompt_tokens 完全相同**，耗时却差到 12~34 倍：
//   A 组极短(≈40 token)：1097 / 1336 / 1497 / 1168 / 12316 ms   ← 组内 11.2×
//   B 组真实(≈481 token)：1835 / 1985 / 3424 / 8334 / 62039 ms  ← 组内 33.8×
// 结论：
//   1) **尾部抖动（几秒→几十秒）来自上游排队**（账号级 20 req/min 限流），
//      **不是** prompt 长度造成的。换更快的模型能改善 p50，但**消不掉尾部**。
//   2) prompt 长度确实会**抬高 p50**（≈1336 → ≈3424），但它只占 p50 的几百 ms，
//      在 4~34 倍的组内抖动面前**不可归因**（见下面 ③）——所以它不是可用的优化杠杆。
//   3) 所以：**面对重尾，"降级"比"等待"可靠** —— degradeMs=8000 保留不动，
//      架构（草稿/降级/替换）不要改成"纯等待"。这是本模块最重要的设计约束。
// ------------------------------------------------------------
export const AI_TIMING = {
  draftMs: 1200,     // 打字态 → 本地草稿（必须 < 基线 QA 的 4800ms 观察点）
  degradeMs: 8000,   // 仍是草稿 → 标记 degraded
  // 硬超时（放弃等待，保留本地兜底）。
  // 注意：/llm/chat 后面是**多上游故障切换**（llm_router.py，实测 /health 报
  // default_try_timeout_s=75 / default_total_budget_s=180 / max_attempts=4）。
  // 所以这里按**路由总预算**取 190s（180 + 10s 余量）——必须比路由自己放弃得更晚，
  // 否则路由还在切 provider，我们这边就先 abort 了，等于白等。
  // 玩家侧完全不阻塞：1.2s 就有草稿，8s 标降级，真 AI 什么时候回来什么时候替换。
  timeoutMs: 190000,
};

/** 读可覆盖的毫秒常量（便于运维/QAtmp 调整，不传就用默认） */
function timingGet(key, dflt) {
  try {
    if (typeof window === 'undefined') return dflt;
    const map = { draftMs: '__DLG_DRAFT_MS', degradeMs: '__DLG_DEGRADE_MS' };
    const name = map[key];
    if (!name) return dflt;
    const v = Number(window[name]);
    if (Number.isFinite(v) && v >= 0) return v;
  } catch (_) { /* 忽略 */ }
  return dflt;
}

/** 取生效的硬超时：允许 window.__DLG_AI_TIMEOUT_MS 覆盖（适配路由层改超时策略） */
function hardTimeoutMs() {
  try {
    const g = (typeof window !== 'undefined') ? Number(window.__DLG_AI_TIMEOUT_MS) : 0;
    if (Number.isFinite(g) && g >= 1000) return g;
  } catch (_) { /* 忽略 */ }
  return AI_TIMING.timeoutMs;
}

const AI_TEXT_MAX = 170;
const FOOT_DEFAULT = '↑↓/1-3 预选　回车暂定　再回车确定　空格/点击继续';
// 触屏虚拟控件只派发 Esc/空格/E/A/S/D/方向键，没有 Enter；触屏点选项即时提交，
// 所以触屏文案不出现"回车暂定 / 再回车确定"。
const FOOT_TOUCH = '点按选项选择　点台词区继续';
function footDefault() { return (typeof inputModeUtil !== 'undefined' && inputModeUtil.isTouch()) ? FOOT_TOUCH : FOOT_DEFAULT; }

/** 毫秒时钟（浏览器用 performance.now，Node 环境退回 Date.now） */
function nowMs() {
  return (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
}

// ---------- 结构化日志：失败/降级/超时全部留痕，不许静默吞 ----------
const AI_LOG = [];
const AI_LOG_MAX = 30;
function logAi(evt, data = {}) {
  const entry = { at: Date.now(), evt, ...data };
  AI_LOG.push(entry);
  if (AI_LOG.length > AI_LOG_MAX) AI_LOG.shift();
  // 用 info/warn 而不是 error：降级是设计内行为，不该污染"控制台 0 错误"的回归基线
  const lvl = (evt === 'fail' || evt === 'memory_fail') ? 'warn' : 'info';
  try { console[lvl]('[dialogue:ai]', evt, JSON.stringify(data)); } catch (_) { /* 忽略 */ }
  return entry;
}
/** 对话 AI 日志（供 state() 与 QA 读取） */
export function dialogueAiLog() { return AI_LOG.slice(); }

// AI 管线区（task-19 重构后）：
//   · 固定回答表（MAINLINE_ANCHORS / SIDE_HINTS）与按 seed 取定文的函数已**全部删除**；
//   · 兜底回答由 ../adventure/npc_reply_core.js 的 composeLocalReply(frame) 组合生成；
//   · 本文件只保留 mainlineHit/sideHit 两个正则，用于给 AI 回复打 meta（观测位，不参与生成）。
// 角色设定统一取自 ../story_bible.js（CHAR_CARDS），与打歌 NPC 提示词同源，避免两处人设漂移。

/**
 * 称呼兜底：取值仍来自已 import 的 CHAR_CARDS（不新增对 story_bible.js 的依赖），
 * 万一某角色卡缺 term，就按 npc id 回落到「律析=小读者 / 阿琉=搭档 / 聆月=旅人」。
 */
function termOf(npc, c) {
  const byNpc = { luxi: '小读者', aliu: '搭档', lingyue: '旅人' };
  return (c && c.term) || byNpc[npc] || '朋友';
}

/**
 * 拼 prompt：角色设定 + 世界背景 + 关系语气 + 最近几轮记忆 + 主线/支线硬约束。
 * 提示词比旧版长了约 300 字（世界观/人设卡/防剧透），p50 延迟会略升，
 * 但「提交即打字态 → 1.2s 本地草稿 → 8s 降级 → 真 AI 替换」的时序把延迟吸收掉了，
 * 玩家内容优先，线索可选；相关探索追问由下方本地知识补充事实。
 * @returns {{sys:string, user:string}}
 */
function buildMessages(npc, userText, ctx = {}) {
  const c = CHAR_CARDS[npc];
  const term = termOf(npc, c);
  const roleText = c
    ? (c.name + '：' + c.card + ' 说话方式：' + c.voice + ' 称玩家「' + c.term + '」。')
    : ((GIRLS[npc] && GIRLS[npc].name) || npc || '一位神秘歌者') + '，请沿用眼前对话情境中的身份与说话方式';
  const line = String(userText || '').trim().slice(0, 200);
  const digest = String(ctx.digest || '');
  const st = ctx.stats || loadStats();
  const tension = Math.max(0, Math.min(100, 100 - (Number(st.favor) || 0) * 0.6 - (Number(st.combo) || 0) * 1.2));
  const sys = [
    '你在扮演游戏《Elexplorer（电子探索）》里的角色：' + roleText,
    '世界背景：' + WORLD_BRIEF,
    '此刻你们的关系：' + toneLine({ trust: st.trust, favor: st.favor, tension }),
    '玩家刚对你说了一句话。你是在认真听他说话的伙伴，回答要让他觉得「她听进去了」：',
    '1) 认真回应玩家这句话的具体内容——针对他提到的情绪、问题或想法给出你的看法或感受，',
    '   要贴合他说的细节，别用「嗯」「我懂」这类空话敷衍，也别照抄他的原话；',
    '2) 线索不是每轮必给：玩家在闲聊、表达情绪或谈别的事时，就针对他的内容正常回应，可以完全不提探索线索。',
    '   玩家主动问路、求助、追问地点或线索时，结合他的问题给一条相关、可行动的提示，让认真追问有收获；',
    '   不要为了增加难度而沉默、答非所问或拒绝正常交流，也不要无关地塞入主线或支线提示。',
    '3) 全程符合角色语气，**最多 3 个句号级停顿**（把「。！？…」各算一次停顿），' +
      '超过就是违规——宁可少说也别堆；70 字以内。' +
      '（反例·违规：「嘿搭档！风在打拍子呢！你听！我跟你讲可多了！」= 4 个停顿，太长；' +
      '正例：「嘿搭档，风在打拍子呢，你听听。」= 1 个停顿。）',
    // 开头单调去锚（真 LLM 复验 verdict.voiceMonotony：律析 2/2 以「啧」开头、聆月 2/2 以「旅」开头）：
    // 「啧」锚来自共享声口卡（禁改），用下面第 5 条域内指令覆盖；「旅人」句首锚来自旧正例，第 4 条已把称呼移出句首。
    '4) 【称呼·强制】回答里**至少出现一次**你对对方的称呼（' + term + '）——把它自然地放进句子里，别漏；' +
      '**称呼放在句中或句尾也可以，不必每句都以称呼开头**，位置随语气自然变化；' +
      '（正例·聆月：「风把那段静默吹成了缺口，旅人。」／律析：「先把这一页还完，小读者。」／阿琉：「风在打拍子呢，搭档！」——称呼都不在句首）',
    '5) 【开头多样】开头随情绪/内容变化，**不要每句都用同一个口癖或同一个词起头**；' +
      '口癖（如律析的「啧」）只在情绪到位时偶尔用，不是每句的开场词；连着几轮对话时，刻意换不同的起头方式（先接话、先描景、先给态度都可以）。',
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
  ].join('\n');
  // task-19：**不再把 localReply() 的成句定文塞进 prompt**。
  // 旧实现在这里 `const hint = localReply(npc, line)` 然后当"已知线索"注入，
  // 后果是：大模型的回答被那句定文带偏（"AI 回答听起来像模板"的隐藏原因之一）。
  // 现在改为注入**结构化线索**（只给"有什么、见没见过"，不给成句），
  // 让模型自己组织说法；线索也只取与本轮实体相关的，不硬塞主线。
  const frame = ctx.frame || buildContextFrame({
    npc,
    intent: classifyIntent(line),
    stats: st,
    emotion: ctx.emotion,
    episodes: getTurns(npc),
    chronicle: chronicleFromFlags(),
    env: { stage: ctx.stage },
  });
  const clueBlock = cluesForPrompt(frame);
  const prevReplies = (frame.episodes || []).slice(-2).map((e) => String(e.reply || '').trim()).filter(Boolean);
  const user = [
    digest ? ('你们最近的对话（越靠后越近）：\n' + digest) : '（这是你们第一次深聊）',
    '玩家说：「' + line + '」',
    clueBlock ? ('与这个话题相关的已知线索（只给事实，请用你自己的话自然解释，不要照抄）：\n' + clueBlock) : '',
    prevReplies.length ? ('你最近说过的话（不要重复同样的说法）：\n- ' + prevReplies.join('\n- ')) : '',
    ctx.situation ? ('眼前的对话情境：' + String(ctx.situation).slice(0, 350)) : '',
    ctx.branchFacts ? ('玩家立场对应的剧情事实（只作为事实背景，重新组织语言，不复述原句）：' + String(ctx.branchFacts).slice(0, 350)) : '',
    '当前玩家意图：' + frame.intent.kind + '；情绪：' + frame.intent.emotion + '；来源：' + frame.intent.from,
    '所在岛屿：' + (ctx.island || frame.env.island || '未知') + '；已发生事件：' + (frame.env.flags || []).slice(-12).join('、'),
    '当前：' + (ctx.stage || '浮空岛探索') + '。先好好回应他这句话。',
  ].filter(Boolean).join('\n');
  return { sys, user };
}

// 台词字段优先级：上游是"只输出角色台词"，但不同模型会自己起名字（response/reply/line…）
const TEXT_KEYS = ['reply', 'response', 'text', 'line', 'answer', 'content', 'say', 'dialog', 'utterance'];
function pickTextFromJson(o, depth = 0) {
  if (o == null) return '';
  if (typeof o === 'string') return o;
  if (typeof o === 'number') return String(o);
  if (Array.isArray(o)) {
    for (const it of o) { const s = pickTextFromJson(it, depth + 1); if (s) return s; }
    return '';
  }
  if (typeof o !== 'object' || depth > 3) return '';
  for (const k of TEXT_KEYS) {
    if (typeof o[k] === 'string' && o[k].trim()) return o[k];
  }
  for (const k of Object.keys(o)) {
    // reasoning / usage / logprobs 之类绝对不能当台词
    if (/reason|think|usage|logprob|cost|meta|id|model|finish/i.test(k)) continue;
    const s = pickTextFromJson(o[k], depth + 1);
    if (s) return s;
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

/**
 * 从 /llm/chat 的原始响应里抠出台词。
 * 关键：serve.py 强制 response_format=json_object，所以
 *   choices[0].message.content === '{"response":"…"}'（字符串里再套一层 JSON），
 * 必须解两层；直接把 content 当台词是旧实现最隐蔽的 bug。
 * @returns {{ok:boolean, text?:string, kind:string, detail?:string}}
 */
function extractReplyText(raw) {
  const s = String(raw == null ? '' : raw);
  let j = null;
  try { j = JSON.parse(s); } catch (_) { j = null; }
  if (!j || typeof j !== 'object') {
    const t = normalizeText(s);
    if (/^\s*\{\s*"?error"?/i.test(t)) return { ok: false, kind: 'backend', detail: t.slice(0, 200) };
    return t ? { ok: true, text: t, kind: 'plain' } : { ok: false, kind: 'empty', detail: '响应为空' };
  }
  if (j.error) {
    return { ok: false, kind: 'backend', detail: String(j.error) + (j.detail ? (' / ' + String(j.detail).slice(0, 160)) : '') };
  }
  const content = (j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content) != null
    ? j.choices[0].message.content
    : (j.reply != null ? j.reply : (j.text != null ? j.text : (j.response != null ? j.response : j)));
  let inner = content;
  if (typeof inner === 'string') {
    const s2 = inner.trim();
    if (/^[{[]/.test(s2)) {
      try { inner = JSON.parse(s2); } catch (_) { /* 不是 JSON 就当纯文本 */ }
    }
  }
  const t = normalizeText(pickTextFromJson(inner));
  // 路由信息（/llm/chat 若经多上游故障切换，会带 _route）——原样带给 state()，
  // 这样"这次是谁答的、有没有切换过"可查，排查不用猜。
  const route = (j._route && typeof j._route === 'object')
    ? {
      provider: j._route.provider || null,
      model: j._route.model || null,
      failed_over: !!j._route.failed_over,
      attempts: Array.isArray(j._route.attempts) ? j._route.attempts.slice(0, 6) : [],
    }
    : null;
  if (!t) return { ok: false, kind: 'empty', detail: 'payload 里没有台词字段', route };
  return { ok: true, text: t.slice(0, AI_TEXT_MAX), kind: 'json', route };
}

/**
 * 请求真 AI：不抛异常，所有失败都归类返回（kind = http|timeout|network|backend|empty）。
 * 注意超时是"硬超时"（AI_TIMING.timeoutMs），渐进降级由调用方的定时器负责，
 * 这里不提前 abort —— 提前 abort 就是旧实现"4s → 永远走模板"的病根。
 */
async function requestAiReply(npc, userText, ctx = {}) {
  const t0 = nowMs();
  const { sys, user } = buildMessages(npc, userText, ctx);
  const hardMs = hardTimeoutMs();
  const ctrl = new AbortController();
  const timer = setTimeout(() => { try { ctrl.abort('timeout'); } catch (_) {} }, hardMs);
  let status = 0;
  try {
    const res = await fetch(chatEndpoint(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messages: [{ role: 'system', content: sys }, { role: 'user', content: user }],
        // 台词本就 ≤60 字，320 是浪费。2026-11-17 由 320 降到 160。
        // ⚠️ 实测证明这**不是提速手段**：prompt_tokens 357→357 一字不差，上游 completion
        // 本来只吐 39~44 token，从没碰到 160 的天花板。留 160 只因"无害且语义更贴台词长度"。
        max_tokens: 160,
        temperature: 0.85,
      }),
      signal: ctrl.signal,
    });
    status = (res && res.status) || 0;
    if (!res || !res.ok) {
      let body = '';
      try { body = await res.text(); } catch (_) { /* 忽略 */ }
      return { ok: false, kind: 'http', status, ms: Math.round(nowMs() - t0), detail: String(body || '').slice(0, 200) };
    }
    const raw = await res.text();
    const parsed = extractReplyText(raw);
    return { ...parsed, status, ms: Math.round(nowMs() - t0) };
  } catch (e) {
    const ms = Math.round(nowMs() - t0);
    const msg = String((e && e.message) || e || '');
    const aborted = (e && e.name === 'AbortError') || /abort/i.test(msg);
    return { ok: false, kind: aborted ? 'timeout' : 'network', status, ms, detail: msg.slice(0, 200) };
  } finally {
    clearTimeout(timer);
  }
}

// ---------- 主线/支线命中判定（只作观测，不决定台词） ----------
// task-19 变更：原先这里的 MAINLINE_ANCHORS / SIDE_HINTS 两张**整句定文表**、以及
// anchorOf/sideOf/sidePoolOf/ackOf/pickBy 五个"按 seed 取定文"的函数已全部删除。
// 原因：它们早已无调用点（死代码），且与"动态记忆驱动回答"的设计直接冲突。
// 现在的兜底回答由 ../adventure/npc_reply_core.js 的 composeLocalReply(frame) 组合生成。
//
// 保留：下面两个正则只用于给 AI 回复打 meta（mainline/side 观测位），不参与生成。

// 主线命中判定：词表刻意放宽（碎片/碑/乐台/歌者/三瓣/终塔/谱页/挂坠…），
// 目的是"能测"——AI 换种说法也不至于被误判成跑题。
const MAINLINE_RX = /碎片|石碑|断碑|乐台|歌者|三瓣|终端塔|终塔|归一|ELE-?XPLORER|谱页|挂坠|音符锁/i;
// 支线命中判定：按角色给各自线索的特征词（三岛都在里面）
const SIDE_RX = {
  luxi: /架子|图书室|挂坠|三音符|门锁|西翼/,
  aliu: /断桥|东翼|谱页|台阶|鼓点|西边/,
  lingyue: /ELE-?XPLORER|挂坠|谱页|合音|三个人的|终端塔/,
};

function mainlineHit(text) { return MAINLINE_RX.test(String(text || '')); }
function sideHit(text) {
  const s = String(text || '');
  return Object.keys(SIDE_RX).some((k) => SIDE_RX[k].test(s));
}

/**
 * 句数硬上限（缺陷1·B4：阿琉真机产了 4 句，超 UI/设计 ≤3 句硬上限）。
 * 判定口径与 qa/llm_real_acceptance.mjs 的 sentenceCount 完全一致：
 * /[。！？!?…]/ 每次命中算一个「句号级停顿」，"……" 记 2（宁可更严也不放行）。
 */
const MAX_SENTENCES = 3;
const SENT_BREAK_RX = /[。！？!?…]/;

/**
 * 按句末标点截断：≤max 个停顿时原样返回（不误伤正常短句），
 * 超过 max 则保留「前 max 个停顿及其内容」，丢掉其后所有内容。
 * 逐 code point 走，切点用 UTF-16 索引，保证与 slice 对齐。
 * @returns {string}
 */
function capToSentences(text, max) {
  const s = String(text || '');
  let marks = 0;
  let cutAt = -1;
  let pos = 0;
  for (const ch of s) {
    pos += ch.length;               // 本循环内 pos = 当前标点之后的 UTF-16 索引
    if (SENT_BREAK_RX.test(ch)) {
      marks += 1;
      if (marks === max) cutAt = pos; // 记住第 max 个停顿后的切点
    }
  }
  if (marks <= max) return s;       // 未超限：不动
  return s.slice(0, cutAt);         // 超限：截到前 max 个停顿（含标点）
}

/**
 * 后置回复校验：只限制句数并记录线索命中，不因缺少线索截短或补写台词。
 * @returns {{text:string, meta:{mainline:boolean, side:boolean, fixed:{mainline:boolean, side:boolean}}}}
 */
function validateReply(text, npc, seed = 0) {
  const src = String(text || '').trim();
  const fixed = { mainline: false, side: false };
  // 线索命中只作观测，不是放行条件；保留回应玩家的完整句数预算。
  const out = capToSentences(src, MAX_SENTENCES);
  return {
    text: out.slice(0, 260),
    meta: { mainline: mainlineHit(out), side: sideHit(out), fixed },
  };
}

/**
 * 本地兜底（离线/超时/降级共用）—— task-19：**不再是"关键词→定文"查表**。
 *
 * 旧实现是一条 if/else 关键词链（15 个分支，每支返回一句写死的话），
 * 问题：同一句话永远同一答、与记忆/关系/情绪无关、且被 buildMessages 当"已知线索"塞进 prompt。
 *
 * 现在：收集运行态（关系值 / 情绪 / 最近回合 / 已聊话题 / 世界事件）→
 * 交给 npc_reply_core 的 `localReplyFor()` 组合生成。
 * 因为变体种子含"关系档 + 情绪 + 意图 + 话题是否聊过 + 上一轮回答"，
 * **同一句话在不同进度下的回答不同**，离线也满足"回退基于记忆和上下文变化"。
 */
function localReply(npc, userText = '', opts = {}) {
  try {
    return localReplyFor(npc, userText, buildRuntimeContext(npc, opts));
  } catch (e) {
    // 生成核心异常时给一句安全的接话，绝不因为兜底失败把对话卡死
    console.warn('[dialogue] composeLocalReply 异常，退回最小接话:', e && e.message);
    return { text: '……（她看了你一眼，等你把话说完。）', meta: { mainline: false, side: false, degraded: true } };
  }
}

/** 收集运行态：浏览器侧唯一碰存储的地方，核心保持纯函数 */
function buildRuntimeContext(npc, opts = {}) {
  let stats = { trust: 0, favor: 0, combo: 0 };
  try { stats = loadStats(); } catch (e) { /* 存档不可用时用默认值 */ }

  let emotion = { dominant: 'calm', resonance: 0 };
  try {
    const e = getGirlEmotion(npc) || loadEmotion();
    if (e) emotion = { dominant: dominantOf(e), resonance: Number(e.resonance) || 0, keys: e };
  } catch (e) { /* 情绪不可用 → 平静 */ }

  let episodes = [];
  try {
    episodes = getTurns(npc).map((t) => ({
      user: t.user, reply: t.reply, intent: t.intent, emotion: t.emotion,
      entities: t.entities || [], topicId: t.topicId || '', at: t.at,
    }));
  } catch (e) { /* 记忆不可用 → 当首次深聊 */ }

  const topicsSeen = [];
  for (const t of episodes) if (t.topicId) topicsSeen.push(t.topicId);

  return {
    stats, emotion, episodes, topicsSeen,
    chronicle: chronicleFromFlags(),
    env: { island: opts.island || '', stage: opts.stage || '浮空岛探索', flags: flagNames() },
    seedExtra: opts.seedExtra || '',
    from: opts.from,
  };
}

/** 情绪对象 → 三个核心词之一（与 emotion.js 的 EMOTION_KEYS 对齐，取主导项） */
function dominantOf(e) {
  if (!e) return 'calm';
  if (typeof e.dominant === 'string') return e.dominant;
  const keys = e.keys || e;
  if (['joy', 'delight', 'sorrow', 'anger'].some((k) => Number(keys[k]))) {
    const ranked = ['joy', 'delight', 'sorrow', 'anger'].sort((a, b) => Math.abs(Number(keys[b]) || 0) - Math.abs(Number(keys[a]) || 0));
    const k = ranked[0];
    const v = Number(keys[k]) || 0;
    if (k === 'joy' || k === 'delight') return v >= 0 ? 'happy' : 'sad';
    return v >= 0 ? (k === 'anger' ? 'angry' : 'sad') : 'happy';
  }
  let best = 'calm';
  let bestV = -Infinity;
  for (const k of ['calm', 'happy', 'sad', 'afraid', 'tired', 'angry']) {
    const v = Number(keys[k]);
    if (Number.isFinite(v) && v > bestV) { bestV = v; best = k; }
  }
  return best;
}

/** 世界事件/线索的投影：只读已有 flags，不新增存档键 */
function chronicleFromFlags() {
  const out = [];
  let fl = {};
  try { fl = loadFlags() || {}; } catch (e) { fl = {}; }
  const table = [
    ['stele.home', '出生岛的断碑', /^parkour_.*clue|^stele/],
    ['west.pendant', '西翼的挂坠', /west|pendant/],
    ['east.sheet', '东翼的谱页', /east|sheet/],
    ['tower.gate', '终端塔的三音符门', /tower|lock|gate/],
    ['rhythm.done', '打歌关', /^rhythm/],
  ];
  for (const [id, label, rx] of table) {
    const seen = Object.keys(fl).some((k) => rx.test(k) && fl[k]);
    out.push({ id, label, seen });
  }
  return out;
}

function flagNames() {
  try { return Object.keys(loadFlags() || {}); } catch (e) { return []; }
}

const FLAG_KEY = 'bn_adv_flags';
const STATS_KEY = 'bn_adv_stats';   // { trust, favor, combo } 剧情维度

function loadFlags() {
  try { return JSON.parse(localStorage.getItem(FLAG_KEY) || '{}'); } catch (e) { return {}; }
}
function saveFlags(f) {
  try { localStorage.setItem(FLAG_KEY, JSON.stringify(f)); } catch (e) { /* 忽略 */ }
}
function loadStats() {
  try {
    const s = JSON.parse(localStorage.getItem(STATS_KEY) || 'null');
    if (s) return { trust: s.trust || 0, favor: s.favor || 0, combo: s.combo || 0 };
  } catch (e) { /* 忽略 */ }
  return { trust: 0, favor: 0, combo: 0 };
}
function saveStats(s) {
  try { localStorage.setItem(STATS_KEY, JSON.stringify(s)); } catch (e) { /* 忽略 */ }
}

/** 三人首遇剧本（每个少女一段，含 2 个分支） */
export const SCRIPTS = {
  luxi_first: {
    id: 'luxi_first',
    npc: 'luxi',
    lines: [
      {
        text: '「……你终于走进来了。」她合上手里的谱子，眼镜后的目光像在核对节拍。',
      },
      {
        text: '「这里不是给人散步的地方。说，你来做什么？」',
        choices: [
          { text: '我来找乐符。', next: 2, flag: 'luxi_honest' },
          { text: '只是路过。', next: 3, flag: 'luxi_cold' },
          { text: '（沉默地看着她）', next: 4, flag: 'luxi_silent' },
        ],
      },
      {
        text: '「……诚实得让人火大。」她别过头，「乐符不在这里。但你已经比大多数人走得远了。」',
        end: true,
        effect: { trust: 5 },
      },
      {
        text: '「『路过』的人不会爬那么高的桥。」她冷笑，「说谎之前先把喘息压平，小读者。」',
        end: true,
        effect: { trust: -3 },
      },
      {
        text: '「……原来你也会听。」她沉默了两秒，「那就听着——别把这里的声音弄丢。」',
        end: true,
        effect: { trust: 3 },
      },
    ],
  },

  aliu_first: {
    id: 'aliu_first',
    npc: 'aliu',
    lines: [
      { text: '「嘿！搭档！你也听见那段旋律了吧？」她从墙头翻下来，橘色卫衣晃了一下。' },
      {
        text: '「我跟你说，这地方的风是能打拍的！你信不信？」',
        choices: [
          { text: '信，我刚才听见了。', next: 2, flag: 'aliu_believe' },
          { text: '风不会打拍子。', next: 3, flag: 'aliu_deny' },
        ],
      },
      {
        text: '「对吧对吧！我就知道你会懂！」她一把把耳机塞给你，「来，跟着我燥一段！」',
        end: true,
        effect: { favor: 6 },
      },
      {
        text: '「……哦。」她压了压帽檐，声音低下去，「那你再听一遍。听完再说。」',
        end: true,
        effect: { favor: -2 },
      },
    ],
  },

  lingyue_first: {
    id: 'lingyue_first',
    npc: 'lingyue',
    lines: [
      { text: '「……旅人。」她倚在乐符雕塑旁，腕间风铃响了一声。' },
      {
        text: '「你走到这里，是为了找它，还是为了找她？」',
        choices: [
          { text: '找乐符。', next: 2, flag: 'lingyue_relic' },
          { text: '找「她」是谁？', next: 3, flag: 'lingyue_her' },
          { text: '我不知道。', next: 4, flag: 'lingyue_unknown' },
        ],
      },
      {
        text: '「……乐符只是形状。真正缺的那一块，在别人身上。」她轻轻摇头。',
        end: true,
        effect: { trust: 2 },
      },
      {
        text: '「（她抬眼看你，眼神忽然很像另一个人）……你迟早会知道的。别太急。」',
        end: true,
        flag: 'shared_memory_hint',
        effect: { trust: 6 },
      },
      {
        text: '「不知道也好。」她笑得很轻，「至少你还愿意承认。」',
        end: true,
        effect: { trust: 4 },
      },
    ],
  },

  // ============================================================
  // 二次对话（好感/信任达标后解锁，体现"关系会变"）
  // 参考扩展设定：三维度（好感 favor / 默契 combo / 信任 trust）
  // ============================================================
  luxi_second: {
    id: 'luxi_second',
    npc: 'luxi',
    lines: [
      { text: '「又来了。」她头也不抬，「这次总不会还是『路过』吧。」' },
      {
        text: '「……坐吧。我不常让人坐这儿。」',
        choices: [
          { text: '你耳朵……怎么了？', next: 2, flag: 'luxi_ask_ears' },
          { text: '我来听你弹琴。', next: 3, flag: 'luxi_listen' },
        ],
      },
      {
        text: '她沉默了很久。「演出事故。之后我就『听不见』了——不是聋，是听不出差别了。」\n「所以我才这么讨厌杂音。你懂吗。」',
        end: true,
        flag: 'luxi_past_revealed',
        effect: { trust: 12 },
      },
      {
        text: '「……听我弹琴的人，上一个已经走了。」\n她把手放在琴键上，没有按下去，「你要听，就别中途走。」',
        end: true,
        effect: { trust: 8, favor: 4 },
      },
    ],
  },

  aliu_second: {
    id: 'aliu_second',
    npc: 'aliu',
    lines: [
      { text: '「搭档！你也来找我？」她把吉他往背后一甩，笑得晃眼。' },
      {
        text: '「我一直在想一件事——你说，风真的会打拍子吗？」',
        choices: [
          { text: '会，我听见了。', next: 2, flag: 'aliu_wind_yes' },
          { text: '你希望它会吗？', next: 3, flag: 'aliu_wind_hope' },
        ],
      },
      {
        text: '「哈哈！我就知道！」她跳起来转了个圈，忽然停下，「……其实我小时候，我妈就这么说的。」\n「她说风会唱歌。我一直信。」',
        end: true,
        flag: 'aliu_mother_hint',
        effect: { favor: 10, trust: 6 },
      },
      {
        text: '她愣了一下，眼睛忽然红了。「……希望啊。」\n「我希望它会。因为如果风不会唱，那我这些年，就真的是在对着空气说话了。」',
        end: true,
        effect: { trust: 14 },
      },
    ],
  },

  lingyue_second: {
    id: 'lingyue_second',
    npc: 'lingyue',
    lines: [
      { text: '「旅人，你回来了。」她没有回头，风铃先响了一声。' },
      {
        text: '「我做了个梦。梦见三个人，在同一张谱子上写字。」\n「写完才发现——那是同一支笔。」',
        choices: [
          { text: '那三个人是谁？', next: 2, flag: 'lingyue_dream_who' },
          { text: '你怕吗？', next: 3, flag: 'lingyue_dream_fear' },
        ],
      },
      {
        text: '「我不知道名字。」她终于回头，「但我知道其中一个，脾气很坏，总说『杂音』。」\n「还有一个，笑得很大声。」\n「……我大概是那个，只会听的。」',
        end: true,
        flag: 'shared_memory_core',
        effect: { trust: 16 },
      },
      {
        text: '「怕。」她说得很轻，「怕梦醒之后，我还是一个人。」\n「可你来了。所以今晚，我不怕。」',
        end: true,
        effect: { trust: 10, favor: 6 },
      },
    ],
  },
};

export function createDialogue({ onFlag, onClose, onRapport, getEnvironment } = {}) {
  // ---------- DOM ----------
  // 结构与文案在这里；视觉全部在 adventure/adventure-ui.css（.adv-dlg* / .adv-avatar*）。
  // 保留 id：adv-dialogue / adv-dlg-avatar / adv-dlg-name / adv-dlg-text / adv-dlg-choices / adv-dlg-foot
  const root = document.createElement('div');
  root.id = 'adv-dialogue';
  root.className = 'adv-dlg-root';

  const box = document.createElement('div');
  box.className = 'adv-dlg';

  const head = document.createElement('div');
  head.className = 'adv-dlg__head';

  // 96px 圆形头像：表情图由 class 切换（adv-avatar--<角色> + adv-avatar--<情绪>），
  // 9 张真图 assets/ui/ui_face_<角色>_<情绪>_v1.png（律析无专属图 → 别名回落 duo）。
  const avatar = document.createElement('div');
  avatar.id = 'adv-dlg-avatar';
  avatar.className = 'adv-avatar';
  const avatarIni = document.createElement('span');
  avatarIni.className = 'adv-avatar__ini';   // 没有表情图时（石碑/无名角色）才显示首字
  avatar.appendChild(avatarIni);

  const idEl = document.createElement('div');
  idEl.className = 'adv-dlg__id';
  const nameEl = document.createElement('div');
  nameEl.id = 'adv-dlg-name';
  nameEl.className = 'adv-dlg__name';
  const roleEl = document.createElement('div');
  roleEl.id = 'adv-dlg-role';
  roleEl.className = 'adv-dlg__role';
  const moodDot = document.createElement('i');
  moodDot.className = 'adv-dlg__mood';
  const roleText = document.createElement('span');
  roleText.id = 'adv-dlg-roletext';
  roleText.textContent = '';
  roleEl.appendChild(moodDot);
  roleEl.appendChild(roleText);
  idEl.appendChild(nameEl);
  idEl.appendChild(roleEl);

  head.appendChild(avatar);
  head.appendChild(idEl);

  const textEl = document.createElement('div');
  textEl.id = 'adv-dlg-text';
  textEl.className = 'adv-dlg__text';

  const choicesEl = document.createElement('div');
  choicesEl.id = 'adv-dlg-choices';
  choicesEl.className = 'adv-dlg__choices';

  const foot = document.createElement('div');
  foot.id = 'adv-dlg-foot';
  foot.className = 'adv-dlg__foot';
  foot.textContent = footDefault();

  box.appendChild(head);
  box.appendChild(textEl);
  box.appendChild(choicesEl);
  box.appendChild(foot);
  root.appendChild(box);
  // 挂到 body；index.js 会把它收编进探索模式 wrap，退出时一起移除。
  document.body.appendChild(root);

  // ---------- 状态 ----------
  let script = null;
  let lineIdx = 0;
  let open = false;
  let typing = false;
  let typeTimer = 0;
  let fullText = '';
  let flags = loadFlags();
  const externalScripts = {};   // 外部注册的剧本（lore.js 提供）
  /**
   * 最近一次关闭记录：{ scriptId, reason }。
   * reason='end' 表示读到最后一行正常结束（上层据此进打歌小游戏），
   * 'external' 表示 Esc/走远/外部关闭（不算读完）。
   */
  let lastClose = null;

  // ---- 三选交互状态机：预选 → 回车暂定 → ↑↓ 仍可换 → 再回车确定 ----
  let cursor = 0;          // 当前光标所在选项
  let armed = false;       // 是否已"暂定"（第一次回车）
  let inputMode = false;   // 选项3打字框是否打开
  let onChoiceDone = null; // 选项3 回合结束后（回车继续时）要执行的回调
  // 选项3 的"回合"（见 submitFreeInput 里的状态机注释）。
  // 用对象而不是一个 inputBusy 布尔：需要同时记住 phase / 计时器 / 本次回复的 meta。
  let turn = null;
  let turnSeq = 0;
  let pendingAfterReply = null;   // 回复打完字、"回车继续"时要执行的剧本推进回调
  let typeDoneCb = null;          // 打字机自然打完后的回调（回车强制收尾也要走它）
  const lateReplies = [];         // 真 AI 迟到（回合已翻页/对话已关闭）→ 缓存，不回写 UI
  const sessionId = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
  let startEnvironment = {};

  function currentEnvironment() {
    let live = {};
    try { live = typeof getEnvironment === 'function' ? getEnvironment() || {} : {}; } catch (_) { /* 场景读取失败不打断 */ }
    const id = script && script.id || '';
    const npc = script && script.npc || '';
    const defaults = { luxi: 'home', aliu: 'mid', lingyue: 'high', yanchi: 'west', shuyan: 'east', gui: 'tower' };
    const island = live.island || startEnvironment.island || (script && script.island) || defaults[npc] || '';
    return {
      island, stage: live.stage || startEnvironment.stage || (script && script.stage) || id || '浮空岛探索',
      scriptId: id, flags: flagNames().filter((k) => loadFlags()[k]),
    };
  }

  function isDynamicConversation(line) {
    return !!(script && script.npc && !String(script.npc).startsWith('__')
      && script.id !== 'act3_final_choice' && script.mode !== 'scripted' && line.mode !== 'scripted');
  }

  // 剧情分支只贡献事实与结算；角色如何说由本轮生成，不再次显示定文回答。
  function finishBranch(ch) {
    if (!script) return;
    if (ch.flag) { flags[ch.flag] = true; saveFlags(flags); onFlag && onFlag(ch.flag, script.npc); }
    applyEffect(ch.effect, script.id + '#' + lineIdx + '>' + ch.next);
    const target = ch.next == null ? null : script.lines[ch.next];
    if (!target) { close('end', true); return; }
    lineIdx = ch.next;
    settleLine(target);
    if (target.end) close('end', true);
    else advanceTo(target.next != null ? target.next : ch.next + 1);
  }

  /** 当前是否有"选项3 回合"在飞（对外就是旧的 inputBusy 语义） */
  function isTurnPending() { return !!(turn && !turn.settled); }

  // 输入框（选项3专用，复用对话面板底部）
  const inputWrap = document.createElement('div');
  inputWrap.className = 'adv-dlg__inputwrap';
  const inputEl = document.createElement('input');
  inputEl.type = 'text';
  inputEl.placeholder = '输入你想说的话，回车发送…';
  inputEl.className = 'adv-input';
  const inputSend = document.createElement('button');
  inputSend.type = 'button';
  inputSend.textContent = '发送';
  inputSend.className = 'adv-send';
  inputWrap.appendChild(inputEl);
  inputWrap.appendChild(inputSend);
  box.appendChild(inputWrap);

  // ---------- 表情（按说话人 + 当前情绪切 3 档） ----------
  /** 角色别名：律析没有专属表情图 → 按既有契约回落 duo；未知角色（石碑/歌者）→ stone（无图，显示首字） */
  const FACE_ROLE_ALIAS = { luxi: 'duo', aliu: 'aliu', lingyue: 'lingyue' };
  const MOOD_LABEL = { calm: '平静', happy: '愉悦', sad: '难过' };
  const PERSONALITY_LABEL = { strict: '严谨', cheerful: '开朗', melancholy: '忧郁' };

  /**
   * 情绪 → 三档表情。兼容 emotion.js 的两种形状：
   *   {joy,anger,sorrow,delight,intimacy,...} 与 {key,value}。
   * （与 ui.js 的 faceMoodFromEmotion 同规则；这里自带一份，避免对话 UI 依赖音游 UI 模块）
   */
  function faceMoodFromEmotion(emotion) {
    if (!emotion) return 'calm';
    if (typeof emotion === 'object' && typeof emotion.key === 'string') {
      const key = emotion.key.toLowerCase();
      const val = Number(emotion.value) || 0;
      if (key === 'joy' || key === 'delight') return val >= 0 ? 'happy' : 'sad';
      if (key === 'sorrow' || key === 'anger') return val >= 0 ? 'sad' : 'happy';
      return 'calm';
    }
    if (typeof emotion === 'string') {
      const k = emotion.toLowerCase();
      if (k === 'happy' || k === 'joy' || k === 'delight') return 'happy';
      if (k === 'sad' || k === 'sorrow' || k === 'anger' || k === 'gloom') return 'sad';
      return 'calm';
    }
    if (typeof emotion !== 'object') return 'calm';
    let bestKey = ''; let bestVal = 0;
    for (const k of ['joy', 'delight', 'sorrow', 'anger']) {
      const v = Number(emotion[k]) || 0;
      if (Math.abs(v) > Math.abs(bestVal)) { bestKey = k; bestVal = v; }
    }
    if (!bestKey || Math.abs(bestVal) < 8) return 'calm';   // 情绪不明显 → 中性
    if (bestKey === 'joy' || bestKey === 'delight') return bestVal >= 0 ? 'happy' : 'sad';
    return bestVal >= 0 ? 'sad' : 'happy';
  }

  /** 取说话人当前的独立情绪（有独立档就用独立档，否则回落全局） */
  function moodOfNpc(npc) {
    const id = String(npc || '');
    let e = null;
    try {
      e = /^(luxi|aliu|lingyue)$/.test(id) ? getGirlEmotion(id) : loadEmotion();
    } catch (err) { e = null; }
    return faceMoodFromEmotion(e);
  }

  function npcInfo(npc) {
    const g = GIRLS[npc] || { name: npc, color: '#8ea2ff' };
    return { name: g.name, color: g.color, personality: g.personality || '' };
  }

  function paintLine() {
    const line = script.lines[lineIdx];
    const info = npcInfo(script.npc);
    const faceRole = FACE_ROLE_ALIAS[script.npc] || 'stone';
    const mood = moodOfNpc(script.npc);
    const hasFace = faceRole !== 'stone';
    // 头像：角色环色 class + 情绪表情 class；没有任何表情图时退回「首字 + 角色色」
    avatar.className = 'adv-avatar adv-avatar--' + faceRole
      + (hasFace ? ' adv-avatar--' + mood : '');
    avatarIni.textContent = hasFace ? '' : String(info.name || '').slice(0, 1);
    nameEl.textContent = info.name;
    roleText.textContent = (PERSONALITY_LABEL[info.personality] ? PERSONALITY_LABEL[info.personality] + ' · ' : '')
      + MOOD_LABEL[mood];

    fullText = line.text;
    textEl.textContent = '';
    typing = true;
    typeTimer = 0;
    typeDoneCb = null;   // 剧情台词的打字机不走"选项3回复"的回调
    let i = 0;
    clearInterval(paintLine._t);
    paintLine._t = setInterval(() => {
      i += 2;
      textEl.textContent = fullText.slice(0, i);
      if (i >= fullText.length) {
        clearInterval(paintLine._t);
        typing = false;
        renderChoices(line);
      }
    }, 16);
  }

  /** 三个槽位表达玩家立场；普通 NPC 的 1/2 也走动态生成，3 保留自由输入。 */
  function slotsOf(line) {
    const raw = (line.choices || []).slice();
    const slots = [];
    for (let i = 0; i < 2; i++) {
      slots.push(raw[i] ? { ...raw[i], __free: false, mode: raw[i].mode || (isDynamicConversation(line) ? 'dynamic' : 'scripted'), __slot: i + 1 }
        : { text: '（继续听她说）', next: lineIdx + 1, mode: 'dynamic', __free: false, __filler: true, __slot: i + 1 });
    }
    const third = raw[2];
    slots.push({
      text: third ? third.text : '……（输入你想说的话）',
      next: third ? third.next : undefined,
      flag: third && third.flag,
      __free: true,
    });
    return slots.slice(0, 3);
  }

  function renderChoices(line) {
    choicesEl.innerHTML = '';
    cursor = 0;
    armed = false;
    inputWrap.style.display = 'none';
    if (!line.choices || !line.choices.length) return;
    const slots = slotsOf(line);
    slots.forEach((ch, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'adv-choice' + (ch.__free ? ' is-free' : '');
      btn.dataset.index = String(idx);
      btn.textContent = (idx + 1) + '. ' + ch.text + (ch.__free ? '　✎' : '');
      // 鼠标点击：保持即时选择（键盘才走"暂定→确定"两段）
      btn.addEventListener('click', () => commitChoice(idx));
      choicesEl.appendChild(btn);
    });
    paintCursor();
  }

  /** 高亮当前光标；armed 时给"待确定"态（颜色/描边全在 CSS 的 .is-cursor / .is-armed） */
  function paintCursor() {
    const btns = choicesEl.querySelectorAll('.adv-choice');
    btns.forEach((btn, idx) => {
      const on = idx === cursor;
      btn.classList.toggle('is-cursor', on);
      btn.classList.toggle('is-armed', on && armed);
    });
  }

  /** 键盘操作选项：↑↓ 移动光标；数字键 1-3 直接定位；回车 暂定/确定 */
  function handleChoiceKey(k) {
    const line = script && script.lines[lineIdx];
    if (!line || !line.choices || !line.choices.length || inputMode) return false;
    const n = slotsOf(line).length;
    // 换选项**不重置 armed**：暂定后换一个再按回车就直接提交。
    // （旧实现里换选项会把 armed 打回 false，导致"换了选项后要按两次回车"，
    //   与指引里「↑↓ 预选 → 回车暂定 → 再回车确定」的说明不一致。）
    if (k === 'arrowup') { cursor = (cursor - 1 + n) % n; paintCursor(); return true; }
    if (k === 'arrowdown') { cursor = (cursor + 1) % n; paintCursor(); return true; }
    if (k >= '1' && k <= String(n)) { cursor = Number(k) - 1; paintCursor(); return true; }
    if (k === 'enter' || k === ' ') {
      if (!armed) { armed = true; paintCursor(); return true; }   // 第一次回车：暂定
      commitChoice(cursor);                                       // 第二次回车：确定
      return true;
    }
    return false;
  }

  /** 真正提交一个选项 */
  function commitChoice(idx) {
    if (!open || inputMode || turn) return;
    const line = script.lines[lineIdx];
    const slots = slotsOf(line);
    const ch = slots[idx];
    if (!ch) return;
    armed = false;
    if (ch.__free) {
      // 打开打字框
      inputMode = true;
      inputWrap.style.display = 'flex';
      inputEl.value = '';
      foot.textContent = '输入你想说的话 → 回车发送；Esc 取消输入';
      setTimeout(() => inputEl.focus(), 0);
      onChoiceDone = () => {
        if (isDynamicConversation(line)) { finishBranch(ch); return; }
        if (ch.flag) {
          flags[ch.flag] = true; saveFlags(flags);
          onFlag && onFlag(ch.flag, script.npc);
        }
        advanceTo(ch.next);
      };
      return;
    }
    // 普通 NPC 的选择只表达立场；硬剧情和显式 scripted 标注保留确定性分支。
    if (ch.mode === 'dynamic') {
      commitDynamicChoice(ch);
      return;
    }
    chooseNormal(ch);
  }

  /**
   * 动态选项：把 {text, intent, emotion} 当作本轮输入提交（走与打字相同的 AI 链路）。
   * 副作用（flag/effect）仍在本轮结束时照常落地，保证剧情推进不受影响。
   */
  function commitDynamicChoice(ch) {
    const from = 'slot' + (ch.__slot || 1);
    const inferred = classifyIntent(String(ch.text || ''), { from });
    const intent = ch.intent ? { ...inferred, kind: ch.intent, emotion: ch.emotion || inferred.emotion } : inferred;
    onChoiceDone = () => finishBranch(ch);
    inputMode = true;
    submitFreeInput(String(ch.text || ''), { intent, next: ch.next });
  }

  /** 取某个选项在 slots 里的下标（用于 from 标记） */
  function lidx(ch) {
    const line = script && script.lines[lineIdx];
    if (!line) return 0;
    const i = slotsOf(line).indexOf(ch);
    return i < 0 ? 0 : i;
  }

  function chooseNormal(ch) {
    if (ch.flag) {
      flags[ch.flag] = true;
      saveFlags(flags);
      onFlag && onFlag(ch.flag, script.npc);
    }
    if (ch.effect) applyEffect(ch.effect, script.id + '#' + lineIdx + '>' + ch.next);
    advanceTo(ch.next);
  }

  // 提交路径加固：不从闭包里的 inputEl 单点取文本。
  // 原因（实测踩过）：对话面板可能被重建 / 事件可能来自被替换过的输入框，
  // 这时闭包变量还指向旧节点，读到的 value 是空 → 提交被静默吞掉（表现为"按回车没反应"）。
  // 所以优先读 inputWrap 里当前真实存在的输入框，再退回闭包变量，最后才用事件源的值。
  function currentInputText() {
    const el = inputWrap.querySelector('input');
    if (el && typeof el.value === 'string') return el.value;
    return String((inputEl && inputEl.value) || '');
  }

  function onFreeInputKey(e) {
    const k = String((e && e.key) || '').toLowerCase();
    if (k === 'enter') {
      e.preventDefault(); e.stopPropagation();
      const fromTarget = (e.target && typeof e.target.value === 'string') ? e.target.value : null;
      submitFreeInput(fromTarget != null ? fromTarget : currentInputText());
      return;
    }
    if (k === 'escape') { e.preventDefault(); e.stopPropagation(); cancelFreeInput(); }
  }

  inputSend.addEventListener('click', () => submitFreeInput(currentInputText()));
  inputEl.addEventListener('keydown', onFreeInputKey);
  // 双保险：在容器上再挂一层委托，任何后加入/替换的输入框也能提交
  inputWrap.addEventListener('keydown', onFreeInputKey);
  // 鼠标点台词区 = 回车推进；点在选项/输入框上交给它们自己处理
  box.addEventListener('click', (e) => {
    if (!open || choicesEl.contains(e.target) || inputWrap.contains(e.target)) return;
    const line = script && script.lines[lineIdx];
    if (!turn && !typing && line && line.choices && line.choices.length) return;
    next();
  });

  // ------------------------------------------------------------
  // 选项3 回合状态机
  //   thinking  (0ms)          显示"她正在想…"打字态，AI 请求同时在飞，输入不阻塞
  //   draft     (1.2s)         真 AI 还没回 → 先用本地素材给一句话，玩家不用干等
  //   degraded  (8s)           仍是草稿 → meta.degraded = true（正式降级，并留日志）
  //   ai        (AI 到达)      用真 AI 文本替换草稿，跑后置主线校验，meta.degraded = false
  //   local     (失败/超时)    保留本地兜底，meta.reason 记录 http(timeout)/503/network…
  // 任何阶段玩家按回车都能继续（= 放弃等待），迟到回复只进 lateReplies + 记忆，不改 UI。
  // ------------------------------------------------------------

  function clearTurnTimers(t) {
    if (!t) return;
    clearTimeout(t.draftT); clearTimeout(t.degradeT); clearInterval(t.dotsT);
    t.draftT = 0; t.degradeT = 0; t.dotsT = 0;
  }

  function paintThinking(t) {
    clearInterval(paintLine._t);
    clearInterval(t.dotsT);
    typing = false;
    typeDoneCb = null;
    fullText = '';
    textEl.textContent = '她正在想…';
    let n = 0;
    t.dotsT = setInterval(() => {
      if (turn !== t || t.phase !== 'thinking') { clearInterval(t.dotsT); t.dotsT = 0; return; }
      textEl.textContent = '她正在想' + '…'.repeat((n % 3) + 1);
      n += 1;
    }, 300);
    foot.textContent = '她正在想…（回车可跳过等待，先用现有线索回答）';
  }

  /** 打字机显示一段回复；自然打完（或被回车收尾）后执行 onDone */
  function typeReply(text, onDone) {
    clearInterval(paintLine._t);
    fullText = String(text || '');
    textEl.textContent = '';
    typing = true;
    typeDoneCb = onDone || null;
    let i = 0;
    paintLine._t = setInterval(() => {
      i += 2;
      textEl.textContent = fullText.slice(0, i);
      if (i >= fullText.length) {
        clearInterval(paintLine._t);
        typing = false;
        const cb = typeDoneCb;
        typeDoneCb = null;
        choicesEl.innerHTML = '';
        if (cb) cb();
      }
    }, 16);
  }

  /** 回车强制收尾当前打字机（并触发它的回调，避免"跳过打字"丢掉后续剧情） */
  function finishType() {
    clearInterval(paintLine._t);
    textEl.textContent = fullText;
    typing = false;
    const cb = typeDoneCb;
    typeDoneCb = null;
    if (cb) cb();
  }

  /** 保留当前剧情分支，让玩家能在同一次交谈中追问，也能照常继续剧情。 */
  function renderReplyActions(t) {
    if (turn !== t || !open || inputMode) return;
    choicesEl.innerHTML = '';
    const follow = document.createElement('button');
    follow.type = 'button';
    follow.className = 'adv-choice is-free';
    follow.textContent = '继续追问　✎';
    follow.addEventListener('click', () => {
      if (turn !== t) return;
      clearTurnTimers(t);
      t.abandoned = true; // 原请求若迟到，只进缓存，不能覆盖追问输入。
      onChoiceDone = t.done;
      turn = null;
      pendingAfterReply = null;
      inputMode = true;
      inputWrap.style.display = 'flex';
      inputEl.value = '';
      choicesEl.innerHTML = '';
      foot.textContent = '输入你想追问的话 → 回车发送；Esc 返回选项';
      inputEl.focus();
    });
    const proceed = document.createElement('button');
    proceed.type = 'button';
    proceed.className = 'adv-choice';
    proceed.textContent = '继续剧情';
    proceed.addEventListener('click', () => next());
    choicesEl.appendChild(follow);
    choicesEl.appendChild(proceed);
  }

  /** 把本地草稿真正"上屏"（草稿文本在提交时已算好，这里只切 phase + 播放打字机） */
  function applyDraft(t, why) {
    if (!t || t.settled) return;
    clearInterval(t.dotsT); t.dotsT = 0;
    clearTimeout(t.draftT); t.draftT = 0;
    if (!t.text) t.text = localReply(t.npc, t.user).text;   // 兜底：理论上提交时已填好
    t.phase = 'draft';
    t.source = 'local';
    t.wasDraft = true;
    t.meta = { ...t.meta, degraded: false, provisional: true, pending: true, onScreen: true, draftBy: why };
    typeReply(t.text, () => renderReplyActions(t));
    foot.textContent = '（她正斟酌措辞……稍后补充）　回车继续';
    logAi('draft', {
      id: t.id, by: why, ms: Math.round(nowMs() - t.t0),
      mainline: t.meta.mainline, side: t.meta.side,
    });
  }

  /** 8s 仍没等到真 AI → 正式标记降级 */
  function markDegraded(t) {
    if (!t || t.settled) return;
    t.phase = 'degraded';
    t.meta = { ...t.meta, degraded: true, provisional: true, pending: true };
    foot.textContent = '她还在想…（先用本地台词顶上）　回车继续';
    logAi('degrade', { id: t.id, ms: Math.round(nowMs() - t.t0), reason: 'still_pending' });
  }

  /** 回车跳过等待 */
  function skipWait() {
    const t = turn;
    if (!t || t.settled) return;
    clearTimeout(t.degradeT); t.degradeT = 0;
    applyDraft(t, 'skip');
    logAi('skip', { id: t.id, ms: Math.round(nowMs() - t.t0) });
  }

  /** 记一轮对话到 localStorage（每 NPC 维度隔离，上限 6 轮） */
  function recordMemory(t, v, source, upgraded) {
    try {
      // task-19：把"这一轮想干什么"也记进记忆——下一轮生成据此变化（承接/换角度），
      // 这是"回退也要基于记忆变化"的数据基础。缺少时留空，不影响旧档。
      const intentInfo = t.intent || classifyIntent(t.user || '');
      const stat = rememberTurn(t.npc, {
        at: t.at,
        turnId: t.memoryId,
        environment: t.environment,
        user: t.user,
        reply: String((v && v.text) || '').slice(0, 120),
        source,
        mainline: !!(v && v.meta && v.meta.mainline),
        side: !!(v && v.meta && v.meta.side),
        degraded: !!(v && v.meta && v.meta.degraded),
        upgraded: !!upgraded,
        intent: intentInfo && intentInfo.kind ? intentInfo.kind : '',
        emotion: intentInfo && intentInfo.emotion ? intentInfo.emotion : '',
        entities: (intentInfo && intentInfo.labels ? intentInfo.labels : []).slice(0, 3),
        topicId: (intentInfo && intentInfo.topics && intentInfo.topics[0]) ? intentInfo.topics[0] : '',
      });
      logAi('memory', { id: t.id, npc: t.npc, turns: stat.turns, total: stat.total, key: MEMORY_KEY });
    } catch (e) {
      logAi('memory_fail', { id: t.id, err: String((e && e.message) || e) });
    }
  }

  /** 真 AI 到达（成功/失败都走这里）：定稿当前回合，或存为迟到缓存 */
  function onAiArrived(t, r) {
    const ok = !!(r && r.ok);
    const ms = Math.round((r && r.ms) || (nowMs() - t.t0));
    const v = ok ? validateReply(r.text, t.npc, t.id) : null;
    const sameTurn = (turn === t) && open && !t.abandoned
      && t.scriptId === (script && script.id) && t.lineIdx === lineIdx;

    if (!sameTurn) {
      // 回合已翻页 / 对话已关闭：记为"下一条缓存"，不改 UI（按需求：替换或追加/缓存）
      const cached = {
        id: t.id, npc: t.npc, user: t.user, ok, kind: (r && r.kind) || 'late',
        status: (r && r.status) || 0, ms, text: v ? v.text : '', at: Date.now(),
      };
      lateReplies.push(cached);
      while (lateReplies.length > 8) lateReplies.shift();
      if (v) recordMemory(t, v, 'ai', true);
      logAi('late', { id: t.id, ok, kind: cached.kind, status: cached.status, ms, npc: t.npc });
      return;
    }

    clearTurnTimers(t);
    t.settled = true;
    t.latencyMs = ms;
    const line = script && script.lines[lineIdx];

    if (v) {
      t.phase = 'ai';
      t.source = 'ai';
      t.text = v.text;
      t.upgraded = !!t.wasDraft;
      t.meta = {
        mainline: v.meta.mainline, side: v.meta.side, degraded: false,
        provisional: false, pending: false, fixed: v.meta.fixed,
        http: (r && r.status) || 0, latencyMs: ms, upgraded: t.upgraded,
        route: (r && r.route) || null,
      };
      if (line) line.__aiReply = v.text;   // 兼容旧的读取方
      typeReply(v.text, () => { pendingAfterReply = t.done; renderReplyActions(t); });
      foot.textContent = '回车继续';
      recordMemory(t, v, 'ai', t.upgraded);
      logAi('ok', {
        id: t.id, npc: t.npc, ms, http: r.status, chars: v.text.length,
        mainline: v.meta.mainline, side: v.meta.side, fixed: v.meta.fixed, upgraded: t.upgraded,
      });
      return;
    }

    // 失败分类：http(含 503) / timeout / network / backend / empty —— 全部落本地兜底 + 留痕
    // 注意 t.text 在提交时就已填好（provisional 草稿），所以这里不能只判断"有没有文本"，
    // 还要判断这段草稿**是否已经上屏**：没上屏（还在"她正在想…"）就得把它显示出来。
    if (!t.meta || t.meta.onScreen !== true) {
      if (!t.text) t.text = localReply(t.npc, t.user).text;
      typeReply(t.text, () => { pendingAfterReply = t.done; renderReplyActions(t); });
    } else {
      pendingAfterReply = t.done;
    }
    t.phase = 'local';
    t.source = 'local';
    t.meta = {
      ...t.meta, degraded: true, provisional: false, pending: false, onScreen: true,
      reason: (r && r.kind) || 'unknown', http: (r && r.status) || 0,
      latencyMs: ms, detail: (r && r.detail) || '',
      route: (r && r.route) || null,
    };
    if (line) line.__aiReply = t.text;
    foot.textContent = '回车继续';
    recordMemory(t, { text: t.text, meta: t.meta }, 'local', false);
    logAi('fail', {
      id: t.id, npc: t.npc, kind: (r && r.kind) || 'unknown',
      status: (r && r.status) || 0, ms, detail: (r && r.detail) || '',
    });
  }

  /**
   * 选项3 提交：立刻进打字态，AI 请求完全异步（不 await、不卡输入、不阻塞对话）。
   * @param {string} [explicitText] 事件源带来的文本（优先级最高，见 onFreeInputKey 的说明）
   */
  function submitFreeInput(explicitText, intentOpts = {}) {
    if (!inputMode) return;
    const raw = (explicitText != null) ? String(explicitText) : currentInputText();
    const text = raw.trim();
    if (!text) { inputEl.focus(); return; }
    const npc = script ? script.npc : '';
    const done = onChoiceDone;
    onChoiceDone = null;
    // 立刻收起输入框（玩家可以继续按回车/方向键，不会被"等 AI"卡住）
    inputMode = false;
    inputWrap.style.display = 'none';
    inputEl.disabled = false;
    inputSend.disabled = false;
    inputEl.value = '';
    choicesEl.innerHTML = '';

    turnSeq += 1;
    // 关键：**提交瞬间**就把本地兜底文本算好并写进 turn.text。
    // 为什么不让它等 draftMs 的定时器再生成：定时器是宏任务，主线程被长任务占住时会被推迟
    // （实测压到过的场景：AI 1515ms 回来，而 1200ms 的草稿定时器还没跑）。
    // 基线 QA（parkour_new_qa 第 6 项）只等 4800ms 就断言 aiReply 非空，
    // 所以"非空"必须是**同步成立**的确定性事件，不能挂在定时器上。
    //   显示层：draftMs 之前仍显示"她正在想…"（phase='thinking'），玩家不会看到半成品；
    //   aiReply：此刻已有文本（provisional=true），只是还没上屏。
    const digest = memoryDigest(npc);
    const turnIntent = intentOpts.intent || classifyIntent(text, { from: 'slot3' });
    const environment = currentEnvironment();
    const runtime = buildRuntimeContext(npc, environment);
    runtime.env = environment;
    runtime.seedExtra = JSON.stringify(environment.flags);
    const frame = buildContextFrame({ npc, ...runtime, intent: turnIntent });
    frame.term = termOf(npc, CHAR_CARDS[npc]);
    const preLocal = composeLocalReply(frame);
    const t = {
      id: turnSeq, memoryId: sessionId + ':' + turnSeq, at: Date.now(), environment,
      npc, user: String(text).slice(0, 120), t0: nowMs(),
      phase: 'thinking', text: preLocal.text, source: 'local', latencyMs: null,
      settled: false, upgraded: false, wasDraft: false, abandoned: false,
      meta: { ...preLocal.meta, degraded: false, provisional: true, pending: true, onScreen: false },
      scriptId: script ? script.id : null, lineIdx,
      done: done || null, draftT: 0, degradeT: 0, dotsT: 0,
      intent: turnIntent,                      // ← 供 recordMemory 用
    };
    turn = t;
    // 提交即保存同一回合，离开/断网/追问时都不会丢失；AI 到达按 memoryId 升级。
    recordMemory(t, preLocal, 'local', false);
    paintThinking(t);

    logAi('submit', {
      id: t.id, npc, chars: String(text).length,
      historyTurns: getTurns(npc).length, digestLines: digest ? digest.split('\n').length : 0,
      timing: { ...AI_TIMING, hardMs: hardTimeoutMs() },
    });

    // 草稿点（默认 8s）：先给草稿，别让玩家干等
    t.draftT = setTimeout(() => { if (turn === t && !t.settled) applyDraft(t, 'timer'); }, timingGet('draftMs', AI_TIMING.draftMs));
    // 降级点（默认同样 8s）：正式标记 degraded
    t.degradeT = setTimeout(() => { if (turn === t && !t.settled) markDegraded(t); }, timingGet('degradeMs', AI_TIMING.degradeMs));

    // 真 AI：不 await —— 到达后由 onAiArrived 决定替换 / 缓存
    const freeChoice = slotsOf(script.lines[lineIdx])[2];
    const branchIndex = intentOpts.next != null ? intentOpts.next : freeChoice && freeChoice.next;
    requestAiReply(npc, text, {
      ...environment, digest, frame, stats: runtime.stats, emotion: runtime.emotion,
      situation: script && script.lines[lineIdx] && script.lines[lineIdx].text,
      branchFacts: script && branchIndex != null && script.lines[branchIndex] ? script.lines[branchIndex].text : '',
    })
      .then((r) => onAiArrived(t, r))
      .catch((e) => onAiArrived(t, {
        ok: false, kind: 'exception', status: 0,
        ms: Math.round(nowMs() - t.t0), detail: String((e && e.message) || e),
      }));
  }

  function cancelFreeInput() {
    inputMode = false;
    clearTurnTimers(turn);
    turn = null;
    inputWrap.style.display = 'none';
    inputEl.disabled = false;
    inputSend.disabled = false;
    onChoiceDone = null;
    const line = script && script.lines[lineIdx];
    if (line) renderChoices(line);   // 回到选项
  }

  function applyEffect(effect, key) {
    if (!effect) return;
    const stats = loadStats();
    let rapport = 0;
    for (const [k, v] of Object.entries(effect)) {
      const n = Number(v) || 0;
      if (k === 'trust' || k === 'favor' || k === 'combo') {
        stats[k] = Math.max(0, Math.min(100, (stats[k] || 0) + n));
      }
      if (k === 'trust' || k === 'favor') rapport += n;
      flags['__' + k] = (Number(flags['__' + k]) || 0) + n;
    }
    // 同一句台词的共鸣只结算一次：二次对话可以重读，但不能靠重读刷共鸣
    const onceKey = key && '__reso:' + key;
    if (rapport && script && onRapport && onceKey && !flags[onceKey]) {
      flags[onceKey] = true;
      // 第三参传剧本 id：上层可按剧本来源过滤（如第三幕抉择不计共鸣）。旧调用方两参签名不受影响。
      try { onRapport(script.npc, rapport, script.id); } catch (e) { /* 上层失败不影响对话 */ }
    }
    saveStats(stats);
    saveFlags(flags);
  }

  /** 结算一句非选项台词：写 flag + 应用 effect（回车推进与 Esc 关闭共用） */
  function settleLine(line) {
    if (!line) return;
    if (line.flag) { flags[line.flag] = true; saveFlags(flags); onFlag && onFlag(line.flag, script.npc); }
    applyEffect(line.effect, script.id + '#' + lineIdx);
  }

  // 对外兼容：choose(idx) 直接提交某槽位（测试/诊断口用）
  function choose(idx) {
    const line = script && script.lines[lineIdx];
    if (!line) return false;
    if (inputMode || (line.choices && line.choices.length)) {
      if (line.choices && line.choices.length) { commitChoice(idx); return true; }
    }
    return false;
  }

  function advanceTo(nextIdx) {
    if (nextIdx === undefined || nextIdx === null) return close();
    if (nextIdx >= script.lines.length) return close('end');
    lineIdx = nextIdx;
    paintLine();
  }

  /**
   * 统一的"确认/推进"入口（键盘空格、回车都走这里）：
   *   选项3 回合未定稿 → 跳过等待 / 收尾打字 / 直接继续；
   *   回复已定稿但还在打字 → 收尾；等待"回车继续" → 执行剧本后续；
   *   有选项 → 交给选项状态机；否则 → 下一行。
   */
  function next() {
    if (!open) return false;

    // ---- 选项3 回合还没定稿：回车 = 跳过等待（不被慢上游卡住） ----
    if (turn && !turn.settled) {
      if (turn.phase === 'thinking') { skipWait(); return true; }
      if (typing) { finishType(); return true; }
      const cb = turn.done;
      turn.done = null;
      turn.abandoned = true;       // 之后真 AI 回来只进 lateReplies，不改 UI
      clearTurnTimers(turn);
      turn = null;
      pendingAfterReply = null;
      foot.textContent = footDefault();
      if (cb) cb();
      return true;
    }

    // ---- 选项3 回合已定稿：先收尾打字，再"回车继续" ----
    if (turn && turn.settled) {
      if (typing) { finishType(); return true; }
      if (pendingAfterReply) {
        const cb = pendingAfterReply;
        pendingAfterReply = null;
        turn = null;
        foot.textContent = footDefault();
        cb && cb();
        return true;
      }
      // 已看完且没有后续 → 落到下面常规推进
    }

    if (inputMode) return false;   // 输入框自己处理回车
    if (typing) {
      finishType();
      renderChoices(script.lines[lineIdx]);
      return true;
    }
    const line = script.lines[lineIdx];
    if (line.choices && line.choices.length) return handleChoiceKey('enter');  // 选项两段确认
    settleLine(line);
    if (line.end) return close('end', true);
    advanceTo(lineIdx + 1);
    return true;
  }

  /** 方向键 / 数字键转发给选项状态机（index.js 的 onKey 调用） */
  function move(k) {
    if (!open) return false;
    return handleChoiceKey(k);
  }

  function start(scriptId, environment = {}) {
    const s = SCRIPTS[scriptId] || externalScripts[scriptId];
    if (!s) { console.warn('[dialogue] 未知剧本', scriptId); return false; }
    script = s;
    startEnvironment = environment && typeof environment === 'object' ? { ...environment } : {};
    onChoiceDone = null;
    flags = loadFlags();
    lineIdx = 0;
    open = true;
    cursor = 0; armed = false;
    clearTurnTimers(turn);
    turn = null;
    inputMode = false; pendingAfterReply = null; typeDoneCb = null;
    inputWrap.style.display = 'none';
    inputEl.value = '';
    foot.textContent = footDefault();
    root.style.display = 'block';
    paintLine();
    return true;
  }

  /**
   * 关闭对话。
   * @param {'end'|'external'} [reason] end = 读到最后一行正常结束；external = Esc/走远/外部关闭。
   * 记录原因是给上层用的：只有「读完首遇剧本」才该进打歌小游戏，
   * 中途按 Esc 退出的不算（否则玩家一按 Esc 就被塞进小游戏，很突兀）。
   */
  function close(reason = 'external', settled = false) {
    // 已经读到收尾台词再按 Esc：剧情奖励照发（不算"读完"，上层不会因此塞进打歌小游戏）
    if (!settled && script && open) {
      const line = script.lines[lineIdx];
      if (line && line.end && !(line.choices && line.choices.length)) settleLine(line);
    }
    lastClose = { scriptId: script ? script.id : null, reason, at: Date.now() };
    open = false;
    clearInterval(paintLine._t);
    root.style.display = 'none';
    choicesEl.innerHTML = '';
    inputWrap.style.display = 'none';
    inputMode = false; pendingAfterReply = null;
    // 停掉回合计时器（在飞的真 AI 请求不 abort：让它跑完进 lateReplies + 记忆，
    // 这样玩家下次进来时她"还记得上次说过什么"）
    clearTurnTimers(turn);
    script = null;
    onClose && onClose();
    return true;
  }

  /**
   * 把回合/旧字段统一成一个"回复视图"。
   * 关键兼容点：返回的是 **String 包装对象**（new String(text)），不是普通对象 ——
   *   · state().dialogue.aiReply.meta.{mainline,side,degraded} 可以直接读（对象属性）
   *   · 在字符串上下文里它自动退化成台词本身，所以
   *       `!!aiReply`、`/碎片/.test(aiReply)`、`'『' + aiReply + '』'`
   *     这些老写法都不用改；
   *   · JSON.stringify 时 String 包装会序列化成**纯字符串**，
   *     所以 `JSON.stringify(state())` 里 aiReply 仍然是原来的字符串形态。
   *   另给 aiText / aiReplyMeta 两个平铺字段，方便不想碰包装对象的调用方。
   */
  function replyView() {
    let textStr = '';
    let meta = null;
    let source = 'pending';
    let phase = 'none';
    let pending = false;
    let latencyMs = null;
    let upgraded = false;
    if (turn) {
      // 只在"草稿已上屏"（phase 不再是 thinking）时对外暴露 aiReply。
      // 原因有两个，都踩过：
      //   1) index.js 用 `!dialogue.state().aiReply` 当作"走远自动关对话"的门控，
      //      若 thinking 阶段就返回非空对象，这个门会永久关死（parkour_new_qa 第 8 项会红）。
      //   2) 语义上此刻屏幕上还是"她正在想…"，不该说"她已经有回答了"。
      // 但"过了 draftMs 一定非空"仍然成立：state() 里有惰性兜底会先把草稿落下（见上）。
      if (turn.phase === 'thinking') return null;
      textStr = turn.text || '';
      meta = { ...turn.meta };
      source = turn.source || 'pending';
      phase = turn.phase;
      pending = !turn.settled;
      latencyMs = turn.latencyMs;
      upgraded = !!turn.upgraded;
    } else {
      const l = script && script.lines[lineIdx];
      const legacy = l && l.__aiReply;
      if (!legacy) return null;
      textStr = String(legacy);
      meta = { mainline: mainlineHit(textStr), side: sideHit(textStr), degraded: false };
      source = 'legacy';
      phase = 'legacy';
    }
    const box = new String(textStr);   // eslint-disable-line no-new-wrappers
    box.text = textStr;
    box.source = source;
    box.phase = phase;
    box.pending = pending;
    box.latencyMs = latencyMs;
    box.upgraded = upgraded;
    box.meta = meta || { mainline: false, side: false, degraded: false };
    // 额外把 phase 也放进 meta：QA 与诊断喜欢写成 `aiReply.meta.phase`
    // （parkour_new_qa 第 6 项的护栏就是按这个字段判"草稿相位什么时候出现"）。
    // 只增不改：box.phase 仍在，meta.phase 是同一个值。
    //
    // ⚠️ 字段契约（2026-11-17 补记，别再踩）：
    //   state().dialogue.aiReply.phase       ← 一直存在
    //   state().dialogue.aiReply.meta.phase  ← 2026-11-17 才补上（此前**不存在**）
    //   后果：外部 QA 里 `phase === 'degraded'` 的判定曾长期恒为 false（死代码），
    //         实际只靠 `ai && !busy` 兜底，所以"降级是否真的触发"从没人验过。
    //   教训：跨模块约定必须落在代码里，只存在于双方口头假设里的字段名一定会翻车。
    box.meta.phase = phase;
    return box;
  }

  function state() {
    const line = script && script.lines[lineIdx];
    // 惰性兜底：草稿点到了但定时器还没跑（主线程被长任务占住时，setTimeout 会被推迟，
    // 实测压到过 3.2s 才落稿）——读状态时顺手把草稿落下去，保证"过了 draftMs 就一定非空"。
    if (turn && !turn.settled && turn.phase === 'thinking'
      && (nowMs() - turn.t0) >= timingGet('draftMs', AI_TIMING.draftMs)) {
      applyDraft(turn, 'lazy');
    }
    const reply = replyView();
    return {
      open,
      scriptId: script ? script.id : null,
      lineIdx,
      typing,
      choices: line ? slotsOf(line).map((c) => c.text) : [],
      cursor, armed, inputMode,
      inputBusy: isTurnPending(),            // 旧字段语义保留：真 AI 还没定稿就是 true
      thinking: !!(turn && turn.phase === 'thinking'),
      aiPhase: turn ? turn.phase : null,
      text: textEl.textContent,
      aiReply: reply,
      aiText: reply ? String(reply) : null,
      aiReplyMeta: reply ? { ...reply.meta } : null,
      aiLog: AI_LOG.slice(-20).map((e) => ({ ...e })),
      lateReplies: lateReplies.map((e) => ({ ...e })),
      memory: memoryStats(),
      flags: { ...flags },
      stats: loadStats(),
      lastClose: lastClose ? { ...lastClose } : null,
    };
  }

  return {
    el: root,
    start,
    close,
    next,
    choose,
    move,
    state,
    get isOpen() { return open; },
    flags: () => ({ ...flags }),
    stats: () => loadStats(),
    /** 选项3 的时间轴常量（QA 与 UI 提示共用，避免两套数字） */
    aiTiming: () => ({ ...AI_TIMING }),
    /** 最近的对话 AI 日志（含 fail/degrade/timeout 分类） */
    aiLog: () => AI_LOG.slice(),
    /** 迟到的真 AI 回复（回合已翻页/已关闭，只缓存不改 UI） */
    lateReplies: () => lateReplies.map((e) => ({ ...e })),
    /** 上下文记忆概况（键名 / 条数 / 每 NPC 分布） */
    memory: () => memoryStats(),
    /** 最近一次关闭记录（scriptId + reason：end=读完 / external=中途关闭） */
    lastClose: () => (lastClose ? { ...lastClose } : null),
    /** 注册外部剧本（lore.js 的三幕剧本） */
    registerScripts: (map) => {
      Object.assign(externalScripts, map || {});
      return Object.keys(externalScripts).length;
    },
    /** 直接读一段文本（石碑/编年史），复用对话 UI */
    readText: (title, text, npcName = '石碑') => {
      externalScripts['__read__'] = {
        id: '__read__',
        npc: '__stone__',
        lines: [{ text: '【' + title + '】\n' + text, end: true }],
      };
      // 临时覆盖 npc 显示名
      GIRLS.__stone__ = { name: npcName, color: '#8b96c4' };
      return start('__read__');
    },
    /** 外部增加数值（拾取/攀爬等行为驱动默契值） */
    addStat: (key, delta) => {
      const s = loadStats();
      if (!(key in s)) return s;
      s[key] = Math.max(0, Math.min(100, (s[key] || 0) + Number(delta || 0)));
      saveStats(s);
      return s;
    },
  };
}
