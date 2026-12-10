/**
 * ============================================================================
 * adventure/island_scenes.js —— 四岛关卡运行时（Phase 6，task-12）
 * ----------------------------------------------------------------------------
 * 定位：把 `adventure/islands.js`（独立预览页）里已经跑通的那套「按岛懒加载 GLB
 *       + dispose + 锚点绑定 + 光路传送」搬进 adventure 主流程，做成一个**可被外部
 *       驱动**的模块：
 *
 *         const islands = createIslandScenes({ renderer, domHost, onExit });
 *         await islands.enter('a');        // 进 A 岛（懒加载 GLB）
 *         islands.update(dt);              // 主循环每帧（由 index.js 的 frame 调）
 *         renderer.render(islands.scene, islands.camera);
 *         islands.leave();                 // 离开并把 GLB 几何/贴图全部释放
 *
 * 为什么不直接 import islands.js：
 *   那个文件是**自启动页面**（import 即 boot、自带 renderer/canvas/输入），没有 export；
 *   本模块是把它里面的 loader / dispose / 锚点 / 传送算法抽出来（同源同算法，逐条对齐），
 *   打歌仍然 import 现成的 adventure/rhythm_stage.js，不重写任何引擎。
 *
 * 坐标口径（与 islands.js / interaction_anchors.json 一致）：
 *   anchors.pos = [x, 纵深 y, 高度 z]（引擎侧未取反）；
 *   本模块 anchorToWorld() 一律 three.x = pos[0]、three.y = pos[2]、three.z = **-pos[1]**；
 *   `world_pos` 已是 [x, z, -y] 口径，可直接用（二选一，别混）。
 * ========================================================================== */

import * as THREE from '../vendor/three.module.js';
import { GLTFLoader } from '../vendor/GLTFLoader.js';
import { createRhythmStage } from './rhythm_stage.js';
import { createInteraction3D } from './ui3d.js';
import { createTriggers } from './triggers.js';
import { createDialogue } from './dialogue.js';
import { ISLAND_SCRIPTS } from './island_scripts.js';
import { ACT_SCRIPTS } from './lore.js';
import { createBgmTracks, sceneOfIsland } from './bgm_tracks.js';

/* ============================================================================
   一、四岛数据（数值来自 docs/island_gameplay_design.md）
   ========================================================================== */
export const ISLAND_ORDER = ['a', 'b', 'c', 'd'];

const ISLANDS = {
  a: {
    key: 'a', order: 1, id: 'island_a_library', title: 'A 学者岛 · 失声图书馆', short: '学者岛',
    glb: 'models/scenes/island_a_library.glb',
    webGlb: 'models/scenes/web/island_a.web.glb',
    layout: 'models/scenes/layout/island_a_library.json',
    checks: 'models/scenes/_checks_island_a_library.json',
    bg: 0x0a1018, accent: 0x6fe6ff, next: 'b',
    camera: { yaw: Math.PI, pitch: 0.36, dist: 9.5 },
    rhythm: { girl: 'luxi', bpm: 96, duration: 24, approach: 2.6, passAcc: 0.55 },
  },
  b: {
    key: 'b', order: 2, id: 'island_b_street', title: 'B 市井岛 · 街角舞台', short: '市井岛',
    glb: 'models/scenes/island_b_street.glb',
    webGlb: 'models/scenes/web/island_b.web.glb',
    layout: 'models/scenes/layout/island_b_street.json',
    checks: 'models/scenes/_checks_island_b_street.json',
    bg: 0x120c1c, accent: 0xffb46b, next: 'c',
    camera: { yaw: Math.PI, pitch: 0.32, dist: 9.0 },
    rhythm: { girl: 'aliu', bpm: 128, duration: 36, approach: 2.2, passAcc: 0.6 },
  },
  c: {
    key: 'c', order: 3, id: 'island_c_tavern', title: 'C 休整岛 · 回声酒馆', short: '休整岛',
    glb: 'models/scenes/island_c_tavern.glb',
    webGlb: 'models/scenes/web/island_c.web.glb',
    layout: 'models/scenes/layout/island_c_tavern.json',
    checks: 'models/scenes/_checks_island_c_tavern.json',
    bg: 0x160e12, accent: 0xffd27f, next: 'd',
    camera: { yaw: Math.PI, pitch: 0.34, dist: 9.2 },
    rhythm: { girl: 'lingyue', bpm: 108, duration: 30, approach: 2.4, passAcc: 0.55 },
  },
  d: {
    key: 'd', order: 4, id: 'island_d_ruins', title: 'D 终局岛 · 遗迹乐台', short: '终局岛',
    glb: 'models/scenes/island_d_ruins.glb',
    webGlb: 'models/scenes/web/island_d.web.glb',
    layout: 'models/scenes/layout/island_d_ruins.json',
    checks: 'models/scenes/_checks_island_d_ruins.json',
    bg: 0x0b0d16, accent: 0xb8a6ff, next: 'a',
    camera: { yaw: Math.PI, pitch: 0.36, dist: 9.8 },
    // Boss 段落按 rhythm_stage 能力近似（单 BPM、duration 上限 45s），见交付报告「已知限制」
    rhythm: { girl: 'lingyue', bpm: 96, duration: 45, approach: 1.8, passAcc: 0.65 },
  },
};

const ANCHORS_URL = 'models/scenes/layout/interaction_anchors.json';
const RHYTHM_CFG_DEFAULTS = { bpm: 128, duration: 36, passAcc: 0.6, approach: 2.2 };
// 到达触发盒兜底值（锚点表读不到时用；与 anchors.binds.box_three 的 three 侧口径一致）
const ARRIVE_BOX_FALLBACK = {
  a: [[-3, 0, -7.6], [3, 2.6, -5.4]],
  b: [[-3.2, 0, -7.8], [3.2, 2.6, -5.6]],
  c: [[-2.6, 0, -7.4], [2.6, 2.6, -5.2]],
  d: [[-3, 0, -7.8], [3, 2.6, -5.6]],
};

const MOVE_SPEED = 4.2;
const SPRINT_SPEED = 6.8;
const WALK_RADIUS = 7.0;
const PLAYER_HEIGHT = 1.7;
const PLAYER_RADIUS = 0.34;
const JUMP_SPEED = 6.4;      // 与主世界 controller 一致
const GRAVITY = -18;
const JUMP_CUT = 0.45;       // 松空格短跳系数
const TURN_SPEED = 2.6;      // A/D 原地转身角速度（与主世界一致）
const CAM_ZOOM_SPEED = 7.0;  // W/S 相机远近速度

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fmtMB = (b) => (b / (1024 * 1024)).toFixed(1) + ' MB';

/** anchors 的 pos（引擎侧未取反）→ three.js 世界坐标 */
export function anchorToWorld(pos, height) {
  return {
    x: Number(pos[0]) || 0,
    y: Number(height !== undefined ? height : pos[2]) || 0,
    z: -(Number(pos[1]) || 0),
  };
}

/* ============================================================================
   二、运行时
   ========================================================================== */
/** 玩家外观 GLB（与主世界同一套律析 rig） */
const PLAYER_ANIM_URLS = {
  idle: 'models/rigged/luxi_idle_animation.glb',
  walk: 'models/rigged/luxi_walk_animation.glb',
  jump: 'models/rigged/luxi_jump_animation.glb',
};

/**
 * idle GLB 的模块级预加载 Promise。
 * 为什么放在模块级：四岛运行时是**首次进岛**才创建的，若等到那时才加载 19MB 模型，
 * 玩家会以胶囊体跑上十几秒。挂载四岛时（还在主世界）就先预加载，进岛时直接复用解析结果。
 */
const playerIdleGltfPromises = {};
function selectedPlayerLook() {
  try { return localStorage.getItem('bn_adv_player_look') === 'cyber' ? 'cyber' : 'stage'; } catch (e) { return 'stage'; }
}
export function prefetchIslandsPlayerModel(look = selectedPlayerLook()) {
  if (playerIdleGltfPromises[look]) return playerIdleGltfPromises[look];
  const url = look === 'cyber' ? 'models/generated/graft_luxi_outfit.glb' : PLAYER_ANIM_URLS.idle;
  playerIdleGltfPromises[look] = new Promise((resolve) => {
    try {
      new GLTFLoader().load(url, (g) => resolve(g || null), undefined, () => resolve(null));
    } catch (e) {
      resolve(null);
    }
  });
  return playerIdleGltfPromises[look];
}

/**
 * @param {object} opts
 * @param {THREE.WebGLRenderer} opts.renderer  主流程的 renderer（不新建，避免第二个 GL context）
 * @param {HTMLElement} opts.domHost           岛内 HUD/遮罩挂载点（由 integration 提供）
 * @param {(reason?:string)=>void} [opts.onExit]          离开四岛回主世界时回调
 * @param {(evt:object)=>void} [opts.onEvent]             事件出口（给 integration 接 triggers/dialogue/save）
 * @param {(text:string,kind?:string,ms?:number)=>void} [opts.onToast]  提示文案出口
 */
