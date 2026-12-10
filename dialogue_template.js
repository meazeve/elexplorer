/**
 * ============================================================
 * 《Elexplorer》—— 台词模板 + ReLU 语气门控（dialogue_template.js）
 * ============================================================
 *
 * 设计要点（按需求实现）：
 *   1. 台词 = 骨架模板（固定表达"信息"）+ 语气片段（表达"态度"）
 *   2. 语气片段由 **ReLU 门控** 决定是否激活：
 *        gate = max(0, 情绪值 - 阈值) / (上限 - 阈值)
 *      情绪值没达到阈值 → gate = 0 → 该语气完全不参与（等于"不调用这个提示词"）
 *   3. 三位角色对玩家的态度不同 → 同一模板产生不同语气
 *   4. 多个语气可同时激活（按权重混合），保证语气平滑过渡而非硬切换
 *
 * 情绪维度（0~100，与 npc_brain 的三维状态对齐）：
 *   trust  信任：她愿不愿意说实话
 *   favor  好感：她对你亲近的程度
 *   tension 张力：她此刻有多紧张/防备（越高越尖锐）
 */

/** 情绪阈值配置：每个语气片段在什么条件下才激活 */
export const TONE_GATES = {
  // ---- 亲近类 ----
  warm:      { dim: 'favor',   threshold: 60, ceiling: 100 },   // 好感 ≥60 才温柔
  playful:   { dim: 'favor',   threshold: 45, ceiling: 95 },    // 好感 ≥45 才玩笑
  tender:    { dim: 'favor',   threshold: 78, ceiling: 100 },   // 好感 ≥78 才珍重

  // ---- 信任类 ----
  honest:    { dim: 'trust',   threshold: 55, ceiling: 100 },   // 信任 ≥55 才坦白
  revealing: { dim: 'trust',   threshold: 75, ceiling: 100 },   // 信任 ≥75 才吐露心事

  // ---- 防备类（张力驱动，注意是"越高越激活"）----
  guarded:   { dim: 'tension', threshold: 40, ceiling: 90 },    // 张力 ≥40 才起防备
  sharp:     { dim: 'tension', threshold: 62, ceiling: 95 },    // 张力 ≥62 才尖锐
  cold:      { dim: 'tension', threshold: 80, ceiling: 100 },   // 张力 ≥80 才冷淡

  // ---- 低谷类（反向：张力低于阈值才出现）----
  // invert 的语义要仔细：低张力才柔和。
  // 用 threshold 作为"从多低开始"，ceiling 作为"完全不激活的位置"。
  soft:      { dim: 'tension', threshold: 20, ceiling: 60, invert: true },
};

/**
 * ReLU 门控：返回 0~1 的激活强度。
 * gate = max(0, x - threshold) / (ceiling - threshold)
 * invert=true 时把 x 映射成 (ceiling - x)，用于"越低越激活"的维度。
 * @param {number} value 情绪值 0~100
 * @param {object} cfg { threshold, ceiling, invert }
 * @returns {number} 0 表示完全不激活
 */
export function reluGate(value, cfg) {
  const x = Number(value) || 0;
  const lo = cfg.threshold;
  const hi = cfg.ceiling;
  const v = cfg.invert ? (hi - x) : (x - lo);
  if (v <= 0) return 0;                       // ReLU：负值直接截断为 0
  return Math.min(1, v / Math.max(1e-6, hi - lo));
}

/**
 * 计算当前所有语气片段的激活权重。
 * @param {object} state { trust, favor, tension } 0~100
 * @returns {object} { toneName: weight }，weight > 0 的才激活
 */
export function activeTones(state) {
  const out = {};
  const s = state || {};
  for (const [name, cfg] of Object.entries(TONE_GATES)) {
    const raw = s[cfg.dim];
    const g = reluGate(raw === undefined ? 0 : raw, cfg);
    if (g > 0) out[name] = +g.toFixed(3);
  }
  return out;
}

// ============================================================
// 台词模板：信息骨架**始终存在**，语气片段只做前后修饰。
// 这样即使所有语气都没激活，台词依然有完整信息（不会是空字符串）。
//
// 语法：{tone}...{/tone} 仅当 tone 的 ReLU 门控 > 0 时保留。
// decor 条目：{ before?, after?, byChar? }。before/after 是通用兜底串；
// byChar.{luxi|aliu|lingyue} 给同一语气按角色声口换措辞（对象 {before?,after?}
// 或纯字符串=after），缺省字段回落通用串。不传 charId 时行为与旧版完全一致。
// 声口锚定 story_bible.js CHAR_CARDS：律析命令式/嘴硬、阿琉拟声词/感叹号、
// 聆月诗化/风与回声/句号。整句（base+至多2条decor）≤40 字。
// ============================================================

