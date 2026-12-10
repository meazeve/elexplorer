/**
 * ============================================================
 * 《Elexplorer（电子探索）》—— 主循环（main.js）
 * ============================================================
 * 职责分层（改坏了先看这里的分工）：
 *   judge.js        判定数学
 *   chartgen/timing 谱面与时间轴
 *   npc_engine.js   台词词库
 *   npc_brain.js    状态/记忆/决策/规则校验/审计
 *   scene3d.js      3D 渲染（可退回 2D）
 *   ui.js           侧栏、键盘路由、账号 UI
 *   auth.js         账号与按账号隔离的存储
 *   main.js         ← 装配：把上面这些东西接到同一条时间轴上
 *
 * 时间轴只有一条：audioCtx.currentTime − songStart = songTime。
 * 判定、自动 Miss、渲染、NPC 决策全部读它；暂停靠 suspend() 冻结。
 */

import { NoteType, GameState } from './judge.js';
import { judgeWindowFor } from './judge_windows.js';
import { generateChart, BeatClock, buildHiddenChart } from './chartgen.js';
import { audioFileToChart } from './chartfromaudio.js';
import { BeatGrid } from './timing.js';
import { fromOsu, normalizeChart, toBms } from './chartformat.js';
import { generateDialogue, adjustChart, GIRLS, girlForBpm } from './npc_engine.js';
import { NpcBrain, hiddenLoreLines, recommendChartAdjustment } from './npc_brain.js';
import { createScene3D } from './scene3d.js';
import { TUTORIAL_BPM, TUTORIAL_MOBILE_BPM, TUTORIAL_SCRIPT, TUTORIAL_MOBILE_SCRIPT, compileTutorialChart, pointerTarget, mobileTarget, TUTORIAL_MISS_LINES, TUTORIAL_HIT_LINES, TUTORIAL_MOBILE_MISS_LINES, TUTORIAL_MOBILE_HIT_LINES } from './tutorial.js';
import { createBgm } from './bgm.js';
import { playOpening, resetOpeningSeen } from './opening.js';
import * as Auth from './auth.js';
import { chatEndpoint } from './ai_config.js';
import { initUI, makeFloatLayer } from './ui.js';
import { pickDance } from './dance_lib.js';
import { initUi2Assets, getImage, getImageUrl, has as ui2Has } from './ui2_assets.js';
import { inputMode } from './adventure/input_mode.js';

// ---------- 常量 ----------
const LANE_COUNT = 4;
const KEY_TO_LANE = { d: 0, f: 1, j: 2, k: 3 };
const LANE_KEYS = ['D', 'F', 'J', 'K'];
const APPROACH_SECONDS = 1.6;
const SLIDE_KEYS = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' };
// UI2 判定字槽位映射：文本 → 素材槽（GUARD 无对应素材，走原文字）
const JUDGE_SLOT = { PERFECT: 'judge_perfect', GOOD: 'judge_good', MISS: 'judge_miss' };
// UI2 音符皮肤槽位映射：音符类型 → 素材槽（缺素材自动回退到原几何绘制）
const NOTE_SLOT = { hold: 'note_hold_head', slide: 'note_violet', tap: 'note_amber' };
// UI2 键帽槽位映射：键帽字符 → 素材槽
const KEYCAP_SLOT = { D: 'keycap_d', F: 'keycap_f', J: 'keycap_j', K: 'keycap_k', E: 'keycap_e' };
let NPC_NAME = '律析';   // 当前出场少女名字（律析/阿琉/聆月，同一灵魂三面）
let currentGirl = 'luxi'; // 当前少女 id，开局按谱面 BPM 匹配，驱动判定窗口/血量/台词
const BPM = 160;
const SONG_SECONDS = 30;
const SCORE_KEY = 'scores';

// ---------- DOM ----------
const canvas3dEl = document.getElementById('canvas3d');
const canvas2dEl = document.getElementById('canvas2d');
let ctx2d = null;   // 懒创建：只有切到 2D 模式才需要（同一 canvas 不能既是 webgl 又是 2d）
const stage = document.getElementById('stage');
const elCombo = document.getElementById('combo');
const elScore = document.getElementById('score');
const elHealth = document.getElementById('health');
const elRel = document.getElementById('relationship');
const elOverlay = document.getElementById('overlay');
const elOverlayTitle = document.getElementById('overlay-title');
const elOverlayText = document.getElementById('overlay-text');
const elStart = document.getElementById('btn-start');
const elOffsetVal = document.getElementById('offset-val');
const elOffsetSlider = document.getElementById('offset-slider');

// ---------- 账号 / 存储 ----------
// 顶层先建一个占位 brain；boot 里 ensureGuestAccount() 之后重建为正式归属。
let brain = new NpcBrain(Auth.storage());
let bgm = null;           // 菜单 BGM（bgm.js），initAudio 时创建
let tutorial = null;      // 教学关状态（tutorial.js 脚本编译产物 + 指引进度）

// ---------- 状态 ----------
const game = new GameState();
let notes = [];
let audioCtx = null;
let clock = null;
let songStart = 0;
let playing = false;
let paused = false;
let judgedIndex = 0;
let runToken = 0;
let finishTimer = null;
let finishAt = 0;
let finishRemaining = 0;
let runTrack = 'random';
let chartBpm = BPM;
let last = performance.now();
let lastSongTime = 0;

let currentDifficulty = { density_multiplier: 1.0, extra_tracks: 0, slow_motion_flag: false };

// 选曲页的难度档（0=EASY / 1=NORMAL / 2=HARD / 3=EXPERT）。
// 只做一件"真实"的事，不动自适应难度（currentDifficulty 仍由 adjustChart 算）：
//   · 密度：传给 generateChart 的 opts.density，在生成期增减槽位（保持拍点网格与
//     同轨 ≥beat/2 间隔）。旧版 EASY 用"按下标抽稀"事后删音符，会随机破坏节奏型
//     与同轨间隔，已废弃。
// 判定窗不再乘难度系数（已删 judgeScale）：难度档只调谱面密度（与随密度变化的落速），
// 判定窗统一走 judge_windows.js 的 TIER_WINDOWS × 少女系数（+ 移动端容差）。
// 默认 NORMAL（density=1）→ 密度与改造前一致，判定窗按新档位表取 normal 档。
let pendingDiffIndex = 1;
const DIFF_TUNING = [
  { key: 'EASY', tier: 'easy', density: 0.55, desc: '音符更稀' },
  { key: 'NORMAL', tier: 'normal', density: 1.00, desc: '标准密度' },
  { key: 'HARD', tier: 'hard', density: 1.25, desc: '音符更密' },
  { key: 'EXPERT', tier: 'expert', density: 1.50, desc: '音符最密' },
];
function diffTuning() { return DIFF_TUNING[pendingDiffIndex] || DIFF_TUNING[1]; }
let missCount = 0;
let lastMissTime = -99;
let approachMod = 1;
let judgeWindow = judgeWindowFor('normal', 'luxi');   // 108ms：normal × 律析，首帧前即正确

const judgedNotes = [];
// 诊断用：最近 24 条判定的独立环形缓冲。不参与 :1187 的 400ms 修剪，
// 仅供 snapshot().recentJudges 读取；字段 lane/type/time/grade/hitAt/deltaMs/auto。
// deltaMs = 游戏判定实际误差（ms，正=晚/负=早，取自 judge.js 的 result.deltaMs）；
// 自动 Miss 无真实输入，deltaMs=null 且 auto=true。
const RECENT_JUDGE_LIMIT = 24;
const recentJudges = [];
function pushRecentJudge(rec) {
  recentJudges.push(rec);
  if (recentJudges.length > RECENT_JUDGE_LIMIT) recentJudges.shift();
}
let hitFlash = 0;
let hitFlashLane = -1;
let hitFlashColor = '#06d6a0';

/**
 * 判定手感配置（task-17）——唯一调参口。
 * windowScale：各类型判定/候选窗倍率（乘 judgeWindow）。单点 1.0 保精度，长按 1.15，
 *   滑动 1.10（方向手势有物理抖动）；flick 沿用既有 1.6。
 * laneRadius：判定线有效宽度（占轨宽），视觉判定带与命中胶囊共用。
 * capsulePx：音符命中胶囊像素高（视觉/判定同源，避免"看着碰上却 Miss"）。
 */
const JUDGE_FEEL = Object.freeze({
  windowScale: Object.freeze({ tap: 1.0, hold: 1.15, slide: 1.1, flick: 1.6 }),
  laneRadius: 0.42,
  capsulePx: 18,
  flashMs: Object.freeze({ Perfect: 260, Good: 200, Miss: 220 }),
});

/**
 * 判定闪光状态机（修「红光持续到下一次 Good/Perfect」）。
 * 旧实现只设 hitFlash=1 + 颜色靠 dt*3.5 衰减，自动 Miss 又用 Math.max(0.5) 反复抬亮，
 * 连续 Miss 时红色一直不灭。现在带**到期时间**：到期硬清零，新判定立刻覆盖上一条。
 */
let judgeFlashUntil = 0;
let judgeFlashKind = null;
let judgeFlashLane = -1;
function flashJudge(grade, lane) {
  const kind = grade === 'Perfect' ? 'Perfect' : grade === 'Good' ? 'Good' : 'Miss';
  judgeFlashKind = kind;
  judgeFlashLane = lane >= 0 ? lane : -1;
  judgeFlashUntil = performance.now() + (JUDGE_FEEL.flashMs[kind] || 200);
  hitFlash = 1;
  hitFlashLane = judgeFlashLane;
  hitFlashColor = kind === 'Perfect' ? '#ffd166' : kind === 'Good' ? '#06d6a0' : '#ef476f';
  return { kind, lane: judgeFlashLane };
}
/** 音符视觉/判定共用胶囊高度 */
function noteCapsulePx(n) {
  return n && n.type === NoteType.Hold ? JUDGE_FEEL.capsulePx * 1.35 : JUDGE_FEEL.capsulePx;
}
let lastCombo = 0;
const COMBO_FLARE_THRESHOLDS = [50, 100, 200];  // combo 里程碑：全屏闪 + 专属台词（一次）
const comboFlareFired = new Set();               // 本段连击已触发过的阈值，防每帧/重复触发
const heldLanes = {};
let touchStart = null;      // 当前舞台指针及手势起点
const SWIPE_MIN_PX = 24;    // 达到该位移才判定为滑动方向
let customChart = null;
let musicSource = null;
let lastChartAdjustment = null;   // 契约1：最近一次选谱调整指令（诊断用，含剔除曲风/难度增量）

// ---------- 干扰状态（NPC 动手的结果，全部带倒计时） ----------
const mods = { dimUntil: -1, speedMul: 1, speedUntil: -1, flipUntil: -1, glanceUntil: -1, shieldArmed: false };

// ---------- 判定偏移 ----------
// bn_offset_manual 标志：玩家是否手动调过偏移。未手动设置时，用音频输出延迟兜底（默认 40ms），
// initAudio 创建 AudioContext 后再用真实 outputLatency 精调。
const offsetManual = localStorage.getItem('bn_offset_manual');
let judgmentOffsetMs = offsetManual
  ? (parseInt(localStorage.getItem('bn_offset_ms') || '0', 10) || 0)
  : 40;
export function setJudgmentOffset(ms) {
  judgmentOffsetMs = ms;
  localStorage.setItem('bn_offset_ms', String(ms));
  if (elOffsetVal) elOffsetVal.textContent = '判定偏移 ' + ms + ' ms';
  if (elOffsetSlider) elOffsetSlider.value = ms;
}
function corrected(pressTime) { return pressTime - judgmentOffsetMs / 1000; }

// ---------- 渲染 ----------
let stage3d = null;
let renderMode = localStorage.getItem('bn_render_mode') || '3d';
const floats = makeFloatLayer(document.getElementById('floats'), (text) => {
  const slot = JUDGE_SLOT[text];
  return slot ? getImageUrl(slot) : '';
});
let floatTexts2d = [];

// ---------- UI ----------
const ui = initUI({
  getBrain: () => brain,
  // 对局中按 Space/R 是"重来这一首"：沿用本局曲目，免得随机局被换成已载入的自制/隐藏谱
  startGame: () => startGame(playing ? { random: runTrack === 'random', tutorial: runTrack === 'tutorial', tutorialMode: tutorial && tutorial.mode } : {}),
  togglePause: () => togglePause(),
  protest: () => {
    const e = brain.protest();
    ui.say(e.line, 2200);
    ui.refreshNpc();
    applyRenderMods();
  },
  requestChart: () => { doRequestChart(); },
  requestGem: () => { doRequestGem(); },
  setRenderMode: (m) => setRenderMode(m),
  setNoteStyle: (st) => { if (stage3d && stage3d.ok) stage3d.setNoteStyle(st); },
  setBgmVolume: (v) => { initAudio(); if (bgm) bgm.setVolume(v); },
  replayTutorial: () => { if (!playing) startGame({ tutorial: true, tutorialMode: document.body.dataset.deviceMode }); },
  setLlm: (cfg) => {
    const endpoint = chatEndpoint(cfg.endpoint);
    if (!brain.store.set('llm', cfg)) throw new Error('配置保存失败');
    brain.setLlm({ ...cfg, endpoint });
  },
  getScores: () => getScores(),
  onAccountChange: () => {
    brain = new NpcBrain(Auth.storage());
    brain.setGirl(currentGirl);
    restoreLlm();
    ui.detectLlm();
    ui.refreshNpc();
    ui.refreshScores();
    ui.refreshAccount();
    syncRelationship();
    refreshHiddenButton();
  },
});

function npcLine(event, intensity) {
  const g = GIRLS[currentGirl] || GIRLS.luxi;
  return generateDialogue(event, intensity, g.personality, brain.state).text;
}
function showBubble(text, ms) { ui.say(text, ms); }

// ---------- 音频 ----------
function initAudio() {
  if (!audioCtx) {
    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    clock = new BeatClock(audioCtx, BPM);
    bgm = createBgm(audioCtx);
    bgm.setVolume(parseFloat(localStorage.getItem('bn_bgm_vol') || '0.35'));
    // 自动校准判定偏移：Web Audio 的 currentTime 走在"声卡输出"之前，
    // 玩家听到节拍时 currentTime 已超前一个输出延迟。若玩家未手动调过偏移，
    // 用浏览器报告的 outputLatency 兜底，避免默认偏晚。
    if (!localStorage.getItem('bn_offset_manual')) {
      const lat = audioCtx.outputLatency || audioCtx.baseLatency || 0.04;
      judgmentOffsetMs = Math.round(lat * 1000);
      if (elOffsetVal) elOffsetVal.textContent = '判定偏移 ' + judgmentOffsetMs + ' ms（自动）';
      if (elOffsetSlider) elOffsetSlider.value = judgmentOffsetMs;
    }
  }
  if (audioCtx.state === 'suspended') audioCtx.resume();
}

/** 菜单 BGM：需要一次用户手势才能解锁 AudioContext */
function armMenuBgm() {
  const kick = () => {
    if (!playing) {
      initAudio();
      if (bgm) bgm.start();
    }
  };
  window.addEventListener('pointerdown', kick, { once: true });
  window.addEventListener('keydown', kick, { once: true });
}

// ---------- 账号相关 ----------
function syncRelationship() { elRel.textContent = String(Math.round(brain.state.favor)); }
function getScores() { return brain.store.get(SCORE_KEY, []); }
function pushScore(rec) {
  rec.track = rec.track || runTrack;
  const list = getScores();
  list.push(rec);
  if (list.length > 30) list.splice(0, list.length - 30);
  brain.store.set(SCORE_KEY, list);
}
// 旧成绩没有 track：教程局（tutorial:true）归 'tutorial'，其余一律按 'random'
function scoreTrack(s) { return (s && s.track) || (s && s.tutorial ? 'tutorial' : 'random'); }
function restoreLlm() {
  const cfg = brain.store.get('llm', null);
  try {
    brain.setLlm({ ...(cfg || {}), endpoint: chatEndpoint(cfg?.endpoint) });
  } catch (e) {
    brain.setLlm({ endpoint: '/llm/chat', model: '' });
  }
}

