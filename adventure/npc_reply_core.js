/**
 * ============================================================================
 * adventure/npc_reply_core.js —— NPC 回答生成核心（零 DOM / 零存储 / 纯函数）
 * ----------------------------------------------------------------------------
 * task-19 · 动态记忆驱动回答的**唯一生成核心**。
 *
 * 为什么要独立成模块（而不是放在 dialogue.js 里）：
 *   · 浏览器侧 `adventure/dialogue.js` 与 Node 侧 `mcp/npc_core.mjs` 都需要同一套生成逻辑；
 *   · 但 `dialogue.js` 顶层依赖 DOM，`mcp/npc_core.mjs` 无法 import（历史原因它手工移植了一份，
 *     于是出现了**两套固定回答表**并存，且必然漂移）；
 *   · 所以把"纯逻辑"抽到本文件：**不碰 document / localStorage / fs / 网络**，
 *     两侧各自 import 同一份，定文表全仓只剩零处。
 *
 * 三类导出：
 *   1. `classifyIntent()`  —— 玩家输入 → 意图/情绪/实体（只作**输入语义**，不决定答案）
 *   2. `buildContextFrame()` —— 四层记忆组装成一个可序列化 frame（身份/关系/情绪/事件/回合/意图）
 *   3. `composeLocalReply()` —— 由 frame **组合生成**回答（离线兜底；同一句话在不同状态/记忆下回答不同）
 *
 * 设计要点：
 *   · **没有任何"整句定文表"**：只有"片段池"（开场/承接/主体/收束）+ 组合规则；
 *   · 变体选择种子 = hash(npc + intent + emotion + 关系档 + 记忆摘要实体)，
 *     所以"状态变了 / 聊过的东西变了" → 回答跟着变，而不是同句同答；
 *   · 与最近 2 轮 reply 做相似度去重，撞车换变体；
 *   · 输出仍受 `MAX_SENTENCES=3` 硬约束（与 UI/QA 口径一致）。
 * ============================================================================
 */

import { CHAR_CARDS } from '../story_bible.js';

/** 句号级停顿上限（与 dialogue.js 的 MAX_SENTENCES 保持同一口径） */
export const MAX_SENTENCES = 3;
const SENT_BREAK_RX = /[。！？!?…]/;

/** 按句末标点截断（与 dialogue.js capToSentences 口径逐字一致） */
export function capToSentences(text, max = MAX_SENTENCES) {
  const s = String(text || '');
  let marks = 0;
  let cutAt = -1;
  let pos = 0;
  for (const ch of s) {
    pos += ch.length;
    if (SENT_BREAK_RX.test(ch)) {
      marks += 1;
      if (marks === max) cutAt = pos;
    }
  }
  if (marks <= max) return s;
  return s.slice(0, cutAt);
}

// ============================================================
// 实体与话题：把玩家的话映射到"世界里的具体东西"
// ============================================================
/**
 * 实体表：词 → 归一化 topic id + 可填充进句子的短名。
 * 只覆盖本世界真实存在的东西（与 lore.js / 四岛锚点同名），不编造新设定。
 */
const ENTITY_TABLE = [
  { topic: 'topic.west_pendant', kw: /西翼|挂坠|一瓣|三瓣/, label: '西翼那枚挂坠' },
  { topic: 'topic.east_sheet', kw: /东翼|谱页|乐谱|小节|缺的那几拍/, label: '东翼的谱页' },
  { topic: 'topic.tower_gate', kw: /终端塔|终塔|门锁|三音符|开门|门/, label: '终端塔的门' },
  { topic: 'topic.high_stage', kw: /高岛|乐台|终归位/, label: '高岛的乐台' },
  { topic: 'topic.mid_wall', kw: /中岛|那面墙|爬|墙顶/, label: '中岛那面墙' },
  { topic: 'topic.home_stele', kw: /石碑|断碑|出生岛|刻痕/, label: '出生岛的断碑' },
  { topic: 'topic.library', kw: /图书室|书架|架子/, label: '图书室最里面那排架子' },
  { topic: 'topic.fragment', kw: /碎片|乐符|音符/, label: '散在岛上的碎片' },
  { topic: 'topic.singer', kw: /歌者|三瓣归一|归一/, label: '那位还没醒的歌者' },
  { topic: 'topic.footprint', kw: /脚印|足迹|鞋印/, label: '沙上的脚印' },
  { topic: 'topic.rhythm', kw: /打歌|节拍|拍子|节奏|bpm|鼓/, label: '拍子的事' },
];

