/**
 * ============================================================
 * 玩家跳舞 → NPC 反馈（dance_react.js）
 * ============================================================
 * 纯逻辑模块：不碰 DOM / three.js，可以在 Node 里直接单测。
 *
 * 反馈由三维输入决定（缺一不可，用户明确要求）：
 *   1) **哪支舞**（舞种 archetype）—— 三位角色各有所好
 *   2) **剧情节点**（node）—— 刚见面 / 第一幕后 / 第二幕后 / 终局
 *   3) **情绪值**（emotion：喜/怒/哀/乐，可负）+ 亲密度权重（intimacy）
 *
 * 激活规则（"符合 rule，但不是 0 激活"）：
 *   - 门控用 ReLU：`reluGate(v, threshold)` 在 v<=threshold 时**严格为 0**；
 *   - 所有门控都为 0 时只能给 `neutral`（最低限度回应），绝不热情；
 *   - 愤怒门控一旦越过阈值，**压过一切**（生气的人不会因为舞跳得好就消气）；
 *   - 亲密度不是门控，是**权重**：它不决定"能不能激活"，只放大/缩小情绪变化，
 *     并在行为层额外决定"陌生人的赞美上限"（见 RULES 里的 minIntimacyForPraise）。
 *
 * 为什么要把判定过程和结果一起返回：本项目卖点是"AI NPC 决策可校验"，
 * 每次反馈都带 audit（门控值、命中规则、行为增益），可逐条复查。
 */

import { reluGate, intimacyWeight, emotionGates, anyGateActive, EMOTION_LABEL } from './emotion.js';

/** 舞种 archetype（由 dance_lib 的 tags 推导，不重复维护一份舞单） */
export function classifyDance(dance) {
  const tags = (dance && dance.tags) || [];
  let archetype = 'hiphop';
  if (tags.includes('break')) archetype = 'break';
  else if (tags.includes('jazz')) archetype = 'jazz';
  else if (tags.includes('latin')) archetype = 'latin';
  else if (tags.includes('club')) archetype = 'club';
  else if (tags.includes('soft') || tags.includes('flowy') || tags.includes('oriental')) archetype = 'soft';
  else if (tags.includes('hip-hop')) archetype = 'hiphop';

  // 舞种 → 情绪行为（BEHAVIORS 的键）
  const behaviorId = (archetype === 'latin' || archetype === 'club') ? 'dance_lively'
    : archetype === 'soft' ? 'dance_soft'
      : archetype === 'jazz' ? 'dance_jazz'
        : 'dance_showoff';

  const ARCH_LABEL = {
    hiphop: '嘻哈', break: '布雷克', jazz: '爵士', latin: '拉丁', club: '夜店', soft: '身韵',
  };
  return { archetype, label: ARCH_LABEL[archetype] || archetype, behaviorId, tags };
}

/** 三位角色的人格与偏好（与 dance_lib 的 pickDance 保持同一套世界观） */
export const GIRL_PROFILES = {
  luxi: {
    name: '律析', personality: 'strict',
    prefers: ['hiphop', 'jazz', 'break'],
    dislike: [],
    styleHint: '她要的是力度、切分、干净',
  },
  aliu: {
    name: '阿琉', personality: 'cheerful',
    prefers: ['latin', 'club', 'hiphop'],
    dislike: [],
    styleHint: '她就吃热闹、即兴、有人味儿',
  },
  lingyue: {
    name: '聆月', personality: 'melancholy',
    prefers: ['soft', 'jazz'],
    dislike: ['club'],
    styleHint: '她只听得进慢的、收着的',
  },
};

/** 剧情节点判定（从既有 flags 推导，不新增状态源） */
export function storyNode(flags = {}) {
  const f = flags || {};
  if (f.choice_merge || f.choice_keep) return 'finale';
  if (f.truth_accepted || f.truth_seen || f.truth_silent) return 'act2';
  if (f.echo_awakened || f.act1_asked_who || f.act1_echo) return 'act1';
  return 'intro';
}
export const NODE_LABEL = { intro: '初遇', act1: '第一幕后', act2: '第二幕后', finale: '终局前' };