// ---------- 3D 舞台 ----------
async function initStage() {
  try {
    stage3d = await createScene3D(canvas3dEl);
  } catch (e) {
    stage3d = { ok: false, error: String(e) };
  }
  if (!stage3d || !stage3d.ok) {
    console.warn('[3D] 初始化失败，退回 2D：', stage3d && stage3d.error);
    renderMode = '2d';
  }
  resizeStage();
}

function resizeStage() {
  const rect = stage.getBoundingClientRect();
  const w = Math.max(320, Math.floor(rect.width));
  const h = Math.max(240, Math.floor(rect.height));
  if (renderMode === '3d' && stage3d && stage3d.ok) {
    stage3d.resize(w, h);
  } else {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas2dEl.width = Math.floor(w * dpr);
    canvas2dEl.height = Math.floor(h * dpr);
  }
}
window.addEventListener('resize', resizeStage);

// ---------- 舞台背景：按"这一局是什么局"选片（task-17） ----------
// 背景预设/选片规则在 scene_visuals.js（纯数据），实际渲染在 scene3d.js 的背景层。
// 这里只负责：**把局上下文传下去**。三条硬约束：
//   ① 任何异常都不得影响开局（所以延迟动态 import + try/catch + 守卫）；
//   ② 只加不删：不改变任何判定/时序/谱面逻辑；
//   ③ 没有 stage3d（2D 模式/初始化失败）时静默跳过。
let _pickBackdropFn = null;      // 缓存 scene_visuals.pickBackdrop
let _pickBackdropTried = false;  // 只尝试加载一次（失败也不反复重试）
let lastBackdropCtx = null;      // 最近一次使用的上下文（诊断口 __bn.backdrop() 会读）

/**
 * 本局的"背景种子"：由**稳定输入**派生，而不是每局随机。
 * 理由：同一首歌/同一难度每次开局拿到同一张背景，观感稳定且可复现（QA 能验证"两局一致"）；
 * 想换背景用诊断口 __bn.backdrop('cybercity') 手动切。
 * 注意：task-19 之后普通局的主路径走"每 3 局轮换"（见 scene_visuals.pickBackdrop 第 6 条），
 * seed 只在轮换池过滤后仍需要兜底时才有意义。
 */
function backdropSeedFor(ctx) {
  const c = ctx || {};
  if (c.hidden) return 'hidden:失声的指挥家';
  if (c.tutorial) return 'tutorial';
  if (customChart && customChart.title && runTrack !== 'random') return 'custom:' + customChart.title + ':' + (c.bpm || '');
  return 'normal:' + (c.bpm || BPM) + ':' + (pendingDiffIndex || 0);
}

/**
 * 当前这一局的背景上下文（只读现有状态，不改任何东西）。
 * task-19：补 sessions / trust / tension —— 让背景跟着"关系"走：
 *   tension≥60 → 冷硬（cybercity） / trust≥70 → 回到正面舞台（stage） / 其余每 3 局轮换。
 */
function currentBackdropCtx() {
  // 选曲页可在已载入隐藏曲/自制谱时打随机谱（opts.random），所以以本局 runTrack 为准
  const hidden = runTrack === 'hidden' && !!(customChart && customChart.hidden);
  const bpm = chartBpm || BPM;
  // 取不到就传 0（契约：未知字段按"不满足"处理，不抛错）
  let sessions = 0; let trust = 0; let tension = 0;
  try {
    if (brain && brain.mem && Array.isArray(brain.mem.sessions)) sessions = brain.mem.sessions.length;
    if (brain && brain.state) {
      if (Number.isFinite(Number(brain.state.trust))) trust = Number(brain.state.trust);
      if (Number.isFinite(Number(brain.state.tension))) tension = Number(brain.state.tension);
    }
  } catch (e) { /* 取不到就保持 0 */ }
  return {
    bpm,
    hidden,
    tutorial: !!tutorial,
    girlId: currentGirl,
    seed: backdropSeedFor({ bpm, hidden, tutorial: !!tutorial }),
    sessions,
    trust,
    tension,
    // 素材可用清单（manifest 缓存过，这里拿到的是一次 fetch 的结果；缺失时是空对象 = 未知）
    available: _backdropAvailable,
  };
}

/** manifest 的可用素材映射（懒加载一次；缺省空对象 = 未知，轮换用全池） */
let _backdropAvailable = null;

/**
 * 把这一局的背景应用到舞台。异步（要动态 import 选片函数），失败全静默。
 * @returns {Promise<object|null>} 实际使用的上下文；没应用则 null
 */
async function applyBackdropForRun(reason = 'start') {
  if (!stage3d || !stage3d.ok || typeof stage3d.setBackdrop !== 'function') return null;
  if (!_pickBackdropTried) {
    _pickBackdropTried = true;
    try {
      const mod = await import('./scene_visuals.js');
      _pickBackdropFn = mod && typeof mod.pickBackdrop === 'function' ? mod.pickBackdrop : null;
      // 顺带拿一次"可用素材清单"给轮换池过滤用（module 内已缓存，只发一次请求）。
      // 失败/缺失就保持 null = 未知 → 轮换用全池（每套预设都有程序化兜底，不会黑屏）。
      if (mod && typeof mod.loadSceneManifest === 'function') {
        try {
          const mf = await mod.loadSceneManifest();
          _backdropAvailable = (mf && mf.available) ? mf.available : null;
        } catch (e) { _backdropAvailable = null; }
      }
    } catch (e) {
      _pickBackdropFn = null;   // 选片模块缺失/写坏：不影响开局，只是背景保持上一套
    }
  }
  if (!_pickBackdropFn) return null;
  const ctx = currentBackdropCtx();
  try {
    const ok = stage3d.setBackdrop(_pickBackdropFn(ctx));
    lastBackdropCtx = { ...ctx, applied: ok !== false, reason, at: Date.now() };
    return lastBackdropCtx;
  } catch (e) {
    return null;   // setBackdrop 内部已兜底，这里再兜一层
  }
}

// ---------- 角色模型（Aholo/Lux3D auto-rig + retarget 生成的带动画 GLB） ----------
// 舞台优先用「带骨骼动画」的版本，这样打歌时少女会跳舞而不是僵住。
// 舞蹈按 BPM + 角色人格从 dance_lib 里挑，保证「舞蹈表达和歌曲匹配」。
// 加载失败自动回退到静态模型 → 再失败回退程序化 Q 版，不影响游玩。
const GIRL_MODEL = {
  // 律析有多套动作：待机/说话/行走/跳舞/攀爬。舞台用跳舞。
  luxi: 'models/rigged/luxi_dance_animation.glb',
  aliu: 'models/rigged/aliu_idle_animation.glb',
  lingyue: 'models/rigged/lingyue_idle_animation.glb',
};
// 静态模型兜底（带动画版本加载失败时用）
const GIRL_MODEL_FALLBACK = {
  luxi: 'models/opening/luxi_opt.glb',
  aliu: 'models/opening/aliu_opt.glb',
  lingyue: 'models/opening/lingyue_opt.glb',
};
let loadedModelUrl = null;

/**
 * 当前这一局该用哪支舞（按 BPM + 角色人格）。
 * Mixamo 烘焙的 14 支舞蹈都套在 52 骨骼的同一套骨架上，
 * 所以三少女可以共用同一批舞蹈文件。
 */
function danceUrlForGirl(girlId, bpm) {
  const personality = (GIRLS[girlId] && GIRLS[girlId].personality) || 'strict';
  const d = pickDance(bpm, personality);
  return d ? d.url : null;
}

async function applyGirlModel(girlId, bpm) {
  if (renderMode !== '3d' || !stage3d || !stage3d.ok) return false;
  if (typeof stage3d.setCharacterFromUrl !== 'function') return false;

  // 优先：按 BPM 挑的 Mixamo 舞蹈（14 支已烘焙）
  const danceUrl = danceUrlForGirl(girlId, bpm == null ? 150 : bpm);
  const url = danceUrl || GIRL_MODEL[girlId] || null;
  if (!url) { // 没有对应模型：退回 Q 版
    if (typeof stage3d.clearCharacterModel === 'function') stage3d.clearCharacterModel();
    loadedModelUrl = null;
    return false;
  }
  if (url === loadedModelUrl) return true;
  let ok = await stage3d.setCharacterFromUrl(url);
  // 舞蹈失败 → 回退该角色的带动画版本 → 再回退静态模型
  if (!ok && GIRL_MODEL[girlId] && GIRL_MODEL[girlId] !== url) {
    console.warn('[3D] 舞蹈模型加载失败，回落角色动画：', GIRL_MODEL[girlId]);
    ok = await stage3d.setCharacterFromUrl(GIRL_MODEL[girlId]);
  }
  if (!ok) {
    const fb = GIRL_MODEL_FALLBACK[girlId];
    if (fb) {
      console.warn('[3D] 再回落静态模型：', fb);
      ok = await stage3d.setCharacterFromUrl(fb);
      if (ok) loadedModelUrl = fb;
    }
    return ok;
  }
  loadedModelUrl = url;
  // 有多个 clip 时选「跳舞/待机」类动作并循环播
  if (typeof stage3d.playCharClip === 'function') {
    const info = stage3d.getCharAnimInfo ? stage3d.getCharAnimInfo() : null;
    stage3d.playCharClip(0, false);
    if (info) console.log('[3D] 舞台舞蹈 clips:', info.clips, ' url:', url);
  }
  return ok;
}

function setRenderMode(mode) {
  renderMode = mode === '2d' ? '2d' : '3d';
  localStorage.setItem('bn_render_mode', renderMode);
  const sel = document.getElementById('render-mode');
  if (sel) sel.value = renderMode;
  // 两张画布各管一套上下文，切模式只切显示，避免 WebGL/2D 抢同一个 canvas
  canvas3dEl.style.display = renderMode === '3d' ? 'block' : 'none';
  canvas2dEl.style.display = renderMode === '2d' ? 'block' : 'none';
  if (renderMode === '2d' && !ctx2d) ctx2d = canvas2dEl.getContext('2d');
  resizeStage();
  if (renderMode === '3d' && stage3d && stage3d.ok && notes.length) stage3d.setChart(notes);
  if (notes.length) renderFrame(lastSongTime);
}

// 挂钟兜底结算：暂停时 audioCtx 冻结但 setTimeout 不会，所以暂停要摘掉、恢复按剩余时长重挂
function armFinishTimer(ms) {
  if (finishTimer) clearTimeout(finishTimer);
  finishAt = performance.now() + ms;
  finishTimer = setTimeout(() => { if (playing && !paused) finishSong(); }, ms);
}

// ---------- 开局 ----------
function startGame(opts = {}) {
  initAudio();
  if (bgm) bgm.stop();   // 开局静音 BGM，别和节拍器/歌曲打架
  runToken++;
  const token = runToken;
  playing = false;
  paused = false;
  touchStart = null;
  if (finishTimer) { clearTimeout(finishTimer); finishTimer = null; }
  finishRemaining = 0;
  last = performance.now();
  resetMods();
  if (musicSource) { try { musicSource.stop(); } catch (e) {} musicSource = null; }

  // 新版 UI：进入对局 → 收起标题/选曲等全屏页，露出舞台与 HUD
  { const shell = uiShell(); if (shell && shell.showPlay) shell.showPlay(); }
  document.body.classList.add('is-playing');   // 底栏按键提示 5s 后淡出（ui/hud.css）

  const LEAD_IN = 1.5;
  const useCustom = !!customChart && !opts.random;
  const deviceMode = opts.tutorialMode || document.body.dataset.deviceMode || 'desktop';
  const mobileTutorial = deviceMode === 'mobile';
  const tutorialDone = brain.store.get(mobileTutorial ? 'mobile_tutorial_done' : 'tutorial_done', false);
  // 教学关按设备模式独立记录：已完成桌面教程的玩家首次手机游玩仍可学习触屏手势。
  const wantTutorial = !!opts.tutorial || (!opts.skipTutorial && !useCustom && !tutorialDone);
  runTrack = wantTutorial ? 'tutorial' : useCustom ? (customChart.hidden ? 'hidden' : 'custom') : 'random';

  if (wantTutorial) {
    const script = mobileTutorial ? TUTORIAL_MOBILE_SCRIPT : TUTORIAL_SCRIPT;
    const tutorialBpm = mobileTutorial ? TUTORIAL_MOBILE_BPM : TUTORIAL_BPM;
    const t = compileTutorialChart(LEAD_IN + 0.5, script, tutorialBpm);
    tutorial = { ...t, mode: mobileTutorial ? 'mobile' : 'desktop', bpm: tutorialBpm, script, missLines: mobileTutorial ? TUTORIAL_MOBILE_MISS_LINES : TUTORIAL_MISS_LINES, hitLines: mobileTutorial ? TUTORIAL_MOBILE_HIT_LINES : TUTORIAL_HIT_LINES, guidedIdx: -1, lastStep: -1, missPtr: 0, hitPtr: 0, feedback: '', ptrVisible: false };
    notes = tutorial.notes;
    chartBpm = tutorialBpm;
    currentDifficulty = { ...currentDifficulty, density_multiplier: 1 };
    customChart = null;
    for (const k in heldLanes) delete heldLanes[k];
    songStart = audioCtx.currentTime + LEAD_IN;
    clock.bpm = chartBpm;
    clock.start(songStart);
    elOverlay.style.display = 'none';
    game.reset();
    game.setTotalNotes(notes.length);
    playing = true;
    judgedIndex = 0;
    missCount = 0; lastMissTime = -99; lastDiffUpdate = 0; lastHealthBubble = -99; lastBrainTick = 0;
    floats.clear(); floatTexts2d = [];
    brain.startRun();
    ui.refreshNpc();
    if (renderMode === '3d' && stage3d && stage3d.ok) { stage3d.setChart(notes); resizeStage(); }
    showBubble(mobileTutorial ? '律析：手机端第一关，跟着手势提示来。' : '律析：第一关，跟我来。', 2600);
    if (stage3d && stage3d.ok) stage3d.react('greet');
    // task-17：教程局背景固定走 stage（pickBackdrop 的 tutorial 分支）。
    // 注意：教程分支在本函数末尾就 return 了，不会走到下面公共块的调用，所以必须在这里也调一次。
    applyBackdropForRun('tutorial');
    requestAnimationFrame((tt) => loop(tt, token));
    armFinishTimer((LEAD_IN + tutorial.duration + 2) * 1000);
    return;
  }
  tutorial = null;

  if (useCustom) {
    notes = customChart.notes;
    notes.forEach((x) => { x.judged = false; x.holding = false; });
    chartBpm = customChart.bpm || BPM;
    for (const k in heldLanes) delete heldLanes[k];
    songStart = audioCtx.currentTime + LEAD_IN;
    if (customChart.audioBuffer) {
      musicSource = audioCtx.createBufferSource();
      musicSource.buffer = customChart.audioBuffer;
      musicSource.connect(audioCtx.destination);
      musicSource.start(songStart);
    } else {
      clock.bpm = chartBpm;
      clock.start(songStart);
    }
  } else {
    // 契约1：低好感时律析"暗中上调难度"——A 域纯函数产出调整指令。
    // 项目暂无曲风库，profile 缺省时函数返回 apply=false，行为与原先完全一致（不造假数据）。
    const profile = window.__playerProfile || brain.playerProfile || {};
    const adj = recommendChartAdjustment(brain.state, brain.mem, profile);
    lastChartAdjustment = adj;   // 诊断口可查剔除曲风/难度增量
    const densityBoost = adj.apply && adj.difficultyDelta > 0 ? 1 + 0.12 * adj.difficultyDelta : 1;
    // 难度档 × NPC 暗中上调，都走生成器内密度缩放：谱面时长不变、网格与同轨间隔不破。
    // （旧版用 SONG_SECONDS/densityBoost 缩短谱面，注释说"塞更多音符"实际是变短，曲尾还会空等。）
    notes = generateChart(BPM, SONG_SECONDS, Math.floor(Math.random() * 1e9), {
      density: diffTuning().density * densityBoost,
    });
    notes.forEach((x) => { x.judged = false; x.holding = false; });
    chartBpm = BPM;
    for (const k in heldLanes) delete heldLanes[k];
    songStart = audioCtx.currentTime + LEAD_IN;
    clock.bpm = chartBpm;
    clock.start(songStart);
  }

  // 按谱面 BPM 匹配当前出场的少女（同一灵魂三面：律析=快/阿琉=中/聆月=慢）
  currentGirl = girlForBpm(chartBpm);
  NPC_NAME = GIRLS[currentGirl].name;
  applyGirlModel(currentGirl, chartBpm);   // 换台：按 BPM 挑该少女的舞蹈（失败逐级回落）
  brain.setGirl(currentGirl);              // 换台同步：让 planner（requestPlan→buildPlanPrompt）用当前女孩的声口卡
  // task-17：此时 customChart / chartBpm / currentGirl / tutorial 都已确定 → 选这一局的背景。
  // 规则在 scene_visuals.pickBackdrop：hidden→memory，tutorial→stage，bpm≥175→cybercity，
  // bpm≤130→lakemirror，其余按 seed 稳定随机。异步且失败静默，不阻塞开局。
  applyBackdropForRun('start');

  elOverlay.style.display = 'none';
  game.reset();
  game.setTotalNotes(notes.length);
  playing = true;
  judgedIndex = 0;
  missCount = 0;
  lastMissTime = -99;
  lastDiffUpdate = 0;
  lastHealthBubble = -99;
  lastBrainTick = 0;
  floats.clear();
  floatTexts2d = [];

  brain.startRun();
  ui.refreshNpc();

  if (renderMode === '3d' && stage3d && stage3d.ok) {
    stage3d.setChart(notes);
    resizeStage();
  }
  showBubble(NPC_NAME + '：' + npcLine('stage_start'));
  if (stage3d && stage3d.ok) stage3d.react('greet');
  requestAnimationFrame((t) => loop(t, token));

  const activeDur = useCustom ? Math.min(customChart.duration, 60) : SONG_SECONDS;
  armFinishTimer((LEAD_IN + activeDur + 2) * 1000);
}