/** 从一句话里抽实体（返回 {topics, labels, primary}） */
export function extractEntities(text) {
  const s = String(text || '');
  const topics = [];
  const labels = [];
  for (const e of ENTITY_TABLE) {
    if (e.kw.test(s)) {
      if (!topics.includes(e.topic)) { topics.push(e.topic); labels.push(e.label); }
    }
  }
  return { topics, labels, primary: labels[0] || '' };
}

/**
 * 意图分类：玩家这句话"想干什么"（只作为输入语义，不直接决定答案文本）。
 * kind 取值：ask（问路/求助）· share（倾诉/分享）· probe_past（追问过去）·
 *            comfort（求安慰）· joke（玩笑/打趣）· greet（寒暄）· refuse（拒绝/顶回去）·
 *            silent（沉默/极短）· unknown
 */
export function classifyIntent(text, opts = {}) {
  const s = String(text || '').trim();
  const em = extractEntities(s);
  const fromSlot = opts.from === 'slot1' || opts.from === 'slot2' || opts.from === 'slot3' ? opts.from : 'text';

  let kind = 'unknown';
  let emotion = 'calm';

  // 情绪优先（情绪是"她该用什么语气"的输入，不是答案本身）
  if (/累|疲|困|歇|撑不住|喘/.test(s)) emotion = 'tired';
  else if (/怕|害怕|担心|不安|慌/.test(s)) emotion = 'afraid';
  else if (/难过|伤心|孤独|想哭|撑不下去|委屈/.test(s)) emotion = 'sad';
  else if (/开心|高兴|太好了|喜欢|谢谢|多谢/.test(s)) emotion = 'happy';

  if (!s || /^(\.{2,}|…+|嗯|哦|啊|额|唔)$/.test(s)) kind = 'silent';
  else if (/过去|以前|当年|那时候|记得吗|从前/.test(s)) kind = 'probe_past';
  else if (/累|疲|害怕|难过|孤独|安慰|陪我|别走|难受/.test(s)) kind = 'comfort';
  else if (/[？?]|哪|怎么|如何|什么|为何|为什么|告诉|帮|提示|线索|找不到|过不去|打不开|卡住|去哪|往哪/.test(s)) kind = 'ask';
  else if (/哈哈|笑死|逗|开玩笑|嘿嘿|玩/.test(s)) kind = 'joke';
  else if (/你好|早安|晚上好|嗨|嘿|在吗/.test(s)) kind = 'greet';
  else if (/不|别|才不|偏不|我不想/.test(s)) kind = 'refuse';
  else if (s.length >= 6) kind = 'share';

  // 槽位来源会影响"她怎么接"（槽 1/2 是玩家主动挑的立场，槽 3 是自由打字）
  return { kind, emotion, topics: em.topics, labels: em.labels, primary: em.primary, from: fromSlot, raw: s };
}

// ============================================================
// 四层记忆 → ContextFrame
// ============================================================
/**
 * 组装上下文 frame。**所有外部状态都由调用方注入**（本模块不读任何存储）。
 *
 * @param {object} input
 *   npc          角色 id（luxi/aliu/lingyue）
 *   intent       classifyIntent() 的结果（不给就按空输入算）
 *   stats        {trust, favor, combo}
 *   emotion      {keys:{...}, dominant:'calm', resonance:0..1}（emotion.js 的投影）
 *   episodes     [{user, reply, intent, emotion, entities, at}] 最近若干轮
 *   topicsSeen   ['topic.west_pendant', ...] 已充分聊过的话题
 *   chronicle    [{id, label, seen}] 世界事件/线索（flags/clues/inventory 的投影）
 *   env          {island, stage, flags:[]}
 *   seedExtra    额外种子（测试用）
 */
