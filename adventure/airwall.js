/**
 * ============================================================
 * 冒险模式 —— 空气墙独立模块（airwall.js）
 * ============================================================
 * 把原来内联在 parkour.js `constrain()` 里的"岛内防误坠"升级成
 * 独立、可配置、可单测、可可视化的模块。
 *
 * 解决的 5 个旧问题（对照 parkour.js 旧实现）：
 *   1. 全局 CORRIDOR_HALF_ANGLE = 0.34 一刀切
 *      → 现在每个走廊（桥）半角按**桥宽**推导 atan2(width/2 + pad, R)，
 *        并支持 cfg / 每岛 / 每桥 三级覆盖。窄桥不再夹掉桥口，宽桥不再留缝。
 *   2. 斜撞墙被钉在原地
 *      → 位移分解成「外向法向 + 切向」，只吃掉法向分量，切向沿墙滑行，
 *        最后把结果贴到半径 R 的圆上（径向只允许贴墙、不允许穿墙）。
 *   3. Math.abs(y - isl.y) > 0.4 硬阈值 → 跳到岛缘上空"墙忽然消失"
 *      → 改成垂直容忍带 verticalBand（默认 ±0.9），且**不再因为 !onGround
 *        就整帧放行**；同时 y 永远不会被本模块改动（不拦跳跃）。
 *   4. onDeck 整体让行 → 踏板与岛缘之间的空隙没有保护
 *      → onDeck 仍让行（跑酷不能被挡），但"走廊扇形内在陆地上、脚下既没有
 *        桥带也没有踏板覆盖"的空中/空隙位置会被拦住（gapGuard）。
 *   5. 没有可视化
 *      → debugVisible(true) 生成 THREE 线框：每岛空气墙环 + 走廊开口扇形
 *        + 桥带边线，可随时开关。
 *
 * 设计约束：
 *   - 纯逻辑 + THREE 可视化，**不依赖 scene/渲染**，Node 里可直接 import 测试。
 *   - 不改任何既有文件；parkour.js 的接线见文件末尾注释。
 *   - 所有数值进 state()，便于诊断。
 *
 * 用法：
 *   const airwall = createAirWall({ world, cfg: { verticalBand: 0.9 } });
 *   // 每帧位移后、落地判定前：
 *   const r = airwall.constrain(player.pos, player.onGround, onParkourDeck);
 *   // r = { moved: boolean, wall?: { islandId, dir, mode } }
 */

import * as THREE from '../vendor/three.module.js';

/**
 * 默认桥表。必须与 world.js 的 BRIDGES 一致（world.js 没有导出它，
 * 所以这里镜像一份；world.js 改布局时把 cfg.bridges 传进来即可覆盖）。
 * from/to 用岛 id，宽度单位米。
 */
export const DEFAULT_BRIDGES = [
  { from: 'home', to: 'low', width: 2.0 },
  { from: 'low', to: 'mid', width: 1.9 },
  { from: 'mid', to: 'west', width: 1.5 },
  { from: 'mid', to: 'east', width: 1.5 },
  { from: 'west', to: 'high', width: 1.5 },
  { from: 'east', to: 'high', width: 1.5 },
  { from: 'high', to: 'tower', width: 1.7 },
];

/** 默认配置（全部可被 cfg 覆盖；null 表示"按桥宽/推导值"）*/
export const AIRWALL_DEFAULTS = {
  enabled: true,
  /** 空气墙半径系数：R = island.radius * edgeFactor。0.97 与旧实现一致 */
  edgeFactor: 0.97,
  /** 岛归属判定：水平距离 <= radius + pickMargin 才认为"站在这座岛上" */
  pickMargin: 0.7,
  /** 垂直容忍带（米）：|y - isl.y| <= verticalBand 时空气墙生效（旧实现 0.4） */
  verticalBand: 0.9,
  /** 全局走廊半角（rad）。null → 按桥宽推导 */
  corridorHalfAngle: null,
  /** 全局走廊宽度（米）。null → 取桥宽 */
  corridorWidth: null,
  /** 推导半角时给桥宽加的余量（米），避免贴边被夹 */
  corridorPad: 0.25,
  /** 桥带判定余量（米）：桥宽一半以外的可站立容差 */
  bridgePad: 0.2,
  /** 走廊扇内"脚下无支撑"时是否拦截（踏板与岛缘空隙保护） */
  gapGuard: true,
  /** 踩在跑酷踏板上时整体让行（跑酷不能被空气墙挡） */
  deckWaives: true,
  /** 位移超过该值视为传送/重生，不做滑行分解，直接径向夹紧 */
  maxSlideStep: 2.5,
  /** 没有任何桥数据时，自动把最近邻岛当作走廊（防止整岛封闭） */
  autoCorridor: true,
  /** 自动走廊的最大距离（米） */
  autoCorridorDist: 30,
  /** 自动走廊的默认桥宽（米） */
  autoCorridorWidth: 1.8,
  /** 踏板覆盖（空隙保护用）：[{x,z,r}] 或 (pos) => boolean|{x,z,r}|null */
  decks: null,
  /** 每岛覆盖：{ 岛id: { enabled, edgeFactor, verticalBand, corridorHalfAngle, corridorWidth, corridorPad, bridgePad } } */
  islands: {},
  /** 桥表覆盖 */
  bridges: null,
  /** 调试可视化是否默认可见 */
  debug: false,

  // ---------- 闸门（task-16）：走廊可以"锁着"，满足条件才开 ----------
  /**
   * 闸门表：[{ id, islandId, corridorDir, requires, open, transition }]
   *   corridorDir：{to:'west'} | 'west' | {x,z} | [x,z]（都归一成某条走廊）
   *   requires：'puzzle:note3' | 'course:course_west' | ['...','...']（数组=全部满足）
   *   open：手写/手动开启（与 requires 取"或"）
   */
  gates: [],
  /** 闸门开启/关闭过渡时长（秒） */
  gateTransition: 0.6,
  /** 闸门能量栅是否可见（需要 scene） */
  gatesVisible: true,
  /**
   * 闸门优先级是否高于跑酷踏板。**默认 true**（闸门是权威的）。
   * 为什么默认 true：用户需求是「有的跑酷要解密才能打开空气墙」——
   * 若踏板能架在闸门口绕过去，玩家就能跳过解密直接上跑酷线，需求落空。
   * 设为 false 可退回"onDeck 整体让行"的旧手感（仅供调试/回滚）。
   */
  gateBeatsDeck: true,
  /** 时钟注入（毫秒），便于确定性测试；null → performance.now / Date.now */
  clock: null,
};