function resetMods() {
  mods.dimUntil = -1; mods.speedUntil = -1; mods.flipUntil = -1; mods.glanceUntil = -1;
  mods.speedMul = 1; mods.shieldArmed = false;
  ui.setMods([]);
}

// ---------- NPC 行动执行 ----------
function applyIntent(intent, songTime) {
  if (!intent) return;
  if (intent.line) showBubble(NPC_NAME + '：' + intent.line, 3000);

  const dur = intent.dur || 6;
  switch (intent.action) {
    case 'dim': mods.dimUntil = songTime + dur; break;
    case 'rush': mods.speedMul = 1.45; mods.speedUntil = songTime + dur; break;
    case 'slow': mods.speedMul = 0.72; mods.speedUntil = songTime + dur; break;
    case 'flip': mods.flipUntil = songTime + dur; break;
    case 'glance': mods.glanceUntil = songTime + (intent.dur || 1.4); break;
    case 'steal': stealNote(songTime); break;
    case 'calm': mods.dimUntil = -1; mods.flipUntil = -1; mods.speedUntil = -1; mods.speedMul = 1; break;
    case 'shield': mods.shieldArmed = true; break;
    default: break;
  }
  applyRenderMods();
  ui.refreshNpc();
  // 她"动手"时角色要有动作反应（情绪价值的可见部分）
  if (stage3d && stage3d.ok) {
    const M = { praise: 'praise', tease: 'tease', warn: 'warn', shield: 'shield', steal: 'steal',
                glance: 'warn', rush: 'tease', dim: 'tease', flip: 'tease', slow: 'shield', calm: 'shield', deny: 'deny' };
    if (M[intent.action]) stage3d.react(M[intent.action]);
    stage3d.syncMood(brain.state);
  }
}

function applyRenderMods() {
  const now = lastSongTime;
  const chip = [];
  if (mods.dimUntil > now) chip.push({ text: '轨道被调暗', good: false });
  if (mods.speedUntil > now) chip.push({ text: mods.speedMul > 1 ? '下落加速' : '下落放慢', good: mods.speedMul < 1 });
  if (mods.flipUntil > now) chip.push({ text: '键位镜像', good: false });
  if (mods.glanceUntil > now) chip.push({ text: '她叫你抬头', good: false });
  if (mods.shieldArmed) chip.push({ text: '护盾待触发', good: true });
  ui.setMods(chip);
}

function stealNote(songTime) {
  for (let i = judgedIndex; i < notes.length; i++) {
    const n = notes[i];
    if (n.judged || n.holding) continue;
    const dt = n.time - songTime;
    if (dt < 0.45 || dt > 1.6) continue;
    n.judged = true;
    game.applyJudge(n, { pressTime: n.time + 0.3 });
    brain.onJudge('Miss', n.lane, null);
    judgedNotes.push({ lane: n.lane, type: n.type, time: n.time, grade: 'Miss', hitAt: performance.now() });
    pushRecentJudge({ lane: n.lane, type: n.type, time: n.time, grade: 'Miss', hitAt: performance.now(), deltaMs: null, auto: true });
    pushFloat('被抢走', '#ef476f', n.lane);
    flashJudge('Miss', n.lane);
    missCount++;
    lastMissTime = songTime;
    sfx('Miss');
    if (renderMode === '3d' && stage3d && stage3d.ok) stage3d.spawnRing(n.lane, 'Miss', performance.now() / 1000);
    checkFail();
    return;
  }
}

// ---------- 结构性请求（隐藏曲 / 徽章） ----------
function doRequestChart() {
  const wasUnlocked = brain.mem.flags.hiddenUnlocked;
  const r = brain.requestChart();
  const unlocked = brain.mem.flags.hiddenUnlocked;
  ui.requestMsg(
    r.ok ? '她把《失声的指挥家》推过来了。'
      : unlocked ? '《失声的指挥家》已在你手里，按 Space 开弹。'
      : '被拒绝：' + r.reason,
    r.ok || unlocked
  );
  ui.say(
    r.ok ? '《失声的指挥家》……拿去。丢了我不饶你。'
      : unlocked ? '谱子在你那儿，自己弹。' : '那本书，不外借。',
    2800
  );
  ui.refreshNpc();
  refreshHiddenButton();
  // 契约1：A 域保证 hiddenUnlocked=true 即代表可解锁 → 接到 buildHiddenChart 专属谱
  if (r.ok || wasUnlocked || unlocked) loadHiddenChart();
}

/** 载入隐藏曲《失声的指挥家》专属谱（buildHiddenChart 生成），供 H 键/按钮使用 */
function loadHiddenChart() {
  const chartNotes = buildHiddenChart({ bpm: 150, seconds: 36 });
  customChart = {
    notes: chartNotes,
    duration: (chartNotes[chartNotes.length - 1]?.time || 36) + 2,
    bpm: 150,
    audioBuffer: null,
    title: '失声的指挥家',
    // task-17：显式布尔标记"这一局是隐藏曲"，供舞台背景选片用。
    // 为什么不用 title 字符串猜：title 是展示文案（以后可能改字/加后缀），
    // 用它做逻辑判据迟早会被文案改动弄坏。customChart 被换成别的谱（音频/osu 导入）时
    // 整个对象被替换，hidden 自动消失，不会残留到下一局。
    hidden: true,
  };
  elStart.textContent = '开始一局（失声的指挥家）';
  if (elAudioStatus) elAudioStatus.textContent = '《失声的指挥家》 ' + chartNotes.length + ' 个音符 · 隐藏曲专属谱';
  ui.say(NPC_NAME + '：谱子给你了，别弹砸了。', 2200);
  // 契约1：借出隐藏曲时逐句吐露身世片段（A 域 hiddenLoreLines），不阻塞玩法。
  const lore = typeof hiddenLoreLines === 'function' ? hiddenLoreLines() : [];
  lore.forEach((line, i) => setTimeout(() => ui.say(NPC_NAME + '：' + line, 3200), 2400 + i * 3400));
}
function doRequestGem() {
  const r = brain.requestGem();
  ui.requestMsg(r.ok ? '徽章到手，信任线解锁。' : '被拒绝：' + r.reason, r.ok);
  ui.say(r.ok ? '拿着。别弄丢——别让我后悔。' : '徽章？再练练。', 2800);
  ui.refreshNpc();
}
function refreshHiddenButton() {
  const b = document.getElementById('btn-hidden');
  if (!b) return;
  const unlocked = brain.mem.flags.hiddenUnlocked;
  b.textContent = unlocked ? '隐藏曲 ✓ 已借出' : '隐藏曲 (H)';
  b.disabled = !!unlocked;
}

// ---------- 投入音乐 ----------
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
    customChart.audioBuffer = await audioCtx.decodeAudioData(buf.slice(0));
    elAudioStatus.textContent = '《' + file.name + '》 ' + result.notes.length + ' 个音符 · ' +
      result.duration.toFixed(1) + ' 秒 · BPM≈' + (result.bpm || '?');
    elStart.textContent = '开始一局（' + file.name + '）';
    const aiStatus = document.getElementById('chart-ai-status');
    if (aiStatus) aiStatus.textContent = '';
    if (document.getElementById('chart-ai')?.checked && aiStatus) {
      aiStatus.textContent = '正在请求 AI 编排建议…';
      try {
        const sections = Array(8).fill(0);
        for (const note of result.notes) {
          const time = Number(note.time ?? note.timeSec ?? 0);
          sections[Math.min(7, Math.max(0, Math.floor(time / Math.max(result.duration, 1) * 8)))]++;
        }
        const response = await fetch(chatEndpoint(), {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ model: 'gpt-4o-mini', providers_hint: ['openai-next'], max_tokens: 160,
            timeout_s: 15, budget_s: 15,
            messages: [{ role: 'system', content: '根据节拍摘要给出简短的音游谱面编排建议。不要生成时间点。仅返回 JSON 对象，字段 suggestion 为不超过100字的建议。' },
              { role: 'user', content: JSON.stringify({ bpm: result.bpm, duration: Math.round(result.duration), noteCount: result.notes.length, sectionNoteCounts: sections }) }] })
        });
        if (!response.ok) throw new Error('服务不可用');
        const data = await response.json();
        const suggestion = JSON.parse(data.choices[0].message.content).suggestion;
        if (typeof suggestion !== 'string' || !suggestion.trim()) throw new Error('建议格式无效');
        aiStatus.textContent = 'AI 建议：' + suggestion.slice(0, 100);
      } catch (_) { aiStatus.textContent = 'AI 建议暂不可用，已使用本地谱面。'; }
    }
    e.target.value = '';
  } catch (err) {
    elAudioStatus.textContent = '无法解析该音频：' + err.message;
  }
});

// ---------- 判定 ----------
function applyInput(note, input) {
  // 把当前帧的判定窗传入 judgeNote，使分级窗与匹配窗一致，消除死区
  const result = game.applyJudge(note, { ...input, judgeWindowMs: judgeWindow });
  note.judged = true;
  // 按少女专属血量参数重算（律析严/阿琉宽/聆月中）：撤销常量扣血，应用当前少女参数
  const g = GIRLS[currentGirl];
  if (g && !tutorial) {
    const prev = game.health;
    if (result.grade === 'Perfect') game.health = Math.min(1, prev - 0.02 + g.perfectHealth);
    else if (result.grade === 'Good') game.health = Math.min(1, prev - 0.01 + 0.01);
    else if (result.grade === 'Miss') game.health = Math.max(0, prev + 0.08 - g.missHealth);
  }
  brain.onJudge(result.grade, note.lane, result.deltaMs);

  // 教学关：Miss 不惩罚（血量已锁），只换她一句现场吐槽
  if (tutorial) {
    if (tutorial.mode === 'mobile') {
      tutorial.feedback = result.grade === 'Miss'
        ? tutorial.missLines[tutorial.missPtr++ % tutorial.missLines.length]
        : tutorial.hitLines[tutorial.hitPtr++ % tutorial.hitLines.length];
    } else if (result.grade === 'Miss') {
      showBubble('律析：' + tutorial.missLines[tutorial.missPtr++ % tutorial.missLines.length], 2000);
      if (stage3d && stage3d.ok) stage3d.react('tease');
    } else if (Math.random() < 0.35) {
      showBubble('律析：' + tutorial.hitLines[tutorial.hitPtr++ % tutorial.hitLines.length], 1600);
    }
  } else if (stage3d && stage3d.ok) {
    // 正常局：命中/失误映射角色动作（每 10 连击喝彩一次，避免刷屏）
    if (result.grade === 'Miss') stage3d.react('miss');
    else if (game.combo > 0 && game.combo % 10 === 0) stage3d.react('perfect_run');
  }

  if (result.grade === 'Miss') {
    missCount++;
    lastMissTime = audioCtx ? audioCtx.currentTime - songStart : 0;
    if (result.grade === 'Miss' && note.type === NoteType.Slide && (note.direction || 'any') !== 'any') brain.noteSlideWrong();
    if (mods.shieldArmed) {
      mods.shieldArmed = false;
      game.health = Math.min(1, game.health + 0.08);
      pushFloat('GUARD', '#06d6a0', note.lane);
      showBubble(NPC_NAME + '：这次我替你挡。', 2000);
    }
  }

  pushFloat(
    result.grade === 'Perfect' ? 'PERFECT' : result.grade === 'Good' ? 'GOOD' : 'MISS',
    result.grade === 'Perfect' ? '#ffd166' : result.grade === 'Good' ? '#06d6a0' : '#ef476f',
    note.lane
  );

  judgedNotes.push({ lane: note.lane, type: note.type, time: note.time, grade: result.grade, hitAt: performance.now() });
  pushRecentJudge({ lane: note.lane, type: note.type, time: note.time, grade: result.grade, hitAt: performance.now(), deltaMs: result.deltaMs, auto: false });
  flashJudge(result.grade, note.lane);
  if (renderMode === '3d' && stage3d && stage3d.ok) stage3d.spawnRing(note.lane, result.grade, performance.now() / 1000);
  sfx(result.grade);
  checkFail();
}

function pushFloat(text, color, lane) {
  if (renderMode === '3d' && stage3d && stage3d.ok) {
    const p = stage3d.projectLane(lane);
    const r = stage.getBoundingClientRect();
    floats.spawn(text, color, p.x - r.left, p.y - r.top - 26);
  } else {
    floatTexts2d.push({ text, color, lane, t: performance.now() });
  }
}

/** 音符的候选/自动Miss窗口：与 judge.js 分级窗保持一致，消除死区。
 *  Tap/Slide/Hold = judgeWindow；Flick 甩动手势放宽到 1.6 倍。 */
function noteWindowMs(n) {
  const scale = (JUDGE_FEEL.windowScale[n && n.type]) || 1;
  return judgeWindow * scale;
}

function handleLanePress(lane, pressTime, skipSwipeNotes = false) {
  if (!playing || paused) return;
  const p = corrected(pressTime) - songStart;
  let best = null, bestAbs = Infinity;
  for (let i = judgedIndex; i < notes.length; i++) {
    const n = notes[i];
    if (n.judged) continue;
    // 触屏按下只匹配该轨的 Tap/Hold。Slide/Flick 留给 pointerup，键盘 D/F/J/K 与触屏一致：也只命中本轨 Tap/Hold。
    if (skipSwipeNotes && (n.lane !== lane || n.type === NoteType.Slide || n.type === NoteType.Flick)) continue;
    const dt = (p - n.time) * 1000;

    // 与滑动/自动 Miss 同口径：按音符类型取窗，消除"按键候选窗 < 判定窗"的死区

    if (Math.abs(dt) > noteWindowMs(n)) continue;
    if (Math.abs(dt) < bestAbs) { bestAbs = Math.abs(dt); best = n; }
  }
  if (!best) return;
  if (best.type === NoteType.Hold) {
    if (heldLanes[lane]) releaseHold(lane, p);
    best.holding = true;
    heldLanes[lane] = { note: best, pressTime: p };
  } else {
    applyInput(best, { pressTime: p, lane });
  }
}

