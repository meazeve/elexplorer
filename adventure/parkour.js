/**
 * ============================================================
 * 冒险模式 —— 跑酷 / 空气墙 / 存档点 / 传送 / 解密（parkour.js）
 * ============================================================
 * 需求落点（用户 2026-11-16 / 11-17）：
 *   - 开放世界岛屿：设空气墙（岛内防误坠）与存档点（复活服务跑酷）。
 *   - 岛屿之间：取消空气墙，改为跑酷关卡（浮空踏板串 + 检查点）。
 *   - 传送服务于解密：成对传送门默认锁定，解开三音符谜题后开启。
 *   - 11-17 跑酷深化：
 *       a) 课程 3 → 5 条，每条带明确难度标注（半径/间距/起伏/最大单跳升）。
 *       b) 可达性校验：用 controller/config.js 的**真实跳跃参数**
 *          （jumpSpeed 6.4 / gravity -18 / moveSpeed 4.2 / sprintSpeed 7.0）
 *          算出最大跃升与最大跨距，逐跳校验；生成时逐跳钳制，保证"不可达 0 项"。
 *       c) 手感：踏板边缘"预落地"宽容（edgeGrace）、连跳奖励（combo）、
 *          检查点（金色光柱）与存档点（青色竖光环）视觉区分。
 *       d) 空气墙可交给可选模块 adventure/airwall.js；模块缺失 → 原样回退内联逻辑。
 *
 * 设计原则：
 *   1. 纯程序化几何体，无外部资产依赖；加载/运行失败不影响原玩法。
 *   2. 通过 hooks 交给 controller 调用，不侵入其物理核心。
 *   3. 全部状态可从 state() 读出，配 __adv 诊断口可验证。
 *
 * 接入（index.js）：
 *   const parkour = createParkour({ scene, world });
 *   controller = createController({ ..., hooks: {
 *     groundYAt: (x,z) => parkour.groundYAt(x,z),
 *     constrain: (pos, onGround, onDeck) => parkour.constrain(pos, onGround, onDeck),
 *     respawnTarget: () => parkour.respawnPoint(),
 *   }});
 *   parkour.update(dt, controller.player.pos, controller.player.onGround);
 */

import * as THREE from '../vendor/three.module.js';
import { PARAMS } from './config.js';

/** 岛间邻接（与 world.js 的 BRIDGES 一致）——用于空气墙"走廊开口" */
const NEIGHBORS = {
  home: ['low'],
  low: ['home', 'mid'],
  mid: ['low', 'west', 'east'],
  west: ['mid', 'high'],
  east: ['mid', 'high'],
  high: ['west', 'east', 'tower'],
  tower: ['high'],
};

/** 走廊开口半角（rad）：约 0.32 ≈ 18°，桥宽 1.5m / 岛半径 ~6m */
const CORRIDOR_HALF_ANGLE = 0.34;

/**
 * 物理参数：唯一来源是 config.js 的 PARAMS（运行时可被 __adv.setParams 覆盖，
 * 所以每次现读，不做模块级缓存 —— 否则调参后可达性判定会失真）。
 */
function physicsParams() {
  const g = Math.abs(Number(PARAMS.gravity) || 18);
  const v0 = Number(PARAMS.jumpSpeed) || 6.4;
  return {
    g,
    v0,
    walk: Number(PARAMS.moveSpeed) || 4.2,
    sprint: Number(PARAMS.sprintSpeed) || 7.0,
    maxRise: (v0 * v0) / (2 * g),        // 最大跃升 = v0²/(2g)
    apexTime: v0 / g,                    // 上升到顶点用时
  };
}

/**
 * 起跳后"落到相对高度 dy 处"的滞空时间。
 * dy > 0 表示目标更高；返回 null 表示该高度物理上跳不到。
 * 推导：y(t) = v0·t − g·t²/2 = dy → t = (v0 + √(v0² − 2g·dy)) / g（取下落那一支）
 */
function airTimeTo(dy) {
  const { g, v0 } = physicsParams();
  const disc = v0 * v0 - 2 * g * dy;
  if (disc < 0) return null;
  return (v0 + Math.sqrt(disc)) / g;
}

const r3 = (v) => Math.round(v * 1000) / 1000;

/**
 * 判定一跳是否可达（纯函数，QA 会独立复算同一套公式来对账）。
 * 节点：{ label, x, y, z, r, isIsland }
 * 可用跨度 = 水平速度 × 滞空时间 + 起跳圈半径可用量 + 落点圈半径可用量
 *   - 平台：踏板半径的 0.8（保守，不假设玩家能贴着圆心起跳）
 *   - 岛屿：岛半径的 0.97（等于空气墙允许站到的最外圈）
 * 余量 = (可用 − 需求) / 可用；≥0.15 可达 / 0~0.15 临界 / <0 不可达
 */
function judgeHop(from, to, speedKey) {
  const ph = physicsParams();
  const dist = Math.hypot(to.x - from.x, to.z - from.z);
  const dy = to.y - from.y;
  const speed = speedKey === 'sprint' ? ph.sprint : ph.walk;
  if (dy > ph.maxRise) {
    return {
      dist: r3(dist), dy: r3(dy), airTime: null, reach: 0, margin: -1,
      verdict: '不可达',
      reason: '需要跃升 ' + r3(dy) + 'm > 最大跃升 ' + r3(ph.maxRise) + 'm',
    };
  }
  const t = airTimeTo(dy);
  const takeoff = (from.isIsland ? 0.97 : 0.8) * from.r;
  const landing = (to.isIsland ? 0.97 : 0.8) * to.r;
  const reach = speed * t + takeoff + landing;
  const margin = (reach - dist) / reach;
  const verdict = margin >= 0.15 ? '可达' : margin >= 0 ? '临界' : '不可达';
  return {
    dist: r3(dist), dy: r3(dy), airTime: r3(t), reach: r3(reach),
    margin: r3(margin), verdict,
    reason: verdict === '不可达'
      ? '跨距 ' + r3(dist) + 'm 超过可用跨度 ' + r3(reach) + 'm'
      : '',
  };
}

/**
 * 跑酷关卡定义（5 条）。
 * 难度参数含义：
 *   radius    踏板半径（越小越难落）
 *   arch      中段拱起幅度（起伏越大，视线与落点越难读）
 *   parity    奇偶错落幅度（相邻踏板一高一低）
 *   curveAmp  横向弧线幅度（绕岛/避开桥面）
 *   maxRise   设计允许的单跳最大升幅（物理上限见 physicsParams().maxRise）
 *   difficulty 难度标注
 */
const COURSE_DEFS = [
  {
    id: 'course_home_low',
    label: '低桥绕岛浮阶',
    from: 'home',
    to: 'low',
    steps: 5,
    radius: 1.05,
    arch: 0.55,
    parity: 0.10,
    curveAmp: 2.8,
    curveSign: 1,
    maxRise: 0.55,
    maxDrop: 1.6,
    tint: 0x7bdcb5,
    difficulty: '入门',
    note: '绕成弧线避开低桥桥面；踏板最大、起伏最缓，适合第一次上踏板',
  },
  {
    id: 'course_west',
    label: '西翼浮阶',
    from: 'mid',
    to: 'west',
    steps: 6,
    radius: 0.92,
    arch: 0.35,
    parity: 0.12,
    curveAmp: 0,
    curveSign: 1,
    maxRise: 0.50,
    maxDrop: 1.6,
    tint: 0x6fe6ff,
    difficulty: '普通',
    note: '标准浮阶：中段拱 0.35m、奇偶错落 0.12m，下方是虚空',
  },
  {
    id: 'course_east',
    label: '东翼浮阶',
    from: 'mid',
    to: 'east',
    steps: 6,
    radius: 0.92,
    arch: 0.35,
    parity: 0.12,
    curveAmp: 0,
    curveSign: -1,
    maxRise: 0.50,
    maxDrop: 1.6,
    tint: 0x6fe6ff,
    difficulty: '普通',
    note: '与西翼对称的同难度课程，练手感用',
  },
  {
    id: 'course_tower',
    label: '终塔天梯',
    from: 'high',
    to: 'tower',
    steps: 5,
    radius: 0.88,
    arch: 0.0,
    parity: 0.06,
    curveAmp: 0,
    curveSign: 1,
    maxRise: 0.78,
    maxDrop: 1.0,
    tint: 0x9d8bff,
    difficulty: '进阶',
    note: '一路向上的"天梯"，6 跳里要净升 3.7m（末块必须浮在塔面之上），单跳升幅 0.62~0.78m',
  },
  {
    id: 'course_west_east',
    label: '高空横渡',
    from: 'west',
    to: 'east',
    steps: 12,
    radius: 0.82,
    arch: 0.95,
    parity: 0.14,
    curveAmp: 0,
    curveSign: 1,
    maxRise: 0.42,
    maxDrop: 1.6,
    tint: 0xff7b9c,
    difficulty: '极限',
    note: '44m 长跨 12 跳，踏板最小、中段拱 0.95m，脚下全程虚空，失误即回存档点',
  },
];

const mat = (color, opts = {}) => new THREE.MeshStandardMaterial({
  color, roughness: 0.55, metalness: 0.2, ...opts,
});

