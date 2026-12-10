/**
 * ============================================================
 * 冒险模式 —— 足迹留影（footprints.js）
 * ============================================================
 * 用户需求：「角色脚步走过的地方要有逐渐消失的足迹留影。」
 *
 * 设计（每一条都是为了"轻、稳、不抖"）：
 *   - **单 draw call**：一个 InstancedMesh 画完所有脚印（默认池容量 120 个实例）。
 *     不是 120 个 Mesh，也不是每个脚印一个 material。
 *   - **per-instance alpha**：几何体上挂一个 `instanceAlpha` 的 InstancedBufferAttribute，
 *     material 只有 1 个；用 onBeforeCompile 把它注入片段着色器（`diffuseColor.a *= vInstanceAlpha`）。
 *     这样淡出完全不产生新对象、不改 material。
 *   - **对象池 + 环形游标**：池满时游标指向的槽永远是"最老的"，直接复用；
 *     生成/淡出全程 **每帧新增对象数 = 0**（构造期一次性分配好矩阵/属性/临时向量）。
 *   - **程序化 canvas 纹理**：椭圆脚掌 + 5 个脚趾暗示，青蓝微光（#6fe8ff），不新增图片资产。
 *     Node 里没有 document → 跳过贴图（logic-only 模式），逻辑照常可测。
 *   - **防 z-fighting**：默认 y 抬升 0.012 + polygonOffset；贴合调用方传入的地面高度。
 *   - **生成条件**：只在"着地 + 水平移动超过 stepDistance"时生成；空中不生成；
 *     落地瞬间额外印一个略大的"落点印"；左右脚交替横向偏移。
 *   - 单帧最多生成 maxPerFrame 个（默认 2），避免瞬移/传送刷出上百个脚印。
 *
 * 接线（由整合步做，本模块不改 index.js）：
 *   const fp = createFootprints({ scene });
 *   // 主循环里（拿到 controller.player 之后）：
 *   fp.update(dt, { pos: controller.player.pos, yaw: controller.player.yaw,
 *                   onGround: controller.player.onGround, groundY: world.groundYAt(x, z) });
 */

import * as THREE from '../vendor/three.module.js';

/** 默认参数（都可用 createFootprints({ opts }) 覆盖） */
export const FOOTPRINT_DEFAULTS = {
  poolSize: 120,        // 对象池上限
  fadeSeconds: 6,       // 生命周期（秒）
  maxPerFrame: 2,       // 单帧最多生成几个
  stepDistance: 0.55,   // 水平移动多远印一个脚印（米）
  minSpeed: 0.2,        // 水平速度低于此值不生成（原地转身不印）
  footSpread: 0.13,     // 左右脚横向偏移（米）
  footWidth: 0.19,      // 脚印宽（米）
  footLength: 0.34,     // 脚印长（米）
  landingScale: 1.5,    // 落点印尺寸倍数
  color: 0x6fe8ff,      // 青蓝微光
  opacity: 0.55,        // 基础不透明度（低，避免突兀黑印）
  yOffset: 0.012,       // 抬离地面，防 z-fighting
  fadeCurve: 'linear',  // 'linear' | 'ease'
  textureSize: 128,     // canvas 纹理边长
  additive: false,      // true 用加色混合（更"发光"，但亮背景上会发白）
};

function fpClamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
function fpNum(v, d) { return Number.isFinite(v) ? v : d; }

/**
 * 程序化生成脚印贴图：椭圆脚掌 + 脚趾暗示（白/浅青，靠 material.color 染成青蓝）
 * Node 环境（无 document）返回 null —— 逻辑测试不需要贴图。
 */
