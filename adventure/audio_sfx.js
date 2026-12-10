/**
 * ============================================================
 * 冒险模式 —— 程序化音效系统（adventure/audio_sfx.js）
 * ============================================================
 * 全部 WebAudio 实时合成，**不引入任何音频资产文件**。
 * 目标质感：电子钢琴 / 风铃，和游戏的青蓝霓虹调性一致 —— 不是 8-bit 滴滴。
 *
 * 设计约束（重要）：
 *   1. **自包含**：本文件不 import 任何项目内模块，也不被现有文件 import；
 *      接线（在 index.js / parkour.js 调 play）由整合步做。
 *   2. **Node 可 import**：没有 AudioContext 时整套 API 优雅降级成 no-op，
 *      state().unsupported = true，**任何方法都不许抛**。
 *   3. **可注入 AudioContext**：createSfx({ AudioContext: FakeCtx }) 让单测能
 *      精确断言"创建了几个振荡器、包络形状、时长、并发丢弃"，而不是只测 no-op。
 *   4. **浏览器策略**：AudioContext 默认 suspended。resume 之前的 play 会进队列，
 *      resume 成功后按时间顺序补播（超龄的丢弃，避免一串延迟音炸出来）。
 *   5. **不抢命名空间**：配置存 localStorage 用 bn_adv_sfx_vol / bn_adv_sfx_mute
 *      （bgm.js 用的是 bn_bgm_*，各管各的）。
 *
 * 用法：
 *   const sfx = createSfx({ volume: 0.7 });        // 浏览器
 *   sfx.attachAutoResume();                        // 首次按键/点击自动 resume
 *   sfx.play('jump');
 *   sfx.setVolume(0.5); sfx.mute(true); sfx.state();
 */

/** 配置持久化键（bn_adv_sfx 前缀，与 bn_bgm_* 隔离） */
export const STORAGE_KEYS = {
  volume: 'bn_adv_sfx_vol',
  mute: 'bn_adv_sfx_mute',
};

/** 同时发声上限（超过时丢最老的） */
export const MAX_VOICES = 8;
/** 单音效最长时长（秒）——设计红线 */
export const MAX_DURATION = 0.3;
/** suspended 期间的排队上限 */
export const MAX_QUEUED = 16;
/**
 * 补播超时规则（写死并对外可见）：
 * resume 时逐条检查排队项，**排队已超过 QUEUE_MAX_AGE 秒的直接丢弃、不补播**。
 * 为什么：用户可能开着页面发呆很久才第一次按键，若把 10 分钟前的音一次性补出来，
 * 就是一串莫名其妙的延迟音炸响。1.5s 足够覆盖"按下按键到 ctx.resume 完成"的正常延迟。
 */
export const QUEUE_MAX_AGE = 1.5;

/**
 * 十种音效的合成参数。
 * 字段说明：
 *   dur      总时长（秒，必须 ≤ MAX_DURATION）
 *   oscs     [{ type, f0, f1, detune, gain, filter:{type,freq,q} }]
 *            f1 存在则做频率滑音（f0→f1），detune 单位 cents
 *   adsr     { a, d, s, r }：a/d/r 秒，s 是 sustain 电平（0~1，乘 peak）
 *   peak     包络峰值（0~1）
 *   priority 0 低 / 1 中 / 2 高（并发满时，先丢"优先级 ≤ 新音"里最老的）
 *   penta    combo 专用：按 comboIndex 取五声音阶
 */
