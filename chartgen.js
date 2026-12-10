/**
 * ============================================================
 * 《Elexplorer（电子探索）》—— 谱面生成 + Web Audio 节拍时钟
 * ============================================================
 * 本文件提供：
 *   1. generateChart(bpm, duration, seed) —— 曲式驱动的结构谱（本轮重写）
 *   2. buildHiddenChart(opts)              —— 隐藏曲《失声的指挥家》专属谱（本轮修正网格）
 *   3. BeatClock                           —— 基于 AudioContext.currentTime 的节拍器
 *   4. sectionPlan                         —— 段落时间表（QA / 诊断口共用）
 *
 * —— 本轮改了什么，为什么 ——
 * 旧版 generateChart 是"每半拍槽位按概率撒一个音符"：与音乐无关、轨道随机、
 * 开头就让四种符号一起出现，读谱难度和段落起伏都不存在。
 * 但它的调用契约被 main.js / 谱面编辑器共用，所以**对外签名与音符结构保持不变**。
 *
 * 参考两条公开规则（写在这里是为了后来者能查到依据）：
 *   1) osu! Ranking Criteria —— 所有圆圈/滑条头必须吸附到音乐里真实存在的音；
 *      滑条尾按拍结构取 1/4、1/8、1/16，不许把音符放在没有音乐线索的位置。
 *   2) exceed7《Rhythm Game Crash Course: Game Design & Notecharting》——
 *      新机制一次只引入一种；副歌要"记得住"，不是"最难"；结尾给一次高潮收束。
 *
 * 落到代码的三条硬约束：
 *   · 全部音符落在 beat/4（16 分）网格上，可被 BPM 整除；不再出现 2/3 拍切分；
 *   · 曲式五段（intro / verse / build / chorus / outro），符号逐段解锁：
 *     tap → +hold → +slide → +flick；intro 只有 tap，玩家不会一上来就见全部符号；
 *   · 可读性：同轨不连续、同轨最小间隔 beat/2、长按期间该轨不再落音符、
 *     双押只跨左右手（D/F 为一手，J/K 为一手）。
 *
 * 对外契约（勿改）：
 *   generateChart(bpm, seconds, seed) → [{ id, type:'tap'|'hold'|'slide'|'flick',
 *                                         time, duration?, direction?, lane }]
 *   第四参 opts 向后兼容：不传 / density=1 时输出与旧版逐音符一致。
 */

const NoteType = { Tap: 'tap', Hold: 'hold', Slide: 'slide', Flick: 'flick' };

/** 4 轨：lane 0/1 = 左手 D/F，2/3 = 右手 J/K */
const LANES = 4;
const HAND_LANES = [0, 1, 2, 3];

/** 各段节奏模板：数字是"小节内第几个 16 分格"落音，等价于乐句重音位置 */
const SECTION_RULES = {
  // 起手：二分音符，只为听清拍子
  intro: { slots: [0, 8], types: ['tap'], chords: 0 },
  // 主歌：一拍一音 + 一个切分，长按进入
  verse: { slots: [0, 4, 6, 8, 12], types: ['tap', 'hold'], chords: 0 },
  // 推进：句尾一个 16 分短跑（技术峰值），滑动进入
  build: { slots: [0, 4, 6, 8, 10, 12, 14], types: ['tap', 'hold', 'slide'], chords: 0.04 },
  // 副歌：稳定 8 分律动，四符号齐，但**不堆 16 分**（"记得住"而不是"最难"）
  chorus: { slots: [0, 2, 4, 8, 10, 12], types: ['tap', 'hold', 'slide', 'flick'], chords: 0.05 },
  // 收束：最后两拍加速，一个强收
  outro: { slots: [0, 2, 4, 6, 8, 10, 12, 14, 15], types: ['tap', 'hold', 'slide', 'flick'], chords: 0.10 },
};

