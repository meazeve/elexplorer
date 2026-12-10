/**
 * ============================================================
 * 《Elexplorer（电子探索）》—— 开场 3D 演出（opening.js）
 * ============================================================
 * 45 秒 / 8 个镜头，自己一条 rAF 循环，独立渲染器，结束时彻底清理。
 * 资产来自 Aholo/Lux3D 生成的静态 GLB（无骨骼），全部用变换驱动。
 *
 * 设计底线：**资产缺失也必须能完整演完**（任何 404 自动回落剪影/几何体）。
 * 用法：await playOpening({ onShot, bgm });  // 任意键跳过
 *
 * 分镜（秒）：
 *   0–5   静默黑场，音符碎裂成灰
 *   5–9   残破乐符碎片（shard）浮起，胸口残响搏动
 *   9–14  三片碎片裂开飞散
 *   14–20 三位少女依次显现（律析 / 阿琉 / 聆月）
 *   20–26 三人身影向中心合拢、重叠 → 无名歌者
 *   26–32 初始乐台升起，碎片归位成完整乐符，光柱冲天
 *   32–38 主角背影走向乐台
 *   38–45 标题与提示，收束
 */

import * as THREE from './vendor/three.module.js';
import { GLTFLoader } from './vendor/GLTFLoader.js';

// B1（2026-11-17）：开场演出用 `_opt` 精简版（合计 16.58 MB，原版 42.97 MB，省约 26.4 MB）。
// 必须与 adventure/index.js 的 A1（NPC_MODELS）成对改：那是另一套加载入口（静态兜底），
// 只改一处会出现"开场用精简版、兜底又拉全量版"的半修状态。
// ⚠ 注意 note 的改名不是简单加后缀：`note_full.glb` → `note_full_opt.glb`。
const ASSETS = {
  luxi: 'models/opening/luxi_opt.glb',
  aliu: 'models/opening/aliu_opt.glb',
  lingyue: 'models/opening/lingyue_opt.glb',
  shard: 'models/opening/shard_opt.glb',
  note: 'models/opening/note_full_opt.glb',
  // 无名歌者：镜 5「三面融合」后浮现的核心意象。
  // 静态 GLB（无 _opt 精简版），文件已实测存在；缺资产时回落剪影，不影响演出。
  singer: 'models/opening/singer.glb',
};

const GIRL_COLORS = { luxi: 0x5c7cfa, aliu: 0xff922b, lingyue: 0x94d2bd };
const DURATION = 45;

/**
 * 开场字幕（8 句，与 8 个分镜一一对应，每句 ≤24 字）。
 * 这是世界观的"正典"开场白，与《世界观设定.md》§开场字幕、story_bible.js 同源。
 * 改这里要同步改文档；qa/npc_consistency.mjs 会核对句数与长度。
 */
export const SUBTITLES = [
  '世界不是被创造的，是被连接起来的。',
  '后来连接断了。没有人听见断裂的声音——',
  '因为断的，正是「听见」本身。',
  '一份灵魂，拆成三个方向。秩序、即兴、聆听。',
  '她们不记得彼此，却对着同一段旋律停下。',
  '你是最后一个还没掉线的节点。',
  '网在日志里管你叫——Elexplorer。',
  '不是修复世界。是决定，让谁留下来。',
];

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smooth = (v) => {
  const t = clamp01(v);
  return t * t * (3 - 2 * t);
};
/** 在 [a,b] 区间内的归一化进度（0~1），区间外夹紧 */
const seg = (t, a, b) => clamp01((t - a) / Math.max(0.0001, b - a));

function loadGLB(loader, url) {
  return new Promise((resolve) => {
    loader.load(
      url,
      (gltf) => resolve(gltf.scene),
      undefined,
      () => resolve(null),   // 失败返回 null，由调用方回落
    );
  });
}

/**
 * 由单个 shard 源生成 count 个**真正独立**的碎片实例。
 * 每片 = 独立 Object3D（保留源层级与局部变换）+ 独立几何 + 独立材质，
 * 因此三片可分别驱动位移/旋转/缩放/自发光，而不是三份共享材质的 clone 冒充。
 * 若源里没有 Mesh，调用方仍保留原几何体占位（见 swapIn 前的占位循环）。
 */
