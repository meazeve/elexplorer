/**
 * ============================================================
 * 《Elexplorer（电子探索）》—— 最小可玩 Demo 主循环
 * ============================================================
 * main.js 组装：判定引擎(judge.js) + 谱面生成(chartgen.js)
 *   - Canvas 渲染下落音符（4 轨，2D 像素风）
 *   - 键盘(DFJK) / 触屏 输入
 *   - 实时判定 -> combo / score / health
 *   - 结算 -> 好感度增减 -> 信任线/中立线/对立线 文案
 *   - localStorage 持久化好感度
 *
 * 依赖：index.html 按顺序加载 judge.js、chartgen.js、main.js
 */

import { NoteType, GameState } from './judge.js';
import { generateChart, BeatClock } from './chartgen.js';
import { audioFileToChart } from './chartfromaudio.js';
import { BeatGrid } from './timing.js';
import { fromOsu, normalizeChart, toBms } from './chartformat.js';
import { adjustChart, generateDialogue } from './npc_engine.js';

// ---------- 常量 ----------
const LANE_COUNT = 4;
const KEY_TO_LANE = { d: 0, f: 1, j: 2, k: 3 };
const LANE_KEYS = ['D', 'F', 'J', 'K'];
const APPROACH_SECONDS = 1.6;
const SLIDE_KEYS = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' };
const NPC_NAME = '律析';
const BPM = 160;
const SONG_SECONDS = 30;
const REL_STEP = 5, REL_TRUST = 70, REL_RIVAL = 30;

// ---------- 画布与 UI ----------
const canvas = document.getElementById('canvas');
const ctx = canvas.getContext('2d');
const elCombo = document.getElementById('combo');
const elScore = document.getElementById('score');
const elHealth = document.getElementById('health');
const elRel = document.getElementById('relationship');
const elBubble = document.getElementById('npc-bubble');
const elOverlay = document.getElementById('overlay');
const elOverlayTitle = document.getElementById('overlay-title');
const elOverlayText = document.getElementById('overlay-text');
const elStart = document.getElementById('btn-start');
const elOffsetVal = document.getElementById('offset-val');
const elOffsetSlider = document.getElementById('offset-slider');

// ---------- 状态 ----------
const game = new GameState();
let notes = [];
let audioCtx = null;
let clock = null;
let songStart = 0;
let playing = false;
let judgedIndex = 0;
let rel = loadRel();
let floatTexts = [];

// ---------- 动态难度状态 ----------
let currentDifficulty = { density_multiplier: 1.0, extra_tracks: 0, slow_motion_flag: false };
let missCount = 0;        // 近10秒内 miss 数
let lastMissTime = 0;     // 上次 miss 时间戳（用于清理旧 miss）
let approachMod = 1;      // 下落速度倍率（loop 每帧按密度重算，供 draw 使用）
let judgeWindow = 55;     // 判定搜索窗口 ms（loop 每帧按密度重算，供输入判定使用）

// ---------- 打击特效状态（优化手感） ----------
const judgedNotes = [];   // 已判定音符：{lane, type, time, grade, hitAt}，用于消失/命中反馈
let hitFlash = 0;         // 判定线闪光强度 0~1
let hitFlashLane = -1;    // 闪光轨道（-1=整条）
let hitFlashColor = '#06d6a0'; // 闪光颜色
let lastCombo = 0;        // 上一帧 combo（用于检测连击上升）
const heldLanes = {};     // lane -> { note, pressTime }：长按进行中的音符
let touchLane = null;     // 触屏当前按下的轨道（pointerup 时结算长按）
let chartBpm = BPM;       // 当前谱面 BPM（投入音乐/.osu 后更新，驱动拍线/拍位/导出）
let runToken = 0;         // 每局递增：作废上一局遗留的 rAF 循环（防双循环并行）
let finishTimer = null;   // 兜底结束计时器（重开时必须清掉）
let paused = false;       // 暂停中（靠 audioCtx.suspend() 冻结 currentTime，songTime 自然停住）

// ---------- 判定偏移（参考 osu! audio offset） ----------
let judgmentOffsetMs = parseInt(localStorage.getItem('bn_offset_ms') || '0', 10) || 0;   // ±ms（持久化）
/** 供 UI 滑块实时改写偏移 */
export function setJudgmentOffset(ms) {
  judgmentOffsetMs = ms;
  localStorage.setItem('bn_offset_ms', String(ms));   // 校准结果持久化
  if (elOffsetVal) elOffsetVal.textContent = '判定偏移 ' + ms + ' ms';
  if (elOffsetSlider) elOffsetSlider.value = ms;
}
/** 修正"实际按压时刻"用于判定 */
function corrected(pressTime) {
  return pressTime - judgmentOffsetMs / 1000;
}