export const SFX_DEFS = {
  // 起跳：短促上扬 "啵"，sine 双振荡器轻微失谐
  jump: {
    dur: 0.12, peak: 0.5, priority: 0,
    adsr: { a: 0.005, d: 0.05, s: 0.25, r: 0.06 },
    oscs: [
      { type: 'sine', f0: 420, f1: 660, detune: -7, gain: 0.7 },
      { type: 'triangle', f0: 840, f1: 1320, detune: 9, gain: 0.3 },
    ],
  },
  // 落地：低频闷响下滑 + 低通，避免"哒"的塑料感
  land: {
    dur: 0.16, peak: 0.55, priority: 0,
    adsr: { a: 0.004, d: 0.09, s: 0.15, r: 0.06 },
    oscs: [
      { type: 'triangle', f0: 165, f1: 92, detune: -5, gain: 0.8, filter: { type: 'lowpass', freq: 900, q: 1.2 } },
      { type: 'sine', f0: 330, f1: 180, detune: 7, gain: 0.25, filter: { type: 'lowpass', freq: 700, q: 0.9 } },
    ],
  },
  // 存档点：风铃双音（纯五度），长一点的余韵
  checkpoint: {
    dur: 0.28, peak: 0.42, priority: 2,
    adsr: { a: 0.006, d: 0.12, s: 0.18, r: 0.15 },
    oscs: [
      { type: 'sine', f0: 880, detune: -4, gain: 0.6 },
      { type: 'sine', f0: 1320, detune: 6, gain: 0.4 },
      { type: 'triangle', f0: 1760, detune: -8, gain: 0.18, filter: { type: 'lowpass', freq: 4200, q: 0.8 } },
    ],
  },
  // 传送门开启：三音上行琶音（C5-E5-G5），每音错开 30ms
  portal_open: {
    dur: 0.3, peak: 0.45, priority: 2,
    adsr: { a: 0.006, d: 0.1, s: 0.22, r: 0.14 },
    oscs: [
      { type: 'sine', f0: 523.25, detune: -5, gain: 0.5, delay: 0 },
      { type: 'sine', f0: 659.25, detune: 6, gain: 0.45, delay: 0.03 },
      { type: 'triangle', f0: 783.99, detune: -6, gain: 0.35, delay: 0.06 },
    ],
  },
  // 传送使用：上滑 whoosh
  portal_use: {
    dur: 0.22, peak: 0.4, priority: 1,
    adsr: { a: 0.008, d: 0.08, s: 0.3, r: 0.1 },
    oscs: [
      { type: 'sine', f0: 300, f1: 1200, detune: -9, gain: 0.6 },
      { type: 'triangle', f0: 600, f1: 2400, detune: 11, gain: 0.22, filter: { type: 'lowpass', freq: 6000, q: 0.7 } },
    ],
  },
  // 解密成功：大三和弦 + 尾音，明亮的"叮——"
  puzzle_ok: {
    dur: 0.3, peak: 0.5, priority: 2,
    adsr: { a: 0.005, d: 0.1, s: 0.25, r: 0.16 },
    oscs: [
      { type: 'sine', f0: 523.25, detune: -4, gain: 0.45, delay: 0 },
      { type: 'sine', f0: 659.25, detune: 5, gain: 0.4, delay: 0.04 },
      { type: 'sine', f0: 783.99, detune: -6, gain: 0.4, delay: 0.08 },
      { type: 'triangle', f0: 1046.5, detune: 8, gain: 0.25, delay: 0.12 },
    ],
  },
  // 解密失败：下行小二度 + 闷低通，明确的"不行"
  puzzle_fail: {
    dur: 0.24, peak: 0.45, priority: 2,
    adsr: { a: 0.004, d: 0.08, s: 0.2, r: 0.1 },
    oscs: [
      { type: 'sawtooth', f0: 233.08, f1: 196, detune: -6, gain: 0.35, filter: { type: 'lowpass', freq: 1200, q: 2 } },
      { type: 'sine', f0: 116.54, f1: 98, detune: 5, gain: 0.4, filter: { type: 'lowpass', freq: 600, q: 1 } },
    ],
  },
  // UI 点击：极短、清脆
  ui_click: {
    dur: 0.05, peak: 0.32, priority: 0,
    adsr: { a: 0.001, d: 0.02, s: 0.08, r: 0.02 },
    oscs: [
      { type: 'sine', f0: 1800, f1: 2400, detune: 0, gain: 0.6 },
      { type: 'triangle', f0: 900, detune: 8, gain: 0.25, filter: { type: 'highpass', freq: 400, q: 0.7 } },
    ],
  },
  // 石碑翻开：低沉共鸣 + 慢起音，像石头摩擦后的回响
  stele_open: {
    dur: 0.3, peak: 0.48, priority: 2,
    adsr: { a: 0.012, d: 0.15, s: 0.3, r: 0.12 },
    oscs: [
      { type: 'triangle', f0: 110, detune: -6, gain: 0.7, filter: { type: 'lowpass', freq: 700, q: 1.4 } },
      { type: 'sine', f0: 165, detune: 7, gain: 0.45 },
      { type: 'sine', f0: 330, detune: -9, gain: 0.2, filter: { type: 'lowpass', freq: 1600, q: 0.8 } },
    ],
  },
  // 连击：五声音阶上行（comboIndex 决定音高）
  combo: {
    dur: 0.14, peak: 0.42, priority: 1,
    penta: [523.25, 587.33, 659.25, 783.99, 880],
    adsr: { a: 0.004, d: 0.05, s: 0.28, r: 0.07 },
    oscs: [
      { type: 'sine', f0: 523.25, detune: -5, gain: 0.6 },
      { type: 'triangle', f0: 1046.5, detune: 7, gain: 0.25, filter: { type: 'lowpass', freq: 5200, q: 0.7 } },
    ],
  },
};