export function buildContextFrame(input = {}) {
  const npc = String(input.npc || 'lingyue');
  const card = CHAR_CARDS[npc] || {};
  const intent = input.intent || classifyIntent('');
  const stats = input.stats || { trust: 0, favor: 0, combo: 0 };
  const trust = Number(stats.trust) || 0;
  const favor = Number(stats.favor) || 0;
  const combo = Number(stats.combo) || 0;
  const emotion = input.emotion || { dominant: 'calm', resonance: 0 };
  const episodes = Array.isArray(input.episodes) ? input.episodes.slice(-3) : [];
  const topicsSeen = Array.isArray(input.topicsSeen) ? input.topicsSeen : [];
  const chronicle = Array.isArray(input.chronicle) ? input.chronicle : [];
  const env = input.env || {};

  // 关系档：决定称呼亲密度与句子冗余度（数值驱动性格反差）
  const closeness = trust + favor * 0.6;
  const stage = closeness >= 60 ? 'deep' : closeness >= 25 ? 'warm' : 'new';

  return {
    npc,
    name: card.name || npc,
    term: card.term || '旅人',
    voice: card.voice || '',
    relation: { trust, favor, combo, stage, closeness },
    emotion: {
      dominant: String(emotion.dominant || 'calm'),
      resonance: Number(emotion.resonance) || 0,
      keys: emotion.keys || null,
    },
    episodes,
    topicsSeen,
    // 只带"与本轮实体相关"的线索，避免每轮硬塞主线
    clues: chronicle.filter((c) => c && (intent.topics.includes(c.id) || (c.always && c.seen))).slice(0, 3),
    chronicleCount: chronicle.length,
    intent,
    env: { island: env.island || '', stage: env.stage || '浮空岛探索', flags: env.flags || [] },
    seedExtra: input.seedExtra || '',
    // 给显式要求：这张 frame 可直接 JSON 序列化进日志
  };
}

// ============================================================
// 组合生成：片段池 + 规则（**没有任何整句定文表**）
// ============================================================
/** 稳定哈希：同一状态必得同一变体，状态一变就换变体 */
function hash32(s) {
  const str = String(s || '');
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h | 0);
}
function pick(pool, seed) {
  if (!Array.isArray(pool) || !pool.length) return '';
  return pool[hash32(seed) % pool.length];
}

/**
 * 开场片段：按"意图 × 情绪"选族，族内多变体。
 * 注意：这些都是**片段**（半句），不是完整台词——必须与主体拼接后才成形。
 */