/** 课程通关进度存档前缀（每个课程一个键；**不要**与三音符线索 bn_adv_clues 混用） */
const COURSE_STORE_PREFIX = 'bn_adv_course_';
/** 三音符解密完成标记：沿用解密已有的键，不另造一套谜题 */
const PUZZLE_STORE_KEY = 'bn_adv_portal_unlocked';

/**
 * 岛屿推进图（用户 2026-11-17：「先跑酷才能通往下一个岛屿，但有的跑酷要解密才能打开空气墙」）。
 * routeKind='course' 表示这段必须跳过去；routeKind='bridge' 表示走桥，但桥口有闸门。
 * 桥的定位：**降级为"已通关后的快速通道"**——不通关就过不去，通关后走桥比再跳一遍快。
 */
const PROGRESSION = [
  {
    step: 1, from: 'home', to: 'low', route: 'course_home_low', routeKind: 'course',
    requires: [], note: '必须跳完「低桥绕岛浮阶」；通关后 home→low 的窄桥作为快速通道开启',
  },
  {
    step: 2, from: 'low', to: 'mid', route: 'bridge', routeKind: 'bridge',
    requires: ['puzzle:note3'], note: '三音符锁解开后 low→mid 走廊才开（解密是入场券）',
  },
  {
    step: 3, from: 'mid', to: 'west', route: 'course_west', routeKind: 'course',
    requires: [], note: '「西翼浮阶」——到中岛即可挑战',
  },
  {
    step: 3, from: 'mid', to: 'east', route: 'course_east', routeKind: 'course',
    requires: [], note: '「东翼浮阶」——与西翼二选一，通关任一条即可去高岛',
  },
  {
    step: 4, from: 'west', to: 'high', route: 'bridge', routeKind: 'bridge',
    requires: ['course:course_west'], note: '通关西翼浮阶后 west→high 窄桥开启',
  },
  {
    step: 4, from: 'east', to: 'high', route: 'bridge', routeKind: 'bridge',
    requires: ['course:course_east'], note: '通关东翼浮阶后 east→high 窄桥开启',
  },
  {
    step: 5, from: 'high', to: 'tower', route: 'course_tower', routeKind: 'course',
    requires: [], note: '「终塔天梯」——到高岛即可挑战',
  },
  {
    step: 'X', from: 'west', to: 'east', route: 'course_west_east', routeKind: 'course',
    requires: [], note: '「高空横渡」：可选极限挑战，不参与主推进链',
  },
];

/**
 * 闸门表（喂给 airwall.js 的 cfg.gates；模块缺失时由本文件的内联逻辑等价执行）。
 *
 * ⚠ 铁律：**只挂"非课程轴"的走廊**。
 * mid→west / mid→east / high→tower 这三条是课程轴，实测扇内有 5 块真实踏板
 * （course_west/east idx3、idx4，course_tower idx3），在那三条上配门会把跑酷线自己锁死。
 * 这里配的四条都是纯桥走廊，而且课程首块踏板全在岛缘内，门关着也能起跳。
 */
const GATE_DEFS = [
  {
    id: 'gate_home_low', islandId: 'home', corridorDir: 'low',
    requires: 'course:course_home_low', label: '这条路被锁着：要先跳完「低桥绕岛浮阶」',
  },
  {
    id: 'gate_low_mid', islandId: 'low', corridorDir: 'mid',
    requires: 'puzzle:note3', label: '这条路被锁着：要先解开三音符锁（三块石碑各给一个音）',
  },
  {
    id: 'gate_west_high', islandId: 'west', corridorDir: 'high',
    requires: 'course:course_west', label: '这条路被锁着：要先闯过「西翼浮阶」',
  },
  {
    id: 'gate_east_high', islandId: 'east', corridorDir: 'high',
    requires: 'course:course_east', label: '这条路被锁着：要先闯过「东翼浮阶」',
  },
];

/**
 * 生成一条踏板线（世界坐标）。
 * 位置：两岛中心连线插值（curveAmp 时沿垂线绕成弧）。
 * 高度：岛面高度线性插值 + 中段 sin 拱起 + 奇偶错落，
 *       然后做「逐跳钳制」：把每一跳的升幅压进 maxRise、降幅压进 maxDrop，
 *       所以"任意相邻两块间距/高差都跳得过去"是由构造保证的（QA 再独立复核）。
 * @param {Array} islands 全部岛（用来做"岛面上空保护"，见 FLOOR_CLEAR）
 */
function genPlatforms(a, b, def, islands) {
  const A = a.pos;
  const B = b.pos;
  const n = Math.max(1, Math.floor(def.steps || 1));
  const N = n + 1;
  const dx = B[0] - A[0];
  const dz = B[2] - A[2];
  const len = Math.hypot(dx, dz) || 1;
  const px = -dz / len;              // 连线垂线（单位）
  const pz = dx / len;
  const rise = def.maxRise === undefined ? 0.62 : def.maxRise;
  const drop = def.maxDrop === undefined ? 1.6 : def.maxDrop;
  const arch = def.arch || 0;
  const parity = def.parity || 0;
  const curve = def.curveAmp || 0;
  const sign = def.curveSign === -1 ? -1 : 1;

  const out = [];
  const xs = [];
  const zs = [];
  const ys = [];
  for (let i = 1; i <= n; i++) {
    const t = i / N;
    const lat = curve ? curve * Math.sin(Math.PI * t) * sign : 0;
    xs.push(A[0] + dx * t + px * lat);
    zs.push(A[2] + dz * t + pz * lat);
    ys.push(A[1] + (B[1] - A[1]) * t + arch * Math.sin(Math.PI * t) + (i % 2 ? parity : -parity));
  }

  // 「岛面上空保护」：踏板若落在某座岛的投影圆内，顶面必须高出该岛地面，
  // 否则 controller 的 groundYAt 取 max(岛面, 踏板)，玩家跳到那块只会落在岛面上，
  // 踏板就成了穿模的装饰件（实测旧布局：西翼/东翼末块 7.675 沉在西岛面 8.0 以下、
  // 终塔末块 13.893 沉在塔面 14.5 以下 → 最后一跳永远"跳上了岛"而踩不到踏板）。
  const FLOOR_CLEAR = 0.22;
  const floors = [];
  for (let i = 0; i < n; i++) {
    let f = null;
    for (const isl of (islands || [])) {
      if (!isl || !isl.pos) continue;
      const d = Math.hypot(xs[i] - isl.pos[0], zs[i] - isl.pos[2]);
      if (d <= isl.radius) {
        const fy = isl.pos[1];
        if (f === null || fy > f) f = fy;
      }
    }
    floors.push(f);
  }

  // 逐跳钳制：岛面下界 ↔ 后向（保证最后一跳能登上岛 B）↔ 前向（从岛 A 面出发），交替收敛
  const clamp = (v, lo, hi) => (v < lo ? lo : (v > hi ? hi : v));
  for (let pass = 0; pass < 8; pass++) {
    for (let i = 0; i < n; i++) {
      if (floors[i] !== null && ys[i] < floors[i] + FLOOR_CLEAR) ys[i] = floors[i] + FLOOR_CLEAR;
    }
    let next = B[1];
    for (let i = n - 1; i >= 0; i--) {
      if (ys[i] < next - rise) ys[i] = next - rise;   // 下一跳升幅 ≤ rise
      if (ys[i] > next + drop) ys[i] = next + drop;   // 下一跳降幅 ≤ drop
      next = ys[i];
    }
    let prev = A[1];
    for (let i = 0; i < n; i++) {
      ys[i] = clamp(ys[i], prev - drop, prev + rise);
      prev = ys[i];
    }
  }
  // 收尾再补一次岛面下界（不允许任何一块沉进岛面）
  for (let i = 0; i < n; i++) {
    if (floors[i] !== null && ys[i] < floors[i] + FLOOR_CLEAR) ys[i] = floors[i] + FLOOR_CLEAR;
  }

  const cpIdx = Math.max(0, Math.ceil(n / 2) - 1);   // 检查点：中段那块（0 基）
  for (let i = 0; i < n; i++) {
    out.push({
      x: xs[i], y: ys[i], z: zs[i], r: def.radius,
      checkpoint: i === cpIdx,
    });
  }
  return out;
}

/** 每门课程的难度标注（数字全部由实际生成结果反推，不是写死的文案） */
function courseMeta(def, a, b, pts) {
  const gaps = [];
  const rises = [];
  for (let i = 1; i < pts.length; i++) {
    gaps.push(Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z));
    rises.push(pts[i].y - pts[i - 1].y);
  }
  // 完整链：岛A → P1 → … → Pn → 岛B
  const chain = [pts[0].y - a.pos[1], ...rises, b.pos[1] - pts[pts.length - 1].y];
  const ysAll = pts.map((p) => p.y);
  const sum = gaps.reduce((s, v) => s + v, 0);
  return {
    id: def.id,
    label: def.label,
    difficulty: def.difficulty,
    note: def.note,
    from: def.from,
    to: def.to,
    steps: pts.length,
    radius: def.radius,
    spanMin: r3(Math.min(...gaps)),
    spanMax: r3(Math.max(...gaps)),
    spanAvg: r3(sum / gaps.length),
    arch: def.arch,
    parity: def.parity,
    curveAmp: def.curveAmp,
    riseMax: r3(Math.max(...chain)),               // 整条课程里最大的一次向上跳
    dropMax: r3(Math.min(...chain)),
    heightRange: r3(Math.max(...ysAll) - Math.min(...ysAll)),  // 起伏幅度
    yMin: r3(Math.min(...ysAll)),
    yMax: r3(Math.max(...ysAll)),
  };
}

