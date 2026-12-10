/**
 * ============================================================================
 * adventure/islands.js —— 「四岛传送 · 打歌」可玩预览（Phase 5）
 * ----------------------------------------------------------------------------
 * 目标（共享任务 task-10）：把 Phase 3 的四座岛 GLB 接成浏览器可玩预览。
 *   1. 载入：models/scenes/island_{a,b,c,d}.glb，用项目自带 vendor/ three + GLTFLoader
 *   2. 传送：站在光路出口判定圈里按 E → 黑场淡入 → 换 GLB → 淡出，A→B→C→D→A 闭环
 *   3. 打歌：每岛一个判定区，复用 adventure/rhythm_stage.js
 *      （下落音符 / Perfect·Good·Miss / 连击 / 分数 / 失败重试）
 *   4. 解密占位：每岛一件轻量机关，解开才解锁该岛打歌
 *
 * 数据来源（**不自己猜坐标**）：
 *   · 传送点 / 落地点：models/scenes/_checks_island_*.json 的 staff_path.exit.pos
 *                     models/scenes/layout/island_*.json 的 staff_path.y_from
 *   · 机关（解密）与打歌判定区：models/scenes/layout/interaction_anchors.json
 *     按 anchor id 取 pos / radius / binds.params
 *   · 参数（BPM、时长、approach、passAcc、判定窗口、解密状态机）：
 *     docs/island_gameplay_design.md
 *
 * ⚠ 坐标系（必读，踩过一次）
 *   anchors / layout 的 pos 是「[x, 纵深 y, 高度 z]」；GLB 是 three.js 的 Y-up。
 *   它们的关系是：three.x = pos[0]，three.y = pos[2]，three.z = **-pos[1]**。
 *   实测：island_a 的 a3_score_sheet layout [-1.9, -0.2] → GLB 节点 z=+0.2；
 *        a4_reading_desk layout [3.6, 1.4] → GLB 节点 z=-1.4。
 *   所以本文件里所有 anchor 坐标都走 anchorToWorld() 做 z 取反，
 *   `interaction_anchors.json` 的 **`world_pos` 与 anchorToWorld() 同口径（z 已取反），可直接使用**；
 *   而 **`pos` 才是引擎侧未取反口径**（[x, 纵深 y, 高度 z]），用它时记得 three.z = -pos[1]。
 *   （2026-11-18 art2d 已把全表 20 条 world_pos 统一改成 [x, z, -y]，此前是 [x, z, y]。）
 *
 * 调试 / QA 口：window.__islands（只读状态 + warpTo 把人挪到交互点）。
 *   没有「直接过关」接口：验证仍然走真实按键与 rhythm_stage 的判定。
 * ========================================================================== */

import * as THREE from '../vendor/three.module.js';
import { GLTFLoader } from '../vendor/GLTFLoader.js';
import { createRhythmStage } from './rhythm_stage.js';
import { inputMode } from './input_mode.js';
import { attachTouchControlsIfTouch } from './touch_controls.js';

/* task-18 输入分流：动态提示的双端措辞（静态 HTML 提示由 html[data-input] + CSS 互斥接管）。
   touch：E → 虚拟按钮、A/S/D → 屏上虚拟键；桌面原样。config 里的 foot 字符串不动，
   渲染点统一过 adaptHint() —— 这样 4 个 cfg.foot 常量零改动，改的只有渲染处。 */
function adaptHint(s) {
  if (s == null || !inputMode.isTouch()) return s;
  return String(s)
    .replace(/按 E/g, '按虚拟 E 按钮')
    .replace(/数字键\s*或\s*A\/S\/D/g, '数字键或 A/S/D（屏上虚拟键）');
}

/* ============================================================================
   一、四岛配置（数值来自 docs/island_gameplay_design.md §3~§6）
   ========================================================================== */
const ISLANDS = [
  {
    key: 'a',
    order: 1,
    id: 'island_a_library',
    title: 'A 学者岛 · 失声图书馆',
    short: '学者岛',
    glb: 'models/scenes/island_a_library.glb',
    webGlb: 'models/scenes/web/island_a.web.glb',
    layout: 'models/scenes/layout/island_a_library.json',
    checks: 'models/scenes/_checks_island_a_library.json',
    bg: 0x0a1018,
    accent: 0x6fe6ff,
    next: 'b',
    camera: { yaw: Math.PI, pitch: 0.36, dist: 9.5 },
    // §3.3 听写关：96 BPM / 24s / approach 2.6 / passAcc 0.55
    rhythm: { anchor: 'anc_a_desk', girl: 'luxi', island: 'a', bpm: 96, duration: 24, approach: 2.6, passAcc: 0.55, label: '读者书桌 · 听写关' },
    // §3.2 节拍器三拍锁：period 1.5s / hit_window 0.12 / hits_needed 3 / miss_reset_after 3
    puzzle: {
      kind: 'beat',
      anchor: 'anc_a_metronome',
      title: '节拍器三拍锁',
      periodMs: 1500,
      perfectMs: 120,
      goodMs: 250,
      hitsNeeded: 3,
      minPassHits: 3,
      missResetAfter: 3,
      steps: ['第 1 拍', '第 2 拍', '第 3 拍'],
      sheets: ['a3_score_sheet', 'a3_score_sheet#2', 'a3_score_sheet#3'],
      foot: '节拍器摆到头时按 E · 三拍都要踩上',
    },
    puzzleFallback: [0, -0.2],
    rhythmFallback: [3.6, -0.4],
    exitFallback: [0, 1.95],
    arriveFallback: [0, -6.4],
  },
  {
    key: 'b',
    order: 2,
    id: 'island_b_street',
    title: 'B 市井岛 · 街角舞台',
    short: '市井岛',
    glb: 'models/scenes/island_b_street.glb',
    webGlb: 'models/scenes/web/island_b.web.glb',
    layout: 'models/scenes/layout/island_b_street.json',
    checks: 'models/scenes/_checks_island_b_street.json',
    bg: 0x120c1c,
    accent: 0xffb46b,
    next: 'c',
    camera: { yaw: Math.PI, pitch: 0.32, dist: 9.0 },
    // §4.3 街角主打歌：128 BPM / 36s / approach 2.2 / passAcc 0.60
    rhythm: { anchor: 'anc_b_stage', girl: 'aliu', island: 'b', bpm: 128, duration: 36, approach: 2.2, passAcc: 0.6, label: '街角舞台 · 主打歌' },
    // §4.2 四拍预热闸门：period 0.75s / 4 拍 / perfect+good ≥ 3 即通过
    puzzle: {
      kind: 'beat',
      anchor: 'anc_b_drum',
      title: '四拍预热闸门',
      periodMs: 750,
      perfectMs: 75,
      goodMs: 180,
      hitsNeeded: 4,
      minPassHits: 3,
      missResetAfter: 99,
      steps: ['第 1 拍', '第 2 拍', '第 3 拍', '第 4 拍'],
      sheets: null,
      foot: '鼓点响起时按 E · 4 拍里中 3 拍就开门',
    },
    puzzleFallback: [-1.5, 0.9],
    rhythmFallback: [0, -0.3],
    exitFallback: [0, 1.15],
    arriveFallback: [0, -6.8],
  },
  {
    key: 'c',
    order: 3,
    id: 'island_c_tavern',
    title: 'C 休整岛 · 回声酒馆',
    short: '休整岛',
    glb: 'models/scenes/island_c_tavern.glb',
    webGlb: 'models/scenes/web/island_c.web.glb',
    layout: 'models/scenes/layout/island_c_tavern.json',
    checks: 'models/scenes/_checks_island_c_tavern.json',
    bg: 0x160e12,
    accent: 0xffd27f,
    next: 'd',
    camera: { yaw: Math.PI, pitch: 0.34, dist: 9.2 },
    // §5.3 点唱机跟唱：108 BPM / 30s / approach 2.4 / passAcc 0.55
    rhythm: { anchor: 'anc_c_chair', girl: 'lingyue', island: 'c', bpm: 108, duration: 30, approach: 2.4, passAcc: 0.55, label: '酒馆餐椅 · 跟唱' },
    // §5.2 黑胶顺序：sequence [2,1,3]（与 parkour 三块石碑线索同源）
    puzzle: {
      kind: 'sequence',
      anchor: 'anc_c_player',
      title: '黑胶顺序 · 2-1-3',
      sequence: [2, 1, 3],
      steps: ['唱片 2', '唱片 1', '唱片 3'],
      foot: '按 2 → 1 → 3 摆唱片（数字键或 A/S/D）',
    },
    puzzleFallback: [-3.4, 0.2],
    rhythmFallback: [2.6, -2.5],
    exitFallback: [0, 0.35],
    arriveFallback: [0, -6.4],
  },
  {
    key: 'd',
    order: 4,
    id: 'island_d_ruins',
    title: 'D 终局岛 · 遗迹乐台',
    short: '终局岛',
    glb: 'models/scenes/island_d_ruins.glb',
    webGlb: 'models/scenes/web/island_d.web.glb',
    layout: 'models/scenes/layout/island_d_ruins.json',
    checks: 'models/scenes/_checks_island_d_ruins.json',
    bg: 0x0b0d16,
    accent: 0xb8a6ff,
    next: 'a',
    camera: { yaw: Math.PI, pitch: 0.36, dist: 9.8 },
    // §6.3 Boss 三段：48s / 96→108→84→96。rhythm_stage 的 duration 上限是 45s、
    // 且单关 BPM 固定，所以预览里用「96 BPM / 45s」近似（差异见 README 已知限制）。
    rhythm: { anchor: 'anc_d_ring', girl: 'lingyue', island: 'd', bpm: 96, duration: 45, approach: 1.8, passAcc: 0.65, label: '大理石环台 · Boss 打歌' },
    // §6.2 三段顺序门：sequence [2,1,3]
    puzzle: {
      kind: 'sequence',
      anchor: 'anc_d_arch',
      title: '三段顺序门 · 先扬→后抑→归位',
      sequence: [2, 1, 3],
      steps: ['先扬', '后抑', '归位'],
      foot: '按 2 → 1 → 3（数字键或 A/S/D）',
    },
    puzzleFallback: [0, 5.1],
    rhythmFallback: [0, -0.8],
    exitFallback: [0, 1.35],
    arriveFallback: [0, -6.8],
  },
];