// ---------- 音频谱面状态（投入音乐自动出谱） ----------
let customChart = null;   // {notes, duration, audioBuffer}
let musicSource = null;   // 当前播放的音频源

// ---------- 持久化 ----------
function loadRel() {
  const v = parseInt(localStorage.getItem('bn_relationship') || '50', 10);
  return isNaN(v) ? 50 : v;
}
function saveRel() { localStorage.setItem('bn_relationship', String(rel)); }
elRel.textContent = '好感 ' + rel;

// ---------- NPC 台词（LLM 实时生成 + 本地模板兜底） ----------
function npcLine(event, intensity) {
  // event: 'combo' | 'miss' | 'health_low' | 'stage_clear' | 'stage_fail'
  // intensity: 1~10
  const result = generateDialogue(event, intensity, 'strict', rel);
  return result.text;
}

function showBubble(text, ms) {
  elBubble.textContent = text;
  clearTimeout(elBubble._t);
  elBubble._t = setTimeout(() => { elBubble.textContent = ''; }, ms || 2000);
}

// ---------- 音频 ----------
function initAudio() {
  if (!audioCtx) {
    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    clock = new BeatClock(audioCtx, BPM);
  }
  if (audioCtx.state === 'suspended') audioCtx.resume();
}

// ---------- 开始一局 ----------
function startGame() {
  initAudio();
  // 防重复开局：上一局的 rAF 循环与结束计时器必须作废。
  // 否则在游戏进行中再点「开始一局」，会有两条 loop 并行跑同一份状态（双倍判定/双倍绘制）。
  runToken++;
  const token = runToken;
  playing = false;
  paused = false;
  if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume();   // 从暂停态重开要恢复时钟
  if (finishTimer) { clearTimeout(finishTimer); finishTimer = null; }
  last = performance.now();   // 重置帧间隔基准，避免跨局首帧 dt 巨大
  // 停掉上一首音乐
  if (musicSource) { try { musicSource.stop(); } catch (e) {} musicSource = null; }

  // 用自定义音频谱面（若已投入音乐），否则用随机谱面
  const LEAD_IN = 1.5;   // 开场预备（秒），期间显示"Ready"
  if (customChart) {
    notes = customChart.notes;
    notes.forEach((x) => { x.judged = false; x.holding = false; });   // 每局重置判定标记（customChart 跨局复用）
    chartBpm = customChart.bpm || BPM;
    for (const k in heldLanes) delete heldLanes[k];
    const activeDur = Math.min(customChart.duration, 60); // 避免超长曲
    songStart = audioCtx.currentTime + LEAD_IN;   // songStart 时刻 = 歌曲内 0 秒
    // 若有音频缓冲则播放（音乐对齐）；否则只跑节拍器做节奏参照（如 .osu 无音轨）
    if (customChart.audioBuffer) {
      musicSource = audioCtx.createBufferSource();
      musicSource.buffer = customChart.audioBuffer;
      musicSource.connect(audioCtx.destination);
      musicSource.start(songStart);
    } else {
      clock.bpm = chartBpm;
      clock.start(songStart);   // 节拍器必须从 songStart 起拍，否则与谱面拍点错位
    }
    elOverlay.style.display = 'none';
    showBubble(NPC_NAME + '：' + npcLine('stage_start'));
    game.reset(); game.setTotalNotes(notes.length); playing = true; judgedIndex = 0; floatTexts = [];
    missCount = 0; lastMissTime = -99; lastDiffUpdate = 0; lastHealthBubble = -99;
    requestAnimationFrame((t) => loop(t, token));
    // 歌曲结束后停止主循环（兜底）
    finishTimer = setTimeout(() => { if (playing) finishSong(); }, (LEAD_IN + activeDur + 2) * 1000);
    return;
  }

  notes = generateChart(BPM, SONG_SECONDS, Math.floor(Math.random() * 1e9));
  notes.forEach((x) => { x.judged = false; x.holding = false; });
  chartBpm = BPM;
  for (const k in heldLanes) delete heldLanes[k];
  songStart = audioCtx.currentTime + LEAD_IN;   // songStart 时刻 = 歌曲内 0 秒
  clock.bpm = chartBpm;
  clock.start(songStart);   // 与拍点网格同起点
  elOverlay.style.display = 'none';
  showBubble(NPC_NAME + '：' + npcLine('stage_start'));
  game.reset(); game.setTotalNotes(notes.length); playing = true; judgedIndex = 0; floatTexts = [];
  missCount = 0; lastMissTime = -99; lastDiffUpdate = 0; lastHealthBubble = -99;
  requestAnimationFrame((t) => loop(t, token));
}