/** 逐跳可达性校验表（岛A → P1 → … → Pn → 岛B） */
function buildCourseReach(def, a, b, pts) {
  const nodes = [{
    label: a.id, x: a.pos[0], y: a.pos[1], z: a.pos[2], r: a.radius, isIsland: true,
  }];
  pts.forEach((p, i) => nodes.push({
    label: 'P' + (i + 1), x: p.x, y: p.y, z: p.z, r: p.r, isIsland: false,
  }));
  nodes.push({
    label: b.id, x: b.pos[0], y: b.pos[1], z: b.pos[2], r: b.radius, isIsland: true,
  });

  const rows = [];
  for (let i = 0; i < nodes.length - 1; i++) {
    const w = judgeHop(nodes[i], nodes[i + 1], 'walk');
    const s = judgeHop(nodes[i], nodes[i + 1], 'sprint');
    rows.push({
      course: def.id,
      hop: nodes[i].label + '→' + nodes[i + 1].label,
      dist: w.dist,
      dy: w.dy,
      airTime: w.airTime,
      reachWalk: w.reach,
      marginWalk: w.margin,
      verdict: w.verdict,
      marginSprint: s.margin,
      verdictSprint: s.verdict,
      note: w.reason || (nodes[i].isIsland || nodes[i + 1].isIsland ? '岛缘台阶' : '空中跳'),
    });
  }
  return rows;
}

/**
 * 可选依赖：空气墙模块 adventure/airwall.js。
 * 为什么先 fetch 探测再 import：文件不存在时直接 import 会在控制台留一条
 * 404 资源错误，而验收要求「控制台 0 错误」；fetch 的 404 是普通响应、不写控制台。
 * 探测通过后仍用 import(...).catch() 包住 —— 模块语法/初始化出错同样回退内联逻辑。
 */
async function loadAirwallModule() {
  try {
    const url = new URL('./airwall.js', import.meta.url).href;
    const res = await fetch(url, { cache: 'no-store' });
    if (!res || !res.ok) return null;
    const mod = await import(url).catch(() => null);
    return (mod && (typeof mod.createAirWall === 'function' || typeof mod.default === 'function')) ? mod : null;
  } catch (_) {
    return null;
  }
}

// 顶层 await：只探测一次。缺失/失败都不影响后续（→ 内联空气墙）。
const AIRWALL_MODULE = await loadAirwallModule();

/**
 * 可选依赖：adventure/save.js（复活点持久化）。
 * 同样用 fetch 预探测 + import(...).catch()：这个仓里 5~6 个智能体同时在改 adventure/，
 * 任何时刻都可能读到半成品模块，绝不能因为存档模块坏了让游戏起不来。
 * 缺失时 → 退回裸 localStorage 键（行为等价，只是不进版本化存档槽）。
 */
async function loadSaveModule() {
  try {
    const url = new URL('./save.js', import.meta.url).href;
    const res = await fetch(url, { cache: 'no-store' });
    if (!res || !res.ok) return null;
    const mod = await import(url).catch(() => null);
    return (mod && typeof mod.readRespawn === 'function') ? mod : null;
  } catch (_) {
    return null;
  }
}

const SAVE_MODULE = await loadSaveModule();
/** 复活点存储键（与 save.js 的 RESPAWN_KEY 一致；**不**复用 bn_adv_course_*） */
const RESPAWN_KEY = 'parkour.respawn';

/**
 * @param {object} opt
 * @param {THREE.Scene} opt.scene
 * @param {object} opt.world  buildWorld() 的返回（用到 islands）
 * @param {object} [opt.airwallModule] 测试注入用：{ createAirWall } 或 createAirWall 本身
 */