const BY_KEY = {};
for (const cfg of ISLANDS) BY_KEY[cfg.key] = cfg;

/** rhythm_stage 的 RHYTHM_CFG 是全局单例：改完必须写回默认（docs §3 的约定） */
const RHYTHM_CFG_DEFAULTS = { bpm: 128, duration: 36, passAcc: 0.6, approach: 2.2 };

const ANCHORS_URL = 'models/scenes/layout/interaction_anchors.json';

/**
 * 网页压缩版 GLB（assembly 出品，路径固定 models/scenes/web/island_*.web.glb）。
 * ----------------------------------------------------------------------------
 * ⚠ enabled 目前必须保持 false：assembly 这四版用的是 KHR_draco_mesh_compression，
 *   而仓库里**没有本地 Draco 解码器**（vendor/DRACOLoader.js 与 vendor/draco/ 都不存在），
 *   three r160 的 GLTFLoader 必须 setDRACOLoader() 才能解。团队红线不许指 Google CDN。
 *   解码器落盘后（或 assembly 改出不压 Draco 的 web 版），只改这一个对象的两个字段即可：
 *     · 有本地解码器      → enabled: true, needDraco: true, decoderPath 指向 vendor/draco/
 *     · web 版不压 Draco  → enabled: true, needDraco: false
 * 关着的时候完全不发探测请求，避免「缺解码器 → console error / 白下载 4MB」。
 */
const WEB_GLB = {
  // 2026-11-18 已核实：assembly 重导出的 4 个 models/scenes/web/island_*.web.glb
  // extensionsUsed 只有 KHR_materials_emissive_strength / KHR_materials_specular，
  // **不含 KHR_draco_mesh_compression**（贴图走 JPEG 2048²），所以零解码器即可直读。
  // 若将来某件又带 Draco，resolveGLBUrl() 会读 GLB 头自动回退原版，不会白屏。
  enabled: true,
  needDraco: false,
  decoderPath: '../vendor/draco/',
};
/** 自测/联调用：?webglb=1 强制走 web 探测（默认仍由 WEB_GLB.enabled 控制） */
const FORCE_WEB_GLB = (new URLSearchParams(location.search)).get('webglb') === '1';
let dracoLoader = null;
let dracoState = 'unknown';      // unknown | ok | missing

/* ---- 手感参数 ---- */
const MOVE_SPEED = 4.2;
const SPRINT_SPEED = 6.8;
const WALK_RADIUS = 7.0;
const PLAYER_RADIUS = 0.34;
const PLAYER_HEIGHT = 1.7;
const FADE_OUT_MS = 380;
const FADE_IN_MS = 420;
const LOAD_RETRIES = 3;
const DONE_COLOR = 0x7ef0b0;
const LOCKED_COLOR = 0x7f8797;

/* ============================================================================
   二、DOM
   ========================================================================== */
const $ = (sel) => document.querySelector(sel);
const layerEl = $('#isl-layer');
const canvas = $('#isl-canvas');
const el = {
  island: $('#isl-hud-island'),
  order: $('#isl-hud-order'),
  bpm: $('#isl-hud-bpm'),
  glb: $('#isl-hud-glb'),
  goals: $('#isl-goals'),
  progress: $('#isl-progress'),
  progressFill: $('#isl-progress-fill'),
  progressText: $('#isl-progress-text'),
  prompt: $('#isl-prompt'),
  promptText: $('#isl-prompt-text'),
  toast: $('#isl-toast'),
  puzzle: $('#isl-puzzle'),
  puzzleTitle: $('#isl-puzzle-title'),
  puzzleBody: $('#isl-puzzle-body'),
  puzzleSeq: $('#isl-puzzle-seq'),
  puzzleFoot: $('#isl-puzzle-foot'),
  beat: $('#isl-beat'),
  beatDot: $('#isl-beat-dot'),
  beatLabel: $('#isl-beat-label'),
  loading: $('#isl-loading'),
  loadingTitle: $('#isl-loading-title'),
  loadingFill: $('#isl-loading-fill'),
  loadingMeta: $('#isl-loading-meta'),
  loadingErr: $('#isl-loading-err'),
  retry: $('#isl-retry'),
  fade: $('#isl-fade'),
};

/* ============================================================================
   三、状态
   ========================================================================== */
const app = {
  seq: 0,
  ready: false,
  islandKey: null,
  loading: false,
  busy: false,
  fade: 0,
  teleportPhase: null,
  progress: 0,
  loads: {},
  teleports: [],
  toastTimer: 0,
  hudTimer: 0,
  lastError: null,
};

let rt = null;   // 当前岛运行时

let renderer = null;
let scene = null;
let camera = null;
let player = null;
let hemi = null;
let sun = null;
let fill = null;
let clock = null;

const cam = { yaw: Math.PI, pitch: 0.36, dist: 9.5, target: new THREE.Vector3(0, 1.1, 0) };
const CAM_LIMITS = { pitchMin: 0.03, pitchMax: 1.25, distMin: 4.0, distMax: 18 };

const keys = new Set();
let dragging = false;
const lastPointer = { x: 0, y: 0 };

let rhythm = null;
const tweens = [];
let anchorsIndex = null;      // anchor id -> {island, kind, x, y, z, radius, binds}
let anchorsStatus = 'idle';   // idle | ok | fail

/* ============================================================================
   四、小工具
   ========================================================================== */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const fmtMB = (bytes) => (bytes / (1024 * 1024)).toFixed(1) + ' MB';

function tween(obj, key, to, dur = 0.8) {
  tweens.push({ obj, key, from: obj[key], to, t: 0, dur });
}
function stepTweens(dt) {
  for (let i = tweens.length - 1; i >= 0; i--) {
    const tw = tweens[i];
    tw.t += dt;
    const p = clamp(tw.t / tw.dur, 0, 1);
    const e = p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2;
    tw.obj[tw.key] = tw.from + (tw.to - tw.from) * e;
    if (p >= 1) tweens.splice(i, 1);
  }
}

function toast(text, kind = '', ms = 2600) {
  el.toast.textContent = text;
  el.toast.hidden = false;
  el.toast.className = 'isl-toast is-on' + (kind ? ' is-' + kind : '');
  clearTimeout(app.toastTimer);
  app.toastTimer = setTimeout(() => {
    el.toast.className = 'isl-toast';
    el.toast.hidden = true;
  }, ms);
}

/* ============================================================================
   五、three 初始化
   ========================================================================== */
function initThree() {
  scene = new THREE.Scene();
  clock = new THREE.Clock();
  camera = new THREE.PerspectiveCamera(46, 1, 0.1, 400);
  camera.position.set(0, 6, -14);

  try {
    renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
  } catch (e) {
    showFatal('WebGL 初始化失败：' + (e && e.message ? e.message : e));
    throw e;
  }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;

  hemi = new THREE.HemisphereLight(0xbfe9ff, 0x0b1220, 1.2);
  scene.add(hemi);
  sun = new THREE.DirectionalLight(0xfff0d0, 2.6);
  sun.position.set(9, 15, 7);
  scene.add(sun);
  fill = new THREE.DirectionalLight(0x7fb0ff, 0.8);
  fill.position.set(-8, 7, -9);
  scene.add(fill);

  buildPlayer();
  resize();
  window.addEventListener('resize', resize);
}