/** 音效名清单（顺序即文档顺序） */
export const SFX_NAMES = Object.keys(SFX_DEFS);

/** 安全取 localStorage（Node / 隐私模式都可能没有） */
function safeStorage() {
  try {
    if (typeof localStorage !== 'undefined' && localStorage) return localStorage;
  } catch (_) { /* 忽略 */ }
  return null;
}
function readNum(key, fallback) {
  const st = safeStorage();
  if (!st) return fallback;
  try {
    const raw = st.getItem(key);
    if (raw === null || raw === '') return fallback;
    const n = Number(raw);
    return Number.isFinite(n) ? n : fallback;
  } catch (_) { return fallback; }
}
function readBool(key, fallback) {
  const st = safeStorage();
  if (!st) return fallback;
  try {
    const raw = st.getItem(key);
    if (raw === null || raw === '') return fallback;
    return raw === '1' || raw === 'true';
  } catch (_) { return fallback; }
}
function writeStr(key, val) {
  const st = safeStorage();
  if (!st) return false;
  try { st.setItem(key, String(val)); return true; } catch (_) { return false; }
}
function clamp01(v, fallback = 0) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(1, n));
}

/**
 * 创建音效系统。
 * @param {object} [opts]
 * @param {number} [opts.volume=0.7] 0~1（会被持久化覆盖）
 * @param {boolean} [opts.muted] 静音初始值
 * @param {Function} [opts.AudioContext] 注入 AudioContext 构造器（单测用假实现）
 * @param {object} [opts.ctx] 直接注入已经建好的 AudioContext 实例
 * @param {boolean} [opts.persist=true] 是否读写 localStorage
 */