/**
 * 台词表：girl → node → class → 文案（可用 {arch} 插舞种、{name} 插名字）。
 * 节点差异是硬要求：同一个"夸"，初见与终局的说法必须不同。
 */
export const LINES = {
  luxi: {
    intro: {
      praise: '……力度还行。别以为我会鼓掌。',
      amused: '你这算什么流派？脚步乱了三个拍。',
      neutral: '……你在做什么？',
      gentle: '你慢慢跳。我不催。',
      annoyed: '停下。这里不是舞池。',
    },
    act1: {
      praise: '「这段是{arch}。」她推了推眼镜，「你至少知道自己在数拍子。」',
      amused: '「{arch}？」她挑眉，「节拍对了一半，剩下那半你猜。」',
      neutral: '她抬眼看了一下，又低头翻谱子。',
      gentle: '「累了就歇着。」她没抬头，声音轻了一点。',
      annoyed: '「我在数拍子。」她合上谱子，「你吵到我了。」',
    },
    act2: {
      praise: '「你居然还记得怎么用力。」她的语气软了半度，「……不错。」',
      amused: '「{arch}。」她笑了一下，「你比我想的胆大。」',
      neutral: '她把手贴在雕塑上，没回头：「跳你的。」',
      gentle: '「这时候还跳得动。」她轻声说，「也好。」',
      annoyed: '「三瓣还没归位。」她压着声音，「你分得清轻重吗。」',
    },
    finale: {
      praise: '「……这一次，我不数了。」她看着你，「你跳得很好。」',
      amused: '「都要结束了还跳。」她终于笑了，「行，随你。」',
      neutral: '她站在光里，等你说第一句话。',
      gentle: '「跳吧。我听着。」她的声音像怕吵醒什么。',
      annoyed: '「现在不是跳舞的时候。」她别开脸。',
    },
  },
  aliu: {
    intro: {
      praise: '「哇——！你这段{arch}有点东西啊！」',
      amused: '「哈哈哈你这跳的什么？再来一遍我看看！」',
      neutral: '「嗯？哦，你在跳舞啊。」',
      gentle: '「累了？那慢慢来。」',
      annoyed: '「诶……你踩我鞋了。」',
    },
    act1: {
      praise: '「{arch}！我就说你有点东西！」她把手里的吉他往背后一推。',
      amused: '「你这动作哪学的？」她笑到弯腰，「太野了。」',
      neutral: '她哼了一声，没接话，手指在吉他上乱扫。',
      gentle: '「慢点跳，不着急。」她把音量调小了一点。',
      annoyed: '「喂——」她皱眉，「你能不能别在我调弦的时候跳。」',
    },
    act2: {
      praise: '「你还跳得出来。」她笑着抹了把脸，「好，那我也唱。」',
      amused: '「{arch}？」她咧嘴，「行啊你，这时候还敢浪。」',
      neutral: '她把脸转开，声音有点闷：「跳吧。」',
      gentle: '「别硬撑。」她说，「跳累了就坐会儿。」',
      annoyed: '「现在？」她声音沉下去，「我现在不想听音乐。」',
    },
    finale: {
      praise: '「最后一次了。」她笑得很用力，「跳啊！给我跳大声点！」',
      amused: '「你真是……」她笑得眼睛都弯了，「到这时候还玩。」',
      neutral: '她站在光里，等你开口。',
      gentle: '「跳慢点。」她说，「我想多听一会儿。」',
      annoyed: '她没说话，只是把脸别到一边。',
    },
  },
  lingyue: {
    intro: {
      praise: '「……这一支，很轻。」她终于抬眼看你。',
      amused: '「你跳得不像自己。」她轻声说。',
      neutral: '她没有反应，只是望着远处。',
      gentle: '「风大，别站太久。」',
      annoyed: '她微微蹙眉，什么也没说。',
    },
    act1: {
      praise: '「{arch}，收得比刚才好。」她说，「你学会停下来了。」',
      amused: '「你在跳给别人看。」她很轻地说，「还是给自己？」',
      neutral: '她听着，没打断。',
      gentle: '「慢慢来。」她把手拢进袖子里，「我不赶时间。」',
      annoyed: '「……太响了。」她低下头。',
    },
    act2: {
      praise: '「三个人的声音都在你身上。」她轻声说，「你跳的时候，我听出来了。」',
      amused: '「{arch}。」她难得笑了一下，「不像你。」',
      neutral: '她还在看雕塑，像在等一个答案。',
      gentle: '「跳吧。」她说，「我在听。」',
      annoyed: '「现在不行。」她抬手按住太阳穴。',
    },
    finale: {
      praise: '「最后一次。」她的眼睛亮了一下，「你跳得，很像活着。」',
      amused: '「你还肯跳。」她轻轻笑，「那就好。」',
      neutral: '她站在光里，等你说话。',
      gentle: '「轻一点。」她说，「别把这里吵醒了。」',
      annoyed: '她闭上眼，像是不想再看。',
    },
  },
};