/** 音符类型的基础权重（在当前段允许的类型里归一化） */
const TYPE_WEIGHT = { tap: 0.62, hold: 0.16, slide: 0.13, flick: 0.09 };

/**
 * 难度密度缩放（opts.density）的补充槽位池：density>1 时按序取用。
 * 副歌只补 8 分（6/14），不补 16 分——"副歌要记得住"在所有难度下都成立；
 * 技术峰值的升级放在 build/outro。
 */
const EXTRA_SLOTS = {
  intro: [4],
  verse: [2, 10, 14],
  build: [2, 5, 9, 13],
  chorus: [6, 14],
  outro: [1, 3, 5, 7, 9, 11, 13],
};

/** 各段槽位上限：保住 intro<verse<chorus 的起伏与副歌可读上限（160BPM 下 ≤4.67 音/秒） */
const SECTION_CAPS = { intro: 3, verse: 6, build: 11, chorus: 7, outro: 14 };

/**
 * 按密度缩放某段的槽位表。只增删槽位，不动网格——所有可读性约束由落音层照常强制。
 * density<1：ceil 取整 + 强拍优先（半小节>四分>八分>十六分），EASY 保住曲式起伏；
 * density>1：round 取整 + 段上限，从 EXTRA_SLOTS 依序补。
 * density===1 时调用方直接跳过本函数，随机数消耗与旧版完全一致（同 seed 同谱）。
 */
function scaleSlots(sec, slots, density) {
  if (density < 1) {
    const target = Math.max(1, Math.ceil(slots.length * density));
    if (target >= slots.length) return slots;
    const tier = (s) => (s % 8 === 0 ? 0 : s % 4 === 0 ? 1 : s % 2 === 0 ? 2 : 3);
    const keep = new Set([...slots].sort((a, b) => tier(a) - tier(b) || a - b).slice(0, target));
    return slots.filter((s) => keep.has(s));
  }
  const cap = SECTION_CAPS[sec] != null ? SECTION_CAPS[sec] : slots.length;
  const target = Math.min(cap, Math.round(slots.length * density));
  if (target <= slots.length) return slots;
  const extra = (EXTRA_SLOTS[sec] || []).filter((s) => !slots.includes(s));
  return [...slots, ...extra.slice(0, target - slots.length)].sort((a, b) => a - b);
}

/** 伪随机数发生器（可复现谱面，同一 seed 生成同一张谱） */
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 按小节位置判段：短谱自动退化为"主歌 + 收束" */
function sectionForBar(barIndex, totalBars) {
  if (totalBars <= 4) return barIndex === totalBars - 1 ? 'outro' : 'verse';
  const p = barIndex / (totalBars - 1);
  if (p < 0.14) return 'intro';
  if (p < 0.44) return 'verse';
  if (p < 0.60) return 'build';
  if (p < 0.86) return 'chorus';
  return 'outro';
}

/**
 * 谱面段落时间表（QA 与诊断口共用）。
 * 为什么需要它：段落是按"小节"切的，按"时长百分比"估算边界会错位半小节，
 * 检查就会把 outro 的前半拍当成 chorus。这里是唯一真相源。
 */
export function sectionPlan(bpm = 160, seconds = 30) {
  const beat = 60 / bpm;
  const bar = beat * 4;
  const firstT = beat;
  const lastT = seconds - Math.max(0.5, beat * 0.6);
  const bars = Math.max(1, Math.floor((lastT - firstT) / bar));
  const sections = {};
  for (let b = 0; b < bars; b++) {
    const sec = sectionForBar(b, bars);
    const from = firstT + b * bar;
    const to = from + bar;
    if (!sections[sec]) sections[sec] = { from, to, bars: 1 };
    else { sections[sec].to = to; sections[sec].bars += 1; }
  }
  return { beat, bar, bars, sections };
}