export function createParkour({ scene, world, airwallModule, sfx, puzzleGate }) {
  const islands = (world && world.islands) || [];
  const byId = Object.fromEntries(islands.map((i) => [i.id, i]));

  /**
   * 音效（可选依赖：adventure/audio_sfx.js 的 createSfx 实例）。
   * sfx 没接 / 半成品 / 抛错 → 全部静默跳过，绝不影响玩法。
   * 挂载清单（audio_sfx.js 第 614 行的表，parkour 这边归我的三条）：
   *   解密成功 puzzle_ok / 解密失败 puzzle_fail / 连跳 combo+comboIndex
   * 另带三条 ★★：checkpoint（存档点命中）/ portal_open（解锁）/ portal_use（传送）。
   */
  function sfxPlay(name, opts) {
    try {
      if (sfx && typeof sfx.play === 'function') sfx.play(name, opts || {});
    } catch (_) { /* 音效坏了也不许影响玩法 */ }
  }

  const cfg = {
    airWall: true,          // 岛内空气墙
    checkpoints: true,      // 存档点/复活
    courses: true,          // 跑酷踏板
    portals: true,          // 传送门
    corridorHalfAngle: CORRIDOR_HALF_ANGLE,
    edgeGrace: 0.26,        // 踏板边缘「预落地」宽容（米）：踩在半径外一点也算落地
    comboThreshold: 3,      // 连跳奖励阈值：连续踩中 N 块触发
  };

  const group = new THREE.Group();
  group.name = 'parkour-system';
  scene.add(group);

  // ---------- 走廊开口方向（每岛 → 邻接岛的单位向量，带目标岛 id） ----------
  const corridors = {};
  for (const isl of islands) {
    const list = [];
    for (const nid of (NEIGHBORS[isl.id] || [])) {
      const nb = byId[nid];
      if (!nb) continue;
      const dx = nb.pos[0] - isl.pos[0];
      const dz = nb.pos[2] - isl.pos[2];
      const len = Math.hypot(dx, dz) || 1;
      list.push({ id: nid, x: dx / len, z: dz / len });
    }
    corridors[isl.id] = list;
  }

  // ---------- 统一存档 store（save.js）----------
  // 复活点、课程进度都走它；save.js 缺失时退回裸 localStorage 键（行为等价，只是不进版本化槽）。
  let saveStore = null;
  let respawnStorage = 'none';
  try {
    if (SAVE_MODULE && typeof SAVE_MODULE.defaultStore === 'function') {
      saveStore = SAVE_MODULE.defaultStore();
      respawnStorage = saveStore ? 'save.js' : 'none';
    }
  } catch (_) { saveStore = null; respawnStorage = 'none'; }
  if (!saveStore) respawnStorage = 'localStorage';

  // ---------- 通关进度（持久化）----------
  // 双写：统一存档 `parkour.courses`（save.js 的版本化槽）+ 旧键 `bn_adv_course_<id>`。
  // 为什么要双写：dev-npc 的迁移是「多读一份」而不是「替换」——旧键降级可读、永不删；
  // 同时把「写入也走统一档」这条收掉（否则统一档里只有快照，实际写入不走它，审计会误报"已迁移"）。
  const COURSE_STORE_KEY = 'parkour.courses';
  const completedCourses = {};
  (function loadCompletedCourses() {
    let fromStore = null;
    try {
      if (saveStore && typeof saveStore.get === 'function') fromStore = saveStore.get(COURSE_STORE_KEY, null);
    } catch (_) { fromStore = null; }
    if (fromStore && typeof fromStore === 'object') {
      for (const k of Object.keys(fromStore)) if (fromStore[k]) completedCourses[k] = true;
    }
    // 旧键只读兼容（统一档里没有 → 回落到旧键，保证老存档还能用）
    for (const def of COURSE_DEFS) {
      if (completedCourses[def.id]) continue;
      try {
        if (localStorage.getItem(COURSE_STORE_PREFIX + def.id) === '1') completedCourses[def.id] = true;
      } catch (_) { /* 忽略 */ }
    }
  })();

  /** 把内存里的通关状态写盘：统一档 + 旧键（旧键永不删） */
  function saveCompletedCourses() {
    const obj = {};
    for (const k of Object.keys(completedCourses)) if (completedCourses[k]) obj[k] = true;
    let ok = false;
    try {
      if (saveStore && typeof saveStore.set === 'function') ok = !!saveStore.set(COURSE_STORE_KEY, obj);
    } catch (_) { ok = false; }
    try {
      for (const id of Object.keys(obj)) localStorage.setItem(COURSE_STORE_PREFIX + id, '1');
    } catch (_) { /* 忽略 */ }
    return ok;
  }

  const courseLabel = (id) => {
    const d = COURSE_DEFS.find((c) => c.id === id);
    return d ? d.label : String(id);
  };
  /** 三音符解密状态（用内存标志，避免和 portals 的声明顺序打架；unlockPortals 会点亮它） */
  let puzzleFlag = false;
  try { puzzleFlag = localStorage.getItem(PUZZLE_STORE_KEY) === '1'; } catch (_) { puzzleFlag = false; }

  /**
   * 命名空间判定：'course:<id>' / 'puzzle:note3'。
   * airwall.js 只认字符串，真值由这里给（所以必须先注入判定，再配 gates；顺序反了会全封）。
   */
  function requirementMet(name) {
    const s = String(name || '');
    const i = s.indexOf(':');
    if (i < 0) return false;
    const kind = s.slice(0, i);
    const val = s.slice(i + 1);
    if (kind === 'course') return completedCourses[val] === true;
    if (kind === 'puzzle') return puzzleFlag === true;
    return false;
  }

  /** 闸门（内联路径用）：某岛 → 某邻岛 这条走廊现在是否被封 */
  function gateClosed(islandId, targetId) {
    for (const g of GATE_DEFS) {
      if (g.islandId !== islandId) continue;
      if (String(g.corridorDir) !== String(targetId)) continue;
      return !requirementMet(g.requires);
    }
    return false;
  }
  function gateDefById(id) {
    return GATE_DEFS.find((g) => g.id === id) || null;
  }

  // ---------- 可选：airwall.js 接管 constrain（放在踏板生成之后建，见下方） ----------
  let airwall = null;
  let airwallInitError = null;
  let lastWall = null;   // 最近一次空气墙拦截信息（state() 可读）

  // ---------- 存档点（每岛岛心一个） ----------
  const savePoints = [];
  const saveRings = [];    // 岛心：青色平环
  const saveHalos = [];    // 岛心：竖立光环（与检查点光柱区分）
  for (const isl of islands) {
    const [x, y, z] = isl.pos;
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(0.62, 0.92, 28),
      new THREE.MeshBasicMaterial({
        color: 0x2ee6c8, transparent: true, opacity: 0.55,
        side: THREE.DoubleSide, depthWrite: false,
      }),
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.set(x, y + 0.035, z);
    group.add(ring);
    saveRings.push(ring);
    // 竖立光环：存档点专属形状，一眼区别于跑酷检查点（金色光柱）
    const halo = new THREE.Mesh(
      new THREE.TorusGeometry(0.42, 0.045, 8, 24),
      new THREE.MeshBasicMaterial({
        color: 0x6fe6ff, transparent: true, opacity: 0.7, depthWrite: false,
      }),
    );
    halo.position.set(x, y + 0.78, z);
    group.add(halo);
    saveHalos.push(halo);
    savePoints.push({ id: 'save_' + isl.id, x, y, z, r: 1.7, label: isl.id, kind: 'island' });
  }
  // 初始复活点 = 出生岛
  let respawn = (() => {
    const h = byId.home || islands[0];
    return h ? new THREE.Vector3(h.pos[0], h.pos[1], h.pos[2]) : new THREE.Vector3(0, 0.05, 2.2);
  })();
  let lastSaveId = 'save_home';

  // ---------- 跑酷关卡踏板 ----------
  const platforms = [];    // {x,y,z,r,mesh,ring,checkpoint,courseId,saveId,idx,baseColor}
  const beacons = [];      // 检查点光柱
  const courseMetaList = [];
  const courseReach = {};
  for (const def of COURSE_DEFS) {
    const a = byId[def.from];
    const b = byId[def.to];
    if (!a || !b) continue;
    const pts = genPlatforms(a, b, def, islands);
    courseMetaList.push(courseMeta(def, a, b, pts));
    courseReach[def.id] = buildCourseReach(def, a, b, pts);
    pts.forEach((p, idx) => {
      const deck = new THREE.Mesh(
        new THREE.CylinderGeometry(p.r, p.r * 0.82, 0.22, 12),
        mat(0x243466, { emissive: 0x16234d, emissiveIntensity: 0.6 }),
      );
      deck.position.set(p.x, p.y - 0.11, p.z);
      const baseColor = p.checkpoint ? 0xffd166 : def.tint;
      const edge = new THREE.Mesh(
        new THREE.RingGeometry(p.r * 0.86, p.r, 20),
        new THREE.MeshBasicMaterial({
          color: baseColor,
          transparent: true, opacity: 0.7, side: THREE.DoubleSide, depthWrite: false,
        }),
      );
      edge.rotation.x = -Math.PI / 2;
      edge.position.set(p.x, p.y + 0.02, p.z);
      group.add(deck, edge);
      if (p.checkpoint) {
        // 检查点：金色光柱（存档点是竖光环，两者形状/颜色都不同）
        const beam = new THREE.Mesh(
          new THREE.CylinderGeometry(p.r * 0.42, p.r * 0.18, 3.4, 10, 1, true),
          new THREE.MeshBasicMaterial({
            color: 0xffd166, transparent: true, opacity: 0.16,
            side: THREE.DoubleSide, depthWrite: false,
            blending: THREE.AdditiveBlending,
          }),
        );
        beam.position.set(p.x, p.y + 1.7, p.z);
        group.add(beam);
        beacons.push(beam);
      }
      platforms.push({
        x: p.x, y: p.y, z: p.z, r: p.r, mesh: deck, ring: edge,
        baseColor, checkpoint: !!p.checkpoint, courseId: def.id, idx,
        saveId: p.checkpoint ? 'save_' + def.id + '_' + idx : null,
      });
      if (p.checkpoint) {
        savePoints.push({
          id: 'save_' + def.id + '_' + idx, x: p.x, y: p.y, z: p.z, r: 1.2,
          label: def.label, kind: 'checkpoint',
        });
      }
    });
  }
  const checkpointCount = platforms.filter((p) => p.checkpoint).length;

  /** 该 XZ 落在哪块踏板下（含边缘宽容）；返回下标，-1 表示不在任何踏板上 */
  function deckAt(x, z) {
    let best = -1;
    let bestY = null;
    for (let i = 0; i < platforms.length; i++) {
      const p = platforms[i];
      const dx = x - p.x;
      const dz = z - p.z;
      const rr = p.r + (cfg.edgeGrace || 0);
      if (dx * dx + dz * dz <= rr * rr) {
        if (bestY === null || p.y > bestY) { bestY = p.y; best = i; }
      }
    }
    return best;
  }

  // ---------- 可选依赖：airwall.js 接管 constrain ----------
  // 接线契约（与 dev-airwall 对齐，2026-11-17）：
  //   · **故意不传 corridorHalfAngle / corridors**：airwall.js 会按每条桥的实际宽度
  //     推导每岛走廊半角（home→low 9.75° / mid→west 9.15° / tower→high 13.85°…），
  //     一旦调用方显式传 corridorHalfAngle 就会关掉推导、退回全局 19.48° 一刀切。
  //     走廊方向它也自己从 DEFAULT_BRIDGES 镜像表算，不需要我们喂 corridors。
  //   · decks：把"该点是否踩在踏板上"喂给它，让它的"踏板与岛缘空隙保护"（gapGuard）生效。
  //   · resolveRequirement：**必须先于/同批注入** gates —— airwall.js 的默认是"写了 requires
  //     但没人注入判定 → 一律当未满足（门关）"，顺序反了会把跑酷线全封。
  //   · 模块缺失/初始化失败/运行时抛错 → 一律回退下方 constrainInline（历史行为 + 本文件自己执行闸门）。
  const AW = airwallModule === false ? null : (airwallModule || AIRWALL_MODULE);
  if (AW) {
    try {
      const factory = (typeof AW === 'function') ? AW : AW.createAirWall;
      if (typeof factory !== 'function') throw new Error('airwall 模块没有导出 createAirWall');
      airwall = factory({
        world,
        scene,
        resolveRequirement: (name) => requirementMet(name),   // ← 先给判定
        cfg: {
          decks: (pos) => (deckAt(pos.x, pos.z) >= 0 ? true : null),
          gates: GATE_DEFS.map((g) => ({                        // ← 再配门
            id: g.id,
            islandId: g.islandId,
            corridorDir: g.corridorDir,
            requires: g.requires,
          })),
          gateBeatsDeck: true,      // 闸门优先于踏板让行（否则踩板能绕过解密）
        },
      }) || null;
    } catch (e) {
      airwall = null;
      airwallInitError = String((e && e.message) || e);
      console.warn('[parkour] airwall.js 初始化失败，回退内联空气墙：' + airwallInitError);
    }
  }

  /** 条件刚变化（通关 / 解密成功）时重算闸门；模块缺失时是空操作 */
  function refreshGateState() {
    if (airwall && typeof airwall.refreshGates === 'function') {
      try { return airwall.refreshGates(); } catch (_) { return null; }
    }
    return null;
  }

  // ---------- 传送门（成对：出生岛 ↔ 终端塔） ----------
  const portals = [];
  function makePortal(id, isl, color, label) {
    if (!isl) return null;
    const torus = new THREE.Mesh(
      new THREE.TorusGeometry(1.05, 0.13, 10, 36),
      mat(color, { emissive: color, emissiveIntensity: 0.35, metalness: 0.5 }),
    );
    torus.position.set(isl.pos[0] + isl.radius * 0.55, isl.pos[1] + 1.35, isl.pos[2]);
    torus.userData.portalId = id;
    group.add(torus);
    const rec = { id, label, pos: torus.position.clone(), mesh: torus, unlocked: false, cooldown: 0 };
    portals.push(rec);
    return rec;
  }
  const pA = makePortal('portal_home', byId.home, 0x5c7cfa, '归航门');
  const pB = makePortal('portal_tower', byId.tower, 0xffd166, '终塔门');
  if (pA && pB) { pA.link = pB; pB.link = pA; }

  // ---------- 三音符解密 ----------
  // 线索不再直接印在谜题面板上，而是拆成三块石碑各给一个音符位（真推理）：
  //   stele_home → 「先扬」= 2   stele_mid → 「后抑」= 1   stele_high → 「终归位」= 3
  // 没读全也能试（3^3=27 种，避免卡关），但面板会把「没读到的位」显示成 ?。
  const PUZZLE_SEQUENCE = [2, 1, 3];
  const CLUE_STORE = 'bn_adv_clues';   // { 槽位(0/1/2): 音符 }
  /** 石碑 → 槽位/音符/这个槽位在谜题里的角色 */
  const CLUE_DEFS = {
    stele_home: { slot: 0, note: 2, role: '先扬' },
    stele_mid: { slot: 1, note: 1, role: '后抑' },
    stele_high: { slot: 2, note: 3, role: '终归位' },
  };
  let clues = {};
  try {
    const raw = localStorage.getItem(CLUE_STORE);
    if (raw) {
      const obj = JSON.parse(raw);
      if (obj && typeof obj === 'object') clues = obj;
    }
  } catch (_) { clues = {}; }

  /** 读过某块碑 → 记下它给的音符；返回 true 表示这是"新线索"（用于提示） */
  function seeStele(steleId) {
    const def = CLUE_DEFS[steleId];
    if (!def) return false;
    if (clues[def.slot] === def.note) return false;
    clues[def.slot] = def.note;
    try { localStorage.setItem(CLUE_STORE, JSON.stringify(clues)); } catch (_) { /* 忽略 */ }
    return true;
  }
  function clueCount() { return Object.keys(clues).length; }

  /** 直接设置线索（诊断/QA 用；正常由 seeStele 逐块记录）。
   *  patch 形如 {0:2, 1:1, 2:3}，slot 限定 0/1/2，value 转数字。 */
  function setClues(patch) {
    if (patch && typeof patch === 'object') {
      for (const k of Object.keys(patch)) {
        const slot = Number(k);
        if (Number.isInteger(slot) && slot >= 0 && slot <= 2) {
          clues[slot] = Number(patch[k]);
        }
      }
      try { localStorage.setItem(CLUE_STORE, JSON.stringify(clues)); } catch (_) { /* 忽略 */ }
    }
    return { ...clues };
  }

  let puzzleEl = null;
  let puzzleInput = [];
  let puzzleOpen = false;

  function closePuzzle() {
    puzzleOpen = false;
    if (puzzleEl && puzzleEl.parentNode) puzzleEl.parentNode.removeChild(puzzleEl);
    puzzleEl = null;
    puzzleInput = [];
    window.removeEventListener('keydown', puzzleKey, true);
  }
  function unlockPortals() {
    for (const p of portals) {
      p.unlocked = true;
      p.mesh.material.emissiveIntensity = 1.05;
    }
    // 解密成功 → 立刻重算闸门（low→mid 走廊打开）
    puzzleFlag = true;
    try { localStorage.setItem(PUZZLE_STORE_KEY, '1'); } catch (_) { /* 忽略 */ }
    refreshGateState();
    sfxPlay('portal_open');
  }
  function openPuzzle() {
    if (puzzleOpen || !pA) return;
    if (pA.unlocked) { showTip('传送门已开启，按 F 使用'); return; }
    puzzleOpen = true;
    puzzleInput = [];
    puzzleEl = document.createElement('div');
    // ★ 只有显示部分改动（2026-11-18 UI 重做，adv-ui）：原来的 cssText / 内联色值全部换成
    //   adventure/adventure-ui.css 的 adv- class。解锁判定 / 输入状态推进 / 计数逻辑一行未动。
    puzzleEl.className = 'adv-puzzle';
    puzzleEl.innerHTML = [
      '<div class="adv-puzzle__card">',
      '<div class="adv-puzzle__title">音符锁</div>',
      '<div class="adv-puzzle__hint">用数字键 <span class="c-keycap adv-keycap">1</span>–<span class="c-keycap adv-keycap">3</span>',
      ' 依次使用三件道具（回车确定，退格撤销，Esc 取消）</div>',
      '<div class="adv-puzzle__hint">哪件道具对应哪个数字、先用哪件，都刻在三块石碑上（须先拾齐三件）</div>',
      '<div class="adv-puzzle__cluehead">石碑线索 ',
      '<span id="puzzle-clue-count" class="adv-puzzle__cluecount">0/3</span></div>',
      '<div id="puzzle-clue-row" class="adv-puzzle__clues"></div>',
      '<div id="puzzle-seq" class="adv-puzzle__seq">— — —</div>',
      '<div id="puzzle-msg" class="adv-puzzle__msg"></div>',
      '</div>',
    ].join('');
    // 挂到探索覆盖层（body 兜底）
    const host = document.getElementById('adv-overlay') || document.body;
    host.appendChild(puzzleEl);
    window.addEventListener('keydown', puzzleKey, true);
    paintPuzzle();
  }
  function paintPuzzle() {
    if (!puzzleEl) return;
    const seq = puzzleEl.querySelector('#puzzle-seq');
    if (seq) seq.textContent = puzzleInput.length
      ? puzzleInput.join(' ') + ' — '.repeat(3 - puzzleInput.length).trim()
      : '— — —';
    paintClues();
  }

  /** 线索行：读到哪几个位就显示哪几个音符，没读到的显示 ?（逼玩家去跑那三座岛） */
  function paintClues() {
    if (!puzzleEl) return;
    const roles = ['先扬', '后抑', '终归位'];
    const row = puzzleEl.querySelector('#puzzle-clue-row');
    const cnt = puzzleEl.querySelector('#puzzle-clue-count');
    if (row) {
      // 已读 / 未读的视觉差异改由 class 表达（原先是内联 color）
      row.innerHTML = roles.map((role, i) => {
        const known = clues[i] !== undefined;
        return '<span class="adv-puzzle__clue' + (known ? ' is-known' : '') + '">' + role + ' '
          + (known ? String(clues[i]) : '?') + '</span>';
      }).join('');
    }
    if (cnt) cnt.textContent = clueCount() + '/3';
  }
  function puzzleKey(e) {
    if (!puzzleOpen) return;
    const k = (e.key || '').toLowerCase();
    if (['1', '2', '3', 'enter', 'backspace', 'escape'].includes(k)) { e.preventDefault(); e.stopPropagation(); }
    if (k === 'escape') { closePuzzle(); return; }
    if (k === 'backspace') { puzzleInput.pop(); paintPuzzle(); return; }
    if (k >= '1' && k <= '3') {
      // C4：数字 = 使用对应解谜道具。puzzleGate 由 index.js 注入，负责"持有且顺序正确"的严格校验；
      // 未注入时（老调用方/单测）行为与改动前完全一致。
      if (typeof puzzleGate === 'function') {
        const gate = puzzleGate(k, puzzleInput);
        if (gate && gate.ok === false) {
          const msg = puzzleEl && puzzleEl.querySelector('#puzzle-msg');
          if (msg) msg.textContent = gate.reason || '顺序不对。';
          sfxPlay('puzzle_fail');
          return;
        }
      }
      puzzleInput.push(Number(k));
      if (puzzleInput.length > 3) puzzleInput.shift();
      paintPuzzle();
    }
    if (k === 'enter' && puzzleInput.length === 3) {
      // 提交时再问一次 gate（道具可能在中途被消耗/状态变化），仍通过才允许解锁
      if (typeof puzzleGate === 'function') {
        const gate = puzzleGate('__submit__', puzzleInput);
        if (gate && gate.ok === false) {
          const msg = puzzleEl && puzzleEl.querySelector('#puzzle-msg');
          if (msg) msg.textContent = gate.reason || '顺序不对。';
          sfxPlay('puzzle_fail');
          puzzleInput = [];
          paintPuzzle();
          return;
        }
      }
      const ok = puzzleInput.every((v, i) => v === PUZZLE_SEQUENCE[i]);
      const msg = puzzleEl && puzzleEl.querySelector('#puzzle-msg');
      if (ok) {
        if (msg) msg.textContent = '解锁成功！传送门已开启。';
        sfxPlay('puzzle_ok');
        unlockPortals();
        try { localStorage.setItem('bn_adv_portal_unlocked', '1'); } catch (_) { /* 忽略 */ }
        setTimeout(closePuzzle, 900);
      } else {
        sfxPlay('puzzle_fail');
        if (msg) {
          msg.textContent = clueCount() >= 3
            ? '顺序不对。三块碑的话再读一遍：「先扬，后抑，终归位」。'
            : '顺序不对。你还有 ' + (3 - clueCount()) + ' 块石碑没读过（去别的岛上找）。';
        }
        puzzleInput = [];
        paintPuzzle();
      }
    }
  }
  // 已解过谜：恢复解锁状态
  try {
    if (localStorage.getItem('bn_adv_portal_unlocked') === '1') unlockPortals();
  } catch (_) { /* 忽略 */ }

  // ---------- 提示 ----------
  let tipFn = null;
  function setTip(fn) { tipFn = fn; }
  function showTip(text) { if (tipFn) tipFn(text); }

  /** 闸门挡住时的提示（节流 2.5s，避免每帧刷屏；"不要静默挡人"） */
  let gateHintAt = -99;
  let lastBlockedBy = null;
  let gateBlockedTotal = 0;
  function gateHint(blockedBy) {
    if (!blockedBy) return;
    lastBlockedBy = blockedBy;
    gateBlockedTotal += 1;
    if (t - gateHintAt < 2.5) return;
    gateHintAt = t;
    const def = gateDefById(blockedBy.gateId);
    const req = [].concat(blockedBy.requires === undefined ? [] : blockedBy.requires).map((r) => {
      const s = String(r);
      const i = s.indexOf(':');
      if (i < 0) return s;
      const kind = s.slice(0, i);
      const val = s.slice(i + 1);
      if (kind === 'course') return '跑完「' + courseLabel(val) + '」';
      if (kind === 'puzzle') return '解开三音符锁';
      return s;
    });
    showTip((def && def.label) || ('这条路被锁着：需要 ' + req.join(' + ')));
  }

  // ---------- 手感：连跳奖励 ----------
  let combo = 0;
  let bestCombo = 0;
  let lastDeckIdx = -1;
  let deckGrace = 0;
  let hotCourseId = null;

  /** 每门课程最后一块踏板的 idx（踩到它 = 通关） */
  const lastDeckIdxByCourse = {};
  for (const p of platforms) {
    const cur = lastDeckIdxByCourse[p.courseId];
    if (cur === undefined || p.idx > cur) lastDeckIdxByCourse[p.courseId] = p.idx;
  }

  /** 课程通关：持久化 + 重算闸门 + 提示；返回 true 表示这次是新通关 */
  function completeCourse(courseId) {
    if (!courseId || completedCourses[courseId]) return false;
    completedCourses[courseId] = true;
    saveCompletedCourses();   // 统一档 parkour.courses + 旧键 bn_adv_course_<id> 双写
    refreshGateState();
    const meta = courseMetaList.find((c) => c.id === courseId);
    showTip('课程通关：' + courseLabel(courseId)
      + (meta ? '（' + meta.difficulty + '）' : '') + ' —— 通往下一座岛的路开了');
    return true;
  }

  /** 把某块踏板记成"最近落脚点"：坠落回这里，而不是一脚踢回出生岛 */
  function markDeckRespawn(p) {
    respawn.set(p.x, p.y + 0.05, p.z);
    lastSaveId = p.saveId || ('deck:' + p.courseId + ':' + p.idx);
    persistRespawnNow();   // 落盘（刷新后仍回这块踏板）
  }

  /** 把某条课程的踏板环换成"连跳高亮"配色 / 还原 */
  function paintCourse(courseId, hot) {
    if (!courseId) return;
    for (const p of platforms) {
      if (p.courseId !== courseId) continue;
      p.ring.material.color.setHex(hot ? 0xf2e9ff : p.baseColor);
    }
  }
  function resetCombo() {
    if (hotCourseId) paintCourse(hotCourseId, false);
    combo = 0;
    lastDeckIdx = -1;
    hotCourseId = null;
  }

  /** 每帧手感推进：踩中新踏板 → 连跳 +1；落回岛面/桥面 → 计时后断连 */
  function updateFeel(dt, pos, onGround) {
    if (!pos || !onGround) return;      // 空中不改连跳（也不重置，跳过去才续得上）
    const di = deckAt(pos.x, pos.z);
    if (di >= 0) {
      deckGrace = 0.28;
      if (di !== lastDeckIdx) {
        combo += 1;
        if (combo > bestCombo) bestCombo = combo;
        lastDeckIdx = di;
        const pf = platforms[di];
        // 站上踏板 = 更新最近落脚点（坠落回这里）
        markDeckRespawn(pf);
        // 踩到该课程最后一块 → 通关（持久化 + 开下一段通路）
        if (pf.idx === lastDeckIdxByCourse[pf.courseId]) completeCourse(pf.courseId);
        const cid = pf.courseId;
        sfxPlay('combo', { comboIndex: combo });   // 连跳：按 combo 序号走五声音阶（中断不播）
        if (combo >= cfg.comboThreshold && hotCourseId !== cid) {
          hotCourseId = cid;
          paintCourse(cid, true);
          showTip('连跳 ×' + combo + '！' + pf.courseId.replace('course_', '') + ' 课程亮起');
        } else if (hotCourseId === cid) {
          showTip('连跳 ×' + combo);
        }
      }
      return;
    }
    // 站在非踏板地面上：给 0.28s 缓冲（落地瞬间/擦边不算断），之后断连
    if (deckGrace > 0) { deckGrace -= dt; return; }
    if (combo > 0) resetCombo();
  }

  // ---------- 每帧 ----------
  let t = 0;
  function update(dt, playerPos, onGround) {
    t += dt;
    // 闸门过渡动画（模块自带时钟兜底，不调也能动；调了过渡更顺）
    if (airwall && typeof airwall.update === 'function') {
      try { airwall.update(dt); } catch (_) { /* 忽略 */ }
    }
    for (const p of portals) {
      if (p.cooldown > 0) p.cooldown -= dt;
      p.mesh.rotation.z += dt * (p.unlocked ? 0.8 : 0.25);
      const pulse = p.unlocked ? 1.05 + Math.sin(t * 3) * 0.25 : 0.3;
      p.mesh.material.emissiveIntensity = pulse;
    }
    for (const ring of saveRings) {
      ring.material.opacity = 0.4 + Math.sin(t * 2) * 0.18;
    }
    for (const halo of saveHalos) {
      halo.rotation.y += dt * 1.1;
      halo.material.opacity = 0.5 + Math.sin(t * 1.9 + halo.position.z) * 0.2;
    }
    for (const beam of beacons) {
      beam.rotation.y += dt * 0.6;
      beam.material.opacity = 0.10 + (Math.sin(t * 2.2) * 0.5 + 0.5) * 0.14;
    }
    for (const pf of platforms) {
      if (hotCourseId && pf.courseId === hotCourseId) {
        pf.ring.material.opacity = 0.8 + Math.sin(t * 6 + pf.x) * 0.2;
        continue;
      }
      pf.ring.material.opacity = 0.5 + Math.sin(t * 2.6 + pf.x) * 0.2;
    }
    // 手感（在提前 return 之前推进：空中也要保持连跳状态）
    updateFeel(dt, playerPos, onGround);
    if (!playerPos || !onGround) return;
    // 踩到存档点 / 检查点 → 更新复活目标
    for (const sp of savePoints) {
      const d = Math.hypot(playerPos.x - sp.x, playerPos.z - sp.z);
      if (d <= sp.r && Math.abs(playerPos.y - sp.y) < 0.9 && sp.id !== lastSaveId) {
        lastSaveId = sp.id;
        respawn.set(sp.x, sp.y + 0.05, sp.z);
        persistRespawnNow();   // 存档点落盘（刷新后仍回这里）
        sfxPlay('checkpoint');
        showTip('存档点已记录：' + sp.label);
        break;
      }
    }
  }

  /**
   * 内联空气墙：站在岛面上时，阻止走出岛缘（桥/跑酷走廊方向放行，踩踏板时让行）。
   * 这是历史行为，airwall.js 缺失时原样使用。
   */
  function constrainInline(pos, onGround, onDeck) {
    if (!cfg.airWall || !onGround || onDeck) return false;
    let island = null;
    for (const isl of islands) {
      if (Math.abs(pos.y - isl.pos[1]) > 0.4) continue;
      const d = Math.hypot(pos.x - isl.pos[0], pos.z - isl.pos[2]);
      if (d <= isl.radius + 0.7) { island = isl; break; }
    }
    if (!island) return false;
    const cx = island.pos[0];
    const cz = island.pos[2];
    const R = island.radius * 0.97;
    const dx = pos.x - cx;
    const dz = pos.z - cz;
    const d = Math.hypot(dx, dz);
    if (d <= R || d < 1e-4) return false;
    // 走廊方向：通关才放行；闸门封着的走廊不放行（模块缺失时闸门由这里等价执行）
    const cosLimit = Math.cos(cfg.corridorHalfAngle);
    for (const dir of (corridors[island.id] || [])) {
      if ((dx * dir.x + dz * dir.z) / d <= cosLimit) continue;
      if (gateClosed(island.id, dir.id)) { gateHint(inlineBlockedInfo(island.id, dir.id)); continue; }
      return false;
    }
    // 推回岛缘
    pos.x = cx + dx / d * R;
    pos.z = cz + dz / d * R;
    return true;
  }

  /** 内联路径的"被谁挡住"信息（字段与 airwall.js 的 gateBlockedInfo 对齐） */
  function inlineBlockedInfo(islandId, targetId) {
    const def = GATE_DEFS.find((g) => g.islandId === islandId && String(g.corridorDir) === String(targetId));
    if (!def) return null;
    return { gateId: def.id, requires: def.requires, state: 'closed', progress: 0 };
  }

  /**
   * 空气墙入口。
   * - airwall.js 存在 → 交给模块（沿墙滑行/每岛走廊配置/垂直容忍带都由它做，
   *   onGround / onDeck 原样透传，让行语义仍在模块里）；
   * - 模块缺失或模块抛错 → 走内联逻辑（与历史行为逐字一致）。
   * @returns {boolean} 是否被拦截（已就地修改 pos）
   */
  /**
   * 闸门「岛缘封锁」——由本文件自己执行，**不依赖 airwall 的垂直带**。
   * 为什么必须自己来（实测，不是推理）：桥面走到闸门半径处已经比岛面高 1.1~1.3m
   *   （home→low 外缘 1.30m / low→mid 1.18m / west→high 1.19m），
   * 而 airwall 默认垂直带只有 0.9 → 走到那个位置就"认不出岛"、闸门完全不触发：
   *   未通关时按住 W 150 帧，玩家一路走到距 home 心 10.38m 直接上了桥。
   * 这里只在「地面 + 封着的闸门走廊方向 + 岛缘外 0.7m 内」动手，
   * 不碰空中（跳跃/下落的腾空轨迹交给 airwall），也不碰踏板（onDeck 让行）。
   */
  function enforceGatedRim(pos, onGround, onDeck) {
    if (!onGround || onDeck) return false;
    for (const isl of islands) {
      const dx = pos.x - isl.pos[0];
      const dz = pos.z - isl.pos[2];
      const d = Math.hypot(dx, dz);
      if (d < 1e-4) continue;
      const R = isl.radius * 0.97;
      if (d <= R || d > isl.radius + 0.7) continue;
      // 高度窗口：桥在这一带的抬升最多约 1.3m，给到 2.5m 足够，又不会把空中的人拍回来
      if (pos.y - isl.pos[1] > 2.5) continue;
      const cosLimit = Math.cos(cfg.corridorHalfAngle);
      for (const dir of (corridors[isl.id] || [])) {
        if (!gateClosed(isl.id, dir.id)) continue;          // 这道门开着 → 不管
        if ((dx * dir.x + dz * dir.z) / d <= cosLimit) continue;  // 不在走廊方向 → 交给 airwall
        pos.x = isl.pos[0] + dx / d * R;
        pos.z = isl.pos[2] + dz / d * R;
        gateHint(inlineBlockedInfo(isl.id, dir.id));
        return true;
      }
    }
    return false;
  }

  function constrain(pos, onGround, onDeck) {
    if (!cfg.airWall) return false;
    let moved = false;
    if (airwall && typeof airwall.constrain === 'function') {
      try {
        const r = airwall.constrain(pos, onGround, onDeck);
        if (r && typeof r === 'object') {
          lastWall = r.wall || null;
          if (r.blockedBy) gateHint(r.blockedBy);   // 闸门挡住 → 人话提示（整合步也可读 state）
          moved = !!r.moved;
        } else {
          moved = !!r;
        }
      } catch (e) {
        // 模块异常绝不能卡住物理：本次回退内联
        airwallInitError = String((e && e.message) || e);
        moved = constrainInline(pos, onGround, onDeck);
      }
    } else {
      moved = constrainInline(pos, onGround, onDeck);
    }
    // airwall 的垂直带盖不住"桥面在闸门口已经抬高"的情况 → 这里补一道岛缘封锁
    if (!moved && enforceGatedRim(pos, onGround, onDeck)) return true;
    return moved;
  }

  /**
   * 叠加地面：跑酷踏板顶面高度（含"预落地"边缘宽容 edgeGrace，
   * 让玩家踩在踏板视觉边缘外一点点也能站住，避免"脚下明明有踏板却掉下去"）。
   */
  function groundYAt(x, z) {
    if (!cfg.courses) return null;
    let best = null;
    const grace = cfg.edgeGrace || 0;
    for (const p of platforms) {
      const dx = x - p.x;
      const dz = z - p.z;
      const rr = p.r + grace;
      if (dx * dx + dz * dz <= rr * rr) {
        if (best === null || p.y > best) best = p.y;
      }
    }
    return best;
  }

  // ---------- 复活点持久化（刷新后仍回最近存档点） ----------
  // 产品裁决（2026-11-17）：必须持久化——不然存档点只是"会话级"的，
  // 玩家在 12 块踏板的极限课程跳到第 8 块、刷新一次就得从出生岛重走，
  // 而跑酷现在是唯一通路，那是最典型的挫败设计。
  // 但"持久化的点可能落在刷新后不可达的位置"是真风险 → 读取时**必须校验**，失败静默回落出生岛。
  const homeIsland = byId.home || islands[0] || null;
  const homePoint = homeIsland
    ? { x: homeIsland.pos[0], y: homeIsland.pos[1], z: homeIsland.pos[2] }
    : { x: 0, y: 0, z: 2.2 };

  /** 已知的存档点 id 集合：岛屿存档点 / 课程检查点 / 踏板落脚点 / 传送门落点 */
  const KNOWN_SAVE_IDS = new Set();
  for (const isl of islands) KNOWN_SAVE_IDS.add('save_' + isl.id);
  for (const p of platforms) {
    if (p.saveId) KNOWN_SAVE_IDS.add(p.saveId);
    KNOWN_SAVE_IDS.add('deck:' + p.courseId + ':' + p.idx);
  }
  for (const p of portals) KNOWN_SAVE_IDS.add('save_' + p.id);

  let respawnRestored = false;

  /**
   * 校验持久化的复活点。任一不合法 → 返回 null（调用方静默回落出生岛，不报错、不卡住）。
   * 规则（来自 lead 裁决）：
   *   ① saveId 必须在已知集合里（不存在/被改坏就拒绝）
   *   ② 坐标在世界合理范围内：最近岛心水平距离 < 45m、-5 <= y <= 35
   */
  function validateRespawnRecord(rec) {
    if (!rec || typeof rec !== 'object') return null;
    const x = Number(rec.x);
    const y = Number(rec.y);
    const z = Number(rec.z);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null;
    if (y < -5 || y > 35) return null;
    const sid = rec.saveId === undefined || rec.saveId === null ? null : String(rec.saveId);
    if (!sid || !KNOWN_SAVE_IDS.has(sid)) return null;
    let near = Infinity;
    for (const isl of islands) near = Math.min(near, Math.hypot(x - isl.pos[0], z - isl.pos[2]));
    if (!(near < 45)) return null;
    return { x, y, z, saveId: sid };
  }

  function readPersistedRespawn() {
    try {
      if (saveStore && typeof SAVE_MODULE.readRespawn === 'function') return SAVE_MODULE.readRespawn(saveStore);
      const raw = localStorage.getItem(RESPAWN_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (_) {
      return null;   // 坏 JSON / 存储不可用 → 当作没有存档
    }
  }

  function writePersistedRespawn() {
    const point = { x: respawn.x, y: respawn.y, z: respawn.z };
    try {
      if (saveStore && typeof SAVE_MODULE.writeRespawn === 'function') {
        const r = SAVE_MODULE.writeRespawn(saveStore, point, lastSaveId);
        return !!(r && r.ok);
      }
      localStorage.setItem(RESPAWN_KEY, JSON.stringify({
        x: point.x, y: point.y, z: point.z, saveId: lastSaveId, savedAt: Date.now(),
      }));
      return true;
    } catch (_) {
      return false;
    }
  }

  function clearPersistedRespawn() {
    try {
      if (saveStore && typeof saveStore.set === 'function') saveStore.set(RESPAWN_KEY, null);
    } catch (_) { /* 忽略 */ }
    try { localStorage.removeItem(RESPAWN_KEY); } catch (_) { /* 忽略 */ }
  }

  /** 供 save.js 的 applyRespawnTo(store, parkour) 调用的钩子：校验后灌回来 */
  function restoreRespawn(rec) {
    const v = validateRespawnRecord(rec);
    if (!v) return null;
    respawn.set(v.x, v.y, v.z);
    lastSaveId = v.saveId;
    return { ...v };
  }

  /** 立即把当前复活点落盘（踩到踏板/存档点/传送后调用） */
  function persistRespawnNow() { return writePersistedRespawn(); }

  // 启动时恢复：**先读盘恢复，再允许任何写入**（dev-npc 提醒的顺序问题：
  // 反了会被内存里的出生岛覆盖掉存档点。本文件写入只发生在"踩点/传送"这些状态变化时，
  // 初始化期间一次都不写，所以顺序天然正确。）
  const _bootRecord = readPersistedRespawn();
  const _bootValidated = validateRespawnRecord(_bootRecord);
  respawnRestored = !!_bootValidated;
  let respawnBootReason = 'no-save';       // 首次进入（盘上根本没有记录）
  if (_bootRecord) respawnBootReason = _bootValidated ? 'applied' : 'invalid-save';
  else if (respawnStorage === 'none') respawnBootReason = 'storage-missing';
  if (respawnRestored) {
    respawn.set(_bootValidated.x, _bootValidated.y, _bootValidated.z);
    lastSaveId = _bootValidated.saveId;
  } else {
    respawn.set(homePoint.x, homePoint.y, homePoint.z);
    lastSaveId = 'save_home';
  }

  function respawnPoint() {
    // 复活即断连：新一次尝试重新数
    resetCombo();
    deckGrace = 0.9;
    return respawn.clone();
  }

  /** 靠近传送门按 F：未解锁 → 弹谜题；已解锁 → 传送到对侧 */
  function tryUsePortal(playerPos) {
    if (!cfg.portals) return false;
    let near = null;
    let bestD = Infinity;
    for (const p of portals) {
      if (p.cooldown > 0) continue;
      const d = Math.hypot(playerPos.x - p.pos.x, playerPos.z - p.pos.z);
      if (d < 2.0 && d < bestD) { bestD = d; near = p; }
    }
    if (!near) return false;
    if (!near.unlocked) { openPuzzle(); return true; }
    const target = near.link;
    if (target) {
      respawn.set(target.pos.x, target.pos.y, target.pos.z);
      lastSaveId = 'save_' + target.id;
      target.cooldown = 2.5;
      persistRespawnNow();
      sfxPlay('portal_use');
      showTip('传送：' + near.label + ' → ' + target.label);
      return { teleport: target.pos.clone() };
    }
    return true;
  }

  function setConfig(patch) { Object.assign(cfg, patch || {}); return { ...cfg }; }

  /** 可达性汇总（不可达必须为 0；临界只是余量薄，仍可过） */
  function reachSummary() {
    const tables = courseReach;
    const rows = [];
    for (const cid of Object.keys(tables)) for (const row of tables[cid]) rows.push(row);
    const unreachable = rows.filter((r) => r.verdict === '不可达');
    const critical = rows.filter((r) => r.verdict === '临界');
    const ph = physicsParams();
    return {
      model: {
        gravity: ph.g,
        jumpSpeed: ph.v0,
        walkSpeed: ph.walk,
        sprintSpeed: ph.sprint,
        maxRise: r3(ph.maxRise),
        apexTime: r3(ph.apexTime),
        maxSpanWalk: r3(ph.walk * airTimeTo(0)),
        maxSpanSprint: r3(ph.sprint * airTimeTo(0)),
        note: '可用跨度 = 水平速度×滞空时间 + 起跳圈0.8r + 落点圈0.8r（岛屿取0.97R）',
      },
      total: rows.length,
      ok: rows.length - unreachable.length - critical.length,
      critical: critical.length,
      unreachable: unreachable.length,
      unreachableList: unreachable,
      criticalList: critical,
      tables,
    };
  }

  function state() {
    return {
      config: { ...cfg },
      respawn: { x: +respawn.x.toFixed(2), y: +respawn.y.toFixed(2), z: +respawn.z.toFixed(2) },
      /** 复活点持久化状态（QA / 整合步可读） */
      respawnPersist: {
        storage: respawnStorage,          // 'save.js' | 'localStorage' | 'none'
        key: RESPAWN_KEY,
        /** 盘上到底有没有记录（find=false 表示首次进入，不是"有档没读到"） */
        found: !!_bootRecord,
        /** 本次启动是否真的应用了存档点 */
        restored: respawnRestored,
        /** 'applied' | 'no-save'（首次无档）| 'invalid-save'（有档但校验没过）| 'storage-missing' */
        reason: respawnBootReason,
        lastSaveId,
        saveIdKnown: lastSaveId ? KNOWN_SAVE_IDS.has(String(lastSaveId)) : false,
      },
      lastSaveId,
      savePoints: savePoints.length,
      checkpoints: checkpointCount,
      platforms: platforms.length,
      courses: COURSE_DEFS.map((c) => c.id),
      courseInfo: courseMetaList,
      platformsData: platforms.map((p) => ({
        course: p.courseId, idx: p.idx,
        x: r3(p.x), y: r3(p.y), z: r3(p.z), r: p.r, checkpoint: p.checkpoint,
      })),
      reach: reachSummary(),
      feel: {
        combo, best: bestCombo, threshold: cfg.comboThreshold,
        edgeGrace: cfg.edgeGrace, hot: !!hotCourseId, hotCourse: hotCourseId,
      },
      // ---- 唯一通路 / 闸门（task-15） ----
      completedCourses: { ...completedCourses },
      /** 课程进度持久化通道（统一档 parkour.courses + 旧键双写） */
      coursesPersist: {
        storage: respawnStorage,          // 'save.js' | 'localStorage'
        key: 'parkour.courses',
        legacyPrefix: COURSE_STORE_PREFIX,
      },
      puzzleSolved: puzzleFlag === true,
      /** 岛屿推进图：done=这段是否已完成；passable=物理上现在能不能过 */
      progression: PROGRESSION.map((s) => ({
        ...s,
        done: s.routeKind === 'course'
          ? completedCourses[s.route] === true
          : s.requires.every((r) => requirementMet(r)),
        passable: s.routeKind === 'course' ? true : s.requires.every((r) => requirementMet(r)),
        gated: s.routeKind === 'bridge',
      })),
      gates: GATE_DEFS.map((g) => {
        const reqOk = requirementMet(g.requires);
        const rec = (airwall && typeof airwall.gatesState === 'function')
          ? (airwall.gatesState() || []).find((x) => x.id === g.id) : null;
        return {
          id: g.id, islandId: g.islandId, to: g.corridorDir,
          requires: g.requires, label: g.label,
          // closed = 权威语义（条件没满足就是封着）；模块在时会额外带过渡进度，
          // 过渡期间 passable=false，但 closed 不会被"还没涨满的 t"误报成封着。
          closed: !reqOk,
          satisfied: reqOk,
          moduleState: rec ? rec.state : null,
          passable: rec ? rec.state === 'open' : reqOk,
          progress: rec ? rec.progress : (reqOk ? 1 : 0),
        };
      }),
      gatesEnforcedBy: airwall ? 'airwall.js' : 'inline',
      gateBlockedTotal,
      airwall: {
        source: airwall ? 'module' : 'inline',
        moduleFound: !!(airwallModule || AIRWALL_MODULE),
        injected: !!airwallModule,
        error: airwallInitError,
        lastWall,
        /** 最近一次被闸门挡住的信息 {gateId, requires, state, progress}（整合步据此弹提示） */
        lastBlockedBy,
        internal: (airwall && typeof airwall.state === 'function') ? airwall.state() : null,
      },
      portals: portals.map((p) => ({ id: p.id, label: p.label, unlocked: p.unlocked })),
      puzzleOpen,
      puzzleSequence: PUZZLE_SEQUENCE.slice(),
      clues: { ...clues },
      clueCount: clueCount(),
    };
  }

  function dispose() {
    closePuzzle();
    scene.remove(group);
    group.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) o.material.dispose();
    });
    if (airwall && typeof airwall.dispose === 'function') {
      try { airwall.dispose(); } catch (_) { /* 忽略 */ }
    }
  }

  return {
    group, cfg, update, constrain, groundYAt, respawnPoint, tryUsePortal,
    setTip, setConfig, openPuzzle, unlockPortals, state, dispose,
    seeStele, clueCount, setClues,
    // 跑酷深化新增（只增不改，index.js 无需改动）
    reachReport: reachSummary,
    courseMeta: () => courseMetaList.map((c) => ({ ...c })),
    deckAt,
    // ---- 唯一通路 / 闸门（task-15）----
    /** 课程通关状态（读 localStorage 持久化的结果） */
    coursesDone: () => ({ ...completedCourses }),
    /** 手动标记通关（诊断/QA 用；正常由"踩到末块"触发） */
    completeCourse,
    /** 条件变化后重算闸门（通关 / 解密成功时各调一次；接线说明：1 行） */
    refreshGates: refreshGateState,
    // ---- 复活点持久化（task-24） ----
    /** 把持久化的复活点灌回来（save.js 的 applyRespawnTo 会优先找这个钩子）；非法记录返回 null */
    restoreRespawn,
    /** 立即把当前复活点落盘 */
    persistRespawn: persistRespawnNow,
    /** 当前持久化的复活点原样（便于 QA/整合步对账） */
    persistedRespawn: () => readPersistedRespawn(),
    /** 清掉复活点存档（回出生岛） */
    clearRespawnSave: () => { clearPersistedRespawn(); respawn.set(homePoint.x, homePoint.y, homePoint.z); lastSaveId = 'save_home'; respawnRestored = false; },
    /** 某条走廊现在是否被封（island → 目标岛） */
    gateClosed,
    /** 重置全部通关进度（诊断/QA 用）；**连复活点存档一起清**，回出生岛 */
    resetProgress: () => {
      for (const k of Object.keys(completedCourses)) delete completedCourses[k];
      for (const def of COURSE_DEFS) {
        try { localStorage.removeItem(COURSE_STORE_PREFIX + def.id); } catch (_) { /* 忽略 */ }
      }
      // 统一档里那一份也要清（否则刷新后又被读回来）
      try {
        if (saveStore && typeof saveStore.set === 'function') saveStore.set(COURSE_STORE_KEY, {});
      } catch (_) { /* 忽略 */ }
      clearPersistedRespawn();
      respawn.set(homePoint.x, homePoint.y, homePoint.z);
      lastSaveId = 'save_home';
      respawnRestored = false;
      refreshGateState();
      return { ...completedCourses };
    },
  };
}