function buildPlayer() {
  player = new THREE.Group();
  player.position.set(0, 0, -6.4);

  const bodyMat = new THREE.MeshStandardMaterial({
    color: 0xa8e8ff, emissive: 0x2a6f8f, emissiveIntensity: 0.65, roughness: 0.35, metalness: 0.1,
  });
  const body = new THREE.Mesh(new THREE.CapsuleGeometry(PLAYER_RADIUS, PLAYER_HEIGHT - PLAYER_RADIUS * 2, 6, 16), bodyMat);
  body.position.y = PLAYER_HEIGHT / 2;
  player.add(body);

  const noseMat = new THREE.MeshStandardMaterial({ color: 0xffd27f, emissive: 0x8a5a10, emissiveIntensity: 0.9, roughness: 0.4 });
  const nose = new THREE.Mesh(new THREE.ConeGeometry(0.15, 0.4, 12), noseMat);
  nose.rotation.x = Math.PI / 2;
  nose.position.set(0, PLAYER_HEIGHT * 0.66, 0.42);
  player.add(nose);

  const ringMat = new THREE.MeshBasicMaterial({ color: 0x9fe8ff, transparent: true, opacity: 0.55, side: THREE.DoubleSide, depthWrite: false });
  const ring = new THREE.Mesh(new THREE.RingGeometry(0.5, 0.62, 32), ringMat);
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.03;
  player.add(ring);

  const lamp = new THREE.PointLight(0x9fe8ff, 16, 9, 2);
  lamp.position.set(0, 1.5, 0);
  player.add(lamp);

  scene.add(player);
}

function showFatal(msg) {
  app.lastError = msg;
  el.loading.classList.remove('is-hidden');
  el.loadingTitle.textContent = '无法启动 3D 预览';
  el.loadingMeta.textContent = '请用支持 WebGL 的浏览器打开';
  el.loadingErr.hidden = false;
  el.loadingErr.textContent = msg;
}

function resize() {
  if (!renderer || !camera) return;
  const w = window.innerWidth;
  const h = window.innerHeight;
  camera.aspect = w / Math.max(1, h);
  camera.updateProjectionMatrix();
  renderer.setSize(w, h, false);
}

/* ============================================================================
   六、HUD
   ========================================================================== */
function paintHud() {
  if (!rt) return;
  const cfg = rt.cfg;
  el.island.textContent = cfg.title;
  el.order.textContent = '第 ' + cfg.order + ' / ' + ISLANDS.length + ' 岛';
  el.bpm.textContent = 'BPM ' + cfg.rhythm.bpm;
  const load = app.loads[cfg.key];
  el.glb.textContent = load && load.ok ? 'GLB ' + fmtMB(load.bytes) : 'GLB —';
  paintGoals();
  paintPuzzle();
  paintBeatVisibility();
}

function paintGoals() {
  if (!rt) return;
  const cfg = rt.cfg;
  const pz = rt.puzzle;
  const rows = [
    { label: '解密 · ' + cfg.puzzle.title, state: pz.solved ? 'done' : 'todo', mark: pz.solved ? '✓' : '◇' },
    {
      label: '打歌 · ' + cfg.rhythm.bpm + ' BPM / ' + cfg.rhythm.duration + 's' + (rt.cleared ? ' · 已通过' : ''),
      state: rt.cleared ? 'done' : (pz.solved ? 'todo' : 'lock'),
      mark: rt.cleared ? '✓' : (pz.solved ? '◇' : '·'),
    },
    { label: '传送 · 光路出口（E）', state: 'todo', mark: '→' },
  ];
  el.goals.innerHTML = rows.map((r) => {
    const cls = 'isl-goal' + (r.state === 'done' ? ' is-done' : r.state === 'todo' ? ' is-todo' : '');
    return '<li class="' + cls + '"><span class="isl-goal__mark">' + r.mark + '</span><span>' + r.label + '</span></li>';
  }).join('');
}

function paintPuzzle() {
  if (!rt) return;
  const cfg = rt.cfg;
  const pz = rt.puzzle;
  el.puzzleTitle.textContent = pz.solved ? '机关已解开' : cfg.puzzle.title;
  el.puzzle.classList.toggle('is-solved', !!pz.solved);
  el.puzzleFoot.textContent = adaptHint(pz.solved
    ? '打歌已解锁 · 走到判定区按 E'
    : (pz.kind === 'beat'
      ? '命中 ' + pz.hits.length + ' / ' + cfg.puzzle.hitsNeeded + ' 拍' + (pz.missStreak ? ' · 连空 ' + pz.missStreak : '')
      : '已摆对 ' + pz.seqProgress + ' / ' + cfg.puzzle.sequence.length) + (cfg.puzzle.foot ? ' · ' + cfg.puzzle.foot : ''));

  el.puzzleBody.innerHTML = pz.steps.map((s) => {
    const cls = 'isl-pstep' + (s.done ? ' is-done' : '');
    return '<div class="' + cls + '"><span class="isl-pstep__mark">' + (s.done ? '✓' : '○') + '</span><span>' + s.label + '</span></div>';
  }).join('');

  if (pz.kind === 'sequence') {
    el.puzzleSeq.hidden = false;
    el.puzzleSeq.innerHTML = cfg.puzzle.sequence.map((n, i) => {
      const cls = 'isl-note' + (i < pz.seqProgress ? ' is-hit' : (i === pz.seqProgress ? ' is-next' : ''));
      return '<span class="' + cls + '">' + n + '</span>';
    }).join('');
  } else {
    el.puzzleSeq.hidden = true;
    el.puzzleSeq.innerHTML = '';
  }
}

function paintProgress(p, text) {
  const pct = Math.round(clamp(p, 0, 1) * 100);
  el.progressFill.style.width = pct + '%';
  el.progressText.textContent = text || (pct + '%');
  el.progress.classList.toggle('is-on', app.loading);
  el.loadingFill.style.width = pct + '%';
  el.loadingMeta.textContent = text || (pct + '%');
  app.progress = clamp(p, 0, 1);
}

/* ============================================================================
   七、数据：anchors / layout / checks
   ========================================================================== */
async function fetchJSON(url) {
  const res = await fetch(url, { cache: 'no-cache' });
  if (!res.ok) throw new Error('HTTP ' + res.status + ' · ' + url);
  return res.json();
}

/** anchors 的 pos = [x, 纵深 y, 高度 z] → three.js 世界坐标（z 取反，见文件头说明） */
function anchorToWorld(pos, radius) {
  return {
    x: Number(pos[0]) || 0,
    y: Number(pos[2]) || 0,
    z: -(Number(pos[1]) || 0),
    radius: Number(radius) || 0,
  };
}

async function loadAnchors() {
  if (anchorsStatus === 'ok' || anchorsStatus === 'fail') return anchorsIndex;
  try {
    const data = await fetchJSON(ANCHORS_URL);
    const map = {};
    for (const a of data.anchors || []) {
      if (!a || !a.id || !Array.isArray(a.pos)) continue;
      const w = anchorToWorld(a.pos, a.radius);
      map[a.id] = {
        id: a.id,
        island: a.island,
        kind: a.kind,
        name: a.name || a.id,
        x: w.x,
        y: w.y,
        z: w.z,
        radius: w.radius,
        binds: a.binds || {},
      };
    }
    anchorsIndex = map;
    anchorsStatus = 'ok';
  } catch (e) {
    anchorsIndex = {};
    anchorsStatus = 'fail';
    console.warn('[islands] interaction_anchors.json 读取失败，退回 fallback 坐标：', e && e.message);
  }
  return anchorsIndex;
}

/**
 * 读 anchors + layout + checks，算出本岛三个交互点：
 *   puzzle（机关，绑 anc_*，kind=puzzle） / rhythm（判定区，绑 anc_*，kind=rhythm） / exit（光路出口）
 */
async function readSpots(cfg) {
  const anchors = await loadAnchors();
  let layout = null;
  let checks = null;
  try { layout = await fetchJSON(cfg.layout); } catch (e) { /* fallback */ }
  try { checks = await fetchJSON(cfg.checks); } catch (e) { /* fallback */ }

  const notes = [];

  // ---- puzzle：绑 anchors 里本岛 kind=puzzle 且 id 匹配的那条 ----
  const pa = anchors[cfg.puzzle.anchor];
  let puzzle;
  if (pa) {
    puzzle = { x: pa.x, y: pa.y, z: pa.z, radius: Math.max(1.8, pa.radius || 2.2), bound: true, anchor: pa.id };
  } else {
    puzzle = { x: cfg.puzzleFallback[0], y: 1.0, z: cfg.puzzleFallback[1], radius: 2.2, bound: false, anchor: null };
    notes.push('puzzle fallback');
  }

  // ---- rhythm：绑 anchors 里 kind=rhythm 的那条 ----
  const ra = anchors[cfg.rhythm.anchor];
  let rhythmSpot;
  if (ra) {
    rhythmSpot = { x: ra.x, y: ra.y, z: ra.z, radius: Math.max(2.2, ra.radius || 2.4), bound: true, anchor: ra.id };
  } else {
    rhythmSpot = { x: cfg.rhythmFallback[0], y: 1.0, z: cfg.rhythmFallback[1], radius: 2.4, bound: false, anchor: null };
    notes.push('rhythm fallback');
  }

  // ---- exit：光路出口，绑 checks 的 staff_path.exit.pos ----
  let exit = null;
  const exitPos = checks && checks.staff_path && checks.staff_path.exit && checks.staff_path.exit.pos;
  if (Array.isArray(exitPos) && exitPos.length >= 2) {
    const w = anchorToWorld(exitPos, 2.0);
    exit = { x: w.x, y: 0.55, z: w.z, radius: 2.0, bound: true };
  } else {
    exit = { x: cfg.exitFallback[0], y: 0.55, z: cfg.exitFallback[1], radius: 2.0, bound: false };
    notes.push('exit fallback');
  }

  // ---- arrive：从 staff_path 的入口端（y_from）落地 ----
  let arrive = null;
  const yFrom = layout && layout.staff_path ? Number(layout.staff_path.y_from) : NaN;
  if (Number.isFinite(yFrom)) arrive = { x: 0, y: 0, z: -yFrom, bound: true };
  else arrive = { x: cfg.arriveFallback[0], y: 0, z: cfg.arriveFallback[1], bound: false };

  const boundCount = [puzzle.bound, rhythmSpot.bound, exit.bound].filter(Boolean).length;
  return {
    puzzle,
    rhythmSpot,
    exit,
    arrive,
    anchorsStatus,
    source: boundCount === 3 ? 'anchors+checks' : (boundCount > 0 ? 'mixed' : 'fallback'),
    boundCount,
    notes,
  };
}

