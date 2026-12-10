/**
 * ============================================================
 * 冒险模式 —— 结局判定与展示
 * ============================================================
 * 依据《世界观设定.md》的五条分支 + 第六共存结局（欠账清零新增）：
 *   共鸣线（真结局） / 三共存（共存结局） / 指挥之音 / 即兴之音 / 聆听之音 / 断裂之音（Bad End）
 *
 * 判定输入：{ trust, favor, combo } + 可选 { resonance: {luxi,aliu,lingyue} } + 剧情 flags
 * 判定顺序：从"最难达成"到"最宽松"，先命中先返回。
 */

import { defaultStore } from './save.js';

const ENDINGS = [
  {
    id: 'resonance',
    name: '共鸣线 · 灵魂归合',
    grade: 'TRUE END',
    color: '#8fe8ff',
    // 玩家在第三幕明确选了「三个都留着」时，不能再给"融回一个人"的结局
    cond: (s, f) => s.trust >= 70 && s.favor >= 65 && s.combo >= 20
      && f.shared_memory_core && f.luxi_past_revealed
      && !f.choice_keep && !f.ending_keep_three,
    text: '三枚乐符同时亮起。三位少女的身影在「初始乐台」上交叠，融回一个人——\n'
      + '无名歌者睁开眼，第一句话是：「……你把我拼回来了。」\n'
      + '世界之音回归，风重新有了旋律。',
    hint: '需要：信任≥70、好感≥65、默契≥20，听过三人的真心话，并在第三幕选择让她们归合',
  },
  {
    // 第六共存结局：三人都留着，不归合成一个。
    // 位次：resonance 之后、broken 之前（契约 2）；broken 继续当兜底。
    // 达成条件：三少女各自共鸣度达阈值 + 第三幕选了「三个都留着」。
    id: 'ending_keep_three',
    name: '共存之音 · 三瓣同歌',
    grade: 'TRUE END',
    color: '#ffd166',
    cond: (s, f) => {
      const r = s.resonance;
      return !!f.ending_keep_three && !!r
        && Number(r.luxi) >= 60 && Number(r.aliu) >= 60 && Number(r.lingyue) >= 60;
    },
    text: '光停在半空，始终没有合拢。\n'
      + '律析收起指挥棒，第一次没有去数拍子；阿琉坐在台沿上，替每个人留了半句；\n'
      + '聆月把风铃系在台柱上，让风替她们轮流唱。\n'
      + '你终于明白：世界要的不是把她拼回去，而是让三个都还在这里——\n'
      + '于是「初始乐台」上第一次响起了三个人的合唱。',
    hint: '三人的共鸣度都≥60，并在第三幕选择「三个都留着」',
  },
  {
    id: 'order',
    name: '指挥之音 · 律析主导',
    grade: 'END A',
    color: '#5c7cfa',
    cond: (s) => s.trust >= 55 && s.favor < 55,
    text: '灵魂以「秩序」为主导融合。世界复苏了，但太整齐——\n'
      + '每一阵风都踩在同一个拍点上，再无即兴。\n'
      + '律析站在你面前，微笑却空茫：「我……好像弄丢了什么重要的东西。」',
    hint: '信任高但好感不足时走向这一条',
  },
  {
    id: 'improv',
    name: '即兴之音 · 阿琉主导',
    grade: 'END B',
    color: '#ff922b',
    cond: (s) => s.favor >= 55 && s.trust < 55,
    text: '灵魂以「热情」为主导融合。世界复苏了，但太吵闹——\n'
      + '万物都在嘶吼着自己的旋律，无人聆听。\n'
      + '阿琉大笑着打拍子，笑着笑着安静下来：「搭档……我是不是吵到你了？」',
    hint: '好感高但信任不足时走向这一条',
  },
  {
    id: 'listen',
    name: '聆听之音 · 聆月主导',
    grade: 'END C',
    color: '#94d2bd',
    cond: (s, f) => s.trust >= 40 && s.favor >= 40 && f.shared_memory_core,
    text: '灵魂以「柔软」为主导融合。世界复苏了，但太悲伤——\n'
      + '每一声旋律都像在哭。\n'
      + '聆月轻轻唱完最后一句，看向你：「旅人……谢谢你听见我。\n'
      + '可我一想起她们，心还是会疼。」',
    hint: '听过聆月的梦、但羁绊还不够深时走向这一条',
  },
  {
    id: 'broken',
    name: '断裂之音 · 沉默',
    grade: 'BAD END',
    color: '#ef476f',
    cond: () => true,     // 兜底
    text: '灵魂拒绝融合。三枚乐符各自熄灭——\n'
      + '三位少女在记忆的裂缝中彼此看见，却谁也不肯先伸出手。\n'
      + '你站在「初始乐台」上，世界的声音正在远去。\n'
      + '最后一格画面：三个人，三个方向，同一枚挂坠摔成三瓣。',
    hint: '羁绊不足，或彼此差异过大',
  },
];