function makeIndependentShards(src, count) {
  const out = [];
  for (let i = 0; i < count; i++) {
    const root = src.clone(true);          // 保留层级与局部变换
    root.name = 'shard-independent-' + i;
    root.traverse((o) => {
      if (!o.isMesh) return;
      if (o.geometry) o.geometry = o.geometry.clone();   // 独立几何，不共享 buffer
      const isArr = Array.isArray(o.material);
      const mats = (isArr ? o.material : [o.material]).map((m) => {
        if (!m) return m;
        const c = m.clone();                            // 独立材质，可分别驱动亮度/透明度
        if ('transparent' in c) c.transparent = true;
        // 轻微色相偏移：三片在视觉上也是可区分的独立个体
        if (c.color && typeof c.color.offsetHSL === 'function') c.color.offsetHSL(i * 0.035, 0, 0);
        return c;
      });
      o.material = isArr ? mats : mats[0];
    });
    out.push(root);
  }
  return out;
}

/** 归一化到指定高度、脚底贴 y=0、水平居中 */
function normalize(obj, height = 2.4) {
  const box = new THREE.Box3().setFromObject(obj);
  const size = box.getSize(new THREE.Vector3());
  const s = height / Math.max(size.y || 1, 0.0001);
  obj.scale.setScalar(s);
  const b2 = new THREE.Box3().setFromObject(obj);
  obj.position.x -= (b2.min.x + b2.max.x) / 2;
  obj.position.z -= (b2.min.z + b2.max.z) / 2;
  obj.position.y -= b2.min.y;
  return obj;
}

/** 剪影人形：模型缺失时的占位（也是一个纯色方块人） */
function makeSilhouette(color = 0x2a3560, height = 2.4) {
  const g = new THREE.Group();
  const mat = new THREE.MeshStandardMaterial({
    color, emissive: color, emissiveIntensity: 0.35, roughness: 0.8, metalness: 0,
  });
  const body = new THREE.Mesh(new THREE.CapsuleGeometry(height * 0.16, height * 0.44, 6, 12), mat);
  body.position.y = height * 0.5;
  const head = new THREE.Mesh(new THREE.SphereGeometry(height * 0.11, 14, 12), mat);
  head.position.y = height * 0.86;
  g.add(body, head);
  return g;
}