/* ============================================================================
   八、载入：GLB（懒加载 / 进度 / 重试 / web 优先）
   ========================================================================== */
/**
 * 选实际要载的 GLB：优先 web 压缩版（assembly 导出后填 cfg.webGlb），
 * 404 / HEAD 不支持 → 回退原版；并把「实际用了哪条」打到 console 与 state().loads。
 */
/** 懒加载本地 DRACOLoader（不存在就记 missing，不发任何请求） */
async function ensureDracoLoader() {
  if (dracoState === 'ok' || dracoState === 'missing') return dracoLoader;
  if (!WEB_GLB.needDraco) { dracoState = 'ok'; return null; }
  try {
    const mod = await import('../vendor/DRACOLoader.js');
    if (!mod || !mod.DRACOLoader) throw new Error('没有导出 DRACOLoader');
    dracoLoader = new mod.DRACOLoader();
    dracoLoader.setDecoderPath(WEB_GLB.decoderPath);
    dracoState = 'ok';
    console.info('[islands] DRACOLoader 就绪：' + WEB_GLB.decoderPath);
  } catch (e) {
    dracoState = 'missing';
    dracoLoader = null;
    console.info('[islands] 缺本地 Draco 解码器（vendor/DRACOLoader.js），web 版不可用 → 用原版 GLB');
  }
  return dracoLoader;
}

/**
 * 只读 GLB 头：GLB = 12 字节头 + chunk0(JSON)。读到 JSON chunk 就 cancel 掉流，
 * 所以代价是几十 KB（不是整个 4MB）。返回 {ok, status, json, hasDraco, bytesHint}。
 */
async function sniffGLB(url) {
  let res;
  try {
    res = await fetch(url, { cache: 'no-store' });
  } catch (e) {
    return { ok: false, status: 0, reason: 'network' };
  }
  if (!res.ok) return { ok: false, status: res.status, reason: 'http' };
  if (!res.body || typeof res.body.getReader !== 'function') {
    // 极端兜底：不支持流式，就读整包（4MB 也能接受）
    const ab = await res.arrayBuffer();
    return parseGLBBytes(new Uint8Array(ab), res.status);
  }
  const reader = res.body.getReader();
  let buf = new Uint8Array(0);
  let total = 0;
  try {
    for (let i = 0; i < 512; i++) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      const merged = new Uint8Array(buf.length + value.length);
      merged.set(buf, 0);
      merged.set(value, buf.length);
      buf = merged;
      if (buf.length >= 20) {
        const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
        if (dv.getUint32(0, true) !== 0x46546c67) return { ok: false, status: res.status, reason: 'not-glb' };
        const jsonLen = dv.getUint32(12, true);
        if (jsonLen > 0 && buf.length >= 20 + jsonLen) {
          const text = new TextDecoder().decode(buf.subarray(20, 20 + jsonLen));
          const json = JSON.parse(text);
          return { ok: true, status: res.status, json, hasDraco: (json.extensionsUsed || []).indexOf('KHR_draco_mesh_compression') >= 0, sniffBytes: 20 + jsonLen };
        }
      }
      if (total > 8 * 1024 * 1024) break;
    }
  } catch (e) {
    return { ok: false, status: res.status, reason: 'read-error' };
  } finally {
    try { await reader.cancel(); } catch (e) { /* 忽略 */ }
  }
  return { ok: false, status: res.status, reason: 'short-read' };
}

function parseGLBBytes(bytes, status) {
  try {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (dv.getUint32(0, true) !== 0x46546c67) return { ok: false, status, reason: 'not-glb' };
    const jsonLen = dv.getUint32(12, true);
    const json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLen)));
    return { ok: true, status, json, hasDraco: (json.extensionsUsed || []).indexOf('KHR_draco_mesh_compression') >= 0 };
  } catch (e) {
    return { ok: false, status, reason: 'parse-error' };
  }
}

/**
 * 选实际要载的 GLB。顺序：
 *   1) web 版不存在 / 打不开（404 等）      → 原版，console.info 一行
 *   2) web 版含 Draco 但没有本地解码器      → 原版，console.info 一行（不算 error）
 *   3) 其余                                  → web 版
 * 实际用哪条会打 console.info，并写进 state().loads[key].source / .webNote。
 */
async function resolveGLBUrl(cfg) {
  const enabled = WEB_GLB.enabled || FORCE_WEB_GLB;
  if (!cfg.webGlb || !enabled) return { url: cfg.glb, source: 'original', webNote: 'web 版未启用' };

  const sniff = await sniffGLB(cfg.webGlb);
  if (!sniff.ok) {
    const why = sniff.reason === 'http' ? 'HTTP ' + sniff.status : String(sniff.reason || 'probe-fail');
    console.info('[islands] web 版不可用（' + why + '）→ 回退原版：' + cfg.glb);
    return { url: cfg.glb, source: 'original', webNote: why };
  }
  const ext = sniff.json.extensionsUsed || [];
  if (sniff.hasDraco) {
    const draco = await ensureDracoLoader();
    if (!draco) {
      console.info('[islands] web 版含 KHR_draco_mesh_compression 且无本地解码器 → 回退原版：' + cfg.glb);
      return { url: cfg.glb, source: 'original', webNote: 'web 版含 Draco，无本地解码器', ext };
    }
    return { url: cfg.webGlb, source: 'web', draco, webNote: 'web（Draco 解码）', ext, sniffBytes: sniff.sniffBytes };
  }
  return { url: cfg.webGlb, source: 'web', webNote: 'web', ext, sniffBytes: sniff.sniffBytes };
}

async function loadGLB(cfg, seq) {
  const use = await resolveGLBUrl(cfg);
  console.info('[islands] GLB 实际路径：' + use.url + '（' + use.source + '）');
  const loader = new GLTFLoader();
  const draco = use.draco || (WEB_GLB.needDraco ? dracoLoader : null);
  if (draco) loader.setDRACOLoader(draco);
  let lastErr = null;

  for (let attempt = 1; attempt <= LOAD_RETRIES; attempt++) {
    const t0 = performance.now();
    let bytes = 0;
    try {
      const gltf = await new Promise((resolve, reject) => {
        loader.load(
          use.url,
          resolve,
          (ev) => {
            if (app.seq !== seq) return;
            if (ev && ev.lengthComputable && ev.total > 0) {
              bytes = ev.total;
              paintProgress(ev.loaded / ev.total, '载入 ' + cfg.short + ' · ' + fmtMB(ev.total) + ' · ' + Math.round((ev.loaded / ev.total) * 100) + '%');
            } else if (ev && ev.loaded) {
              paintProgress(0.35, '载入 ' + cfg.short + ' · ' + fmtMB(ev.loaded));
            }
          },
          (err) => reject(err || new Error('GLB 载入失败')),
        );
      });
      return { gltf, bytes, ms: Math.round(performance.now() - t0), attempts: attempt, url: use.url, source: use.source, webNote: use.webNote, ext: use.ext || null };
    } catch (err) {
      lastErr = err;
      const status = err && err.target && err.target.status;
      app.lastError = 'GLB ' + (status ? 'HTTP ' + status : '') + ' ' + (err && err.message ? err.message : String(err));
      if (attempt < LOAD_RETRIES && app.seq === seq) {
        paintProgress(0, '第 ' + attempt + ' 次失败，重试中…');
        await sleep(320 * attempt);
      }
    }
  }
  throw lastErr || new Error('GLB 载入失败');
}

/* ============================================================================
   九、热点标记
   ========================================================================== */
function makeMarker(color) {
  const group = new THREE.Group();
  const ringMat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.85, side: THREE.DoubleSide, depthWrite: false });
  const ring = new THREE.Mesh(new THREE.RingGeometry(0.62, 0.88, 40), ringMat);
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.05;
  group.add(ring);

  const haloMat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.22, depthWrite: false });
  const halo = new THREE.Mesh(new THREE.CircleGeometry(0.9, 32), haloMat);
  halo.rotation.x = -Math.PI / 2;
  halo.position.y = 0.04;
  group.add(halo);

  const gemMat = new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 1.8, roughness: 0.3, metalness: 0.2 });
  const gem = new THREE.Mesh(new THREE.OctahedronGeometry(0.19, 0), gemMat);
  gem.position.y = 1.5;
  group.add(gem);

  const beamMat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.1, depthWrite: false, side: THREE.DoubleSide });
  const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, 2.4, 10, 1, true), beamMat);
  beam.position.y = 1.2;
  group.add(beam);

  return { group, ring, halo, gem, beam, ringMat, haloMat, gemMat, beamMat };
}

