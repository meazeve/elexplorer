/**
 * ============================================================
 * 《Elexplorer》—— 终局 Boss 舞台（adventure/boss_stage.js）
 * ============================================================
 * 契约 3：本模块**独立于 adventure/index.js** —— 不 import、不改写它。
 * 集成由 team-lead 完成，接线片段（建议 ≤30 行）写在下方：
 *
 *   import { createBossStage, bossStageProbe } from './boss_stage.js';
 *
 *   // 仅在触发条件满足后创建/启动（三瓣齐 + 三碑全读 + 塔门解锁）：
 *   const boss = createBossStage({
 *     THREE, scene, camera, renderer,      // 探索模式现成的渲染上下文
 *     stats, flags,                        // state() 里的字段
 *     onFinish: (result) => { ... },       // result.segments / overall / passed
 *     // 可选 onJudge({ judgement:'perfect'|'good'|'miss', lane, segment, combo })：每个拍点判定一次
 *     //   （hit 命中 / update 自动判 miss）。仅是钩子，本模块仍不做新音效，集成方可用它播已有音效。
 *     // 可选 loadGLB(url) -> Promise<Object3D|null>：
 *     //   传了就用它加载 4 件 raw；不传则本模块自行 import GLTFLoader 加载；
 *     //   任何加载失败都自动退化为程序化几何塔，不阻塞玩法。
 *   });
 *   if (boss.canStart()) boss.start();     // raw 件只在 start() 后才加载，不进首屏
 *
 *   // 每帧（探索循环）：boss.update(dt);        // dt 单位：秒
 *   // 三轨按键 A/S/D 或 ←↓→：boss.hit(0|1|2)
 *   // Esc / 下塔：boss.stop()；销毁时 boss.dispose()
 *   // 诊断：bossStageProbe()（具名导出，不挂全局，QA 直接 import）
 *
 * 玩法：48s / 三段各 16s，BPM 96→108→84→96（先扬 / 后抑 / 终归位）。
 * 判定：三轨，±180ms 窗口（±80ms = perfect）；三段各 ≥0.6 且总 ≥0.65 才通关。
 * 明确不做：血条、多阶段变身、新结局、相机运镜、新音效、塔顶平台资产
 * （见 docs/BOSS场景设计.md 第 6 节）。塔顶平台用程序化几何补齐。
 */

import { MODE_WINDOWS } from '../judge_windows.js';

const SEGMENTS = [
  { id: 'rise', name: '先扬', from: 0, to: 16, bpmFrom: 96, bpmTo: 108 },
  { id: 'fall', name: '后抑', from: 16, to: 32, bpmFrom: 108, bpmTo: 84 },
  { id: 'home', name: '终归位', from: 32, to: 48, bpmFrom: 84, bpmTo: 96 },
];
const DURATION = 48;
const NOTES_PER_SEG = 12;
const JUDGE_WINDOW = MODE_WINDOWS.boss.good    / 1000;   // 秒（180ms 兜底）
const PERFECT_WINDOW = MODE_WINDOWS.boss.perfect / 1000; // 秒（80ms 甜点）
const THRESH_SEG = 0.6;
const THRESH_TOTAL = 0.65;
const CHART_SEED = 'tower_finale';
const TOWER_POS = [0, 14.5, -74.6];   // tower 岛岛心偏后（BOSS场景设计 5.3）
const TOWER_PARTS = [
  { key: 'base', file: 'models/generated/raw/metronome_base_raw.glb', height: 0.6, pos: [0, 0.3, 0] },
  { key: 'shaft', file: 'models/generated/raw/metronome_shaft_raw.glb', height: 4.4, pos: [0, 2.8, 0] },
  { key: 'clock', file: 'models/generated/raw/metronome_clock_raw.glb', height: 0.8, pos: [0, 4.6, 0.43] },
  { key: 'pendulum', file: 'models/generated/raw/metronome_pendulum_raw.glb', height: 1.2, pos: [0, 4.6, 0.7] },
];