// ---------- 投入音乐 → 自动出谱 ----------
const elAudioFile = document.getElementById('audio-file');
const elAudioStatus = document.getElementById('audio-status');
elAudioFile.addEventListener('change', async (e) => {
  const file = e.target.files && e.target.files[0];
  if (!file) return;
  initAudio();
  try {
    const buf = await file.arrayBuffer();
    const result = await audioFileToChart(buf, audioCtx);
    customChart = { notes: result.notes, duration: result.duration, bpm: result.bpm || BPM, audioBuffer: null };
    // 单独解码出可播放的 AudioBuffer
    customChart.audioBuffer = await audioCtx.decodeAudioData(buf.slice(0));
    const title = file.name;
    elAudioStatus.textContent = '已投入《' + title + '》 自动生成 ' + result.notes.length + ' 个音符，时长 ' + result.duration.toFixed(1) + ' 秒，BPM≈' + (result.bpm || '?') + '（估计）';
    // 更新按钮文案
    elStart.textContent = '开始一局（' + title + '）';
    e.target.value = '';   // 重置 input，允许再次选择同一文件
  } catch (err) {
    elAudioStatus.textContent = '无法解析该音频：' + err.message;
  }
});

// ---------- 输入 ----------
function applyInput(note, input) {
  const result = game.applyJudge(note, input);
  note.judged = true;   // 标记已判定，防止重复判定/重复自动 Miss
  if (result.grade === 'Miss' && audioCtx) {   // 手动判定产生的 Miss（长按提前松开）也计入 miss 统计
    missCount++;
    lastMissTime = audioCtx.currentTime - songStart;
  }
  pushFloat(result.grade, note.lane);
  // 记录已判定音符，用于命中/消失动画
  judgedNotes.push({ lane: note.lane, type: note.type, time: note.time, grade: result.grade, hitAt: performance.now() });
  // 判定线闪光：Perfect 金 / Good 青 / Miss 血色
  hitFlash = 1;
  hitFlashLane = note.lane;
  hitFlashColor = result.grade === 'Perfect' ? '#ffd166' : result.grade === 'Good' ? '#06d6a0' : '#ef476f';
  // 对话强度：miss 按近10秒漏键数，combo 按连击数分档（接入 generateDialogue 的 intensity 参数）
  const tier = result.grade === 'Miss'
    ? Math.min(10, 3 + missCount)
    : game.combo >= 50 ? 9 : game.combo >= 20 ? 5 : 2;
  showBubble(NPC_NAME + '：' + npcLine(result.grade === 'Miss' ? 'miss' : 'combo', tier));
  sfx(result.grade);
  checkFail();
}

function handleLanePress(lane, pressTime) {
  if (!playing) return;
  const p = corrected(pressTime) - songStart;   // 绝对时钟 → 歌曲内时间（+判定偏移）
  let best = null, bestAbs = Infinity;
  for (let i = judgedIndex; i < notes.length; i++) {
    const n = notes[i];
    if (n.judged) continue;
    const dt = (p - n.time) * 1000;
    if (Math.abs(dt) > judgeWindow) continue;
    if (Math.abs(dt) < bestAbs) { bestAbs = Math.abs(dt); best = n; }
  }
  if (!best) return;
  if (best.type === NoteType.Hold) {
    // 长按：先"按住"，松开（或到达尾部自动结算）时才判定，走 judge.js 的 releaseTime 路径
    if (heldLanes[lane]) releaseHold(lane, p);   // 同轨已有按住中的音符：先结算旧的
    best.holding = true;
    heldLanes[lane] = { note: best, pressTime: p };
    hitFlash = Math.max(hitFlash, 0.35);
    hitFlashLane = lane;
    hitFlashColor = '#ffffff';
  } else {
    applyInput(best, { pressTime: p, lane });
  }
}

function handleSlide(dir, pressTime) {
  if (!playing) return;
  const p = corrected(pressTime) - songStart;   // 绝对时钟 → 歌曲内时间（+判定偏移）
  let best = null, bestAbs = Infinity;
  for (let i = judgedIndex; i < notes.length; i++) {
    const n = notes[i];
    if (n.judged) continue;
    const dt = (p - n.time) * 1000;
    if (Math.abs(dt) > judgeWindow) continue;
    const nd = (n.direction || '').toLowerCase();
    if (n.type === NoteType.Slide && (nd === 'any' || nd === dir)) {
      if (Math.abs(dt) < bestAbs) { bestAbs = Math.abs(dt); best = n; }
    }
  }
  if (best) applyInput(best, { pressTime: p, direction: dir, lane: best.lane });
}

/** 结束长按：用 judge.js 的 releaseTime 路径结算（提前松开 >80ms 判 Miss） */
function releaseHold(lane, time) {
  const h = heldLanes[lane];
  if (!h) return;
  delete heldLanes[lane];
  h.note.holding = false;
  applyInput(h.note, { pressTime: h.pressTime, releaseTime: time, lane });
}