export function createSfx(opts = {}) {
  const persist = opts.persist !== false;
  const CtxCtor = opts.AudioContext
    || (typeof globalThis !== 'undefined' ? (globalThis.AudioContext || globalThis.webkitAudioContext) : null)
    || null;

  let volume = persist
    ? clamp01(readNum(STORAGE_KEYS.volume, opts.volume === undefined ? 0.7 : opts.volume))
    : clamp01(opts.volume === undefined ? 0.7 : opts.volume);
  let muted = persist ? readBool(STORAGE_KEYS.mute, opts.muted === true) : opts.muted === true;

  /** 单例 AudioContext + 主输出（绝不每帧新建） */
  let ctx = null;
  let master = null;
  let createdAtMs = Date.now();

  /** 正在发声的 voice（FIFO，用来做并发上限） */
  const voices = [];
  /** suspended 期间排队的播放请求 */
  const queue = [];
  const counters = { playCount: 0, queued: 0, dropped: 0, flushed: 0, byName: {}, flushOrder: [], flushSkipped: 0 };
  let lastPlay = null;
  let detachAutoResume = null;

  /** 是否支持（浏览器有 AudioContext，或注入了 ctx/构造器） */
  function supported() { return !!(opts.ctx || ctx || CtxCtor); }

  /** 懒创建 AudioContext（只建一次） */
  function ensureCtx() {
    if (ctx) return ctx;
    if (opts.ctx) {
      ctx = opts.ctx;
    } else if (CtxCtor) {
      try { ctx = new CtxCtor(); } catch (_) { ctx = null; }
    }
    if (ctx && !master) {
      try {
        master = ctx.createGain();
        master.gain.value = muted ? 0 : volume;
        master.connect(ctx.destination);
      } catch (_) { master = null; }
    }
    return ctx;
  }

  function ctxState() {
    if (!ctx) return null;
    try { return String(ctx.state || 'unknown'); } catch (_) { return 'unknown'; }
  }

  function applyVolume() {
    if (!master) return;
    const v = muted ? 0 : volume;
    try {
      if (typeof master.gain.setTargetAtTime === 'function' && ctx) {
        master.gain.setTargetAtTime(v, ctx.currentTime || 0, 0.01);
      } else {
        master.gain.value = v;
      }
    } catch (_) {
      try { master.gain.value = v; } catch (__) { /* 忽略 */ }
    }
  }

  /** 取某个音效名当前有效的 design（combo 会按 comboIndex 改基频） */
  function designOf(name, playOpts = {}) {
    const def = SFX_DEFS[name];
    if (!def) return null;
    const d = {
      dur: def.dur, peak: def.peak, priority: def.priority, adsr: def.adsr,
      oscs: def.oscs.map((o) => ({ ...o })),
    };
    if (def.penta && def.penta.length) {
      const idx = Math.max(0, Math.floor(Number(playOpts.comboIndex) || 0));
      const len = def.penta.length;
      const octave = Math.floor(idx / len);         // 每 5 连击升一个八度
      const base = def.penta[idx % len] * Math.pow(2, Math.min(2, octave));
      d.oscs.forEach((o, i) => {
        if (o.f0 !== undefined) o.f0 = o.f0 * (base / def.penta[0]);
        if (o.f1 !== undefined) o.f1 = o.f1 * (base / def.penta[0]);
        o.gain = (o.gain || 0.5) * (1 + Math.min(0.25, idx * 0.02));  // 越连越亮一点
      });
      d.pitch = base;
    }
    if (playOpts.pitch && d.pitch === undefined) {
      const mul = Number(playOpts.pitch) || 1;
      d.oscs.forEach((o) => {
        if (o.f0 !== undefined) o.f0 *= mul;
        if (o.f1 !== undefined) o.f1 *= mul;
      });
    }
    return d;
  }

  /** 清理一条 voice 的节点 */
  function disposeVoice(v) {
    const i = voices.indexOf(v);
    if (i >= 0) voices.splice(i, 1);
    for (const n of v.nodes) {
      try { if (n && typeof n.disconnect === 'function') n.disconnect(); } catch (_) { /* 忽略 */ }
    }
    v.nodes.length = 0;
  }

  /**
   * 并发上限：满了就丢最老的（优先丢优先级 ≤ 新音的）。
   * 若在场的**全都比新音重要** → 不牺牲它们，改丢新音（返回 false）。
   * 音乐性考虑：一个 ui_click 不该把 puzzle_ok 掐掉。
   */
  function makeRoom(priority) {
    if (voices.length < MAX_VOICES) return true;
    const victim = voices.find((v) => v.priority <= priority);
    if (!victim) return false;                // 都更重要 → 丢新音
    counters.dropped++;
    try {
      for (const o of victim.oscs) { if (o && typeof o.stop === 'function') o.stop(); }
    } catch (_) { /* 忽略 */ }
    disposeVoice(victim);
    return true;
  }

  /** 最近一次 synth 失败原因（play() 用它给出准确 reason） */
  let lastSynthReason = null;

  /** 真正合成一次（只在 ctx running 时调用） */
  function synth(name, design, playOpts = {}) {
    if (!ctx || !master) { lastSynthReason = 'unsupported'; return null; }
    lastSynthReason = null;
    const t0 = (Number(playOpts.when) || 0) + (ctx.currentTime || 0);
    const dur = Math.min(MAX_DURATION, Math.max(0.01, design.dur));
    const peak = clamp01(design.peak === undefined ? 0.5 : design.peak);
    const volGain = (playOpts.gain === undefined ? 1 : clamp01(playOpts.gain, 1));
    const a = Math.max(0.001, Number(design.adsr.a) || 0.005);
    const d = Math.max(0.001, Number(design.adsr.d) || 0.05);
    const s = clamp01(design.adsr.s === undefined ? 0.2 : design.adsr.s);
    const r = Math.max(0.001, Number(design.adsr.r) || 0.06);

    const voice = { name, priority: design.priority || 0, nodes: [], oscs: [], startAt: t0, endAt: t0 + dur };
    if (!makeRoom(voice.priority)) { lastSynthReason = 'voice-limit'; return null; }

    for (const od of design.oscs) {
      const delay = Number(od.delay) || 0;
      const start = t0 + delay;
      const stop = start + dur;
      let osc = null;
      let gainNode = null;
      let filterNode = null;
      try {
        osc = ctx.createOscillator();
        osc.type = od.type || 'sine';
        if (typeof osc.frequency.setValueAtTime === 'function') {
          osc.frequency.setValueAtTime(od.f0, start);
          if (od.f1 !== undefined && typeof osc.frequency.linearRampToValueAtTime === 'function') {
            osc.frequency.linearRampToValueAtTime(od.f1, stop);
          }
        } else {
          osc.frequency.value = od.f0;
        }
        if (od.detune !== undefined && osc.detune) {
          if (typeof osc.detune.setValueAtTime === 'function') osc.detune.setValueAtTime(od.detune, start);
          else osc.detune.value = od.detune;
        }

        gainNode = ctx.createGain();
        // ADSR：a 起 → d 落到 sustain → 持续到 (dur-r) → r 收到 0
        const g = gainNode.gain;
        const oscPeak = peak * (od.gain === undefined ? 0.5 : od.gain) * volGain;
        const susLevel = Math.max(0.0001, oscPeak * s);
        const decayEnd = Math.min(stop, start + a + d);
        const releaseStart = Math.max(decayEnd, stop - r);
        if (typeof g.setValueAtTime === 'function') {
          g.setValueAtTime(0.0001, start);
          if (typeof g.linearRampToValueAtTime === 'function') {
            g.linearRampToValueAtTime(oscPeak, start + a);
            g.linearRampToValueAtTime(susLevel, decayEnd);
            g.setValueAtTime(susLevel, releaseStart);
            g.linearRampToValueAtTime(0.0001, stop);
          } else {
            g.value = oscPeak;
          }
        } else {
          g.value = oscPeak;
        }

        let tail = gainNode;
        if (od.filter) {
          filterNode = ctx.createBiquadFilter();
          filterNode.type = od.filter.type || 'lowpass';
          if (filterNode.frequency) {
            if (typeof filterNode.frequency.setValueAtTime === 'function') {
              filterNode.frequency.setValueAtTime(od.filter.freq || 1000, start);
            } else {
              filterNode.frequency.value = od.filter.freq || 1000;
            }
          }
          if (filterNode.Q !== undefined) filterNode.Q.value = od.filter.q === undefined ? 1 : od.filter.q;
          gainNode.connect(filterNode);
          tail = filterNode;
        }
        osc.connect(gainNode);
        tail.connect(master);

        osc.start(start);
        osc.stop(stop);
        if (typeof osc.onended !== 'undefined' || 'onended' in osc) {
          osc.onended = () => { disposeVoice(voice); };
        }
        voice.nodes.push(osc, gainNode);
        if (filterNode) voice.nodes.push(filterNode);
        voice.oscs.push(osc);
      } catch (_) {
        // 任何一个节点建失败都不许影响其它音 / 上层逻辑
        try { if (gainNode) gainNode.disconnect(); } catch (__) { /* 忽略 */ }
      }
    }

    if (!voice.nodes.length) return null;
    voices.push(voice);
    return voice;
  }

  /**
   * 播一个音效。
   * @param {string} name SFX_DEFS 里的名字
   * @param {object} [playOpts] { comboIndex, when, gain, pitch }
   * @returns {{played:boolean, reason?:string, name?:string, voices?:number}}
   */
  function play(name, playOpts = {}) {
    // 先计数（含未知名字），诊断时能看到"有人调了但名字写错了"
    counters.playCount++;
    counters.byName[name] = (counters.byName[name] || 0) + 1;
    lastPlay = { name, at: Date.now() };

    const def = SFX_DEFS[name];
    if (!def) return { played: false, reason: 'unknown-name' };
    if (muted || volume <= 0.0001) return { played: false, reason: 'muted' };
    if (!supported()) return { played: false, reason: 'unsupported' };

    const c = ensureCtx();
    if (!c || !master) return { played: false, reason: 'unsupported' };

    // suspended / interrupted 期间：排队，等 resume 后补播（不丢音）
    const st = ctxState();
    if (st !== 'running') {
      if (queue.length >= MAX_QUEUED) {
        queue.shift();                      // 队列满了丢最老的
        counters.dropped++;
      }
      queue.push({ name, opts: playOpts, at: Date.now() });
      counters.queued++;
      return { played: false, reason: 'queued', queued: queue.length };
    }

    const design = designOf(name, playOpts);
    if (!design) return { played: false, reason: 'unknown-name' };
    const v = synth(name, design, playOpts);
    return v
      ? { played: true, name, voices: voices.length }
      : { played: false, reason: lastSynthReason || 'synth-failed' };
  }

  /**
   * 恢复 AudioContext（浏览器要求首次用户手势后才行）。
   * resume 成功后把排队中的请求按顺序补播（超龄的丢掉）。
   * @returns {Promise<boolean>}
   */
  function resume() {
    if (!supported()) return Promise.resolve(false);
    const c = ensureCtx();
    if (!c) return Promise.resolve(false);
    applyVolume();
    let p = null;
    try { p = typeof c.resume === 'function' ? c.resume() : null; } catch (_) { p = null; }
    return Promise.resolve(p).then(() => {
      const running = ctxState() === 'running';
      if (running) flushQueue();
      return running;
    }).catch(() => false);
  }

  /** 把排队中的播放补出来（顺序 = 入队顺序；超龄的丢弃，且绝不重复播放） */
  function flushQueue() {
    if (!queue.length) return 0;
    const now = Date.now();
    const pending = queue.splice(0, queue.length);   // 先清空 → 天然不会重复补播
    let n = 0;
    for (const item of pending) {
      if (now - item.at > QUEUE_MAX_AGE * 1000) {    // 超龄：不补播
        counters.flushSkipped++;
        counters.dropped++;
        continue;
      }
      const design = designOf(item.name, item.opts);
      if (!design) continue;
      if (synth(item.name, design, item.opts)) {
        n++;
        counters.flushOrder.push(item.name);
      }
    }
    counters.flushed += n;
    return n;
  }

  /**
   * 绑定"首次用户手势 → resume"。浏览器里调一次即可。
   * @param {object} [target] 默认 window
   * @returns {Function} 解绑函数（无环境时是空函数）
   */
  function attachAutoResume(target) {
    if (detachAutoResume) return detachAutoResume;
    const host = target || (typeof window !== 'undefined' ? window : null);
    if (!host || typeof host.addEventListener !== 'function') return () => {};
    const events = ['keydown', 'pointerdown', 'touchstart', 'click'];
    const onGesture = () => {
      resume();
      detach();
    };
    function detach() {
      for (const e of events) {
        try { host.removeEventListener(e, onGesture, true); } catch (_) { /* 忽略 */ }
      }
      detachAutoResume = null;
    }
    for (const e of events) {
      try { host.addEventListener(e, onGesture, true); } catch (_) { /* 忽略 */ }
    }
    detachAutoResume = detach;
    return detach;
  }

  /** 设置音量（0~1，超出裁剪）；会持久化 */
  function setVolume(v) {
    volume = clamp01(v, volume);
    applyVolume();
    if (persist) writeStr(STORAGE_KEYS.volume, volume.toFixed(3));
    return volume;
  }

  /** 静音开关；会持久化 */
  function mute(on) {
    muted = on === undefined ? true : !!on;
    applyVolume();
    if (persist) writeStr(STORAGE_KEYS.mute, muted ? '1' : '0');
    return muted;
  }

  /** 目前真正在发声的条目（按结束时间清理） */
  function activeVoices() {
    const now = ctx ? (Number(ctx.currentTime) || 0) : 0;
    for (let i = voices.length - 1; i >= 0; i--) {
      if (voices[i].endAt <= now) disposeVoice(voices[i]);
    }
    return voices.length;
  }

  /** 诊断快照（纯数据） */
  function state() {
    return {
      supported: supported(),
      unsupported: !supported(),          // Node / 无 WebAudio 环境为 true
      ctxState: ctxState(),               // 'running' | 'suspended' | null
      volume,
      muted,
      maxVoices: MAX_VOICES,
      activeVoices: activeVoices(),
      queued: queue.length,
      playCount: counters.playCount,
      dropped: counters.dropped,
      flushed: counters.flushed,
      byName: { ...counters.byName },
      flushOrder: counters.flushOrder.slice(),
      flushSkipped: counters.flushSkipped,
      names: SFX_NAMES.slice(),
      lastPlay: lastPlay ? { ...lastPlay } : null,
      storageKeys: { ...STORAGE_KEYS },
      queueMaxAge: QUEUE_MAX_AGE,
      maxDuration: MAX_DURATION,
      ageMs: Date.now() - createdAtMs,
    };
  }

  /** 释放：断开所有节点与主输出（不 close 外部注入的 ctx） */
  function dispose() {
    if (detachAutoResume) { try { detachAutoResume(); } catch (_) { /* 忽略 */ } detachAutoResume = null; }
    for (const v of voices.slice()) disposeVoice(v);
    voices.length = 0;
    queue.length = 0;
    try { if (master) master.disconnect(); } catch (_) { /* 忽略 */ }
    master = null;
  }

  return {
    play,
    resume,
    setVolume,
    mute,
    state,
    dispose,
    attachAutoResume,
    /** 直接读某音效的合成设计（测试/调参用） */
    designOf: (name, playOpts) => designOf(name, playOpts),
    names: () => SFX_NAMES.slice(),
    /** 当前音量/静音（避免为取值再解构 state） */
    volume: () => volume,
    muted: () => muted,
  };
}