export function createIslandScenes(opts = {}) {
  const {
    renderer,
    domHost = document.body,
    onExit = null,
    onEvent = null,
    onToast = null,
  } = opts;

  /* ---------- 场景 / 相机（独立于主世界） ---------- */
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(46, 1, 0.1, 400);
  camera.position.set(0, 6, -14);

  const hemi = new THREE.HemisphereLight(0xbfe9ff, 0x0b1220, 1.2);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight(0xfff0d0, 2.6);
  sun.position.set(9, 15, 7);
  scene.add(sun);
  const fill = new THREE.DirectionalLight(0x7fb0ff, 0.8);
  fill.position.set(-8, 7, -9);
  scene.add(fill);

  /* ---------- 场景背景音乐（ElevenLabs 器乐循环；缺文件静默降级） ---------- */
  const bgm = createBgmTracks();

  /* ---------- 玩家（简化胶囊，与 islands.js 预览一致的手感） ---------- */
  const player = new THREE.Group();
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
  const footRingMat = new THREE.MeshBasicMaterial({ color: 0x9fe8ff, transparent: true, opacity: 0.55, side: THREE.DoubleSide, depthWrite: false });
  const footRing = new THREE.Mesh(new THREE.RingGeometry(0.5, 0.62, 32), footRingMat);
  footRing.rotation.x = -Math.PI / 2;
  footRing.position.y = 0.03;
  player.add(footRing);
  const lamp = new THREE.PointLight(0x9fe8ff, 16, 9, 2);
  lamp.position.set(0, 1.5, 0);
  player.add(lamp);
  const playerHolder = new THREE.Group();
  playerHolder.name = 'islands_player';
  playerHolder.add(player);
  scene.add(playerHolder);

  // 玩家外观：优先加载律析带动画模型（与主世界同一套 rig / 同一批 GLB），
  // 胶囊体只作为加载完成前的兜底。加载完成后隐藏胶囊主体与鼻子，保留脚下光环与点光源。
  // GLB 在挂载四岛时就由 prefetchIslandsPlayerModel() 预加载，这里直接复用同一个 Promise。
  const playerModel = {
    ready: false,
    loading: false,
    obj: null,
    holder: null,
    mixer: null,
    clips: {},
    current: null,
    pending: null,
    capsuleParts: [body, nose],
  };
  // 岛内跳跃状态（地面高度按 0 计；岛内暂无高低差地形）
  let playerVelY = 0;
  let playerOnGround = true;
  let jumpBufferTimer = 0;
  let jumpCutDone = false;

  /** 加载律析模型（一次），失败静默保留胶囊 */
  async function ensurePlayerModel() {
    const pm = playerModel;
    const look = selectedPlayerLook();
    if ((pm.ready && pm.look === look) || pm.loading) return;
    pm.loading = true;
    try {
      const gltf = await prefetchIslandsPlayerModel(look);
      if (!gltf || !gltf.scene) return;
      const obj = gltf.scene;
      // 归一化到 1.7m 并把脚底对齐到 y=0（与主世界 normalizeTo 同一套口径）。
      // 缓存的 gltf.scene 会被多次运行时复用，只归一化一次，否则第二次会把缩放重置。
      if (!obj.userData.__islandsNormalized) {
        obj.updateMatrixWorld(true);
        const box = new THREE.Box3().setFromObject(obj);
        const size = box.getSize(new THREE.Vector3());
        const s = PLAYER_HEIGHT / Math.max(size.y || 1, 0.0001);
        obj.scale.setScalar(s);
        obj.updateMatrixWorld(true);
        const b2 = new THREE.Box3().setFromObject(obj);
        obj.position.x -= (b2.min.x + b2.max.x) / 2;
        obj.position.z -= (b2.min.z + b2.max.z) / 2;
        obj.position.y -= b2.min.y;
        obj.userData.__islandsNormalized = true;
      }
      // 贴图颜色空间纠正（否则 image-to-3D 贴图会发黑）
      obj.traverse((o) => {
        if (!o.isMesh && !o.isSkinnedMesh) return;
        const mats = Array.isArray(o.material) ? o.material : (o.material ? [o.material] : []);
        for (const m of mats) {
          if (m && m.map) {
            m.map.colorSpace = THREE.SRGBColorSpace;
            m.map.needsUpdate = true;
          }
        }
      });
      const holder = new THREE.Group();
      holder.add(obj);
      if (pm.mixer) pm.mixer.stopAllAction();
      if (pm.holder) player.remove(pm.holder);
      pm.clips = {};
      pm.current = null;
      player.add(holder);
      pm.look = look;
      pm.obj = obj;
      pm.holder = holder;
      pm.mixer = new THREE.AnimationMixer(obj);
      const idleClip = (gltf.animations || [])[0];
      if (idleClip) {
        const act = pm.mixer.clipAction(idleClip);
        act.setLoop(THREE.LoopRepeat, Infinity);
        act.play();
        pm.clips.idle = act;
        pm.current = 'idle';
      }
      for (const part of pm.capsuleParts) { if (part) part.visible = false; }
      pm.ready = true;
      console.log('[islands] 玩家模型已换成律析带动画模型');
    } catch (e) {
      console.warn('[islands] 玩家模型加载失败:', e && e.message);
    } finally {
      pm.loading = false;
    }
  }

  /** 切换玩家动画（idle / walk / jump），按需懒加载对应 GLB */
  async function setPlayerClip(name) {
    const pm = playerModel;
    if (!pm.ready || pm.current === name || pm.pending === name) return;
    if (pm.clips[name]) {
      for (const [k, act] of Object.entries(pm.clips)) {
        if (k === name) { act.reset(); act.setEffectiveWeight(1); act.play(); }
        else act.fadeOut(0.18);
      }
      pm.current = name;
      return;
    }
    const url = PLAYER_ANIM_URLS[name];
    if (!url) return;
    pm.pending = name;
    const mixer = pm.mixer;
    try {
      const gltf = await new Promise((resolve) => {
        new GLTFLoader().load(url, resolve, undefined, () => resolve(null));
      });
      if (pm.mixer !== mixer || !gltf || !gltf.animations || !gltf.animations.length) return;
      const act = mixer.clipAction(gltf.animations[0]);
      if (name === 'jump') {
        act.setLoop(THREE.LoopOnce, 1);
        act.clampWhenFinished = true;
      } else {
        act.setLoop(THREE.LoopRepeat, Infinity);
      }
      pm.clips[name] = act;
      for (const [k, a] of Object.entries(pm.clips)) {
        if (k === name) { a.reset(); a.setEffectiveWeight(1); a.play(); }
        else a.fadeOut(0.18);
      }
      pm.current = name;
    } finally {
      if (pm.pending === name) pm.pending = null;
    }
  }

  /* ---------- 相机轨道 ---------- */
  const cam = { yaw: Math.PI, pitch: 0.36, dist: 9.5, target: new THREE.Vector3(0, 1.1, 0) };
  const CAM_LIMITS = { pitchMin: 0.03, pitchMax: 1.25, distMin: 4.0, distMax: 18 };

  /* ---------- 状态 ---------- */
  const state = {
    active: false,
    key: null,
    loading: false,
    progress: 0,
    error: null,
    loads: {},          // key -> {url, source, ok, ms, bytes, meshes, triangles, anchors}
    teleports: [],      // [{from,to,ms,ok}]
    visited: [],        // 到过的岛（存档用）
    cleared: {},        // 已通关（打歌 pass）
    solved: {},         // 已解谜
  };

  let rt = null;              // 当前岛运行时
  let anchorsIndex = null;    // anchor id -> {...}
  let anchorsStatus = 'idle';
  let tweens = [];
  let markerClock = 0;

  /* --------------------------------------------------------------------------
     renderer 全局状态快照：toneMapping / exposure / outputColorSpace / shadowMap
     都是 renderer 级的，进岛可能想改、离岛必须还原，否则会把主世界画风带偏。
     用「整份快照 + 只还原被我们改过的字段」而不是逐项记忆，避免以后漏项。
     -------------------------------------------------------------------------- */
  const rendererSnapshot = { saved: false, values: {} };

  function saveRendererState() {
    if (!renderer || rendererSnapshot.saved) return;
    const v = {};
    v.toneMapping = renderer.toneMapping;
    v.toneMappingExposure = renderer.toneMappingExposure;
    v.outputColorSpace = renderer.outputColorSpace;
    v.shadowMapEnabled = renderer.shadowMap ? renderer.shadowMap.enabled : false;
    v.autoClear = renderer.autoClear;
    rendererSnapshot.values = v;
    rendererSnapshot.saved = true;
  }

  function restoreRendererState() {
    if (!renderer || !rendererSnapshot.saved) return;
    const v = rendererSnapshot.values;
    try {
      if (v.toneMapping !== undefined) renderer.toneMapping = v.toneMapping;
      if (v.toneMappingExposure !== undefined) renderer.toneMappingExposure = v.toneMappingExposure;
      if (v.outputColorSpace !== undefined) renderer.outputColorSpace = v.outputColorSpace;
      if (renderer.shadowMap && v.shadowMapEnabled !== undefined) renderer.shadowMap.enabled = v.shadowMapEnabled;
      if (v.autoClear !== undefined) renderer.autoClear = v.autoClear;
    } catch (e) { /* 忽略：还原失败不该阻塞离开 */ }
    rendererSnapshot.saved = false;
    rendererSnapshot.values = {};
  }

  /* ---------- DOM（岛内 HUD，挂 domHost） ---------- */
  const ui = {};
  function buildDom() {
    if (ui.root) return;
    const root = document.createElement('div');
    root.id = 'islands-main-layer';
    root.className = 'islands-main-layer';
    root.innerHTML = [
      '<header class="islm-hud">',
      '  <div class="islm-hud__left">',
      '    <div class="islm-hud__eyebrow">四岛 · 探索模式</div>',
      '    <div id="islm-title" class="islm-hud__title">载入中…</div>',
      '    <div id="islm-meta" class="islm-hud__meta"></div>',
      '  </div>',
      '  <div class="islm-hud__right">',
      '    <div id="islm-anchors" class="islm-anchors"></div>',
      '    <div class="islm-hud__keys"><b>方向键</b> 走位 · <b>A/D</b> 转身 · <b>W/S</b> 远近 · <b>空格</b> 跳 · <b>拖拽</b> 转身 · <b>E</b> 交互 · <b>Esc</b> 返回主世界</div>',
      '  </div>',
      '</header>',
      '<div id="islm-prompt" class="islm-prompt" hidden><i class="islm-prompt__key">E</i><span id="islm-prompt-text"></span></div>',
      '<div id="islm-toast" class="islm-toast" hidden></div>',
      '<div id="islm-loading" class="islm-loading">',
      '  <div class="islm-loading__card">',
      '    <div class="islm-loading__eyebrow">GLB · 按岛懒加载</div>',
      '    <div id="islm-loading-title" class="islm-loading__title">载入 学者岛</div>',
      '    <div class="islm-loading__bar"><i id="islm-loading-fill"></i></div>',
      '    <div id="islm-loading-meta" class="islm-loading__meta">0%</div>',
      '  </div>',
      '</div>',
      '<div id="islm-fade" class="islm-fade"></div>',
    ].join('');
    domHost.appendChild(root);
    ui.root = root;
    ui.title = root.querySelector('#islm-title');
    ui.meta = root.querySelector('#islm-meta');
    ui.anchors = root.querySelector('#islm-anchors');
    ui.prompt = root.querySelector('#islm-prompt');
    ui.promptText = root.querySelector('#islm-prompt-text');
    ui.toastEl = root.querySelector('#islm-toast');
    ui.loading = root.querySelector('#islm-loading');
    ui.loadingTitle = root.querySelector('#islm-loading-title');
    ui.loadingFill = root.querySelector('#islm-loading-fill');
    ui.loadingMeta = root.querySelector('#islm-loading-meta');
    ui.fade = root.querySelector('#islm-fade');
  }

  let toastTimer = 0;
  function toast(text, kind = '', ms = 2400) {
    if (typeof onToast === 'function') { try { onToast(text, kind, ms); } catch (e) { /* 忽略 */ } }
    if (!ui.toastEl) return;
    ui.toastEl.textContent = text;
    ui.toastEl.hidden = false;
    ui.toastEl.className = 'islm-toast is-on' + (kind ? ' is-' + kind : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { ui.toastEl.className = 'islm-toast'; ui.toastEl.hidden = true; }, ms);
  }

  function paintProgress(p, text) {
    state.progress = clamp(p, 0, 1);
    const pct = Math.round(state.progress * 100);
    if (ui.loadingFill) ui.loadingFill.style.width = pct + '%';
    if (ui.loadingMeta) ui.loadingMeta.textContent = text || (pct + '%');
  }

  function setLoading(on, title) {
    state.loading = !!on;
    if (!ui.loading) return;
    if (title && ui.loadingTitle) ui.loadingTitle.textContent = title;
    ui.loading.classList.toggle('is-hidden', !on);
  }

  function emit(evt) {
    if (typeof onEvent === 'function') {
      try { onEvent(evt); } catch (e) { console.warn('[islands] onEvent 异常:', e && e.message); }
    }
  }

  /* ---------- 数据：anchors / layout / checks ---------- */
  async function fetchJSON(url) {
    const res = await fetch(url, { cache: 'no-cache' });
    if (!res.ok) throw new Error('HTTP ' + res.status + ' · ' + url);
    return res.json();
  }

  async function loadAnchors() {
    if (anchorsStatus === 'ok' || anchorsStatus === 'fail') return anchorsIndex;
    try {
      const data = await fetchJSON(ANCHORS_URL);
      const map = {};
      for (const a of data.anchors || []) {
        if (!a || !a.id || !Array.isArray(a.pos)) continue;
        const w = anchorToWorld(a.pos);
        map[a.id] = {
          id: a.id, island: a.island, kind: a.kind, name: a.name || a.id,
          x: w.x, y: w.y, z: w.z, radius: Number(a.radius) || 2.2,
          binds: a.binds || {},
          // world_pos 已是 [x, z, -y]，作为交叉校验记录
          worldPos: a.world_pos || null,
        };
      }
      anchorsIndex = map;
      anchorsStatus = 'ok';
    } catch (e) {
      anchorsIndex = {};
      anchorsStatus = 'fail';
      console.warn('[islands] interaction_anchors.json 读取失败：', e && e.message);
    }
    return anchorsIndex;
  }

  /** 读本岛的落地点 / 出口（绑 checks 与 layout 的真实数值） */
  async function readSpots(cfg) {
    const anchors = await loadAnchors();
    let layout = null;
    let checks = null;
    try { layout = await fetchJSON(cfg.layout); } catch (e) { /* fallback */ }
    try { checks = await fetchJSON(cfg.checks); } catch (e) { /* fallback */ }

    let arrive = { x: 0, z: -6.4, bound: false };
    const yFrom = layout && layout.staff_path ? Number(layout.staff_path.y_from) : NaN;
    if (Number.isFinite(yFrom)) arrive = { x: 0, z: -yFrom, bound: true };

    let exit = { x: 0, z: 1.5, bound: false };
    const exitPos = checks && checks.staff_path && checks.staff_path.exit && checks.staff_path.exit.pos;
    if (Array.isArray(exitPos) && exitPos.length >= 2) {
      const w = anchorToWorld(exitPos, 0.55);
      exit = { x: w.x, z: w.z, bound: true };
    }

    const mine = Object.values(anchors).filter((a) => a.island === cfg.id);
    return { arrive, exit, anchors: mine, anchorsStatus, layout, checks };
  }

  /* ---------- GLB：web 优先 + 读头回退（与 islands.js 同算法） ---------- */
  async function sniffGLB(url) {
    let res;
    try { res = await fetch(url, { cache: 'no-store' }); } catch (e) { return { ok: false, reason: 'network' }; }
    if (!res.ok) return { ok: false, reason: 'http', status: res.status };
    if (!res.body || typeof res.body.getReader !== 'function') {
      const buf = new Uint8Array(await res.arrayBuffer());
      return parseGLBHeader(buf, res.status);
    }
    const reader = res.body.getReader();
    let buf = new Uint8Array(0);
    try {
      for (let i = 0; i < 512; i++) {
        const { done, value } = await reader.read();
        if (done) break;
        const merged = new Uint8Array(buf.length + value.length);
        merged.set(buf, 0);
        merged.set(value, buf.length);
        buf = merged;
        if (buf.length >= 20) {
          const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
          if (dv.getUint32(0, true) !== 0x46546c67) return { ok: false, reason: 'not-glb' };
          const jsonLen = dv.getUint32(12, true);
          if (jsonLen > 0 && buf.length >= 20 + jsonLen) return parseGLBHeader(buf.subarray(0, 20 + jsonLen), res.status);
        }
      }
    } catch (e) {
      return { ok: false, reason: 'read-error' };
    } finally {
      try { await reader.cancel(); } catch (e) { /* 忽略 */ }
    }
    return { ok: false, reason: 'short-read' };
  }

  function parseGLBHeader(bytes, status) {
    try {
      const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      if (dv.getUint32(0, true) !== 0x46546c67) return { ok: false, reason: 'not-glb' };
      const jsonLen = dv.getUint32(12, true);
      const json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLen)));
      return { ok: true, status, json, extensions: json.extensionsUsed || [] };
    } catch (e) {
      return { ok: false, reason: 'parse-error' };
    }
  }

  /** 实际要载哪个文件：web（8~12MiB，JPEG 1024²、无 Draco）优先，任何异常都回退原版 */
  async function resolveGLBUrl(cfg) {
    if (!cfg.webGlb) return { url: cfg.glb, source: 'original', note: 'no web' };
    const sniff = await sniffGLB(cfg.webGlb);
    if (!sniff.ok) return { url: cfg.glb, source: 'original', note: sniff.reason + (sniff.status ? ' HTTP ' + sniff.status : '') };
    const hasDraco = (sniff.extensions || []).indexOf('KHR_draco_mesh_compression') >= 0;
    if (hasDraco) return { url: cfg.glb, source: 'original', note: 'web 含 Draco 且无本地解码器' };
    return { url: cfg.webGlb, source: 'web', note: 'web', extensions: sniff.extensions };
  }

  function disposeObject3D(root) {
    if (!root) return;
    root.traverse((o) => {
      if (!o.isMesh) return;
      if (o.geometry) o.geometry.dispose();
      const mats = Array.isArray(o.material) ? o.material : (o.material ? [o.material] : []);
      for (const m of mats) {
        for (const k in m) {
          const v = m[k];
          if (v && v.isTexture && v.dispose) v.dispose();
        }
        if (m.dispose) m.dispose();
      }
    });
    if (root.parent) root.parent.remove(root);
  }

  async function loadIslandGLB(cfg) {
    const use = await resolveGLBUrl(cfg);
    console.info('[islands] GLB 实际路径：' + use.url + '（' + use.source + '）');
    const loader = new GLTFLoader();
    let lastErr = null;
    for (let attempt = 1; attempt <= 3; attempt++) {
      const t0 = performance.now();
      let bytes = 0;
      try {
        const gltf = await new Promise((resolve, reject) => {
          loader.load(
            use.url,
            resolve,
            (ev) => {
              if (ev && ev.lengthComputable && ev.total > 0) {
                bytes = ev.total;
                paintProgress(ev.loaded / ev.total, fmtMB(ev.total) + ' · ' + Math.round((ev.loaded / ev.total) * 100) + '%');
              }
            },
            (err) => reject(err || new Error('GLB 载入失败')),
          );
        });
        return { gltf, url: use.url, source: use.source, bytes, ms: Math.round(performance.now() - t0), attempts: attempt };
      } catch (err) {
        lastErr = err;
        if (attempt < 3) { paintProgress(0, '第 ' + attempt + ' 次失败，重试中…'); await sleep(300 * attempt); }
      }
    }
    throw lastErr || new Error('GLB 载入失败');
  }

  /* ---------- 锚点标记 ---------- */
  function makeMarker(color) {
    const g = new THREE.Group();
    const ringMat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.8, side: THREE.DoubleSide, depthWrite: false });
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.62, 0.88, 40), ringMat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.05;
    g.add(ring);
    const haloMat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.2, depthWrite: false });
    const halo = new THREE.Mesh(new THREE.CircleGeometry(0.9, 32), haloMat);
    halo.rotation.x = -Math.PI / 2;
    halo.position.y = 0.04;
    g.add(halo);
    const gemMat = new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 1.8, roughness: 0.3, metalness: 0.2 });
    const gem = new THREE.Mesh(new THREE.OctahedronGeometry(0.19, 0), gemMat);
    gem.position.y = 1.5;
    g.add(gem);
    const beamMat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.1, depthWrite: false, side: THREE.DoubleSide });
    const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, 2.4, 10, 1, true), beamMat);
    beam.position.y = 1.2;
    g.add(beam);
    return { group: g, ring, halo, gem, beam, ringMat, haloMat, gemMat, beamMat };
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

  /* ---------- 进入 / 离开 ---------- */
  async function enter(key) {
    const cfg = ISLANDS[key];
    if (!cfg) return { ok: false, reason: 'unknown_island:' + key };
    if (state.loading) return { ok: false, reason: 'busy' };

    buildDom();
    state.loading = true;
    state.error = null;
    if (ui.root) ui.root.classList.add('is-on');
    setLoading(true, '载入 ' + cfg.title);
    paintProgress(0, '读取 layout / anchors…');

    let spots;
    try {
      spots = await readSpots(cfg);
    } catch (e) {
      spots = { arrive: { x: 0, z: -6.4, bound: false }, exit: { x: 0, z: 1.5, bound: false }, anchors: [], anchorsStatus };
    }

    let loaded;
    try {
      loaded = await loadIslandGLB(cfg);
    } catch (err) {
      state.loading = false;
      state.error = 'GLB 载入失败：' + (err && err.message ? err.message : String(err));
      setLoading(true, '载入失败 · ' + cfg.short);
      paintProgress(0, state.error);
      return { ok: false, reason: 'load_failed', error: state.error };
    }

    const root = loaded.gltf.scene || loaded.gltf.scenes[0];
    root.name = cfg.id;
    // renderer 级状态先存旧值，再按岛内画风设（与 islands.js 预览页一致的观感）
    saveRendererState();
    try {
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.05;
    } catch (e) { /* 忽略 */ }
    scene.add(root);
    scene.background = new THREE.Color(cfg.bg);
    scene.fog = new THREE.Fog(cfg.bg, 30, 95);

    let meshes = 0;
    let triangles = 0;
    root.traverse((o) => {
      if (!o.isMesh) return;
      meshes++;
      const g = o.geometry;
      if (g) {
        const idx = g.index ? g.index.count : (g.attributes.position ? g.attributes.position.count : 0);
        triangles += Math.floor(idx / 3);
      }
    });

    // 锚点标记：每岛 5 条（arrive/puzzle/rhythm/story×2），全部出标记 → 无死锚点
    const markers = [];
    for (const a of spots.anchors) {
      const color = a.kind === 'rhythm' ? 0xffd27f : a.kind === 'puzzle' ? cfg.accent : 0x9fe8ff;
      const mk = makeMarker(color);
      mk.group.position.set(a.x, 0, a.z);
      mk.anchor = a;
      markers.push(mk);
      scene.add(mk.group);
    }

    rt = {
      cfg, root, spots, markers,
      meshes, triangles,
      enteredAt: performance.now(),
      lastInteract: null,
    };

    // 玩家落在光路入口端
    player.position.set(spots.arrive.x, 0, spots.arrive.z);
    // 朝向取本岛相机配置的 yaw（相机锁背后，二者同源）
    player.rotation.y = cfg.camera.yaw;
    // 岛内跳跃状态复位 + 首次进岛时开始加载律析模型（不阻塞进岛流程）
    playerVelY = 0;
    playerOnGround = true;
    jumpBufferTimer = 0;
    jumpCutDone = false;
    ensurePlayerModel();
    cam.yaw = cfg.camera.yaw;
    cam.pitch = cfg.camera.pitch;
    cam.dist = cfg.camera.dist;
    cam.target.set(spots.arrive.x, 1.1, spots.arrive.z);
    updateCamera(1);

    // M2-A 方案 B：岛内自建交互实例并登记本岛锚点（主世界 interaction 在岛内不可用：
    // update 随 frame 早退不跑、标签 group 绑主 scene、register 未暴露 —— 见 wireAnchors 注释）
    wireAnchors(spots);
    // 区域触发（A 岛抵达）：盒值取 binds.box_three，triggers 是岛内自建实例（见 wireTriggers 注释）
    wireTriggers(spots);

    state.key = key;
    state.active = true;
    state.loading = false;
    if (!state.visited.includes(key)) state.visited.push(key);
    state.loads[key] = {
      url: loaded.url, source: loaded.source, ok: true, ms: loaded.ms, bytes: loaded.bytes,
      meshes, triangles, attempts: loaded.attempts,
      anchors: spots.anchors.length, anchorsStatus: spots.anchorsStatus,
      arriveBound: spots.arrive.bound, exitBound: spots.exit.bound,
    };

    paintHud();
    paintProgress(1, fmtMB(loaded.bytes || 0));
    setLoading(false);
    toast(cfg.title + ' · ' + meshes + ' 网格 / ' + Math.round(triangles / 1000) + 'k 三角面 · ' + spots.anchors.length + ' 个锚点', '', 2600);
    emit({ type: 'island:enter', island: cfg.id, key });
    // 场景 BGM：进岛即起（同岛重复进入复用；音频缺失静默跳过）
    const sceneKey = sceneOfIsland(key);
    if (sceneKey) bgm.play(sceneKey);
    return { ok: true, key, meshes, triangles, anchors: spots.anchors.length, source: loaded.source };
  }

  /**
   * 离岛清理。
   * @param {string} [reason]
   * @param {object} [opts]
   * @param {boolean} [opts.internal] 岛内自己换岛（传送）时用：**不通知 integration**。
   *   为什么：integration.handleRuntimeExit 会把 engaged=false 并 detachInput()，
   *   而传送紧接着要 enter(next) 继续留在岛模式 —— 一旦通知，渲染接管和岛内键盘都被收回，
   *   表现就是"传送到下一岛后画面回主世界、按键没反应"（CDP 实测抓到的真 bug）。
   * @returns {{ok:boolean, reason?:string}}
   */
  function leave(reason = 'manual', opts = {}) {
    const internal = !!(opts && opts.internal);
    if (!state.active && !rt) return { ok: false, reason: 'not_active' };
    bgm.stop();                       // 离岛即停 BGM（内部传送会在 enter 里重新起）
    const key = state.key;
    disposeMarkers();
    if (rhythm && rhythm.isActive()) { try { rhythm.close(); } catch (e) { /* 忽略 */ } }
    restoreRhythmCfg();
    if (rt && rt.root) disposeObject3D(rt.root);
    if (rt && rt.root) scene.remove(rt.root);
    rt = null;
    // 岛内交互实例：离岛即释放（dispose 会 scene.remove(group)，重进由 wireAnchors 重建）
    if (interact3d) { try { interact3d.dispose(); } catch (e) { /* 忽略 */ } }
    interact3d = null;
    // 岛内触发器 / 对话：盒子与一次性状态属于「本次进入」，离岛清掉；对话开着先关（否则遮住下次进岛）
    if (trigArrivalId) { try { triggers.remove(trigArrivalId); } catch (e) { /* 忽略 */ } }
    trigArrivalId = null;
    try { triggers.reset(); } catch (e) { /* 忽略 */ }
    if (islandDialogue && islandDialogue.isOpen) { try { islandDialogue.close('external'); } catch (e) { /* 忽略 */ } }
    // 跨岛状态：顺序门、rhythm 待产旗标、DJ 覆盖，都不许带到下一岛
    seqPuzzle = null;
    rhythmPassFlag = null;
    rhythmOverride = null;
    state.active = false;
    state.key = null;
    scene.background = null;
    scene.fog = null;
    tweens = [];
    restoreRendererState();
    if (ui.root) ui.root.classList.remove('is-on');
    if (ui.prompt) { ui.prompt.hidden = true; ui.prompt.classList.remove('is-on'); }
    if (renderer && renderer.renderLists) renderer.renderLists.dispose();
    emit({ type: 'island:leave', island: key, reason });
    // 岛内传送（internal）不回调 onExit：integration 会据此收回 engaged/输入，导致新岛"活着但没接管"
    if (!internal && typeof onExit === 'function') { try { onExit(reason); } catch (e) { /* 忽略 */ } }
    return { ok: true };
  }

  /* ---------- 相机 / 移动 ---------- */
  function updateCamera(lerp = 1) {
    // 相机锁在角色背后：cam.yaw 与角色朝向同源，机位放在朝向的反方向。
    // 原来用 +sin/+cos 是「正面机位」，所以永远看不到背面。
    cam.yaw = player.rotation.y;
    const tgt = new THREE.Vector3(player.position.x, player.position.y + 1.15, player.position.z);
    cam.target.lerp(tgt, clamp(lerp, 0, 1));
    const cp = Math.cos(cam.pitch);
    camera.position.set(
      cam.target.x - Math.sin(cam.yaw) * cp * cam.dist,
      cam.target.y + Math.sin(cam.pitch) * cam.dist,
      cam.target.z - Math.cos(cam.yaw) * cp * cam.dist,
    );
    camera.lookAt(cam.target);
  }

  function resize(w, h) {
    const ww = w || (domHost && domHost.clientWidth) || window.innerWidth;
    const hh = h || (domHost && domHost.clientHeight) || window.innerHeight;
    camera.aspect = Math.max(0.3, ww / Math.max(1, hh));
    camera.updateProjectionMatrix();
  }

  /* ---------- 输入（只在岛内激活时生效；integration 负责挂/摘） ---------- */
  const keys = new Set();
  let dragging = false;
  const lastPointer = { x: 0, y: 0 };
  let pointerTarget = null;

  function bindPointer(el) {
    pointerTarget = el;
    if (!el) return;
    el.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    el.addEventListener('wheel', onWheel, { passive: false });
  }
  function unbindPointer() {
    if (pointerTarget) {
      pointerTarget.removeEventListener('pointerdown', onPointerDown);
      pointerTarget.removeEventListener('wheel', onWheel);
    }
    window.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('pointerup', onPointerUp);
    pointerTarget = null;
  }

  function onPointerDown(e) {
    if (!state.active) return;
    dragging = true;
    lastPointer.x = e.clientX;
    lastPointer.y = e.clientY;
  }
  function onPointerMove(e) {
    if (!dragging || !state.active) return;
    const dx = e.clientX - lastPointer.x;
    const dy = e.clientY - lastPointer.y;
    lastPointer.x = e.clientX;
    lastPointer.y = e.clientY;
    cam.pitch = clamp(cam.pitch + dy * 0.0032, CAM_LIMITS.pitchMin, CAM_LIMITS.pitchMax);
    // 相机锁背模式下，水平拖拽直接旋转「角色朝向」，相机随之跟到背后
    player.rotation.y -= dx * 0.0042;
    cam.yaw = player.rotation.y;
  }
  function onPointerUp() { dragging = false; }
  function onWheel(e) {
    if (!state.active) return;
    e.preventDefault();
    cam.dist = clamp(cam.dist * (1 + e.deltaY * 0.0012), CAM_LIMITS.distMin, CAM_LIMITS.distMax);
  }

  function onKeyDown(e) {
    if (!state.active) return;
    // 岛内按键不再漏到主世界：主世界的 window keydown（对话推进 / E / Q 等）也是冒泡阶段监听，
    // 不拦住的话「按 E 拾取」会同时触发主世界的交互判定（M2-A 冒烟里出现过双触发）。
    e.stopPropagation();
    const k = (e.key || '').toLowerCase();
    // 岛内对话打开时按键全部交给对话（映射与 index.js:2100-2112 同一套；用岛内实例，不碰主世界单例）
    if (islandDialogue && islandDialogue.isOpen) {
      if (k === 'escape') { e.preventDefault(); islandDialogue.close('external'); return; }
      if (k === '1' || k === '2' || k === '3') { e.preventDefault(); islandDialogue.move(k); return; }
      if (k === 'enter') { e.preventDefault(); islandDialogue.next(); return; }
      if (k === ' ' || k === 'spacebar') { islandDialogue.next(); return; }
      return;
    }
    // 顺序门开着时按键全交给门（A/S/D = 1/2/3，Esc 取消），避免边敲门边跑位
    if (seqPuzzle && feedSequenceKey(k)) { e.preventDefault(); return; }
    // 空格 = 跳跃（岛内对话/顺序门在前面的分支已经接管，不会走到这里）
    if (k === ' ') {
      e.preventDefault();
      if (!e.repeat) jumpBufferTimer = 0.12;
      return;
    }
    if (k === 'escape') { e.preventDefault(); leave('escape'); return; }
    if (e.repeat) { keys.add(k); return; }
    keys.add(k);
    if (k === 'e') {
      // M2-A：先走岛内 interaction 实例（走近+提示+按 E → onInteract → A_WIRING 分发表）；
      // 未注册进 interact3d 的锚点（传送出口、尚无线索的）回落到岛内原生 interact()。
      if (interact3d && interact3d.tryInteract()) return;
      interact();
    }
  }
  function onKeyUp(e) {
    const k = (e.key || '').toLowerCase();
    if (k === ' ' && !playerOnGround && playerVelY > 0 && !jumpCutDone) {
      // 可变跳跃高度：上升途中松开空格 → 短跳
      playerVelY *= 0.45;
      jumpCutDone = true;
    }
    keys.delete(k);
  }

  function attachInput(el) {
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    bindPointer(el);
  }
  function detachInput() {
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('keyup', onKeyUp);
    unbindPointer();
    keys.clear();
    dragging = false;
  }

  /* ---------- 交互 ---------- */
  function nearestAnchor() {
    if (!rt) return null;
    let best = null;
    let bestD = Infinity;
    for (const mk of rt.markers) {
      const a = mk.anchor;
      // 跳过被 interact3d 禁用（条件未满足）的锚点：
      // 否则底部提示会显示"可以交互"，而 E 的兜底路径 interact() 又会绕过 disabled 直接执行玩法。
      const rec = Array.isArray(interact3d && interact3d.items)
        ? interact3d.items.find((r) => r.id === a.id)
        : null;
      if (rec && rec.disabled) continue;
      const d = Math.hypot(player.position.x - a.x, player.position.z - a.z);
      const r = Math.max(2.2, a.radius + 0.4);
      if (d <= r && d < bestD) { best = { anchor: a, marker: mk, dist: d }; bestD = d; }
    }
    return best;
  }

  function promptFor(a) {
    if (!rt) return '';
    const next = ISLANDS[rt.cfg.next];
    if (a.id === 'anc_' + rt.cfg.key + '_arrive') return '光路出口 · 前往 ' + next.short;
    if (a.kind === 'puzzle') return a.binds && a.binds.puzzle ? '机关 · ' + (a.name || a.id) : '机关 · ' + (a.name || a.id);
    if (a.kind === 'rhythm') return '打歌 · ' + (a.name || a.id);
    return (a.name || a.id);
  }

  function interact() {
    const near = nearestAnchor();
    if (!near) return { ok: false, reason: 'nothing_near' };
    const a = near.anchor;
    rt.lastInteract = a.id;
    emit({ type: 'anchor:interact', island: rt.cfg.id, anchor: a.id, kind: a.kind, binds: a.binds, name: a.name });
    // 传送：站在本岛 arrive 锚点按 E → 下一座岛（A→B→C→D→A）
    if (a.id === 'anc_' + rt.cfg.key + '_arrive') {
      const from = rt.cfg.key;
      const to = rt.cfg.next;
      const t0 = performance.now();
      leave('teleport', { internal: true });   // 静默卸载：不通知 integration（见 leave 的 opts.internal）
      enter(to).then((r) => {
        state.teleports.push({ from, to, ms: Math.round(performance.now() - t0), ok: !!r.ok });
        emit({ type: 'island:teleport', from, to, ok: !!r.ok });
      });
      return { ok: true, action: 'teleport', to };
    }
    // ===== A 岛（island_a_library）=====
    // M2-A 接线分节：只处理 A 岛锚点，B/C/D 岛请加自己的分节，勿覆盖本段。
    if (rt.cfg.key === 'a' && A_WIRING[a.id]) {
      const r = A_WIRING[a.id](a, near);
      if (r) return r;
    }
    // ===== A 岛分节结束 =====

    toast(promptFor(a) + ' · 玩法接线中（milestone ③④）', '', 1600);
    return { ok: true, action: 'anchor', id: a.id };
  }

  // ===== A 岛（island_a_library）=====
  // M2-A 方案 B：岛内自建交互实例。
  // 为什么不用主世界的 interaction（index.js:1468）——三个硬理由（lead 已拍板）：
  //   ① 它是 index.js 内部闭包，register/unregister 未暴露（mountIslands 的 controller 不含）；
  //   ② 岛模式下 frame 整帧早退（:2269），它的 update（:2492）永不执行 → 即使暴露也选不中目标；
  //   ③ 它的标签 group 绑在主世界 scene（ui3d.js:319），渲染的是 islandsMode.scene → 标签画不出来。
  // 分工：interact3d 负责「走近 + 提示 + 按 E」；按 E 之后干什么 → A_WIRING 分发表。
  let interact3d = null;
  // 节拍锁解禁计数（wireAnchors 重建时归零）；register 返回的 rec 直接改 disabled 即解禁
  let metronomeHits = 0;
  let recSheet1 = null;
  let recSheet2 = null;
  let recDesk = null;

  /** 进岛时登记本岛锚点；离开由 leave() dispose，重进由本函数重建。 */
  function wireAnchors(spots) {
    if (interact3d) { try { interact3d.dispose(); } catch (e) { /* 忽略 */ } }
    interact3d = createInteraction3D(scene, { camera });  // cycleOnPress 不启用（lead 拍板：tier 已区分优先级）
    // 每次重建清空上一岛的 rec 引用与节拍计数（防 B/C/D 岛误用 A 岛闭包 / 解禁状态串岛）
    recSheet1 = null; recSheet2 = null; recDesk = null; metronomeHits = 0;
    if (!rt) return;
    // 按岛分派：A 岛分节在下（原样保留），B/C/D 各自一节（见下方 // ===== B/C/D 岛 =====）
    const islandKey = rt.cfg.key;
    if (islandKey === 'b') { wireB(spots); applyProgressGates('b'); checkAnchorDrift(spots); return; }
    if (islandKey === 'c') { wireC(spots); applyProgressGates('c'); checkAnchorDrift(spots); return; }
    if (islandKey === 'd') { wireD(spots); applyProgressGates('d'); checkAnchorDrift(spots); return; }
    const a = (spots.anchors || []).find((x) => x.id === 'anc_a_metronome');
    if (!a) return;
    // 交叉校验：world_pos（worldPos，[x,z,-y]）与 anchorToWorld(pos) 应一致，不一致以 world_pos 为准并告警
    const wp = Array.isArray(a.worldPos) ? a.worldPos : null;
    if (wp && (Math.abs(wp[0] - a.x) > 1e-4 || Math.abs(wp[1] - a.y) > 1e-4 || Math.abs(wp[2] - a.z) > 1e-4)) {
      console.warn('[island-a] world_pos 与 anchorToWorld 不一致', a.id, wp, [a.x, a.y, a.z]);
    }
    interact3d.register({
      id: 'anc_a_metronome',
      anchor: { x: wp ? wp[0] : a.x, y: wp ? wp[1] : a.y, z: wp ? wp[2] : a.z },
      radius: 2.4,
      tier: 'main',
      label: promptFor(a),
      // 以下字段透传进 rec（core 忽略未知字段，供 onInteract 与诊断读）
      island: a.island, kind: a.kind, binds: a.binds,
      onInteract: (rec) => {
        if (rt) emit({ type: 'anchor:interact', island: rt.cfg.id, anchor: rec.id, kind: rec.kind, binds: rec.binds, name: rec.labelText });
        const h = A_WIRING[rec.id];
        if (h) h(rec, null);
        return true;
      },
    });

    // 锚点元数据（binds 里的 requires / pickup / rhythm 参数）从锚点表取，读不到表就用字面值兜底
    const meta = (id) => (spots.anchors || []).find((x) => x.id === id) || null;
    // 坐标口径：与 metronome 一致，优先用锚点表的 world_pos（[x, z, -y]，three 侧真值），
    // 字面值只在表读不到时兜底 —— 否则锚点表一更新，这里的字面值会静默错位。
    const aWorld = (m, fb) => {
      const wp = m && Array.isArray(m.worldPos) ? m.worldPos : null;
      return (wp && wp.length >= 3)
        ? { x: Number(wp[0]) || 0, y: Number(wp[1]) || 0, z: Number(wp[2]) || 0 }
        : fb;
    };
    const mS1 = meta('anc_a_sheet_1');
    const mS2 = meta('anc_a_sheet_2');
    const mDesk = meta('anc_a_desk');

    // 2 条乐谱：初始禁用，节拍器命中后解禁。anchor 用 anchors.world_pos 的 three 侧真值
    // （a3_score_sheet 是悬浮件：layout z_offset 2.6/3.3，够不着，所以命中一次才降到 1.2m 可交互）
    recSheet1 = interact3d.register({
      id: 'anc_a_sheet_1',
      anchor: aWorld(mS1, { x: -1.9, y: 1.2, z: 0.2 }),
      radius: 1.8,
      tier: 'pickup',
      disabled: true,
      label: '悬浮乐谱 1',
      island: 'island_a_library', kind: 'puzzle', binds: mS1 ? mS1.binds : null,
      onInteract: (rec) => {
        const h = A_WIRING[rec.id];
        if (h) h(rec, null);
        return true;
      },
    });
    recSheet2 = interact3d.register({
      id: 'anc_a_sheet_2',
      anchor: aWorld(mS2, { x: 1.85, y: 1.2, z: 0.6 }),
      radius: 1.8,
      tier: 'pickup',
      disabled: true,
      label: '悬浮乐谱 2',
      island: 'island_a_library', kind: 'puzzle', binds: mS2 ? mS2.binds : null,
      onInteract: (rec) => {
        const h = A_WIRING[rec.id];
        if (h) h(rec, null);
        return true;
      },
    });
    // 书桌：3 次命中后解禁，触发本岛唯一一次打歌（听写关）
    recDesk = interact3d.register({
      id: 'anc_a_desk',
      anchor: aWorld(mDesk, { x: 3.6, y: 1.0, z: -0.4 }),
      radius: 2.4,
      tier: 'main',
      disabled: true,
      label: '读者书桌 · 听写关',
      island: 'island_a_library', kind: 'rhythm', binds: mDesk ? mDesk.binds : null,
      onInteract: (rec) => {
        const h = A_WIRING[rec.id];
        if (h) h(rec, null);
        return true;
      },
    });
    applyProgressGates('a');
  }

  /**
   * 进岛时按「已产出的进度旗标」恢复解禁状态。
   * 不加这一步的话：离岛/重进会把已完成的门重新锁上（A 的乐谱、B 的舞台、C 的唱机、
   * D 的乐台/钢琴全部被写成 disabled:true），玩家会以为进度丢了，只能重做一遍。
   */
  function applyProgressGates(key) {
    if (key === 'a') {
      if (!hasFlag('scene_a_metronome_done')) return;
      metronomeHits = 3;
      if (recSheet1) recSheet1.disabled = hasFlag('scene_a_sheet_1_picked');
      if (recSheet2) recSheet2.disabled = hasFlag('scene_a_sheet_2_picked');
      if (recDesk) recDesk.disabled = false;
      console.log('[islands] A 岛进度恢复：节拍器已完成');
      return;
    }
    if (key === 'b') {
      if (!hasFlag('scene_b_warmup_done')) return;
      bDrumHits = 4;
      bStageOpen = true;
      if (recs.anc_b_stage) recs.anc_b_stage.disabled = false;
      console.log('[islands] B 岛进度恢复：预热已完成');
      return;
    }
    if (key === 'c') {
      if (!hasFlag('scene_c_bar_talked')) return;
      if (recs.anc_c_player) recs.anc_c_player.disabled = false;
      if (recs.anc_c_chair) recs.anc_c_chair.disabled = false;
      console.log('[islands] C 岛进度恢复：已与聆月谈过');
      return;
    }
    if (key === 'd') {
      if (hasFlag('scene_d_gate_open') && recs.anc_d_ring) recs.anc_d_ring.disabled = false;
      if (hasFlag('scene_d_boss_clear') && recs.anc_d_piano) recs.anc_d_piano.disabled = false;
      console.log('[islands] D 岛进度恢复：gate=' + hasFlag('scene_d_gate_open') + ' boss=' + hasFlag('scene_d_boss_clear'));
    }
  }

  /** 命中数 → 解禁乐谱 1/2 与书桌。ui3d 的 core 每帧读 rec.disabled，改完下一帧就生效。 */
  function unlockAGates() {
    if (recSheet1 && metronomeHits >= 1 && recSheet1.disabled && !hasFlag('scene_a_sheet_1_picked')) {
      recSheet1.disabled = false;
      console.log('[a-finish] unlocked anc_a_sheet_1 (hits=' + metronomeHits + ')');
    }
    if (recSheet2 && metronomeHits >= 2 && recSheet2.disabled && !hasFlag('scene_a_sheet_2_picked')) {
      recSheet2.disabled = false;
      console.log('[a-finish] unlocked anc_a_sheet_2 (hits=' + metronomeHits + ')');
    }
    if (recDesk && metronomeHits >= 3 && recDesk.disabled) {
      recDesk.disabled = false;
      console.log('[a-finish] unlocked anc_a_desk (hits=' + metronomeHits + ')');
    }
  }

  // M2-A 第 2 刀：节拍锁（命中计数 → 解禁）+ 拾取 / 打歌入口。
  const A_WIRING = {
    anc_a_metronome(a) {
      console.log('[island-a] metronome interact');
      metronomeHits++;                                  // 规格：每命中一次 +1
      console.log('[a-finish] metronome hit', metronomeHits);
      unlockAGates();
      // 3 次命中 → 进度旗标 scene_a_metronome_done（sheet_1/2 与 desk 的 requires 依赖它）
      if (metronomeHits >= 3) setFlag('scene_a_metronome_done', 'anc_a_metronome');
      const left = metronomeHits >= 3 ? '书桌已解禁' : '再命中 ' + (3 - metronomeHits) + ' 次可解禁书桌';
      toast('巨型节拍器 · 第 ' + metronomeHits + ' 拍 · ' + left, '', 1600);
      return { ok: true, action: 'a-metronome', hits: metronomeHits, id: a.id };
    },
    anc_a_sheet_1(a) { return pickSheet(a, 1); },
    anc_a_sheet_2(a) { return pickSheet(a, 2); },
    anc_a_desk(a) { return startDeskRhythm(a); },
  };

  /** 乐谱拾取：拿一页 song_page，然后把该 rec 从可交互集里摘掉（防重复拾取） */
  function pickSheet(a, order) {
    const rec = order === 1 ? recSheet1 : recSheet2;
    // 先记「已拾取」再禁用：重进岛时 applyProgressGates 依据这个旗标保持禁用，
    // 否则重进后节拍器一敲，拾过的乐谱又会变回可交互 → 可无限重复拾取。
    setFlag(order === 1 ? 'scene_a_sheet_1_picked' : 'scene_a_sheet_2_picked', a.id);
    if (rec) rec.disabled = true;
    if (rt) emit({ type: 'anchor:pickup', island: rt.cfg.id, anchor: a.id, item: 'song_page', order });
    console.log('[a-finish] sheet pickup', a.id, 'order=' + order);
    toast('拾到乐谱 ' + order + ' / 3', '', 1400);
    return { ok: true, action: 'a-pickup', id: a.id, order };
  }

  /** 书桌听写关：开本岛 rhythm（已在打歌时不重开；失败可再按 E 重来） */
  function startDeskRhythm(a) {
    if (!rt) return { ok: false, reason: 'no_rt' };
    const r = applyRhythmCfg(rt.cfg);
    if (r.isActive()) return { ok: false, reason: 'rhythm_active' };
    const res = r.start({
      girl: rt.cfg.rhythm.girl,
      bpm: rt.cfg.rhythm.bpm,
      duration: rt.cfg.rhythm.duration,
      seed: rt.cfg.id,
    });
    console.log('[a-finish] desk rhythm start', res);
    if (res && res.ok) {
      bgm.duck(true);                 // 打歌自带歌曲：背景压到 22%
      emit({ type: 'rhythm:start', island: rt.cfg.id, anchor: a.id });
      toast('听写关 · 跟着律析复写', '', 1600);
    }
    return { ok: true, action: 'a-rhythm', id: a.id, started: !!(res && res.ok) };
  }
  // ===== A 岛分节结束 =====

  /* ==========================================================================
     B / C / D 岛（15 条锚点）
     --------------------------------------------------------------------------
     分工与 A 岛一致：interact3d 负责「走近 + 提示 + 按 E」；按 E 之后干什么 → HANDLERS。
     坐标一律 anchor 表的 world_pos（[x, z, -y]），radius/tier 按接线表；到达锚点不 register，
     走 triggers（见 wireTriggers）。
     为什么不把 15 条循环成一份 spec 表：qa_anchor_wiring 的 E1 是按 register 实参里的
     **字面量** id/tier/radius 解析的，换成 `reg(spec)` 会让它变成"0 条可解析 id"的弱证据。
     所以：register 字面量（坐标/半径/tier 是数据不是逻辑），玩法动作集中在 HANDLERS（数据驱动）。
     ========================================================================== */
  const HANDLERS = {};                 // 锚点 id → 按 E 之后干什么
  const recs = {};                     // 锚点 id → register 返回的 rec（解禁 = 直接改 rec.disabled）
  const dispatch = (rec) => { const h = HANDLERS[rec.id]; if (h) h(rec); return true; };
  const bindsOf = (spots, id) => { const m = (spots.anchors || []).find((x) => x.id === id); return m ? m.binds : null; };

  /**
   * B/C/D 的坐标是字面量（便于 QA 解析），这里与锚点表的 world_pos 对一次账：
   * 表更新了而代码没跟，就在 console 里喊出来，避免"静默错位"（A 岛 sheet/desk 已改成直接读 world_pos）。
   */
  function checkAnchorDrift(spots) {
    for (const id in recs) {
      const m = (spots.anchors || []).find((x) => x.id === id);
      if (!m || !Array.isArray(m.worldPos) || m.worldPos.length < 3) continue;
      const r = recs[id];
      const wp = m.worldPos;
      if (Math.abs(r.anchor.x - wp[0]) > 1e-4
        || Math.abs(r.anchor.y - wp[1]) > 1e-4
        || Math.abs(r.anchor.z - wp[2]) > 1e-4) {
        console.warn('[islands] 锚点字面值与 world_pos 不一致（表更新了但代码没跟）', id,
          [r.anchor.x, r.anchor.y, r.anchor.z], wp);
      }
    }
  }

  let rhythmPassFlag = null;           // 本次 rhythm 通关要产的进度旗标（onFinish 里消费）
  let rhythmOverride = null;           // DJ 台改过的 bpm/passAcc/approach（每次 start 用一次）

  /** 统一的打歌入口：所有岛走这里，保证 rhythm.cfg 用完即还原（红线①） */
  function startIslandRhythm(anchorId, passFlag) {
    if (!rt) return { ok: false, reason: 'no_rt' };
    const r = applyRhythmCfg(rt.cfg);
    if (r.isActive()) return { ok: false, reason: 'rhythm_active' };
    const o = rhythmOverride || {};
    if (o.passAcc) r.cfg.passAcc = o.passAcc;
    if (o.approach) r.cfg.approach = o.approach;
    rhythmPassFlag = passFlag || null;
    const res = r.start({
      girl: o.girl || rt.cfg.rhythm.girl,
      bpm: o.bpm || rt.cfg.rhythm.bpm,
      duration: o.duration || rt.cfg.rhythm.duration,
      seed: rt.cfg.id,
    });
    console.log('[islands] rhythm start', anchorId, JSON.stringify(res), 'passFlag=' + rhythmPassFlag);
    if (res && res.ok) {
      bgm.duck(true);
      emit({ type: 'rhythm:start', island: rt.cfg.id, anchor: anchorId });
    }
    return { ok: true, action: 'rhythm', id: anchorId, started: !!(res && res.ok) };
  }

  /* ---- 顺序门（C 岛黑胶 / D 岛竖琴）：按 E 进入，A/S/D = 1/2/3，与 parkour 三石碑线索同源 ---- */
  let seqPuzzle = null;                // { anchorId, seq, input, onDone, name }
  let cBarPending = false;             // 聆月对话进行中：关闭后才解锁唱机/餐椅
  const SEQ_KEY = { a: 1, s: 2, d: 3 };

  function startSequencePuzzle(anchorId, seq, name, onDone) {
    seqPuzzle = { anchorId, seq: seq.slice(), input: [], onDone, name };
    console.log('[islands] sequence puzzle start', anchorId, 'seq=' + seq.join(''));
    toast(name + ' · 用 A/S/D 敲出三音（Esc 取消）', '', 2200);
    return { ok: true, action: 'sequence-start', id: anchorId };
  }
  function cancelSequencePuzzle(reason) {
    if (!seqPuzzle) return false;
    console.log('[islands] sequence puzzle cancel', seqPuzzle.anchorId, reason || '');
    seqPuzzle = null;
    toast('顺序门已取消', '', 1200);
    return true;
  }
  /** 返回 true = 这个按键被顺序门消费掉了 */
  function feedSequenceKey(k) {
    if (!seqPuzzle) return false;
    if (k === 'escape') { cancelSequencePuzzle('escape'); return true; }
    const v = SEQ_KEY[k];
    if (!v) return true;                              // 门开着时吞掉其余键，避免边敲门边跑位
    seqPuzzle.input.push(v);
    const i = seqPuzzle.input.length - 1;
    if (seqPuzzle.seq[i] !== v) {
      console.log('[islands] sequence wrong', seqPuzzle.input.join(''));
      seqPuzzle.input = [];
      toast('音的次序不对 · 重来', '', 1200);
      return true;
    }
    if (seqPuzzle.input.length === seqPuzzle.seq.length) {
      const p = seqPuzzle;
      seqPuzzle = null;
      console.log('[islands] sequence solved', p.anchorId);
      toast(p.name + ' · 三音对上了', '', 1600);
      if (p.onDone) p.onDone(p);
    }
    return true;
  }

  // ===== B 岛（island_b_street）=====
  let bDrumHits = 0;
  let bStageOpen = false;
  let bDjFast = false;                              // false = 标准 128 / true = 加速 140（两档，再按 E 切换）

  function wireB(spots) {
    bDrumHits = 0; bStageOpen = false; bDjFast = false; rhythmOverride = null;
    recs.anc_b_drum = interact3d.register({
      id: 'anc_b_drum', anchor: { x: -3.2, y: 1.0, z: -2.85 }, radius: 2.2, tier: 'main',
      label: '架子鼓 · 预热闸门', island: 'island_b_street', kind: 'puzzle',
      binds: bindsOf(spots, 'anc_b_drum'), onInteract: dispatch,
    });
    recs.anc_b_stage = interact3d.register({
      id: 'anc_b_stage', anchor: { x: 0.0, y: 1.7, z: -0.3 }, radius: 2.8, tier: 'main', disabled: true,
      label: '木质街角舞台 · 打歌', island: 'island_b_street', kind: 'rhythm',
      binds: bindsOf(spots, 'anc_b_stage'), onInteract: dispatch,
    });
    recs.anc_b_dj = interact3d.register({
      id: 'anc_b_dj', anchor: { x: 3.4, y: 1.2, z: -3.85 }, radius: 2.2, tier: 'side',
      label: '互动打碟台 · 难度', island: 'island_b_street', kind: 'story',
      binds: bindsOf(spots, 'anc_b_dj'), onInteract: dispatch,
    });
    recs.anc_b_wall = interact3d.register({
      id: 'anc_b_wall', anchor: { x: 0.0, y: 1.2, z: 5.0 }, radius: 2.2, tier: 'side',
      label: '涂鸦音符砖墙', island: 'island_b_street', kind: 'story',
      binds: bindsOf(spots, 'anc_b_wall'), onInteract: dispatch,
    });
  }

  HANDLERS.anc_b_drum = () => {
    bDrumHits++;
    console.log('[islands] b drum hit', bDrumHits, '/ 4');
    if (bDrumHits === 1) { const d = ensureDialogue(); if (d) d.start('b_aliu_first_meet'); }
    if (bDrumHits >= 4 && !bStageOpen) {
      bStageOpen = true;
      setFlag('scene_b_warmup_done', 'anc_b_drum');          // 进度旗标：只能玩法产
      if (recs.anc_b_stage) recs.anc_b_stage.disabled = false;
      console.log('[islands] b stage unlocked (4 拍预热完成)');
      toast('四拍到位 · 舞台解禁', '', 1800);
    } else {
      toast('架子鼓 · ' + bDrumHits + ' / 4 拍', '', 1000);
    }
  };
  HANDLERS.anc_b_stage = () => {
    if (!bStageOpen) { toast('舞台还锁着 · 先敲完鼓组 4 拍', '', 1500); return; }
    startIslandRhythm('anc_b_stage', 'scene_b_clear');
  };
  HANDLERS.anc_b_dj = () => {
    bDjFast = !bDjFast;                                      // 两档：128 ↔ 140，靠再按 E 循环
    rhythmOverride = bDjFast
      ? { bpm: 140, passAcc: 0.66, approach: 2.0 }
      : { bpm: 128, passAcc: 0.6, approach: 2.2 };
    console.log('[islands] dj difficulty', bDjFast ? 'fast' : 'normal', JSON.stringify(rhythmOverride));
    emit({ type: 'scene:rhythm-config', island: rt.cfg.id, bpm: rhythmOverride.bpm, passAcc: rhythmOverride.passAcc });
    toast('打碟台 · ' + (bDjFast ? '加速 140 BPM' : '标准 128 BPM') + '（再按 E 切换）', '', 1800);
  };
  HANDLERS.anc_b_wall = () => {
    const d = ensureDialogue();
    if (d) d.start('b_wall_lore'); else toast('涂鸦墙 · 对话实例不可用', '', 1400);
  };

  // ===== C 岛（island_c_tavern）=====
  function wireC(spots) {
    rhythmOverride = null;
    recs.anc_c_bar = interact3d.register({
      id: 'anc_c_bar', anchor: { x: 0.0, y: 1.0, z: 1.7 }, radius: 2.4, tier: 'main',
      label: '木质吧台 · 聆月', island: 'island_c_tavern', kind: 'story',
      binds: bindsOf(spots, 'anc_c_bar'), onInteract: dispatch,
    });
    recs.anc_c_player = interact3d.register({
      id: 'anc_c_player', anchor: { x: -3.4, y: 1.0, z: -0.2 }, radius: 2.2, tier: 'main', disabled: true,
      label: '黑胶唱机 · 顺序门', island: 'island_c_tavern', kind: 'puzzle',
      binds: bindsOf(spots, 'anc_c_player'), onInteract: dispatch,
    });
    recs.anc_c_chair = interact3d.register({
      id: 'anc_c_chair', anchor: { x: 2.6, y: 1.0, z: -2.5 }, radius: 2.2, tier: 'side', disabled: true,
      label: '餐馆餐椅 · 跟唱', island: 'island_c_tavern', kind: 'rhythm',
      binds: bindsOf(spots, 'anc_c_chair'), onInteract: dispatch,
    });
    recs.anc_c_wall = interact3d.register({
      id: 'anc_c_wall', anchor: { x: 0.0, y: 1.3, z: 4.8 }, radius: 2.2, tier: 'ambient',
      label: '黑胶唱片墙 · 提示', island: 'island_c_tavern', kind: 'story',
      binds: bindsOf(spots, 'anc_c_wall'), onInteract: dispatch,
    });
  }

  HANDLERS.anc_c_bar = () => {
    const d = ensureDialogue();
    if (!d) { toast('聆月 · 对话实例不可用', '', 1400); return; }
    // 条件收紧（2026-11-18）：必须真的开始并结束这段对话，才解锁唱机与餐椅。
    // 旧逻辑按一下 E 就解锁，等于「不读 NPC 也能开门」，条件形同虚设。
    cBarPending = true;
    const ok = d.start('c_lingyue_clue');
    if (!ok) { cBarPending = false; toast('聆月 · 现在没有可说的话', '', 1400); return; }
    toast('聆月 · 听她把线索说完', '', 1600);
  };

  /** 聆月这段对话关闭后解锁唱机 / 餐椅，并留下「谈过」标记供重进岛恢复 */
  function unlockCAfterBarTalk() {
    setFlag('scene_c_bar_talked', 'anc_c_bar');
    if (recs.anc_c_player) recs.anc_c_player.disabled = false;
    if (recs.anc_c_chair) recs.anc_c_chair.disabled = false;
    console.log('[islands] c player/chair unlocked (bar dialogue closed)');
    toast('聆月 · 线索听到就够', '', 1400);
  }

  HANDLERS.anc_c_player = () => {
    if (hasFlag('scene_c_order_213')) { toast('黑胶顺序门 · 已经解开了', '', 1200); return; }
    startSequencePuzzle('anc_c_player', [2, 1, 3], '黑胶顺序门', () => {
      setFlag('scene_c_clue', 'anc_c_player');           // 进度旗标：玩法产
      setFlag('scene_c_order_213', 'anc_c_player');      // D 岛拱门的 requires 依赖它
      if (rt) markSolved(rt.cfg.id);                     // HUD「已解决」+ 落盘
      toast('黑胶顺序门 · 已解', '', 1500);
    });
  };
  HANDLERS.anc_c_chair = () => startIslandRhythm('anc_c_chair', 'scene_c_sang');
  HANDLERS.anc_c_wall = () => {
    const d = ensureDialogue();
    if (d) d.start('c_wall_hint'); else toast('唱片墙 · 对话实例不可用', '', 1400);
  };

  // ===== D 岛（island_d_ruins）=====
  function wireD(spots) {
    rhythmOverride = null;
    recs.anc_d_arch = interact3d.register({
      id: 'anc_d_arch', anchor: { x: 0.0, y: 1.0, z: 5.1 }, radius: 2.6, tier: 'main',
      label: '竖琴拱门 · 三段顺序门', island: 'island_d_ruins', kind: 'puzzle',
      binds: bindsOf(spots, 'anc_d_arch'), onInteract: dispatch,
    });
    recs.anc_d_ring = interact3d.register({
      id: 'anc_d_ring', anchor: { x: 0.0, y: 1.5, z: -0.8 }, radius: 3.0, tier: 'main', disabled: true,
      label: '大理石环形乐台 · Boss', island: 'island_d_ruins', kind: 'rhythm',
      binds: bindsOf(spots, 'anc_d_ring'), onInteract: dispatch,
    });
    recs.anc_d_piano = interact3d.register({
      id: 'anc_d_piano', anchor: { x: 0.4, y: 1.4, z: 0.2 }, radius: 2.2, tier: 'main', disabled: true,
      label: '终局三角钢琴 · 结局', island: 'island_d_ruins', kind: 'story',
      binds: bindsOf(spots, 'anc_d_piano'), onInteract: dispatch,
    });
    recs.anc_d_tower = interact3d.register({
      id: 'anc_d_tower', anchor: { x: 5.4, y: 1.2, z: 2.0 }, radius: 2.4, tier: 'side',
      label: '节拍器能量塔 · 读数', island: 'island_d_ruins', kind: 'story',
      binds: bindsOf(spots, 'anc_d_tower'), onInteract: dispatch,
    });
  }

  HANDLERS.anc_d_arch = () => {
    if (hasFlag('scene_d_gate_open')) { toast('竖琴拱门 · 已经开启', '', 1200); return; }
    if (!hasFlag('scene_c_order_213')) {
      toast('竖琴拱门 · 门上的三重音还缺线索（先过 C 岛）', '', 1800);
      return;
    }
    startSequencePuzzle('anc_d_arch', [2, 1, 3], '竖琴拱门', () => {
      setFlag('scene_d_gate_open', 'anc_d_arch');       // 进度旗标：玩法产
      if (recs.anc_d_ring) recs.anc_d_ring.disabled = false;
      if (rt) markSolved(rt.cfg.id);
      console.log('[islands] d ring unlocked (gate open)');
    });
  };
  HANDLERS.anc_d_ring = () => {
    if (!hasFlag('scene_d_gate_open')) { toast('乐台 · 先开竖琴拱门', '', 1500); return; }
    // Boss 用 rhythm_stage 单 BPM 近似（同 A 岛做法；boss_stage 三段变速不在岛内驱动）
    startIslandRhythm('anc_d_ring', 'scene_d_boss_clear');
  };
  HANDLERS.anc_d_piano = () => {
    if (!hasFlag('scene_d_boss_clear')) { toast('钢琴 · 乐台还没打完', '', 1500); return; }
    const d = ensureDialogue();
    if (d) d.start('act3_final_choice'); else toast('结局对话不可用', '', 1500);
  };
  HANDLERS.anc_d_tower = () => {
    const bpm = (rhythm && rhythm.cfg && rhythm.cfg.bpm) || rt.cfg.rhythm.bpm;
    toast('节拍器能量塔 · ' + bpm + ' BPM · ' + (hasFlag('scene_d_boss_clear') ? '终局已平' : 'Boss 未平'), '', 1800);
  };

  /* ---------- 岛内触发器 / 岛内对话（方案 A：都建在岛自己的 scene / DOM 上） ----------
   * 为什么不复用主流程的 triggers（lead 2026-11-18 拍板 A，理由与 interact3d 同源）：
   *   ① index.js 的 triggers 是内部闭包（:1198 `const triggers = createTriggers(scene)`），
   *      既没有经 api 暴露，也没有经 mountIslands(controller) 传进来；
   *   ② 即使硬塞进来也不触发：index.js frame() 在岛模式下整帧早退（:2270），主 world 的
   *      triggers.update() 在岛内根本不跑；
   *   ③ 共用实例还会拿岛内玩家坐标去判主世界的石碑/传送门盒，属于串味 bug。
   * 所以岛内自建：scene 用岛 scene、update 挂在岛 update() 里、离岛由 leave()/dispose() 清理。
   * ------------------------------------------------------------------------ */
  const triggers = createTriggers(scene);
  let trigArrivalId = null;
  let islandDialogue = null;

  /* ---------- 岛内进度旗标（最小存储） ----------
   * 分工（qa_anchor_wiring C1/C2 判据，art2d 特意修过的坑）：
   *   · **进度旗标**（scene_a_open / scene_a_metronome_done …）→ 只能由玩法结算产出 ← 就是本段
   *   · **事件旗标**（scene_c_bar_talked 等）→ 由 island_scripts.js 剧本产出，本文件不碰
   * 不新增 save key：这里只进岛内 Set 并 emit 出去，由 integration 层写进 save.js 的 scenes.state。
   */
  const flags = new Set();
  function hasFlag(flag) { return flags.has(flag); }
  /**
   * 产出一个进度旗标。
   * @param {string} flag   旗标名（必须在 anchor_wiring 的进度旗标集合里）
   * @param {string} [source] 产出者（锚点 id / 玩法名），便于 QA 追来源
   * @returns {boolean} 是否是首次产出（重复产出不算错，但只 emit 的语义保持一致）
   */
  function setFlag(flag, source) {
    if (!flag) return false;
    const fresh = !flags.has(flag);
    flags.add(flag);
    emit({ type: 'flag', flag, island: state.key, source: source || 'gameplay', fresh });
    console.log('[islands] flag', flag, fresh ? '(new)' : '(already)', '← ' + (source || 'gameplay'));
    return fresh;
  }

  /**
   * 回灌持久化的进度旗标（由 integration 在创建运行时从 save.js 的 scenes.state 读出后调用）。
   * 必须在第一次 enter() 之前调用，否则进岛时 applyProgressGates 读不到。
   */
  function restoreFlags(list) {
    if (!Array.isArray(list)) return 0;
    let added = 0;
    for (const f of list) {
      const key = String(f || '');
      if (key && !flags.has(key)) { flags.add(key); added++; }
    }
    if (added) console.log('[islands] 恢复进度旗标 ×' + added);
    return added;
  }

  /** 当前进度旗标（供 integration 落盘 / 诊断） */
  function getFlags() { return Array.from(flags); }

  /** 标记某岛谜题已完成（HUD 的「已解决」+ 落盘事件） */
  function markSolved(islandId) {
    if (!islandId) return false;
    const fresh = state.solved[islandId] !== true;
    state.solved[islandId] = true;
    paintHud();
    if (fresh) emit({ type: 'solved', island: islandId });
    return fresh;
  }

  /** 回灌持久化的「已解谜岛屿」集合（由 integration 在首次 enter 前调用） */
  function restoreSolved(obj) {
    if (!obj || typeof obj !== 'object') return 0;
    let added = 0;
    for (const [k, v] of Object.entries(obj)) {
      if (v && !state.solved[k]) { state.solved[k] = true; added++; }
    }
    if (added) console.log('[islands] 恢复已解谜岛屿 ×' + added);
    return added;
  }

  function getSolved() { return { ...state.solved }; }

  /** 岛内对话实例（懒建）。剧本表用 island_scripts.js 的 11 篇：一行 registerScripts 全生效。 */
  function ensureDialogue() {
    if (islandDialogue) return islandDialogue;
    try {
      islandDialogue = createDialogue({
        // 旗标不让剧本自己写进度（C1 判据），岛内只把事件抛出去由主流程结算
        onFlag: (flag) => emit({ type: 'dialogue:flag', island: state.key, flag }),
        onRapport: (npc, amount, scriptId) => emit({ type: 'dialogue:rapport', island: state.key, npc, amount, scriptId }),
        onClose: () => {
          emit({ type: 'dialogue:close', island: state.key });
          // 聆月那段对话真正结束后才放行唱机/餐椅（见 cBarPending 注释）
          if (cBarPending) { cBarPending = false; unlockCAfterBarTalk(); }
        },
        // 岛内对话环境：让 NPC 动态回答按当前岛 / 场景标题记忆（R7）。
        // state.key 与 rt.cfg.title 来源同文件 snapshot()，可靠。
        getEnvironment: () => {
          try { return { island: state.key || '', stage: (rt && rt.cfg && rt.cfg.title) || '', via: 'island' }; }
          catch (_) { return {}; }
        },
      });
      islandDialogue.registerScripts(ACT_SCRIPTS);       // 终局篇 act3_final_choice 在 lore.js 的 ACT_SCRIPTS 里
      islandDialogue.registerScripts(ISLAND_SCRIPTS);    // 岛内 11 篇（同名 id 时以岛内版本为准，故放后面）
      // createDialogue 自带 appendChild(document.body)；岛内把根节点挪进岛 HUD 宿主，随岛一起摘
      if (domHost && islandDialogue.el && islandDialogue.el.parentElement !== domHost) {
        try { domHost.appendChild(islandDialogue.el); } catch (e) { /* 忽略 */ }
      }
      // 坑：dialogue.js 内部把根节点 id 固定写成 'adv-dialogue'，而 adventure-ui.css:526 的选择器是
      // `#adv-dialogue.adv-dlg-root`（按 id 命中，class 只是附加）。主世界那份也在 DOM 里 → 会出现两个
      // 同 id 节点（HTML 不合法，但 CSS 两者都命中，样式是对的）。所以不改 id，只加 data 标记，
      // 给岛内诊断/QA 区分「这是岛内那份」，避免 querySelector('#adv-dialogue') 摸到主世界那份。
      if (islandDialogue.el) {
        try { islandDialogue.el.dataset.islandDialogue = '1'; } catch (e) { /* 忽略 */ }
      }
    } catch (e) {
      console.warn('[islands] 岛内 dialogue 创建失败:', e && e.message);
      islandDialogue = null;
    }
    return islandDialogue;
  }

  /**
   * 进岛时挂本岛的区域触发（四岛统一：抵达即播 <key>_arrive_intro）。
   * 盒值一律取锚点表的 binds.box_three（three 侧 AABB，y 区间已取负互换），不二次换算。
   */
  function wireTriggers(spots) {
    trigArrivalId = null;
    try { triggers.reset(); } catch (e) { /* 忽略 */ }   // 每次进岛清一次性状态（盒子属于本次进入）
    if (!rt) return;
    const key = rt.cfg.key;
    const arriveId = 'anc_' + key + '_arrive';
    const trigId = 'trig_isl_' + key + '_arrive';
    const arrive = (spots.anchors || []).find((x) => x.id === arriveId);
    const box = (arrive && arrive.binds && arrive.binds.box_three) || null;
    const fb = ARRIVE_BOX_FALLBACK[key] || ARRIVE_BOX_FALLBACK.a;
    const mn = (box && Array.isArray(box.min) && box.min.length >= 3) ? box.min : fb[0];
    const mx = (box && Array.isArray(box.max) && box.max.length >= 3) ? box.max : fb[1];
    const script = (arrive && arrive.binds && arrive.binds.script) || (key + '_arrive_intro');
    triggers.add({
      id: trigId,
      min: { x: Number(mn[0]), y: Number(mn[1]), z: Number(mn[2]) },
      max: { x: Number(mx[0]), y: Number(mx[1]), z: Number(mx[2]) },
      once: true,
      onEnter: () => {
        const dlg = ensureDialogue();
        // 正在对话 / 打歌 / 顺序门开着：return false → triggers.js 不消耗 once（:101-118），下一帧再试
        if (dlg && dlg.isOpen) return false;
        if (rhythm && rhythm.isActive()) return false;
        if (seqPuzzle) return false;
        const ok = dlg ? dlg.start(script) : false;
        emit({ type: 'trigger', island: rt.cfg.id, trigger: trigId, script, started: !!ok });
        console.log('[islands] ' + trigId + ' enter · ' + script + ' started=' + !!ok);
        return ok !== false;
      },
    });
    trigArrivalId = trigId;
  }

  /* ---------- HUD ---------- */
  function paintHud() {
    if (!rt) return;
    const cfg = rt.cfg;
    if (ui.title) ui.title.textContent = cfg.title;
    const load = state.loads[cfg.key];
    if (ui.meta) {
      ui.meta.textContent = '第 ' + cfg.order + '/4 岛 · BPM ' + cfg.rhythm.bpm
        + (load && load.ok ? ' · GLB ' + fmtMB(load.bytes) : '')
        + ' · 锚点 ' + rt.spots.anchors.length;
    }
    if (ui.anchors) {
      ui.anchors.innerHTML = rt.spots.anchors.map((a) => {
        const done = state.solved[cfg.id] && a.kind === 'puzzle';
        const cls = 'islm-anchor' + (done ? ' is-done' : '');
        const tag = a.kind === 'puzzle' ? '解密' : a.kind === 'rhythm' ? '打歌' : '故事';
        return '<span class="' + cls + '" data-kind="' + a.kind + '">' + tag + ' · ' + (a.name || a.id) + '</span>';
      }).join('');
    }
  }

  function updatePrompt() {
    if (!state.active || state.loading || !ui.prompt) return;
    const near = nearestAnchor();
    if (!near) { ui.prompt.hidden = true; ui.prompt.classList.remove('is-on'); return; }
    ui.promptText.textContent = promptFor(near.anchor);
    ui.prompt.hidden = false;
    ui.prompt.classList.add('is-on');
  }

  /* ---------- 每帧 ---------- */
  function update(dt) {
    if (!state.active) return;
    const d = Math.min(dt || 0.016, 0.1);
    markerClock += d;

    // 补间（乐谱下落等后续里程碑用）
    for (let i = tweens.length - 1; i >= 0; i--) {
      const tw = tweens[i];
      tw.t += d;
      const p = clamp(tw.t / tw.dur, 0, 1);
      const e = p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2;
      tw.obj[tw.key] = tw.from + (tw.to - tw.from) * e;
      if (p >= 1) tweens.splice(i, 1);
    }

    // 移动（rhythm 激活 / 岛内对话打开 / 顺序门开着时冻结走位）
    const busy = !!(rhythm && rhythm.isActive()) || !!(islandDialogue && islandDialogue.isOpen) || !!seqPuzzle;
    let mx = 0;
    let mz = 0;
    if (!busy) {
      // 键位与主世界探索模式一致：A/D 原地转身，W/S 调相机远近，方向键走位
      if (keys.has('a')) player.rotation.y += TURN_SPEED * d;
      if (keys.has('d')) player.rotation.y -= TURN_SPEED * d;
      if (keys.has('w')) cam.dist -= CAM_ZOOM_SPEED * d;
      if (keys.has('s')) cam.dist += CAM_ZOOM_SPEED * d;
      cam.dist = clamp(cam.dist, CAM_LIMITS.distMin, CAM_LIMITS.distMax);

      if (keys.has('arrowup')) mz += 1;
      if (keys.has('arrowdown')) mz -= 1;
      if (keys.has('arrowleft')) mx -= 1;
      if (keys.has('arrowright')) mx += 1;
      if (mx || mz) {
        // 走向相对「角色朝向」：前 = 角色面向，右 = 面向的右侧（相机锁背，二者一致）
        const yaw = player.rotation.y;
        const fwd = new THREE.Vector3(Math.sin(yaw), 0, Math.cos(yaw));
        const right = new THREE.Vector3(-Math.cos(yaw), 0, Math.sin(yaw));
        const dir = new THREE.Vector3().addScaledVector(fwd, mz).addScaledVector(right, mx);
        if (dir.lengthSq() > 1e-6) {
          dir.normalize();
          const sp = (keys.has('shift') ? SPRINT_SPEED : MOVE_SPEED) * d;
          const nx = player.position.x + dir.x * sp;
          const nz = player.position.z + dir.z * sp;
          const r = Math.hypot(nx, nz);
          const clamped = r > WALK_RADIUS ? { x: (nx / r) * WALK_RADIUS, z: (nz / r) * WALK_RADIUS } : { x: nx, z: nz };
          player.position.x = clamped.x;
          player.position.z = clamped.z;
          // 朝向不再被移动覆盖：转身只由 A/D / 鼠标拖拽控制
        }
      }
    }
    // ---------- 跳跃 / 重力（岛内地面高度按 0 计）----------
    if (!busy) {
      jumpBufferTimer = Math.max(0, jumpBufferTimer - d);
      if (jumpBufferTimer > 0 && playerOnGround) {
        playerVelY = JUMP_SPEED;
        playerOnGround = false;
        jumpBufferTimer = 0;
        jumpCutDone = false;
      }
      if (!playerOnGround) {
        playerVelY += GRAVITY * d;
        player.position.y += playerVelY * d;
        if (player.position.y <= 0) {
          player.position.y = 0;
          playerVelY = 0;
          playerOnGround = true;
          jumpCutDone = false;
        }
      }
    }

    // ---------- 玩家动画：空中 jump / 移动 walk / 静止 idle ----------
    if (playerModel.ready) {
      try { playerModel.mixer.update(d); } catch (e) { /* 忽略 */ }
      const moving = !busy && (mx !== 0 || mz !== 0);
      const want = !playerOnGround ? 'jump' : (moving ? 'walk' : 'idle');
      if (playerModel.current !== want) setPlayerClip(want);
    }

    updateCamera(1);

    // 岛内交互实例每帧打分/出提示标签（M2-A 建立；B/C/D 接线复用同一实例，勿另建）
    if (interact3d) interact3d.update(player.position, camera, d);

    // 岛内区域触发（方案 A：必须由岛自己的帧循环驱动，主 world 的 triggers.update 在岛内不跑）
    if (trigArrivalId) { try { triggers.update(player.position, d); } catch (e) { console.warn('[islands] triggers.update 异常:', e && e.message); } }

    // 标记呼吸
    if (rt) {
      const near = nearestAnchor();
      for (let i = 0; i < rt.markers.length; i++) {
        const mk = rt.markers[i];
        mk.gem.rotation.y += d * 0.9;
        mk.gem.position.y = 1.5 + Math.sin(markerClock * 2 + i) * 0.08;
        mk.ring.rotation.z += d * 0.35;
        const isNear = near && near.marker === mk;
        const pulse = 0.75 + Math.sin(markerClock * 3 + i) * 0.25;
        mk.ringMat.opacity = (isNear ? 1 : 0.6) * pulse;
        mk.gemMat.emissiveIntensity = (isNear ? 3.0 : 1.8) * pulse;
      }
    }

    updatePrompt();
    if (rhythm && rhythm.isActive()) rhythm.update(d);
  }

  /* ---------- 打歌（milestone ⑤ 接；先保留入口与单例回归） ---------- */
  let rhythm = null;
  function ensureRhythm() {
    if (rhythm) return rhythm;
    rhythm = createRhythmStage({
      host: domHost,
      tip: (text) => toast(text, ''),
      onFinish: (result) => {
        restoreRhythmCfg();                              // 红线①：rhythm.cfg 是全局单例，收尾必须还原
        rhythmOverride = null;
        bgm.duck(false);                                 // 关卡歌曲已停：背景恢复
        if (!result) return;
        if (result.pass && rt) {
          state.cleared[rt.cfg.id] = true;
          // 每岛通关都要产进度旗标（A 岛曾漏掉 → A→B 传送闸门永远打不开，P0）
          if (rt.cfg.key === 'a') setFlag('scene_a_open', 'anc_a_desk');
          else if (rhythmPassFlag) setFlag(rhythmPassFlag, 'rhythm:' + rt.cfg.key);
          // D 岛：Boss 打完解锁终局钢琴
          if (rt.cfg.key === 'd' && recs.anc_d_piano && recs.anc_d_piano.disabled) {
            recs.anc_d_piano.disabled = false;
            console.log('[islands] d piano unlocked (boss clear)');
          }
        }
        rhythmPassFlag = null;
        emit({ type: 'rhythm:finish', island: state.key, result });
      },
    });
    return rhythm;
  }
  function applyRhythmCfg(cfg) {
    const r = ensureRhythm();
    r.cfg.passAcc = cfg.rhythm.passAcc;
    r.cfg.approach = cfg.rhythm.approach;
    return r;
  }
  function restoreRhythmCfg() {
    if (!rhythm) return;
    rhythm.cfg.bpm = RHYTHM_CFG_DEFAULTS.bpm;
    rhythm.cfg.duration = RHYTHM_CFG_DEFAULTS.duration;
    rhythm.cfg.passAcc = RHYTHM_CFG_DEFAULTS.passAcc;
    rhythm.cfg.approach = RHYTHM_CFG_DEFAULTS.approach;
  }

  /* ---------- 对外状态 / 释放 ---------- */
  function snapshot() {
    const near = state.active ? nearestAnchor() : null;
    return {
      active: state.active,
      key: state.key,
      title: rt ? rt.cfg.title : null,
      loading: state.loading,
      progress: state.progress,
      error: state.error,
      player: {
        x: +player.position.x.toFixed(2),
        y: +player.position.y.toFixed(2),
        z: +player.position.z.toFixed(2),
        onGround: playerOnGround,
        model: playerModel.ready ? 'luxi' : 'capsule',
      },
      camera: { yaw: +cam.yaw.toFixed(3), pitch: +cam.pitch.toFixed(3), dist: +cam.dist.toFixed(2) },
      anchors: rt ? rt.spots.anchors.map((a) => ({
        id: a.id, kind: a.kind, name: a.name,
        x: +a.x.toFixed(2), z: +a.z.toFixed(2), radius: a.radius,
      })) : [],
      near: near ? { id: near.anchor.id, kind: near.anchor.kind, dist: +near.dist.toFixed(2) } : null,
      promptVisible: !!(ui.prompt && !ui.prompt.hidden),
      meshes: rt ? rt.meshes : 0,
      triangles: rt ? rt.triangles : 0,
      loads: state.loads,
      teleports: state.teleports.slice(),
      visited: state.visited.slice(),
      solved: { ...state.solved },
      cleared: { ...state.cleared },
      // 岛内已产出的进度旗标（integration 负责落进 save.js 的 scenes.state；不加新 save key）
      flags: [...flags],
      inputBound: !!pointerTarget,
      keysHeld: [...keys],
      rhythmActive: !!(rhythm && rhythm.isActive()),
      rhythm: rhythm ? rhythm.state() : null,
      bgm: bgm.state(),
      gpu: renderer && renderer.info ? {
        geometries: renderer.info.memory.geometries,
        textures: renderer.info.memory.textures,
        calls: renderer.info.render.calls,
      } : null,
    };
  }

  function dispose() {
    detachInput();
    // 玩家模型（律析）随实例释放；胶囊体是本地兜底几何，一并清
    if (playerModel.mixer) { try { playerModel.mixer.stopAllAction(); } catch (e) { /* 忽略 */ } }
    playerModel.mixer = null;
    playerModel.clips = {};
    playerModel.current = null;
    playerModel.ready = false;
    if (playerModel.holder) { try { playerHolder.remove(playerModel.holder); } catch (e) { /* 忽略 */ } }
    // 注意：obj 来自模块级预加载缓存，不在这里 dispose（否则重建运行时拿到已释放的几何）。
    // 对象只是从玩家组上摘下，下次进岛仍可直接复用。
    playerModel.obj = null;
    playerModel.holder = null;
    try { if (rhythm) rhythm.dispose(); } catch (e) { /* 忽略 */ }
    rhythm = null;
    try { if (interact3d) interact3d.dispose(); } catch (e) { /* 忽略 */ }
    interact3d = null;
    // 岛内触发器 / 对话实例（方案 A 自建的）：随 dispose 一起彻底释放
    trigArrivalId = null;
    try { triggers.dispose(); } catch (e) { /* 忽略 */ }
    if (islandDialogue) {
      try { if (islandDialogue.isOpen) islandDialogue.close('external'); } catch (e) { /* 忽略 */ }
      try {
        if (islandDialogue.el && islandDialogue.el.parentElement) islandDialogue.el.parentElement.removeChild(islandDialogue.el);
      } catch (e) { /* 忽略 */ }
      islandDialogue = null;
    }
    disposeMarkers();
    if (rt && rt.root) disposeObject3D(rt.root);
    if (rt && rt.root) scene.remove(rt.root);
    rt = null;
    try { bgm.dispose(); } catch (e) { /* 忽略 */ }
    state.active = false;
    if (ui.root && ui.root.parentElement) ui.root.parentElement.removeChild(ui.root);
    ui.root = null;
  }

  return {
    // 生命周期
    enter,
    leave,
    update,
    isActive: () => state.active,
    state: snapshot,
    // 进度旗标与已解谜岛屿：integration 启动时回灌、产出时落盘
    restoreFlags,
    getFlags,
    restoreSolved,
    getSolved,
    dispose,
    // 挂输入（integration 在进入/离开时调用，避免常驻监听）
    attachInput,
    detachInput,
    resize,
    // three 对象（index.js 的 frame 用它渲染）
    scene,
    camera,
    // 诊断
    islands: ISLAND_ORDER.map((k) => ({ key: k, id: ISLANDS[k].id, title: ISLANDS[k].title, glb: ISLANDS[k].webGlb || ISLANDS[k].glb })),
    // 预留给后续里程碑
    _internals: { ensureRhythm, applyRhythmCfg, toast, emit, hasFlag, setFlag, triggers },
  };
}