function handleSlide(dir, pressTime, laneFilter = null) {
  if (!playing || paused) return;
  const flipped = mods.flipUntil > lastSongTime;
  const realDir = flipped ? { left: 'right', right: 'left', up: 'down', down: 'up' }[dir] : dir;
  const p = corrected(pressTime) - songStart;
  let best = null, bestAbs = Infinity;
  for (let i = judgedIndex; i < notes.length; i++) {
    const n = notes[i];
    if (n.judged) continue;
    // 触屏滑动带 laneFilter 时只匹配起始轨道上的音符；键盘方向键不传，保持全轨匹配。
    if (laneFilter != null && n.lane !== laneFilter) continue;
    const dt = (p - n.time) * 1000;
    // Flick 的宽窗必须在这里也放行，否则 late-good 区间在候选过滤就被截掉，
    // judge.js 的放宽永远到不了判定。宽窗只奖励方向输入；错误输入仍按标准窗惩罚。
    if (Math.abs(dt) > noteWindowMs(n)) continue;
    const nd = (n.direction || '').toLowerCase();
    // Slide 与 Flick 都走方向匹配（Flick 宽窗见上）。
    if ((n.type === NoteType.Slide || n.type === NoteType.Flick) && (nd === 'any' || nd === realDir)) {
      if (Math.abs(dt) < bestAbs) { bestAbs = Math.abs(dt); best = n; }
    }
  }
  if (best) applyInput(best, { pressTime: p, direction: realDir, lane: best.lane });
}

function releaseHold(lane, time) {
  const h = heldLanes[lane];
  if (!h) return;
  delete heldLanes[lane];
  h.note.holding = false;
  const endTime = h.note.time + (h.note.duration || 0);
  if (time < endTime - 0.08) brain.noteHoldBreak();
  applyInput(h.note, { pressTime: h.pressTime, releaseTime: time, lane });
}