/** 在允许的类型里按权重抽一个 */
function chooseType(rnd, allowed) {
  if (allowed.length === 1) return allowed[0];
  const total = allowed.reduce((s, t) => s + (TYPE_WEIGHT[t] || 0), 0);
  let r = rnd() * total;
  for (const t of allowed) {
    r -= TYPE_WEIGHT[t] || 0;
    if (r <= 0) return t;
  }
  return allowed[allowed.length - 1];
}

function randomDir(rnd) {
  return ['left', 'right', 'up', 'down'][Math.floor(rnd() * 4)];
}

/**
 * 车道选择器：带着"走位"的换轨规则。
 * 相邻两音不同轨（可读性），偶尔跨两轨做跳跃；被占用（长按中 / 同轨间隔不足）的轨不落音。
 * 返回 -1 表示当前没有合规落点，调用方跳过这一格。
 */
function makeLaneChooser(rnd) {
  let last = -1;
  let prev = -1;
  const choose = function choose(blocked, time) {
    const free = [];
    for (let i = 0; i < LANES; i++) if ((blocked[i] || 0) <= time + 1e-6) free.push(i);
    if (!free.length) return -1;
    if (last < 0) {
      const pick = free[Math.floor(rnd() * free.length)];
      prev = last; last = pick;
      return pick;
    }
    const bias = prev >= 0 ? Math.sign(last - prev) || 1 : 1;
    const dir = rnd() < 0.62 ? bias : -bias;
    const step = rnd() < 0.28 ? 2 : 1;
    let pref = last + dir * step;
    if (pref < 0 || pref >= LANES) pref = last - dir * step;
    if (pref < 0 || pref >= LANES) pref = (last + 1) % LANES;
    if (free.includes(pref)) {
      prev = last; last = pref;
      return pref;
    }
    const nearest = free
      .slice()
      .sort((a, b) => Math.abs(a - last) - Math.abs(b - last))
      .find((l) => l !== last);
    if (nearest === undefined) return -1;   // 只剩本轨可用：宁可空一格也不写同轨连击
    prev = last; last = nearest;
    return nearest;
  };

  // 双押的第二键绕过 choose，需要手动"认领"，否则下一个单键可能贴到同一轨
  choose.claim = (lane) => { prev = last; last = lane; };
  return choose;
}

/**
 * 生成一张曲式驱动的谱面。
 * @param {number} bpm      节拍数/分钟
 * @param {number} seconds  谱面时长（秒）
 * @param {number} seed     随机种子
 * @param {object} [opts]   { holdBeats?: number, density?: number }
 *   holdBeats 缺省即 1 拍长按；density 缺省 1（与旧版逐音符一致），
 *   <1 少放槽位（EASY），>1 多放槽位（HARD/EXPERT/NPC 暗中上调），网格与间隔约束不变。
 * @returns {Array} 音符数组 [{id,type,time,duration?,direction?,lane}]
 */