const OPENERS = {
  ask: {
    calm: ['先别急着找答案，', '你要问这个，我就直说——', '这个我知道一点，'],
    tired: ['你声音都虚了，先站稳，', '慢一点问，', '别急着跑，'],
    afraid: ['别慌，', '你先喘口气，', '手别抖，'],
    sad: ['……好，我听着呢，', '先不说那些了，', '你要是不想找，就先不找，'],
    happy: ['问到点子上了，', '这个我还真清楚，', '正好，'],
  },
  share: {
    calm: ['嗯，', '我听着，', '你这么说，'],
    tired: ['你累了还愿意讲，', '先坐下说，', '别硬撑着讲，'],
    afraid: ['我在，', '不用一次说完，', '慢点说也来得及，'],
    sad: ['……我听见了，', '你不用装没事，', '这话憋很久了吧，'],
    happy: ['这么高兴，', '难得听你这么说，', '看你这样我也……'],
  },
  probe_past: {
    calm: ['过去的事，', '你问这个，', '要说起从前，'],
    tired: ['那些事太重，', '你现在问从前，', '翻旧账得有力气，'],
    afraid: ['那段我不太想提，', '你别怕，那都过去了，', '从前的事……'],
    sad: ['你要是想听，', '那些年的事，', '提起来总归难受，'],
    happy: ['从前啊，', '你倒是有兴致，', '想起那些，'],
  },
  comfort: {
    calm: ['那就歇一会儿，', '你不必一直走，', '先顾自己，'],
    tired: ['那就别走了，', '坐下，', '这会儿谁催都不该走，'],
    afraid: ['别怕，', '我在这儿，', '肩借你靠，'],
    sad: ['想哭就哭，', '不用忍着，', '难过就说出来，'],
    happy: ['难得你肯歇，', '那就趁机缓一缓，', '这样挺好，'],
  },
  joke: {
    calm: ['你倒是会挑时机，', '这话我没法接，', '……你还真敢说，'],
    tired: ['累成这样还有力气逗我，', '你笑点倒是没累着，', '行吧，让你逗一次，'],
    afraid: ['这时候还开玩笑，', '你哆嗦着讲笑话，', '……笑了，别怕了'],
    sad: ['你还有心思打趣，', '……我笑了，你别再那样了，', '这话把我说软了，'],
    happy: ['哈，', '你这话我喜欢听，', '难得，'],
  },
  greet: {
    calm: ['来了。', '嗯，你来了。', '正好，我在这儿。'],
    tired: ['你回来得晚，', '这会儿才来，', '看你脸色就知道，'],
    afraid: ['你回来了就好，', '我一直在，', '别站门口，进来。'],
    sad: ['你来了。', '……嗯。', '我在等你。'],
    happy: ['来得正好，', '你心情不错？', '听见你脚步就知道你高兴。'],
  },
  refuse: {
    calm: ['不愿就不愿，', '你说了算，', '我不逼你，'],
    tired: ['那就不做，', '你已经够累了，', '这会儿拒绝是对的，'],
    afraid: ['你不愿意，那就别去，', '不去也行，', '没人能勉强你，'],
    sad: ['不勉强你，', '不做也没关系，', '我懂，'],
    happy: ['你倒是痛快，', '行，听你的，', '难得见你这么坚决，'],
  },
  silent: {
    calm: ['……', '……嗯。', '（她也没说话。）'],
    tired: ['（她看了你一眼，没催你。）', '……先歇着吧。', '（沉默比追问合适。）'],
    afraid: ['（她把手放在你肩上。）', '……别怕。', '（她没问，只是站着。）'],
    sad: ['（她陪你沉默了一会儿。）', '……', '（她什么也没说，但没走开。）'],
    happy: ['（她笑了一下。）', '……', '（她等你自己开口。）'],
  },
  unknown: {
    calm: ['你说，', '嗯，', '我听着呢，'],
    tired: ['你慢慢说，', '先喘口气，', '不急，'],
    afraid: ['你别怕，', '有我在，', '说吧，'],
    sad: ['……', '你说吧，', '我在听，'],
    happy: ['你听起来不错，', '嗯，', '说下去，'],
  },
};

/**
 * 主体片段：按意图给"内容"（与实体/记忆承接有关），不是完整句子。
 * 这是"回答随记忆变化"的关键：同一个意图在不同话题/记忆下拼出不同内容。
 */