function markDone(mk) {
  if (!mk) return;
  mk.ringMat.color.setHex(DONE_COLOR);
  mk.haloMat.color.setHex(DONE_COLOR);
  mk.gemMat.color.setHex(DONE_COLOR);
  mk.gemMat.emissive.setHex(DONE_COLOR);
  mk.beamMat.color.setHex(DONE_COLOR);
  mk.ringMat.opacity = 0.5;
}

function disposeMarkers() {
  if (!rt) return;
  for (const m of rt.markers) {
    m.group.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) o.material.dispose();
    });
    if (m.group.parent) m.group.parent.remove(m.group);
  }
  rt.markers = [];
}

function buildHotspots(cfg, spots) {
  return [
    { id: 'puzzle', kind: 'puzzle', index: 0, label: cfg.puzzle.title, pos: new THREE.Vector3(spots.puzzle.x, spots.puzzle.y, spots.puzzle.z), radius: spots.puzzle.radius, bound: spots.puzzle.bound, anchor: spots.puzzle.anchor, done: false },
    { id: 'rhythm', kind: 'rhythm', index: 0, label: cfg.rhythm.label, pos: new THREE.Vector3(spots.rhythmSpot.x, spots.rhythmSpot.y, spots.rhythmSpot.z), radius: spots.rhythmSpot.radius, bound: spots.rhythmSpot.bound, anchor: spots.rhythmSpot.anchor, done: false },
    { id: 'exit', kind: 'exit', index: 0, label: '光路出口 · 前往 ' + BY_KEY[cfg.next].short, pos: new THREE.Vector3(spots.exit.x, spots.exit.y, spots.exit.z), radius: spots.exit.radius, bound: spots.exit.bound, anchor: 'checks:staff_path.exit', done: false },
  ];
}

function makePuzzleState(cfg) {
  return {
    kind: cfg.puzzle.kind,
    solved: false,
    steps: cfg.puzzle.steps.map((label) => ({ label, done: false })),
    hits: [],          // beat：{quality, diffMs}
    lastHit: null,     // beat：{quality, diffMs, at}
    missStreak: 0,
    presses: 0,
    seqProgress: 0,    // sequence：已按对几个
    attempts: 0,
  };
}

/* ============================================================================
   十、进入 / 离开
   ========================================================================== */
async function enterIsland(key, opts = {}) {
  const cfg = BY_KEY[key];
  if (!cfg) return false;

  app.seq += 1;
  const seq = app.seq;

  app.islandKey = key;
  app.loading = true;
  app.lastError = null;

  el.loading.classList.remove('is-hidden');
  el.loadingTitle.textContent = '载入 ' + cfg.title;
  el.loadingErr.hidden = true;
  el.retry.hidden = true;
  el.progress.classList.add('is-on');
  paintProgress(0, '读 anchors / layout…');

  // 1) 小 JSON：anchors + layout + checks
  let spots;
  try {
    spots = await readSpots(cfg);
  } catch (e) {
    spots = {
      puzzle: { x: cfg.puzzleFallback[0], y: 1, z: cfg.puzzleFallback[1], radius: 2.2, bound: false },
      rhythmSpot: { x: cfg.rhythmFallback[0], y: 1, z: cfg.rhythmFallback[1], radius: 2.4, bound: false },
      exit: { x: cfg.exitFallback[0], y: 0.55, z: cfg.exitFallback[1], radius: 2.0, bound: false },
      arrive: { x: cfg.arriveFallback[0], y: 0, z: cfg.arriveFallback[1], bound: false },
      anchorsStatus, source: 'fallback', boundCount: 0, notes: ['readSpots threw'],
    };
  }
  if (app.seq !== seq) return false;

  // 2) 大 GLB
  let loaded;
  try {
    loaded = await loadGLB(cfg, seq);
  } catch (err) {
    if (app.seq !== seq) return false;
    app.loading = false;
    app.lastError = 'GLB 载入失败：' + (err && err.message ? err.message : String(err));
    app.loads[cfg.key] = { url: cfg.glb, ok: false, error: app.lastError };
    el.loadingTitle.textContent = '载入失败 · ' + cfg.short;
    el.loadingMeta.textContent = '检查 models/scenes 是否可访问';
    el.loadingErr.hidden = false;
    el.loadingErr.textContent = app.lastError;
    el.retry.hidden = false;
    el.retry.onclick = () => { el.retry.hidden = true; enterIsland(cfg.key); };
    return false;
  }
  if (app.seq !== seq) { disposeGLTF(loaded.gltf); return false; }

  // 3) 落场景
  const root = loaded.gltf.scene || loaded.gltf.scenes[0];
  root.name = cfg.id;

  // —— 视觉清洁：书架回廊里 bake 了发光梯子横档（青色 emissive，
  // 与"可攀爬"语义色 #6fe6ff 重合，属虚假可供性），运行时替换
  // 成朴素深棕木质。art 侧会在 a1_bookshelf_corridor.glb 里把
  // 梯子拆成独立节点后再移除这段 hack。（2026-11-18 UI 清理）
  if (cfg.key === 'a') {
    const SHELF_NAMES = ['geometry_0.005', 'geometry_0.006', 'geometry_0.007'];
    const shelfMat = new THREE.MeshStandardMaterial({
      color: 0x5a3a1f, roughness: 0.7, metalness: 0.05,
    });
    root.traverse((o) => {
      if (o.isMesh && SHELF_NAMES.includes(o.name)) {
        o.material = shelfMat;
      }
    });
  }

  scene.add(root);
  scene.background = new THREE.Color(cfg.bg);
  scene.fog = new THREE.Fog(cfg.bg, 30, 95);

  let meshes = 0;
  let triangles = 0;
  root.traverse((o) => {
    if (o.isMesh) {
      meshes++;
      const g = o.geometry;
      if (g) {
        const idx = g.index ? g.index.count : (g.attributes.position ? g.attributes.position.count : 0);
        triangles += Math.floor(idx / 3);
      }
    }
  });

  rt = {
    cfg,
    root,
    spots,
    hotspots: buildHotspots(cfg, spots),
    markers: [],
    puzzle: makePuzzleState(cfg),
    cleared: false,
    rhythmFailStreak: 0,
    beatZero: performance.now(),
    enteredAt: performance.now() / 1000,
    meshes,
    triangles,
  };

  // 4) 标记
  for (const h of rt.hotspots) {
    const color = h.kind === 'exit' ? 0x9fe8ff : h.kind === 'rhythm' ? 0xffd27f : cfg.accent;
    const mk = makeMarker(color);
    mk.group.position.set(h.pos.x, 0, h.pos.z);
    mk.hotspot = h;
    rt.markers.push(mk);
    scene.add(mk.group);
  }

  // 5) 玩家与相机
  player.position.set(spots.arrive.x, 0, spots.arrive.z);
  player.rotation.y = 0;
  cam.yaw = cfg.camera.yaw;
  cam.pitch = cfg.camera.pitch;
  cam.dist = cfg.camera.dist;
  cam.target.set(spots.arrive.x, 1.1, spots.arrive.z);
  updateCamera(1);

  // 6) 记录
  app.loads[cfg.key] = {
    url: loaded.url,
    source: loaded.source,
    webNote: loaded.webNote || null,
    glbExtensions: loaded.ext || null,
    ok: true,
    ms: loaded.ms,
    bytes: loaded.bytes || 0,
    meshes,
    triangles,
    attempts: loaded.attempts,
    spotsSource: spots.source,
    spotsBound: spots.boundCount + '/3',
    anchorsStatus: spots.anchorsStatus,
    anchors: rt.hotspots.filter((h) => h.anchor).map((h) => h.anchor),
  };
  app.loading = false;
  paintProgress(1, fmtMB(loaded.bytes || 0));
  el.progress.classList.remove('is-on');
  el.loading.classList.add('is-hidden');

  paintHud();
  toast(cfg.title + ' 已载入 · ' + meshes + ' 个网格 / ' + Math.round(triangles / 1000) + 'k 三角面', '', 2400);
  if (typeof opts.onReady === 'function') opts.onReady();
  return true;
}

function disposeGLTF(gltf) {
  const root = gltf && (gltf.scene || (gltf.scenes && gltf.scenes[0]));
  if (!root) return;
  root.traverse((o) => {
    if (o.isMesh) {
      if (o.geometry) o.geometry.dispose();
      const mats = Array.isArray(o.material) ? o.material : (o.material ? [o.material] : []);
      for (const m of mats) {
        for (const k in m) {
          const v = m[k];
          if (v && v.isTexture && v.dispose) v.dispose();
        }
        if (m.dispose) m.dispose();
      }
    }
  });
  if (root.parent) root.parent.remove(root);
}