function sfx(grade) {
  if (!audioCtx || audioCtx.state !== 'running') return;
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

// ---------- 教学光标指引 ----------
/**
 * 状态机（借鉴 gameprogrammingpatterns 的 State 模式）：
 *   每个音符 = 一个"指引步"：推进台词 → 高亮轨道 → 光标指向 → 等待命中。
 * 光标在音符进入 1.8s 可视窗时出现，<0.5s 进入"急迫"闪烁。
 */
function updateTutorialGuide(songTime) {
  const feedback = tutorial.feedback;
  tutorial.feedback = '';
  const ptr = document.getElementById('tut-pointer');
  const keyEl = document.getElementById('tut-key');
  if (!ptr) return;
  let idx = -1;
  for (let i = 0; i < notes.length; i++) { if (!notes[i].judged) { idx = i; break; } }

  // 指引推进到下一个音符时，把中间的台词步演出来（Yarn 风格顺序节点）
  if (idx >= 0 && idx !== tutorial.guidedIdx) {
    tutorial.guidedIdx = idx;
    const stepI = tutorial.stepOfNote[idx];
    for (let j = tutorial.lastStep + 1; j <= stepI; j++) {
      const st = tutorial.script[j];
      if (st.text) {
        const line = feedback ? `${feedback} ${st.text}` : st.text;
        showBubble('律析：' + line, Math.max(2400, line.length * 85));
      }
      if (st.npc && stage3d && stage3d.ok) stage3d.react(st.npc);
    }
    tutorial.lastStep = stepI;
  }

  if (idx < 0) {
    if (feedback) showBubble('律析：' + feedback, 2000);
    ptr.classList.remove('show');
    if (stage3d && stage3d.ok) stage3d.highlightLane(-1, false);
    tutorial.ptrVisible = false;
    return;
  }
  const n = notes[idx];
  const dt = n.time - songTime;
  if (stage3d && stage3d.ok) stage3d.highlightLane(n.lane, true);

  if (dt > 1.8) { ptr.classList.remove('show'); tutorial.ptrVisible = false; return; }
  const tgt = tutorial.mode === 'mobile' ? mobileTarget(n) : pointerTarget(n);
  let x, y;
  if (renderMode === '3d' && stage3d && stage3d.ok) {
    const p = stage3d.projectLane(n.lane);
    const r = stage.getBoundingClientRect();
    x = p.x - r.left; y = p.y - r.top;
  } else {
    const r = stage.getBoundingClientRect();
    x = (n.lane + 0.5) * (r.width / LANE_COUNT);
    y = r.height * 0.78;
  }
  ptr.style.left = x + 'px';
  ptr.style.top = (y - 66) + 'px';
  keyEl.textContent = tgt.gesture || tgt.keyHint;
  // UI2 键帽皮肤：字母键有素材则贴背景（文本保留给 QA/可访问性），方向键等回退原样式
  const capSlot = KEYCAP_SLOT[String(tgt.keyHint).toUpperCase()];
  const capUrl = capSlot ? getImageUrl(capSlot) : '';
  if (capUrl) {
    keyEl.classList.add('keycap--skinned');
    keyEl.style.backgroundImage = 'url("' + capUrl + '")';
  } else {
    keyEl.classList.remove('keycap--skinned');
    keyEl.style.backgroundImage = '';
  }
  ptr.classList.toggle('urgent', dt < 0.5);
  ptr.classList.add('show');
  tutorial.ptrVisible = true;
}

function hideTutorialPointer() {
  const ptr = document.getElementById('tut-pointer');
  if (ptr) ptr.classList.remove('show');
  if (stage3d && stage3d.ok) stage3d.highlightLane(-1, false);
}

function checkFail() {
  if (playing && game.health <= 0) {
    for (const k in heldLanes) releaseHold(Number(k), audioCtx.currentTime - songStart);
    finishSong(true);
  }
}

// ---------- 键位（游戏键位；Space/Esc/R/X/H/G 在 ui.js） ----------
document.addEventListener('keydown', (e) => {
  if (!audioCtx) return;
  if (e.repeat) return;
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (KEY_TO_LANE[k] !== undefined) {
    e.preventDefault();
    handleLanePress(KEY_TO_LANE[k], audioCtx.currentTime, true);
  } else if (SLIDE_KEYS[k]) {
    e.preventDefault();
    handleSlide(SLIDE_KEYS[k], audioCtx.currentTime);
  }
});

document.addEventListener('keyup', (e) => {
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  const lane = KEY_TO_LANE[k];
  if (lane !== undefined && audioCtx && heldLanes[lane]) {
    releaseHold(lane, corrected(audioCtx.currentTime) - songStart);
  }
});

/** 由起点/终点位移推断方向：以位移较大的轴为准 */
function swipeDirection(dx, dy) {
  if (Math.abs(dx) >= Math.abs(dy)) return dx > 0 ? 'right' : 'left';
  return dy > 0 ? 'down' : 'up';
}
stage.addEventListener('pointerdown', (e) => {
  if (!audioCtx || !playing || paused || touchStart || e.isPrimary === false || e.button !== 0) return;
  // 只接管舞台和画布；暂停等 HUD 控件须保留自己的点击事件。
  if (e.target !== stage && e.target !== canvas3dEl && e.target !== canvas2dEl) return;
  const rect = stage.getBoundingClientRect();
  if (e.clientX < rect.left || e.clientX >= rect.right) return;
  let lane = Math.floor((e.clientX - rect.left) / (rect.width / LANE_COUNT));
  if (renderMode === '3d' && stage3d && stage3d.ok) {
    // 透视下可见轨道不一定四等分舞台；按判定线上的轨道中心定位。
    let bestDistance = Infinity;
    for (let i = 0; i < LANE_COUNT; i++) {
      const distance = Math.abs(e.clientX - stage3d.projectLane(i).x);
      if (distance < bestDistance) { lane = i; bestDistance = distance; }
    }
  }
  touchStart = { x: e.clientX, y: e.clientY, lane, pointerId: e.pointerId };
  if (e.isTrusted) stage.setPointerCapture(e.pointerId);
  handleLanePress(lane, audioCtx.currentTime, true);
});
function endStagePointer(e) {
  if (!touchStart || touchStart.pointerId !== e.pointerId) return;
  const { x, y, lane } = touchStart;
  touchStart = null;
  if (heldLanes[lane]) {
    releaseHold(lane, corrected(audioCtx.currentTime) - songStart);
  } else if (e.type === 'pointerup') {
    const dx = e.clientX - x;
    const dy = e.clientY - y;
    if (Math.max(Math.abs(dx), Math.abs(dy)) >= SWIPE_MIN_PX) {
      handleSlide(swipeDirection(dx, dy), audioCtx.currentTime, lane);
    }
  }
}
stage.addEventListener('pointerup', endStagePointer);
stage.addEventListener('pointercancel', endStagePointer);
stage.addEventListener('lostpointercapture', endStagePointer);

document.getElementById('btn-start').addEventListener('click', () => startGame());
const elRestart = document.getElementById('btn-restart');
if (elRestart) elRestart.addEventListener('click', () => startGame());
document.getElementById('btn-hidden').addEventListener('click', () => doRequestChart());
document.getElementById('btn-gem').addEventListener('click', () => doRequestGem());
// 对局 HUD 右上角暂停按钮：直接调用 togglePause()
const elPauseBtn = document.getElementById('btn-pause');
if (elPauseBtn) elPauseBtn.addEventListener('click', () => togglePause());

// ---------- 探索模式（冒险）入口 ----------
let adventure = null;
let adventureBusy = false;
async function enterAdventure() {
  if (adventureBusy || adventure) return;
  adventureBusy = true;
  try {
    // 进探索前先停掉音游循环，避免抢 GPU
    if (playing) { playing = false; }
    if (bgm) { try { bgm.stop(0.3); } catch (e) { /* 忽略 */ } }
    const { createAdventure } = await import('./adventure/index.js');
    adventure = await createAdventure({
      onExit: () => {
        adventure = null;
        adventureBusy = false;
        { const shell = uiShell(); if (shell && shell.setAdventureHud) shell.setAdventureHud(false); }
        syncGallery(true);   // 图鉴：结局/探索收集在此结算
        // 回到菜单：显示遮罩供玩家重新开始
        elOverlayTitle.textContent = '探索结束';
        elOverlayText.textContent = '回到舞台。按 Space 或点「再来一局」继续打歌。';
        elOverlay.style.display = 'flex';
        ui.refreshNpc();
      },
    });
    // 新版 UI：探索模式活跃期间收起音游 HUD，避免两套 HUD 打架
    { const shell = uiShell(); if (shell && shell.setAdventureHud) shell.setAdventureHud(true); }
  } catch (e) {
    console.warn('[探索] 启动失败：', e && e.message);
    adventure = null;
    adventureBusy = false;
    elOverlayTitle.textContent = '探索模式启动失败';
    elOverlayText.textContent = String(e && e.message || e);
    elOverlay.style.display = 'flex';
  }
}
const elAdventure = document.getElementById('btn-adventure');
if (elAdventure) elAdventure.addEventListener('click', enterAdventure);

if (elOffsetSlider) {
  elOffsetSlider.addEventListener('input', () => {
    localStorage.setItem('bn_offset_manual', '1');   // 玩家手动调过，后续不再自动校准
    setJudgmentOffset(parseInt(elOffsetSlider.value, 10));
  });
  // 首次加载只更新 UI，不写 localStorage（避免把默认 0 固化，挡住自动校准）
  if (elOffsetVal) elOffsetVal.textContent = '判定偏移 ' + judgmentOffsetMs + ' ms';
  elOffsetSlider.value = judgmentOffsetMs;
}

// ---------- .osu ----------
const elOsuFile = document.getElementById('osu-file');
const elOsuStatus = document.getElementById('osu-status');
if (elOsuFile) {
  elOsuFile.addEventListener('change', async (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    try {
      const text = await file.text();
      const chart = fromOsu(text);
      const std = normalizeChart(chart.notes, {
        title: chart.title, artist: chart.artist, difficulty: chart.difficulty,
        bpm: chart.bpm, offset: chart.offset,
      });
      customChart = {
        notes: std.notes,
        duration: (std.notes[std.notes.length - 1]?.time || 30) + 2,
        bpm: std.bpm || BPM, audioBuffer: null,
      };
      const title = std.title || file.name;
      if (elOsuStatus) elOsuStatus.textContent = '《' + title + '》 BPM ' + std.bpm + ' · ' + std.notes.length + ' 音符';
      elStart.textContent = '开始一局（' + title + '）';
      e.target.value = '';
    } catch (err) {
      if (elOsuStatus) elOsuStatus.textContent = '无法解析 .osu：' + err.message;
    }
  });
}

// ---------- .bms 导出 ----------
const elBmsExport = document.getElementById('bms-export');
if (elBmsExport) {
  elBmsExport.addEventListener('click', () => {
    if (!customChart || !customChart.notes) {
      ui.requestMsg('暂无谱面可导出，先投入音乐或加载 .osu', false);
      return;
    }
    const bmsText = toBms(normalizeChart(customChart.notes, { title: 'Elexplorer 导出', bpm: customChart.bpm || BPM }));
    const blob = new Blob([bmsText], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'chart.bms';
    a.click();
    URL.revokeObjectURL(url);
  });
}

// ---------- 暂停 ----------
// 新版 UI：暂停不再只是一行画布文字，而是交给 __ui.showPause 渲染成正式暂停页。
// 时钟语义保持不变：暂停 = audioCtx.suspend()，恢复 = resume() + 重置 last。
function togglePause(force) {
  if (!playing || !audioCtx) return;
  const next = typeof force === 'boolean' ? force : !paused;
  if (next === paused) return;
  paused = next;
  if (paused) {
    try { audioCtx.suspend(); } catch (e) {}
    if (finishTimer) {
      clearTimeout(finishTimer); finishTimer = null;
      finishRemaining = Math.max(0, finishAt - performance.now());
    }
    showBubble('律析：停一下也行。');
    const shell = uiShell();
    if (shell && shell.showPause) {
      shell.showPause({
        onResume: () => togglePause(false),
        onRestart: () => { togglePause(false); startGame({ random: runTrack === 'random', tutorial: runTrack === 'tutorial', tutorialMode: tutorial && tutorial.mode }); },
        onQuit: () => quitRun(),
        offsetMs: judgmentOffsetMs,
        onOffset: (v) => { localStorage.setItem('bn_offset_manual', '1'); setJudgmentOffset(v); },
        bgmVol: (() => { const s = document.getElementById('bgm-vol'); const v = s ? parseInt(s.value, 10) : 35; return isNaN(v) ? 35 : v; })(),
        onVol: (v) => { initAudio(); if (bgm) bgm.setVolume(v); },
        renderMode,
        onRender: (m) => setRenderMode(m),
        onNoteStyle: (st) => { if (stage3d && stage3d.ok) stage3d.setNoteStyle(st); },
      });
    }
  } else {
    try { audioCtx.resume(); } catch (e) {}
    last = performance.now();
    if (finishRemaining > 0) { armFinishTimer(finishRemaining); finishRemaining = 0; }
    const shell = uiShell();
    if (shell && shell.hideOverlay) shell.hideOverlay();
  }
}

// ---------- 主循环 ----------
let lastDiffUpdate = 0;
let lastHealthBubble = -99;
let lastBrainTick = 0;

function loop(now, token) {
  if (token !== runToken || !playing) return;
  const dt = (now - last) / 1000;
  last = now;
  const songTime = audioCtx.currentTime - songStart;
  lastSongTime = songTime;

  if (paused) {
    renderFrame(songTime);
    requestAnimationFrame((t) => loop(t, token));
    return;
  }

  if (mods.speedUntil > 0 && songTime > mods.speedUntil) { mods.speedMul = 1; mods.speedUntil = -1; }
  const dimming = mods.dimUntil > songTime;
  const flipping = mods.flipUntil > songTime;

  // 滚动速度与密度解耦：旧式 1.6/density 会让高密度反而变慢、音符贴脸出现（难度感倒挂）。
  // 现取 1.6*(0.85+0.15*density)：density=1 时精确等于旧默认 1.6（手感不变），
  // 密度越高滚动略快（1.3→1.672、1.4→1.696），gentle 降密度时略慢，方向符合直觉。
  approachMod = 1.6 * (0.85 + 0.15 * currentDifficulty.density_multiplier) * mods.speedMul;
  // 判定窗 = TIER_WINDOWS[难度档] × 少女系数（+ 移动端触控容差）；难度不再乘入判定窗，
  // 难度差异由谱面密度与下落速度体现（approachMod 仍随自适应 density_multiplier 变化）。
  // 下限 60ms 仅作保险：最低档 expert × 律析 ≈ 76.5ms，正常不会触发。
  judgeWindow = Math.max(60, judgeWindowFor(
    tutorial ? 'tutorial' : diffTuning().tier,
    currentGirl,
    document.body.dataset.deviceMode,
  ));

  if (judgeFlashUntil && performance.now() >= judgeFlashUntil) {
    judgeFlashUntil = 0;
    judgeFlashKind = null;
    hitFlash = 0;
  } else {
    hitFlash = Math.max(0, hitFlash - dt * 3.5);
  }
  while (judgedNotes.length && performance.now() - judgedNotes[0].hitAt > 400) judgedNotes.shift();

  for (const k in heldLanes) {
    const h = heldLanes[k];
    const endTime = h.note.time + (h.note.duration || 0);
    if (songTime > endTime + 0.055) releaseHold(Number(k), endTime + 0.055);
  }

  while (judgedIndex < notes.length) {
    const n = notes[judgedIndex];
    if (n.judged) { judgedIndex++; continue; }
    if (n.holding) break;
    if (songTime - n.time > noteWindowMs(n) / 1000) {
      n.judged = true;
      game.applyJudge(n, { pressTime: n.time + 0.2 });
      // 自动 Miss 也按少女专属扣血参数修正
      const gAuto = GIRLS[currentGirl];
      if (gAuto && !tutorial) game.health = Math.max(0, game.health + 0.08 - gAuto.missHealth);
      brain.onJudge('Miss', n.lane, null);
      pushFloat('MISS', '#ef476f', n.lane);
      judgedNotes.push({ lane: n.lane, type: n.type, time: n.time, grade: 'Miss', hitAt: performance.now() });
      pushRecentJudge({ lane: n.lane, type: n.type, time: n.time, grade: 'Miss', hitAt: performance.now(), deltaMs: null, auto: true });
      if (renderMode === '3d' && stage3d && stage3d.ok) stage3d.spawnRing(n.lane, 'Miss', performance.now() / 1000);
      flashJudge('Miss', n.lane);
      missCount++;
      lastMissTime = songTime;
      judgedIndex++;
      sfx('Miss');
      if (tutorial?.mode === 'mobile') {
        showBubble('律析：' + tutorial.missLines[tutorial.missPtr++ % tutorial.missLines.length], 2000);
      }
      checkFail();
      if (!playing) return;
    } else break;
  }

  if (game.health < 0.35 && songTime - lastHealthBubble > 10) {
    lastHealthBubble = songTime;
    showBubble(NPC_NAME + '：' + npcLine('health_low', 8));
  }

  if (songTime > 0 && songTime - lastDiffUpdate > 1) {
    lastDiffUpdate = songTime;
    const totalJ = game.stat.Perfect + game.stat.Good + game.stat.Miss;
    const perfectRate = totalJ > 0 ? game.stat.Perfect / totalJ : 0;
    // 自适应难度按当前少女性格走 adjustChart 分支（strict/gentle/rival/melancholy），不再硬编码 strict
    currentDifficulty = adjustChart(game.combo, songTime - lastMissTime <= 10 ? missCount : 0, perfectRate,
      (GIRLS[currentGirl] && GIRLS[currentGirl].personality) || 'strict');
  }

  // 教学关：血量锁定（永不失败），且 NPC 不动手只动口
  if (tutorial) {
    game.health = Math.max(game.health, 0.6);
  } else if (songTime > 0 && songTime - lastBrainTick > 0.3) {
    // NPC 决策：每 ~0.3s 问一次"要不要插话/动手"
    lastBrainTick = songTime;
    const intent = brain.tick({ songTime, health: game.health, combo: game.combo });
    if (intent) applyIntent(intent, songTime);
  }

  if (tutorial) updateTutorialGuide(songTime);

  // 已载入自制/隐藏谱但本局打随机谱（opts.random）时，不能按 customChart 的时长提前收尾
  const runCustom = customChart && (runTrack === 'custom' || runTrack === 'hidden');
  const endAt = (tutorial ? tutorial.duration : runCustom ? Math.min(customChart.duration, 60) : SONG_SECONDS) + 1;
  if (songTime > endAt) { finishSong(); return; }

  renderFrame(songTime, { dim: dimming, flip: flipping });
  floats.tick();
  requestAnimationFrame((t) => loop(t, token));
}

// ---------- 渲染分发 ----------
function renderFrame(songTime, extra = {}) {
  if (renderMode === '3d' && stage3d && stage3d.ok) {
    stage3d.render({
      songTime,
      approachMod,
      paused,
      hitFlash,
      hitFlashColor: parseInt(String(hitFlashColor).replace('#', ''), 16),
      beatSec: 60 / chartBpm,
      dim: extra.dim,
      flip: extra.flip,
      glance: extra.glance,
    });
    updateHud();
  } else {
    draw2d(songTime);
  }
}

/**
 * combo 里程碑（50/100/200）全屏闪。
 * 样式全部由 CSS 负责：`ui/motion.css` 的 `body.is-flare`（color-mix(--c-amber-300 8%)
 * 一次性 240ms，就绪惰性）。这里只做 **class 开关**：
 *   · 不再自建 overlay / cssText / keyframes <style>（规范 §2.1：样式归 CSS 管）；
 *   · 双 rAF 确保"移除"发生在下一帧之后，连续里程碑也能重新触发过渡。
 * 里程碑数字本身仍通过对话气泡与角色动作传达（下面两行保留）。
 */
function triggerComboFlare(n) {
  document.body.classList.add('is-flare');
  requestAnimationFrame(() => requestAnimationFrame(() => document.body.classList.remove('is-flare')));
  // 专属台词 + 角色动作：用现有事件名（praise 在两套角色 react 与 npc_engine 台词池均有兜底，不崩）
  ui.say(NPC_NAME + '：' + npcLine('praise', n), 2600);
  if (stage3d && stage3d.ok) stage3d.react('praise');
}

function updateHud() {
  // 标签在 HTML 里，这里只写数值（之前写成 'Combo 2' 会渲染成 "Combo Combo 2"）
  elCombo.textContent = String(game.combo);
  elScore.textContent = String(game.score);
  // 血量（0~1）以百分比显示，0 位小数（0.83 → 83%）
  elHealth.textContent = Math.round(game.health * 100) + '%';
  // 新版 UI：血量发丝条（#hp-fill 宽度）+ --hp 变量（供 CSS 做低血呼吸），不改 game.health 语义
  const hp01 = Math.max(0, Math.min(1, game.health));
  const hpFillEl = document.getElementById('hp-fill');
  if (hpFillEl) hpFillEl.style.width = (hp01 * 100).toFixed(1) + '%';
  document.documentElement.style.setProperty('--hp', hp01.toFixed(3));
  elRel.textContent = String(Math.round(brain.state.favor));
  if (game.combo !== lastCombo) {
    lastCombo = game.combo;
    // class 驱动（不再写内联色值）；具体颜色见 ui/hud.css 的 .is-hot / .is-warm
    elCombo.classList.toggle('is-hot', game.combo >= 50);
    elCombo.classList.toggle('is-warm', game.combo >= 20 && game.combo < 50);
    // 连击上涨时弹一下（§5.4 的 1.06 回弹由 ui/hud.css 的 .is-pop 关键帧实现，这里只给触发源）
    if (game.combo > 0) {
      elCombo.classList.remove('is-pop');
      void elCombo.offsetWidth;   // 强制重排，保证连续连击能重启动画
      elCombo.classList.add('is-pop');
    }
    // 连击归零后清空阈值集合，下一段连击可重新触发；集合保证同一阈值只闪一次
    if (game.combo === 0) comboFlareFired.clear();
    for (const th of COMBO_FLARE_THRESHOLDS) {
      if (game.combo >= th && !comboFlareFired.has(th)) {
        comboFlareFired.add(th);
        triggerComboFlare(th);
      }
    }
  }
}

// ---------- 2D 兼容渲染 ----------
function draw2d(nowSec) {
  const w = canvas2dEl.width, h = canvas2dEl.height;
  const laneW = w / LANE_COUNT;
  const hitY = h - h * 0.22;
  const mobileGuide = tutorial?.mode === 'mobile';

  ctx2d.fillStyle = '#0f1020'; ctx2d.fillRect(0, 0, w, h);
  for (let i = 0; i <= LANE_COUNT; i++) {
    ctx2d.strokeStyle = '#333a55'; ctx2d.beginPath();
    ctx2d.moveTo(i * laneW, 0); ctx2d.lineTo(i * laneW, h); ctx2d.stroke();
  }
  // 判定带半高 = 判定窗(ms)/1000 × 下落速度 → 与 noteWindowMs 同源，看着在带里就是真能判到
  const bandHalfPx = Math.max(6, (judgeWindow / 1000) * 160 * approachMod * (mods.speedMul || 1));
  ctx2d.fillStyle = 'rgba(91,108,255,0.16)';
  ctx2d.fillRect(0, hitY - bandHalfPx, w, bandHalfPx * 2);
  ctx2d.fillStyle = '#5b6cff';
  ctx2d.fillRect(0, hitY - 3, w, 6);
  // 每轨有效判定宽度（与命中胶囊共用 laneRadius）
  ctx2d.fillStyle = 'rgba(91,108,255,0.10)';
  for (let i = 0; i < LANE_COUNT; i++) {
    const cw = laneW * JUDGE_FEEL.laneRadius;
    ctx2d.fillRect(i * laneW + (laneW - cw) / 2, hitY - bandHalfPx, cw, bandHalfPx * 2);
  }
  if (hitFlash > 0) {
    const fw = hitFlashLane >= 0 ? laneW : w;
    const fx = hitFlashLane >= 0 ? hitFlashLane * laneW : 0;
    ctx2d.globalAlpha = hitFlash * 0.8;
    ctx2d.fillStyle = hitFlashColor;
    ctx2d.fillRect(fx, hitY - 7, fw, 14);
    ctx2d.globalAlpha = 1;
  }

  const beatSec = 60 / chartBpm;
  for (let half = Math.max(0, Math.floor(nowSec / beatSec * 2) - 1); ; half++) {
    const t = half * beatSec / 2;
    if (t - nowSec > APPROACH_SECONDS + 0.1) break;
    const by = hitY - (t - nowSec) * 160;
    if (by < 0) break;
    const isBeat = half % 2 === 0;
    ctx2d.strokeStyle = isBeat ? 'rgba(91,108,255,0.30)' : 'rgba(91,108,255,0.10)';
    ctx2d.lineWidth = isBeat ? 2 : 1;
    ctx2d.beginPath(); ctx2d.moveTo(0, by); ctx2d.lineTo(w, by); ctx2d.stroke();
  }

  ctx2d.textAlign = 'center';
  if (!mobileGuide) {
    ctx2d.fillStyle = '#9aa3c0'; ctx2d.font = '14px monospace';
    for (let i = 0; i < LANE_COUNT; i++) ctx2d.fillText(LANE_KEYS[i], i * laneW + laneW / 2, h - 14);
  }

  notes.forEach((n) => {
    if (n.judged) return;
    const x = n.lane * laneW + laneW / 2;
    if (n.holding) {
      const remainSec = Math.max(0, (n.time + (n.duration || 0)) - nowSec);
      // 长条身体与音符头同速（160*approachMod px/s），否则变速/变密度时头尾错位
      const topY = hitY - remainSec * 160 * approachMod;
      ctx2d.fillStyle = '#ffd166';
      ctx2d.fillRect(x - laneW / 4, topY, laneW / 2, Math.max(0, hitY - topY));
      return;
    }
    const progress = (nowSec - n.time) / APPROACH_SECONDS + 1;
    if (progress < 0 || progress > 1.15) return;
    const y = hitY - (1 - progress) * APPROACH_SECONDS * 160 * approachMod;
    const base = n.type === 'hold' ? '#ffd166' : n.type === 'slide' ? '#ef476f' : '#06d6a0';
    // UI2 音符皮肤：有素材则贴正方形皮肤，否则回退原圆形+描边
    const skinSlot = NOTE_SLOT[n.type] || 'note_amber';
    const skin = ui2Has(skinSlot) ? getImage(skinSlot) : null;
    if (skin) {
      const size = laneW / 2;
      ctx2d.drawImage(skin, x - size / 2, y - size / 2, size, size);
    } else {
      ctx2d.fillStyle = base;
      ctx2d.beginPath(); ctx2d.arc(x, y, laneW / 4, 0, Math.PI * 2); ctx2d.fill();
      ctx2d.strokeStyle = 'rgba(255,255,255,0.85)'; ctx2d.lineWidth = 2; ctx2d.stroke();
    }
    if (n.type === 'slide') {
      ctx2d.fillStyle = '#fff'; ctx2d.font = 'bold 13px monospace';
      const d = String(n.direction || 'any');
      ctx2d.fillText(d[0].toUpperCase(), x, y + 4);
    }
  });

  const now = performance.now();
  floatTexts2d = floatTexts2d.filter((f) => now - f.t < 650);
  floatTexts2d.forEach((f) => {
    const age = (now - f.t) / 650;
    const cx = f.lane * laneW + laneW / 2;
    const cy = hitY - 40 - age * 40;
    ctx2d.globalAlpha = 1 - age;
    // UI2 素材：判定字图片（缺素材自动回退到原 fillText）
    const skin = JUDGE_SLOT[f.text];
    const img = skin && ui2Has(skin) ? getImage(skin) : null;
    if (img) {
      const dh = 40, dw = dh * (img.naturalWidth / img.naturalHeight);
      ctx2d.drawImage(img, cx - dw / 2, cy - dh / 2, dw, dh);
    } else {
      ctx2d.fillStyle = f.color; ctx2d.font = 'bold 20px monospace'; ctx2d.textAlign = 'center';
      ctx2d.fillText(f.text, cx, cy);
    }
    ctx2d.globalAlpha = 1;
  });

  if (mods.dimUntil > nowSec) {
    ctx2d.fillStyle = 'rgba(0,0,0,0.55)'; ctx2d.fillRect(0, 0, w, h);
  }
  if (nowSec < 0) {
    ctx2d.fillStyle = 'rgba(15,16,32,0.55)'; ctx2d.fillRect(0, 0, w, h);
    ctx2d.fillStyle = '#fff'; ctx2d.font = 'bold 40px monospace'; ctx2d.textAlign = 'center';
    ctx2d.fillText('READY ' + (-nowSec).toFixed(1), w / 2, h / 2 - 10);
  }
  if (paused) {
    ctx2d.fillStyle = 'rgba(8,9,20,0.72)'; ctx2d.fillRect(0, 0, w, h);
    ctx2d.fillStyle = '#ffd166'; ctx2d.font = 'bold 34px monospace'; ctx2d.textAlign = 'center';
    ctx2d.fillText('PAUSED', w / 2, h / 2 - 6);
  }

  ctx2d.fillStyle = '#8b93b8'; ctx2d.font = '11px monospace'; ctx2d.textAlign = 'left';
  ctx2d.fillText('难度 ' + currentDifficulty.density_multiplier.toFixed(2) + 'x', 10, 16);
  if (nowSec >= 0) {
    const pos = new BeatGrid(chartBpm, 0, 4).locate(nowSec);
    ctx2d.fillText('小节 ' + (pos.bar + 1) + ' : 拍 ' + (Math.floor(pos.beatInBar) + 1), 10, 32);
  }
  updateHud();
}

// ---------- 结算 ----------
function finishSong(failed = false) {
  playing = false;
  paused = false;
  document.body.classList.remove('is-playing');   // 恢复底栏按键提示（ui/hud.css）
  hideTutorialPointer();
  if (finishTimer) { clearTimeout(finishTimer); finishTimer = null; }
  if (clock) clock.stop();
  if (musicSource) { try { musicSource.stop(); } catch (e) {} musicSource = null; }
  for (const k in heldLanes) releaseHold(Number(k), audioCtx.currentTime - songStart);
  if (bgm) bgm.start();   // 回到菜单，BGM 淡回

  // —— 教学关专属结算：不算输，直接解锁正式局 ——
  if (tutorial) {
    const acc = game.getAccuracy();
    brain.onSessionEnd({ acc, maxCombo: game.maxCombo, clear: true, miss: game.stat.Miss });
    brain.store.set(tutorial.mode === 'mobile' ? 'mobile_tutorial_done' : 'tutorial_done', true);
    pushScore({ ts: Date.now(), acc: Math.round(acc), maxCombo: game.maxCombo, clear: true, tutorial: true });
    syncRelationship();
    syncGallery(true);   // 图鉴：教程完成也可能解锁（累计局数/评级）
    if (stage3d && stage3d.ok) { stage3d.react('clear'); stage3d.syncMood(brain.state); }
    const tutorialMode = tutorial.mode;
    const mobileResult = tutorialMode === 'mobile';
    const tutorialFinishLine = mobileResult
      ? '她把自己的徽章在你眼前晃了晃：「手势都记住了？跟着节拍继续探索吧。」'
      : '她把自己的徽章在你眼前晃了晃：「规矩记住了？那就开始正式对局吧。」';
    elOverlayTitle.textContent = (mobileResult ? '手机教程完成 · 准确率 ' : '第一关 · 教程完成 · 准确率 ') + acc.toFixed(1) + '%';
    elOverlayText.textContent =
      'Perfect ' + game.stat.Perfect + ' · Good ' + game.stat.Good + ' · Miss ' + game.stat.Miss +
      ' · 最大连击 ' + game.maxCombo +
      '\n' + tutorialFinishLine +
      (mobileResult ? '\n（好感 +' + 2 + ' · 手机手势教程已完成）' : '\n（好感 +' + 2 + ' · 正式关卡已解锁，按 Space 开始）');
    elStart.textContent = '开始一局（随机谱）';
    // 新版结算页（教程局）：主体换成"教程完成"，不改上面已写入的 #overlay-title/#overlay-text
    {
      const shell = uiShell();
      if (shell && shell.showResults) {
        shell.showResults({
          failed: false, acc, grade: 'TUTORIAL',
          stat: { ...game.stat }, maxCombo: game.maxCombo, score: game.score, gap: 0,
          branch: 'tutorial', branchName: mobileResult ? '手机手势教程完成' : '第一关 · 教程完成',
          text: tutorialFinishLine,
          tutorialMode,
          delta: { dTrust: 0, dFavor: 2, dTension: 0 },
          now: { trust: brain.state.trust, favor: brain.state.favor, tension: brain.state.tension },
          tutorial: true, isNewBest: false,
          onRetry: () => startGame({ skipTutorial: true }),
          onQuit: () => quitRun(),
          onOpenPanel: (tab) => openPanelTab(tab),
        });
      }
    }
    elOverlay.style.display = 'flex';
    ui.refreshNpc();
    ui.refreshScores();
    floats.clear();
    tutorial = null;
    return;
  }

  const acc = game.getAccuracy();
  const result = brain.onSessionEnd({ acc, maxCombo: game.maxCombo, clear: !failed, miss: game.stat.Miss });
  // 新纪录判定：只和同一首曲目的历史最好比（只用于 UI 展示，不影响任何玩法数值）
  const prevBestAcc = getScores()
    .filter((s) => s && s.clear && scoreTrack(s) === runTrack)
    .reduce((m, s) => Math.max(m, s.acc || 0), 0);
  const isNewBest = !failed && acc > prevBestAcc + 0.05;
  pushScore({ ts: Date.now(), acc: Math.round(acc), maxCombo: game.maxCombo, clear: !failed });
  syncRelationship();
  syncGallery(true);   // 图鉴：按本次成绩/关系值结算新藏品

  if (stage3d && stage3d.ok) { stage3d.react(failed ? 'fail' : 'clear'); stage3d.syncMood(brain.state); }
  const branch = failed ? 'fail' : result.branch;
  const text = {
    fail: '律析放下节拍器，没说话，只是把谱面又往前翻了一页：「……再来一次。」',
    trust: '律析坐下，指尖停在最后一曲：「我从前是职业指挥家……耳朵受伤后，再也听不到完整的声音。但遇到你，我第一次觉得——把节拍交给你，也不错。」',
    rival: '律析把最难的那首甩到你面前：「连一个音都驾驭不了的家伙，凭什么碰我的音乐。」你一路失败，她却在最后轻轻补了句：「……还真拼啊。」',
    neutral: '律析敲了敲桌面：「手感还行，也就这样。」她丢来一枚旧节拍器徽章：「等你哪天真正听懂这节拍器里的歌，再来找我。」',
  }[branch];

  const grade = failed ? 'FAIL' : acc >= 95 ? 'S' : acc >= 85 ? 'A' : acc >= 70 ? 'B' : 'C';
  const logStr = game.log;
  const gradeStr = logStr ? '评级 ' + grade + '（' + logStr + '）' : '评级 ' + grade;
  const gap = game.maxPossibleScore > 0 ? Math.max(0, game.maxPossibleScore - game.score) : 0;
  const d = result.delta;
  const sign = (v) => (v > 0 ? '+' : '') + v;
  const branchName = { fail: '挑战失败', trust: '信任线', rival: '对立线', neutral: '中立线' }[branch];

  elOverlayTitle.textContent = branchName + ' · 准确率 ' + acc.toFixed(1) + '%';
  elOverlayText.textContent =
    gradeStr + '  |  Perfect ' + game.stat.Perfect + ' · Good ' + game.stat.Good + ' · Miss ' + game.stat.Miss +
    ' · 最大连击 ' + game.maxCombo + ' · 得分 ' + game.score +
    '\n距理论满分还差 ' + gap + ' 分' +
    '\n信任 ' + sign(d.dTrust) + ' / 好感 ' + sign(d.dFavor) + ' / 张力 ' + sign(d.dTension) +
    '（现 ' + Math.round(result.now.trust) + ' / ' + Math.round(result.now.favor) + ' / ' + Math.round(result.now.tension) + '）' +
    '\n' + text;
  elOverlay.style.display = 'flex';
  // 新版结算页：把已算好的数据交给 UI 层（#overlay-title/#overlay-text 上面已按原样写入）
  {
    const shell = uiShell();
    if (shell && shell.showResults) {
      shell.showResults({
        failed, acc, grade,
        stat: { ...game.stat },
        maxCombo: game.maxCombo, score: game.score, gap,
        branch, branchName, text,
        delta: { dTrust: d.dTrust, dFavor: d.dFavor, dTension: d.dTension },
        now: { trust: result.now.trust, favor: result.now.favor, tension: result.now.tension },
        tutorial: false,
        isNewBest,
        onRetry: ((tr) => () => startGame({ random: tr === 'random' }))(runTrack),
        onQuit: () => quitRun(),
        onOpenPanel: (tab) => openPanelTab(tab),
      });
    }
  }
  ui.refreshNpc();
  ui.refreshScores();
  floats.clear();
}

// ---------- 诊断出口 ----------
window.__bn = {
  snapshot: () => ({
    playing, paused,
    songTime: audioCtx ? +(audioCtx.currentTime - songStart).toFixed(3) : null,
    judgedIndex, noteCount: notes.length, chartBpm, judgeWindow, approachMod,
    renderMode, has3d: !!(stage3d && stage3d.ok),
    combo: game.combo, score: game.score, health: +game.health.toFixed(3),
    stat: { ...game.stat },
    // 仅诊断用：最近 24 条判定，含谱面时间(time)与命中时刻(hitAt)；只读映射，不改判定。
    recentJudges: recentJudges.map((r) => ({ lane: r.lane, type: r.type, time: r.time, grade: r.grade, hitAt: r.hitAt, deltaMs: r.deltaMs, auto: r.auto })),
    npc: {
      trust: brain.state.trust, favor: brain.state.favor, tension: brain.state.tension,
      audit: brain.audit.length, lastAudit: brain.audit[brain.audit.length - 1] || null,
      flags: { ...brain.mem.flags }, sessions: brain.mem.sessions.length,
      llm: !!brain.llm,
      plan: brain.plan ? brain.plan.map(p => ({ at: p.at, action: p.action, done: p.done })) : null,
      llmStats: { ...brain.llmStats },
    },
    mods: { ...mods },
    chartAdjustment: lastChartAdjustment,   // 契约1：低好感选谱调整指令
    user: Auth.currentUser(),
  }),
  brain: () => brain,
  /**
   * 舞台背景诊断口（task-17）。
   *   __bn.backdrop()          → 当前背景 + 全部可选 id + 这一局用过的上下文（不改状态）
   *   __bn.backdrop('memory')  → 手动切到该预设；未知 id 返回 ok:false 且不抛错
   * 背景层不存在（2D 模式 / 3D 初始化失败）时返回 ok:false + reason，不抛错。
   */
  backdrop: (id) => {
    const st = (stage3d && stage3d.ok) ? stage3d : null;
    if (!st) return { ok: false, reason: renderMode === '2d' ? 'render_mode_2d' : 'no_stage', renderMode };
    try {
      if (id === undefined) {
        const fl = typeof st.listFloaters === 'function' ? st.listFloaters() : null;
        return {
          ok: true,
          id: typeof st.getBackdrop === 'function' ? st.getBackdrop() : null,
          list: typeof st.listBackdrops === 'function' ? st.listBackdrops() : [],
          ctx: lastBackdropCtx,                       // 这一局选片时用的 {bpm,hidden,tutorial,girlId,seed}
          floaters: Array.isArray(fl) ? fl.length : null,
          floaterList: Array.isArray(fl) ? fl : null, // 明细（id / 位置 / 透明度 / texture=art|procedural）
          info: typeof st.backdropInfo === 'function' ? st.backdropInfo() : null,
        };
      }
      if (id === 'debug') {
        // __bn.backdrop('debug') 不能切背景（'debug' 不是预设 id），所以单独走这里：
        // 传对象给 debugBackdrop 做亮度归因。用法见 __bn.backdropDebug()
        return { ok: false, reason: 'use __bn.backdropDebug({fogEnabled,bgZ,restore})' };
      }
      const changed = typeof st.setBackdrop === 'function' ? st.setBackdrop(String(id)) : false;
      return {
        ok: !!changed,
        id: typeof st.getBackdrop === 'function' ? st.getBackdrop() : null,
        list: typeof st.listBackdrops === 'function' ? st.listBackdrops() : [],
        reason: changed ? undefined : ('unknown_backdrop:' + String(id)),
      };
    } catch (e) {
      return { ok: false, reason: 'exception:' + String((e && e.message) || e) };
    }
  },
  /**
   * 背景亮度归因诊断口（2026-11-18 V12 排查用）：
   *   __bn.backdropDebug({ fogEnabled:false })  → 临时关雾（测"雾是不是吃了背景板"）
   *   __bn.backdropDebug({ bgZ:-22 })           → 把背景板挪近（测"距离/雾距"假说）
   *   __bn.backdropDebug({ restore:true })      → 恢复默认
   * 纯诊断，不改判定/时序；不传参就只回读当前调试状态。
   */
  backdropDebug: (opt) => {
    const st = (stage3d && stage3d.ok) ? stage3d : null;
    if (!st || typeof st.debugBackdrop !== 'function') return { ok: false, reason: 'no_backdrop_layer' };
    try {
      const r = st.debugBackdrop(opt || {});
      return (r && r.error) ? { ok: false, reason: r.error } : { ok: true, ...r };
    } catch (e) {
      return { ok: false, reason: String((e && e.message) || e) };
    }
  },
  // 供自动化"机器人打谱"读取谱面（也方便后续谱面编辑器复用）
  chart: () => notes.map((n) => ({ t: n.time, lane: n.lane, type: n.type, dir: n.direction || null, dur: n.duration || 0, judged: !!n.judged })),
  // 精确输入口：供页内机器人打谱（避免 CDP 往返把时间吃光）
  now: () => (audioCtx ? audioCtx.currentTime - songStart : 0),
  press: (lane) => { if (audioCtx) handleLanePress(lane, audioCtx.currentTime); },
  slide: (dir) => { if (audioCtx) handleSlide(dir, audioCtx.currentTime); },
  // 触屏滑动等价口（带起始轨道），供自动化验证 Flick/Slide 方向判定
  swipe: (dir, lane) => { if (audioCtx) handleSlide(dir, audioCtx.currentTime, lane); },
  release: (lane) => { if (audioCtx && heldLanes[lane]) releaseHold(lane, corrected(audioCtx.currentTime) - songStart); },
  start: () => startGame(),
  /** 选曲页难度档诊断口：0=EASY / 1=NORMAL / 2=HARD / 3=EXPERT。
   *  只影响两件真实的事（生成期密度缩放 / HARD·EXPERT 收紧判定窗），不改自适应难度。 */
  difficulty: (i) => {
    if (Number.isInteger(i) && i >= 0 && i <= 3) pendingDiffIndex = i;
    return { index: pendingDiffIndex, ...diffTuning() };
  },
  /** 立绘收集体系诊断口 */
  gallery: () => { openGallery(); return true; },
  galleryState: () => galleryState(),
  galleryProgress: () => (galleryMod ? galleryMod.default.progress() : null),
  gallerySync: () => syncGallery(false),
  mode: (m) => setRenderMode(m),
  say: (t) => ui.say(t, 4000),
  // combo 里程碑诊断口：手动触发一次全屏闪，供验收（不写入正常游戏流程）
  comboFlare: (n) => { triggerComboFlare(n); return true; },
  // 3D 模型调试口：加载/卸载角色模型，供自动化验收
  model: (girlId, bpm) => applyGirlModel(girlId, bpm),
  /** 舞台角色动画诊断：clips 列表与正在播放的动作 */
  charAnim: () => (stage3d && typeof stage3d.getCharAnimInfo === 'function'
    ? stage3d.getCharAnimInfo()
    : null),
  /** 手动切舞台角色动作（0 = 第一条 clip，通常是跳舞/待机） */
  playCharClip: (which) => (stage3d && typeof stage3d.playCharClip === 'function'
    ? stage3d.playCharClip(which, false)
    : false),
  /** 侧栏收缩 */
  togglePanel: () => ui.togglePanel(),
  isPanelCollapsed: () => ui.isPanelCollapsed(),
  modelUrl: () => loadedModelUrl,
  girls: () => Object.keys(GIRL_MODEL),
  // 开场演出：重看（force=true）；不返回 Promise，避免自动化等待被卡住
  opening: (force) => { playOpening({ force: !!force }).catch(() => {}); return true; },
  // 探索模式：进入（自动化验收用）
  adventure: () => { enterAdventure().catch(() => {}); return true; },
  advState: () => (adventure && adventure.state ? adventure.state() : null),
  chartEditor: () => { toggleChartEditor(); return true; },
};

// ---------- 谱面编辑器（E 键切换）----------
let editorPanel = null;
let editorNotes = [];
let editorBpm = BPM;
let editorOffsetMs = 0;
let editorType = 'tap';
let editorDir = 'right';
const EDITOR_TYPES = ['tap', 'hold', 'slide', 'flick'];
const EDITOR_SLOTS = 32;   // 16 拍 = 32 个半拍格
// 音符类型 → 中文标签（只放文案，颜色一律交给 ui/editor.css 的 [data-type] 规则）
const EDITOR_TYPE_LABEL = { tap: 'TAP', hold: 'HOLD', slide: 'SLIDE', flick: 'FLICK' };

function toggleChartEditor() {
  if (editorPanel) { editorPanel.remove(); editorPanel = null; return; }
  editorPanel = document.createElement('div');
  editorPanel.id = 'bn-chart-editor';
  editorPanel.className = 'e-chart-editor';      // 样式见 ui/editor.css（JS 不再写任何颜色）
  editorPanel.innerHTML =
    '<div class="e-chart-editor__head">' +
      '<b class="e-chart-editor__title">谱面编辑器 · 4 轨 / 16 拍</b>' +
      '<span class="e-chart-editor__hint">E 关闭 · 点格放置/删除（游戏中请先暂停）</span>' +
    '</div>' +
    '<div class="e-chart-editor__tools">' +
      '<label class="e-field">BPM <input id="bn-ed-bpm" class="e-input" type="number" min="40" max="400" value="' + editorBpm + '" /></label>' +
      '<label class="e-field">偏移ms <input id="bn-ed-off" class="e-input e-input--wide" type="number" value="' + editorOffsetMs + '" /></label>' +
      '<span id="bn-ed-types" class="e-types" role="group" aria-label="音符类型"></span>' +
      '<label class="e-field">方向 <select id="bn-ed-dir" class="e-select"><option>right</option><option>left</option><option>up</option><option>down</option><option>any</option></select></label>' +
      '<button id="bn-ed-play" class="e-btn" type="button">试玩</button>' +
      '<button id="bn-ed-export" class="e-btn" type="button">导出JSON</button>' +
      '<button id="bn-ed-clear" class="e-btn" type="button">清空</button>' +
    '</div>' +
    '<div id="bn-ed-grid" class="e-grid" role="grid" aria-label="谱面网格：4 轨 × 32 半拍"></div>' +
    '<textarea id="bn-ed-json" class="e-json" placeholder="导入：把标准谱面 JSON 粘贴到这里，再点「导入试玩」；导出后 JSON 也会显示在这里"></textarea>' +
    '<div class="e-foot"><button id="bn-ed-import" class="e-btn" type="button">导入试玩</button><span id="bn-ed-msg" class="e-msg" role="status" aria-live="polite"></span></div>';
  document.body.appendChild(editorPanel);

  const typesEl = editorPanel.querySelector('#bn-ed-types');
  EDITOR_TYPES.forEach((t) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'e-type';
    b.textContent = EDITOR_TYPE_LABEL[t] || t;
    b.dataset.type = t;
    b.setAttribute('aria-pressed', t === editorType ? 'true' : 'false');
    b.addEventListener('click', () => { editorType = t; syncEditorTypeButtons(); });
    typesEl.appendChild(b);
  });

  const bpmEl = editorPanel.querySelector('#bn-ed-bpm');
  const offEl = editorPanel.querySelector('#bn-ed-off');
  const dirEl = editorPanel.querySelector('#bn-ed-dir');
  bpmEl.addEventListener('change', () => { editorBpm = Math.max(40, Math.min(400, +bpmEl.value || BPM)); bpmEl.value = editorBpm; renderEditorGrid(); });
  offEl.addEventListener('change', () => { editorOffsetMs = +offEl.value || 0; renderEditorGrid(); });
  dirEl.addEventListener('change', () => { editorDir = dirEl.value; });
  editorPanel.querySelector('#bn-ed-clear').addEventListener('click', () => { editorNotes = []; renderEditorGrid(); editorPanel.querySelector('#bn-ed-msg').textContent = '已清空'; });
  editorPanel.querySelector('#bn-ed-export').addEventListener('click', exportEditorChart);
  editorPanel.querySelector('#bn-ed-import').addEventListener('click', importEditorChart);
  editorPanel.querySelector('#bn-ed-play').addEventListener('click', playEditorChart);
  renderEditorGrid();
}

/** 类型按钮选中态：只切 aria-pressed，颜色由 CSS 的 [data-type][aria-pressed] 决定 */
function syncEditorTypeButtons() {
  if (!editorPanel) return;
  editorPanel.querySelectorAll('#bn-ed-types .e-type').forEach((x) => {
    x.setAttribute('aria-pressed', x.dataset.type === editorType ? 'true' : 'false');
  });
}

function editorSlotTime(slot) { return +(editorOffsetMs / 1000 + slot * (30 / editorBpm)).toFixed(3); }

function renderEditorGrid() {
  if (!editorPanel) return;
  const grid = editorPanel.querySelector('#bn-ed-grid');
  grid.innerHTML = '';
  for (let lane = 0; lane < LANE_COUNT; lane++) {
    for (let slot = 0; slot < EDITOR_SLOTS; slot++) {
      const cell = document.createElement('div');
      cell.className = 'e-cell';
      cell.dataset.lane = String(lane);
      cell.dataset.slot = String(slot);
      const n = editorNotes.find((x) => x.lane === lane && x.slot === slot);
      if (n) {
        cell.textContent = n.type[0].toUpperCase();
        // 上色靠 [data-type] → ui/editor.css；JS 零 style 写入
        cell.dataset.type = n.type;
        cell.title = n.type;
      }
      cell.addEventListener('click', () => {
        const idx = editorNotes.findIndex((x) => x.lane === lane && x.slot === slot);
        if (idx >= 0) editorNotes.splice(idx, 1);
        else {
          const note = { id: editorNotes.length, type: editorType, time: editorSlotTime(slot), lane, slot };
          if (editorType === 'hold') note.duration = +(60 / editorBpm).toFixed(3);
          if (editorType === 'slide' || editorType === 'flick') note.direction = editorDir;
          editorNotes.push(note);
        }
        renderEditorGrid();
      });
      grid.appendChild(cell);
    }
  }
}

function exportEditorChart() {
  const std = normalizeChart(editorNotes, { title: 'Elexplorer 自制谱', artist: 'Editor', difficulty: 'Custom', bpm: editorBpm, offset: editorOffsetMs / 1000 });
  const text = JSON.stringify(std, null, 2);
  editorPanel.querySelector('#bn-ed-json').value = text;
  const blob = new Blob([text], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = 'chart.json'; a.click();
  URL.revokeObjectURL(url);
  editorPanel.querySelector('#bn-ed-msg').textContent = '已导出 ' + std.notes.length + ' 个音符';
}

function importEditorChart() {
  try {
    const text = editorPanel.querySelector('#bn-ed-json').value.trim();
    if (!text) { editorPanel.querySelector('#bn-ed-msg').textContent = '请先粘贴 JSON'; return; }
    const data = JSON.parse(text);
    const arr = Array.isArray(data) ? data : (data.notes || []);
    editorBpm = +(data.bpm || editorBpm) || BPM;
    editorOffsetMs = Math.round(+(data.offset || 0) * 1000);
    editorNotes = arr.map((n, i) => {
      const note = { id: i, type: n.type || 'tap', time: +(n.time || 0), lane: Math.max(0, Math.min(3, n.lane | 0)) };
      if (n.duration) note.duration = n.duration;
      if (n.direction) note.direction = n.direction;
      note.slot = Math.round((note.time - editorOffsetMs / 1000) / (30 / editorBpm));
      return note;
    });
    editorPanel.querySelector('#bn-ed-bpm').value = editorBpm;
    editorPanel.querySelector('#bn-ed-off').value = editorOffsetMs;
    renderEditorGrid();
    editorPanel.querySelector('#bn-ed-msg').textContent = '已导入 ' + editorNotes.length + ' 个音符，点「试玩」开始';
  } catch (err) {
    editorPanel.querySelector('#bn-ed-msg').textContent = '导入失败：' + err.message;
  }
}

function playEditorChart() {
  if (!editorNotes.length) { editorPanel.querySelector('#bn-ed-msg').textContent = '谱面为空，先放几个音符'; return; }
  const std = normalizeChart(editorNotes, { title: 'Elexplorer 自制谱', bpm: editorBpm, offset: editorOffsetMs / 1000 });
  customChart = {
    notes: std.notes,
    duration: (std.notes[std.notes.length - 1]?.time || 30) + 2,
    bpm: std.bpm, audioBuffer: null,
  };
  elStart.textContent = '开始一局（自制谱 ' + std.notes.length + ' 音符）';
  editorPanel.remove(); editorPanel = null;   // 收起面板，避免遮挡判定区
  startGame();
}

// E 键切换编辑器（独立监听：不依赖 audioCtx；避开输入框，避免打断打字；ui.js 未占用 E）
// 集成守卫：探索模式下 E 是交互/道具键，绝不能被音游的谱面编辑器抢走。
document.addEventListener('keydown', (e) => {
  if (e.repeat || e.ctrlKey || e.altKey || e.metaKey) return;
  if (adventure) return;   // 探索模式活跃 → 让 adventure 自己处理 E，不打开编辑器
  if (!e.key || e.key.toLowerCase() !== 'e') return;
  const t = e.target;
  if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
  e.preventDefault();
  toggleChartEditor();
});

// ---------- 新版 UI 外壳挂接（UI 重做 v4） ----------
// 只做"接线"：ui/shell.js 提供 window.__ui（启动/标题/选曲/暂停/结算），
// 这里把玩法侧的既有入口（startGame / finishSong / enterAdventure / 设置项）接上去。
// 原则：任何一处 shell 缺失都必须能降级回旧行为，绝不让 UI 缺失导致玩法不可用。
function uiShell() {
  return (typeof window !== 'undefined' && window.__ui) || null;
}

/** 当前账号的展示态（失败一律返回 null，UI 会显示"未登录"） */
function accountView() {
  try {
    const u = Auth.currentUser();
    if (!u) return null;
    return { name: u.name || u.username || u.id || '游客', guest: !!u.guest };
  } catch (e) { return null; }
}

/** 打开调音台指定分页（必要时展开面板） */
function openPanelTab(tab) {
  try {
    const btn = document.querySelector('.tab[data-tab="' + tab + '"]');
    if (btn) btn.click();
    if (ui && ui.isPanelCollapsed && ui.isPanelCollapsed()) ui.togglePanel();
  } catch (e) { /* 忽略 */ }
}

/** 曲目列表：由既有谱面来源装配（不新增玩法，仅用于选曲页展示） */
function buildTracks() {
  const scores = getScores();
  const bestOf = (id) => {
    const hit = scores
      .filter((s) => s && s.clear && scoreTrack(s) === id)
      .sort((a, b) => (b.acc || 0) - (a.acc || 0))[0];
    if (!hit) return null;
    const a = hit.acc || 0;
    return { acc: a, grade: a >= 95 ? 'S' : a >= 85 ? 'A' : a >= 70 ? 'B' : 'C', combo: hit.maxCombo || 0 };
  };
  const list = [{
    id: 'random',
    title: '随机谱 · 节拍叙事',
    artist: '律析',
    bpm: BPM,
    seconds: SONG_SECONDS,
    difficulty: 'NORMAL',
    locked: false,
    best: bestOf('random'),
  }];
  if (customChart && !customChart.hidden && customChart.notes && customChart.notes.length) {
    list.push({
      id: 'custom',
      title: customChart.title || '自制 / 导入谱面',
      artist: '你',
      bpm: customChart.bpm || BPM,
      seconds: Math.round(customChart.duration || 30),
      difficulty: 'CUSTOM',
      locked: false,
      best: bestOf('custom'),
    });
  }
  const unlocked = !!(brain && brain.mem && brain.mem.flags && brain.mem.flags.hiddenUnlocked);
  list.push({
    id: 'hidden',
    title: '失声的指挥家',
    artist: '律析',
    bpm: 150,
    seconds: 36,
    difficulty: 'EXPERT',
    locked: !unlocked,
    lockHint: '信任 ≥ 60 时可以向她讨要',
    best: bestOf('hidden'),
  });
  return list;
}

/** 从选曲页开一局（隐藏曲需先解锁；其余走既有 startGame）
 *  diffIndex: 0=EASY / 1=NORMAL / 2=HARD / 3=EXPERT（缺省 NORMAL，行为与改造前一致） */
function launchTrack(id, diffIndex) {
  if (Number.isInteger(diffIndex) && diffIndex >= 0 && diffIndex <= 3) pendingDiffIndex = diffIndex;
  if (id === 'hidden') {
    const unlocked = !!(brain && brain.mem && brain.mem.flags && brain.mem.flags.hiddenUnlocked);
    if (!unlocked) { ui.say('律析：这首还没到你手里。', 2600); return; }
    loadHiddenChart();
    startGame();
    return;
  }
  startGame({ random: id === 'random' });
}

/** 结束当前对局并回到标题页（不写成绩、不算失败） */
function quitRun() {
  playing = false;
  paused = false;
  finishRemaining = 0;
  // 从暂停页退出时 audioCtx 仍是 suspend 状态，不恢复的话标题页 BGM 无声
  try { if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume(); } catch (e) { /* 忽略 */ }
  document.body.classList.remove('is-playing');
  if (finishTimer) { clearTimeout(finishTimer); finishTimer = null; }
  try { if (clock) clock.stop(); } catch (e) { /* 忽略 */ }
  if (musicSource) { try { musicSource.stop(); } catch (e) { /* 忽略 */ } musicSource = null; }
  try { for (const k in heldLanes) releaseHold(Number(k), audioCtx.currentTime - songStart); } catch (e) { /* 忽略 */ }
  hideTutorialPointer();
  floats.clear();
  const shell = uiShell();
  if (shell && shell.hideOverlay) shell.hideOverlay();
  if (shell && shell.showTitle) shell.showTitle({ account: accountView(), actions: titleActions() });
  if (bgm) { try { bgm.start(); } catch (e) { /* 忽略 */ } }
}

/** 标题页各按钮的回调（ui/shell.js 的 showTitle 接受 actions；缺省则不响应） */
function titleActions() {
  return {
    onStart: () => startGame(),
    onSelect: () => openSongSelect(),
    onAdventure: () => { enterAdventure().catch(() => {}); },
    // 「设置」「账号」不能只切分页：标题页是全屏层（z 60），调音台（z 21）在它下面，
    // 只切分页玩家看不到任何变化。所以先收起标题页露出调音台，再切到目标分页。
    onSettings: () => showDesk('settings'),
    onAccount: () => showDesk('account'),
  };
}

/** 收起标题页、露出舞台与调音台，并切到指定分页（Esc 可回到标题，见下方回标题键） */
function showDesk(tab) {
  const shell = uiShell();
  if (shell && shell.showPlay) shell.showPlay();
  openPanelTab(tab);
}

// ---------- 立绘收集体系（图鉴） ----------
// 分工：ui/gallery.js 只管展示与解锁记录，**不读玩法状态**；
// 玩法状态由这里算出后经 sync(state) 传进去（规范 §4 的分层约定）。
let galleryMod = null;

async function initGallery() {
  try {
    galleryMod = await import('./ui/gallery.js');
    galleryMod.default.init({ store: brain.store });
    syncGallery(false);
  } catch (e) {
    console.warn('[图鉴] 未就绪：', e && e.message);
  }
}

/** 探索模式里达成过的结局：内存（lastEnding）+ 持久化标记两边都收，合并后写回存档 */
function collectEndings() {
  const seen = new Set();
  try { (brain.store.get('seen_endings', []) || []).forEach((x) => seen.add(x)); } catch (e) { /* 忽略 */ }
  try {
    const f = JSON.parse(localStorage.getItem('bn_adv_flags') || '{}') || {};
    for (const k of Object.keys(f)) {
      if (!f[k]) continue;
      if (k === 'ending_keep_three') seen.add('keep_three');
      else if (k.indexOf('ending') === 0) seen.add(k.replace(/^ending_/, ''));
    }
  } catch (e) { /* 忽略 */ }
  try {
    const le = window.__adv && window.__adv.lastEnding ? window.__adv.lastEnding() : null;
    if (le && le.id) seen.add(String(le.id).replace(/^ending_/, ''));
  } catch (e) { /* 忽略 */ }
  if (seen.size) { try { brain.store.set('seen_endings', Array.from(seen)); } catch (e) { /* 忽略 */ } }
  return Array.from(seen);
}

/** 探索模式已收集物品总数（独立存档键，读不到一律按 0） */
function adventureItemCount() {
  try {
    const inv = JSON.parse(localStorage.getItem('bn_adv_inventory') || '{}') || {};
    return Object.keys(inv).reduce((n, k) => {
      const v = inv[k];
      return n + (typeof v === 'number' ? v : (v && v.count) || 1);
    }, 0);
  } catch (e) { return 0; }
}

/** 交给图鉴的玩法快照（字段含义见 ui/gallery.js 的 checkUnlock） */
function galleryState() {
  const scores = getScores() || [];
  const bestAcc = scores.reduce((m, s) => Math.max(m, s && s.acc ? s.acc : 0), 0);
  const bestGrade = bestAcc >= 95 ? 'S' : bestAcc >= 85 ? 'A' : bestAcc >= 70 ? 'B' : bestAcc > 0 ? 'C' : null;
  return {
    trust: brain && brain.state ? brain.state.trust : 0,
    favor: brain && brain.state ? brain.state.favor : 0,
    tension: brain && brain.state ? brain.state.tension : 0,
    sessions: brain && brain.mem && brain.mem.sessions ? brain.mem.sessions.length : 0,
    bestGrade,
    hiddenUnlocked: !!(brain && brain.mem && brain.mem.flags && brain.mem.flags.hiddenUnlocked),
    endings: collectEndings(),
    adventureItems: adventureItemCount(),
  };
}

/** 解锁同步：announce=true 时把"新收入图鉴"弹出来 */
function syncGallery(announce) {
  if (!galleryMod) return [];
  let newly = [];
  try { newly = galleryMod.default.sync(galleryState()) || []; } catch (e) { return []; }
  if (announce && newly.length) {
    const names = newly.slice(0, 2).map((x) => x.title).join('、');
    const more = newly.length > 2 ? ` 等 ${newly.length} 件` : '';
    ui.say('图鉴新增：' + names + more, 4200);
    if (stage3d && stage3d.ok) stage3d.react('praise');
  }
  return newly;
}

function openGallery() {
  if (!galleryMod) return;
  syncGallery(false);
  galleryMod.default.open();
}

/** 选曲页难度分段控件下方补一行中文档位说明（shell.js 由他人维护，这里只做 DOM 增补）。
 *  复用 .s-detail__meta 的既有样式（小字号/暗色）；用 MutationObserver 跟随 is-on 变化，
 *  点击/切曲/键盘导致的选中态变更都能同步。幂等：重复进入选曲页不会叠加节点或监听。 */
function annotateDiffTiers() {
  const seg = document.querySelector('#ui-root .s-seg[aria-label="难度"]');
  if (!seg) return;
  let hint = document.getElementById('bn-diff-hint');
  if (!hint) {
    hint = document.createElement('div');
    hint.id = 'bn-diff-hint';
    hint.className = 's-detail__meta';
    hint.style.marginTop = '4px';
    seg.insertAdjacentElement('afterend', hint);
  }
  const sync = () => {
    const on = seg.querySelector('.s-seg__item.is-on');
    const i = on ? parseInt(on.dataset.diff, 10) : NaN;
    const t = DIFF_TUNING[Number.isInteger(i) ? i : 1] || DIFF_TUNING[1];
    hint.textContent = t.key + '「' + t.desc + '」';
  };
  sync();
  if (!seg.__bnDiffObs) {
    seg.__bnDiffObs = new MutationObserver(sync);
    seg.__bnDiffObs.observe(seg, { subtree: true, attributes: true, attributeFilter: ['class'] });
  }
}

function openSongSelect() {
  const shell = uiShell();
  if (!shell || !shell.showSongSelect) { startGame(); return; }
  shell.showSongSelect({
    tracks: buildTracks(),
    onLaunch: (id) => launchTrack(id),
    onAdventure: () => { enterAdventure().catch(() => {}); },
    onHidden: () => doRequestChart(),
    onImportAudio: () => { if (elAudioFile) elAudioFile.click(); },
    onImportOsu: () => { if (elOsuFile) elOsuFile.click(); },
    onExportBms: () => { if (elBmsExport) elBmsExport.click(); },
    onOpenPanel: (tab) => openPanelTab(tab),
    onBack: () => shell.showTitle({ account: accountView(), actions: titleActions() }),
  });
  annotateDiffTiers();
}

/** 顶栏快捷入口等一次性绑定（幂等） */
let uiShellWired = false;
function wireUiShell() {
  if (uiShellWired) return;
  uiShellWired = true;
  const topSettings = document.getElementById('btn-top-settings');
  if (topSettings) topSettings.addEventListener('click', () => openPanelTab('settings'));
  const topAccount = document.getElementById('btn-top-account');
  if (topAccount) topAccount.addEventListener('click', () => openPanelTab('account'));
  const topGallery = document.getElementById('btn-top-gallery');
  if (topGallery) topGallery.addEventListener('click', openGallery);

  // 图鉴快捷键 L（不进对局、不在输入框、不在探索模式、无模态时才生效，绝不抢玩法按键）
  document.addEventListener('keydown', (e) => {
    if (e.repeat || e.ctrlKey || e.altKey || e.metaKey) return;
    if (!e.key || e.key.toLowerCase() !== 'l') return;
    const t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
    if (adventure || playing) return;
    if (galleryMod && galleryMod.default.isOpen()) { e.preventDefault(); galleryMod.default.close(); return; }
    if (elOverlay && elOverlay.style.display === 'flex') return;
    e.preventDefault();
    openGallery();
  });

  // 「从调音台回到标题页」：标题页 → 设置/账号 会收起标题页露出调音台（见 showDesk），
  // 若不给回头路，玩家就困在后台界面里。规则严格限定，绝不抢玩法按键：
  //   · 只在「不在对局、无结算/暂停模态、不在探索模式、当前不在标题页」时生效
  //   · 对局中的 Esc 仍由 ui.js 走暂停（playing 为 true 时本监听直接返回）
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.repeat || e.ctrlKey || e.altKey || e.metaKey) return;
    if (adventure) return;
    if (playing) return;
    if (elOverlay && elOverlay.style.display === 'flex') return;
    const t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
    const shell = uiShell();
    if (shell && shell.screen && shell.screen() === 'title') return;   // 已在标题页
    if (shell && shell.screen && shell.screen() === 'select') return;  // 选曲页自己处理 Esc
    quitRun();
  });
}