export const TEMPLATES = {
  // 打招呼
  greet: {
    base: '你来了。',
    bases: {
      luxi:    '来了？谱子自己拿。',
      aliu:    '搭档！可算来了！',
      lingyue: '……你来了，风也停了。',
    },
    decor: {
      cold: {
        before: '',
        byChar: {
          luxi:    { after: '啧，站那儿别动。' },
          aliu:    { after: '……今天，先不闹了。' },
          lingyue: { after: '……风有点冷。' },
        },
      },
      warm: {
        after: '今天也一起吧。',
        byChar: {
          luxi:    { after: '……谱借你，别弄折。' },
          aliu:    { after: '哒哒哒，今天也一起！' },
          lingyue: { after: '……风把旅人带来了。' },
        },
      },
      playful: {
        after: '今天想打哪首？',
        byChar: {
          luxi:    { after: '想借哪本，说。' },
          aliu:    { after: '今天燥哪首呀搭档！' },
          lingyue: { after: '……风想听哪一段。' },
        },
      },
      tender: {
        after: '我一直在这里等你。',
        byChar: {
          luxi:    { after: '（别过头）座给你留着。' },
          aliu:    { after: '……搭档，来了就好。' },
          lingyue: { after: '……风记得你来的路。' },
        },
      },
    },
    info: 'greeting',
  },
  // 玩家打出完美连击
  praise: {
    base: '这一串不错。',
    bases: {
      luxi:    '这一串，没糟蹋谱子。',
      aliu:    '哇这串太对味了！',
      lingyue: '……这一段，很好听。',
    },
    decor: {
      sharp: {
        after: '但别太得意。',
        byChar: {
          luxi:    { after: '啧，别翘尾巴。' },
          aliu:    { after: '嘿！别飘呀搭档！' },
          lingyue: { after: '……风，随时会停。' },
        },
      },
      warm: {
        after: '我记下了。',
        byChar: {
          luxi:    { after: '……册子上记下了。' },
          aliu:    { after: '嘣！这下手感绝了！' },
          lingyue: { after: '……回声替我记住了。' },
        },
      },
      playful: {
        after: '再多打几个我看看。',
        byChar: {
          luxi:    { after: '再来一段，我验收。' },
          aliu:    { after: '哒哒哒，再来一串嘛！' },
          lingyue: { after: '……风还想再听一段。' },
        },
      },
      tender: {
        after: '我就知道你可以。',
        byChar: {
          luxi:    { after: '（别过头）……记下了。' },
          aliu:    { after: '我就知道搭档你行！' },
          lingyue: { after: '……这一段，我替你收着。' },
        },
      },
    },
    info: 'praise_perfect',
  },
  // 玩家失误
  console: {
    base: '再来一次。',
    bases: {
      luxi:    '啧，这拍掉地上了。',
      aliu:    '哎呀，这拍溜了！',
      lingyue: '……那一声，落空了。',
    },
    decor: {
      cold: {
        after: '……手滑而已。',
        byChar: {
          luxi:    { after: '啧，自己捡起来。' },
          aliu:    { after: '……唉，手有点僵。' },
          lingyue: { after: '……风也乱了。' },
        },
      },
      guarded: {
        after: '稳住节奏。',
        byChar: {
          luxi:    { after: '小读者，盯紧拍子。' },
          aliu:    { after: '稳住呀，哒哒哒找拍！' },
          lingyue: { after: '……听，风里的拍子。' },
        },
      },
      soft: {
        after: '没关系，慢一点。',
        byChar: {
          luxi:    { after: '……慢半拍，不丢人。' },
          aliu:    { after: '没事没事，慢慢来哒！' },
          lingyue: { after: '……慢些，风会等你。' },
        },
      },
      warm: {
        after: '我在旁边看着。',
        byChar: {
          luxi:    { after: '……我看着，别慌。' },
          aliu:    { after: '搭档别怕，我陪着呢！' },
          lingyue: { after: '……回声陪着你。' },
        },
      },
    },
    info: 'failed',
  },
  // 玩家讨要东西
  request: {
    base: '……你真想要？',
    bases: {
      luxi:    '……你真想要？',
      aliu:    '嘿嘿，真想要啊？',
      lingyue: '……你确定要听吗。',
    },
    decor: {
      guarded: {
        after: '先说清楚要做什么。',
        byChar: {
          luxi:    { after: '先登记，说用途。' },
          aliu:    { after: '先说好，拿去干嘛呀？' },
          lingyue: { after: '……先说与风听。' },
        },
      },
      honest: {
        after: '那就给你看吧。',
        byChar: {
          luxi:    { after: '……拿去看，别外传。' },
          aliu:    { after: '嘿嘿，给搭档看个够！' },
          lingyue: { after: '……风说，可以给你。' },
        },
      },
      tender: {
        after: '只给你一个人看。',
        byChar: {
          luxi:    { after: '（别过头）只借你。' },
          aliu:    { after: '……只给搭档一个人。' },
          lingyue: { after: '……这一份，只给你。' },
        },
      },
      revealing: {
        after: '反正你迟早会知道。',
        byChar: {
          luxi:    { after: '……哼，你迟早会知道。' },
          aliu:    { after: '……嘘，只说给搭档。' },
          lingyue: { after: '……回声迟早会说的。' },
        },
      },
    },
    info: 'request_item',
  },
};