function disposeIsland() {
  disposeMarkers();
  if (rhythm && rhythm.isActive()) rhythm.close();
  restoreRhythmCfg();
  if (rt && rt.root) disposeGLTF({ scene: rt.root });
  if (scene) {
    for (let i = scene.children.length - 1; i >= 0; i--) {
      const c = scene.children[i];
      if (c && c !== player && c !== hemi && c !== sun && c !== fill && !c.isLight) scene.remove(c);
    }
    if (renderer) renderer.renderLists.dispose();
  }
  tweens.length = 0;
  rt = null;
}

/* ============================================================================
   十一、相机 / 移动
   ========================================================================== */
function updateCamera(lerp = 1) {
  if (!player || !camera) return;
  const tgt = new THREE.Vector3(player.position.x, player.position.y + 1.15, player.position.z);
  cam.target.lerp(tgt, clamp(lerp, 0, 1));
  const cp = Math.cos(cam.pitch);
  camera.position.set(
    cam.target.x + Math.sin(cam.yaw) * cp * cam.dist,
    cam.target.y + Math.sin(cam.pitch) * cam.dist,
    cam.target.z + Math.cos(cam.yaw) * cp * cam.dist,
  );
  camera.lookAt(cam.target);
}

function updateMovement(dt) {
  if (!player) return;
  if (rhythm && rhythm.isActive()) return;
  let mx = 0;
  let mz = 0;
  if (keys.has('w') || keys.has('arrowup')) mz += 1;
  if (keys.has('s') || keys.has('arrowdown')) mz -= 1;
  if (keys.has('a') || keys.has('arrowleft')) mx -= 1;
  if (keys.has('d') || keys.has('arrowright')) mx += 1;
  if (mx === 0 && mz === 0) return;

  const fwd = new THREE.Vector3(-Math.sin(cam.yaw), 0, -Math.cos(cam.yaw)).normalize();
  const right = new THREE.Vector3(fwd.z, 0, -fwd.x);
  const dir = new THREE.Vector3().addScaledVector(fwd, mz).addScaledVector(right, mx);
  if (dir.lengthSq() < 1e-6) return;
  dir.normalize();

  const speed = (keys.has('shift') ? SPRINT_SPEED : MOVE_SPEED) * dt;
  const next = player.position.clone().addScaledVector(dir, speed);
  const r = Math.hypot(next.x, next.z);
  if (r > WALK_RADIUS) { next.x = (next.x / r) * WALK_RADIUS; next.z = (next.z / r) * WALK_RADIUS; }
  player.position.x = next.x;
  player.position.z = next.z;

  const targetYaw = Math.atan2(dir.x, dir.z);
  let d = targetYaw - player.rotation.y;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  player.rotation.y += d * clamp(dt * 12, 0, 1);
}

/* ============================================================================
   十二、交互提示
   ========================================================================== */
function nearestHotspot() {
  if (!rt) return null;
  let best = null;
  let bestD = Infinity;
  for (const h of rt.hotspots) {
    const d = Math.hypot(player.position.x - h.pos.x, player.position.z - h.pos.z);
    if (d <= h.radius && d < bestD) { best = h; bestD = d; }
  }
  return best ? { h: best, d: bestD } : null;
}

function promptFor(h) {
  if (!rt) return { text: '', locked: false };
  const cfg = rt.cfg;
  if (h.kind === 'exit') return { text: '前往 ' + BY_KEY[cfg.next].title, locked: false };
  if (h.kind === 'rhythm') {
    if (!rt.puzzle.solved) return { text: '打歌未解锁 · 先解开机关（' + cfg.puzzle.title + '）', locked: true };
    if (rt.cleared) return { text: '再打一次 · ' + cfg.rhythm.bpm + ' BPM', locked: false };
    return { text: '开始打歌 · ' + cfg.rhythm.bpm + ' BPM / ' + cfg.rhythm.duration + 's', locked: false };
  }
  if (rt.puzzle.solved) return { text: cfg.puzzle.title + ' · 已解开', locked: true };
  if (rt.puzzle.kind === 'sequence') return { text: adaptHint('按 2 → 1 → 3 摆唱片（数字键 或 A/S/D）'), locked: false };
  return { text: adaptHint('踩上节拍按 E · 命中 ' + rt.puzzle.hits.length + ' / ' + cfg.puzzle.hitsNeeded), locked: false };
}

function updatePrompt() {
  if (!rt || app.loading || app.busy || (rhythm && rhythm.isActive())) {
    el.prompt.classList.remove('is-on');
    el.prompt.hidden = true;
    return;
  }
  const near = nearestHotspot();
  if (!near) {
    el.prompt.classList.remove('is-on');
    el.prompt.hidden = true;
    return;
  }
  const info = promptFor(near.h);
  el.promptText.textContent = info.text;
  el.prompt.classList.toggle('is-locked', !!info.locked);
  el.prompt.classList.add('is-on');
  el.prompt.hidden = false;
}

/* ============================================================================
   十三、机关：节拍锁（A/B）与顺序门（C/D）
   ========================================================================== */
/** 机关节拍：以进岛时刻为 0，周期取 cfg.puzzle.periodMs（A 1.5s / B 0.75s） */
function beatInfo() {
  if (!rt) return null;
  const period = (rt.cfg.puzzle.periodMs || 1000) / 1000;
  const nowMs = performance.now();
  const elapsed = (nowMs - rt.beatZero) / 1000;
  const phase = (elapsed / period) % 1;
  const msToNext = (1 - phase) * period * 1000;
  const msToNearest = Math.min(phase, 1 - phase) * period * 1000;
  // 有符号偏差：>0 = 已经过了拍点（偏晚），<0 = 还没到拍点（偏早）
  const msFromBeat = phase <= 0.5 ? phase * period * 1000 : (phase - 1) * period * 1000;
  const pz = rt.cfg.puzzle;
  return {
    periodMs: rt.cfg.puzzle.periodMs,
    phase: +phase.toFixed(3),
    now: +(nowMs / 1000).toFixed(3),
    nextBeatAt: +((nowMs + msToNext) / 1000).toFixed(3),
    msToNextBeat: Math.round(msToNext),
    msToNearestBeat: Math.round(msToNearest),
    msFromBeat: Math.round(msFromBeat),
    perfectMs: pz.perfectMs,
    goodMs: pz.goodMs,
    inPerfect: msToNearest <= pz.perfectMs,
    inGood: msToNearest <= pz.goodMs,
    inWindow: msToNearest <= pz.goodMs,
  };
}

function onPuzzleInteract() {
  const cfg = rt.cfg;
  const pz = rt.puzzle;
  if (pz.solved) { toast('机关已经解开了', ''); return; }

  if (pz.kind === 'beat') {
    const b = beatInfo();
    let quality = 'miss';
    if (b.inPerfect) quality = 'perfect';
    else if (b.inGood) quality = 'good';

    pz.presses++;
    if (quality === 'miss') {
      pz.missStreak++;
      pz.attempts++;
      pz.lastHit = { quality: 'miss', diffMs: b.msToNearestBeat, signedMs: b.msFromBeat, at: Date.now() };
      toast('空拍（差 ' + b.msToNearestBeat + 'ms）· 连空 ' + pz.missStreak + ' / ' + cfg.puzzle.missResetAfter, 'bad');
      if (pz.missStreak >= cfg.puzzle.missResetAfter) {
        pz.hits = [];
        pz.missStreak = 0;
        pz.steps.forEach((s) => { s.done = false; });
        pz.presses = 0;
        toast('连空 ' + cfg.puzzle.missResetAfter + ' 次 · 从第一拍重来', 'bad');
      }
      paintPuzzle();
      return;
    }

    pz.hits.push({ quality, diffMs: b.msToNearestBeat });
    pz.lastHit = { quality, diffMs: b.msToNearestBeat, signedMs: b.msFromBeat, at: Date.now() };
    const idx = pz.steps.findIndex((s) => !s.done);
    if (idx >= 0) pz.steps[idx].done = true;
    pz.missStreak = 0;
    pz.attempts += 0;
    // A 岛：每命中一拍，一张悬浮乐谱下落（§3.2 的视觉反馈）
    if (cfg.puzzle.sheets) {
      const node = rt.root.getObjectByName(cfg.puzzle.sheets[idx]);
      if (node) tween(node.position, 'y', 1.15, 0.9);
    }
    toast((quality === 'perfect' ? 'PERFECT' : 'GOOD') + ' · ±' + b.msToNearestBeat + 'ms · ' + pz.hits.length + '/' + cfg.puzzle.hitsNeeded, 'good', 1200);
    paintPuzzle();

    // A 口径（§3.2 hits_needed 3 / miss_reset_after 3）：命中累加，攒够 3 拍即过；
    // 只有「连空 3 次」才清空重来 —— 不是每 3 次按键结算一轮。
    if (pz.hits.length >= cfg.puzzle.hitsNeeded) {
      solvePuzzle();
    } else if (cfg.puzzle.minPassHits < cfg.puzzle.hitsNeeded && pz.presses >= cfg.puzzle.hitsNeeded) {
      // B 口径（§4.2）：打完 4 拍再结算，perfect+good ≥ 3 即通过，否则本回合重来
      const landed = pz.hits.length;
      if (landed >= cfg.puzzle.minPassHits) {
        solvePuzzle();
      } else {
        pz.attempts++;
        pz.hits = [];
        pz.presses = 0;
        pz.steps.forEach((s) => { s.done = false; });
        paintPuzzle();
        toast('只中 ' + landed + ' 拍（需 ' + cfg.puzzle.minPassHits + '）· 再来一遍', 'bad');
      }
    }
    return;
  }

  // sequence：等着按数字键（A/S/D 等价 1/2/3）
  toast(adaptHint('按 ' + cfg.puzzle.sequence.join(' → ') + ' 摆唱片（数字键或 A/S/D）'), '');
}