const EPS = 1e-9;

/** 取有限数字，否则用 fallback（null/undefined/'' 不算 0） */
function num(v, fallback) {
  if (v === null || v === undefined || v === '') return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

/** 把 world.islands 归一成 { id, x, y, z, radius } */
function readIslands(world) {
  const list = (world && world.islands) || [];
  const out = [];
  for (let i = 0; i < list.length; i++) {
    const isl = list[i] || {};
    const p = isl.pos || [isl.x, isl.y, isl.z];
    const x = num(p && p[0], 0);
    const y = num(p && p[1], 0);
    const z = num(p && p[2], 0);
    const radius = num(isl.radius, 1);
    out.push({ id: String(isl.id !== undefined ? isl.id : i), x, y, z, radius, index: i });
  }
  return out;
}

/**
 * 归一桥表：from/to 允许是岛 id 或 world.islands 下标。
 * 返回 [{ from, to, width, halfAngle }]，已解析成 id。
 */
function resolveBridges(rawBridges, rawIslands, config) {
  const src = Array.isArray(rawBridges) && rawBridges.length ? rawBridges : DEFAULT_BRIDGES;
  const idOf = (v) => {
    if (typeof v === 'number' && rawIslands[v]) return rawIslands[v].id;
    return v === null || v === undefined ? null : String(v);
  };
  const out = [];
  for (const br of src) {
    if (!br) continue;
    const from = idOf(br.from);
    const to = idOf(br.to);
    if (!from || !to || from === to) continue;
    out.push({
      from,
      to,
      width: num(br.width, config.autoCorridorWidth),
      halfAngle: num(br.halfAngle, null),
    });
  }
  return out;
}

/** 在 A 岛记录一条通往 B 岛的走廊 */
function pushCorridor(recA, recB, width, explicitHalfAngle, config) {
  const dx = recB.x - recA.x;
  const dz = recB.z - recA.z;
  const len = Math.hypot(dx, dz);
  if (!(len > EPS)) return;
  const per = (config.islands && config.islands[recA.id]) || {};

  const w = num(per.corridorWidth, num(config.corridorWidth, width));
  const pad = num(per.corridorPad, num(config.corridorPad, AIRWALL_DEFAULTS.corridorPad));
  // 半角优先序：每岛覆盖 > 全局覆盖 > 桥自己的 halfAngle > 按桥宽推导
  const derived = Math.atan2(w / 2 + pad, Math.max(recA.R, EPS));
  const halfAngle = num(
    per.corridorHalfAngle,
    num(config.corridorHalfAngle, num(explicitHalfAngle, derived)),
  );
  const bridgePad = num(per.bridgePad, num(config.bridgePad, AIRWALL_DEFAULTS.bridgePad));
  recA.corridors.push({
    targetId: recB.id,
    dir: { x: dx / len, z: dz / len },
    halfAngle,
    width: w,
    /** 桥带半宽：地面上"脚下确实有桥"的横向容差 */
    bandHalf: w / 2 + bridgePad,
    /** 该走廊是否来自自动推导（没有真实桥数据） */
    auto: false,
  });
}

/**
 * 创建空气墙模块。
 * @param {object} opts
 * @param {object} opts.world  buildWorld() 的返回值（至少要有 islands）
 * @param {object} [opts.cfg]  配置覆盖，见 AIRWALL_DEFAULTS
 * @param {object} [opts.scene] THREE.Scene（只给可视化用，可缺省）
 */
export function createAirWall({ world, cfg = {}, scene = null, resolveRequirement = null } = {}) {
  // 键名别名兼容：parkour.js 接线时用的是 radiusFactor / verticalTolerance，
  // 这里做一次映射，避免"配置传了却被静默忽略"（值相同也照样映射，便于以后调参）。
  const cfgIn = { ...(cfg || {}) };
  if (cfgIn.radiusFactor !== undefined && cfgIn.edgeFactor === undefined) cfgIn.edgeFactor = cfgIn.radiusFactor;
  if (cfgIn.verticalTolerance !== undefined && cfgIn.verticalBand === undefined) cfgIn.verticalBand = cfgIn.verticalTolerance;

  const config = { ...AIRWALL_DEFAULTS, ...cfgIn };
  config.islands = { ...(AIRWALL_DEFAULTS.islands || {}), ...(cfgIn.islands || {}) };

  // ---------- 解析世界（先全部解析完，再定义用到它们的函数；TDZ 安全） ----------
  const rawIslands = readIslands(world);
  const rawBridges = resolveBridges(config.bridges, rawIslands, config);
  let islands = [];
  let bridges = [];
  let debugGroup = null;
  let lastPos = null;

  // ---------- 闸门状态（必须在 rebuild() 之前初始化：rebuild 会调 rebuildGates） ----------
  let gates = [];
  let gateGroup = null;
  let lastTickMs = null;
  /** 能量栅配色：青蓝=封闭待机，警示橙=正在开启（过渡中） */
  const GATE_COLORS = { closed: 0x6fe8ff, opening: 0xff922b };
  const GATE_GRID_H = 2.2;      // 栅栏高度（米）

  const stats = {
    calls: 0,
    blocked: 0,
    frameBlocked: 0,
    blockedByGate: 0,
    releasedCorridor: 0,
    releasedDeck: 0,
    releasedAir: 0,
    lastBlocked: null,
  };

  /** 按当前 config 重建 per-island 记录与走廊 */
  function rebuild() {
    islands = [];
    for (const raw of rawIslands) {
      const per = (config.islands && config.islands[raw.id]) || {};
      const edgeFactor = num(per.edgeFactor, num(config.edgeFactor, AIRWALL_DEFAULTS.edgeFactor));
      islands.push({
        id: raw.id,
        x: raw.x,
        y: raw.y,
        z: raw.z,
        radius: raw.radius,
        R: raw.radius * edgeFactor,
        edgeFactor,
        verticalBand: num(per.verticalBand, num(config.verticalBand, AIRWALL_DEFAULTS.verticalBand)),
        pickMargin: num(per.pickMargin, num(config.pickMargin, AIRWALL_DEFAULTS.pickMargin)),
        enabled: per.enabled !== false,
        corridors: [],
      });
    }
    const byId = new Map(islands.map((r) => [r.id, r]));
    bridges = [];
    for (const br of rawBridges) {
      const a = byId.get(br.from);
      const b = byId.get(br.to);
      if (!a || !b) continue;
      bridges.push(br);
      pushCorridor(a, b, br.width, br.halfAngle, config);
      pushCorridor(b, a, br.width, br.halfAngle, config);
    }
    // 兜底：某座岛一条走廊都没有（桥表 id 对不上）→ 连最近邻，避免整岛变铁笼
    if (config.autoCorridor) {
      for (const rec of islands) {
        if (rec.corridors.length) continue;
        let best = null;
        let bestD = Infinity;
        for (const other of islands) {
          if (other === rec) continue;
          const d = Math.hypot(other.x - rec.x, other.z - rec.z);
          if (d < bestD) { bestD = d; best = other; }
        }
        if (best && bestD <= config.autoCorridorDist) {
          pushCorridor(rec, best, config.autoCorridorWidth, null, config);
          rec.corridors[rec.corridors.length - 1].auto = true;
        }
      }
      // 自动走廊是单向补的，反向也补上（只补仍为空的）
      for (const rec of islands) {
        if (rec.corridors.length) continue;
        for (const other of islands) {
          if (other === rec) continue;
          const back = other.corridors.find((c) => c.targetId === rec.id && c.auto);
          if (back) {
            pushCorridor(rec, other, back.width, null, config);
            rec.corridors[rec.corridors.length - 1].auto = true;
            break;
          }
        }
      }
    }
    rebuildGates();
  }
  rebuild();
  // 初始就把能量栅挂上（有 scene 时），这样不需要额外接线
  if (scene && config.gatesVisible !== false && gates.length) {
    try { ensureGateGroup(scene); } catch (_) { /* 可视化失败不影响逻辑 */ }
  }

  // ---------- 查询辅助 ----------

  /** 找到"当前点属于哪座岛"：垂直带内 + 水平在 radius+pickMargin 内，取垂直最近的 */
  function pickIsland(pos) {
    let best = null;
    let bestDy = Infinity;
    for (const rec of islands) {
      if (!rec.enabled) continue;
      const dy = Math.abs(pos.y - rec.y);
      if (dy > rec.verticalBand) continue;
      const d = Math.hypot(pos.x - rec.x, pos.z - rec.z);
      if (d > rec.radius + rec.pickMargin) continue;
      if (dy < bestDy) { bestDy = dy; best = rec; }
    }
    return best;
  }

  /** 方向 dir 是否落在某条走廊扇内；返回角度最小的那条 */
  function pickCorridor(rec, dir) {
    let best = null;
    let bestAng = Infinity;
    for (const cor of rec.corridors) {
      const cosA = dir.x * cor.dir.x + dir.z * cor.dir.z;
      const ang = Math.acos(Math.max(-1, Math.min(1, cosA)));
      if (ang <= cor.halfAngle && ang < bestAng) { bestAng = ang; best = cor; }
    }
    return best ? { cor: best, angle: bestAng } : null;
  }

  /** 该点是否落在某条走廊的"桥带"上（沿桥轴向，横向在半宽内） */
  function overBridgeBand(rec, cor, pos) {
    const dx = pos.x - rec.x;
    const dz = pos.z - rec.z;
    const along = dx * cor.dir.x + dz * cor.dir.z;
    if (along <= 0) return false;            // 背向邻岛，不算桥带
    const perp = Math.abs(dx * cor.dir.z - dz * cor.dir.x);
    return perp <= cor.bandHalf;
  }

  /** 该点是否落在某个跑酷踏板上（cfg.decks 可以是数组或函数） */
  function isOverDeck(pos) {
    const decks = config.decks;
    if (!decks) return false;
    if (typeof decks === 'function') {
      let r = null;
      try { r = decks(pos); } catch (_) { return false; }
      if (!r) return false;
      if (r === true) return true;
      if (typeof r === 'object') {
        const rr = num(r.r, 0);
        return Math.hypot(pos.x - num(r.x, 0), pos.z - num(r.z, 0)) <= rr + config.bridgePad;
      }
      return false;
    }
    if (!Array.isArray(decks)) return false;
    for (const d of decks) {
      if (!d) continue;
      const rr = num(d.r, 0) + config.bridgePad;
      const dx = pos.x - num(d.x, 0);
      const dz = pos.z - num(d.z, 0);
      if (dx * dx + dz * dz <= rr * rr) return true;
    }
    return false;
  }

  function remember(pos) { lastPos = { x: pos.x, y: pos.y, z: pos.z }; }

  // ============================================================
  // 闸门（task-16）：走廊可以"锁着"，满足条件才开
  // ============================================================
  // 设计底线：本模块**不读 localStorage、不认识任何课程/谜题名字**。
  // requires 里写的只是"命名空间字符串"，真值由外部注入的 resolveRequirement(name) 决定。
  //   resolveRequirement 来源优先级：createAirWall 参数 > cfg.resolveRequirement > cfg.requirements 表 > 恒 false
  // 恒 false 是刻意的安全默认：没人接线时，写了条件的门一律关着（宁可拦，不可放）。

  /** requires 归一成字符串数组 */
  function requireList(requires) {
    if (requires === null || requires === undefined || requires === '') return [];
    if (Array.isArray(requires)) {
      return requires
        .filter((r) => r !== null && r !== undefined && r !== '')
        .map((r) => String(r));
    }
    return [String(requires)];
  }

  /** 问"条件满没满足"——唯一的对外判定口 */
  function resolveRequirementFn(name) {
    const injected = resolveRequirement || config.resolveRequirement;
    if (typeof injected === 'function') {
      try { return injected(name) === true; } catch (_) { return false; }
    }
    const table = config.requirements;
    if (table && typeof table === 'object') return table[name] === true;
    return false;
  }

  /** 该门是否应该开（requires 全满足，或 open 手动开启）；没写 requires = 默认开 */
  function requirementSatisfied(gate) {
    if (gate.open === true) return true;
    if (!gate.requires.length) return true;
    for (const name of gate.requires) {
      if (!resolveRequirementFn(name)) return false;
    }
    return true;
  }

  /**
   * 把 corridorDir 归一成"该岛的某条走廊"。
   * 支持：{to:'west'} / 'west' / {x,z} / [x,z] / 省略（=该岛第一条走廊）
   */
  function pickCorridorSpec(rec, spec) {
    if (!rec || !rec.corridors.length) return null;
    if (spec === null || spec === undefined) return rec.corridors[0];
    if (typeof spec === 'string') return rec.corridors.find((c) => c.targetId === spec) || null;
    if (Array.isArray(spec) && spec.length >= 2) return pickCorridorSpec(rec, { x: spec[0], z: spec[1] });
    if (typeof spec === 'object') {
      if (spec.to !== undefined && spec.to !== null) {
        if (typeof spec.to === 'number' && islands[spec.to]) {
          const alt = rec.corridors.find((c) => c.targetId === islands[spec.to].id);
          if (alt) return alt;
        }
        return rec.corridors.find((c) => c.targetId === String(spec.to)) || null;
      }
      const vx = num(spec.x, null);
      const vz = num(spec.z, null);
      if (vx !== null && vz !== null && (vx || vz)) {
        const len = Math.hypot(vx, vz) || 1;
        let best = null;
        let bestDot = -Infinity;
        for (const c of rec.corridors) {
          const dot = (vx / len) * c.dir.x + (vz / len) * c.dir.z;
          if (dot > bestDot) { bestDot = dot; best = c; }
        }
        // 方向差太多（>60°）认为用户写错了走廊，不要乱挂
        if (best && bestDot >= 0.5) return best;
        return null;
      }
    }
    return null;
  }

  /** 按 config.gates 重建闸门（并把 gate 挂到对应走廊上） */
  function rebuildGates() {
    const prevById = new Map(gates.map((g) => [g.id, g]));
    gates = [];
    // 清掉旧引用，避免 config 改了以后残留
    for (const rec of islands) for (const cor of rec.corridors) cor.gate = null;
    const defs = Array.isArray(config.gates) ? config.gates : [];
    for (const def of defs) {
      if (!def) continue;
      const rec = islands.find((i) => i.id === String(def.islandId));
      if (!rec) continue;
      const spec = def.corridorDir !== undefined ? def.corridorDir : def.to;
      const cor = pickCorridorSpec(rec, spec);
      if (!cor) continue;
      const id = (def.id !== undefined && def.id !== null)
        ? String(def.id)
        : ('gate_' + rec.id + '_' + cor.targetId);
      const requires = requireList(def.requires);
      const old = prevById.get(id);
      const startOpen = def.open === true || requires.length === 0;
      gates.push({
        id,
        islandId: rec.id,
        corridor: cor,
        /** 归一后的条件名数组（全部满足才开） */
        requires,
        /** 原始 requires（原样回给上层做提示） */
        rawRequires: def.requires,
        transition: Math.max(0, num(def.transition, num(config.gateTransition, AIRWALL_DEFAULTS.gateTransition))),
        open: def.open === true,
        /** 开启进度 0~1：0=全封闭，1=全开 */
        t: old ? old.t : (startOpen ? 1 : 0),
        target: startOpen ? 1 : 0,
        satisfied: startOpen,
        mesh: null,
        material: null,
        blockedCount: 0,
      });
      cor.gate = gates[gates.length - 1];
    }
    return gates;
  }

  /** 时钟（可注入，便于确定性测试） */
  function nowMs() {
    const c = config.clock;
    if (typeof c === 'function') {
      const v = Number(c());
      return Number.isFinite(v) ? v : 0;
    }
    if (typeof performance !== 'undefined' && performance && typeof performance.now === 'function') {
      return performance.now();
    }
    return Date.now();
  }

  /**
   * 推进闸门过渡。
   * dtOverride 给了就用它（update(dt) 的确定性路径）；否则用注入时钟的差值。
   */
  function advanceTransitions(dtOverride) {
    let dt;
    if (dtOverride !== undefined && dtOverride !== null) {
      dt = Math.max(0, num(dtOverride, 0));
      lastTickMs = nowMs();
    } else {
      const t = nowMs();
      dt = lastTickMs === null ? 0 : Math.max(0, (t - lastTickMs) / 1000);
      lastTickMs = t;
    }
    for (const g of gates) {
      const sat = requirementSatisfied(g);
      g.satisfied = sat;
      g.target = sat ? 1 : 0;
      if (dt <= 0 || g.t === g.target) continue;
      const step = g.transition > 0 ? dt / g.transition : 1;
      if (g.t < g.target) g.t = Math.min(g.target, g.t + step);
      else g.t = Math.max(g.target, g.t - step);
    }
    return dt;
  }

  /** 是否已经可以通行：必须完全开（过渡中一律算封闭，杜绝"瞬间穿墙"） */
  function gatePassable(gate) { return gate.t >= 1 - 1e-6; }

  /** 闸门状态标签 */
  function gateStateLabel(gate) {
    if (gatePassable(gate)) return 'open';
    return gate.t <= 1e-6 ? 'closed' : 'opening';
  }

  /** 给上层的"被谁挡住"信息 */
  function gateBlockedInfo(gate) {
    return {
      gateId: gate.id,
      requires: gate.rawRequires !== undefined ? gate.rawRequires : gate.requires.slice(),
      state: gateStateLabel(gate),
      progress: +gate.t.toFixed(3),
    };
  }

  /** 闸门状态快照（纯数据） */
  function gatesState() {
    return gates.map((g) => ({
      id: g.id,
      islandId: g.islandId,
      to: g.corridor.targetId,
      requires: g.requires,
      satisfied: !!g.satisfied,
      open: gatePassable(g),
      state: gateStateLabel(g),
      t: +g.t.toFixed(3),
      transition: g.transition,
      blocked: g.blockedCount,
    }));
  }

  /** 每帧推进闸门过渡（也可只在 constrain 里自动推进） */
  function update(dt) {
    advanceTransitions(dt === undefined ? undefined : dt);
    refreshGateVisuals();
    return gatesState();
  }

  /** 手动开/关某扇门（开关都会走 transition 过渡） */
  function setGateOpen(id, open) {
    const key = String(id);
    const gate = gates.find((g) => g.id === key);
    if (!gate) return null;
    gate.open = open === true;
    if (Array.isArray(config.gates)) {
      const def = config.gates.find((d) => d && String(d.id) === key);
      if (def) def.open = gate.open;
    }
    advanceTransitions(0);
    refreshGateVisuals();
    return { id: key, open: gate.open, t: +gate.t.toFixed(3), state: gateStateLabel(gate) };
  }

  /** 条件变化后立刻重算一次（不开新过渡，只刷新 satisfied/target） */
  function refreshGates() {
    advanceTransitions(0);
    refreshGateVisuals();
    return gatesState();
  }

  function wallOf(rec, dir, mode) {
    const w = { islandId: rec.id, dir: { x: +dir.x.toFixed(4), z: +dir.z.toFixed(4) }, mode };
    stats.blocked++;
    stats.frameBlocked++;
    stats.lastBlocked = { ...w, at: { x: +_lastX.toFixed(3), y: +_lastY.toFixed(3), z: +_lastZ.toFixed(3) } };
    return w;
  }

  // wallOf 里记坐标用（避免每次新建对象；只做诊断）
  let _lastX = 0;
  let _lastY = 0;
  let _lastZ = 0;

  /**
   * 拦截：把越界位移分解为「外向法向 + 切向」，只吃掉外向法向分量，
   * 再把结果贴到半径 R 的圆上（贴墙、不穿墙）。
   * 位移异常大（传送/重生）或没有历史位置时退化为径向夹紧（与旧实现同式）。
   */
  function blockAt(pos, rec, dir, prev, mode) {
    const cx = rec.x;
    const cz = rec.z;
    const R = rec.R;

    // 接触法向：优先用"上一帧位置"的径向（真正的接触点），否则用候选方向
    let nx = dir.x;
    let nz = dir.z;
    if (prev) {
      const pdx = prev.x - cx;
      const pdz = prev.z - cz;
      const pd = Math.hypot(pdx, pdz);
      if (pd > EPS) { nx = pdx / pd; nz = pdz / pd; }
    }

    let outX;
    let outZ;
    let slid = false;

    if (prev) {
      const mx = pos.x - prev.x;
      const mz = pos.z - prev.z;
      const step = Math.hypot(mx, mz);
      if (step > EPS && step <= config.maxSlideStep) {
        const dn = mx * nx + mz * nz;              // 外向法向分量（>0 表示往墙外推）
        if (dn > 0) {
          // 只吃掉外向分量，保留切向
          const tx = mx - nx * dn;
          const tz = mz - nz * dn;
          let cdx = prev.x + tx - cx;
          let cdz = prev.z + tz - cz;
          const cd = Math.hypot(cdx, cdz);
          if (cd > EPS) {
            cdx = (cdx / cd) * R;
            cdz = (cdz / cd) * R;
            outX = cx + cdx;
            outZ = cz + cdz;
            slid = true;
          }
        }
      }
    }

    if (outX === undefined) {
      // 兜底：径向夹紧（与 parkour.js 旧实现 cx + dx/d*R 完全同式，保证基线一致）
      outX = cx + dir.x * R;
      outZ = cz + dir.z * R;
    }

    pos.x = outX;
    pos.z = outZ;
    _lastX = pos.x; _lastY = pos.y; _lastZ = pos.z;
    return wallOf(rec, { x: nx, z: nz }, slid ? (mode || 'slide') : 'clamp');
  }

  /**
   * 空气墙约束（就地修改 pos 的 x/z，永不修改 y）。
   * @param {{x:number,y:number,z:number}} pos 位移后的位置
   * @param {boolean} onGround 是否站在地面上（旧实现靠它整帧放行，现在只影响空隙保护）
   * @param {boolean} onDeck 是否踩在跑酷踏板上（让行）
   * @returns {{moved:boolean, wall?:{islandId:string,dir:{x:number,z:number},mode:string}}}
   */
  function constrain(pos, onGround, onDeck) {
    stats.calls++;
    advanceTransitions();          // 闸门过渡：没接 update(dt) 时用时钟兜底推进
    if (!config.enabled || !pos) { if (pos) remember(pos); return { moved: false }; }

    // 踩踏板：整体让行（跑酷线路不能被挡；空隙保护交给 gapGuard 的地面判定）
    if (onDeck && config.deckWaives) {
      // gateBeatsDeck：严格闸门模式下，踏板不能成为绕过闸门的手段
      if (config.gateBeatsDeck) {
        const recDeck = pickIsland(pos);
        if (recDeck) {
          const ddx = pos.x - recDeck.x;
          const ddz = pos.z - recDeck.z;
          const dd = Math.hypot(ddx, ddz);
          if (dd > recDeck.R) {
            const ddir = dd > EPS ? { x: ddx / dd, z: ddz / dd } : { x: 1, z: 0 };
            const fDeck = pickCorridor(recDeck, ddir);
            if (fDeck && fDeck.cor.gate && !gatePassable(fDeck.cor.gate)) {
              const wall = blockAt(pos, recDeck, ddir, lastPos, 'gate');
              fDeck.cor.gate.blockedCount++;
              stats.blockedByGate++;
              remember(pos);
              return { moved: true, wall, blockedBy: gateBlockedInfo(fDeck.cor.gate) };
            }
          }
        }
      }
      stats.releasedDeck++;
      remember(pos);
      return { moved: false };
    }

    const rec = pickIsland(pos);
    if (!rec) { remember(pos); return { moved: false }; }

    const prev = lastPos;
    const dx = pos.x - rec.x;
    const dz = pos.z - rec.z;
    const d = Math.hypot(dx, dz);
    if (d <= rec.R) { remember(pos); return { moved: false }; }   // 岛内，无墙

    const dir = d > EPS ? { x: dx / d, z: dz / d } : { x: 1, z: 0 };
    const found = pickCorridor(rec, dir);

    if (found) {
      const cor = found.cor;
      // ---- 闸门：锁着的走廊一律不通行（空中也不行，否则能跳过去） ----
      const gate = cor.gate;
      if (gate && !gatePassable(gate)) {
        // 但"已经在桥外的玩家"不做瞬移回拉：关门不应该把人拽回岛缘
        const prevD = prev ? Math.hypot(prev.x - rec.x, prev.z - rec.z) : 0;
        const alreadyOut = !!prev && prevD > rec.R + 0.05;
        if (!alreadyOut) {
          const wall = blockAt(pos, rec, dir, prev, 'gate');
          gate.blockedCount++;
          stats.blockedByGate++;
          remember(pos);
          return { moved: true, wall, blockedBy: gateBlockedInfo(gate) };
        }
        stats.releasedCorridor++;
        remember(pos);
        return { moved: false };
      }
      // 空中（垂直带内）在走廊扇内 → 放行：跳跃/下落穿过桥口不该被挡
      if (!onGround) {
        stats.releasedAir++;
        remember(pos);
        return { moved: false };
      }
      // 地面：脚下确实有桥带（或踏板）才放行，否则就是走廊两侧的空隙 → 拦
      if (!config.gapGuard || overBridgeBand(rec, cor, pos) || isOverDeck(pos)) {
        stats.releasedCorridor++;
        remember(pos);
        return { moved: false };
      }
      // 没有支撑的平台边缘允许走出并坠落。
      stats.releasedCorridor++;
      remember(pos);
      return { moved: false };
    }

    // 普通岛缘不设防坠墙；锁定的走廊闸门仍由上方逻辑拦截。
    remember(pos);
    return { moved: false };
  }

  // ---------- 闸门可视化：能量栅（程序化 THREE 线框） ----------

  /** 一扇门一张能量栅：站在走廊口，横跨桥带、高 GATE_GRID_H */
  function buildGateGrid(gate) {
    const rec = islands.find((i) => i.id === gate.islandId);
    const cor = gate.corridor;
    if (!rec || !cor) return null;
    const half = Math.max(0.4, cor.bandHalf);
    const cx = rec.x + cor.dir.x * rec.R;
    const cz = rec.z + cor.dir.z * rec.R;
    const cy = rec.y;
    const px = -cor.dir.z;      // 横向单位向量
    const pz = cor.dir.x;
    const at = (u, v) => new THREE.Vector3(cx + px * u, cy + v, cz + pz * u);
    const pts = [];
    const COLS = 7;
    const ROWS = 4;
    for (let i = 0; i < COLS; i++) {
      const u = -half + (2 * half * i) / (COLS - 1);
      pts.push(at(u, 0.02), at(u, GATE_GRID_H));
    }
    for (let j = 0; j < ROWS; j++) {
      const v = 0.02 + ((GATE_GRID_H - 0.02) * j) / (ROWS - 1);
      pts.push(at(-half, v), at(half, v));
    }
    const geo = new THREE.BufferGeometry().setFromPoints(pts);
    const matl = new THREE.LineBasicMaterial({
      color: GATE_COLORS.closed, transparent: true, opacity: 0.75, depthWrite: false,
    });
    const line = new THREE.LineSegments(geo, matl);
    line.name = 'airwall-gate-' + gate.id;
    line.userData.gateId = gate.id;
    gate.mesh = line;
    gate.material = matl;
    return line;
  }

  function disposeTreeNode(root) {
    if (!root) return;
    if (root.parent) root.parent.remove(root);
    root.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) o.material.dispose();
    });
  }

  /** 建好（或重建）能量栅组并挂到 scene */
  function ensureGateGroup(sceneArg) {
    const sc = sceneArg || scene;
    if (gateGroup) disposeTreeNode(gateGroup);
    gateGroup = new THREE.Group();
    gateGroup.name = 'airwall-gates';
    for (const g of gates) {
      const grid = buildGateGrid(g);
      if (grid) gateGroup.add(grid);
    }
    if (sc) sc.add(gateGroup);
    refreshGateVisuals();
    return gateGroup;
  }

  /**
   * 刷新能量栅外观：
   *   t=0（全封闭）→ 青蓝 #6fe8ff 不透明
   *   0<t<1（正在开）→ 警示橙 #ff922b，透明度随进度下降
   *   t=1（全开）→ 隐藏
   */
  function refreshGateVisuals() {
    if (!gateGroup) return;
    for (const gate of gates) {
      if (!gate.mesh || !gate.material) continue;
      const visible = config.gatesVisible !== false && gate.t < 1 - 1e-6;
      gate.mesh.visible = visible;
      if (!visible) continue;
      const opening = gate.t > 1e-6;
      gate.material.color.setHex(opening ? GATE_COLORS.opening : GATE_COLORS.closed);
      gate.material.opacity = 0.15 + 0.7 * (1 - gate.t);
    }
  }

  /**
   * 开关能量栅（游戏内可见，不只是 debug）。
   * @param {boolean} on
   * @param {object} [sceneArg] 首次调用可补传 THREE.Scene
   * @returns {THREE.Group|null}
   */
  function gateVisuals(on, sceneArg) {
    const sc = sceneArg || scene;
    if (on === false) {
      if (gateGroup) {
        gateGroup.visible = false;
        if (gateGroup.parent) gateGroup.parent.remove(gateGroup);
      }
      return gateGroup;
    }
    const g = ensureGateGroup(sc);
    g.visible = true;
    if (sc && g.parent !== sc) sc.add(g);
    return g;
  }

  // ---------- 可视化 ----------

  const DEBUG_COLORS = { ring: 0x6fe6ff, fan: 0xffd166, band: 0xff922b };

  function makeRingLines(rec) {
    const pts = [];
    const N = 96;
    for (let i = 0; i <= N; i++) {
      const a = (i / N) * Math.PI * 2;
      pts.push(new THREE.Vector3(rec.x + Math.cos(a) * rec.R, rec.y + 0.06, rec.z + Math.sin(a) * rec.R));
    }
    const geo = new THREE.BufferGeometry().setFromPoints(pts);
    const line = new THREE.Line(geo, new THREE.LineBasicMaterial({
      color: DEBUG_COLORS.ring, transparent: true, opacity: 0.9,
    }));
    line.name = 'airwall-ring-' + rec.id;
    return line;
  }

  /** 走廊开口：R→R+sleeve 的扇形（线框）+ 桥带两条边线 */
  function makeFanLines(rec, cor, sleeve) {
    const g = new THREE.Group();
    g.name = 'airwall-fan-' + rec.id + '-' + cor.targetId;
    const baseAng = Math.atan2(cor.dir.z, cor.dir.x);
    const N = 12;
    const pts = [];
    for (let i = 0; i <= N; i++) {
      const a = baseAng - cor.halfAngle + (2 * cor.halfAngle * i) / N;
      pts.push(new THREE.Vector3(rec.x + Math.cos(a) * rec.R, rec.y + 0.06, rec.z + Math.sin(a) * rec.R));
    }
    for (let i = N; i >= 0; i--) {
      const a = baseAng - cor.halfAngle + (2 * cor.halfAngle * i) / N;
      pts.push(new THREE.Vector3(rec.x + Math.cos(a) * (rec.R + sleeve), rec.y + 0.06, rec.z + Math.sin(a) * (rec.R + sleeve)));
    }
    const fan = new THREE.LineLoop(
      new THREE.BufferGeometry().setFromPoints(pts),
      new THREE.LineBasicMaterial({ color: DEBUG_COLORS.fan, transparent: true, opacity: 0.85 }),
    );
    fan.name = 'airwall-fanoutline-' + rec.id + '-' + cor.targetId;
    g.add(fan);

    // 桥带边线（±bandHalf，沿走廊轴）
    const px = -cor.dir.z;
    const pz = cor.dir.x;
    for (const s of [-1, 1]) {
      const edge = [];
      for (let i = 0; i <= 8; i++) {
        const t = rec.R + (sleeve * i) / 8;
        edge.push(new THREE.Vector3(
          rec.x + cor.dir.x * t + px * cor.bandHalf * s,
          rec.y + 0.06,
          rec.z + cor.dir.z * t + pz * cor.bandHalf * s,
        ));
      }
      const line = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints(edge),
        new THREE.LineBasicMaterial({ color: DEBUG_COLORS.band, transparent: true, opacity: 0.55 }),
      );
      line.name = 'airwall-band-' + rec.id + '-' + cor.targetId + '-' + (s > 0 ? '+' : '-');
      g.add(line);
    }
    return g;
  }

  function buildDebugGroup() {
    const g = new THREE.Group();
    g.name = 'airwall-debug';
    g.visible = !!config.debug;
    for (const rec of islands) {
      if (!rec.enabled) continue;
      g.add(makeRingLines(rec));
      for (const cor of rec.corridors) {
        // 扇面长度：桥带长度的一半（够看出开口方向即可）
        g.add(makeFanLines(rec, cor, Math.max(1.2, cor.width * 1.6)));
      }
    }
    diag.debugObjects = g.children.length;
    return g;
  }

  const diag = { debugObjects: 0 };

  /**
   * 开关调试可视化（THREE 线框：空气墙环 + 走廊扇形 + 桥带边线）。
   * @param {boolean} on
   * @param {object} [sceneArg] 首次调用时可补传 THREE.Scene
   * @returns {THREE.Group} 调试组（可再自行加到任意 scene）
   */
  function debugVisible(on, sceneArg) {
    const target = sceneArg || scene;
    if (!debugGroup) debugGroup = buildDebugGroup();
    debugGroup.visible = on !== false;
    if (target) {
      if (debugGroup.parent !== target) target.add(debugGroup);
    }
    if (!debugGroup.visible && debugGroup.parent) debugGroup.parent.remove(debugGroup);
    return debugGroup;
  }

  /** 运行时改配置（重建走廊） */
  function setConfig(patch) {
    const p = patch || {};
    for (const [k, v] of Object.entries(p)) {
      if (k === 'islands') config.islands = { ...config.islands, ...(v || {}) };
      else config[k] = v;
    }
    rebuild();
    if (debugGroup) {
      if (debugGroup.parent) debugGroup.parent.remove(debugGroup);
      debugGroup.traverse((o) => {
        if (o.geometry) o.geometry.dispose();
        if (o.material) o.material.dispose();
      });
      debugGroup = null;
      diag.debugObjects = 0;
    }
    // 闸门可能被 config.gates 覆盖 → 能量栅跟着重建（保留原来挂载的 scene）
    if (gateGroup) {
      const host = gateGroup.parent;
      ensureGateGroup(host);
    }
    return { ...config };
  }

  /** 每帧开头可选调用：清零"本帧拦截次数" */
  function beginFrame() {
    stats.frameBlocked = 0;
    return stats.frameBlocked;
  }

  /** 诊断快照（纯数据，可 JSON 序列化） */
  function state() {
    // 配置回显：体积大的/被忽略的键做紧凑化，避免把 __adv.state() 撑大
    // （parkour.js 会把这个 state() 整个挂进自己的 state()，实测能多出 8KB）。
    const cfgEcho = {};
    for (const [k, v] of Object.entries(config)) {
      if (k === 'islands') { cfgEcho.islands = { ...v }; continue; }
      // parkour.js 传进来的旧方向表：本模块不使用（走廊来自 bridges），只标记一下
      if (k === 'corridors') { cfgEcho.corridors = 'ignored(bridges 优先)'; continue; }
      if (k === 'bridges') { cfgEcho.bridges = Array.isArray(v) ? v.length : null; continue; }
      if (k === 'decks') { cfgEcho.decks = Array.isArray(v) ? v.length : (v ? 'fn' : null); continue; }
      cfgEcho[k] = v;
    }
    return {
      config: cfgEcho,
      islands: islands.map((rec) => ({
        id: rec.id,
        x: rec.x,
        y: rec.y,
        z: rec.z,
        radius: rec.radius,
        R: +rec.R.toFixed(4),
        enabled: rec.enabled,
        verticalBand: rec.verticalBand,
        corridors: rec.corridors.map((c) => ({
          to: c.targetId,
          dir: { x: +c.dir.x.toFixed(4), z: +c.dir.z.toFixed(4) },
          halfAngle: +c.halfAngle.toFixed(4),
          halfAngleDeg: +((c.halfAngle * 180) / Math.PI).toFixed(2),
          width: c.width,
          bandHalf: +c.bandHalf.toFixed(4),
          auto: !!c.auto,
        })),
      })),
      stats: { ...stats },
      gates: gatesState(),
      debug: { visible: !!(debugGroup && debugGroup.visible), objects: diag.debugObjects },
      gateVisuals: {
        visible: !!(gateGroup && gateGroup.visible && gateGroup.parent),
        objects: gateGroup ? gateGroup.children.length : 0,
      },
      bridgeCount: bridges.length,
    };
  }

  function dispose() {
    if (debugGroup) {
      if (debugGroup.parent) debugGroup.parent.remove(debugGroup);
      debugGroup.traverse((o) => {
        if (o.geometry) o.geometry.dispose();
        if (o.material) o.material.dispose();
      });
      debugGroup = null;
    }
    if (gateGroup) {
      disposeTreeNode(gateGroup);
      gateGroup = null;
    }
    for (const g of gates) { g.mesh = null; g.material = null; }
    diag.debugObjects = 0;
  }

  return {
    constrain,
    beginFrame,
    state,
    debugVisible,
    setConfig,
    dispose,
    // ---- 闸门（task-16）----
    /** 每帧推进闸门过渡（不接也行：constrain 会用注入时钟兜底推进） */
    update,
    /** 开关/重建能量栅（游戏内可见）：airwall.gateVisuals(true, scene) */
    gateVisuals,
    /** 条件变化后立刻重算 satisfied/target */
    refreshGates,
    /** 手动开/关某扇门（走 transition 过渡） */
    setGateOpen,
    /** 闸门快照（纯数据） */
    gatesState,
    /** 单岛走廊详情（调试/测试用） */
    corridorsOf: (id) => {
      const rec = islands.find((r) => r.id === id);
      return rec ? rec.corridors.map((c) => ({ to: c.targetId, halfAngle: c.halfAngle, width: c.width, bandHalf: c.bandHalf, gate: c.gate ? c.gate.id : null })) : [];
    },
  };
}