const BODIES = {
  ask: {
    withEntity: ['{label}的事，得按顺序来，别硬闯', '{label}那块我没全弄明白，只知道它认次序', '你要找{label}，先把手上的东西摆对'],
    noEntity: ['要说线索，岛上的东西都记着，只是还没人读对', '线索不在高处，在你已经走过的地方', '先把手边这一处弄清楚，再问下一处'],
  },
  share: {
    withEntity: ['{label}——你一提它，我就想起那股味道', '你说的{label}，我也留意过，只是没敢碰', '关于{label}，你看到的和我看到的不一样'],
    noEntity: ['你说的这些我记下了', '这话听着不像随便说的', '我不打断你，你继续'],
  },
  probe_past: {
    withEntity: ['从前{label}不是现在这样，改过好几道', '{label}身上有旧痕，是那时候留下的', '要说{label}，得从我还没来这儿的时候讲起'],
    noEntity: ['那时候我还在别处，听见的声音比现在吵', '有些事我记不清，只记得当时的调子', '旧事我不常提，但你要问，我就说'],
  },
  comfort: {
    withEntity: ['{label}先放着，它跑不掉', '别为{label}把自己耗干了', '{label}再要紧，也没你这个人要紧'],
    noEntity: ['先把自己安顿好，别的都等得起', '你不用一个人扛着', '难受的时候，停下来不算退'],
  },
  joke: {
    withEntity: ['{label}要是会说话，八成也这么说', '你这话形容{label}，倒挺准', '{label}听了都要笑'],
    noEntity: ['你这一句，把气氛都松了', '行吧，算你赢', '……难得听你这么说话'],
  },
  greet: {
    withEntity: ['{label}那边今天没什么动静', '{label}我替你看过了，还那样', '正好，{label}的事想跟你说一句'],
    noEntity: ['今天风不算硬，适合走一段', '没什么大事，就等你回来', '这阵子安静得有点怪'],
  },
  refuse: {
    withEntity: ['{label}不碰也行，不是非你不可', '{label}可以往后放，不急这一时', '你不去{label}，我也陪着'],
    noEntity: ['这件事不该只压在你身上', '你有权说不', '那就换个法子'],
  },
  silent: { withEntity: [''], noEntity: [''] },
  unknown: {
    withEntity: ['{label}的事，我们慢慢理', '你提到{label}，我记下了', '{label}——这名字我不陌生'],
    noEntity: ['你说的我听着，别急', '嗯，我在', '你继续说，我不催'],
  },
};

/** 收束片段：按关系档决定"她愿意走多近" */
const CLOSERS = {
  new: ['……你先看看，别急。', '我话说多了，你自己掂量。', '要问就再问，我不躲。'],
  warm: ['路上当心，我在这儿。', '有事就回来找我。', '我等你带回一句准话。'],
  deep: ['别让我等太久，', '你知道我一直在这儿。', '回来的时候，我想先听你说。'],
};

/** 记忆承接：有历史才出现，体现"记得上一轮" */
const RECALL = [
  '接着说上次那句，',
  '你刚才提到的事，我想了想，',
  '上一回你也是这么问的，',
  '这次比上次说得清楚，',
];

/**
 * 组合生成：frame → 一句台词（≤3 停顿）。
 * @returns {{text:string, meta:{mainline:boolean,side:boolean,degraded:boolean,intent:string,emotion:string,seed:string,variant:number}}}
 */