const hashSeed = (s) => {
  let h = 2166136261;
  for (const ch of String(s)) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); }
  return h >>> 0;
};
function mulberry32(seed) {
  let a = seed >>> 0;
  return function rand() {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 段内拍点时间：间隔随 BPM 曲线变化（先扬=渐密 / 后抑=渐疏 / 归位=回原速） */
function segmentBeatTimes(seg, count) {
  const times = [];
  const steps = 400;
  const dt = (seg.to - seg.from) / steps;
  let phase = 0;
  for (let s = 0; s < steps && times.length < count; s++) {
    const t = seg.from + s * dt;
    const bpm = seg.bpmFrom + (seg.bpmTo - seg.bpmFrom) * ((t - seg.from) / (seg.to - seg.from));
    phase += (bpm / 60) * dt;      // 累积拍数
    while (phase >= 4 && times.length < count) { phase -= 4; times.push(t); } // 每 4 拍一个判定点
  }
  while (times.length < count) times.push(seg.from + (seg.to - seg.from) * (times.length + 1) / (count + 1));
  return times.slice(0, count);
}

/** 确定性谱面（seed='tower_finale'，QA 可复现） */
function buildBossChart() {
  const rand = mulberry32(hashSeed(CHART_SEED));
  const notes = [];
  SEGMENTS.forEach((seg, si) => {
    for (const t of segmentBeatTimes(seg, NOTES_PER_SEG)) {
      notes.push({ t, lane: Math.floor(rand() * 3), seg: si, judged: false, result: null });
    }
  });
  notes.sort((a, b) => a.t - b.t);
  return notes;
}

/** 触发判据：stats 结构宽容读取（缺字段一律视为未满足） */
function gateFromStats(stats) {
  const s = stats || {};
  const counts = (s.inventory && s.inventory.counts) || s.inventoryCounts || s.counts || {};
  const pk = s.parkour || {};
  const clues = pk.clues || s.clues || {};
  const portals = pk.portals || s.portals || [];
  return {
    shards: (Number(counts.pendant_shard) || 0) >= 1
      && (Number(counts.song_page) || 0) >= 1
      && (Number(counts.note_shard) || 0) >= 8,
    stele: Number(clues['0']) === 2 && Number(clues['1']) === 1 && Number(clues['2']) === 3,
    portal: Array.isArray(portals) && portals.some((p) => p && p.id === 'portal_tower' && p.unlocked === true),
  };
}

/** 自检口：纯数据，不依赖 THREE / DOM，Node 可直接 import 调用 */
export function bossStageProbe() {
  return {
    version: '1.0.0',
    exports: ['createBossStage', 'bossStageProbe'],
    independentFromIndex: true,
    durationSec: DURATION,
    lanes: 3,
    chartSeed: CHART_SEED,
    notesTotal: NOTES_PER_SEG * SEGMENTS.length,
    judgeWindowSec: JUDGE_WINDOW,
    perfectWindowSec: PERFECT_WINDOW,
    thresholds: { segment: THRESH_SEG, overall: THRESH_TOTAL },
    segments: SEGMENTS.map((s) => ({ ...s })),
    towerParts: TOWER_PARTS.map((p) => ({ ...p })),
    towerPosition: TOWER_POS.slice(),
    towerTopPlatform: 'procedural',
    rawPartsDeferred: true,
    onJudgeHook: true,
    domHud: true,
  };
}

// ---------- DOM 判定提示层（仅视觉模式 + 有 document 时创建） ----------
const HUD_LEAD = 1.2;          // 音符提前出现时长（秒）
const HUD_TAIL = 0.2;          // 过判定线后最多再留多久（秒）
const HUD_TRACK_H = 240;       // 轨道高度 px（判定线在底部）——与 CSS 的 .boss-hud__track height 一致
const HUD_KEYS = ['A', 'S', 'D'];
// ★ 这里原先是一段 `HUD_CSS = [...].join('')` 的 CSS 模板串，运行时注入 <style id="boss-hud-style">。
//   规范 §5.8 要求"把这些元素从 JS 的 cssText 抽出来改挂 class"，所以视觉已全部搬到
//   `adventure/adventure-ui.css` 的「十一·B、终局 BOSS 阶段的轨道 HUD」一节（15 个字面色值也一并归到令牌）。
//   JS 这边只保留结构与文案。**不要再往这里塞样式**：那样做的代价是颜色绕过令牌体系、
//   主题切换不生效、并且 qa/lint_tokens.mjs 会判 error。
function ensureHudStyle() {
  // 视觉已搬进 adventure/adventure-ui.css（见上方注释），这里只做一次幂等自检：
  // 如果 CSS 因为某种原因没加载进来（例如 index.html 的 <link> 丢了），至少留一条
  // 明确的 warn，而不是让 boss HUD 变成一堆无样式的裸 DOM（那种"能跑但很丑"最难查）。
  if (typeof document === 'undefined') return;
  try {
    const probe = document.createElement('div');
    probe.className = 'boss-hud__track';
    probe.style.position = 'absolute';
    probe.style.visibility = 'hidden';
    (document.body || document.documentElement).appendChild(probe);
    const h = probe.getBoundingClientRect().height;
    probe.remove();
    if (h < 100) {
      console.warn('[BOSS HUD] 样式未生效（.boss-hud__track 高度 ' + Math.round(h)
        + 'px，应为 ' + HUD_TRACK_H + 'px）：确认 index.html 已引入 adventure/adventure-ui.css');
    }
  } catch (e) { /* 自检失败不影响玩法 */ }
}

/**
 * 创建终局舞台。
 * @param {object} ctx { THREE, scene, camera, renderer, onFinish, onJudge?, stats, flags, towerPos?, loadGLB? }
 * @returns {{start, update, hit, stop, dispose, canStart, state, gate, chart}}
 */
export function createBossStage(ctx = {}) {
  const { THREE, scene, onFinish, stats } = ctx;
  const visual = !!(THREE && scene);   // 无 THREE/scene（如 Node 单测）→ 纯逻辑模式

  let group = null;
  let refs = null;
  let rawRequested = false;
  let disposed = false;
  let running = false;
  let elapsed = 0;
  let combo = 0;
  let maxCombo = 0;
  let notes = buildBossChart();
  let result = null;
  const hudEnabled = visual && typeof document !== 'undefined';
  let hud = null;               // { root, lanes[], segEl, comboEl, judgeEl, els[], pool[], lo, hi, flashT, segShown, comboShown }

  /** 判定钩子：集成方回调失败不影响本模块 */
  function emitJudge(judgement, note) {
    if (hud) hudFlash(judgement);
    if (typeof ctx.onJudge !== 'function') return;
    try {
      ctx.onJudge({ judgement, lane: note.lane, segment: note.seg, combo });
    } catch (e) { /* 忽略 */ }
  }

  // ---------- DOM 判定提示层 ----------
  function hudCreate() {
    hudDestroy();
    if (!hudEnabled || disposed) return;
    try {
      ensureHudStyle();
      const host = document.getElementById('adv-overlay') || document.body;
      const root = document.createElement('div');
      root.className = 'boss-hud';
      root.style.position = host === document.body ? 'fixed' : 'absolute';
      const track = document.createElement('div');
      track.className = 'boss-hud__track';
      const lanes = HUD_KEYS.map((k) => {
        const lane = document.createElement('div');
        lane.className = 'boss-hud__lane';
        const key = document.createElement('span');
        key.className = 'boss-hud__key';
        key.textContent = k;
        lane.appendChild(key);
        track.appendChild(lane);
        return lane;
      });
      const line = document.createElement('div');
      line.className = 'boss-hud__line';
      track.appendChild(line);
      const info = document.createElement('div');
      info.className = 'boss-hud__info';
      const segEl = document.createElement('span');
      segEl.className = 'boss-hud__seg';
      const comboEl = document.createElement('span');
      comboEl.className = 'boss-hud__combo';
      const judgeEl = document.createElement('span');
      judgeEl.className = 'boss-hud__judge';
      info.append(segEl, comboEl, judgeEl);
      root.append(track, info);
      host.appendChild(root);
      hud = {
        root, lanes, segEl, comboEl, judgeEl,
        els: new Array(notes.length).fill(null),   // 与 notes 同序；只有窗口内的拍点持有节点
        pool: [], lo: 0, hi: 0, flashT: 0, segShown: -1, comboShown: -1,
      };
      hudUpdate(0);
    } catch (e) { hudDestroy(); }
  }

  function hudDestroy() {
    if (!hud) return;
    try { if (hud.root && hud.root.parentNode) hud.root.parentNode.removeChild(hud.root); } catch (e) { /* 忽略 */ }
    hud = null;
  }

  function hudRelease(i) {
    const el = hud.els[i];
    if (!el) return;
    hud.els[i] = null;
    el.style.display = 'none';
    hud.pool.push(el);
  }

  function hudFlash(kind) {
    if (!hud) return;
    hud.judgeEl.textContent = kind === 'perfect' ? 'PERFECT' : kind === 'good' ? 'GOOD' : 'MISS';
    hud.judgeEl.className = 'boss-hud__judge is-' + kind;
    hud.judgeEl.style.opacity = '1';
    hud.flashT = 0.45;
  }

  /** 每帧只碰窗口 [lo, hi) 内的拍点：hi 吞入即将出现的，lo 吐出已判定/已过线的 */
  function hudUpdate(dt) {
    if (!hud) return;
    const lineY = HUD_TRACK_H - 31.5;            // 判定线中心（距轨道顶）
    while (hud.hi < notes.length && notes[hud.hi].t - elapsed <= HUD_LEAD) hud.hi++;
    while (hud.lo < hud.hi && (notes[hud.lo].judged || elapsed - notes[hud.lo].t > HUD_TAIL)) {
      hudRelease(hud.lo);
      hud.lo++;
    }
    for (let i = hud.lo; i < hud.hi; i++) {
      const n = notes[i];
      if (n.judged || elapsed - n.t > HUD_TAIL) { hudRelease(i); continue; }
      let el = hud.els[i];
      if (!el) {
        el = hud.pool.pop() || document.createElement('div');
        el.className = 'boss-hud__note';
        el.dataset.lane = String(n.lane);
        if (el.parentNode !== hud.lanes[n.lane]) hud.lanes[n.lane].appendChild(el);
        el.style.display = 'block';
        hud.els[i] = el;
      }
      const p = (n.t - elapsed) / HUD_LEAD;      // 1 → 顶部刚出现；0 → 判定线
      el.style.transform = 'translate3d(0,' + ((1 - p) * (lineY + 6) - 12).toFixed(1) + 'px,0)';
    }
    const seg = Math.min(2, Math.max(0, SEGMENTS.findIndex((s) => elapsed >= s.from && elapsed < s.to)));
    if (seg !== hud.segShown) { hud.segShown = seg; hud.segEl.textContent = SEGMENTS[seg].name; }
    if (combo !== hud.comboShown) { hud.comboShown = combo; hud.comboEl.textContent = 'COMBO ' + combo; }
    if (hud.flashT > 0) {
      hud.flashT -= dt;
      if (hud.flashT <= 0) hud.judgeEl.style.opacity = '0';
    }
  }

  function gate() { return gateFromStats(stats); }
  function canStart() {
    const g = gate();
    return g.shards && g.stele && g.portal;
  }
  function bpmAt(t) {
    const seg = SEGMENTS.find((s) => t >= s.from && t < s.to) || SEGMENTS[SEGMENTS.length - 1];
    const k = Math.max(0, Math.min(1, (t - seg.from) / (seg.to - seg.from)));
    return seg.bpmFrom + (seg.bpmTo - seg.bpmFrom) * k;
  }

  // ---------- 程序化塔（兜底，视觉模式下 build） ----------
  function buildTower() {
    const pos = ctx.towerPos || TOWER_POS;
    group = new THREE.Group();
    group.name = 'boss-tower';
    group.position.set(pos[0], pos[1], pos[2]);
    scene.add(group);

    const matStone = new THREE.MeshStandardMaterial({ color: 0x2b3557, roughness: 0.85, metalness: 0.15 });
    const matMetal = new THREE.MeshStandardMaterial({
      color: 0x6b7bb5, roughness: 0.4, metalness: 0.7,
      emissive: 0x1b2a66, emissiveIntensity: 0.5,
    });
    const matClock = new THREE.MeshStandardMaterial({
      color: 0x9fd6ff, roughness: 0.25, metalness: 0.3,
      emissive: 0x2c8fb0, emissiveIntensity: 0.8,
      transparent: true, opacity: 0.86, side: THREE.DoubleSide,
    });

    // 八角石质基座 0–0.6m
    const base = new THREE.Mesh(new THREE.CylinderGeometry(0.9, 1.05, 0.6, 8), matStone);
    base.position.set(0, 0.3, 0);
    // 竖直塔身 0.6–5.0m
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.42, 4.4, 8), matMetal);
    shaft.position.set(0, 2.8, 0);
    // 半透明钟面 4.2–5.0m（正面朝 +Z）
    const clock = new THREE.Mesh(new THREE.CircleGeometry(0.62, 32), matClock);
    clock.position.set(0, 4.6, 0.43);
    // 能量环：随 combo 变亮
    const rings = [];
    for (let i = 0; i < 3; i++) {
      const r = new THREE.Mesh(
        new THREE.TorusGeometry(0.44, 0.035, 8, 24),
        new THREE.MeshBasicMaterial({ color: 0x6fe6ff, transparent: true, opacity: 0.65 }),
      );
      r.rotation.x = Math.PI / 2;
      r.position.set(0, 1.3 + i * 1.2, 0);
      group.add(r);
      rings.push(r);
    }
    // 水晶摆锤：绕顶点枢轴摆动
    const pivot = new THREE.Group();
    pivot.position.set(0, 4.6, 0.7);
    const bob = new THREE.Mesh(
      new THREE.OctahedronGeometry(0.3, 0),
      new THREE.MeshStandardMaterial({
        color: 0x8fe8ff, emissive: 0x6fe6ff, emissiveIntensity: 0.9, metalness: 0.6, roughness: 0.2,
      }),
    );
    bob.position.set(0, -1.4, 0);
    pivot.add(bob);
    // 塔顶平台（资产未生成 → 程序化补齐）
    const platform = new THREE.Mesh(new THREE.CylinderGeometry(1.25, 1.35, 0.22, 8), matStone);
    platform.position.set(0, 5.05, 0);

    group.add(base, shaft, clock, pivot, platform);
    return { group, base, shaft, clock, pivot, bob, rings, platform };
  }

  /** 用加载成功的 raw 件替换对应程序化部件（归一化高度、XZ 居中、底面贴地） */
  function swapInRaw(holder, model, targetHeight, targetPos) {
    const box = new THREE.Box3().setFromObject(model);
    const size = box.getSize(new THREE.Vector3());
    const s = targetHeight / Math.max(size.y || 1, 0.0001);
    model.scale.setScalar(s);
    const b2 = new THREE.Box3().setFromObject(model);
    model.position.set(
      targetPos[0] - (b2.min.x + b2.max.x) / 2,
      targetPos[1] - b2.min.y,
      targetPos[2] - (b2.min.z + b2.max.z) / 2,
    );
    const parent = holder.parent || group;
    parent.remove(holder);
    parent.add(model);
  }

  function loadRawIfNeeded() {
    if (!visual || rawRequested || disposed) return;
    rawRequested = true;
    const holders = { base: refs.base, shaft: refs.shaft, clock: refs.clock, pendulum: refs.bob };
    const load = ctx.loadGLB || (async (url) => {
      try {
        const mod = await import('../vendor/GLTFLoader.js');
        return await new Promise((resolve) => {
          new mod.GLTFLoader().load(url, (g) => resolve(g.scene), undefined, () => resolve(null));
        });
      } catch (e) { return null; }
    });
    Promise.allSettled(TOWER_PARTS.map((p) => Promise.resolve(load(p.file)).catch(() => null)))
      .then((res) => {
        if (disposed || !refs) return;
        res.forEach((r, i) => {
          if (r.status !== 'fulfilled' || !r.value) return;   // 单件失败 → 保留程序化部件
          const p = TOWER_PARTS[i];
          try { swapInRaw(holders[p.key], r.value, p.height, p.pos); } catch (e) { /* 保留兜底 */ }
        });
      }).catch(() => { /* 整体失败：程序化塔已在场，不影响玩法 */ });
  }

  function start() {
    notes = buildBossChart();
    elapsed = 0; combo = 0; maxCombo = 0; result = null;
    if (visual && !refs) {
      try { refs = buildTower(); } catch (e) { refs = null; }
    }
    loadRawIfNeeded();     // 延迟加载：只有 start() 后才请求 4 件 raw
    running = true;
    hudCreate();           // 视觉模式才会真的建 DOM（纯逻辑模式为空操作）
    return true;
  }

  function hit(lane) {
    if (!running) return { ok: false, reason: 'not-running' };
    const l = Number(lane) | 0;
    if (l < 0 || l > 2) return { ok: false, reason: 'bad-lane' };
    let best = null; let bestDiff = Infinity;
    for (const n of notes) {
      if (n.judged || n.lane !== l) continue;
      const d = Math.abs(n.t - elapsed);
      if (d < bestDiff) { bestDiff = d; best = n; }
    }
    if (!best || bestDiff > JUDGE_WINDOW) return { ok: false, reason: 'no-note' };
    best.judged = true;
    best.result = bestDiff <= PERFECT_WINDOW ? 'perfect' : 'good';
    combo += 1;
    if (combo > maxCombo) maxCombo = combo;
    emitJudge(best.result, best);
    return { ok: true, judgement: best.result, segment: best.seg, combo };
  }

  function finish() {
    running = false;
    hudDestroy();
    const segments = SEGMENTS.map((seg, si) => {
      const list = notes.filter((n) => n.seg === si);
      const score = list.reduce((a, n) => a + (n.result === 'perfect' ? 1 : n.result === 'good' ? 0.6 : 0), 0);
      return {
        id: seg.id, name: seg.name,
        acc: list.length ? +(score / list.length).toFixed(4) : 0,
        total: list.length,
      };
    });
    const totalScore = notes.reduce((a, n) => a + (n.result === 'perfect' ? 1 : n.result === 'good' ? 0.6 : 0), 0);
    const overall = notes.length ? +(totalScore / notes.length).toFixed(4) : 0;
    const hits = notes.filter((n) => n.judged && n.result !== 'miss').length;
    const misses = notes.length - hits;
    result = {
      passed: segments.every((s) => s.acc >= THRESH_SEG) && overall >= THRESH_TOTAL,
      overall, segments, hits, misses, maxCombo,
      durationSec: DURATION,
    };
    try { if (onFinish) onFinish(result); } catch (e) { /* 集成方回调失败不影响本模块 */ }
    return result;
  }

  function update(dt) {
    if (!running || disposed) return state();
    elapsed += Math.max(0, Number(dt) || 0);
    for (const n of notes) {
      if (!n.judged && elapsed - n.t > JUDGE_WINDOW) {
        n.judged = true; n.result = 'miss'; combo = 0;
        emitJudge('miss', n);
      }
    }
    if (hud) {
      try { hudUpdate(Math.max(0, Number(dt) || 0)); } catch (e) { /* 提示层失败不影响判定 */ }
    }
    if (visual && refs) {
      try {
        const phase = elapsed * (bpmAt(elapsed) / 60) * Math.PI * 2;
        refs.pivot.rotation.z = Math.sin(phase) * 0.5;      // 摆锤随 BPM 摆动
        const glow = 0.35 + Math.min(1, combo / 20) * 1.4;
        for (const r of refs.rings) r.material.opacity = Math.min(1, 0.4 + glow * 0.4);
      } catch (e) { /* 视觉更新失败不影响判定 */ }
    }
    // 到时 或 全部拍点判定完毕（提前收尾，避免玩家敲完后干等）→ 结算
    if (elapsed >= DURATION || notes.every((n) => n.judged)) finish();
    return state();
  }

  function stop() {
    hudDestroy();
    if (!running) return false;
    running = false;
    return true;
  }

  function state() {
    const judged = notes.filter((n) => n.judged).length;
    return {
      running, elapsed: +elapsed.toFixed(3), combo, maxCombo,
      judged, total: notes.length, result,
      bpm: +bpmAt(Math.min(elapsed, DURATION - 0.001)).toFixed(2),
      segment: Math.min(2, Math.max(0, SEGMENTS.findIndex((s) => elapsed >= s.from && elapsed < s.to))),
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    running = false;
    hudDestroy();
    if (visual && group) {
      try {
        group.traverse((o) => {
          if (o.geometry) o.geometry.dispose();
          if (o.material) {
            const mats = Array.isArray(o.material) ? o.material : [o.material];
            mats.forEach((m) => m && m.dispose && m.dispose());
          }
        });
        if (group.parent) group.parent.remove(group);
      } catch (e) { /* 清理失败不影响流程 */ }
    }
    group = null; refs = null;
  }

  /** 只读谱面视图（QA 用：精确跳到拍点验证判定，不暴露内部可变状态） */
  function chart() {
    return notes.map((n) => ({ t: +n.t.toFixed(4), lane: n.lane, seg: n.seg, judged: n.judged, result: n.result }));
  }

  return { start, update, hit, stop, dispose, canStart, state, gate, chart };
}