// ============================================================
// 顶层音游 · 半透明虚拟按键层（task-2，规格二）
// ------------------------------------------------------------
// 仅 touch 模式（html[data-input="touch"]）显示；桌面隐藏。可见性由 ui/touch.css
// 控制（html[data-input="touch"] .touch-* 才显示）。本层只负责：
//   1) 动态创建 #touch-keys 结构（避免改动 index.html 既有结构）；
//   2) 把 4 轨按键 / 元操作按键直接绑定到 main.js 顶层函数（不派发键盘事件，
//      也不依赖键盘门禁 —— 门禁是给真实物理键盘用的，虚拟层直接调函数）。
// 滑动音符不在此层加方向键：舞台既有的 pointerdown/up swipe（endStagePointer →
// handleSlide）在 touch 模式天然可用，保留即可（见 handleSlide/laneFilter）。
// 长按(hold)键两段式：按下=press、抬起=release；单点(tap)键一次 press+release。
// ============================================================
const META_KEYS = [
  { key: 'pause',   cls: 'touch-key--pause',   title: '暂停',  action: () => togglePause() },
  { key: 'restart', cls: 'touch-key--restart', title: '重来一局', action: () => startGame() },
  { key: 'protest', cls: 'touch-key--protest', title: '抗议',  action: () => ui.protest() },
  { key: 'hidden',  cls: 'touch-key--hidden',  title: '隐藏曲',  action: () => doRequestChart() },
  { key: 'gem',     cls: 'touch-key--gem',     title: '讨要徽章', action: () => doRequestGem() },
];
let touchKeysMounted = false;