export function composeLocalReply(frame) {
  const f = frame || buildContextFrame({});
  const intent = f.intent || { kind: 'unknown', emotion: 'calm', topics: [], labels: [], primary: '' };
  const kind = OPENERS[intent.kind] ? intent.kind : 'unknown';
  // 情绪取"她此刻的状态"与"玩家这句话的情绪"的合并：
  //   · frame.emotion.dominant 是 NPC 自己的活状态（emotion.js 投影），优先级更高；
  //   · intent.emotion 是从玩家话里推断的情绪，作为补充。
  // 两者都参与，才能做到"她的心情变了 / 玩家口气变了"都能影响回答。
  const npcMood = String((f.emotion && f.emotion.dominant) || '').toLowerCase();
  const playerMood = String(intent.emotion || 'calm').toLowerCase();
  const pickMood = (OPENERS[kind] && OPENERS[kind][npcMood]) ? npcMood
    : ((OPENERS[kind] && OPENERS[kind][playerMood]) ? playerMood : 'calm');
  const emo = pickMood;
  const primary = intent.primary || (intent.labels && intent.labels[0]) || '';
  const seen = new Set(f.topicsSeen || []);
  const topicSeen = intent.topics.length > 0 && intent.topics.every((t) => seen.has(t));

  // 种子：让她"记得"——关系档、情绪、意图、话题、最近一轮的实体都进种子
  const lastEp = (f.episodes || [])[f.episodes.length - 1];
  const seedBase = [
    f.npc, kind, emo, f.relation.stage, f.emotion.dominant,
    primary, topicSeen ? 'seen' : 'new',
    lastEp ? String(lastEp.reply || '').slice(0, 12) : 'none',
    (f.env && f.env.island) || '', f.seedExtra || '',
  ].join('|');

  const variants = [];
  for (let v = 0; v < 4; v++) {
    const seed = seedBase + '#' + v;
    const open = pick(OPENERS[kind][emo], seed + 'o');
    const bodyPool = BODIES[kind] || BODIES.unknown;
    const bodyTpl = pick(primary ? bodyPool.withEntity : bodyPool.noEntity, seed + 'b');
    const body = String(bodyTpl || '').replace(/\{label\}/g, primary || '那处地方');
    const recall = (f.episodes && f.episodes.length && (kind === 'share' || kind === 'probe_past' || kind === 'ask'))
      ? pick(RECALL, seed + 'r') : '';
    const closer = pick(CLOSERS[f.relation.stage] || CLOSERS.new, seed + 'c');
    const term = f.term || '旅人';
    // 称呼落在句中/句尾（符合 sys 指令「不必句首」）
    const withTerm = body ? (body + '，' + term + '。') : (term + '。');
    const text = [recall, open, withTerm, closer].filter(Boolean).join('');
    variants.push(capToSentences(text, MAX_SENTENCES));
  }

  // 去重：与最近 2 轮 reply 相似度过高就换变体
  const recent = (f.episodes || []).slice(-2).map((e) => String(e.reply || ''));
  let chosen = variants[0];
  let vi = 0;
  for (let i = 0; i < variants.length; i++) {
    const sim = recent.some((r) => r && similarity(r, variants[i]) > 0.62);
    if (!sim) { chosen = variants[i]; vi = i; break; }
    if (i === variants.length - 1) { chosen = variants[i]; vi = i; }
  }

  const labels = intent.labels || [];
  return {
    text: chosen,
    meta: {
      // mainline：问的是世界里的具体东西且确实给了解释（不是"塞了关键词"）
      mainline: (kind === 'ask' || kind === 'share') && !!primary,
      // side：提到了实体之外的地点/人物专名 = 额外线索
      side: labels.length > 1,
      degraded: false,
      intent: kind,
      emotion: emo,
      seed: seedBase,
      variant: vi,
    },
  };
}

/** 粗糙相似度（字符二元组 Jaccard），只用于去重，不追求精确 */
function similarity(a, b) {
  const bigrams = (s) => {
    const out = new Set();
    const t = String(s || '').replace(/[^\u4e00-\u9fa5a-zA-Z0-9]/g, '');
    for (let i = 0; i < t.length - 1; i++) out.add(t.slice(i, i + 2));
    return out;
  };
  const A = bigrams(a);
  const B = bigrams(b);
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const x of A) if (B.has(x)) inter += 1;
  return inter / (A.size + B.size - inter);
}

/**
 * 便捷入口：给定 npc + 玩家原话 + 运行态，直接产出兜底回答。
 * 两侧（dialogue.js / npc_core.mjs）都用它，避免各写一份组装。
 */
export function localReplyFor(npc, userText, rt = {}) {
  const intent = classifyIntent(userText, { from: rt.from });
  const frame = buildContextFrame({
    npc,
    intent,
    stats: rt.stats,
    emotion: rt.emotion,
    episodes: rt.episodes,
    topicsSeen: rt.topicsSeen,
    chronicle: rt.chronicle,
    env: rt.env,
    seedExtra: rt.seedExtra,
  });
  return composeLocalReply(frame);
}

/** 供 prompt 用：把 frame 里"与本轮相关"的线索转成**结构化提示**（不是成句定文） */
export function cluesForPrompt(frame) {
  const f = frame || {};
  const out = [];
  for (const c of (f.clues || [])) {
    if (!c) continue;
    const label = c.label || c.id || '';
    if (!label) continue;
    out.push('- ' + label + (c.seen ? '（已见过）' : '（还没去过）') + (c.note ? '：' + c.note : ''));
  }
  return out.join('\n');
}

export default { classifyIntent, buildContextFrame, composeLocalReply, localReplyFor, extractEntities, cluesForPrompt, capToSentences, MAX_SENTENCES };