export async function playOpening(opts = {}) {
  const {
    onShot = null,
    bgm = null,
    seenKey = 'bn_opening_seen',
    force = false,
  } = opts;

  if (!force && typeof localStorage !== 'undefined' && localStorage.getItem(seenKey) === '1') {
    return { skipped: true, reason: 'already-seen' };
  }

  // ---------- 覆盖层（自带 canvas，不动游戏的两个画布） ----------
  const wrap = document.createElement('div');
  wrap.id = 'opening-layer';
  wrap.style.cssText = 'position:fixed;inset:0;z-index:9999;background:#03040a;overflow:hidden;';
  const canvas = document.createElement('canvas');
  canvas.style.cssText = 'display:block;width:100%;height:100%;';
  wrap.appendChild(canvas);

  const title = document.createElement('div');
  title.style.cssText = [
    'position:absolute', 'left:0', 'right:0', 'bottom:18%', 'text-align:center',
    'color:#e8ecff', 'opacity:0', 'transition:opacity .6s', 'pointer-events:none',
    'font:600 clamp(24px,4vw,54px)/1.2 "Noto Serif SC",serif', 'letter-spacing:.16em',
    'text-shadow:0 0 28px rgba(120,160,255,.65)',
  ].join(';');
  title.textContent = 'Elexplorer';
  wrap.appendChild(title);

  const hint = document.createElement('div');
  hint.style.cssText = [
    'position:absolute', 'left:0', 'right:0', 'bottom:11%', 'text-align:center',
    'color:#8f9bd0', 'opacity:0', 'transition:opacity .5s', 'pointer-events:none',
    'font:500 clamp(11px,1.3vw,15px)/1.6 system-ui,sans-serif', 'letter-spacing:.22em',
  ].join(';');
  hint.textContent = '按 D F J K 开始';
  wrap.appendChild(hint);

  // 字幕：顶部居中，与底部标题/提示错开；随分镜淡入淡出（cleanup 时随 wrap 一起摘除）
  const sub = document.createElement('div');
  sub.style.cssText = [
    'position:absolute', 'left:0', 'right:0', 'top:9%', 'text-align:center',
    'color:#cdd6ff', 'opacity:0', 'pointer-events:none', 'padding:0 8vw',
    'font:500 clamp(14px,2.1vw,24px)/1.7 "Noto Serif SC",serif', 'letter-spacing:.08em',
    'text-shadow:0 0 18px rgba(90,120,220,.55)',
  ].join(';');
  wrap.appendChild(sub);

  const skipTip = document.createElement('div');
  skipTip.style.cssText = [
    'position:absolute', 'right:18px', 'bottom:18px', 'color:#5c678f',
    'font:400 12px/1 system-ui,sans-serif', 'letter-spacing:.1em', 'pointer-events:none',
  ].join(';');
  skipTip.textContent = '任意键跳过';
  wrap.appendChild(skipTip);
  document.body.appendChild(wrap);

  // ---------- 渲染器 ----------
  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false });
  } catch (e) {
    // 没有 WebGL：立刻结束，别卡住玩家
    wrap.remove();
    console.warn('[开场] WebGL 不可用，跳过', e && e.message);
    return { skipped: true, reason: 'no-webgl' };
  }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.setClearColor(0x060812, 1);

  const scene = new THREE.Scene();
  scene.fog = new THREE.FogExp2(0x060812, 0.028);
  const camera = new THREE.PerspectiveCamera(52, 1, 0.1, 200);
  camera.position.set(0, 2.2, 9);
  camera.lookAt(0, 1.2, 0);

  scene.add(new THREE.AmbientLight(0x8fa0e0, 1.15));
  const keyLight = new THREE.DirectionalLight(0xffffff, 2.6);
  keyLight.position.set(3, 8, 6);
  scene.add(keyLight);
  const fillLight = new THREE.DirectionalLight(0x7f8fd0, 1.1);   // 补光：照亮正面细节
  fillLight.position.set(-4, 3, 7);
  scene.add(fillLight);
  const rimLight = new THREE.PointLight(0x5b6cff, 26, 40);
  rimLight.position.set(0, 2.4, 3);
  scene.add(rimLight);
  const pulseLight = new THREE.PointLight(0x6fe6ff, 0, 18);   // 胸口残响搏动
  pulseLight.position.set(0, 1.4, 2.2);
  scene.add(pulseLight);

  // 三少女各自的同色补光（灵魂三面的视觉标识）
  const girlLights = [];
  for (const c of [GIRL_COLORS.luxi, GIRL_COLORS.aliu, GIRL_COLORS.lingyue]) {
    const l = new THREE.PointLight(c, 0, 9);
    scene.add(l);
    girlLights.push(l);
  }

  // 地面
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(80, 80),
    new THREE.MeshStandardMaterial({ color: 0x080a14, roughness: 0.95, metalness: 0.05 }),
  );
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -0.01;
  scene.add(floor);

  // ---------- 资产：先放占位，加载成功再替换（绝不阻塞演出） ----------
  const loader = new GLTFLoader();

  // 三少女：先用剪影占位（缺资产也能演）
  const girls = [
    { obj: makeSilhouette(GIRL_COLORS.luxi), x: -2.6, color: GIRL_COLORS.luxi, key: 'luxi' },
    { obj: makeSilhouette(GIRL_COLORS.aliu), x: 0, color: GIRL_COLORS.aliu, key: 'aliu' },
    { obj: makeSilhouette(GIRL_COLORS.lingyue), x: 2.6, color: GIRL_COLORS.lingyue, key: 'lingyue' },
  ];
  for (const g of girls) {
    g.obj.position.z = -1.4;
    g.obj.visible = false;
    scene.add(g.obj);
  }

  // 三片乐符碎片：先用几何体占位
  const shards = [];
  for (let i = 0; i < 3; i++) {
    const obj = new THREE.Mesh(
      new THREE.TetrahedronGeometry(0.3),
      new THREE.MeshStandardMaterial({
        color: 0xc9a24b, emissive: 0x6fe6ff, emissiveIntensity: 0.5, metalness: 0.7, roughness: 0.3,
      }),
    );
    obj.visible = false;
    scene.add(obj);
    shards.push(obj);
  }

  // 完整乐符：先用几何体占位
  let fullNote = new THREE.Mesh(
    new THREE.TorusKnotGeometry(0.32, 0.1, 80, 12),
    new THREE.MeshStandardMaterial({
      color: 0x8fe8ff, emissive: 0x6fe6ff, emissiveIntensity: 1.2, metalness: 0.5, roughness: 0.2,
    }),
  );
  fullNote.visible = false;
  fullNote.position.set(0, 1.6, 0);
  scene.add(fullNote);

  // 无名歌者：镜 5「三面融合」后浮现（先用剪影占位，缺资产也能演完）
  let singer = makeSilhouette(0xb9c8ff, 2.7);
  singer.position.set(0, 0, -1.0);
  singer.visible = false;
  scene.add(singer);

  /** 把占位对象整体换成真实模型（保持父级与可见性） */
  function swapIn(holder, modelObj, height) {
    const real = normalize(modelObj, height);
    real.position.copy(holder.position);
    real.rotation.copy(holder.rotation);
    real.scale.copy(holder.scale);
    real.visible = holder.visible;
    real.userData = holder.userData;
    scene.remove(holder);
    scene.add(real);
    try {
      holder.traverse && holder.traverse((o) => {
        if (o.geometry) o.geometry.dispose();
      });
    } catch (e) { /* 占位资源释放失败可忽略 */ }
    return real;
  }

  /** 单独驱动一片挂坠碎片的亮度：每片相位不同 = 三片各自可独立驱动 */
  function pulseShard(sh, t, i) {
    sh.traverse((o) => {
      if (!o.isMesh || !o.material) return;
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of mats) {
        if (m && 'emissiveIntensity' in m) {
          m.emissiveIntensity = 0.35 + 0.45 * (0.5 + 0.5 * Math.sin(t * 2.1 + i * 2.2));
        }
      }
    });
  }

  // 异步替换（allSettled：任一失败都不影响其他，也不抛）
  Promise.allSettled([
    loadGLB(loader, ASSETS.luxi),
    loadGLB(loader, ASSETS.aliu),
    loadGLB(loader, ASSETS.lingyue),
    loadGLB(loader, ASSETS.shard),
    loadGLB(loader, ASSETS.note),
    loadGLB(loader, ASSETS.singer),
  ]).then((res) => {
    if (finished) return;
    const val = (i) => (res[i].status === 'fulfilled' ? res[i].value : null);
    // 角色
    ['luxi', 'aliu', 'lingyue'].forEach((key, i) => {
      const src = val(i);
      if (!src) return;
      const g = girls[i];
      g.obj = swapIn(g.obj, src, 2.4);
    });
    // 挂坠三片：由单个 shard 源生成 3 个独立实例。
    // 每片是独立 Object3D + 独立几何 + 独立材质，可分别驱动变换与自发光；
    // 不再用 shardSrc.clone(true) 冒充（那样三片共享材质，无法独立控制）。
    const shardSrc = val(3);
    if (shardSrc) {
      const instances = makeIndependentShards(shardSrc, shards.length);
      for (let i = 0; i < shards.length; i++) {
        shards[i] = swapIn(shards[i], instances[i], 0.7);
      }
    }
    // 完整乐符
    const noteSrc = val(4);
    if (noteSrc) fullNote = swapIn(fullNote, noteSrc, 1.1);
    // 无名歌者：三面融合的落点
    const singerSrc = val(5);
    if (singerSrc) singer = swapIn(singer, singerSrc, 2.8);
  }).catch(() => { /* 资产整体失败：继续用占位演完 */ });

  // 初始乐台（程序化：生成的服务对"环境"不稳定，这里用几何体保证可用）
  const platform = new THREE.Group();
  const discMat = new THREE.MeshStandardMaterial({ color: 0x1b2340, roughness: 0.7, metalness: 0.3, emissive: 0x101a3a, emissiveIntensity: 0.6 });
  const disc = new THREE.Mesh(new THREE.CylinderGeometry(3.0, 3.4, 0.28, 48), discMat);
  disc.position.y = -0.14;
  platform.add(disc);
  const ringMat = new THREE.MeshBasicMaterial({ color: 0x6fe6ff, transparent: true, opacity: 0.85 });
  const ring = new THREE.Mesh(new THREE.RingGeometry(1.7, 2.0, 48), ringMat);
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.02;
  platform.add(ring);
  // 断柱
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    const p = new THREE.Mesh(
      new THREE.CylinderGeometry(0.12, 0.16, 0.7 + (i % 3) * 0.25, 8),
      new THREE.MeshStandardMaterial({ color: 0x2a3352, roughness: 0.85, metalness: 0.1 }),
    );
    p.position.set(Math.cos(a) * 2.75, 0.3 + (i % 3) * 0.12, Math.sin(a) * 2.75);
    p.rotation.z = (i % 2 ? 0.12 : -0.1);
    platform.add(p);
  }
  platform.position.y = -6;   // 从地下升起
  scene.add(platform);

  // 光柱
  const beamMat = new THREE.MeshBasicMaterial({
    color: 0x9fd6ff, transparent: true, opacity: 0,
    blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
  });
  const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 1.5, 22, 24, 1, true), beamMat);
  beam.position.y = 8;
  scene.add(beam);

  // 碎裂音符粒子（镜 1）
  const particleCount = 260;
  const pGeo = new THREE.BufferGeometry();
  const pPos = new Float32Array(particleCount * 3);
  const pSeed = new Float32Array(particleCount);
  for (let i = 0; i < particleCount; i++) {
    pPos[i * 3] = (Math.random() - 0.5) * 16;
    pPos[i * 3 + 1] = Math.random() * 7 + 0.5;
    pPos[i * 3 + 2] = (Math.random() - 0.5) * 12 - 2;
    pSeed[i] = Math.random();
  }
  pGeo.setAttribute('position', new THREE.BufferAttribute(pPos, 3));
  const pMat = new THREE.PointsMaterial({
    color: 0x9aa7d8, size: 0.09, transparent: true, opacity: 0.9,
    blending: THREE.AdditiveBlending, depthWrite: false,
  });
  const particles = new THREE.Points(pGeo, pMat);
  scene.add(particles);

  // 主角剪影（镜 7）
  const hero = makeSilhouette(0x151a2e, 2.5);
  hero.position.set(0, 0, 7);
  hero.visible = false;
  scene.add(hero);

  // ---------- 尺寸 ----------
  function resize() {
    const w = wrap.clientWidth || window.innerWidth;
    const h = wrap.clientHeight || window.innerHeight;
    renderer.setSize(w, h, false);
    camera.aspect = Math.max(0.3, w / h);
    camera.updateProjectionMatrix();
  }
  resize();
  window.addEventListener('resize', resize);

  // ---------- 生命周期 ----------
  let raf = 0;
  let finished = false;
  let resolveFn = null;
  const done = new Promise((res) => { resolveFn = res; });
  const t0 = performance.now();

  function cleanup() {
    if (finished) return;
    finished = true;
    cancelAnimationFrame(raf);
    window.removeEventListener('resize', resize);
    window.removeEventListener('keydown', onSkip, true);
    wrap.removeEventListener('pointerdown', onSkip, true);
    // 关键：必须把覆盖层从 DOM 摘掉，否则它会一直盖住游戏
    try { wrap.remove(); } catch (e) { /* 忽略 */ }
    try {
      scene.traverse((o) => {
        if (o.geometry) o.geometry.dispose();
        if (o.material) {
          const mats = Array.isArray(o.material) ? o.material : [o.material];
          mats.forEach((m) => m.dispose && m.dispose());
        }
      });
      renderer.dispose();
    } catch (e) { /* 清理失败不影响流程 */ }
    try {
      if (bgm && bgm.stop) bgm.stop(0.4);
    } catch (e) { /* 忽略 */ }
    if (typeof localStorage !== 'undefined') localStorage.setItem(seenKey, '1');
    if (typeof window !== 'undefined' && window.__openingState) window.__openingState.stage = 'closed';
    resolveFn({ skipped: false });
  }

  function onSkip() {
    if (typeof window !== 'undefined' && window.__openingState) window.__openingState.closed = true;
    cleanup();
  }

  window.addEventListener('keydown', onSkip, true);
  wrap.addEventListener('pointerdown', onSkip, true);
  // 诊断标记（供自动化确认监听已就位）
  if (typeof window !== 'undefined') {
    window.__openingState = {
      stage: 'listening', started: performance.now(), closed: false,
      singerAsset: ASSETS.singer,   // 歌者资产路径（供 QA 核对已接线）
      shards: shards.length,        // 3 片独立挂坠对象（供 QA 核对数量）
      subtitles: SUBTITLES.length,  // 8 句开场字幕（供 QA 核对已接线）
    };
  }

  // ---------- 每帧：按时间推进镜头 ----------
  let lastShot = -1;
  function frame() {
    if (finished) return;
    const t = (performance.now() - t0) / 1000;

    // 镜头切换回调 + 字幕
    const shots = [0, 5, 9, 14, 20, 26, 32, 38];
    let idx = 0;
    for (let i = 0; i < shots.length; i++) if (t >= shots[i]) idx = i;
    if (idx !== lastShot) {
      lastShot = idx;
      sub.textContent = SUBTITLES[idx] || '';
      onShot && onShot(idx);
    }
    // 字幕在本镜头内淡入(0.6s)→停留→淡出(0.7s)，镜头交界处自然留白
    const subStart = shots[idx];
    const subEnd = shots[idx + 1] !== undefined ? shots[idx + 1] : DURATION;
    const subIn = smooth(seg(t, subStart, subStart + 0.6));
    const subOut = 1 - smooth(seg(t, subEnd - 0.7, subEnd));
    sub.style.opacity = String(Math.min(subIn, subOut));

    // --- 镜 1（0–5）：音符碎裂成灰 ---
    const s1 = seg(t, 0, 5);
    pMat.opacity = s1 < 0.35 ? smooth(s1 / 0.35) * 0.95 : Math.max(0, 0.95 * (1 - (s1 - 0.35) / 0.65));
    particles.position.y = -smooth(s1) * 1.6;
    particles.rotation.y = t * 0.05;
    camera.position.z = 9 - smooth(s1) * 1.2;

    // --- 镜 2（5–9）：碎片浮起 + 残响搏动 ---
    const s2 = seg(t, 5, 9);
    shards.forEach((sh, i) => {
      sh.visible = t >= 5;
      const ang = (i / 3) * Math.PI * 2;
      sh.position.set(Math.cos(ang) * 0.42, 1.5, Math.sin(ang) * 0.42);
      sh.rotation.set(t * 0.7 + i, t * 0.9, t * 0.5);
      sh.scale.setScalar(Math.max(0.001, smooth(s2)));
      pulseShard(sh, t, i);   // 每片独立相位的亮度呼吸（三片互不共享材质）
    });
    pulseLight.intensity = t >= 5 ? (5 + Math.sin(t * 5.2) * 4.5) * smooth(s2) : 0;

    // --- 镜 3（9–14）：三片飞散 ---
    const s3 = seg(t, 9, 14);
    if (t >= 9) {
      const spread = smooth(s3) * 5.2;
      shards.forEach((sh, i) => {
        const ang = (i / 3) * Math.PI * 2 + 0.4;
        sh.position.x = Math.cos(ang) * (0.42 + spread);
        sh.position.z = Math.sin(ang) * (0.42 + spread * 0.45);
        sh.position.y = 1.5 + Math.sin(t * 1.6 + i) * 0.15;
      });
      camera.position.x = Math.sin(s3 * Math.PI) * 0.6;
    }

    // --- 镜 4（14–20）：三位少女依次显现 ---
    const s4 = seg(t, 14, 20);
    girls.forEach((g, i) => {
      const start = 14 + i * 1.5;
      const local = seg(t, start, start + 2.2);
      g.obj.visible = t >= start && t < 28.5;
      const float = Math.sin(t * 1.2 + i * 1.7) * 0.05;
      // 位置/旋转/缩放每帧继续计算：角色不可见时也保持运动状态连续，避免再次显现时跳变。
      g.obj.position.x = g.x * (1 + (1 - smooth(local)) * 0.35);
      g.obj.position.y = float;
      g.obj.rotation.y = (1 - smooth(local)) * 0.6 - 0.15;
      g.obj.scale.setScalar(0.001 + smooth(local) * 1);
      // 同色补光跟随角色，淡入淡出与角色一致
      const gl = girlLights[i];
      if (gl) {
        gl.position.set(g.obj.position.x, 1.5, 1.2);
        gl.intensity = g.obj.visible ? 9 * smooth(local) * (0.85 + Math.sin(t * 2.2 + i) * 0.15) : 0;
      }
    });
    if (t >= 14 && t < 26) camera.position.z = 9 - smooth(s4) * 1.6;
    camera.position.x *= (1 - smooth(seg(t, 14, 20)));

    // --- 镜 5（20–26）：三人合拢重叠 → 无名歌者 ---
    const s5 = seg(t, 20, 26);
    if (t >= 20) {
      const fuse = smooth(seg(t, 23.0, 26.0));        // 融合进度：三人让位给歌者
      girls.forEach((g, i) => {
        const k = smooth(s5);
        g.obj.position.x = g.x * (1 - k);            // 向中心收拢
        g.obj.rotation.y = -0.15 + k * 0.15;
        // 重叠时用缩放收束 + 轻微上浮表现融合；融合完成后三人缩为 0，
        // 把舞台交给从同一中心浮现的无名歌者（"三面归一"）。
        g.obj.scale.setScalar(Math.max(0.001, (1 - k * 0.02) * (1 - fuse)));
        g.obj.position.y = Math.sin(t * 1.2 + i * 1.7) * 0.05 + k * 0.06;
      });
      // 无名歌者：缩放淡入 → 主角上台前渐隐。资产缺失时由剪影占位顶上。
      const rise = smooth(seg(t, 22.8, 26.2));
      const fall = 1 - smooth(seg(t, 32.5, 36.5));
      const singerAmt = rise * fall;
      singer.visible = singerAmt > 0.002;
      singer.scale.setScalar(Math.max(0.001, singerAmt));
      singer.position.set(0, Math.sin(t * 1.05) * 0.04 + rise * 0.06, -1.0 + rise * 0.35);
      singer.rotation.y = Math.sin(t * 0.5) * 0.08;
      camera.position.y = 2.2 + k5(s5) * 0.5;
      camera.position.z = 7.4 + Math.sin(s5 * Math.PI) * 1.2;
      camera.lookAt(0, 1.2, 0);
    }
    function k5(v) { return smooth(v); }

    // --- 镜 6（26–32）：乐台升起 + 碎片归位 + 光柱 ---
    const s6 = seg(t, 26, 32);
    platform.position.y = -6 + smooth(s6) * 6;
    if (t >= 26) {
      girls.forEach((g) => { g.obj.visible = t < 28.5; });   // 融合后隐去
      shards.forEach((sh, i) => {
        const k = smooth(seg(t, 26.5, 31.5));
        const ang = (i / 3) * Math.PI * 2;
        const r = 2.6 * (1 - k);
        sh.position.set(Math.cos(ang) * r, 1.5 + k * (1.6 - 1.5), Math.sin(ang) * r * 0.7);
        sh.rotation.set(t * 0.8 + i, t * 0.6, t * 0.4);
        sh.scale.setScalar(1 - k * 0.55);
      });
      const s6b = seg(t, 30, 32);
      fullNote.visible = t >= 30;
      fullNote.scale.setScalar(0.001 + smooth(s6b) * 1);
      fullNote.rotation.y = t * 0.8;
      beamMat.opacity = smooth(seg(t, 29, 32)) * 0.5;
      camera.position.set(Math.sin(t * 0.3) * 0.5, 2.6 + s6 * 0.6, 11 - s6 * 1.5);
      camera.lookAt(0, 1.5, 0);
    }

    // --- 镜 7（32–38）：主角背影走向乐台 ---
    const s7 = seg(t, 32, 38);
    hero.visible = t >= 32;
    hero.position.z = 7 - smooth(s7) * 5.2;
    hero.position.x = 0;
    hero.rotation.y = Math.PI;   // 背对镜头
    if (t >= 32) {
      camera.position.set(0, 2.4, hero.position.z + 2.6);
      camera.lookAt(0, 1.5, -1);
      shards.forEach((sh) => { sh.visible = false; });
    }

    // --- 镜 8（38–45）：标题 ---
    if (t >= 38) {
      title.style.opacity = String(smooth(seg(t, 38, 40.5)));
      hint.style.opacity = String(smooth(seg(t, 40.5, 42.5)) * (0.6 + Math.sin(t * 3) * 0.4));
      camera.position.set(Math.sin(t * 0.25) * 0.35, 2.4, 5.6);
      camera.lookAt(0, 1.4, 0);
    }

    // 雾与整体呼吸
    scene.fog.color.setHex(0x060812);
    rimLight.intensity = 26 + Math.sin(t * 0.9) * 5;

    renderer.render(scene, camera);

    if (t >= DURATION) { cleanup(); return; }
    raf = requestAnimationFrame(frame);
  }
  raf = requestAnimationFrame(frame);

  // 若外部想主动控制音乐，这里不启动（由调用方决定）
  return done;
}

/** 让玩家能重看开场（设置项或控制台调用） */
export function resetOpeningSeen(seenKey = 'bn_opening_seen') {
  if (typeof localStorage !== 'undefined') localStorage.removeItem(seenKey);
}