/** 命中/失误音效（Web Audio 合成，无素材依赖）：Perfect 高音 / Good 中音 / Miss 低锯齿 */
function sfx(grade) {
  if (!audioCtx || audioCtx.state === 'suspended') return;
  const t = audioCtx.currentTime;
  const osc = audioCtx.createOscillator();
  const gain = audioCtx.createGain();
  let freq = 880, type = 'triangle', vol = 0.04;
  if (grade === 'Perfect') { freq = 1320; type = 'sine'; vol = 0.05; }
  else if (grade === 'Miss') { freq = 110; type = 'sawtooth'; vol = 0.03; }
  osc.type = type;
  osc.frequency.value = freq;
  gain.gain.setValueAtTime(vol, t);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.09);
  osc.connect(gain).connect(audioCtx.destination);
  osc.start(t);
  osc.stop(t + 0.1);
}

function pushFloat(text, lane) {
  floatTexts.push({ text, lane, t: performance.now() });
}

/** 血量归零 → 本局失败（此前 onFail 从未接线，打崩了也能照常通关） */
function checkFail() {
  if (playing && game.health <= 0) {
    // 结算所有未判定的长按（避免悬挂状态）
    for (const k in heldLanes) releaseHold(Number(k), audioCtx.currentTime - songStart);
    finishSong(true);
  }
}

/** 暂停/继续：靠 suspend() 冻结 AudioContext.currentTime，songTime 随之冻结，
 *  恢复后时间轴无缝续上（不能用 Date.now 另记一套时间，否则判定全部漂移） */
function togglePause() {
  if (!playing || !audioCtx) return;
  paused = !paused;
  if (paused) {
    try { audioCtx.suspend(); } catch (e) {}
    showBubble('律析：停一下也行。');
  } else {
    try { audioCtx.resume(); } catch (e) {}
    last = performance.now();   // 避免恢复首帧 dt 过大
  }
}

document.addEventListener('keydown', (e) => {
  const k0 = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  // 暂停/继续：Esc；重开本局：R（不依赖音频是否已就绪）
  if (k0 === 'Escape') { e.preventDefault(); togglePause(); return; }
  if (k0 === 'r') { e.preventDefault(); startGame(); return; }
  if (!audioCtx) return;
  if (e.repeat) return;   // 防键盘自动重复：一次物理按键只判一次
  const p = audioCtx.currentTime;
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;   // 兼容 CapsLock / Shift 下的 'D'
  if (KEY_TO_LANE[k] !== undefined) {
    e.preventDefault();
    handleLanePress(KEY_TO_LANE[k], p);
  } else if (SLIDE_KEYS[k]) {
    e.preventDefault();
    handleSlide(SLIDE_KEYS[k], p);
  }
});

// 松开按键 → 结束该轨道的长按
document.addEventListener('keyup', (e) => {
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  const lane = KEY_TO_LANE[k];
  if (lane !== undefined && audioCtx && heldLanes[lane]) {
    releaseHold(lane, corrected(audioCtx.currentTime) - songStart);
  }
});

canvas.addEventListener('pointerdown', (e) => {
  if (!audioCtx) return;
  const rect = canvas.getBoundingClientRect();
  const lane = Math.floor((e.clientX - rect.left) / (rect.width / LANE_COUNT));
  if (lane >= 0 && lane < LANE_COUNT) { touchLane = lane; handleLanePress(lane, audioCtx.currentTime); }
});
// 触屏松开 → 结束长按
canvas.addEventListener('pointerup', () => {
  if (touchLane !== null && audioCtx && heldLanes[touchLane]) {
    releaseHold(touchLane, corrected(audioCtx.currentTime) - songStart);
  }
  touchLane = null;
});
canvas.addEventListener('pointercancel', () => {
  if (touchLane !== null && audioCtx && heldLanes[touchLane]) {
    releaseHold(touchLane, corrected(audioCtx.currentTime) - songStart);
  }
  touchLane = null;
});

elStart.addEventListener('click', () => startGame());

// ---------- 诊断出口（只读快照，供自动化实测/后续谱面编辑器读取，不改任何状态） ----------
window.__bn = {
  snapshot: () => ({
    playing,
    songTime: audioCtx ? +(audioCtx.currentTime - songStart).toFixed(3) : null,
    judgedIndex,
    noteCount: notes.length,
    chartBpm,
    judgeWindow,
    approachMod,
    difficulty: { ...currentDifficulty },
    holding: Object.keys(heldLanes).length,
    paused,
    hitFlash,
    hitFlashLane,
    combo: game.combo,
    score: game.score,
    health: +game.health.toFixed(3),
    stat: { ...game.stat },
  }),
};

// 「再来一局」：直接重开本局（保留已投入的音乐/.osu 谱面与判定偏移设置）
const elRestart = document.getElementById('btn-restart');
if (elRestart) elRestart.addEventListener('click', () => startGame());