function onSequenceKey(digit) {
  if (!rt || rt.puzzle.kind !== 'sequence' || rt.puzzle.solved) return;
  const near = nearestHotspot();
  if (!near || near.h.kind !== 'puzzle') { toast('走近唱片机再操作', ''); return; }
  const cfg = rt.cfg;
  const pz = rt.puzzle;
  const seq = cfg.puzzle.sequence;
  const expect = seq[pz.seqProgress];
  if (digit !== expect) {
    pz.attempts++;
    pz.seqProgress = 0;
    pz.steps.forEach((s) => { s.done = false; });
    paintPuzzle();
    toast('顺序错了（该按 ' + expect + '）· 从第一步重来', 'bad');
    return;
  }
  pz.steps[pz.seqProgress].done = true;
  pz.seqProgress++;
  paintPuzzle();
  if (pz.seqProgress >= seq.length) solvePuzzle();
  else toast('对了 ' + seq.slice(0, pz.seqProgress).join('-') + ' · 继续', 'good', 1200);
}

function solvePuzzle() {
  if (!rt || rt.puzzle.solved) return;
  const pz = rt.puzzle;
  pz.solved = true;
  pz.steps.forEach((s) => { s.done = true; });
  paintPuzzle();
  paintGoals();
  paintBeatVisibility();
  const rh = rt.hotspots.find((h) => h.kind === 'rhythm');
  const mk = rt.markers.find((m) => m.hotspot === rh);
  if (mk) { mk.gemMat.emissiveIntensity = 2.6; mk.ringMat.opacity = 1; }
  const pmk = rt.markers.find((m) => m.hotspot.kind === 'puzzle');
  markDone(pmk);
  toast('机关解开 · ' + rt.cfg.puzzle.title + ' 完成，本岛打歌已解锁', 'good', 3200);
}

function paintBeatVisibility() {
  const show = !!rt && rt.puzzle.kind === 'beat' && !rt.puzzle.solved;
  el.beat.hidden = !show;
  if (show) el.beatLabel.textContent = '节拍器 · ' + (60000 / rt.cfg.puzzle.periodMs).toFixed(0) + ' BPM';
}

/* ============================================================================
   十四、传送
   ========================================================================== */
async function requestTeleport() {
  if (!rt || app.busy || app.loading) return false;
  const from = rt.cfg.key;
  const to = rt.cfg.next;
  app.busy = true;
  app.teleportPhase = 'out';
  el.prompt.hidden = true;
  el.prompt.classList.remove('is-on');

  const t0 = performance.now();
  await fadeTo(1, FADE_OUT_MS);
  app.teleportPhase = 'swap';
  disposeIsland();
  const ok = await enterIsland(to);
  app.teleportPhase = 'in';
  await fadeTo(0, FADE_IN_MS);
  app.teleportPhase = null;
  app.busy = false;

  app.teleports.push({ from, to, ms: Math.round(performance.now() - t0), ok: !!ok });
  if (ok) toast('传送完成 · ' + BY_KEY[to].title, 'good', 2000);
  return ok;
}

function fadeTo(v, ms) {
  return new Promise((resolve) => {
    el.fade.style.transitionDuration = ms + 'ms';
    void el.fade.offsetHeight;
    el.fade.style.opacity = String(v);
    app.fade = v;
    setTimeout(resolve, ms + 40);
  });
}

/* ============================================================================
   十五、打歌（rhythm_stage）
   ========================================================================== */
function initRhythm() {
  rhythm = createRhythmStage({
    host: layerEl,
    tip: (text) => toast(text, ''),
    onFinish: (result) => {
      restoreRhythmCfg();
      if (!result) return;
      if (result.pass) {
        if (rt) { rt.cleared = true; rt.rhythmFailStreak = 0; }
        paintGoals();
        toast(result.grade + ' · 准确 ' + Math.round(result.accuracy * 100) + '% · 分数 ' + result.score + ' · 最大连击 ' + result.maxCombo, 'good', 4200);
      } else {
        if (rt) rt.rhythmFailStreak++;
        paintGoals();
        toast('打歌未成立（准确 ' + Math.round(result.accuracy * 100) + '%）· 结算面板按 R 再试', 'bad', 4200);
      }
    },
  });
}

/** 写入本岛打歌参数（rhythm.cfg 是全局单例，见 docs §3 的约定） */
function applyRhythmCfg(cfg) {
  if (!rhythm) return;
  const r = cfg.rhythm;
  let bpm = r.bpm;
  let passAcc = r.passAcc;
  // §3.3 / §4.3 软保底：连败 2 次后放宽（预览里只做最小实现）
  if (rt && rt.rhythmFailStreak >= 2) {
    if (cfg.key === 'a') { passAcc = 0.5; }
    if (cfg.key === 'b') { bpm = 118; }
  }
  rhythm.cfg.passAcc = passAcc;
  rhythm.cfg.approach = r.approach;
  return { bpm, passAcc, approach: r.approach };
}

function restoreRhythmCfg() {
  if (!rhythm) return;
  rhythm.cfg.bpm = RHYTHM_CFG_DEFAULTS.bpm;
  rhythm.cfg.duration = RHYTHM_CFG_DEFAULTS.duration;
  rhythm.cfg.passAcc = RHYTHM_CFG_DEFAULTS.passAcc;
  rhythm.cfg.approach = RHYTHM_CFG_DEFAULTS.approach;
}

function startRhythm() {
  if (!rt) return;
  if (!rt.puzzle.solved) { toast('先解开本岛机关，打歌才会解锁', 'bad'); return; }
  if (rhythm.isActive()) return;
  const cfg = rt.cfg;
  const tuned = applyRhythmCfg(cfg);
  const res = rhythm.start({ girl: cfg.rhythm.girl, island: cfg.rhythm.island || cfg.key, trackId: cfg.rhythm.trackId, bpm: tuned.bpm, duration: cfg.rhythm.duration, seed: cfg.id });
  if (res && res.ok === false) {
    restoreRhythmCfg();
    toast('打歌没能开始：' + (res.reason || 'unknown'), 'bad');
    return;
  }
  el.prompt.hidden = true;
  el.prompt.classList.remove('is-on');
  toast(cfg.rhythm.label + ' · ' + tuned.bpm + ' BPM / ' + cfg.rhythm.duration + 's · 通关需准确 ≥ ' + Math.round(tuned.passAcc * 100) + '%', '', 2200);
}

/* ============================================================================
   十六、输入
   ========================================================================== */
const SEQ_KEYS = { 1: 1, 2: 2, 3: 3, a: 1, s: 2, d: 3 };

function onKeyDown(e) {
  const k = (e.key || '').toLowerCase();

  if (rhythm && rhythm.isActive()) {
    const st = rhythm.state();
    if (k === 'escape' && st.phase === 'result') {
      e.preventDefault();
      rhythm.close();
      restoreRhythmCfg();
      paintGoals();
      toast('已离开打歌', '');
    }
    return;
  }
  if (k === 'escape') return;
  if (e.repeat) { keys.add(k); return; }

  // 顺序门：站在唱片机/门前时，1/2/3 与 A/S/D 都当输入，且不参与移动
  if (rt && rt.puzzle.kind === 'sequence' && !rt.puzzle.solved && SEQ_KEYS[k] !== undefined) {
    const near = nearestHotspot();
    if (near && near.h.kind === 'puzzle') {
      e.preventDefault();
      onSequenceKey(SEQ_KEYS[k]);
      return;
    }
  }

  keys.add(k);

  if (k === 'e') {
    const near = nearestHotspot();
    if (!near) return;
    if (near.h.kind === 'exit') requestTeleport();
    else if (near.h.kind === 'rhythm') startRhythm();
    else onPuzzleInteract();
  }
}

function onKeyUp(e) {
  keys.delete((e.key || '').toLowerCase());
}

function onPointerDown(e) {
  if (e.button !== 0 && e.button !== 2) return;
  dragging = true;
  lastPointer.x = e.clientX;
  lastPointer.y = e.clientY;
  canvas.classList.add('is-dragging');
  if (canvas.setPointerCapture) { try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* 忽略 */ } }
}
function onPointerMove(e) {
  if (!dragging) return;
  const dx = e.clientX - lastPointer.x;
  const dy = e.clientY - lastPointer.y;
  lastPointer.x = e.clientX;
  lastPointer.y = e.clientY;
  cam.yaw -= dx * 0.0042;
  cam.pitch = clamp(cam.pitch + dy * 0.0032, CAM_LIMITS.pitchMin, CAM_LIMITS.pitchMax);
}
function onPointerUp() {
  dragging = false;
  canvas.classList.remove('is-dragging');
}
function onWheel(e) {
  e.preventDefault();
  cam.dist = clamp(cam.dist * (1 + e.deltaY * 0.0012), CAM_LIMITS.distMin, CAM_LIMITS.distMax);
}