export function generateChart(bpm = 160, seconds = 30, seed = 1, opts = {}) {
  const rnd = mulberry32(seed);
  const beat = 60 / bpm;
  const bar = beat * 4;
  const slotLen = beat / 4;                       // 16 分格
  const holdDur = beat * (opts.holdBeats || 1);
  const density = opts.density != null ? opts.density : 1;

  const firstT = beat;                            // 留一拍起手，不抢拍
  const lastT = seconds - Math.max(0.5, beat * 0.6);
  const totalBars = Math.max(1, Math.floor((lastT - firstT) / bar));

  const notes = [];
  const busyUntil = new Array(LANES).fill(0);
  const laneLast = new Array(LANES).fill(-Infinity);
  const chooseLane = makeLaneChooser(rnd);
  let id = 0;
  let lastTime = firstT;

  const push = (type, time, lane, extra = {}) => {
    notes.push({ id: id++, type, time: +time.toFixed(3), lane, ...extra });
    laneLast[lane] = Math.max(laneLast[lane], time);
    lastTime = Math.max(lastTime, time);
  };

  /** 某轨此刻是否可落音：长按未结束 OR 距同轨上一音不足 beat/2 都视为占用 */
  const blockedFor = (time) => busyUntil.map((b, i) => Math.max(b, laneLast[i] + beat / 2));

  for (let b = 0; b < totalBars; b++) {
    const barT = firstT + b * bar;
    const sec = sectionForBar(b, totalBars);
    const rule = SECTION_RULES[sec];

    // 乐句变化：只在主歌做一次重音位移（A A B A）。
    // 副歌**故意保持同一律动**——"副歌要记得住，不是最难"，重复本身就是设计。
    let slots = density === 1 ? rule.slots : scaleSlots(sec, rule.slots, density);
    if (b % 4 === 2 && sec === 'verse') {
      slots = rule.slots.map((s) => (s === 6 ? 10 : s));
    }

    for (const s of slots) {
      const t = barT + s * slotLen;
      if (t > lastT) continue;

      const type = chooseType(rnd, rule.types);
      const lane = chooseLane(blockedFor(t), t);
      if (lane < 0) continue;

      const extra = {};
      if (type === NoteType.Hold) {
        extra.duration = +holdDur.toFixed(3);
        busyUntil[lane] = t + holdDur;
      } else if (type === NoteType.Slide || type === NoteType.Flick) {
        extra.direction = randomDir(rnd);
      }
      push(type, t, lane, extra);

      // 双押：只在强拍，第二键必须落在**另一只手**（相对首键，而不是相对候选对）
      if (rule.chords && (s === 0 || s === 8) && rnd() < rule.chords) {
        const oppositeHand = HAND_LANES.filter(
          (l) => Math.floor(l / 2) !== Math.floor(lane / 2)
            && busyUntil[l] <= t
            && t - laneLast[l] >= beat / 2,
        );
        if (oppositeHand.length) {
          const second = oppositeHand[Math.floor(rnd() * oppositeHand.length)];
          push(NoteType.Tap, t, second);
          chooseLane.claim(second);
        }
      }
    }
  }

  // 收束：结尾 1.5 拍内没有音就补一个强收，避免谱面戛然而止
  const snappedEnd = Math.floor((lastT - firstT) / slotLen) * slotLen + firstT;
  if (snappedEnd - lastTime > beat) {
    const lane = chooseLane(blockedFor(snappedEnd), snappedEnd);
    if (lane >= 0) push(NoteType.Tap, snappedEnd, lane);
  }

  notes.sort((a, b) => a.time - b.time || a.lane - b.lane);
  notes.forEach((n, i) => { n.id = i; });
  return notes;
}

/**
 * 《失声的指挥家》隐藏曲专属谱面（契约1，A↔B）。
 * 主题：指挥棒起落——以 8 拍为一句，交替"沉默"（稀疏单点）与"爆发"（密集）。
 *
 * 本轮修正：旧版把 8 拍切成 12 步（2/3 拍）和 6 步（4/3 拍），不是任何拍号的整数细分，
 * 打起来会"踩不到拍"。现改为爆发句 16 格（8 分音符，8 拍 × 2 = 16，整除）、
 * 沉默句每 2 拍一个单点，全部落在 beat/2 网格（也是 beat/4 的整数倍）。
 *
 * @param {object} opts { bpm?, seconds?, seed?, offset? }
 * @returns {Array} 标准音符数组（按时间有序）
 */