/**
 * 渲染：base 必出，decor 按激活权重从高到低附加（最多 2 条，避免啰嗦）。
 * @param {object} tpl TEMPLATES 里的一条
 * @param {object} tones activeTones() 结果
 * @param {string} [charId] 角色 id；有专属 bases 时用角色骨架，否则回落通用 base。
 *   decor 同理：优先取 d.byChar[charId]（{before?,after?} 或纯字符串=after），
 *   缺省字段回落通用 d.before/d.after；不传 charId 时与旧版行为完全一致。
 * @returns {string}
 */
export function renderTemplate(tpl, tones, charId) {
  if (!tpl) return '';
  const active = tones || {};
  const base = (tpl.bases && charId && tpl.bases[charId]) || tpl.base;
  const parts = [base];

  // 按权重降序，最多附加 2 条修饰，避免台词过长
  const ordered = Object.entries(tpl.decor || {})
    .filter(([name]) => active[name] > 0)
    .sort((a, b) => (active[b[0]] || 0) - (active[a[0]] || 0))
    .slice(0, 2);

  for (const [name, d] of ordered) {
    // 角色专属修饰优先；逐字段回落通用串，保证旧调用（无 charId）不变
    const v = (charId && d.byChar && d.byChar[charId]) || null;
    const variant = typeof v === 'string' ? { after: v } : (v || {});
    const before = variant.before !== undefined ? variant.before : d.before;
    const after = variant.after !== undefined ? variant.after : d.after;
    if (before) parts.unshift(before);
    if (after) parts.push(after);
  }
  return parts.join('').trim();
}

/**
 * 一步到位：给定模板 id + 三维情绪，产出最终台词。
 * @param {string} id TEMPLATES 的键
 * @param {object} state { trust, favor, tension }
 * @param {string} [charId] 角色 id，用于选专属骨架
 */
export function say(id, state, charId) {
  const tpl = TEMPLATES[id];
  if (!tpl) return { text: '', info: null, tones: {} };
  const tones = activeTones(state);
  return { text: renderTemplate(tpl, tones, charId), info: tpl.info, tones };
}

/**
 * 带角色差异：同一信息，三位少女的基础语气不同。
 * 这是"信息模板相同、语气按角色态度微调"的落地方式。
 */
export const CHARACTER_BIAS = {
  // 律析：傲娇、外冷内热 → 张力与信任权重偏高，好感表达更克制
  luxi: { trust: 1.15, favor: 0.85, tension: 1.0, prefix: '', suffix: '' },
  // 阿琉：开朗直率 → 好感权重高，张力衰减快
  aliu: { trust: 0.95, favor: 1.25, tension: 0.85, prefix: '', suffix: '' },
  // 聆月：温柔疏离 → 信任权重高，好感表达极克制
  lingyue: { trust: 1.2, favor: 0.7, tension: 0.9, prefix: '', suffix: '' },
};

/**
 * 按角色气质修正情绪值后再做门控（让同一情绪在不同角色身上语气不同）。
 */
export function biasedState(state, charId) {
  const bias = CHARACTER_BIAS[charId] || { trust: 1, favor: 1, tension: 1 };
  const s = state || {};
  return {
    trust: Math.max(0, Math.min(100, (s.trust || 0) * bias.trust)),
    favor: Math.max(0, Math.min(100, (s.favor || 0) * bias.favor)),
    tension: Math.max(0, Math.min(100, (s.tension || 0) * bias.tension)),
  };
}

/**
 * 完整链路：角色 + 情绪 + 模板 → 台词
 */
export function sayAs(charId, templateId, state) {
  const biased = biasedState(state, charId);
  return say(templateId, biased, charId);
}
