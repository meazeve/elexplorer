/**
 * ============================================================
 * 冒险模式 —— 3D 世界空间互动界面（ui3d.js）
 * ============================================================
 * 与 DOM 覆盖层不同，这里的 UI 完全生活在 3D 世界里：
 *   - 交互提示：悬浮在物体上方的 3D 标签（自动面向相机、随距离淡出）
 *   - 交互环：脚下/物体底部的脉冲光环
 *   - NPC 头顶姓名牌（含好感度进度弧）
 *   - 剧情提示浮标（离屏指示器，指向目标方向）
 *
 * 全部用 CanvasTexture 生成贴图，不依赖外部字体图集。
 */

import * as THREE from '../vendor/three.module.js';
import { createInteractionCore } from './interaction.js';

/** 用 canvas 画一张文字贴图 */
function makeLabelTexture(text, opts = {}) {
  const {
    fontSize = 46,
    padding = 22,
    color = '#dfe6ff',
    bg = 'rgba(8,11,22,0.82)',
    border = 'rgba(90,110,190,0.9)',
    radius = 14,
    maxWidth = 720,
  } = opts;

  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  const font = `600 ${fontSize}px "Noto Sans SC", system-ui, sans-serif`;
  ctx.font = font;
  const textW = Math.min(ctx.measureText(text).width, maxWidth);
  const w = Math.ceil(textW + padding * 2);
  const h = Math.ceil(fontSize + padding * 2);
  canvas.width = w;
  canvas.height = h;

  // 重设（canvas 尺寸变化会重置上下文）
  ctx.font = font;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  // 圆角背景
  ctx.fillStyle = bg;
  ctx.strokeStyle = border;
  ctx.lineWidth = 3;
  const r = Math.min(radius, h / 2);
  ctx.beginPath();
  ctx.moveTo(r, 1);
  ctx.lineTo(w - r, 1);
  ctx.quadraticCurveTo(w - 1, 1, w - 1, r);
  ctx.lineTo(w - 1, h - r);
  ctx.quadraticCurveTo(w - 1, h - 1, w - r, h - 1);
  ctx.lineTo(r, h - 1);
  ctx.quadraticCurveTo(1, h - 1, 1, h - r);
  ctx.lineTo(1, r);
  ctx.quadraticCurveTo(1, 1, r, 1);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = color;
  ctx.fillText(text, w / 2, h / 2 + 1);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return { texture: tex, aspect: w / h, canvas };
}

/** 创建一个始终面向相机的 3D 标签 */
export function createLabel(text, opts = {}) {
  const { height = 0.42, ...texOpts } = opts;
  const { texture, aspect } = makeLabelTexture(text, texOpts);
  const mat = new THREE.SpriteMaterial({
    map: texture, transparent: true, depthTest: false, depthWrite: false,
  });
  const sprite = new THREE.Sprite(mat);
  sprite.scale.set(height * aspect, height, 1);
  sprite.renderOrder = 999;
  sprite.userData.__label = true;

  // base：1 倍缩放下的原始尺寸。交互系统要按距离/状态乘系数，
  // 但 setText 会因文字长度改宽高比，所以这里始终维护最新 base。
  const label = {
    sprite,
    base: { x: height * aspect, y: height, height, aspect },
    /** 改文字（会重建贴图，调用方应只在文字真的变了时才调） */
    setText(newText, o2 = {}) {
      const r = makeLabelTexture(newText, { ...texOpts, ...o2 });
      mat.map.dispose();
      mat.map = r.texture;
      mat.needsUpdate = true;
      label.base.x = height * r.aspect;
      label.base.y = height;
      label.base.aspect = r.aspect;
      sprite.scale.set(label.base.x, label.base.y, 1);
    },
    setOpacity(v) { mat.opacity = v; },
    /** 底色相乘：遮挡/变暗时压暗贴图（不影响 alpha） */
    setColor(c) { mat.color.set(c); },
    /** 以 base 为底整体缩放（k=1 即原始尺寸） */
    setScale(k) {
      const s = Number.isFinite(k) ? Math.max(0.01, k) : 1;
      sprite.scale.set(label.base.x * s, label.base.y * s, 1);
    },
    dispose() {
      mat.map && mat.map.dispose();
      mat.dispose();
    },
  };
  return label;
}

