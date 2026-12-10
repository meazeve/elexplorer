/**
 * ============================================================
 * 冒险模式 —— 打歌关卡（rhythm_stage.js）
 * ============================================================
 * 需求（2026-11-17，用户：「走近 NPC 说话，说完应该开始打歌」）：
 *   玩家走近少女 → 首遇剧本读完 → **进入 3 轨节奏小游戏** → 结算按表现回写情绪/好感。
 *
 * 为什么不用音游主流程（main.js 的 startGame / enterAdventure）：
 *   1) main.js / index.html 本轮**禁改**（硬约束）；
 *   2) 主流程的打歌生命周期和探索模式互相打断（enterAdventure 会接管整个覆盖层），
 *      复用它的风险与回滚面都很大。
 *   所以这里做成 adventure/ 自包含的轻量节奏关：纯程序化（DOM 表现 + WebAudio 合成节拍），
 *   不新增任何音频/图片资产，失败也不影响原玩法（参考 parkour.js 的接入约定）。
 *
 * 接入约定（与 parkour.js 一致）：
 *   const rhythm = createRhythmStage({ host, onFinish, tip });
 *   rhythm.start({ girl: 'luxi' });          // 进入
 *   rhythm.update(dt);                       // 主循环每帧（也可用 __adv.tick 确定性推进）
 *   rhythm.state();                          // 全部状态可读出（诊断口 __adv.rhythm()）
 *   rhythm.dispose();                        // 退出时彻底释放（监听 / DOM / 音频节点）
 *
 * 键盘策略（血泪教训：别再出现"独占卡死"）：
 *   · 只在 countdown / playing 阶段用 **capture 阶段** 监听 A/S/D 与 ←↓→，并 preventDefault；
 *   · 结算面板出现的瞬间就 **removeEventListener** —— 移动键立刻还回 controller；
 *   · Esc 随时退出（算放弃，不清零已有分数，也不改剧情）；
 *   · index.js 的 onKey 在 rhythm.isActive() 时提前 return，避免 E/I/V/B 之类被误触。
 */

import { MODE_WINDOWS } from '../judge_windows.js';

/** 三轨按键映射：A/S/D 与 ←↓→ 等价（WASD 里的 W 留给跳跃，S/D 只在关内接管） */
export const LANE_KEYS = {
  a: 0, s: 1, d: 2,
  arrowleft: 0, arrowdown: 1, arrowright: 2,
};

/** 判定窗口（秒）：Perfect 更严，Good 兜底；毫秒值取自 judge_windows.js，/1000 换秒 */
export const WINDOWS = {
  perfect: MODE_WINDOWS.adventure.perfect / 1000,
  good:    MODE_WINDOWS.adventure.good    / 1000,
};

/** 节奏关参数（可调项集中在这里，便于后续调手感） */
export const RHYTHM_CFG = {
  bpm: 128,
  duration: 36,            // 一局时长 s（任务要求 30~45s）
  approach: 2.2,           // 音符从出现到判定线的下落时长 s
  countdown: 3,            // 倒计时 s（3/2/1）
  leadInBeats: 4,          // 前奏拍数（给玩家一个呼吸）
  laneAreaHeight: 380,     // 判定区高度 px（视觉用）
  perfectScore: 100,
  goodScore: 50,
  comboBonus: 2,           // 每连击额外加成分（上限见 comboBonusCap）
  comboBonusCap: 200,
  /** 通关门槛：准确率 */
  passAcc: 0.6,
};