export function buildHiddenChart(opts = {}) {
  const bpm = opts.bpm || 150;
  const seconds = opts.seconds || 36;
  const offset = opts.offset || 0;
  const seed = opts.seed != null ? opts.seed : 20261117;
  const rnd = mulberry32(seed);
  const beat = 60 / bpm;
  const phraseBeats = 8;
  const phraseSec = beat * phraseBeats;

  const notes = [];
  const busyUntil = new Array(LANES).fill(0);
  const laneLast = new Array(LANES).fill(-Infinity);
  const chooseLane = makeLaneChooser(rnd);
  let id = 0;
  const push = (type, time, lane, extra = {}) => {
    notes.push({ id: id++, type, time: +(offset + time).toFixed(3), lane, ...extra });
    laneLast[lane] = Math.max(laneLast[lane], time);
  };
  const blockedFor = (time) => busyUntil.map((b, i) => Math.max(b, laneLast[i] + beat / 2));

  let t = beat;
  let phrase = 0;
  while (t + phraseSec <= seconds - beat * 0.5) {
    const burst = phrase % 2 === 1;
    if (burst) {
      // 16 格 / 8 拍 = 每格 0.5 拍，整数细分
      const step = phraseSec / 16;
      for (let s = 0; s < 16; s++) {
        const tt = t + s * step;
        let type = NoteType.Tap;
        if (s % 4 === 3) type = NoteType.Flick;
        else if (rnd() < 0.16) type = NoteType.Hold;
        else if (rnd() < 0.22) type = NoteType.Slide;

        const lane = chooseLane(blockedFor(tt), tt);
        if (lane < 0) continue;
        const extra = {};
        if (type === NoteType.Hold) {
          extra.duration = +step.toFixed(3);
          busyUntil[lane] = tt + step;
        } else if (type === NoteType.Slide || type === NoteType.Flick) {
          extra.direction = randomDir(rnd);
        }
        push(type, tt, lane, extra);
      }
    } else {
      // 沉默句：每 2 拍一个单点，留白呼应"失声"
      for (let s = 0; s < 4; s++) {
        const tt = t + s * beat * 2;
        const lane = chooseLane(blockedFor(tt), tt);
        if (lane >= 0) push(NoteType.Tap, tt, lane);
      }
    }
    t += phraseSec;
    phrase++;
  }

  // 收束：最后补一个强收
  if (t + beat <= seconds - 0.25) {
    const lane = chooseLane(blockedFor(t), t);
    if (lane >= 0) push(NoteType.Tap, t, lane);
  }

  notes.sort((a, b) => a.time - b.time || a.lane - b.lane);
  notes.forEach((n, i) => { n.id = i; });
  return notes;
}

/**
 * 节拍时钟：用 AudioContext 生成"哒哒"节拍音，提供节奏参照。
 * 音频锁时：所有事件都基于 audioCtx.currentTime 调度。
 */
export class BeatClock {
  constructor(audioCtx, bpm = 160) {
    this.ctx = audioCtx;
    this.bpm = bpm;
    this.nextBeatTime = 0;   // 下一个节拍的理论时刻（ctx 时间轴）
    this.timerId = null;
    this.onBeat = null;      // 每拍回调 (beatIndex)
  }

  /**
   * @param {number|null} fromTime 起拍时刻（ctx 时间轴上的绝对秒）。传入谱面的 songStart，
   *   节拍器才会和谱面拍点对齐；不传则从"当前+0.05s"起，仅适合无谱面的自由节拍。
   */
  start(fromTime = null) {
    const ctx = this.ctx;
    if (ctx.state === 'suspended') ctx.resume();
    this.nextBeatTime = fromTime != null ? fromTime : ctx.currentTime + 0.05;
    this.scheduleAhead();
  }

  scheduleAhead() {
    const ctx = this.ctx;
    const lookahead = 0.2;   // 提前调度 0.2 秒
    while (this.nextBeatTime < ctx.currentTime + lookahead) {
      this.tick(this.nextBeatTime);
      this.nextBeatTime += 60 / this.bpm;
    }
    this.timerId = setTimeout(() => this.scheduleAhead(), 50);
  }

  tick(time) {
    // 用短促的高频振荡器做"哒"声
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'square';
    osc.frequency.value = 880;
    gain.gain.setValueAtTime(0.05, time);
    gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.08);
    osc.connect(gain).connect(this.ctx.destination);
    osc.start(time);
    osc.stop(time + 0.1);
    if (this.onBeat) this.onBeat(time);
  }

  stop() {
    clearTimeout(this.timerId);
    this.timerId = null;
  }
}
