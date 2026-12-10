/**
 * ============================================================
 * 冒险模式 —— 程序化世界扩展（密度 ×N）
 * ============================================================
 * 目标：把 3D 内容量级放大到原手作关卡的数十倍，**同时保住帧率**。
 *
 * 核心手段是「实例化」：
 *   同一份几何体 + 同一份材质，用一个 InstancedMesh 画上千个实例，
 *   只占 1 个 draw call。这是唯一能让"3D 量暴增但帧率不塌"的做法。
 *
 * 内容层次（全部程序化，无需外部资产）：
 *   1. 外围浮空岛群（环状分布，随机半径/高度/大小）
 *   2. 岛上的废墟柱阵（每岛随机 3~9 根，倾斜/断裂感）
 *   3. 漂浮碎石带（环绕世界的大范围碎块，撑起"量感"）
 *   4. 音符晶体丛（发光装饰，可拾取物视觉呼应）
 *   5. 拱门遗迹（长距离地标，提供纵深）
 *   6. 星尘粒子（大范围点云，最廉价的"满屏"观感）
 *
 * 可调密度：createWorldExtension({ density })  density=1 为基线，40 约等于 40 倍几何实例。
 */

import * as THREE from '../vendor/three.module.js';
import { GLTFLoader } from '../vendor/GLTFLoader.js';

// 已生成的立体音符装饰（models/island/notes/，6 种全部实测存在）。
// 异步加载后作为程序化晶体的**补充**；任一文件缺失/失败只跳过该种，
// 上一段的程序化 crystalMesh 始终存在 = 资产加载失败时的兜底。
const NOTE_DECOR_ASSETS = [
  'models/island/notes/note_whole.glb',
  'models/island/notes/note_half.glb',
  'models/island/notes/note_quarter.glb',
  'models/island/notes/note_eighth.glb',
  'models/island/notes/note_sixteenth.glb',
  'models/island/notes/note_beamed.glb',
];