/** 稳定 PRNG（mulberry32）：谱面按 seed 确定性生成，QA 可复现，不依赖网络/音频 */
function mulberry32(seed) {
  let a = seed >>> 0;
  return function rnd() {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 字符串 → 稳定整数 seed */
function hashSeed(s) {
  let h = 2166136261 >>> 0;
  const str = String(s || '');
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

/**
 * 生成谱面：每拍按权重落音符，偶尔双押；最后一拍前收尾（避免结算前一刻还在判）。
 * @returns {Array<{t:number,lane:number,judged:boolean,result:string}>}
 */
export function buildChart({ seed = 'luxi', bpm = RHYTHM_CFG.bpm, duration = RHYTHM_CFG.duration } = {}) {
  const rnd = mulberry32(hashSeed(seed));
  const beat = 60 / bpm;
  const notes = [];
  const startT = RHYTHM_CFG.leadInBeats * beat;      // 前奏
  const endT = duration - 1.2;                       // 收尾留白
  let lastLane = 1;
  for (let b = 0; ; b++) {
    const t = startT + b * beat;
    if (t > endT) break;
    const r = rnd();
    // 密度：主拍必落（前 8 拍稀一点），其余按概率
    const dense = b >= 8;
    let lanes = [];
    if (!dense) {
      if (r < 0.55) lanes = [Math.floor(rnd() * 3)];
    } else if (r < 0.52) {
      lanes = [Math.floor(rnd() * 3)];
    } else if (r < 0.82) {
      lanes = [Math.floor(rnd() * 3)];
    } else if (r < 0.93) {
      // 双押：两轨同时
      const a = Math.floor(rnd() * 3);
      let c = (a + 1 + Math.floor(rnd() * 2)) % 3;
      lanes = [a, c];
    } else {
      lanes = [];   // 留白，给玩家喘息
    }
    // 避免同一轨连续 4 次（手感顺滑）
    if (lanes.length === 1 && lanes[0] === lastLane && rnd() < 0.45) {
      lanes = [(lanes[0] + 1 + Math.floor(rnd() * 2)) % 3];
    }
    for (const lane of lanes) {
      notes.push({ t: +t.toFixed(3), lane, judged: false, result: 'pending' });
      lastLane = lane;
    }
  }
  notes.sort((x, y) => x.t - y.t);
  return notes;
}

/** 曲目元数据。音频放入 music/audio/ 后按路径自动播放；文件缺失时回退节拍器。 */
export const RHYTHM_TRACKS = {
  girls: {
    luxi: { id: 'luxi-theme', title: '误差之外', artist: '律析', style: '未来感合成器流行', audioUrl: 'music/audio/suno/BT_LUXI_误差之外.mp3' },
    aliu: { id: 'aliu-theme', title: '把安静踩碎', artist: '阿琉', style: '流行朋克 / 街头摇滚', audioUrl: 'music/audio/suno/BT_ALIU_把安静踩碎.mp3' },
    lingyue: { id: 'lingyue-theme', title: '潮汐替我记得', artist: '聆月', style: '独立民谣抒情', audioUrl: 'music/audio/suno/BT_LINGYUE_潮汐替我记得.mp3' },
  },
  islands: {
    a: { id: 'island-a-theme', title: '误差之外', artist: '律析', style: '未来感合成器流行', audioUrl: 'music/audio/suno/BT_LUXI_误差之外.mp3' },
    b: { id: 'island-b-theme', title: '把安静踩碎', artist: '阿琉', style: '流行朋克 / 街头摇滚', audioUrl: 'music/audio/suno/BT_ALIU_把安静踩碎.mp3' },
    c: { id: 'island-c-theme', title: '潮汐替我记得', artist: '聆月', style: '独立民谣抒情', audioUrl: 'music/audio/suno/BT_LINGYUE_潮汐替我记得.mp3' },
    d: { id: 'island-d-theme', title: '把世界唱回来', artist: '节拍旅人', style: '电影感电子摇滚', audioUrl: 'music/audio/suno/BT_THEME_把世界唱回来.mp3' },
  },
};

/** 少女 id → 中文名（仅用于玩家可见文案；state()/result 里仍保留原 id） */
const GIRL_NAMES = { luxi: '律析', aliu: '阿琉', lingyue: '聆月' };

function resolveTrack({ girl, island, trackId } = {}) {
  const candidates = [RHYTHM_TRACKS.islands[island], RHYTHM_TRACKS.girls[girl]];
  for (const track of candidates) {
    if (track && (!trackId || track.id === trackId)) return { ...track };
  }
  for (const group of [RHYTHM_TRACKS.islands, RHYTHM_TRACKS.girls]) {
    const found = Object.values(group).find((track) => track.id === trackId);
    if (found) return { ...found };
  }
  return { id: 'default', title: '节奏共鸣', artist: GIRL_NAMES[girl] || girl || '—', style: '电子节拍', audioUrl: null };
}

/** 准确率 / 评级 */
function gradeOf(acc) {
  if (acc >= 0.95) return 'S';
  if (acc >= 0.85) return 'A';
  if (acc >= 0.7) return 'B';
  if (acc >= 0.5) return 'C';
  return 'D';
}

/**
 * 创建节奏关。
 * @param {object} opts
 * @param {HTMLElement} [opts.host]   覆盖层容器（index.js 的 wrap；缺省 body）
 * @param {(r:object)=>void} [opts.onFinish] 结算回调（成功/失败/放弃都调用，带完整 result）
 * @param {(msg:string)=>void} [opts.tip]     复用主界面底部提示
 */
export function createRhythmStage({ host = null, onFinish = null, tip = null } = {}) {
  // ---------- 状态（全部可在 state() 里读出） ----------
  let active = false;
  let phase = 'idle';            // idle | countdown | playing | result
  let girl = null;
  let island = null;
  let track = resolveTrack();
  let chart = [];
  let t = 0;                     // 关内时间（由 update 累加，天然可被 __adv.tick 推进）
  let countdownT = 0;
  let bpm = RHYTHM_CFG.bpm;
  let duration = RHYTHM_CFG.duration;
  let seed = 'luxi';
  let attempts = 0;              // 第几次尝试（1 起）

  const counts = { perfect: 0, good: 0, miss: 0 };
  let score = 0;
  let combo = 0;
  let maxCombo = 0;
  let result = null;             // 结算快照
  let lastJudge = null;          // { lane, result, dt, at }
  let keyboardCaptured = false;  // 当前是否真的握着键盘
  let judgeFlashT = 0;
  let nextBeatIdx = 0;           // 节拍器已播到第几拍
  /**
   * 自动推进开关（默认 true）。
   * 关掉后：主循环里的 update(dt) 不再推进时间，只有 tick(frames, dt) 会推进。
   * 这是给 QA 用的确定性开关 —— 与 controller.step 同一套思路：
   * 低帧率/网络往返会把"按键时机"吃掉，必须能把时间轴拿在手里才能断言判定结果。
   */
  let autoAdvance = true;

  // ---------- DOM ----------
  let root = null;               // 覆盖层根
  let areaEl = null;             // 判定区
  let laneEls = [];              // 3 条轨
  let noteEls = [];              // 与 chart 同序的 DOM 节点
  let winLo = 0;                 // 可视窗口下界：之前的音符已滑出底部（已隐藏）
  let winHi = 0;                 // 可视窗口上界：之后的音符尚未出现（保持隐藏）
  let scoreEl = null;
  let headEl = null;
  let trackEl = null;
  let comboEl = null;
  let accEl = null;
  let judgeEl = null;
  let resultEl = null;
  let cdEl = null;

  // ---------- WebAudio 节拍器与可选曲目音频 ----------
  let audioCtx = null;
  let audioMuted = false;
  let songAudio = null;
  let songAudioFailed = false;

  function stopSongAudio() {
    if (!songAudio) return;
    songAudio.pause();
    songAudio.removeAttribute('src');
    songAudio.load();
    songAudio = null;
  }

  function startSongAudio() {
    stopSongAudio();
    songAudioFailed = false;
    if (!track || !track.audioUrl || typeof Audio === 'undefined') return false;
    try {
      const audio = new Audio(track.audioUrl);
      audio.loop = true;
      audio.volume = 0.7;
      audio.addEventListener('error', () => {
        if (songAudio !== audio) return;
        songAudioFailed = true;
        stopSongAudio();
      }, { once: true });
      songAudio = audio;
      const pending = audio.play();
      if (pending && typeof pending.catch === 'function') {
        pending.catch((e) => {
          if (songAudio !== audio) return;
          songAudioFailed = true;
          stopSongAudio();
          console.warn('[节奏关] 曲目播放失败，回退至合成节拍:', e && e.message);
        });
      }
      return true;
    } catch (e) {
      songAudioFailed = true;
      stopSongAudio();
      console.warn('[节奏关] 曲目加载失败，回退至合成节拍:', e && e.message);
      return false;
    }
  }

  function ensureAudio() {
    if (audioMuted) return null;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) { audioMuted = true; return null; }
      if (!audioCtx) audioCtx = new AC();
      if (audioCtx.state === 'suspended' && audioCtx.resume) {
        audioCtx.resume().catch((e) => console.warn('[节奏关] 音频恢复失败:', e && e.message));
      }
      return audioCtx;
    } catch (e) {
      audioMuted = true;
      console.warn('[节奏关] WebAudio 不可用，节拍静音:', e && e.message);
      return null;
    }
  }

  /** 播一个合成节拍：仅当没有可用曲目音频时作为回退 */
  function clickBeat(strong) {
    if (track && track.audioUrl && !songAudioFailed) return;
    const ctx = ensureAudio();
    if (!ctx) return;
    try {
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = strong ? 'square' : 'triangle';
      osc.frequency.setValueAtTime(strong ? 880 : 587.33, now);
      const peak = strong ? 0.16 : 0.075;
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.exponentialRampToValueAtTime(peak, now + 0.006);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + (strong ? 0.13 : 0.08));
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.16);
    } catch (e) {
      // 音频失败绝不影响玩法：静默降级
      console.warn('[节奏关] 节拍合成失败:', e && e.message);
    }
  }

  /** 判定音：Perfect 更高更脆，Good 平，Miss 低闷 */
  function clickJudge(kind) {
    const ctx = ensureAudio();
    if (!ctx) return;
    try {
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = kind === 'miss' ? 'sawtooth' : 'sine';
      osc.frequency.setValueAtTime(kind === 'perfect' ? 1174.66 : kind === 'good' ? 783.99 : 196, now);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.exponentialRampToValueAtTime(0.09, now + 0.004);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.09);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.11);
    } catch (e) {
      console.warn('[节奏关] 判定音失败:', e && e.message);
    }
  }

  // ---------- 建 DOM ----------
  // 音符的尺寸/材质/分轨配色全部在 adventure/adventure-ui.css 的 .rh-note 里；
  // 这里只留 class，逐帧只改 el.style.top / opacity / display（位置是状态，不是样式）。
  function buildDom() {
    if (root) return;
    root = document.createElement('div');
    root.id = 'adv-rhythm';
    root.className = 'adv-rh';
    root.innerHTML = [
      // 标题区
      '<div class="adv-rh__head">',
      '  <div id="rh-head" class="adv-rh__title">节奏共鸣</div>',
      '  <div id="rh-track" class="adv-rh__track" aria-live="polite"></div>',
      '  <div id="rh-sub" class="adv-rh__sub">',
      '    <span class="c-keycap adv-keycap">A</span><span class="c-keycap adv-keycap">S</span><span class="c-keycap adv-keycap">D</span>',
      '    或 ←　↓　→ 击打　·　<span class="c-keycap adv-keycap adv-keycap--wide">Esc</span> 放弃</div>',
      '</div>',

      // 分数 / 连击 / 准确
      '<div class="adv-rh__stats">',
      '  <div class="rh-stat"><span>分数</span><b id="rh-score">0</b></div>',
      '  <div class="rh-stat"><span>连击</span><b id="rh-combo">0</b></div>',
      '  <div class="rh-stat"><span>准确</span><b id="rh-acc">100%</b></div>',
      '</div>',

      // 判定区：3 条玻璃轨（轨宽由 CSS 的 --adv-lane-w = --w-lane * 0.9 决定）
      '<div id="rh-area" class="rh-area">',
      '  <div class="rh-lanes">',
      '    <div class="rh-lane" data-lane="0"></div>',
      '    <div class="rh-lane" data-lane="1"></div>',
      '    <div class="rh-lane" data-lane="2"></div>',
      '  </div>',
      '  <div class="rh-line" aria-hidden="true"></div>',
      '  <div class="rh-keys" aria-hidden="true">',
      '    <div class="rh-key"><span class="c-keycap adv-keycap">A</span></div>',
      '    <div class="rh-key"><span class="c-keycap adv-keycap">S</span></div>',
      '    <div class="rh-key"><span class="c-keycap adv-keycap">D</span></div>',
      '  </div>',
      '</div>',

      // 判定字（颜色由 .is-perfect/.is-good/.is-miss 决定；opacity 由计时器驱动）
      '<div id="rh-judge" class="rh-judge"></div>',
      // 倒计时
      '<div id="rh-cd" class="rh-cd"></div>',
    ].join('');
    (host || document.body).appendChild(root);

    areaEl = root.querySelector('#rh-area');
    laneEls = Array.from(root.querySelectorAll('.rh-lane'));
    headEl = root.querySelector('#rh-head');
    scoreEl = root.querySelector('#rh-score');
    trackEl = root.querySelector('#rh-track');
    comboEl = root.querySelector('#rh-combo');
    accEl = root.querySelector('#rh-acc');
    judgeEl = root.querySelector('#rh-judge');
    cdEl = root.querySelector('#rh-cd');
  }

  /** 为谱面建音符 DOM（一次性建好，每帧只改 style.top，避免反复创建节点） */
  function buildNoteEls() {
    for (const el of noteEls) { if (el && el.remove) el.remove(); }
    noteEls = [];
    winLo = 0; winHi = 0;        // 可视窗口游标随谱面重置
    for (const n of chart) {
      const el = document.createElement('div');
      el.className = 'rh-note';
      el.dataset.lane = String(n.lane);
      el.style.display = 'none'; // 初始隐藏；进入可视窗口时由 paintNotes 打开
      laneEls[n.lane].appendChild(el);
      noteEls.push(el);
    }
  }

  /**
   * UI 素材（ai-2d / task-4）：连击数字用 assets/ui/ui_digit_0~9_v2.png。
   * manifest 的 css_usage：单张透明 PNG，按数字切 src；不加 box-shadow（PNG 自带发光）。
   * 任何一张加载失败 → 该位直接退回文本，绝不出现空白。
   */
  const UI_DIGIT = (d) => 'assets/ui/ui_digit_' + d + '_v2.png';
  let lastComboPainted = -1;

  /** 把连击数画成数字图（只在数值变化时重绘，避免每帧建 DOM） */
  function paintComboDigits(v) {
    if (!comboEl) return;
    if (v === lastComboPainted) return;
    lastComboPainted = v;
    const s = String(v);
    let html = '';
    for (const ch of s) {
      if (!/[0-9]/.test(ch)) { html += ch; continue; }
      // 尺寸/对齐在 CSS 的 .rh-digit；加载失败自行隐藏（保留纯文本兜底）
      html += '<img class="rh-digit" src="' + UI_DIGIT(ch) + '" alt="' + ch + '" '
        + 'onerror="this.style.display=\'none\'">';
    }
    comboEl.innerHTML = html || '0';
  }

  // ---------- 渲染 ----------
  function paintHud() {
    const judged = counts.perfect + counts.good + counts.miss;
    const acc = judged
      ? (counts.perfect * 1 + counts.good * 0.6) / judged
      : 1;
    if (scoreEl) scoreEl.textContent = String(score);
    paintComboDigits(combo);
    if (accEl) accEl.textContent = Math.round(acc * 100) + '%';
    return acc;
  }

  /**
   * 只处理可视窗口 [winLo, winHi) 内的音符（chart 已按 t 升序，关内 t 单调递增）：
   *   winHi 吞入 p ≤ 1（已出现）的音符；winLo 吐出 p < -0.25（已滑出底部）的音符并隐藏。
   * 显隐 / top / opacity 的计算与原逐帧全量遍历完全一致。
   */
  function paintNotes() {
    const H = RHYTHM_CFG.laneAreaHeight;
    const A = RHYTHM_CFG.approach;
    while (winHi < chart.length && !((chart[winHi].t - t) / A > 1)) winHi++;
    while (winLo < winHi && (chart[winLo].t - t) / A < -0.25) {
      const el = noteEls[winLo];
      if (el) el.style.display = 'none';
      winLo++;
    }
    for (let i = winLo; i < winHi; i++) {
      const n = chart[i];
      const el = noteEls[i];
      if (!el) continue;
      if (n.judged) { el.style.display = 'none'; continue; }
      const p = (n.t - t) / A;   // 1 → 刚出现（顶部）；0 → 判定线
      el.style.display = 'block';
      const top = (1 - p) * H - 8;
      el.style.top = Math.max(-20, Math.min(H + 20, top)).toFixed(1) + 'px';
      // 越接近判定线越亮
      el.style.opacity = String(Math.max(0.35, Math.min(1, 0.45 + p * 0.55)));
    }
  }

  function flashJudge(kind) {
    if (!judgeEl) return;
    // 文案 + 语义 class（颜色在 CSS 的 .rh-judge.is-perfect/.is-good/.is-miss）
    judgeEl.textContent = kind === 'perfect' ? 'PERFECT' : kind === 'good' ? 'GOOD' : 'MISS';
    judgeEl.className = 'rh-judge is-' + kind;
    judgeEl.style.opacity = '1';     // 视觉计时状态，由 judgeFlashT 驱动
    judgeFlashT = 0.42;
  }

  // ---------- 键盘 ----------
  /** 只有 countdown / playing 期间才真的握键盘（结算面板一出现就还回去） */
  function attachKeys() {
    if (keyboardCaptured) return;
    window.addEventListener('keydown', onKeyDownCapture, true);
    window.addEventListener('keyup', onKeyUpCapture, true);
    keyboardCaptured = true;
  }
  function detachKeys() {
    if (!keyboardCaptured) return;
    window.removeEventListener('keydown', onKeyDownCapture, true);
    window.removeEventListener('keyup', onKeyUpCapture, true);
    keyboardCaptured = false;
  }

  function onKeyDownCapture(e) {
    if (!active || !keyboardCaptured) return;
    const k = (e.key || '').toLowerCase();
    if (k === 'escape') {
      e.preventDefault(); e.stopPropagation();
      abandon();
      return;
    }
    const lane = LANE_KEYS[k];
    if (lane === undefined) return;
    // 只接管三轨键；其余键（含 W 跳跃）不拦，避免"独占卡死"
    e.preventDefault();
    e.stopPropagation();
    if (e.repeat) return;
    hit(lane);
  }

  function onKeyUpCapture(e) {
    if (!active || !keyboardCaptured) return;
    const lane = LANE_KEYS[(e.key || '').toLowerCase()];
    if (lane === undefined) return;
    e.preventDefault();
    e.stopPropagation();
  }

  // ---------- 判定 ----------
  /** 某轨击打：取最近的未判定音符，按时间差给 Perfect / Good */
  function hit(lane) {
    if (phase !== 'playing') return null;
    let best = null;
    let bestIdx = -1;
    for (let i = 0; i < chart.length; i++) {
      const n = chart[i];
      if (n.judged || n.lane !== lane) continue;
      const d = Math.abs(n.t - t);
      if (d <= WINDOWS.good && (best === null || d < best)) { best = d; bestIdx = i; }
    }
    if (bestIdx < 0) {
      lastJudge = { lane, result: 'none', dt: null, at: +t.toFixed(3) };
      return null;
    }
    const kind = best <= WINDOWS.perfect ? 'perfect' : 'good';
    applyJudge(bestIdx, kind);
    return { lane, result: kind, dt: +best.toFixed(3), at: +t.toFixed(3) };
  }

  function applyJudge(idx, kind) {
    const n = chart[idx];
    if (!n || n.judged) return;
    n.judged = true;
    n.result = kind;
    counts[kind]++;
    combo = kind === 'miss' ? 0 : combo + 1;
    if (combo > maxCombo) maxCombo = combo;
    const base = kind === 'perfect' ? RHYTHM_CFG.perfectScore : kind === 'good' ? RHYTHM_CFG.goodScore : 0;
    const bonus = Math.min(RHYTHM_CFG.comboBonusCap, combo * RHYTHM_CFG.comboBonus);
    score += base + (kind === 'miss' ? 0 : bonus);
    lastJudge = { lane: n.lane, result: kind, dt: +(t - n.t).toFixed(3), at: +t.toFixed(3) };
    flashJudge(kind);            // 只换显示用的 class，判定/计分逻辑未改动
    clickJudge(kind);
  }

  // ---------- 生命周期 ----------
  /**
   * 进入节奏关。
   * @param {object} opts { girl, island, trackId, bpm, duration, seed, reason }
   */
  function start(opts = {}) {
    if (active) return { ok: false, reason: 'already_active' };
    girl = opts.girl || 'luxi';
    island = opts.island || null;
    track = resolveTrack({ girl, island, trackId: opts.trackId });
    songAudioFailed = false;
    seed = opts.seed || girl;
    attempts = Math.max(1, Number(opts.attempts) || 1);
    return beginRun(opts);
  }

  function beginRun(opts = {}) {
    buildDom();
    if (headEl) headEl.textContent = track.title + ' · ' + track.artist;
    if (trackEl) trackEl.textContent = track.title + ' · ' + track.artist + ' · ' + track.style;
    active = true;
    phase = 'countdown';
    countdownT = RHYTHM_CFG.countdown;
    t = 0;
    score = 0; combo = 0; maxCombo = 0;
    counts.perfect = 0; counts.good = 0; counts.miss = 0;
    result = null;
    lastJudge = null;
    judgeFlashT = 0;
    nextBeatIdx = 0;
    lastComboPainted = -1;      // 连击数字图强制重绘（重试后 combo 归零也要刷新）
    chart = buildChart({ seed: seed + ':' + String(opts.seedTag || ''), bpm, duration });
    buildNoteEls();
    if (resultEl) { resultEl.remove(); resultEl = null; }
    if (root) root.style.display = 'block';
    if (cdEl) cdEl.style.display = '';
    paintHud();
    paintNotes();
    attachKeys();
    ensureAudio();
    return { ok: true, girl, island, track: { ...track }, bpm, duration, notes: chart.length, attempts };
  }

  /** 放弃（Esc）：不算通关，但已拿到的分数照样结算，剧情不受影响 */
  function abandon() {
    if (!active) return { ok: false };
    finish('abandon');
    return { ok: true };
  }

  function finish(reason = 'complete') {
    if (!active) return null;
    phase = 'result';
    stopSongAudio();
    detachKeys();          // ★ 立刻释放键盘：移动键还给 controller
    const judged = counts.perfect + counts.good + counts.miss;
    const acc = judged ? (counts.perfect * 1 + counts.good * 0.6) / judged : 0;
    const pass = reason !== 'abandon' && acc >= RHYTHM_CFG.passAcc && judged > 0;
    result = {
      girl,
      island,
      track: { ...track },
      reason,
      attempts,
      pass,
      grade: gradeOf(acc),
      accuracy: +acc.toFixed(3),
      score,
      maxCombo,
      total: chart.length,
      judged,
      perfect: counts.perfect,
      good: counts.good,
      miss: counts.miss,
      bpm,
      duration,
    };
    if (cdEl) cdEl.style.display = 'none';
    paintResultPanel(result);
    if (typeof tip === 'function') {
      tip(pass
        ? `${GIRL_NAMES[girl] || girl} 的节奏共鸣成功：${result.grade}（准确 ${Math.round(acc * 100)}%）`
        : `节奏共鸣中断（${reason === 'abandon' ? '放弃' : '准确不足'}）：可以再试一次`);
    }
    try {
      if (typeof onFinish === 'function') onFinish(result);
    } catch (e) {
      console.warn('[节奏关] onFinish 回调异常:', e && e.message);
    }
    return result;
  }

  function paintResultPanel(r) {
    if (!root) return;
    if (resultEl) resultEl.remove();
    resultEl = document.createElement('div');
    // 结算面板：结构与文案在此，视觉全在 CSS（.rh-result / .is-pass / .is-fail）
    resultEl.className = 'rh-result ' + (r.pass ? 'is-pass' : 'is-fail');
    resultEl.innerHTML = [
      '<div class="rh-result__title">',
      r.pass ? '节奏共鸣 · 成立' : '节奏共鸣 · 未成立', '</div>',
      '<div class="rh-result__grade">' + r.grade + '</div>',
      '<div class="rh-result__line">',
      '准确率 ' + Math.round(r.accuracy * 100) + '%　·　分数 ' + r.score + '　·　最大连击 ' + r.maxCombo,
      '</div>',
      '<div class="rh-result__counts">',
      'Perfect ' + r.perfect + '　Good ' + r.good + '　Miss ' + r.miss + '　（共 ' + r.total + ' 音符）',
      '</div>',
      '<div class="rh-result__acts">',
      '  <button type="button" id="rh-retry" class="adv-btn adv-btn--primary">再试一次 (R)</button>',
      '  <button type="button" id="rh-leave" class="adv-btn adv-btn--ghost">离开 (Esc)</button>',
      '</div>',
    ].join('');
    root.appendChild(resultEl);
    const btnR = resultEl.querySelector('#rh-retry');
    const btnL = resultEl.querySelector('#rh-leave');
    if (btnR) btnR.addEventListener('click', retry);
    if (btnL) btnL.addEventListener('click', close);
  }

  /** 再试一次（失败可重试，且不硬卡剧情） */
  function retry() {
    if (!active) return { ok: false, reason: 'not_active' };
    const g = girl;
    const keep = attempts + 1;
    close(true);
    return start({ girl: g, island, trackId: track.id, bpm, duration, seed, attempts: keep });
  }

  /** 关闭：彻底释放 DOM / 监听 / 状态（keepState=false 时清空结算快照） */
  function close(keepResult = false) {
    detachKeys();
    stopSongAudio();
    active = false;
    phase = 'idle';
    if (resultEl) { resultEl.remove(); resultEl = null; }
    if (root) root.style.display = 'none';
    for (const el of noteEls) { if (el && el.remove) el.remove(); }
    noteEls = [];
    chart = [];
    if (cdEl) cdEl.style.display = 'none';
    if (judgeEl) judgeEl.style.opacity = '0';
    if (!keepResult) { /* 保留 result 供 state() 读最后一次成绩 */ }
    return { ok: true };
  }

  // ---------- 每帧 ----------
  /** 主循环每帧调用：autoAdvance 关掉时（QA 拿时间轴）不推进 */
  function update(dt) {
    if (!active || !autoAdvance) return;
    step(dt);
  }

  /** 真正的推进逻辑（update 与 tick 共用，保证两条路径行为一致） */
  function step(dt) {
    if (!active) return;
    const h = Math.max(0.0001, Math.min(0.1, Number(dt) || 1 / 60));

    if (phase === 'countdown') {
      countdownT -= h;
      if (cdEl) cdEl.textContent = countdownT > 0 ? String(Math.ceil(countdownT)) : 'GO';
      if (countdownT <= 0) {
        phase = 'playing';
        if (cdEl) cdEl.style.display = 'none';
        nextBeatIdx = 0;
        startSongAudio();
      }
      return;
    }

    if (phase !== 'playing') {
      if (judgeFlashT > 0) {
        judgeFlashT -= h;
        if (judgeFlashT <= 0 && judgeEl) judgeEl.style.opacity = '0';
      }
      return;
    }

    t += h;
    // 节拍器：按拍推进，强拍每 4 拍
    const beat = 60 / bpm;
    while (nextBeatIdx * beat <= t) {
      clickBeat(nextBeatIdx % 4 === 0);
      nextBeatIdx++;
    }
    // 超时未打的音符 → Miss（下标直接遍历，避免 indexOf 的 O(n²) 和边遍历边改）
    for (let i = 0; i < chart.length; i++) {
      const n = chart[i];
      if (!n.judged && t - n.t > WINDOWS.good) applyJudge(i, 'miss');
    }
    if (judgeFlashT > 0) {
      judgeFlashT -= h;
      if (judgeFlashT <= 0 && judgeEl) judgeEl.style.opacity = '0';
    }
    paintNotes();
    paintHud();
    if (t >= duration) finish('complete');
  }

  // ---------- 对外 ----------
  function state() {
    const judged = counts.perfect + counts.good + counts.miss;
    const acc = judged ? (counts.perfect * 1 + counts.good * 0.6) / judged : 0;
    return {
      active,
      phase,
      girl,
      island,
      track: { ...track },
      time: +t.toFixed(3),
      duration,
      bpm,
      attempts,
      totalNotes: chart.length,
      remainNotes: chart.filter((n) => !n.judged).length,
      score,
      combo,
      maxCombo,
      counts: { ...counts },
      accuracy: +acc.toFixed(3),
      keyboardCaptured,
      autoAdvance,
      keysBound: Object.keys(LANE_KEYS),
      windows: { ...WINDOWS },
      lastJudge,
      result: result ? { ...result } : null,
      // 下一个待判定音符（QA 用它算击打时机，不必猜）
      nextNote: (() => {
        const n = chart.find((x) => !x.judged);
        return n ? { t: n.t, lane: n.lane, dt: +(n.t - t).toFixed(3) } : null;
      })(),
    };
  }

  function isActive() { return active; }

  function dispose() {
    close();
    if (root) { root.remove(); root = null; }
    laneEls = [];
    try {
      if (audioCtx && audioCtx.close) audioCtx.close().catch(() => {});
    } catch (e) { /* 忽略 */ }
    audioCtx = null;
  }

  return {
    start, retry, close, update, state, isActive, dispose,
    abandon,
    /** 诊断/测试：直接推进 n 帧（与 __adv.tick 同语义，忽略 autoAdvance） */
    tick: (frames = 60, dt = 1 / 60) => {
      const n = Math.max(0, Math.min(200000, Math.floor(frames)));
      for (let i = 0; i < n; i++) step(dt);
      return state();
    },
    /** 诊断/测试：关掉主循环自动推进，只用 tick 拿时间轴（断言判定结果必需） */
    setAutoAdvance: (on) => { autoAdvance = on !== false; return autoAdvance; },
    /** 诊断/测试：直接击打某轨（等价于按 A/S/D） */
    hit,
    cfg: RHYTHM_CFG,
  };
}
