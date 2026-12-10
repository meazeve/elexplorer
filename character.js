/**
 * ============================================================
 * 《Elexplorer（电子探索）》—— 程序化二次元 Q 版 NPC「律析」（character.js）
 * ============================================================
 * 为什么不直接下载现成模型：
 *   1) 能自由下载的多是通用模型，情绪/动作不受我们控制；
 *   2) NPC 需要"表情随好感/张力实时变化 + 动作响应每次干预"，
 *      程序化角色用 Canvas 换脸 + 分组骨骼式摆动，控制粒度最细；
 *   3) 零外部依赖，离线可跑。
 * 另支持 CC0 模型 RobotExpressive（models/RobotExpressive.glb，14 个动画）
 * 作为可选皮肤，接口与本角色一致（setEmotion/setAction/update）。
 *
 * 比例：2.5 头身 Q 版；脸 = CanvasTexture（透明平面贴在头前），
 * 换表情 = 重画 canvas；动作 = 分组变换（身体/手臂/双马尾/头）。
 */

import * as THREE from './vendor/three.module.js';

// ---------- 表情绘制 ----------
const SKIN = '#ffe3cf';
const HAIR = '#4a3573';
const HAIR_DARK = '#372657';
const EYE = '#5b3fa8';
const DRESS = '#2a3566';
const GOLD = '#ffd166';