/**
 * ============================================================
 * 接线片段（给 dev-parkour 用；本文件不改 parkour.js）
 * ============================================================
 * 现状：parkour.js 已按下面的形状接好了（loadAirwallModule + 失败回退内联），
 * 下面保留最小接线供核对/复现：
 *
 *   import { createAirWall } from './airwall.js';
 *   const airwall = createAirWall({ world, scene, cfg: { /* 见下 *\/ } });
 *   function constrain(pos, onGround, onDeck) {
 *     const r = airwall.constrain(pos, onGround, onDeck);
 *     return !!(r && r.moved);          // 保持旧返回值 boolean
 *   }
 *   airwall.debugVisible(!!cfg.airWall);  // 可选：可视化；诊断用 airwall.state()
 *
 * 配置键名（当前 parkour.js 传了 4 个键，其中 2 个是别名，本模块都认）：
 *   corridorHalfAngle  → 显式全局半角；**传了就不再用桥宽推导**（删掉即为推导模式）
 *   radiusFactor       → 别名，等同 edgeFactor（R = radius * 该值，默认 0.97）
 *   verticalTolerance  → 别名，等同 verticalBand（默认 0.9）
 *   corridors          → parkour 自己算的方向表；本模块**不使用**（走廊来自 bridges 表）
 *
 * 想启用"每岛按桥宽推导"：别传 corridorHalfAngle，改为按需传
 *   cfg: { bridges: world 的桥表, islands: { 岛id: { corridorHalfAngle / corridorWidth / edgeFactor / verticalBand / enabled } } }
 * ============================================================
 *
 * ============================================================
 * 闸门接线（task-16）：走廊锁 → 解密/跑酷条件开门
 * ============================================================
 * 本模块**不读 localStorage、不认识任何课程/谜题名**，真值全部由注入函数给：
 *
 *   // ① parkour.js（dev-parkour）——3~5 行
 *   const airwall = createAirWall({ world, scene, resolveRequirement: (name) => {
 *     // 统一在这里解释命名空间；名字从 gates 配置来，模块不关心具体值
 *     if (name.startsWith('course:'))   return !!completedCourses[name.slice(7)];
 *     if (name.startsWith('puzzle:'))   return !!puzzleUnlocked;      // 复用现有 bn_adv_* 语义
 *     return false;
 *   }, cfg: { gates: [
 *     { id: 'gate_mid_west', islandId: 'mid', corridorDir: { to: 'west' }, requires: 'course:course_west' },
 *     { id: 'gate_tower',    islandId: 'high', corridorDir: 'tower',      requires: ['puzzle:note3', 'course:course_tower'] },
 *   ] } });
 *
 *   // ② 条件变化时（解谜成功 / 课程通关）——1 行，让它立刻开始 0.6s 过渡
 *   airwall.refreshGates();          // 或者每帧 airwall.update(dt)
 *
 *   // ③ index.js（整合步）——blockedBy 弹提示
 *   const r = parkour.constrain(pos, onGround, onDeck);
 *   if (r && r.moved && r.blockedBy) tip('这条路被锁着：需要 ' + [].concat(r.blockedBy.requires).join(' + '));
 *   // parkour.constrain 目前返回 boolean；让它把模块返回的 blockedBy 透传出来即可（见 lastWall 的做法）。
 *
 * 语义约定（已实现并测试）：
 *   - requires 省略/空数组 → 门默认开（不挡住老玩法）
 *   - requires 写了条件但**没人注入判定** → 一律视为未满足（安全默认：关着）
 *   - gate.open === true → 手动开（与 requires 取"或"）
 *   - 过渡期间（0<t<1）**一律按封闭处理**，完全开（t≥1）才放行 → 杜绝"瞬间穿墙"
 *   - 关门时不把"已经站在桥外"的玩家拽回岛缘（避免瞬移）
 *   - 空中也不放行（否则能跳过闸门）；唯一的空中豁免是 openDeck/踏板覆盖以外的既有逻辑
 * ============================================================
 */