/** 判定结局（返回 ENDING 对象 + 未达成原因） */
export function evaluateEnding(stats, flags = {}) {
  const s = {
    trust: Number(stats.trust) || 0,
    favor: Number(stats.favor) || 0,
    combo: Number(stats.combo) || 0,
  };
  // 契约 2：resonance 是可选字段。缺省时不注入 → 第六结局 cond 读不到即为 false，
  // 其它结局的判定完全不受影响（旧存档/旧调用方行为一致）。
  const r = stats.resonance;
  if (r && typeof r === 'object') {
    s.resonance = {
      luxi: Number(r.luxi) || 0,
      aliu: Number(r.aliu) || 0,
      lingyue: Number(r.lingyue) || 0,
    };
  }
  for (const e of ENDINGS) {
    if (e.cond(s, flags)) {
      const out = { ...e, stats: s };
      if ((flags.choice_keep || flags.ending_keep_three) && e.id !== 'ending_keep_three') {
        out.note = '你想让三个人都留下，可她们和你的共鸣还不够（三人各需 ≥60）。';
      }
      return out;
    }
  }
  return { ...ENDINGS[ENDINGS.length - 1], stats: s };
}

/** 列出全部结局（供图鉴/调试） */
export function listEndings() {
  return ENDINGS.map((e) => ({ id: e.id, name: e.name, grade: e.grade, hint: e.hint }));
}

// ============================================================
// 结局图鉴：已达成结局的持久化（统一档 'endings.seen'，去重的 id 数组）
// ============================================================
const SEEN_KEY = 'endings.seen';
const ENDING_IDS = new Set(ENDINGS.map((e) => e.id));

/** 脏数据消毒：非数组 → []；只留已知 id 的字符串，去重、保序 */
function sanitizeSeen(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const id of raw) {
    if (typeof id === 'string' && ENDING_IDS.has(id) && !out.includes(id)) out.push(id);
  }
  return out;
}

/** 已达成结局 id 列表（消毒后的副本；供图鉴 UI / 诊断用）。读档失败返回 []，不抛。 */
export function getSeenEndings() {
  try {
    return sanitizeSeen(defaultStore().get(SEEN_KEY, []));
  } catch (e) { return []; }
}

/** 把一次达成记进统一档（去重）。写档失败只影响图鉴，绝不影响结算。 */
function recordSeenEnding(id) {
  const seen = getSeenEndings();
  if (typeof id !== 'string' || !ENDING_IDS.has(id) || seen.includes(id)) return seen;
  seen.push(id);
  try { defaultStore().set(SEEN_KEY, seen); } catch (e) { /* 存储不可用也不许崩 */ }
  return seen;
}

/** 结局等级文字 → 展示用修饰 class（颜色/辉光全在 adventure-ui.css 里，这里只给语义名） */
function accentClassOf(grade) {
  const g = String(grade || '').toUpperCase();
  if (g.startsWith('TRUE')) return 'adv-ending--true';
  if (g.startsWith('BAD')) return 'adv-ending--bad';
  if (g.endsWith('A')) return 'adv-ending--a';
  if (g.endsWith('B')) return 'adv-ending--b';
  if (g.endsWith('C')) return 'adv-ending--c';
  return 'adv-ending--c';
}