/** 供按键事件取"当前节奏时间"的便捷封装，与既有 stage swipe 同口径。 */
function touchKeyNow() {
  return audioCtx ? audioCtx.currentTime : 0;
}

/** 长按(hold)按键两段式绑定：按下命中本轨 Tap/Hold，抬起释放本轨 Hold。 */
function bindHoldKey(btn, lane) {
  let pressed = false;
  const down = (e) => {
    e.preventDefault();
    if (e.isPrimary === false) return;
    pressed = true;
    try { btn.setPointerCapture(e.pointerId); } catch (_) { /* 兼容性忽略 */ }
    handleLanePress(lane, touchKeyNow(), true);
  };
  const up = (e) => {
    if (!pressed) return;
    pressed = false;
    if (e && e.isPrimary === false) return;
    releaseHold(lane, corrected(touchKeyNow()) - songStart);
  };
  btn.addEventListener('pointerdown', down);
  btn.addEventListener('pointerup', up);
  btn.addEventListener('pointercancel', up);
  btn.addEventListener('lostpointercapture', up);
  btn.addEventListener('contextmenu', (e) => e.preventDefault());
}

/** 单点(tap)按键：一次 press+release，直接调目标函数。 */
function bindTapKey(btn, action) {
  const go = (e) => {
    e.preventDefault();
    action();
  };
  btn.addEventListener('pointerdown', go);
  btn.addEventListener('contextmenu', (e) => e.preventDefault());
}