function makeFootprintTexture(size) {
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') return null;
  const s = Math.max(32, Math.round(fpNum(size, 128)));
  const canvas = document.createElement('canvas');
  canvas.width = s;
  canvas.height = s;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.clearRect(0, 0, s, s);
  // 坐标约定：贴图 v 轴 = 脚印长度方向（脚掌在下、脚趾在上）
  const cx = s * 0.5;
  const palmY = s * 0.62;
  const palmRx = s * 0.27;
  const palmRy = s * 0.3;

  // 1) 外围柔光（让脚印"融入"而不是硬边）
  const glow = ctx.createRadialGradient(cx, palmY, s * 0.05, cx, palmY, s * 0.5);
  glow.addColorStop(0, 'rgba(255,255,255,0.55)');
  glow.addColorStop(0.55, 'rgba(210,245,255,0.22)');
  glow.addColorStop(1, 'rgba(180,235,255,0)');
  ctx.fillStyle = glow;
  ctx.beginPath();
  ctx.ellipse(cx, palmY, s * 0.46, s * 0.46, 0, 0, Math.PI * 2);
  ctx.fill();

  // 2) 脚掌（椭圆）
  const palm = ctx.createRadialGradient(cx - s * 0.05, palmY - s * 0.06, s * 0.02, cx, palmY, palmRx * 1.35);
  palm.addColorStop(0, 'rgba(255,255,255,0.95)');
  palm.addColorStop(0.7, 'rgba(225,250,255,0.78)');
  palm.addColorStop(1, 'rgba(200,240,255,0.0)');
  ctx.fillStyle = palm;
  ctx.beginPath();
  ctx.ellipse(cx, palmY, palmRx, palmRy, 0, 0, Math.PI * 2);
  ctx.fill();

  // 3) 5 个脚趾（沿上沿弧线排布，大小渐变 → 有"脚趾暗示"又不写实）
  const toes = [0.62, 0.55, 0.5, 0.45, 0.38];
  for (let i = 0; i < toes.length; i += 1) {
    const t = toes[i];
    const ang = Math.PI * (1.14 + (i / (toes.length - 1)) * 0.72);   // 从左到右铺开
    const rr = s * 0.3;
    const tx = cx + Math.cos(ang) * rr * 0.72;
    const ty = palmY - s * 0.22 + Math.sin(ang) * rr * 0.42;
    const rad = s * 0.055 * t / 0.62;
    const g = ctx.createRadialGradient(tx, ty, 0, tx, ty, rad * 1.8);
    g.addColorStop(0, 'rgba(255,255,255,0.92)');
    g.addColorStop(1, 'rgba(220,248,255,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(tx, ty, rad * 1.8, 0, Math.PI * 2);
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  return tex;
}

/**
 * 创建足迹系统。
 * @param {object} args { scene, opts }
 * @param {object} args.scene 需要一个 add(obj) 的容器（Node 测试可传 fake scene）
 */
export function createFootprints({ scene, opts } = {}) {
  const V = { ...FOOTPRINT_DEFAULTS, ...(opts || {}) };
  const poolSize = Math.max(1, Math.floor(fpNum(V.poolSize, 120)));
  // 注意：fadeSeconds 允许运行期用 configure() 修改，所以不在这里固化成常量（否则改了不生效）

  // ---- 池（构造期一次性分配，运行期零新增）----
  const ages = new Float32Array(poolSize);       // 存活年龄（秒）
  const alphas = new Float32Array(poolSize);     // 当前 per-instance alpha（0~1 淡出系数）
  const alive = new Uint8Array(poolSize);
  const sideOf = new Int8Array(poolSize);        // +1 右脚 / -1 左脚
  const xOf = new Float32Array(poolSize);
  const yOf = new Float32Array(poolSize);
  const zOf = new Float32Array(poolSize);
  const scaleOf = new Float32Array(poolSize);
  const yawOf = new Float32Array(poolSize);
  let cursor = 0;          // 环形游标：指向"最老的槽"
  let activeCount = 0;
  let spawned = 0;         // 累计生成数
  let reused = 0;          // 池满后被复用的次数（= 超出容量的生成数）
  let dropped = 0;         // 因单帧上限被丢弃的生成请求
  let footFlip = 0;        // 左右脚交替计数
  let objectsCreated = 0;  // 构造期创建的对象数（运行期必须保持不增）

  // ---- 每帧临时量（复用，不 new）----
  const dummy = new THREE.Object3D();
  const lastPos = { x: 0, y: 0, z: 0 };
  let hasLastPos = false;
  let travelled = 0;
  let lastOnGround = true;
  const frameInfo = { spawned: 0, active: 0, dropped: 0 };   // 复用返回对象

  // ---- 几何 / 材质 / 实例化网格 ----
  const geometry = new THREE.PlaneGeometry(1, 1);
  geometry.rotateX(-Math.PI / 2);            // 平铺在地面：x = 宽，z = 长
  objectsCreated += 1;
  const alphaArray = new Float32Array(poolSize);
  const alphaAttr = new THREE.InstancedBufferAttribute(alphaArray, 1);
  alphaAttr.setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute('instanceAlpha', alphaAttr);

  const texture = makeFootprintTexture(V.textureSize);
  if (texture) objectsCreated += 1;

  const material = new THREE.MeshBasicMaterial({
    color: V.color,
    map: texture || null,
    transparent: true,
    opacity: fpClamp(fpNum(V.opacity, 0.55), 0, 1),
    depthWrite: false,
    // 只用正面：DoubleSide + transparent 时 three 会分「背面趟/正面趟」两次渲染，
    // 直接导致 1 个 InstancedMesh 变成 2 个 draw call（实测 480 三角形 = 240×2）。
    // 脚印是贴地平面（法线朝 +Y），玩家永远从上方看，FrontSide 足够且稳定 1 call。
    side: THREE.FrontSide,
    toneMapped: false,
    blending: V.additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  objectsCreated += 1;
  material.name = 'footprint-material';
  material.userData.__alphaPatch = false;

  // per-instance alpha 注入（只改这一个 material，不 per-footprint）
  material.onBeforeCompile = (shader) => {
    let vs = shader.vertexShader;
    let fs = shader.fragmentShader;
    const varDecl = 'attribute float instanceAlpha;\nvarying float vInstanceAlpha;\n';
    vs = vs.replace('#include <common>', '#include <common>\n' + varDecl);
    vs = vs.replace('#include <begin_vertex>', '#include <begin_vertex>\nvInstanceAlpha = instanceAlpha;');
    fs = fs.replace('#include <common>', '#include <common>\nvarying float vInstanceAlpha;');
    // three r160 用 opaque_fragment；同时兼容旧版 output_fragment 与裸 gl_FragColor 写法
    let patched = false;
    if (fs.includes('#include <opaque_fragment>')) {
      fs = fs.replace('#include <opaque_fragment>', 'diffuseColor.a *= vInstanceAlpha;\n#include <opaque_fragment>');
      patched = true;
    } else if (fs.includes('#include <output_fragment>')) {
      fs = fs.replace('#include <output_fragment>', 'diffuseColor.a *= vInstanceAlpha;\n#include <output_fragment>');
      patched = true;
    } else if (fs.includes('gl_FragColor = vec4( outgoingLight, diffuseColor.a );')) {
      fs = fs.replace('gl_FragColor = vec4( outgoingLight, diffuseColor.a );',
        'diffuseColor.a *= vInstanceAlpha;\ngl_FragColor = vec4( outgoingLight, diffuseColor.a );');
      patched = true;
    }
    shader.vertexShader = vs;
    shader.fragmentShader = fs;
    material.userData.__alphaPatch = patched;
  };
  material.userData.__alphaPatchAnchor = 'opaque_fragment';

  const mesh = new THREE.InstancedMesh(geometry, material, poolSize);
  mesh.name = 'footprints';
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  mesh.frustumCulled = false;        // 脚印散布在世界各处，别让包围球误剔除
  mesh.renderOrder = 5;
  mesh.count = poolSize;
  objectsCreated += 1;

  // 所有槽初始化为 0 缩放（不可见），alpha 0
  for (let i = 0; i < poolSize; i += 1) {
    dummy.position.set(0, -9999, 0);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.set(0, 0, 0);
    dummy.updateMatrix();
    mesh.setMatrixAt(i, dummy.matrix);
  }
  mesh.instanceMatrix.needsUpdate = true;
  alphaAttr.needsUpdate = true;

  let attached = false;
  function attach() {
    if (attached) return true;
    if (scene && typeof scene.add === 'function') { scene.add(mesh); attached = true; return true; }
    return false;
  }
  attach();

  /** 淡出曲线：默认线性（t=0 → 1，t=0.5 → 0.5，t=1 → 0），可选 ease */
  function alphaAtAge(age) {
    const fs = Math.max(0.1, fpNum(V.fadeSeconds, 6));
    const t = fpClamp(age / fs, 0, 1);
    if (V.fadeCurve === 'ease') return (1 - t) * (1 - t);
    return 1 - t;
  }

  /**
   * 直接生成一个脚印（不过滤着地/移动，供测试与特殊演出用）。
   * @param {{x:number,y:number,z:number}} pos 世界坐标（y 用地面高度）
   * @param {number} yaw 角色朝向（弧度，three.js 约定：前 = (sin yaw, 0, cos yaw)）
   * @param {object} extra { side:1|-1, scale, groundY, alpha }
   * @returns {number} 槽位下标；-1 表示池不可用
   */
  function spawn(pos, yaw = 0, extra = {}) {
    if (!poolSize) return -1;
    const p = pos || { x: 0, y: 0, z: 0 };
    const e = extra || {};
    const yawV = fpNum(yaw, 0);
    const side = e.side === 1 || e.side === -1 ? e.side : (footFlip % 2 === 0 ? 1 : -1);
    const scaleK = Math.max(0.05, fpNum(e.scale, 1));
    const groundY = fpNum(e.groundY, fpNum(p.y, 0));
    const slot = cursor;
    cursor = (cursor + 1) % poolSize;
    if (alive[slot]) {
      reused += 1;                   // 池满：复用最老的（环形游标天然就是最老）
    } else {
      activeCount += 1;
    }
    // 左右脚横向偏移：右向 = (cos yaw, -sin yaw)
    const spread = (e.landing ? 0 : fpNum(V.footSpread, 0.13)) * side;
    const ox = Math.cos(yawV) * spread;
    const oz = -Math.sin(yawV) * spread;
    dummy.position.set(fpNum(p.x, 0) + ox, groundY + fpNum(V.yOffset, 0.012), fpNum(p.z, 0) + oz);
    dummy.rotation.set(0, yawV, 0);
    dummy.scale.set(
      fpNum(V.footWidth, 0.19) * scaleK,
      1,
      fpNum(V.footLength, 0.34) * scaleK,
    );
    dummy.updateMatrix();
    mesh.setMatrixAt(slot, dummy.matrix);
    mesh.instanceMatrix.needsUpdate = true;

    ages[slot] = 0;
    alive[slot] = 1;
    sideOf[slot] = side;
    // 记录"实际印出来的世界坐标"（含左右脚偏移），便于验收交替偏移
    xOf[slot] = dummy.position.x;
    yOf[slot] = dummy.position.y;
    zOf[slot] = dummy.position.z;
    scaleOf[slot] = scaleK;
    yawOf[slot] = yawV;
    const startAlpha = fpClamp(alphaAtAge(0) * fpNum(e.alpha, 1), 0, 1);
    alphas[slot] = startAlpha;
    alphaArray[slot] = startAlpha;
    alphaAttr.needsUpdate = true;

    spawned += 1;
    footFlip = (footFlip + 1) % 2;
    return slot;
  }

  /**
   * 每帧驱动：推进淡出 + 按"着地且水平移动"自动生成。
   * 返回值是数字（本帧生成数）——**不返回新对象**，调用方每帧零分配；
   * 需要更多细节用 lastFrame()（复用同一个对象）或 state()。
   * @param {number} dt 秒（内部上限 0.1s，防切后台回来一大步）
   * @param {object} ctx { pos, yaw, onGround, groundY, speed }
   * @returns {number} 本帧生成脚印数
   */
  function update(dt, ctx = {}) {
    const h = fpClamp(fpNum(dt, 1 / 60), 0, 0.1);
    let alphaChanged = false;

    // 1) 生命周期淡出（每帧只碰存活槽，开销不随"已消失"增长）
    for (let i = 0; i < poolSize; i += 1) {
      if (!alive[i]) continue;
      ages[i] += h;
      const a = alphaAtAge(ages[i]);
      if (a <= 0) {
        alive[i] = 0;
        activeCount -= 1;
        alphas[i] = 0;
        alphaArray[i] = 0;
        alphaChanged = true;
        // 让槽彻底隐形（缩放 0，避免残影）
        dummy.position.set(0, -9999, 0);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(0, 0, 0);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
        mesh.instanceMatrix.needsUpdate = true;
      } else if (Math.abs(a - alphaArray[i]) > 0.0005) {
        alphas[i] = a;
        alphaArray[i] = a;
        alphaChanged = true;
      }
    }
    if (alphaChanged) alphaAttr.needsUpdate = true;

    // 2) 自动生成：只在"着地 + 水平移动"
    const c = ctx || {};
    const p = c.pos;
    let spawnedThisFrame = 0;
    if (p) {
      const x = fpNum(p.x, 0);
      const z = fpNum(p.z, 0);
      const yaw = fpNum(c.yaw, 0);
      const onGround = c.onGround !== false;
      const groundY = fpNum(c.groundY, fpNum(p.y, 0));
      const moved = hasLastPos ? Math.hypot(x - lastPos.x, z - lastPos.z) : 0;
      const speed = Number.isFinite(c.speed) ? Math.max(0, c.speed) : (h > 0 ? moved / h : 0);
      const moving = speed >= fpNum(V.minSpeed, 0.2) && moved > 0.0005;

      // 落地：从空中到着地 → 印一个略大的落点印
      if (onGround && !lastOnGround) {
        spawn({ x, y: groundY, z }, yaw, {
          landing: true, scale: fpNum(V.landingScale, 1.5), groundY, alpha: 1,
        });
        spawnedThisFrame += 1;
        travelled = 0;
      }

      if (onGround && moving) {
        travelled += moved;
        const step = Math.max(0.05, fpNum(V.stepDistance, 0.55));
        const limit = Math.max(1, Math.floor(fpNum(V.maxPerFrame, 2)));
        while (travelled >= step && spawnedThisFrame < limit) {
          travelled -= step;
          spawn({ x, y: groundY, z }, yaw, { groundY });
          spawnedThisFrame += 1;
        }
        if (travelled >= step) {
          // 单帧上限挡住了：丢弃多余请求（不排队，避免瞬移后刷一片脚印）
          dropped += 1;
          travelled = 0;
        }
      } else {
        travelled = 0;           // 空中/原地：不累积
      }

      lastPos.x = x; lastPos.y = groundY; lastPos.z = z;
      hasLastPos = true;
      lastOnGround = onGround;
    }

    frameInfo.spawned = spawnedThisFrame;
    frameInfo.active = activeCount;
    frameInfo.dropped = dropped;
    return spawnedThisFrame;
  }

  /** 上一帧的统计（复用同一个对象；只读） */
  function lastFrame() { return frameInfo; }

  /** 全量状态（诊断：活跃数/累计/池容量/衰减配置/近况） */
  function state() {
    const recent = [];
    for (let k = 0; k < Math.min(8, poolSize); k += 1) {
      const i = (cursor - 1 - k + poolSize * 2) % poolSize;
      if (!alive[i]) continue;
      recent.push({
        slot: i,
        side: sideOf[i] === 1 ? 'right' : 'left',
        x: +xOf[i].toFixed(3),
        y: +yOf[i].toFixed(3),
        z: +zOf[i].toFixed(3),
        yaw: +yawOf[i].toFixed(3),
        scale: +scaleOf[i].toFixed(3),
        age: +ages[i].toFixed(3),
        alpha: +alphas[i].toFixed(4),
      });
    }
    return {
      capacity: poolSize,
      active: activeCount,
      spawned,
      reused,
      dropped,
      fadeSeconds: Math.max(0.1, fpNum(V.fadeSeconds, 6)),
      fadeCurve: V.fadeCurve,
      maxPerFrame: Math.max(1, Math.floor(fpNum(V.maxPerFrame, 2))),
      stepDistance: fpNum(V.stepDistance, 0.55),
      footSpread: fpNum(V.footSpread, 0.13),
      yOffset: fpNum(V.yOffset, 0.012),
      color: '#' + new THREE.Color(V.color).getHexString(),
      opacity: fpClamp(fpNum(V.opacity, 0.55), 0, 1),
      drawCalls: attached ? 1 : 0,
      instances: poolSize,
      mode: texture ? 'instanced+canvas' : 'instanced(logic-only)',
      texture: texture ? 'canvas' : null,
      alphaPatch: !!material.userData.__alphaPatch,
      objectsCreated,
      sceneChildren: scene && Array.isArray(scene.children) ? scene.children.length : null,
      recent,
    };
  }

  /** 运行期改少量参数（淡出时长/单帧上限/步距/透明度/颜色） */
  function configure(patch = {}) {
    const p = patch || {};
    if (Number.isFinite(Number(p.fadeSeconds))) V.fadeSeconds = Math.max(0.1, Number(p.fadeSeconds));
    if (Number.isFinite(Number(p.maxPerFrame))) V.maxPerFrame = Math.max(1, Math.floor(Number(p.maxPerFrame)));
    if (Number.isFinite(Number(p.stepDistance))) V.stepDistance = Math.max(0.05, Number(p.stepDistance));
    if (Number.isFinite(Number(p.opacity))) {
      V.opacity = fpClamp(Number(p.opacity), 0, 1);
      material.opacity = V.opacity;
    }
    if (p.color !== undefined) {
      V.color = p.color;
      material.color.set(p.color);
    }
    return state();
  }

  /** 清空所有脚印（不销毁池） */
  function clearAll() {
    for (let i = 0; i < poolSize; i += 1) {
      alive[i] = 0;
      ages[i] = 0;
      alphas[i] = 0;
      alphaArray[i] = 0;
      dummy.position.set(0, -9999, 0);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(0, 0, 0);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    }
    activeCount = 0;
    cursor = 0;
    travelled = 0;
    hasLastPos = false;
    footFlip = 0;            // 左右脚相位也重置，保证 clearAll 后行为可复现
    mesh.instanceMatrix.needsUpdate = true;
    alphaAttr.needsUpdate = true;
  }

  /** 干净释放：从场景移除 + 释放 GPU 资源（场景对象数回到创建前） */
  function dispose() {
    if (attached && scene && typeof scene.remove === 'function') scene.remove(mesh);
    attached = false;
    geometry.dispose();
    if (texture) texture.dispose();
    material.dispose();
    if (typeof mesh.dispose === 'function') mesh.dispose();
  }

  return {
    spawn,
    update,
    lastFrame,
    state,
    configure,
    clearAll,
    dispose,
    /** 淡出曲线：给定存活秒数返回 per-instance alpha（用于验收 t=0/3/6s） */
    alphaAt: (age) => fpClamp(alphaAtAge(fpNum(age, 0)), 0, 1),
    object: mesh,
    material,
    geometry,
  };
}

export default createFootprints;