/** 地面/物体底部的脉冲环 */
export function createPulseRing(radius = 0.9, color = 0x6fe6ff) {
  const geo = new THREE.RingGeometry(radius * 0.82, radius, 40);
  const mat = new THREE.MeshBasicMaterial({
    color, transparent: true, opacity: 0.65,
    side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.rotation.x = -Math.PI / 2;
  mesh.renderOrder = 10;

  let t = 0;
  return {
    mesh,
    setColor(c) { mat.color.setHex(c); },
    setOpacity(v) { mat.opacity = v; },
    update(dt) {
      t += dt;
      const k = (Math.sin(t * 2.4) + 1) / 2;
      mesh.scale.setScalar(1 + k * 0.14);
      mat.opacity = 0.35 + k * 0.4;
    },
    dispose() { geo.dispose(); mat.dispose(); },
  };
}

/**
 * NPC 头顶姓名牌 + 好感弧
 * 名字下方用一段圆弧表示好感度（0~100）
 */
export function createNameplate(name, colorHex = 0x5c7cfa) {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size / 2;
  const ctx = canvas.getContext('2d');
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;

  const mat = new THREE.SpriteMaterial({
    map: tex, transparent: true, depthTest: false, depthWrite: false,
  });
  const sprite = new THREE.Sprite(mat);
  sprite.scale.set(1.9, 0.95, 1);
  sprite.renderOrder = 1000;

  let lastName = '';
  let lastFavor = -1;

  function redraw(favor) {
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);

    // 名字
    ctx.font = '600 62px "Noto Serif SC", system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#e8ecff';
    ctx.shadowColor = 'rgba(120,160,255,.8)';
    ctx.shadowBlur = 18;
    ctx.fillText(name, w / 2, h * 0.34);
    ctx.shadowBlur = 0;

    // 好感弧（底部半圆进度）
    const cx = w / 2;
    const cy = h * 0.78;
    const rr = 96;
    const grad = Math.max(0, Math.min(1, favor / 100));
    ctx.lineWidth = 12;
    ctx.lineCap = 'round';
    ctx.strokeStyle = 'rgba(60,75,130,.85)';
    ctx.beginPath();
    ctx.arc(cx, cy, rr, Math.PI * 1.12, Math.PI * 1.88);
    ctx.stroke();
    if (grad > 0) {
      const c = new THREE.Color(colorHex);
      ctx.strokeStyle = `rgb(${Math.round(c.r * 255)},${Math.round(c.g * 255)},${Math.round(c.b * 255)})`;
      ctx.beginPath();
      ctx.arc(cx, cy, rr, Math.PI * 1.12, Math.PI * 1.12 + Math.PI * 0.76 * grad);
      ctx.stroke();
    }
    tex.needsUpdate = true;
  }

  redraw(0);

  return {
    sprite,
    setName(n) { if (n !== lastName) { lastName = n; redraw(lastFavor); } },
    setFavor(v) {
      const q = Math.round(v);
      if (q !== lastFavor) { lastFavor = q; redraw(q); }
    },
    dispose() { tex.dispose(); mat.dispose(); },
  };
}

/**
 * 交互系统的视觉默认值（opts.visual 可逐项覆盖）。
 * 数值刻意保守：单目标时观感与旧版一致，多目标/超范围/遮挡才出现新表现。
 */
const INTERACT_VIS = {
  showRangeScale: 2.0,       // 交互半径 × 该倍数以内：超范围也"变暗显示"而不是消失
  nearFadeFrom: 0.8,         // 该距离以内不再继续变淡
  sizeNear: 1.15,            // 距离 0 附近的标签尺寸系数
  sizeFar: 0.55,             // 最远处的标签尺寸系数（随距离缩放衰减的下限）
  sizeSlope: 0.075,          // 每米衰减
  dimOpacity: 0.2,           // 超范围（变暗显示）时的透明度
  candidateOpacity: 0.4,     // 多目标里"非当前目标"的透明度
  candidateScale: 0.78,      // 非当前目标的尺寸系数
  farScale: 0.62,            // 超范围目标的尺寸系数
  farHint: ' · 太远',         // 超范围时追加的提示（说明"亮着但不响应"的原因）
  multiHintCycle: ' · 再按 E 切换',        // 多目标 + 开启连按切换时的提示
  multiHintPlain: ' · 另有 {n} 个',        // 多目标但未开启切换时只报数量
  cycleWindowMs: 700,        // 连按判定的时间窗（毫秒）
  press: { pressed: 90, responding: 170, done: 160, pressedScale: 0.94, respondScale: 1.07 },
  occlusionInterval: 0.1,    // 遮挡探测节流（秒）——不做每帧全场景 raycast
  occlusionEyeHeight: 1.35,  // 视线起点：玩家脚底 + 该高度
  occlusionTargetRatio: 0.5, // 视线终点：锚点 + labelHeight × 该比例
  occlusionSoftness: 1.35,   // 球半径 × 该倍数以内算"擦边"（半遮挡）
  occlusionTint: 0.35,       // 遮挡时贴图压暗比例
};

function ixNum(v, d) { return Number.isFinite(v) ? v : d; }
function ixClamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
function ixClamp01(v) { return ixClamp(v, 0, 1); }

/**
 * 层级推断：index.js 现有 4 处 register 都没有传 tier 字段，靠 id 前缀兜底，
 * 这样"主线 > 支线 > 拾取 > 环境"立刻生效，index.js 不用改一行。
 * 想覆盖就显式传 `tier`（例如 register({ id:'npc_x', tier:'main', ... })），
 * 或用 opts.tierByPrefix 换一张表。
 */
const DEFAULT_TIER_BY_PREFIX = {
  stele: 'main',    // 石碑：主线必读
  statue: 'main',   // 乐台/雕塑：结局主线
  npc: 'side',      // 少女：支线
  item: 'pickup',   // 音符碎片：拾取
  lore: 'ambient',  // 环境看点
};

function inferTier(id, map) {
  const s = String(id === undefined || id === null ? '' : id);
  const i = s.indexOf('_');
  const head = i > 0 ? s.slice(0, i) : s;
  const table = map || DEFAULT_TIER_BY_PREFIX;
  return table[head] || null;
}

/** 把 occluders 归一成 {x,y,z,r} 球（支持 THREE.Object3D / {r} / {center,radius}） */
function normalizeOccluders(list) {
  const out = [];
  for (const o of (list || [])) {
    if (!o) continue;
    if (o.isObject3D === true) {
      const p = new THREE.Vector3();
      o.getWorldPosition(p);
      let r = 1.2;
      const g = o.geometry;
      if (g) {
        if (!g.boundingSphere) g.computeBoundingSphere();
        if (g.boundingSphere) {
          const s = Math.max(Math.abs(o.scale.x), Math.abs(o.scale.y), Math.abs(o.scale.z));
          r = g.boundingSphere.radius * (Number.isFinite(s) && s > 0 ? s : 1);
        }
      }
      out.push({ x: p.x, y: p.y, z: p.z, r });
    } else {
      const c = o.center || o;
      const r = ixNum(o.r, ixNum(o.radius, 1.2));
      out.push({ x: ixNum(c.x, 0), y: ixNum(c.y, 0), z: ixNum(c.z, 0), r });
    }
  }
  return out;
}

/**
 * 交互系统：管理"附近可交互对象 → 3D 提示标签"
 * 用法：
 *   const inter = createInteraction3D(scene);
 *   inter.register({ id, object3D, label, radius, onInteract });
 *   inter.update(playerPos, camera, dt);
 *   inter.tryInteract();   // 按 E 时调用
 *
 * 公开 API 与旧版**完全兼容**（register / update / tryInteract / activeId / items /
 * dispose / group 签名与语义不变，index.js 一行都不用改），新增能力全部是增量：
 *   - interaction.js 的打分/优先级/cycle 选择（本函数内部用它，注册对象与 items 保持同一引用）
 *   - 标签随距离缩放衰减；超范围时变暗显示（追加"· 太远"）而不是消失
 *   - 遮挡降权：setOccluders([{x,y,z,r} | Object3D]) / opts.occluders，节流 10Hz 的
 *     解析式射线-球判定（不做每帧全场景 raycast）；没有遮挡体时零开销
 *   - 多目标：当前目标标签追加「再按 E 切换」（opts.cycleOnPress=true 时连按 E 生效）
 *   - 按下 E 的过渡态：pressed(90ms) → responding(170ms) → done(160ms)，用 dt 推进（确定性）
 *   - 诊断：interaction.state() 一次读全（目标/候选分数/标签透明度/过渡相/遮挡因子）
 */
export function createInteraction3D(scene, opts = {}) {
  const { camera } = opts;
  const V = { ...INTERACT_VIS, ...(opts.visual || {}), press: { ...INTERACT_VIS.press, ...((opts.visual || {}).press || {}) } };
  // 打分权重/阈值可通过 opts.coreOptions 覆盖（opts 本身含 camera/visual 等无关字段，不要整个透传）
  const core = createInteractionCore(opts.coreOptions || {});
  const items = [];
  const group = new THREE.Group();
  group.name = 'interaction-3d';
  scene.add(group);

  // ---- 可变状态（必须在任何函数被调用前初始化好，避免 TDZ）----
  let active = null;
  let cycleEnabled = opts.cycleOnPress === true;
  let occluders = [];
  let occlusionMap = {};
  let occClock = 0;
  let lastPressAt = 0;            // 连按判定时间戳
  let lastCtx = null;             // 上一次 update 的玩家位置/相机（cycle 后立即刷新视觉用）
  let press = null;               // { id, t, phase }
  const occlusionScratch = new THREE.Vector3();
  const dirScratch = new THREE.Vector3();
  const tintScratch = new THREE.Color();

  function nowMs() {
    return (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
  }

  function phaseOf(elapsed) {
    const a = ixNum(V.press.pressed, 90);
    const b = a + ixNum(V.press.responding, 170);
    const c = b + ixNum(V.press.done, 160);
    if (elapsed < a) return 'pressed';
    if (elapsed < b) return 'responding';
    if (elapsed < c) return 'done';
    return null;
  }

  /** 遮挡：玩家眼点 → 目标点的线段，与遮挡球求最近距离（解析解，无 raycast） */
  function occlusionFor(rec, p) {
    if (!occluders.length) return 0;
    const anchor = rec.anchor || { x: 0, y: 0, z: 0 };
    const eyeY = ixNum(p.y, 0) + ixNum(V.occlusionEyeHeight, 1.35);
    const ex = ixNum(p.x, 0);
    const ez = ixNum(p.z, 0);
    const ty = ixNum(anchor.y, 0) + ixNum(rec.labelHeight, 1.25) * ixNum(V.occlusionTargetRatio, 0.5);
    const sx = ixNum(anchor.x, 0) - ex;
    const sy = ty - eyeY;
    const sz = ixNum(anchor.z, 0) - ez;
    const segLen2 = sx * sx + sy * sy + sz * sz;
    if (segLen2 < 1e-6) return 0;
    let factor = 0;
    for (const o of occluders) {
      const r = Math.max(0.01, o.r);
      // 玩家或目标本身在遮挡体内部 → 不算遮挡（否则站在岛上时所有目标都被判遮挡）
      const dEye = Math.hypot(o.x - ex, o.y - eyeY, o.z - ez);
      if (dEye <= r) continue;
      const dTgt = Math.hypot(o.x - (ex + sx), o.y - (eyeY + sy), o.z - (ez + sz));
      if (dTgt <= r) continue;
      let t = ((o.x - ex) * sx + (o.y - eyeY) * sy + (o.z - ez) * sz) / segLen2;
      t = ixClamp(t, 0, 1);
      occlusionScratch.set(ex + sx * t, eyeY + sy * t, ez + sz * t);
      const d = Math.hypot(o.x - occlusionScratch.x, o.y - occlusionScratch.y, o.z - occlusionScratch.z);
      let f = 0;
      if (d <= r) f = 1;
      else if (d <= r * ixNum(V.occlusionSoftness, 1.35)) {
        f = 0.5 * (1 - (d - r) / Math.max(1e-6, r * (ixNum(V.occlusionSoftness, 1.35) - 1)));
      }
      if (f > factor) factor = f;
    }
    return factor;
  }

  function refreshOcclusion(p) {
    const map = {};
    for (const it of items) {
      const f = it.disabled ? 0 : occlusionFor(it, p);
      it._occlusion = f;
      if (f > 0) map[it.id] = f;
    }
    occlusionMap = map;
  }

  /** 标签文字变体：只在变体切换时重建贴图（canvas 重绘代价高，不能每帧做） */
  function variantOf(rec, ctx) {
    if (rec._mode === 'focus' && ctx.multi) return cycleEnabled ? 'multiCycle' : 'multiPlain';
    if (rec._mode === 'far') return 'far';
    return 'base';
  }

  function applyVariant(rec, variant, ctx) {
    if (rec._variant === variant) return;
    rec._variant = variant;
    const base = rec.labelText || '交互';
    const text = variant === 'multiCycle'
      ? base + V.multiHintCycle
      : variant === 'multiPlain'
        ? base + V.multiHintPlain.replace('{n}', String(Math.max(0, ctx.eligibleCount - 1)))
        : variant === 'far'
          ? base + V.farHint
          : base;
    rec._fullText = text;      // 诊断：实际画进 canvas 的完整文字
    rec.label.setText(text);
  }

  /** 把 core 算出来的数字翻译成"标签可见性/透明度/缩放/过渡态" */
  function present(rec, ctx) {
    const cand = rec._cand;
    const radius = Math.max(0.001, ixNum(rec.radius, 2.2));
    const dist = Number.isFinite(rec._dist) ? rec._dist : Infinity;
    const selected = !!(cand && cand.selected);
    const eligible = !!(cand && cand.eligible);
    const pressHit = !!press && press.id === rec.id;

    let mode = 'hidden';
    if (!rec.disabled) {
      if (selected) mode = 'focus';
      else if (eligible) mode = 'candidate';
      else if (dist <= radius * ixNum(V.showRangeScale, 2)) mode = 'far';
    }
    if (pressHit && mode === 'hidden') mode = 'focus';   // 交互中的目标始终可见
    rec._mode = mode;

    if (mode === 'hidden') {
      rec.label.sprite.visible = false;
      rec.ring.mesh.visible = false;
      return;
    }

    const variant = variantOf(rec, ctx);
    applyVariant(rec, variant, ctx);

    const anchor = rec.anchor || { x: 0, y: 0, z: 0 };
    const labelHeight = ixNum(rec.labelHeight, 1.25);
    // 距离越远越小（衰减到 sizeFar 为止）
    const sizeK = ixClamp(ixNum(V.sizeNear, 1.15) - ixNum(V.sizeSlope, 0.075) * dist, ixNum(V.sizeFar, 0.55), ixNum(V.sizeNear, 1.15));
    const stateK = mode === 'candidate' ? ixNum(V.candidateScale, 0.78) : mode === 'far' ? ixNum(V.farScale, 0.62) : 1;
    const occ = ixNum(rec._occlusion, 0);

    // 透明度：焦点随距离淡出（旧行为），非焦点更淡，超范围只留"存在感"
    let opacity;
    let fade = 1;
    if (mode === 'focus') {
      const from = ixNum(V.nearFadeFrom, 0.8);
      const span = Math.max(0.001, radius - from);
      fade = ixClamp01(1 - (dist - from) / span);
      opacity = 0.42 + fade * 0.58;
    } else if (mode === 'candidate') {
      opacity = ixNum(V.candidateOpacity, 0.4);
    } else {
      opacity = ixNum(V.dimOpacity, 0.2);
    }
    opacity *= 1 - 0.55 * occ;
    let scale = sizeK * stateK;
    let ringScale = 1;
    let tint = 1 - ixNum(V.occlusionTint, 0.35) * occ;

    // 「按下 E」过渡态：pressed → responding → done
    if (pressHit) {
      if (press.phase === 'pressed') {
        scale *= ixNum(V.press.pressedScale, 0.94);
        opacity = Math.max(opacity, 0.9);
        tint = 1;
      } else if (press.phase === 'responding') {
        scale *= ixNum(V.press.respondScale, 1.07);
        opacity = Math.max(opacity, 0.9);
        ringScale = 1.45;
      } else if (press.phase === 'done') {
        opacity *= 0.7;
        ringScale = 1.2;
      }
    }

    rec.label.setScale(scale);
    rec.label.setOpacity(ixClamp01(opacity));
    if (tint < 0.999) { tintScratch.setScalar(ixClamp(tint, 0, 1)); rec.label.setColor(tintScratch); }
    else rec.label.setColor(0xffffff);
    const yOff = labelHeight * (mode === 'candidate' ? 0.78 : 1);
    rec.label.sprite.position.set(ixNum(anchor.x, 0), ixNum(anchor.y, 0) + yOff, ixNum(anchor.z, 0));
    rec.label.sprite.visible = true;
    if (ctx.cam && ctx.cam.quaternion) rec.label.sprite.quaternion.copy(ctx.cam.quaternion);

    // 光环：只给当前目标/交互中的目标；脉冲由 ring.update 负责，这里再叠加过渡倍率
    const showRing = mode === 'focus' || pressHit;
    rec.ring.mesh.visible = showRing;
    if (showRing) {
      rec.ring.mesh.position.set(ixNum(anchor.x, 0), ixNum(anchor.y, 0) + 0.03, ixNum(anchor.z, 0));
      rec.ring.update(ctx.dt);
      rec.ring.mesh.scale.multiplyScalar(ringScale);
      const ringK = (0.5 + fade * 0.5) * (1 - 0.5 * occ);
      rec.ring.mesh.material.opacity = ixClamp01(rec.ring.mesh.material.opacity * ringK);
    }
  }

  function presentAll(ctx) {
    for (const it of items) present(it, ctx);
    active = core.current();
  }

  function makeCtx(dt) {
    const eligibleCount = core.eligibleCount();
    const cam = lastCtx ? lastCtx.cam : (opts.camera || camera || null);
    return { dt, cam, eligibleCount, multi: eligibleCount >= 2 };
  }

  /** 立即按当前 core 状态重画（cycle / 外部改状态后调用） */
  function refreshVisual() {
    presentAll(makeCtx(lastCtx ? lastCtx.dt : 0.016));
  }

  function register(def) {
    const d = def || {};
    const labelText = d.label || '交互';
    const labelObj = createLabel(labelText, {
      fontSize: 44,
      color: d.color || '#dfe6ff',
      border: d.border || 'rgba(90,110,190,.9)',
    });
    const ring = createPulseRing(d.ringRadius || 0.9, d.colorHex || 0x6fe6ff);
    labelObj.sprite.visible = false;
    ring.mesh.visible = false;
    group.add(labelObj.sprite);
    group.add(ring.mesh);

    const rec = {
      ...d,
      labelText,          // 原始文字（供诊断/更新；不随变体改动）
      label: labelObj,    // 3D 标签对象
      ring,
      anchor: d.anchor || new THREE.Vector3(),
      active: false,
    };
    rec._variant = 'base';       // 当前文字变体（base/far/multiCycle/multiPlain）
    rec._fullText = labelText;   // 实际画进 canvas 的文字（诊断用）
    rec._mode = 'hidden';
    rec._occlusion = 0;
    rec._dist = Infinity;
    // 层级：显式 tier 优先，否则按 id 前缀推断（见 DEFAULT_TIER_BY_PREFIX）
    if (rec.tier === undefined || rec.tier === null) {
      const inferred = inferTier(rec.id, opts.tierByPrefix);
      if (inferred) { rec.tier = inferred; rec._tierInferred = true; }
    }
    items.push(rec);
    core.register(rec);          // 同一个对象进 core：index.js 对 rec.disabled/anchor 的改动自动生效
    return rec;
  }

  /**
   * 每帧更新：先算遮挡（节流）、再让 core 选目标、最后把结果画成标签。
   * 返回值仍是"当前最优目标 rec 或 null"（与旧版一致）。
   */
  function update(playerPos, cam, dt = 0.016) {
    const p = playerPos || { x: 0, y: 0, z: 0 };
    const camObj = cam || camera || null;
    const dtc = ixClamp(ixNum(dt, 0.016), 0, 0.1);
    lastCtx = { p, cam: camObj, dt: dtc };

    // 视线朝向：优先用相机前方（与第三人称"面朝哪里/看哪里"一致）
    let facing = null;
    if (camObj && typeof camObj.getWorldDirection === 'function') {
      camObj.getWorldDirection(dirScratch);
      facing = { x: dirScratch.x, z: dirScratch.z };
    }

    // 遮挡：节流探测（默认 10Hz，且只对已注册交互点做解析式射线-球判定）
    if (occluders.length) {
      occClock -= dtc;
      if (occClock <= 0) { occClock = ixNum(V.occlusionInterval, 0.1); refreshOcclusion(p); }
    } else if (Object.keys(occlusionMap).length) {
      occlusionMap = {};
      for (const it of items) it._occlusion = 0;
    }

    core.update({ pos: p, facing, occlusion: occlusionMap, dt: dtc, timeMs: nowMs() });

    // 过渡态时间轴用 dt 推进（确定性：QA 可以用 update(...,0.02) 精确走到每一相）
    if (press) {
      press.t += dtc * 1000;
      press.phase = phaseOf(press.t);
      if (!press.phase) press = null;
    }

    presentAll(makeCtx(dtc));
    return active;
  }

  /**
   * 按 E 调用。语义与旧版一致（返回 true 才会跳过 index.js 里 inventory.tryPickup 兜底）。
   * 仅当 opts.cycleOnPress=true 且半径内有多目标时，才在"紧接着再按"时切换目标。
   */
  function tryInteract() {
    const current = core.current() || active;
    if (!current || typeof current.onInteract !== 'function') return false;
    const now = nowMs();
    if (cycleEnabled && core.eligibleCount() >= 2) {
      if (lastPressAt && now - lastPressAt <= ixNum(V.cycleWindowMs, 700)) {
        core.cycle(1);              // 连按：切换目标，不重复触发回调
        lastPressAt = now;
        press = null;
        refreshVisual();
        return true;
      }
      lastPressAt = now;            // 第一次按：立刻记录，紧接着再按即切换
    } else {
      lastPressAt = 0;
    }
    press = { id: current.id, t: 0, phase: 'pressed' };
    try {
      current.onInteract(current);
      return true;
    } catch (e) {
      press = null;
      console.warn('[interaction3d] 回调异常', e);
      return false;
    }
  }

  function activeId() { return active ? active.id : null; }

  /** 多目标轮换（供接线：index.js 里按 Q/Tab 之类调用即可） */
  function cycle(dir = 1) {
    const id = core.cycle(dir);
    refreshVisual();
    return id;
  }

  /** 清掉"玩家轮换过"的锁定状态，回到按分数自动选择（诊断/接线用） */
  function resetSelection() {
    core.reset();
    refreshVisual();
    return core.state().targetId;
  }

  function setCycleEnabled(on) {
    cycleEnabled = on !== false;
    refreshVisual();
    return cycleEnabled;
  }

  /** 注册遮挡体（球近似）：支持 {x,y,z,r} / {center,radius} / THREE.Object3D */
  function setOccluders(list) {
    occluders = normalizeOccluders(list);
    occClock = 0;
    if (lastCtx) refreshOcclusion(lastCtx.p);
    refreshVisual();
    return occluders.length;
  }

  /** 诊断快照：目标 / 候选分数（含落选原因）/ 每张标签的透明度缩放 / 过渡相 / 遮挡因子 */
  function state() {
    const cs = core.state();
    const labels = items.map((it) => ({
      id: it.id,
      text: it.labelText,
      fullText: it._fullText || it.labelText,
      variant: it._variant || 'base',
      tier: it.tier,
      tierInferred: !!it._tierInferred,
      mode: it._mode || 'hidden',
      visible: !!it.label.sprite.visible,
      opacity: +it.label.sprite.material.opacity.toFixed(3),
      scale: [+it.label.sprite.scale.x.toFixed(3), +it.label.sprite.scale.y.toFixed(3)],
      dist: Number.isFinite(it._dist) ? +it._dist.toFixed(2) : null,
      occlusion: +(it._occlusion || 0).toFixed(3),
      active: !!it.active,
      pressPhase: press && press.id === it.id ? press.phase : null,
    }));
    return {
      targetId: cs.targetId,
      changed: cs.changed,
      eligibleCount: cs.eligibleCount,
      rankedIds: cs.rankedIds,
      candidates: cs.candidates,
      cycle: { ...cs.cycle, enabled: cycleEnabled },
      press: press ? { id: press.id, phase: press.phase, elapsedMs: Math.round(press.t) } : null,
      weights: cs.weights,
      labels,
      occlusion: {
        occluders: occluders.length,
        affected: Object.keys(occlusionMap).length,
        interval: V.occlusionInterval,
        map: { ...occlusionMap },
      },
      frame: cs.frame,
    };
  }

  function dispose() {
    for (const it of items) {
      it.label.dispose();
      it.ring.dispose();
    }
    items.length = 0;
    core.clear();
    active = null;
    press = null;
    scene.remove(group);
  }

  // 构造期收尾（声明全部就位后再调用，避免 TDZ）
  if (opts.occluders) setOccluders(opts.occluders);

  return {
    // ---- 与旧版完全一致的公开面 ----
    register, update, tryInteract, activeId, items, dispose, group,
    // ---- 增量能力 ----
    cycle, resetSelection, setCycleEnabled, setOccluders, state, core,
  };
}

/**
 * 离屏指示器：当目标不在视野里时，在屏幕边缘画箭头（DOM 实现最简单可靠）
 * 结构 + class 在这里，外观在 adventure/adventure-ui.css 的 .adv-ptr*；
 * JS 只写 transform / display（逐帧位置是状态，不是样式）。
 */
export function createOffscreenPointer() {
  const el = document.createElement('div');
  el.className = 'adv-ptr';
  const arrow = document.createElement('div');
  arrow.className = 'adv-ptr__arrow';
  const label = document.createElement('div');
  label.className = 'adv-ptr__label';
  el.appendChild(arrow);
  el.appendChild(label);

  let rect = { width: 1, height: 1 };

  return {
    el,
    setSize(w, h) { rect = { width: w, height: h }; },
    /**
     * @param {{x:number,y:number}} screenPos 目标在屏幕上的投影坐标（可能在视野外）
     * @param {boolean} onScreen 是否在视野内
     */
    update(screenPos, onScreen, text = '目标') {
      if (onScreen) { el.style.display = 'none'; return; }
      const margin = 42;
      const cx = rect.width / 2;
      const cy = rect.height / 2;
      let dx = screenPos.x - cx;
      let dy = screenPos.y - cy;
      const len = Math.hypot(dx, dy) || 1;
      dx /= len; dy /= len;
      // 投到屏幕边缘矩形
      const kx = (cx - margin) / Math.abs(dx || 1e-6);
      const ky = (cy - margin) / Math.abs(dy || 1e-6);
      const k = Math.min(kx, ky);
      const x = cx + dx * k;
      const y = cy + dy * k;
      el.style.display = 'block';
      el.style.transform = `translate(${x}px, ${y}px)`;
      arrow.style.transform = `rotate(${Math.atan2(dy, dx) + Math.PI / 2}rad) translate(-9px,-8px)`;
      label.textContent = text;
      label.style.transform = `translate(-50%, ${dy > 0 ? '22px' : '-28px'})`;
    },
    hide() { el.style.display = 'none'; },
    dispose() { el.remove(); },
  };
}