// ---------- 判定偏移滑块（参考 osu! audio offset） ----------
if (elOffsetSlider) {
  elOffsetSlider.addEventListener('input', () => {
    setJudgmentOffset(parseInt(elOffsetSlider.value, 10));
  });
  setJudgmentOffset(judgmentOffsetMs);   // 开局同步持久化的校准值到滑块与文案
}

// ---------- 加载 .osu 谱面（参考 osu! 格式） ----------
const elOsuFile = document.getElementById('osu-file');
const elOsuStatus = document.getElementById('osu-status');
if (elOsuFile) {
  elOsuFile.addEventListener('change', async (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    try {
      const text = await file.text();
      const chart = fromOsu(text);
      // 用 normalizeChart 标准化，并把 notes 存入 customChart 供开始局使用
      const std = normalizeChart(chart.notes, {
        title: chart.title, artist: chart.artist, difficulty: chart.difficulty,
        bpm: chart.bpm, offset: chart.offset,
      });
      customChart = { notes: std.notes, duration: (std.notes[std.notes.length - 1]?.time || 30) + 2, bpm: std.bpm || BPM, audioBuffer: null };
      // 更新按钮文案
      const title = std.title || file.name;
      if (elOsuStatus) elOsuStatus.textContent = '已加载 .osu《' + title + '》 BPM ' + std.bpm + '，音符 ' + std.notes.length;
      elStart.textContent = '开始一局（' + title + '）';
      e.target.value = '';   // 重置 input，允许再次选择同一文件
    } catch (err) {
      if (elOsuStatus) elOsuStatus.textContent = '无法解析 .osu：' + err.message;
    }
  });
}