/**
 * 展示结局覆盖层。返回 Promise，用户点击后 resolve。
 * @param {object} ending evaluateEnding 的结果
 * @param {HTMLElement} host 挂载容器
 */
export function showEnding(ending, host, onClose) {
  // 结构 + 文案在这里；视觉（全屏暗场 / 紫水晶细纹 / 排版）在 adventure/adventure-ui.css
  const layer = document.createElement('div');
  layer.id = 'adv-ending';
  layer.className = 'adv-ending ' + accentClassOf(ending.grade);

  const grade = document.createElement('div');
  grade.className = 'adv-ending__grade';
  grade.textContent = ending.grade;
  layer.appendChild(grade);

  const title = document.createElement('div');
  title.className = 'adv-ending__title';
  title.textContent = ending.name;
  layer.appendChild(title);

  // 三行诗：正文换行由 CSS 的 white-space:pre-line 保留
  const body = document.createElement('div');
  body.className = 'adv-ending__poem';
  body.textContent = ending.text;
  layer.appendChild(body);

  const stat = document.createElement('div');
  stat.className = 'adv-ending__stats';
  stat.textContent = `信任 ${ending.stats.trust} · 好感 ${ending.stats.favor} · 默契 ${ending.stats.combo}`;
  layer.appendChild(stat);
  // 第六结局：把三人共鸣度也展示出来，让"共存"的达成条件在结算页可读。
  if (ending.stats.resonance) {
    const res = document.createElement('div');
    const r = ending.stats.resonance;
    res.className = 'adv-ending__reso';
    res.textContent = `共鸣 · 律析 ${r.luxi} / 阿琉 ${r.aliu} / 聆月 ${r.lingyue}`;
    layer.appendChild(res);
  }
  if (ending.note) {
    const note = document.createElement('div');
    note.className = 'adv-ending__reso';
    note.textContent = ending.note;
    layer.appendChild(note);
  }

  // 结局图鉴：记录本次达成 + 进度 + 下一条未解锁提示。
  // 整块 try/catch：存档/DOM 出任何问题都不许挡住结局展示与关闭按钮。
  try {
    const seen = recordSeenEnding(ending.id);
    const prog = document.createElement('div');
    prog.className = 'adv-ending__reso';
    prog.textContent = `结局图鉴 ${seen.length}/${ENDINGS.length}`;
    layer.appendChild(prog);

    const next = ENDINGS.find((e) => !seen.includes(e.id));
    const hint = document.createElement('div');
    hint.className = 'adv-ending__reso';
    hint.textContent = next
      ? `未解锁：${next.name} —— ${next.hint}`
      : '六个结局全部达成！';
    layer.appendChild(hint);
  } catch (e) { /* 图鉴渲染失败不影响结算 */ }

  const acts = document.createElement('div');
  acts.className = 'adv-ending__acts';
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.id = 'adv-ending-close';
  btn.className = 'adv-btn adv-btn--primary';
  btn.textContent = '回到世界（Esc）';
  acts.appendChild(btn);
  layer.appendChild(acts);

  host.appendChild(layer);

  let done = false;
  function close() {
    if (done) return;
    done = true;
    layer.remove();
    window.removeEventListener('keydown', onKey, true);
    onClose && onClose();
  }
  function onKey(e) {
    if ((e.key || '').toLowerCase() === 'escape') {
      e.preventDefault();
      // 2026-11-18 Lead 修：模态消费这次 Esc 后必须阻断传播。
      // 否则事件继续冒泡到 adventure/index.js 的 Esc 分支 → 一次 Esc 既关结局又退出探索模式。
      e.stopImmediatePropagation();
      close();
    }
  }
  btn.addEventListener('click', close);
  window.addEventListener('keydown', onKey, true);

  return { close, el: layer };
}