/** 创建或重建 #touch-keys 结构（幂等），并绑定全部按键。 */
function mountTouchKeys() {
  if (touchKeysMounted) return;      // 已存在：仅切换可见性（CSS 负责），无需重建
  const stageEl = document.getElementById('stage');
  if (!stageEl) return;

  const root = document.createElement('div');
  root.id = 'touch-keys';
  root.className = 'touch-keys';
  root.setAttribute('aria-hidden', 'true');   // 纯触屏控件，对读屏无意义（规格 §2）

  // 元操作键：右上角区
  const metaRow = document.createElement('div');
  metaRow.className = 'touch-keys__meta';
  for (const m of META_KEYS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'touch-key ' + m.cls;
    b.dataset.key = m.key;
    b.setAttribute('aria-label', m.title);
    b.setAttribute('title', m.title);
    // 标签图标由 ui/touch.css 的 ::after 渲染（避免 JS textContent + CSS content 双重显示）
    bindTapKey(b, m.action);
    metaRow.appendChild(b);
  }
  root.appendChild(metaRow);

  // 4 轨按键：底部横排，按下命中对应 lane
  const laneRow = document.createElement('div');
  laneRow.className = 'touch-keys__lanes';
  for (let lane = 0; lane < LANE_COUNT; lane++) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'touch-key touch-key--lane' + lane;
    b.dataset.lane = String(lane);
    b.setAttribute('aria-label', '轨道 ' + (lane + 1));
    // 键帽 D/F/J/K 由 ui/touch.css 的 ::after 渲染，JS 只负责 tap/hold 派发
    bindHoldKey(b, lane);
    laneRow.appendChild(b);
  }
  root.appendChild(laneRow);

  stageEl.appendChild(root);
  touchKeysMounted = true;
}

// ---------- 启动 ----------
(async function boot() {
  let bootProgTimer = null;   // 启动进度条平滑推进的 interval
  // UI2 素材：清单驱动 + 缺图回退，后台预加载不阻塞首屏。
  // art（dsh）仍在出图，本调用失败/缺图都是预期情况，游戏照常走原样式。
  void initUi2Assets().then((s) => {
    const ready = Object.values(s.slots).filter((x) => x.state === 'ready').length;
    console.info('[ui2] 素材就绪 ' + ready + '/' + Object.keys(s.slots).length + '（其余回退原样式）');
  });
  // 首次访问自动分配游客账号（随机名），记忆/成绩立刻有归属
  if (!Auth.currentUser()) await Auth.ensureGuestAccount();
  brain = new NpcBrain(Auth.storage());
  brain.setGirl(currentGirl);
  await initStage();
  setRenderMode(renderMode);
  // 菜单期不阻塞首屏：开局 startGame() 会按真实 chartBpm 再选一次（第 373 行），
  // 这里预载既占关键路径、又可能选中与开局不同的 clip 而白下两份。
  // 延迟到首帧后的空闲时段；失败/超时都无害（applyGirlModel 内部已有 舞蹈→动画版→静态→Q版 四级回落）。
  (window.requestIdleCallback || ((f) => setTimeout(f, 1200)))(() => {
    applyGirlModel(currentGirl, BPM).catch((e) => console.warn('[3D] 预加载角色失败:', e && e.message));
  }, { timeout: 4000 });
  restoreLlm();
  ui.refreshAccount();
  ui.refreshNpc();
  ui.refreshScores();
  refreshHiddenButton();
  ui.detectLlm();
  syncRelationship();

  // ---------- 顶层音游虚拟按键层（task-2） ----------
  // ★必须先 init：inputMode.init() 此前只在 adventure/index.js 的探索模式启动里调用，
  //   顶层打歌入口从未初始化 → html[data-input] 一直为空 → ui/touch.css 所有
  //   html[data-input="touch"] 规则不生效、虚拟按键不显示、键盘门禁也不挂。
  //   init 会读 ?input=touch 覆盖并写 data-input，下面 mountTouchKeys 才有意义。
  inputMode.init();
  // 结构动态创建（不动 index.html）；仅 touch 模式显示，可见性由 ui/touch.css
  // （html[data-input="touch"] .touch-*）负责。桌面挂载 DOM 也安全（CSS 隐藏，无交互）。
  mountTouchKeys();
  inputMode.onChange(() => mountTouchKeys());   // 运行时切换触屏/桌面时同步（幂等，无需重建）

  // ---------- 新版 UI 外壳：尽早加载，让 __ui 在开场演出之前就就绪 ----------
  // 顺序：先摘掉首帧骨架 → 播开场演出 → 再进标题页（演出本身是全屏的，标题页不能抢在它前面）
  try {
    await import('./ui/shell.js');
  } catch (e) {
    console.warn('[UI] shell 未就绪，界面降级为旧版：', e && e.message);
  }
  wireUiShell();
  document.body.classList.remove('is-booting');
  {
    const shell = uiShell();
    if (shell && shell.showBoot) {
      shell.showBoot(0.2);
      // 启动进度条从 0.2 平滑推进到 0.95，开场演出结束再补到 1.0
      let bootProg = 0.2;
      bootProgTimer = setInterval(() => {
        bootProg = Math.min(0.95, bootProg + 0.05);
        if (shell.setBootProgress) shell.setBootProgress(bootProg);
      }, 200);
    }
  }
  await initGallery();   // 图鉴：加载模块 + 首次解锁结算（无提示）
  // 预生成"本局计划"：模型慢（十几秒到半分钟），先在页面加载时就让它想，
  // 玩家按 Space 时计划已在手上，第一局就能看到她按计划动手。
  if (brain.llm && brain.llm.endpoint) brain.requestPlan().catch(() => {});
  const sel = document.getElementById('render-mode');
  if (sel) sel.value = renderMode;

  // 开场 3D 演出：首次访问播一次，任意键跳过；失败绝不影响进游戏
  try {
    await playOpening();
  } catch (e) {
    console.warn('[开场] 播放失败，直接进入游戏：', e && e.message);
  }

  // ---------- 开场演完 → 默认进探索模式（出生岛） ----------
  // 需求：游戏加载后直接进入探索模式（第三人称开放世界），不再停在标题主菜单。
  // 说明：enterAdventure() 内部会 await createAdventure() 再调用 shell.setAdventureHud(true)
  //       自动切到 adventure 屏（并 hidePagesInstant 收起 boot 进度条页），无需手动 showTitle。
  //       createAdventure 的默认出生点就是出生岛/初始乐台（见 adventure/index.js world 出生 (0,0.05,2.2)）。
  //       退出探索仍走 onExit → 显示"探索结束"遮罩回到打歌，行为不变。
  //       想回标题页的玩家在探索里按 Esc 退出后，遮罩提供"再来一局"，亦可从菜单再进探索。
  wireUiShell();
  {
    const shell = uiShell();
    if (bootProgTimer) { clearInterval(bootProgTimer); bootProgTimer = null; }
    if (shell && shell.setBootProgress) shell.setBootProgress(1.0);
  }
  enterAdventure().catch((e) => {
    console.warn('[启动] 默认进入探索模式失败，回退标题页：', e && e.message);
    const shell = uiShell();
    if (shell && shell.showTitle) shell.showTitle({ account: accountView(), actions: titleActions() });
  });

  armMenuBgm();   // 等第一次点击/按键后播放菜单 BGM
})();