function drawFace(ctx, emotion, blink) {
  ctx.clearRect(0, 0, 256, 256);
  ctx.lineCap = 'round';
  const ex = [88, 168], ey = 126;

  // 眉毛（部分表情有）
  ctx.strokeStyle = HAIR_DARK;
  ctx.lineWidth = 7;
  if (emotion === 'angry') {
    ctx.beginPath(); ctx.moveTo(ex[0] - 24, ey - 44); ctx.lineTo(ex[0] + 20, ey - 28); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(ex[1] + 24, ey - 44); ctx.lineTo(ex[1] - 20, ey - 28); ctx.stroke();
  } else if (emotion === 'sad') {
    ctx.beginPath(); ctx.moveTo(ex[0] - 22, ey - 30); ctx.lineTo(ex[0] + 18, ey - 42); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(ex[1] + 22, ey - 30); ctx.lineTo(ex[1] - 18, ey - 42); ctx.stroke();
  }

  const eyeOpen = (x, y, half) => {
    // 上眼睑线
    ctx.strokeStyle = '#241a3d';
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.moveTo(x - 22, y - (half ? 8 : 18));
    ctx.quadraticCurveTo(x, y - (half ? 22 : 34), x + 22, y - (half ? 8 : 18));
    ctx.stroke();
    // 眼球
    ctx.fillStyle = EYE;
    ctx.beginPath();
    ctx.ellipse(x, y + 2, 17, half ? 10 : 24, 0, 0, Math.PI * 2);
    ctx.fill();
    // 高光（二次元灵魂）
    ctx.fillStyle = 'rgba(255,255,255,0.95)';
    ctx.beginPath(); ctx.arc(x - 6, y - (half ? 2 : 8), 5.5, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(x + 6, y + (half ? 6 : 12), 2.8, 0, Math.PI * 2); ctx.fill();
  };
  const eyeHappy = (x, y) => {   // 笑眼 ∧ ∧
    ctx.strokeStyle = '#241a3d';
    ctx.lineWidth = 7;
    ctx.beginPath();
    ctx.moveTo(x - 20, y + 8);
    ctx.quadraticCurveTo(x, y - 20, x + 20, y + 8);
    ctx.stroke();
  };
  const eyeClosed = (x, y) => {  // 闭眼/眨眼 —
    ctx.strokeStyle = '#241a3d';
    ctx.lineWidth = 6;
    ctx.beginPath(); ctx.moveTo(x - 18, y); ctx.lineTo(x + 18, y); ctx.stroke();
  };
  const eyeRound = (x, y) => {   // 惊讶圆眼
    ctx.fillStyle = EYE;
    ctx.beginPath(); ctx.arc(x, y, 13, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.beginPath(); ctx.arc(x - 4, y - 4, 4, 0, Math.PI * 2); ctx.fill();
  };

  if (blink && ['neutral', 'smug', 'sad', 'angry', 'surprised'].includes(emotion)) {
    eyeClosed(ex[0], ey); eyeClosed(ex[1], ey);
  } else {
    switch (emotion) {
      case 'happy': eyeHappy(ex[0], ey); eyeHappy(ex[1], ey); break;
      case 'sad': eyeOpen(ex[0], ey + 4, true); eyeOpen(ex[1], ey + 4, true); break;
      case 'angry': eyeOpen(ex[0], ey, true); eyeOpen(ex[1], ey, true); break;
      case 'surprised': eyeRound(ex[0], ey); eyeRound(ex[1], ey); break;
      case 'smug': eyeOpen(ex[0], ey, true); eyeClosed(ex[1], ey + 2); break;  // 单边眨眼=得意
      default: eyeOpen(ex[0], ey, false); eyeOpen(ex[1], ey, false);
    }
  }

  // 腮红
  ctx.fillStyle = 'rgba(255,140,160,0.35)';
  ctx.beginPath(); ctx.ellipse(ex[0] - 6, ey + 34, 13, 7, 0, 0, Math.PI * 2); ctx.fill();
  ctx.beginPath(); ctx.ellipse(ex[1] + 6, ey + 34, 13, 7, 0, 0, Math.PI * 2); ctx.fill();

  // 嘴
  ctx.strokeStyle = '#8a4a52';
  ctx.fillStyle = '#8a4a52';
  ctx.lineWidth = 5;
  const my = 196;
  switch (emotion) {
    case 'happy':
      ctx.beginPath(); ctx.moveTo(108, my - 6);
      ctx.quadraticCurveTo(128, my + 18, 148, my - 6);
      ctx.closePath(); ctx.fill();
      break;
    case 'sad':
      ctx.beginPath(); ctx.moveTo(112, my + 4);
      ctx.quadraticCurveTo(128, my - 8, 144, my + 4);
      ctx.stroke();
      break;
    case 'angry':
      ctx.beginPath();
      ctx.moveTo(110, my); ctx.lineTo(120, my - 5); ctx.lineTo(130, my + 3);
      ctx.lineTo(140, my - 5); ctx.lineTo(148, my);
      ctx.stroke();
      break;
    case 'surprised':
      ctx.beginPath(); ctx.ellipse(128, my, 9, 12, 0, 0, Math.PI * 2); ctx.fill();
      break;
    case 'smug':
      ctx.beginPath(); ctx.moveTo(114, my);
      ctx.quadraticCurveTo(132, my + 10, 148, my - 6);
      ctx.stroke();
      break;
    default:
      ctx.beginPath(); ctx.moveTo(116, my);
      ctx.quadraticCurveTo(128, my + 8, 140, my);
      ctx.stroke();
  }
}

// ---------- 角色构建 ----------
export function createChibiGirl() {
  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);

  const mat = (c, extra = {}) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.6, metalness: 0.08, ...extra });

  // 裙子（圆锥台）
  const dress = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.56, 0.95, 20), mat(DRESS));
  dress.position.y = 1.02;
  body.add(dress);
  // 裙摆金边
  const hem = new THREE.Mesh(new THREE.TorusGeometry(0.56, 0.035, 8, 28), mat(GOLD, { emissive: GOLD, emissiveIntensity: 0.35 }));
  hem.rotation.x = Math.PI / 2;
  hem.position.y = 0.56;
  body.add(hem);
  // 领结
  const bow = new THREE.Mesh(new THREE.OctahedronGeometry(0.09, 0), mat(GOLD, { emissive: GOLD, emissiveIntensity: 0.5 }));
  bow.position.set(0, 1.5, 0.24);
  body.add(bow);

  // 腿 + 鞋
  for (const s of [-1, 1]) {
    const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, 0.42, 10), mat(SKIN));
    leg.position.set(s * 0.13, 0.32, 0);
    body.add(leg);
    const shoe = new THREE.Mesh(new THREE.SphereGeometry(0.1, 10, 8), mat(HAIR_DARK));
    shoe.scale.set(1, 0.6, 1.35);
    shoe.position.set(s * 0.13, 0.09, 0.04);
    body.add(shoe);
  }

  // 手臂（肩部枢轴，右臂可挥手）
  const arms = {};
  for (const s of [-1, 1]) {
    const pivot = new THREE.Group();
    pivot.position.set(s * 0.3, 1.42, 0);
    const arm = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.055, 0.5, 10), mat(DRESS));
    arm.position.y = -0.22;
    pivot.add(arm);
    const hand = new THREE.Mesh(new THREE.SphereGeometry(0.075, 10, 8), mat(SKIN));
    hand.position.y = -0.48;
    pivot.add(hand);
    pivot.rotation.z = s * 0.35;
    body.add(pivot);
    arms[s === -1 ? 'left' : 'right'] = pivot;
  }

  // 头部组（头 + 头发 + 脸）
  const headG = new THREE.Group();
  headG.position.y = 2.12;
  body.add(headG);

  const head = new THREE.Mesh(new THREE.SphereGeometry(0.58, 24, 20), mat(SKIN));
  headG.add(head);

  // 头发：后发包 + 刘海 + 双马尾
  const hairBack = new THREE.Mesh(new THREE.SphereGeometry(0.64, 24, 20), mat(HAIR));
  hairBack.scale.set(1.02, 1.1, 1.0);
  hairBack.position.set(0, 0.1, -0.1);
  headG.add(hairBack);
  // 刘海三撮
  for (let i = -1; i <= 1; i++) {
    const bang = new THREE.Mesh(new THREE.ConeGeometry(0.13, 0.42, 8), mat(HAIR));
    bang.position.set(i * 0.24, 0.38, 0.5);
    bang.rotation.x = 2.75;
    headG.add(bang);
  }
  // 双马尾（枢轴在两侧，可摆动）
  const tails = {};
  for (const s of [-1, 1]) {
    const pivot = new THREE.Group();
    pivot.position.set(s * 0.62, 0.22, -0.08);
    const tail = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.05, 0.85, 10), mat(HAIR));
    tail.position.y = -0.5;
    tail.rotation.z = s * 0.28;
    pivot.add(tail);
    const tip = new THREE.Mesh(new THREE.SphereGeometry(0.07, 8, 8), mat(GOLD, { emissive: GOLD, emissiveIntensity: 0.4 }));
    tip.position.set(s * 0.24, -0.92, 0);
    pivot.add(tip);
    headG.add(pivot);
    tails[s === -1 ? 'left' : 'right'] = pivot;
  }

  // 脸：Canvas 贴图平面
  const faceCanvas = document.createElement('canvas');
  faceCanvas.width = 256; faceCanvas.height = 256;
  const fctx = faceCanvas.getContext('2d');
  const faceTex = new THREE.CanvasTexture(faceCanvas);
  faceTex.colorSpace = THREE.SRGBColorSpace;
  const face = new THREE.Mesh(
    new THREE.PlaneGeometry(0.95, 0.95),
    new THREE.MeshBasicMaterial({ map: faceTex, transparent: true, depthWrite: false })
  );
  face.position.set(0, -0.02, 0.5);
  headG.add(face);

  // 脚下光环
  const glow = new THREE.Mesh(
    new THREE.CircleGeometry(0.85, 28),
    new THREE.MeshBasicMaterial({ color: 0x5b6cff, transparent: true, opacity: 0.22, blending: THREE.AdditiveBlending, depthWrite: false })
  );
  glow.rotation.x = -Math.PI / 2;
  glow.position.y = 0.02;
  root.add(glow);

  // ---------- 情绪 / 动作状态机 ----------
  const BASE_EMOTIONS = ['neutral', 'smug', 'happy', 'sad', 'angry', 'surprised'];
  let emotion = 'smug';
  let baseEmotion = 'smug';
  let emotionUntil = 0;      // 临时情绪截止（performance.now() 秒）
  let action = 'idle';       // 循环动作
  let oneShot = null;        // {name, start, dur}
  let blinkUntil = 0;
  let nextBlink = 2;

  function redraw(blink) {
    drawFace(fctx, emotion, blink);
    faceTex.needsUpdate = true;
  }
  redraw(false);

  function setEmotion(name, holdSec = 0) {
    if (!BASE_EMOTIONS.includes(name)) return;
    emotion = name;
    emotionUntil = holdSec > 0 ? performance.now() / 1000 + holdSec : 0;
    redraw(false);
  }
  /** 由三维关系值推基线情绪（她"平时"是什么脸色） */
  function syncMood({ favor = 50, tension = 20 } = {}) {
    baseEmotion = tension >= 60 ? 'angry' : favor >= 62 ? 'happy' : favor <= 34 ? 'sad' : 'smug';
  }

  const LOOP_ACTIONS = ['idle', 'bounce', 'sway', 'wave', 'tremble'];
  function setAction(name) {
    if (LOOP_ACTIONS.includes(name)) action = name;
  }
  /** 一次性动作（spin/jump/nod），演完自动回循环动作 */
  function trigger(name, dur = 0.9) {
    oneShot = { name, start: performance.now() / 1000, dur };
  }

  /** 事件 → 表情+动作 反应（供 scene3d.react 调用） */
  const REACTIONS = {
    perfect_run: { emotion: 'happy', action: 'bounce', hold: 2.2 },
    miss: { emotion: 'angry', action: 'tremble', hold: 1.6, shot: 'nod' },
    praise: { emotion: 'happy', action: 'bounce', hold: 2.5, shot: 'spin' },
    warn: { emotion: 'angry', action: 'sway', hold: 2.2 },
    tease: { emotion: 'smug', action: 'sway', hold: 2.5 },
    steal: { emotion: 'smug', action: 'bounce', hold: 2.0, shot: 'jump' },
    shield: { emotion: 'happy', action: 'wave', hold: 2.2 },
    deny: { emotion: 'angry', action: 'sway', hold: 2.0 },
    clear: { emotion: 'happy', action: 'bounce', hold: 4.0, shot: 'spin' },
    fail: { emotion: 'sad', action: 'idle', hold: 4.0 },
    greet: { emotion: 'happy', action: 'wave', hold: 2.6 },
    tutorial: { emotion: 'happy', action: 'bounce', hold: 2.0 },
  };
  function react(event) {
    const r = REACTIONS[event];
    if (!r) return;
    setEmotion(r.emotion, r.hold || 2);
    if (r.action) setAction(r.action);
    if (r.shot) trigger(r.shot);
  }

  const armBaseL = arms.left.rotation.z;
  const armBaseR = arms.right.rotation.z;

  function update(t, beatPhase = 0) {
    // 临时情绪到期 → 回基线
    if (emotionUntil && t > emotionUntil) {
      emotionUntil = 0;
      if (emotion !== baseEmotion) { emotion = baseEmotion; redraw(false); }
    } else if (!emotionUntil && emotion !== baseEmotion) {
      emotion = baseEmotion; redraw(false);
    }
    // 眨眼
    if (t > nextBlink) { blinkUntil = t + 0.11; nextBlink = t + 2.4 + Math.random() * 2.2; redraw(true); }
    if (blinkUntil && t > blinkUntil) { blinkUntil = 0; redraw(false); }

    // 一次性动作
    let shotK = 0, shotName = null;
    if (oneShot) {
      shotK = (t - oneShot.start) / oneShot.dur;
      if (shotK >= 1) { oneShot = null; shotK = 0; }
      else shotName = oneShot.name;
    }

    // 循环动作
    body.position.y = 0;
    body.rotation.set(0, 0, 0);
    arms.right.rotation.z = armBaseR;
    arms.left.rotation.z = armBaseL;
    headG.rotation.set(0, 0, 0);
    const s1 = Math.sin(t * 2.1), s2 = Math.sin(t * 3.3);
    switch (action) {
      case 'bounce': {
        const b = Math.abs(Math.sin(beatPhase * Math.PI));
        body.position.y = b * 0.16;
        body.scale.y = 1 - b * 0.06;
        body.scale.x = body.scale.z = 1 + b * 0.04;
        break;
      }
      case 'sway':
        body.rotation.z = Math.sin(t * 2.4) * 0.09;
        headG.rotation.z = Math.sin(t * 2.4 + 0.5) * 0.12;
        break;
      case 'wave':
        arms.right.rotation.z = armBaseR + Math.sin(t * 7) * 0.5 - 1.9;
        body.rotation.z = s1 * 0.04;
        break;
      case 'tremble':
        body.position.x = Math.sin(t * 31) * 0.02;
        headG.rotation.z = Math.sin(t * 27) * 0.05;
        break;
      default: // idle：呼吸起伏
        body.position.y = s1 * 0.03;
        headG.rotation.z = s2 * 0.03;
    }
    if (shotName === 'spin') body.rotation.y = shotK * Math.PI * 2;
    if (shotName === 'jump') body.position.y += Math.sin(shotK * Math.PI) * 0.55;
    if (shotName === 'nod') headG.rotation.x = Math.sin(shotK * Math.PI * 2) * 0.28;

    // 双马尾惯性摆动
    tails.left.rotation.z = 0.12 + Math.sin(t * 2.6 + 1) * 0.1;
    tails.right.rotation.z = -0.12 - Math.sin(t * 2.6) * 0.1;
    glow.material.opacity = 0.18 + Math.sin(t * 2.2) * 0.06;
  }

  return { root, setEmotion, syncMood, setAction, trigger, react, update };
}