/**
 * ============================================================
 * 音效挂载清单（给整合步；按文件 + 行为描述，不含行号）
 * ============================================================
 * 优先级：★★★ = 必须有（没有就像"哑巴游戏"）/ ★★ = 强烈建议 / ★ = 锦上添花（时间不够可砍）
 *
 * | 优先级 | 事件 | 文件 / 行为 | 音效 |
 * |---|---|---|---|
 * | ★★★ | 起跳 | controller.js：跳跃按下且在地面、非攀爬 | jump |
 * | ★★★ | 落地 | controller.js：上一帧空中 → 本帧 onGround（状态变化才播，别每帧） | land |
 * | ★★★ | 解密成功 | parkour.js：谜题输入正确、解锁分支 | puzzle_ok |
 * | ★★★ | 解密失败 | parkour.js：谜题输入错误分支 | puzzle_fail |
 * | ★★★ | 连跳 | parkour.js：combo 计数增加时（`play('combo', { comboIndex })`，失败/中断不播） | combo |
 * | ★★ | 踩存档点/检查点 | parkour.js：savePoints 命中且换了 lastSaveId | checkpoint |
 * | ★★ | 传送门解锁 | parkour.js：unlockPortals() | portal_open |
 * | ★★ | 传送门使用 | parkour.js：tryUsePortal 成功传送到对侧 | portal_use |
 * | ★★ | 石碑翻开 | index.js：石碑交互首次读到线索 | stele_open |
 * | ★ | UI 点击 / E 交互 | index.js：交互键触发、按钮点击 | ui_click |
 *
 * 优先级（合成侧 priority 字段，用于并发抢占，与上表"接线优先级"是两件事）：
 *   puzzle_ok/puzzle_fail/checkpoint/portal_open/stele_open = 2（高，不会被轻音挤掉）
 *   portal_use/combo = 1（中）; jump/land/ui_click = 0（低，先被丢）
 *
 * 接线要点：
 *   - index.js 里 `const sfx = createSfx({ volume: 0.7 }); sfx.attachAutoResume();`
 *     （必须在**首次用户按键/点击**的监听里 resume；attachAutoResume 已封装）
 *   - 传给 parkour：`createParkour({ scene, world, sfx })`，parkour 内部调 `sfx.play('checkpoint')`
 *   - 音量/静音已持久化（bn_adv_sfx_vol / bn_adv_sfx_mute），不需要再写设置面板存储
 *   - **不要** 每帧调用 play：land / checkpoint / combo 都要"状态变化才播"
 * ============================================================
 */