// ---------- 导出 .bms 谱面（参考 BMS 格式） ----------
const elBmsExport = document.getElementById('bms-export');
if (elBmsExport) {
  elBmsExport.addEventListener('click', () => {
    if (!customChart || !customChart.notes) {
      alert('暂无谱面可导出，请先投入音乐或加载 .osu 谱面。');
      return;
    }
    // 用 chartformat.js 的 toBms 导出
    const bmsText = toBms(normalizeChart(customChart.notes, {
      title: 'Elexplorer 导出',
      bpm: customChart.bpm || BPM,
    }));
    const blob = new Blob([bmsText], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'chart.bms';
    a.click();
    URL.revokeObjectURL(url);
  });
}

// ---------- 主循环 ----------
let last = performance.now();
let lastDiffUpdate = 0;
let lastHealthBubble = 0;
function loop(now, token) {
  if (token !== runToken || !playing) return;
  const dt = (now - last) / 1000; last = now;
  const songTime = audioCtx.currentTime - songStart;  // 歌曲内时间（负值 = 开场等待期）

  // 暂停：画面冻结、不判定、不吃 Miss（currentTime 已被 suspend 冻结，songTime 不变）
  if (paused) {
    draw(songTime);
    requestAnimationFrame((t) => loop(t, token));
    return;
  }

  // 动态难度实时调整：密度高 → 下落稍快 + 判定略紧；密度低 → 下落稍慢 + 判定略松
  approachMod = 1.6 / currentDifficulty.density_multiplier;
  judgeWindow = 55 * (2 - currentDifficulty.density_multiplier); // 1.0→55ms, 1.3→42ms, 0.7→66ms

  // 特效衰减 / 清理已判定的旧音符
  hitFlash = Math.max(0, hitFlash - dt * 3.5);
  while (judgedNotes.length && performance.now() - judgedNotes[0].hitAt > 400) judgedNotes.shift();

  // 长按到达尾部自动结算（玩家按住到尾视为完成）
  for (const k in heldLanes) {
    const h = heldLanes[k];
    const endTime = h.note.time + (h.note.duration || 0);
    if (songTime > endTime + 0.055) releaseHold(Number(k), endTime + 0.055);
  }

  // 自动判定错过的音符（Miss）—— 与判定同一坐标系（歌曲内时间）
  while (judgedIndex < notes.length) {
    const n = notes[judgedIndex];
    if (n.judged) { judgedIndex++; continue; }   // 已被手动打中：跳过，不吃二次 Miss
    if (n.holding) break;                        // 长按进行中：等松开/到尾结算，不判 Miss
    if (songTime - n.time > judgeWindow / 1000) {   // 自动 Miss 阈值与动态判定窗口对齐
      n.judged = true;   // 必须打标：绘制层靠 judged 过滤，否则漏掉的音符会继续掉到判定线下方
      game.applyJudge(n, { pressTime: n.time + 0.2 });
      pushFloat('MISS', n.lane);
      judgedNotes.push({ lane: n.lane, type: n.type, time: n.time, grade: 'Miss', hitAt: performance.now() });
      hitFlash = Math.max(hitFlash, 0.5);
      hitFlashLane = n.lane;
      hitFlashColor = '#ef476f';
      missCount++;
      lastMissTime = songTime;
      judgedIndex++;
      sfx('Miss');
      checkFail();   // 血量归零 → 本局失败
      if (!playing) return;
    } else break;
  }

  // 低血量 NPC 提醒（10 秒一次）
  if (game.health < 0.35 && songTime - lastHealthBubble > 10) {
    lastHealthBubble = songTime;
    showBubble(NPC_NAME + '：' + npcLine('health_low', 8));
  }

  // 动态难度（NPC 性格 strict）：每 1 秒重算一次
  if (songTime > 0 && songTime - lastDiffUpdate > 1) {
    lastDiffUpdate = songTime;
    const totalJ = game.stat.Perfect + game.stat.Good + game.stat.Miss;
    const perfectRate = totalJ > 0 ? game.stat.Perfect / totalJ : 0;
    // 滑动窗口：只统计最近 10 秒的 miss（用 lastMissTime 近似）
    currentDifficulty = adjustChart(game.combo, songTime - lastMissTime <= 10 ? missCount : 0, perfectRate, 'strict');
  }

  // 结束：歌曲播放完毕（歌曲内时间超过谱面时长）
  const endAt = (customChart ? Math.min(customChart.duration, 60) : SONG_SECONDS) + 1;
  if (songTime > endAt) { finishSong(); return; }

  draw(songTime);
  requestAnimationFrame((t) => loop(t, token));
}

function draw(nowSec) {
  const w = canvas.width, h = canvas.height;
  const laneW = w / LANE_COUNT;
  const hitY = h - 90;

  ctx.fillStyle = '#0f1020'; ctx.fillRect(0, 0, w, h);

  for (let i = 0; i <= LANE_COUNT; i++) {
    ctx.strokeStyle = '#333a55'; ctx.beginPath();
    ctx.moveTo(i * laneW, 0); ctx.lineTo(i * laneW, h); ctx.stroke();
  }
  ctx.fillStyle = '#5b6cff'; ctx.fillRect(0, hitY - 3, w, 6);
  // 判定线闪光（命中反馈）：按成绩变色，向两侧扩散
  if (hitFlash > 0) {
    const fw = hitFlashLane >= 0 ? laneW : w;
    const fx = hitFlashLane >= 0 ? hitFlashLane * laneW : 0;
    ctx.globalAlpha = hitFlash * 0.8;
    ctx.fillStyle = hitFlashColor;
    ctx.fillRect(fx, hitY - 7, fw, 14);
    ctx.globalAlpha = 1;
  }

  // 拍点网格线（参考 osu! 背景节拍）：整拍亮线 / 半拍暗线，向下流动
  const beatSec = 60 / chartBpm;
  for (let half = Math.max(0, Math.floor(nowSec / beatSec * 2) - 1); ; half++) {
    const t = half * beatSec / 2;
    if (t - nowSec > APPROACH_SECONDS + 0.1) break;
    const by = hitY - (t - nowSec) * 160;   // 与音符同速下落（160px/s）
    if (by < 0) break;
    const isBeat = half % 2 === 0;
    ctx.strokeStyle = isBeat ? 'rgba(91,108,255,0.30)' : 'rgba(91,108,255,0.10)';
    ctx.lineWidth = isBeat ? 2 : 1;
    ctx.beginPath(); ctx.moveTo(0, by); ctx.lineTo(w, by); ctx.stroke();
  }

  ctx.fillStyle = '#9aa3c0'; ctx.font = '14px monospace'; ctx.textAlign = 'center';
  for (let i = 0; i < LANE_COUNT; i++) ctx.fillText(LANE_KEYS[i], i * laneW + laneW / 2, h - 24);

  notes.forEach((n) => {
    if (n.judged) return;   // 已判定音符不画（动画由 judgedNotes 承接）
    const x = n.lane * laneW + laneW / 2;
    // 长按进行中：按住状态画"剩余尾巴"缩短 + 判定线上的按压头
    if (n.holding) {
      const remainSec = Math.max(0, (n.time + (n.duration || 0)) - nowSec);
      const topY = hitY - remainSec * 160;
      ctx.fillStyle = '#ffd166';
      ctx.fillRect(x - laneW / 4, topY, laneW / 2, Math.max(0, hitY - topY));
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 2;
      ctx.strokeRect(x - laneW / 4, topY, laneW / 2, Math.max(0, hitY - topY));
      ctx.fillStyle = '#fff';
      ctx.fillRect(x - laneW / 5, hitY - 8, laneW * 0.4, 16);
      return;
    }
    const progress = (nowSec - n.time) / APPROACH_SECONDS + 1; // 0=入屏(顶), 1=到判定线
    if (progress < 0 || progress > 1.15) return;
    const y = hitY - (1 - progress) * APPROACH_SECONDS * 160 * approachMod;   // 下落：progress=1 时正好在判定线
    const base = n.type === 'hold' ? '#ffd166' : n.type === 'slide' ? '#ef476f' : '#06d6a0';
    if (n.type === 'hold') {
      const top = hitY - ((1 - progress) + n.duration / APPROACH_SECONDS) * APPROACH_SECONDS * 160;
      ctx.fillStyle = base;
      ctx.fillRect(x - laneW / 4, top, laneW / 2, y - top);        // 长按体
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5;
      ctx.strokeRect(x - laneW / 4, top, laneW / 2, y - top);      // 长按描边
      ctx.fillStyle = '#fff';
      ctx.fillRect(x - laneW / 5, y - 6, laneW * 0.4, 12);         // 判定头
    } else {
      // 发光效果：外层半透明放大圈
      ctx.fillStyle = base;
      ctx.globalAlpha = 0.30;
      ctx.beginPath(); ctx.arc(x, y, laneW / 4 + 5, 0, Math.PI * 2); ctx.fill();
      ctx.globalAlpha = 1;
      // 音符主体（圆角感：深描边 + 亮芯）
      ctx.beginPath(); ctx.arc(x, y, laneW / 4, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.85)'; ctx.lineWidth = 2;
      ctx.stroke();
      ctx.fillStyle = 'rgba(255,255,255,0.55)';
      ctx.beginPath(); ctx.arc(x - laneW / 9, y - laneW / 9, laneW / 9, 0, Math.PI * 2); ctx.fill(); // 高光点
    }
    if (n.type === 'slide') {
      ctx.fillStyle = '#fff'; ctx.font = 'bold 13px monospace';
      const d = String(n.direction || 'any');
      ctx.fillText(d[0].toUpperCase(), x, y + 4);   // 'any' 坏数据也不炸
    }
  });

  // 已判定音符的命中特效：判定后 350ms 内扩散圆环（Perfect 金 / Good 青），Miss 画 ×
  const now = performance.now();
  judgedNotes.forEach((j) => {
    const age = (now - j.hitAt) / 350;
    if (age > 1) return;
    const x = j.lane * laneW + laneW / 2;
    if (j.grade === 'Miss') {
      ctx.globalAlpha = 1 - age;
      ctx.strokeStyle = '#ef476f'; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.moveTo(x - 12, hitY - 12); ctx.lineTo(x + 12, hitY + 12);
      ctx.moveTo(x + 12, hitY - 12); ctx.lineTo(x - 12, hitY + 12); ctx.stroke();
      ctx.globalAlpha = 1;
    } else {
      ctx.globalAlpha = 1 - age;
      ctx.strokeStyle = j.grade === 'Perfect' ? '#ffd166' : '#06d6a0';
      ctx.lineWidth = 3 - age * 2;
      ctx.beginPath(); ctx.arc(x, hitY, 8 + age * 34, 0, Math.PI * 2); ctx.stroke();
      ctx.globalAlpha = 1;
    }
  });

  // cleanup（防超长局堆积）——配合 loop 里的 400ms 清理
  while (judgedNotes.length && now - judgedNotes[0].hitAt > 400) judgedNotes.shift();

  floatTexts = floatTexts.filter((f) => performance.now() - f.t < 700);
  floatTexts.forEach((f) => {
    const age = (performance.now() - f.t) / 700;
    ctx.globalAlpha = 1 - age;
    ctx.fillStyle = '#fff'; ctx.font = 'bold 22px monospace';
    ctx.fillText(f.text, f.lane * laneW + laneW / 2, hitY - 40 - age * 40);
    ctx.globalAlpha = 1;
  });

  // 开场预备倒计时（歌曲尚未开始）
  if (nowSec < 0) {
    ctx.fillStyle = 'rgba(15,16,32,0.55)'; ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#fff'; ctx.font = 'bold 40px monospace'; ctx.textAlign = 'center';
    ctx.fillText('READY ' + (-nowSec).toFixed(1), w / 2, h / 2 - 10);
    ctx.font = '14px monospace'; ctx.fillStyle = '#9aa3c0';
    ctx.fillText('D F J K = 单点/长按 · 方向键 = 滑动', w / 2, h / 2 + 24);
  }

  // 暂停遮罩
  if (paused) {
    ctx.fillStyle = 'rgba(8,9,20,0.72)'; ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#ffd166'; ctx.font = 'bold 34px monospace'; ctx.textAlign = 'center';
    ctx.fillText('PAUSED', w / 2, h / 2 - 6);
    ctx.fillStyle = '#9aa3c0'; ctx.font = '14px monospace';
    ctx.fillText('Esc 继续 · R 重开本局', w / 2, h / 2 + 26);
  }

  elCombo.textContent = 'Combo ' + game.combo;
  if (game.combo !== lastCombo) {   // 连击变档时 HUD 变色：20+ 青 / 50+ 金
    lastCombo = game.combo;
    elCombo.style.color = game.combo >= 50 ? '#ffd166' : game.combo >= 20 ? '#06d6a0' : '';
  }
  elScore.textContent = 'Score ' + game.score;
  elHealth.textContent = 'HP ' + game.health.toFixed(2);

  // 难度状态 + 小节/拍位（BeatGrid.locate）：画在左上角，
  // 原来画在左下会压住 lane 0 的 'D' 键位标签
  ctx.fillStyle = '#8b93b8'; ctx.font = '11px monospace'; ctx.textAlign = 'left';
  ctx.fillText('难度 ' + currentDifficulty.density_multiplier.toFixed(2) + 'x' +
    (currentDifficulty.slow_motion_flag ? ' [慢速]' : ''), 10, 16);
  if (nowSec >= 0) {
    const pos = new BeatGrid(chartBpm, 0, 4).locate(nowSec);
    ctx.fillText('小节 ' + (pos.bar + 1) + ' : 拍 ' + (Math.floor(pos.beatInBar) + 1), 10, 32);
  }
}

// ---------- 结算 ----------
function finishSong(failed = false) {
  playing = false;
  paused = false;
  if (finishTimer) { clearTimeout(finishTimer); finishTimer = null; }
  clock.stop();
  if (musicSource) { try { musicSource.stop(); } catch (e) {} musicSource = null; }   // 提前失败/结算也要停音乐
  for (const k in heldLanes) releaseHold(Number(k), audioCtx.currentTime - songStart);
  const acc = game.getAccuracy();
  const total = game.stat.Perfect + game.stat.Good + game.stat.Miss;
  const perf = total > 0 ? game.stat.Perfect / total : 0;
  let delta;
  if (failed) delta = -REL_STEP;                                   // 打崩：好感必降
  else delta = perf >= 0.8 ? REL_STEP : perf >= 0.5 ? 0 : -REL_STEP;
  rel = Math.max(0, Math.min(100, rel + delta));
  saveRel(); elRel.textContent = '好感 ' + rel;

  let branch, text;
  if (failed) {
    branch = '挑战失败';
    text = '律析放下节拍器，没说话，只是把谱面又往前翻了一页：「……再来一次。」';
  } else if (rel >= REL_TRUST) {
    branch = '信任线';
    text = '律析坐下，指尖停在最后一曲：「我从前是职业指挥家……耳朵受伤后，再也听不到完整的声音。但遇到你，我第一次觉得——把节拍交给你，也不错。」';
  } else if (rel <= REL_RIVAL) {
    branch = '对立线';
    text = '律析把最难的那首甩到你面前：「连一个音都驾驭不了的家伙，凭什么碰我的音乐。」你一路失败，她却在最后轻轻补了句：「……还真拼啊。」';
  } else {
    branch = '中立线';
    text = '律析敲了敲桌面：「手感还行，也就这样。」她丢来一枚旧节拍器徽章：「等你哪天真正听懂这节拍器里的歌，再来找我。」';
  }

  elOverlayTitle.textContent = branch + ' · 准确率 ' + acc.toFixed(1) + '%';
  // 评级（S/A/B/C/FAIL）+ 逐项统计
  let grade;
  if (failed) grade = 'FAIL';
  else if (acc >= 95) grade = 'S';
  else if (acc >= 85) grade = 'A';
  else if (acc >= 70) grade = 'B';
  else grade = 'C';
  const statLine = 'Perfect ' + game.stat.Perfect + ' · Good ' + game.stat.Good + ' · Miss ' + game.stat.Miss +
    ' · 最大连击 ' + game.maxCombo + ' · 得分 ' + game.score;
  // 评级 log（bemuse 风格连击记录，如 "5A3B"）+ 与理论满分的差距
  const logStr = game.log;
  const gradeStr = logStr ? '评级 ' + grade + '（' + logStr + '）' : '评级 ' + grade;   // 无连击记录时不显示空括号
  const gapToMax = game.maxPossibleScore > 0 ? Math.max(0, game.maxPossibleScore - game.score) : 0;
  const relDelta = (delta > 0 ? '+' : '') + delta + ' 好感';
  elOverlayText.textContent = gradeStr + '  |  ' + statLine +
    '\n距理论满分还差 ' + gapToMax + ' 分\n' + text + '\n（' + relDelta + '）';
  elOverlay.style.display = 'flex';
  showBubble(NPC_NAME + '：' + npcLine(failed ? 'stage_fail' : 'stage_clear', failed ? 5 : Math.max(1, Math.min(10, Math.round(acc / 10)))));
}