/** 简易可复现随机数（线性同余），保证同 seed 生成同一世界 */
function mulberry32(seed) {
  let a = seed >>> 0;
  return function rand() {
    a |= 0;
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const randRange = (rand, a, b) => a + rand() * (b - a);

/* ----------------------------------------------------------------------------
   碎石场 / 漂浮物的小工具
   ---------------------------------------------------------------------------- */

/** 便捷矩阵：位移 + 欧拉旋转 + 缩放（合并程序化组合件时用） */
function composeMatrix(pos, rot, scale) {
  return new THREE.Matrix4().compose(
    new THREE.Vector3(pos[0], pos[1], pos[2]),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(rot[0], rot[1], rot[2])),
    new THREE.Vector3(scale[0], scale[1], scale[2]),
  );
}

/**
 * 把若干 (geometry, matrix) 合并成一个**非索引** BufferGeometry（position + normal）。
 *
 * 为什么需要它：音符（球+杆+旗）、枯树（干+三枝）这类"组合件"如果各挂一个 Mesh，
 * 每个部件都要一次 draw call。合并成一个几何体后，N 个音符仍然只占 1 次绘制，
 * 这样"浮块多样化"的绘制预算（预分配 ≤ +4）才守得住。
 */
function mergeParts(parts) {
  const prepared = parts.map(({ geo, matrix }) => {
    const g = geo.index ? geo.toNonIndexed() : geo.clone();
    if (matrix) g.applyMatrix4(matrix);
    return g;
  });
  let total = 0;
  for (const g of prepared) total += g.attributes.position.count;
  const posArr = new Float32Array(total * 3);
  const norArr = new Float32Array(total * 3);
  let offset = 0;
  for (const g of prepared) {
    const p = g.attributes.position;
    posArr.set(p.array.subarray(0, p.count * 3), offset * 3);
    const n = g.attributes.normal;
    if (n) norArr.set(n.array.subarray(0, n.count * 3), offset * 3);
    offset += p.count;
    g.dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(posArr, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(norArr, 3));
  out.computeBoundingSphere();
  return out;
}

/**
 * 给几何体补一条全白顶点色，配合 InstancedMesh 的 instanceColor 做「同几何、多配色」。
 *
 * ⚠ 本仓库 vendor 里的 three 版本中，片元端的 `color_fragment` 只在 `USE_COLOR`
 * （即 material.vertexColors = true）时才把 vColor 乘进 diffuseColor，
 * 单靠 instanceColor 不会着色。所以：材质开 vertexColors + 几何体补全白顶点色 +
 * 每实例 setColorAt → 才能做到 3~4 种配色而**不多花一次 draw call**。
 */
function withWhiteVertexColor(geo) {
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  arr.fill(1);
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

/**
 * 构建扩展世界
 * @param {object} opts { density=1, seed=20261116, baseIslands }
 * @returns {{group, stats, setDensity, dispose}}
 */
export function createWorldExtension(opts = {}) {
  const seed = opts.seed || 20261116;
  const density = Math.max(0.1, Number(opts.density) || 1);
  const baseIslands = opts.baseIslands || [
    { pos: [0, 0, 0], radius: 6.0 },
    { pos: [0, 1.2, -12], radius: 5.2 },
    { pos: [0, 3.4, -26], radius: 4.2 },
  ];

  const rand = mulberry32(seed);
  const group = new THREE.Group();
  group.name = 'world-extension';

  // ---------- 共享材质（越少越好，利于合批） ----------
  // 碎石场的两种材质：基色必须是白的（每实例配色由 instanceColor 提供），
  // 并显式开 vertexColors（见 withWhiteVertexColor 的说明）。
  const matDebris = new THREE.MeshStandardMaterial({
    color: 0xffffff, roughness: 0.92, metalness: 0.06, vertexColors: true,
  });
  const matDebrisCrystal = new THREE.MeshStandardMaterial({
    color: 0xffffff, roughness: 0.32, metalness: 0.44, vertexColors: true,
    emissive: 0x101728, emissiveIntensity: 0.4,
  });
  // 语义漂浮物：音符用一点琥珀（与 --c-amber-300 同族），枯树复用 matArch 的暗蓝。
  const matFloaterNote = new THREE.MeshStandardMaterial({
    color: 0xffc46b, emissive: 0x8a5a1e, emissiveIntensity: 0.55,
    roughness: 0.4, metalness: 0.35,
  });
  const matDeck = new THREE.MeshStandardMaterial({
    color: 0x232c4d, roughness: 0.78, metalness: 0.18,
  });
  const matCrystal = new THREE.MeshStandardMaterial({
    color: 0x6fe6ff, emissive: 0x2c8fb0, emissiveIntensity: 0.8,
    metalness: 0.5, roughness: 0.22,
  });
  const matArch = new THREE.MeshStandardMaterial({
    color: 0x2a3352, roughness: 0.86, metalness: 0.12,
  });

  const dummy = new THREE.Object3D();
  // debrisTypes / floaters / floaterSource 是"多样性"的可核验口子（报告要引用）：
  //   debrisTypes    = 碎石几何种类数（岩石/碎晶/碎片/陨石）
  //   floaters       = 语义漂浮物实际数量（音符+枯树，或素材到货后的 billboard）
  //   floaterSource  = 'procedural'（回退）| 'manifest'（用了 assets/ui2 素材）
  const stats = {
    islands: 0, pillars: 0, debris: 0, debrisTypes: 0, crystals: 0,
    arches: 0, stars: 0, instances: 0, floaters: 0, floaterSource: 'procedural',
  };

  // ---------- 视距剔除 ----------
  // 实例数虽大，但玩家只看得见附近。用一个"可见半径"把远处的实例
  // 真正从渲染里摘掉（缩放到 0 + 更新矩阵），这是保住帧率的关键。
  // 说明：不用 InstancedMesh.count 硬截断，因为实例在环状分布，
  // 截断是任意顺序的；改为按"到玩家距离"动态刷新矩阵。
  const VISIBLE_RADIUS = opts.visibleRadius || 62;
  const _v = new THREE.Vector3();
  const perInstanceData = new Map();   // mesh -> [{pos, scaleVec, quat}]

  function trackInstances(mesh, list) {
    perInstanceData.set(mesh, list);
    mesh.frustumCulled = false;   // 自己管可见性，交给 three 剔除会整块剔除
  }

  /** 每帧调用：只保留玩家附近的实例（超出半径的缩为 0） */
  function updateVisibility(playerPos) {
    if (!playerPos) return 0;
    let visible = 0;
    for (const [mesh, list] of perInstanceData) {
      const r2 = VISIBLE_RADIUS * VISIBLE_RADIUS;
      for (let i = 0; i < list.length; i++) {
        const it = list[i];
        const dx = it.pos.x - playerPos.x;
        const dy = it.pos.y - playerPos.y;
        const dz = it.pos.z - playerPos.z;
        const dist2 = dx * dx + dy * dy + dz * dz;
        const show = dist2 <= r2;
        // 超出半径：缩为 0（GPU 仍会走顶点阶段，但三角形面积为 0，光栅化被裁掉）
        dummy.position.copy(it.pos);
        dummy.quaternion.copy(it.quat);
        if (show) {
          dummy.scale.copy(it.scale);
          visible++;
        } else {
          dummy.scale.setScalar(0.0001);
        }
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
      }
      mesh.instanceMatrix.needsUpdate = true;
    }
    return visible;
  }

  // ---------- 1. 外围浮空岛群 ----------
  // 数量随密度增长，但保持"环状围绕手作关卡"的布局逻辑
  const ringIslands = Math.round(10 * density);
  const islandGeo = new THREE.CylinderGeometry(1, 0.86, 1, 12);
  const islandMesh = new THREE.InstancedMesh(islandGeo, matDeck, ringIslands);
  islandMesh.instanceMatrix.setUsage(THREE.StaticDrawUsage);

  const islandPositions = [];
  const islandData = [];
  for (let i = 0; i < ringIslands; i++) {
    // 环状分布：半径 24~70，避开中央手作区
    const angle = (i / ringIslands) * Math.PI * 2 + randRange(rand, -0.18, 0.18);
    const dist = randRange(rand, 24, 70);
    const x = Math.cos(angle) * dist;
    const z = Math.sin(angle) * dist - 10;
    const y = randRange(rand, -6, 14) + Math.sin(angle * 3) * 3;
    const r = randRange(rand, 1.6, 4.6);
    const thick = r * randRange(rand, 0.18, 0.32);

    dummy.position.set(x, y, z);
    dummy.rotation.set(randRange(rand, -0.06, 0.06), rand() * Math.PI * 2, randRange(rand, -0.06, 0.06));
    dummy.scale.set(r, thick, r);
    dummy.updateMatrix();
    islandMesh.setMatrixAt(i, dummy.matrix);
    islandData.push({
      pos: new THREE.Vector3(x, y, z),
      quat: dummy.quaternion.clone(),
      scale: new THREE.Vector3(r, thick, r),
    });
    islandPositions.push({ x, y, z, r });
    stats.islands++;
    stats.instances++;
  }
  islandMesh.instanceMatrix.needsUpdate = true;
  islandMesh.frustumCulled = false;
  group.add(islandMesh);
  trackInstances(islandMesh, islandData);

  // ---------- 2. 岛上的废墟柱阵 ----------
  // 每岛 3~9 根，总数随密度放大
  const pillarsPerIsland = Math.max(1, Math.round(3 + density * 0.15));
  const pillarTotal = Math.min(ringIslands * pillarsPerIsland, Math.round(320 * density));
  const pillarGeo = new THREE.CylinderGeometry(0.16, 0.22, 1, 7);
  const pillarMesh = new THREE.InstancedMesh(pillarGeo, matArch, pillarTotal);
  pillarMesh.instanceMatrix.setUsage(THREE.StaticDrawUsage);

  let pIdx = 0;
  const pillarData = [];
  for (const isl of islandPositions) {
    for (let k = 0; k < pillarsPerIsland && pIdx < pillarTotal; k++) {
      const a = rand() * Math.PI * 2;
      const rr = isl.r * randRange(rand, 0.15, 0.82);
      const h = randRange(rand, 0.6, 3.4);
      dummy.position.set(isl.x + Math.cos(a) * rr, isl.y + h / 2, isl.z + Math.sin(a) * rr);
      dummy.rotation.set(randRange(rand, -0.14, 0.14), rand() * Math.PI, randRange(rand, -0.14, 0.14));
      dummy.scale.set(1, h, 1);
      dummy.updateMatrix();
      pillarMesh.setMatrixAt(pIdx, dummy.matrix);
      pillarData.push({
        pos: dummy.position.clone(),
        quat: dummy.quaternion.clone(),
        scale: dummy.scale.clone(),
      });
      pIdx++;
      stats.pillars++;
    }
  }
  pillarMesh.count = pIdx;
  pillarMesh.instanceMatrix.needsUpdate = true;
  pillarMesh.frustumCulled = false;
  group.add(pillarMesh);
  trackInstances(pillarMesh, pillarData);

  // ---------- 3. 漂浮碎石场（4 种几何 × 4 种配色 × 带状/簇状分布） ----------
  // 问题（用户反馈）：原实现 900 个实例全是同一种 IcosahedronGeometry(1,0) + 同一个
  // matRock，远看就是一坨重复的低模石头，"漫天都是同一种石头"。
  // 改法：
  //   · 4 种几何 → 4 个 InstancedMesh（岩石 / 碎晶 / 碎片 / 陨石），绘制调用 1 → 4（+3）
  //   · 每实例配色（instanceColor）→ 深岩 / 带紫 / 带蓝 / 浅灰 4 变体，零额外绘制
  //   · 分布从"均匀球壳"改成 3 条外环碎石带 + 若干 8~20 个的紧簇 + 稀疏壳
  //   · 尺寸走长尾（0.6~3.4，小块占多数、大块稀有），方差明显
  const DEBRIS_TOTAL = Math.round(900 * density);
  const debrisRand = mulberry32((seed ^ 0xd3b715) >>> 0);  // 独立 RNG：不扰动后续段（晶体/拱门/星尘）的可复现序列

  const DEBRIS_PALETTE = [
    new THREE.Color(0x1a2138),   // 深岩（原 matRock 色，保留主基调）
    new THREE.Color(0x2b2150),   // 带紫：记忆/水晶岛群方向
    new THREE.Color(0x16294a),   // 带蓝：冷雾远景方向
    new THREE.Color(0x333a58),   // 浅灰：远带"被雾提亮"的错觉
  ];

  // 尺寸 = min + span * rand^exp：exp > 1 → 小块占多数、大块稀有（长尾）。
  const SHAPE_DEFS = {
    rock: {
      geo: () => withWhiteVertexColor(new THREE.IcosahedronGeometry(1, 0)),
      mat: matDebris,
      min: 0.70, span: 2.00, exp: 2.6, yMin: 0.55, ySpan: 0.60,
    },
    quartz: {
      geo: () => withWhiteVertexColor(new THREE.OctahedronGeometry(1, 0)),
      mat: matDebrisCrystal,
      min: 0.60, span: 1.60, exp: 2.2, yMin: 1.40, ySpan: 0.80,
      xzMin: 0.50, xzSpan: 0.30,     // 细长晶体：y 拉高 1.4~2.2，xz 收窄
    },
    chip: {
      geo: () => withWhiteVertexColor(new THREE.TetrahedronGeometry(1, 0)),
      mat: matDebris,
      min: 0.60, span: 0.75, exp: 2.0, yMin: 0.30, ySpan: 0.30,   // 小而扁
    },
    meteor: {
      geo: () => withWhiteVertexColor(new THREE.DodecahedronGeometry(1, 0)),
      mat: matDebris,
      min: 1.20, span: 2.20, exp: 2.0, yMin: 0.80, ySpan: 0.35,   // 大而稀
    },
  };
  const SHAPE_KEYS = ['rock', 'quartz', 'chip', 'meteor'];
  // 不同来源的形状权重：带 = 薄片+晶体（扫过去像碎石带）；簇 = 大陨石（团块感）；壳 = 碎片
  const SHAPE_WEIGHT = {
    belt: [0.36, 0.28, 0.30, 0.06],
    cluster: [0.30, 0.16, 0.14, 0.40],
    dust: [0.44, 0.14, 0.40, 0.02],
  };
  function pickShape(weights) {
    let r = debrisRand();
    for (let i = 0; i < SHAPE_KEYS.length; i++) {
      r -= weights[i];
      if (r <= 0) return SHAPE_KEYS[i];
    }
    return SHAPE_KEYS[0];
  }

  // 3.1 分布骨架：3 条不同远近的外环碎石带（半径互不重叠，形成"带"的层次）
  const belts = [];
  for (let b = 0; b < 3; b++) {
    belts.push({
      radius: randRange(debrisRand, 26, 60) + b * 11,
      yBase: randRange(debrisRand, -7, 13),
      yWobble: randRange(debrisRand, 1.2, 4.6),
      thickness: randRange(debrisRand, 1.0, 3.6),
      swirl: randRange(debrisRand, 1.5, 3.5),
      phase: debrisRand() * Math.PI * 2,
      weight: randRange(debrisRand, 0.9, 1.35),
      color: b % DEBRIS_PALETTE.length,
    });
  }
  const beltWeightSum = belts.reduce((s, b) => s + b.weight, 0);

  // 3.2 紧簇：每簇 8~20 个，同簇共用中心与主色 → 一眼能看出"一坨"
  const clusterN = Math.max(4, Math.round(9 * Math.min(density, 4)));
  const clusters = [];
  for (let c = 0; c < clusterN; c++) {
    const angle = debrisRand() * Math.PI * 2;
    const dist = randRange(debrisRand, 18, 88);
    clusters.push({
      x: Math.cos(angle) * dist,
      y: randRange(debrisRand, -8, 16),
      z: Math.sin(angle) * dist - 10,
      radius: randRange(debrisRand, 1.6, 4.2),
      color: Math.floor(debrisRand() * DEBRIS_PALETTE.length),
    });
  }

  /** 掏空中央手作区（沿用原逻辑：浮块不许挡住关卡） */
  function keepOutOfCore(x, y, z) {
    if (Math.abs(x) < 9 && Math.abs(z) < 34 && y > -4 && y < 12) return [x * 2.2, y, z * 1.6];
    return [x, y, z];
  }

  // 3.3 生成分布点（先定形状，才好给 4 个 InstancedMesh 精确分配容量）
  const placement = [];
  let clusterCursor = 0;
  for (let i = 0; i < DEBRIS_TOTAL; i++) {
    const roll = debrisRand();
    let x; let y; let z; let color; let source;
    if (roll < 0.56) {
      // —— 碎石带：沿环带 ±thickness 抖动，纵向用 sin 起伏（不是一条水平糖葫芦）
      source = 'belt';
      let pick = debrisRand() * beltWeightSum;
      let belt = belts[0];
      for (const b of belts) { pick -= b.weight; if (pick <= 0) { belt = b; break; } }
      const a = debrisRand() * Math.PI * 2;
      const rr = belt.radius + (debrisRand() - 0.5) * belt.thickness * 2;
      x = Math.cos(a) * rr;
      z = Math.sin(a) * rr - 10;
      y = belt.yBase + Math.sin(a * belt.swirl + belt.phase) * belt.yWobble
        + (debrisRand() - 0.5) * belt.thickness * 2.2;
      color = debrisRand() < 0.72 ? belt.color : Math.floor(debrisRand() * DEBRIS_PALETTE.length);
    } else if (roll < 0.74) {
      // —— 紧簇：半径内 sqrt 分布（中心更密），同簇同色占 80%
      source = 'cluster';
      const cl = clusters[clusterCursor++ % clusters.length];
      const a = debrisRand() * Math.PI * 2;
      const rr = Math.sqrt(debrisRand()) * cl.radius;
      x = cl.x + Math.cos(a) * rr;
      z = cl.z + Math.sin(a) * rr;
      y = cl.y + (debrisRand() - 0.5) * cl.radius * 1.1;
      color = debrisRand() < 0.8 ? cl.color : Math.floor(debrisRand() * DEBRIS_PALETTE.length);
    } else {
      // —— 稀疏壳：远处的零散块，撑纵深
      source = 'dust';
      const u = debrisRand() * 2 - 1;
      const theta = debrisRand() * Math.PI * 2;
      const rad = Math.sqrt(1 - u * u);
      const dist = randRange(debrisRand, 20, 118);
      x = rad * Math.cos(theta) * dist;
      y = u * dist * 0.5;
      z = rad * Math.sin(theta) * dist - 10;
      color = Math.floor(debrisRand() * DEBRIS_PALETTE.length);
    }
    [x, y, z] = keepOutOfCore(x, y, z);
    placement.push({ x, y, z, color, shape: pickShape(SHAPE_WEIGHT[source]) });
  }

  // 3.4 按形状分桶 → 4 个 InstancedMesh（容量精确，无浪费实例）
  const shapeCount = { rock: 0, quartz: 0, chip: 0, meteor: 0 };
  for (const p of placement) shapeCount[p.shape]++;
  const meshByShape = {};
  const shapeData = { rock: [], quartz: [], chip: [], meteor: [] };
  const shapeCursor = { rock: 0, quartz: 0, chip: 0, meteor: 0 };
  for (const key of SHAPE_KEYS) {
    const n = shapeCount[key];
    if (!n) continue;
    const def = SHAPE_DEFS[key];
    const mesh = new THREE.InstancedMesh(def.geo(), def.mat, n);
    mesh.name = 'debris-' + key;
    mesh.instanceMatrix.setUsage(THREE.StaticDrawUsage);
    meshByShape[key] = mesh;
  }

  for (const p of placement) {
    const def = SHAPE_DEFS[p.shape];
    const idx = shapeCursor[p.shape]++;
    const s = def.min + def.span * Math.pow(debrisRand(), def.exp);
    // 细长晶体：xz 收窄；其余形状 xz = 1
    const xz = def.xzMin === undefined ? 1 : randRange(debrisRand, def.xzMin, def.xzMin + def.xzSpan);
    const sy = randRange(debrisRand, def.yMin, def.yMin + def.ySpan);
    dummy.position.set(p.x, p.y, p.z);
    dummy.rotation.set(debrisRand() * 6.28, debrisRand() * 6.28, debrisRand() * 6.28);
    dummy.scale.set(s * xz, s * sy, s * xz);
    dummy.updateMatrix();
    const mesh = meshByShape[p.shape];
    mesh.setMatrixAt(idx, dummy.matrix);
    mesh.setColorAt(idx, DEBRIS_PALETTE[p.color]);
    shapeData[p.shape].push({
      pos: dummy.position.clone(),
      quat: dummy.quaternion.clone(),
      scale: dummy.scale.clone(),
    });
  }

  for (const key of SHAPE_KEYS) {
    const mesh = meshByShape[key];
    if (!mesh) continue;
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.frustumCulled = false;
    group.add(mesh);
    trackInstances(mesh, shapeData[key]);
    stats.debrisTypes++;
    stats.debris += shapeCount[key];
  }

  // ---------- 3b. 语义漂浮物（音符 / 枯树；素材到货则换成 billboard） ----------
  // 用户点名："音符，陨石，枯树，都行"。陨石 = 上面的 meteor 组；
  // 音符与枯树在这里：组合件先合并成 1 个几何体 → 各只占 1 次绘制。
  // 素材（assets/ui2/_scene_manifest.json 的 floaters）缺失/为空时全程走程序化几何。
  let floatersDisposed = false;
  const floaterRand = mulberry32((seed ^ 0xf10a7e) >>> 0);   // 独立 RNG

  /** 在碎石带/簇附近取一个漂浮点（语义物件要"贴着"碎石场才像同一个世界） */
  function floaterPoint() {
    const useCluster = clusters.length > 0 && floaterRand() < 0.45;
    if (useCluster) {
      const cl = clusters[Math.floor(floaterRand() * clusters.length)];
      const a = floaterRand() * Math.PI * 2;
      const rr = Math.sqrt(floaterRand()) * (cl.radius + 1.2);
      const [x, y, z] = keepOutOfCore(cl.x + Math.cos(a) * rr, cl.y + randRange(floaterRand, -0.8, 1.6), cl.z + Math.sin(a) * rr);
      return { x, y, z };
    }
    const belt = belts[Math.floor(floaterRand() * belts.length)];
    const a = floaterRand() * Math.PI * 2;
    const r = belt.radius + randRange(floaterRand, -1.5, 1.5);
    const [x, y, z] = keepOutOfCore(
      Math.cos(a) * r,
      belt.yBase + Math.sin(a * belt.swirl + belt.phase) * belt.yWobble + randRange(floaterRand, -0.5, 1.5),
      Math.sin(a) * r - 10,
    );
    return { x, y, z };
  }

  // 音符：头（扁球）+ 杆（细柱）+ 旗（小斜板）→ 合并成 1 个几何体
  const noteGeo = mergeParts([
    { geo: new THREE.SphereGeometry(0.42, 8, 6), matrix: composeMatrix([0, 0, 0], [0, 0, 0], [1, 0.72, 1]) },
    { geo: new THREE.CylinderGeometry(0.05, 0.05, 1.35, 5), matrix: composeMatrix([0.34, 0.82, 0], [0, 0, 0], [1, 1, 1]) },
    { geo: new THREE.BoxGeometry(0.36, 0.09, 0.07), matrix: composeMatrix([0.52, 1.42, 0], [0, 0, -0.38], [1, 1, 1]) },
  ]);
  // 枯树：树干 + 三根细枝 → 同样合并成 1 个几何体（复用 matArch 的暗蓝，不新增材质）
  const treeGeo = mergeParts([
    { geo: new THREE.CylinderGeometry(0.07, 0.17, 2.1, 5), matrix: composeMatrix([0, 1.05, 0], [0, 0, 0.06], [1, 1, 1]) },
    { geo: new THREE.CylinderGeometry(0.035, 0.07, 1.15, 4), matrix: composeMatrix([0.36, 2.0, 0], [0, 0, -0.75], [1, 1, 1]) },
    { geo: new THREE.CylinderGeometry(0.03, 0.06, 0.95, 4), matrix: composeMatrix([-0.34, 1.85, 0.06], [0, 0, 0.8], [1, 1, 1]) },
    { geo: new THREE.CylinderGeometry(0.025, 0.05, 0.8, 4), matrix: composeMatrix([0.1, 2.35, -0.28], [0.6, 0, -0.1], [1, 1, 1]) },
  ]);

  const noteN = Math.max(4, Math.round(12 * Math.min(density, 2)));
  const treeN = Math.max(3, Math.round(9 * Math.min(density, 2)));
  const noteMesh = new THREE.InstancedMesh(noteGeo, matFloaterNote, noteN);
  noteMesh.name = 'floater-notes';
  noteMesh.instanceMatrix.setUsage(THREE.StaticDrawUsage);
  const noteData = [];
  for (let i = 0; i < noteN; i++) {
    const p = floaterPoint();
    dummy.position.set(p.x, p.y, p.z);
    dummy.rotation.set(randRange(floaterRand, -0.4, 0.4), floaterRand() * Math.PI * 2, randRange(floaterRand, -0.5, 0.5));
    dummy.scale.setScalar(randRange(floaterRand, 0.7, 1.5));
    dummy.updateMatrix();
    noteMesh.setMatrixAt(i, dummy.matrix);
    noteData.push({ pos: dummy.position.clone(), quat: dummy.quaternion.clone(), scale: dummy.scale.clone() });
    stats.floaters++;
  }
  noteMesh.instanceMatrix.needsUpdate = true;
  noteMesh.frustumCulled = false;
  group.add(noteMesh);
  trackInstances(noteMesh, noteData);

  const treeMesh = new THREE.InstancedMesh(treeGeo, matArch, treeN);
  treeMesh.name = 'floater-trees';
  treeMesh.instanceMatrix.setUsage(THREE.StaticDrawUsage);
  const treeData = [];
  for (let i = 0; i < treeN; i++) {
    let p;
    // 70% 长在浮空岛顶上（"枯树"要有立足处），其余漂在碎石带里
    if (islandPositions.length && floaterRand() < 0.7) {
      const isl = islandPositions[Math.floor(floaterRand() * islandPositions.length)];
      const a = floaterRand() * Math.PI * 2;
      const rr = isl.r * randRange(floaterRand, 0.1, 0.7);
      p = {
        x: isl.x + Math.cos(a) * rr,
        y: isl.y + isl.r * 0.12,
        z: isl.z + Math.sin(a) * rr,
      };
    } else {
      p = floaterPoint();
    }
    dummy.position.set(p.x, p.y, p.z);
    dummy.rotation.set(randRange(floaterRand, -0.12, 0.12), floaterRand() * Math.PI * 2, randRange(floaterRand, -0.12, 0.12));
    dummy.scale.setScalar(randRange(floaterRand, 0.8, 1.7));
    dummy.updateMatrix();
    treeMesh.setMatrixAt(i, dummy.matrix);
    treeData.push({ pos: dummy.position.clone(), quat: dummy.quaternion.clone(), scale: dummy.scale.clone() });
    stats.floaters++;
  }
  treeMesh.instanceMatrix.needsUpdate = true;
  treeMesh.frustumCulled = false;
  group.add(treeMesh);
  trackInstances(treeMesh, treeData);

  // 3c. 素材到货后的 billboard：assets/ui2/_scene_manifest.json → floaters[]
  //
  // ⚠ 为什么不是"直接 fetch 清单"：art 的素材可能还没生成。直接 fetch 一个不存在的
  //   文件会在浏览器里留下一条 **404 网络记录**（Log.entryAdded / network error），
  //   qa/adventure.mjs 与 qa/ui_verify.mjs 都会把它打印成"错误"，污染验收门禁。
  //   所以先读目录索引（本项目 serve.py 基于 python http.server：目录没有 index.html 时
  //   返回 200 的目录列表）判断清单是否存在，命中才去取 → 素材缺席时**零 404**。
  //   若部署到禁用目录索引的静态服务器：探测失败 → 静默回退程序化几何，不影响玩法。
  if (typeof fetch === 'function' && typeof document !== 'undefined') {
    const SCENE_DIR = 'assets/ui2/';
    const SCENE_MANIFEST = 'assets/ui2/_scene_manifest.json';
    const spawnSprites = (list) => {
      if (floatersDisposed) return;
      // 只认真正可用的条目：必须有文件；机判 machine-fail 的跳过（art 的 manifest
      // 会登记"生成了但指标没过"的项，用它们只会把观感拉低）。
      const kinds = (list || [])
        .map((it) => (typeof it === 'string' ? { file: it } : (it || {})))
        .filter((it) => it && (it.file || it.url || it.path) && it.verdict !== 'machine-fail')
        .slice(0, 24);
      if (!kinds.length) return;
      const loader = new THREE.TextureLoader();
      stats.floaterSource = 'manifest';
      // 素材清单只有 6 种物件，但"语义漂浮物"要 20~40 个才成气候 →
      // 按种类循环摆放，每个种类 3~4 个，位置/尺寸/不透明度各不相同。
      const target = Math.min(24, Math.max(20, kinds.length * 4));
      for (let i = 0; i < target; i++) {
        const item = kinds[i % kinds.length];
        const url = item.file || item.url || item.path;
        const p = floaterPoint();
        const opacity = 0.5 + ((i % 5) / 5) * 0.4;      // 0.5~0.9
        // suggestedWorldSize 形如 "billboard 64~160px" / "128×160px"：
        // 取其中的最大值换算世界尺寸（px/100），夹在 0.8~3.5 之间。
        let size = 0;
        const nums = String(item.suggestedWorldSize || '').match(/\d+(\.\d+)?/g);
        if (nums && nums.length) size = Math.min(3.5, Math.max(0.8, Math.max(...nums.map(Number)) / 100));
        const s = size || randRange(floaterRand, 1.2, 2.6);
        loader.load(url, (tex) => {
          if (floatersDisposed) { tex.dispose(); return; }
          const mat = new THREE.SpriteMaterial({
            map: tex, transparent: true, opacity, depthWrite: false,
          });
          const sprite = new THREE.Sprite(mat);
          sprite.position.set(p.x, p.y, p.z);
          sprite.scale.set(s, s, 1);
          sprite.name = 'floater-sprite-' + (item.id || 'x');
          group.add(sprite);
          stats.floaters++;
        }, undefined, () => { /* 单张缺失：静默跳过 */ });
      }
    };
    (async () => {
      const readManifest = async () => {
        const res = await fetch(SCENE_MANIFEST, { cache: 'no-store' });
        if (!res || !res.ok) return null;
        const data = await res.json();
        const list = data && Array.isArray(data.floaters) ? data.floaters : null;
        return list && list.length ? list : null;
      };
      try {
        // 第一选择：目录索引里"能看到清单我就取"（素材缺席时零 404）
        const dirRes = await fetch(SCENE_DIR, { cache: 'no-store' });
        if (dirRes && dirRes.ok) {
          const listing = await dirRes.text();
          if (!listing || listing.indexOf('_scene_manifest.json') < 0) return;  // 明确没有 → 不回退
          const list = await readManifest();
          if (list) spawnSprites(list);
          return;
        }
        // 兜底：目录索引不可用（部分静态服务器禁用列表）→ 直接取清单
        const list = await readManifest();
        if (list) spawnSprites(list);
      } catch (e) { /* 静默：缺清单 / 非法 JSON / 离线 → 程序化几何就是兜底 */ }
    })();
  }

  // ---------- 4. 音符晶体丛 ----------
  const crystalCount = Math.round(160 * density);
  const crystalGeo = new THREE.OctahedronGeometry(1, 0);
  const crystalMesh = new THREE.InstancedMesh(crystalGeo, matCrystal, crystalCount);
  crystalMesh.instanceMatrix.setUsage(THREE.StaticDrawUsage);

  const crystalData = [];
  for (let i = 0; i < crystalCount; i++) {
    // 优先长在岛缘（视觉聚焦），少量散在碎石带
    let x; let y; let z; let s;
    if (i % 3 !== 0 && islandPositions.length) {
      const isl = islandPositions[Math.floor(rand() * islandPositions.length)];
      const a = rand() * Math.PI * 2;
      const rr = isl.r * randRange(rand, 0.7, 1.0);
      x = isl.x + Math.cos(a) * rr;
      z = isl.z + Math.sin(a) * rr;
      y = isl.y + randRange(rand, 0.2, 1.4);
      s = randRange(rand, 0.18, 0.5);
    } else {
      const dist = randRange(rand, 16, 80);
      const a = rand() * Math.PI * 2;
      x = Math.cos(a) * dist;
      z = Math.sin(a) * dist - 10;
      y = randRange(rand, -4, 12);
      s = randRange(rand, 0.3, 0.9);
    }
    dummy.position.set(x, y, z);
    dummy.rotation.set(rand() * 6.28, rand() * 6.28, rand() * 6.28);
    dummy.scale.setScalar(s);
    dummy.updateMatrix();
    crystalMesh.setMatrixAt(i, dummy.matrix);
    crystalData.push({
      pos: dummy.position.clone(),
      quat: dummy.quaternion.clone(),
      scale: dummy.scale.clone(),
    });
    stats.crystals++;
  }
  crystalMesh.instanceMatrix.needsUpdate = true;
  crystalMesh.frustumCulled = false;
  group.add(crystalMesh);
  trackInstances(crystalMesh, crystalData);

  // ---------- 4b. 已生成立体音符 glb（异步补充，缺文件则跳过） ----------
  // 不替换程序化晶体：崩溃/加载失败时晶体仍在，世界不会"少一层"。
  // 每种音符一个 InstancedMesh（少量实例），走同一套视距剔除，draw call 可控。
  let notesDisposed = false;
  stats.notes = 0;
  if (typeof document !== 'undefined') {
    try {
      const noteLoader = new GLTFLoader();
      const noteRand = mulberry32((seed ^ 0x5eed) >>> 0);   // 独立 RNG：不影响主世界可复现性
      const noteDummy = new THREE.Object3D();
      Promise.allSettled(NOTE_DECOR_ASSETS.map((url) => new Promise((resolve) => {
        noteLoader.load(url, (g) => resolve(g.scene), undefined, () => resolve(null));
      }))).then((res) => {
        if (notesDisposed) return;
        res.forEach((r, idx) => {
          if (r.status !== 'fulfilled' || !r.value) return;
          let src = null;
          r.value.traverse((o) => { if (!src && o.isMesh && o.geometry) src = o; });
          if (!src) return;
          const box = new THREE.Box3().setFromObject(src);
          const size = box.getSize(new THREE.Vector3());
          const base = Math.max(size.x, size.y, size.z) || 1;
          const count = Math.max(1, Math.round(5 * density));
          const mat = Array.isArray(src.material) ? src.material[0] : (src.material || matCrystal);
          const mesh = new THREE.InstancedMesh(src.geometry, mat, count);
          mesh.name = 'island-note-' + idx;
          mesh.instanceMatrix.setUsage(THREE.StaticDrawUsage);
          const data = [];
          for (let i = 0; i < count; i++) {
            let x; let y; let z;
            if (islandPositions.length) {
              const isl = islandPositions[Math.floor(noteRand() * islandPositions.length)];
              const a = noteRand() * Math.PI * 2;
              const rr = isl.r * randRange(noteRand, 0.6, 1.05);
              x = isl.x + Math.cos(a) * rr;
              z = isl.z + Math.sin(a) * rr;
              y = isl.y + randRange(noteRand, 0.4, 1.6);
            } else {
              const dist = randRange(noteRand, 16, 70);
              const a = noteRand() * Math.PI * 2;
              x = Math.cos(a) * dist;
              z = Math.sin(a) * dist - 10;
              y = randRange(noteRand, -4, 12);
            }
            // 归一化到约 0.5~1m 的实际尺寸，避免不同音符源尺寸差异过大
            const s = randRange(noteRand, 0.45, 0.95) / base;
            noteDummy.position.set(x, y, z);
            noteDummy.rotation.set(randRange(noteRand, -0.35, 0.35), noteRand() * Math.PI * 2, randRange(noteRand, -0.35, 0.35));
            noteDummy.scale.setScalar(s);
            noteDummy.updateMatrix();
            mesh.setMatrixAt(i, noteDummy.matrix);
            data.push({
              pos: noteDummy.position.clone(),
              quat: noteDummy.quaternion.clone(),
              scale: noteDummy.scale.clone(),
            });
          }
          mesh.instanceMatrix.needsUpdate = true;
          group.add(mesh);
          trackInstances(mesh, data);
          stats.notes += count;
        });
      }).catch(() => { /* 装饰层整体失败：程序化晶体仍是兜底 */ });
    } catch (e) { /* 非浏览器或无 GLTFLoader：跳过装饰层，不影响主世界 */ }
  }

  // ---------- 5. 拱门遗迹（地标，制造纵深） ----------
  const archCount = Math.max(2, Math.round(6 * Math.min(density, 8)));
  const archGeo = new THREE.TorusGeometry(1, 0.09, 6, 14, Math.PI);
  const archMesh = new THREE.InstancedMesh(archGeo, matArch, archCount);
  archMesh.instanceMatrix.setUsage(THREE.StaticDrawUsage);
  const archData = [];
  for (let i = 0; i < archCount; i++) {
    const a = (i / archCount) * Math.PI * 2 + randRange(rand, -0.3, 0.3);
    const dist = randRange(rand, 26, 64);
    const x = Math.cos(a) * dist;
    const z = Math.sin(a) * dist - 10;
    const y = randRange(rand, 0, 10);
    const s = randRange(rand, 2.4, 6.5);
    dummy.position.set(x, y, z);
    dummy.rotation.set(0, a + Math.PI / 2, randRange(rand, -0.2, 0.2));
    dummy.scale.set(s, s, s);
    dummy.updateMatrix();
    archMesh.setMatrixAt(i, dummy.matrix);
    archData.push({
      pos: dummy.position.clone(),
      quat: dummy.quaternion.clone(),
      scale: dummy.scale.clone(),
    });
    stats.arches++;
  }
  archMesh.instanceMatrix.needsUpdate = true;
  archMesh.frustumCulled = false;
  group.add(archMesh);
  trackInstances(archMesh, archData);

  // ---------- 6. 星尘粒子（最便宜的"满屏"） ----------
  const starCount = Math.round(2600 * density);
  const starPos = new Float32Array(starCount * 3);
  for (let i = 0; i < starCount; i++) {
    const u = rand() * 2 - 1;
    const theta = rand() * Math.PI * 2;
    const rad = Math.sqrt(1 - u * u);
    const dist = randRange(rand, 30, 160);
    starPos[i * 3] = rad * Math.cos(theta) * dist;
    starPos[i * 3 + 1] = u * dist * 0.7 + 6;
    starPos[i * 3 + 2] = rad * Math.sin(theta) * dist - 10;
  }
  const starGeo = new THREE.BufferGeometry();
  starGeo.setAttribute('position', new THREE.BufferAttribute(starPos, 3));
  const starMat = new THREE.PointsMaterial({
    color: 0x9fb6ff, size: 0.5, sizeAttenuation: true,
    transparent: true, opacity: 0.75, depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const stars = new THREE.Points(starGeo, starMat);
  stars.name = 'world-stars';
  group.add(stars);
  stats.stars = starCount;

  // ---------- 统计 ----------
  function geometryStats() {
    let instancedObjects = 0;
    let totalInstances = 0;
    let vertices = 0;   // 实际渲染顶点（含实例展开）
    let triangles = 0;
    group.traverse((o) => {
      if (o.isInstancedMesh) {
        instancedObjects++;
        const n = o.count;
        totalInstances += n;
        const g = o.geometry;
        const vCount = g.attributes.position ? g.attributes.position.count : 0;
        const idxCount = g.index ? g.index.count : vCount;
        vertices += vCount * n;
        triangles += (idxCount / 3) * n;
      } else if (o.isPoints) {
        const vCount = o.geometry.attributes.position ? o.geometry.attributes.position.count : 0;
        vertices += vCount;
        triangles += 0;
      }
    });
    return {
      instancedObjects,
      totalInstances,
      vertices: Math.round(vertices),
      triangles: Math.round(triangles),
      ...stats,
    };
  }

  function setVisible(v) { group.visible = !!v; }

  function dispose() {
    notesDisposed = true;      // 取消尚未完成的立体音符异步加载
    floatersDisposed = true;   // 取消尚未完成的 billboard 贴图加载
    group.traverse((o) => {
      if (o.isSprite) {
        // Sprite 的 geometry 是 three 内部共享的，不能在这里 dispose；
        // 但要把它自己的材质与贴图放掉（否则反复进出探索模式会漏纹理）。
        if (o.material) {
          if (o.material.map) o.material.map.dispose();
          o.material.dispose();
        }
        return;
      }
      if (o.geometry) o.geometry.dispose();
    });
    matDebris.dispose();
    matDebrisCrystal.dispose();
    matFloaterNote.dispose();
    matDeck.dispose();
    matCrystal.dispose();
    matArch.dispose();
    starMat.dispose();
  }

  return {
    group,
    stats,
    geometryStats,
    setVisible,
    updateVisibility,
    dispose,
    density,
    visibleRadius: VISIBLE_RADIUS,
  };
}