/** 规则参数（集中可调，便于调手感；也便于测试断言） */
export const RULES = {
  senseRadius: 8.0,          // 玩家在 NPC 多少米内才会被注意到
  angerDominate: 0.35,       // 愤怒门控高于此值 → 压过一切
  minIntimacyForPraise: 10,  // 陌生人赞美上限（亲密度不够只给 amused）
  cooldownSec: 6.0,          // 同一 NPC 反馈冷却
  thresholds: { joy: 20, anger: 30, sorrow: 15, delight: 25 },
};

/**
 * 核心判定。
 * @param {object} input
 *   { danceId, dance, girl, distance, flags, emotion, nowSec, lastReactionSec }
 * @returns {object} decision（含 audit）
 */
export function evaluateDanceReaction(input) {
  const {
    dance, girl, distance = Infinity, flags = {}, emotion = {},
    nowSec = 0, lastReactionSec = -Infinity,
  } = input || {};
  const profile = GIRL_PROFILES[girl];
  const audit = [];

  if (!profile) return { activated: false, reason: 'unknown_girl', audit };
  if (distance > RULES.senseRadius) {
    audit.push({ rule: 'range', ok: false, detail: `距离 ${distance.toFixed(2)}m > ${RULES.senseRadius}m` });
    return { activated: false, reason: 'out_of_range', audit };
  }
  audit.push({ rule: 'range', ok: true, detail: `${distance.toFixed(2)}m ≤ ${RULES.senseRadius}m` });

  if (nowSec - lastReactionSec < RULES.cooldownSec) {
    audit.push({ rule: 'cooldown', ok: false, detail: `距上次 ${(nowSec - lastReactionSec).toFixed(2)}s < ${RULES.cooldownSec}s` });
    return { activated: false, reason: 'cooldown', audit };
  }

  const cls = classifyDance(dance);
  const node = storyNode(flags);
  const gates = emotionGates(emotion, RULES.thresholds);
  const intimacy = Number(emotion && emotion.intimacy) || 0;
  const weight = +intimacyWeight(intimacy).toFixed(3);
  const active = anyGateActive(gates);
  const compatible = profile.prefers.includes(cls.archetype);
  const disliked = profile.dislike.includes(cls.archetype);

  audit.push({ rule: 'dance', detail: `舞种=${cls.label}(${cls.archetype}) 行为=${cls.behaviorId}` });
  audit.push({ rule: 'node', detail: `${node}（${NODE_LABEL[node]}）` });
  audit.push({ rule: 'gates', detail: JSON.stringify(gates) });
  audit.push({ rule: 'intimacy', detail: `亲密度=${intimacy} → 权重 ${weight}×` });
  audit.push({ rule: 'preference', detail: `${profile.name}偏好 ${profile.prefers.join('/')} → ${compatible ? '命中' : (disliked ? '反感' : '不对味')}` });

  // ---- 规则优先级（顺序即策略，可审计） ----
  // 第一条必须是"无门控激活 → neutral"：
  // 用户的硬要求是"符合 rule 激活，但不是 0 激活"。所以情绪全在阈值内时，
  // 即使舞种正好合她口味，也只能给最低限度的中性回应 —— 偏好不足以在零情绪下产生热情反馈。
  // （这条是被单测逼出来的：最初把"合口味"排在前面，零情绪时会返回 amused，属于 0 激活。）
  let klass = 'neutral';
  let hitRule = '';

  if (!active) {
    klass = 'neutral'; hitRule = 'no_gate_active';
  } else if (gates.anger > RULES.angerDominate) {
    klass = 'annoyed'; hitRule = 'anger_dominate';
  } else if (disliked) {
    klass = gates.sorrow > 0 ? 'gentle' : 'annoyed'; hitRule = 'disliked_archetype';
  } else if (compatible && (gates.joy > 0 || gates.delight > 0)) {
    if (intimacy >= RULES.minIntimacyForPraise) { klass = 'praise'; hitRule = 'compatible+positive_gate'; }
    else { klass = 'amused'; hitRule = 'compatible_but_stranger'; }
  } else if (compatible) {
    klass = 'amused'; hitRule = 'compatible_no_gate';
  } else if (gates.sorrow > 0 || gates.gloom > 0) {
    klass = 'gentle'; hitRule = 'sorrow_or_gloom_gate';
  } else {
    klass = 'neutral'; hitRule = 'no_rule_hit';
  }
  audit.push({ rule: 'decision', detail: `${klass}（${hitRule}）` });

  const nodeTable = LINES[girl] || {};
  const table = nodeTable[node] || nodeTable.intro || {};
  const tmpl = table[klass] || (nodeTable.intro && nodeTable.intro[klass]) || '……';
  const line = String(tmpl).replace(/\{arch\}/g, cls.label).replace(/\{name\}/g, profile.name);

  // 反馈带来的情绪/关系变化（亲密度权重已在 applyBehavior 里生效）
  const statEffect = {
    favor: klass === 'praise' ? 2 : klass === 'annoyed' ? -2 : klass === 'amused' ? 1 : 0,
    trust: klass === 'praise' ? 2 : klass === 'gentle' ? 1 : 0,
    tension: klass === 'annoyed' ? 4 : klass === 'praise' ? -2 : 0,
  };
  const intimacyDelta = klass === 'praise' ? 1.5 : klass === 'amused' ? 0.8 : klass === 'annoyed' ? -1 : 0.3;

  return {
    activated: true,
    girl,
    girlName: profile.name,
    danceId: input.danceId || (dance && dance.id) || null,
    archetype: cls.archetype,
    archetypeLabel: cls.label,
    behaviorId: cls.behaviorId,
    node,
    nodeLabel: NODE_LABEL[node],
    klass,
    hitRule,
    line,
    anim: klass === 'praise' ? 'dance' : (klass === 'neutral' ? 'idle' : 'talking'),
    gates,
    anyGateActive: active,
    intimacy,
    weight,
    statEffect,
    intimacyDelta,
    requiresIntimacyForPraise: RULES.minIntimacyForPraise,
    audit,
  };
}

/** 供 UI 展示：一支舞对某个角色"合不合口味"（不给情绪，纯静态信息） */
export function danceAffinity(dance, girl) {
  const profile = GIRL_PROFILES[girl];
  if (!profile) return null;
  const cls = classifyDance(dance);
  return {
    girl, girlName: profile.name, archetype: cls.archetype, archetypeLabel: cls.label,
    compatible: profile.prefers.includes(cls.archetype),
    disliked: profile.dislike.includes(cls.archetype),
  };
}