/* ============================================================================
   十七、主循环
   ========================================================================== */
let markerClock = 0;
function tick() {
  const dt = Math.min(clock.getDelta(), 0.1);
  markerClock += dt;

  stepTweens(dt);
  updateMovement(dt);
  updateCamera(1);

  if (rt) {
    const near = nearestHotspot();
    for (let i = 0; i < rt.markers.length; i++) {
      const m = rt.markers[i];
      const h = m.hotspot;
      m.gem.rotation.y += dt * 0.9;
      m.gem.position.y = 1.5 + Math.sin(markerClock * 2 + i) * 0.08;
      m.ring.rotation.z += dt * 0.35;
      const isNear = near && near.h === h;
      const pulse = 0.75 + Math.sin(markerClock * 3 + i) * 0.25;
      m.ringMat.opacity = (h.done ? 0.4 : 0.7) * (isNear ? 1 : 0.65) * pulse;
      m.gemMat.emissiveIntensity = h.done ? 1.1 : (isNear ? 3.0 : 1.8) * pulse;
    }
  }

  // 机关节拍指示
  if (rt && rt.puzzle.kind === 'beat' && !rt.puzzle.solved) {
    const b = beatInfo();
    const hot = b.inPerfect ? 2 : b.inGood ? 1 : 0;
    const p = clamp(b.phase, 0, 1);
    const s = hot === 2 ? 1.45 : hot === 1 ? 1.15 : 0.85;
    el.beatDot.style.transform = 'scale(' + (s * (1 - p * 0.2)).toFixed(3) + ')';
    el.beatDot.style.opacity = hot ? '1' : String(0.3 + 0.35 * (1 - Math.min(p, 1 - p) * 2));
    el.beat.classList.toggle('is-hit', hot > 0);
  }

  updatePrompt();

  app.hudTimer += dt;
  if (app.hudTimer > 0.25) {
    app.hudTimer = 0;
    if (rt) {
      const load = app.loads[rt.cfg.key];
      if (load && load.ok) el.glb.textContent = 'GLB ' + fmtMB(load.bytes);
    }
  }

  if (rhythm && rhythm.isActive()) rhythm.update(dt);

  if (renderer && scene && camera) renderer.render(scene, camera);
  app.ready = true;
}

/* ============================================================================
   十八、启动
   ========================================================================== */
async function boot() {
  initThree();
  initRhythm();
  // task-18：输入模式检测（写 html[data-input] 供 CSS 提示互斥）+ 触屏虚拟控件
  // （仅 touch 模式挂到 #isl-layer；虚拟键派发真 KeyboardEvent，走既有 onKeyDown，零逻辑改动）
  inputMode.init();
  attachTouchControlsIfTouch(layerEl);

  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  canvas.addEventListener('pointerdown', onPointerDown);
  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('wheel', onWheel, { passive: false });
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());

  renderer.setAnimationLoop(tick);

  const params = new URLSearchParams(location.search);
  const startKey = params.get('island') || 'a';
  await enterIsland(BY_KEY[startKey] ? startKey : 'a');
}

/* ============================================================================
   十九、调试 / QA 口
   ========================================================================== */
function snapshot() {
  const near = rt ? nearestHotspot() : null;
  const info = near ? promptFor(near.h) : null;
  return {
    ready: app.ready,
    island: app.islandKey,
    order: rt ? rt.cfg.order : 0,
    title: rt ? rt.cfg.title : '',
    loading: app.loading,
    busy: app.busy,
    fade: app.fade,
    teleportPhase: app.teleportPhase,
    progress: app.progress,
    player: player ? { x: +player.position.x.toFixed(2), y: +player.position.y.toFixed(2), z: +player.position.z.toFixed(2) } : null,
    camera: { yaw: +cam.yaw.toFixed(3), pitch: +cam.pitch.toFixed(3), dist: +cam.dist.toFixed(2) },
    near: near ? { kind: near.h.kind, label: near.h.label, dist: +near.d.toFixed(2), bound: !!near.h.bound, anchor: near.h.anchor || null } : null,
    prompt: info ? info.text : null,
    promptVisible: !el.prompt.hidden,
    hotspots: rt ? rt.hotspots.map((h) => ({
      kind: h.kind, label: h.label, bound: !!h.bound, anchor: h.anchor || null,
      x: +h.pos.x.toFixed(2), z: +h.pos.z.toFixed(2), y: +h.pos.y.toFixed(2), radius: h.radius, done: !!h.done,
    })) : [],
    puzzle: rt ? {
      kind: rt.puzzle.kind,
      title: rt.cfg.puzzle.title,
      solved: rt.puzzle.solved,
      steps: rt.puzzle.steps.map((s) => ({ label: s.label, done: s.done })),
      hits: rt.puzzle.hits.length,
      lastHit: rt.puzzle.lastHit,
      presses: rt.puzzle.presses,
      missStreak: rt.puzzle.missStreak,
      seqProgress: rt.puzzle.seqProgress,
      attempts: rt.puzzle.attempts,
      sequence: rt.cfg.puzzle.sequence || null,
    } : null,
    beat: rt && rt.puzzle.kind === 'beat' && !rt.puzzle.solved ? beatInfo() : null,
    rhythmActive: !!(rhythm && rhythm.isActive()),
    rhythm: rhythm ? rhythm.state() : null,
    rhythmCfg: rhythm ? { bpm: rhythm.cfg.bpm, duration: rhythm.cfg.duration, passAcc: rhythm.cfg.passAcc, approach: rhythm.cfg.approach } : null,
    rhythmTarget: rt ? { bpm: rt.cfg.rhythm.bpm, duration: rt.cfg.rhythm.duration, passAcc: rt.cfg.rhythm.passAcc, approach: rt.cfg.rhythm.approach } : null,
    rhythmFailStreak: rt ? rt.rhythmFailStreak : 0,
    cleared: rt ? rt.cleared : false,
    spotsSource: rt ? rt.spots.source : null,
    spotsBound: rt ? rt.spots.boundCount + '/3' : null,
    anchorsStatus,
    meshes: rt ? rt.meshes : 0,
    triangles: rt ? rt.triangles : 0,
    arrive: rt ? { x: +rt.spots.arrive.x.toFixed(2), z: +rt.spots.arrive.z.toFixed(2) } : null,
    loads: app.loads,
    teleports: app.teleports.slice(),
    gpu: renderer ? { geometries: renderer.info.memory.geometries, textures: renderer.info.memory.textures, calls: renderer.info.render.calls } : null,
    lastError: app.lastError,
  };
}

/** 把角色瞬移到某个交互点（等价于玩家自己走过去，只省步行时间） */
function warpTo(kind, index = 0) {
  if (!rt || app.loading) return { ok: false, reason: 'not_ready' };
  const list = rt.hotspots.filter((h) => h.kind === kind);
  const h = list[index] || list[0];
  if (!h) return { ok: false, reason: 'no_such_hotspot' };
  let x = h.pos.x;
  let z = h.pos.z;
  const r = Math.hypot(x, z);
  if (r > WALK_RADIUS) { x = (x / r) * WALK_RADIUS; z = (z / r) * WALK_RADIUS; }
  player.position.set(x, 0, z);
  cam.target.set(x, 1.15, z);
  updateCamera(1);
  const near = nearestHotspot();
  return {
    ok: true,
    warped: { kind, index },
    nearest: near ? { kind: near.h.kind, dist: +near.d.toFixed(2), anchor: near.h.anchor || null } : null,
    prompt: near ? promptFor(near.h).text : null,
  };
}

window.__islands = {
  version: 'phase5-preview-v2',
  state: snapshot,
  warpTo,
  beat: () => (rt ? beatInfo() : null),
  rhythm: () => (rhythm ? rhythm.state() : null),
  rhythmCfg: () => (rhythm ? { passAcc: rhythm.cfg.passAcc, approach: rhythm.cfg.approach } : null),
  anchors: () => ({ status: anchorsStatus, index: anchorsIndex }),
  gpu: () => (renderer ? { geometries: renderer.info.memory.geometries, textures: renderer.info.memory.textures } : null),
  islands: ISLANDS.map((c) => ({
    key: c.key, order: c.order, id: c.id, title: c.title,
    bpm: c.rhythm.bpm, duration: c.rhythm.duration, passAcc: c.rhythm.passAcc, approach: c.rhythm.approach,
    glb: c.glb, webGlb: c.webGlb,
    puzzle: { kind: c.puzzle.kind, title: c.puzzle.title, anchor: c.puzzle.anchor, sequence: c.puzzle.sequence || null },
    rhythmAnchor: c.rhythm.anchor, next: c.next,
  })),
};

boot().catch((e) => {
  console.error('[islands] 启动失败', e);
  showFatal('启动失败：' + (e && e.message ? e.message : String(e)));
});
