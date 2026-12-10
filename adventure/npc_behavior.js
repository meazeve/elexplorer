/**
 * ============================================================
 * 冒险模式 —— NPC 行为层（npc_behavior.js）
 * ============================================================
 * 需求（用户 2026-11-17）：「角色活起来，但离不开岛」。
 *
 * 分工：
 *   npc_states.js  负责「什么时候做什么」（idle/notice/talk/cooldown/pursuit/return 状态机）
 *   npc_behavior.js 负责「做的时候长什么样」（动作细节、朝向细节、脚下的位移细节）
 *
 * 四层能力：
 *   1) 微动作层      idle/notice 里的低频小动作：呼吸起伏 / 重心换脚 / 左右张望 / 抬头看天 / 抱谱子换姿势
 *                    —— 任何一个都能被状态切换（talk/pursuit/return）**立即打断**，且不留僵帧
 *   2) 视线与朝向    玩家进入感知圈时上身 yaw 平滑转向玩家（不做骨骼融合，风险大）；
 *                    玩家离开后**缓慢**转回原位朝向（回转速率远低于转向速率）
 *   3) 领地徘徊      徘徊点在岛内随机采样（半径 = 岛半径 × 0.8 × 0.75），
 *                    采完必须过 isInsideTerritory 校验，否则重采样（上限 8 次）；
 *                    追击贴到领地边界时**不硬停**，把位移拆成法向+切向，只吃掉法向分量（沿墙滑行）
 *   4) 追击深化      追击速度按距离分段（近慢远快）、玩家久站不动则放弃并回徘徊点，
 *                    放弃瞬间做一次「手到嘴边又放下」的手势（台词接口只留 hook，不新增文案文件）
 *
 * 三条设计取舍（踩过的坑写在这，别改回去）：
 *   · 本文件**不 import THREE、不碰 DOM**，纯数字运算 —— `node qa/npc_behavior_qa.mjs`
 *     可以直接 import 跑，不占 CDP 端口（五个 agent 并行跑浏览器 QA 时端口很紧张）。
 *   · 行为层**从不直接改 obj**，只返回偏移量 {dx,dy,dz,yaw,pitch}，由状态机叠加。
 *     原因：两处抢写同一个 obj 必然互相覆盖；而且偏移量必须在每帧开头"减回去"，
 *     否则会在位置里累积成永久漂移（走一会儿角色就漂出岛了）。
 *   · 随机数用固定种子 mulberry32 + **每个角色一条独立流**（seed:girl）。
 *     共用一条流时，某个角色多抽一次就会让另一个角色的动作序列全变，
 *     QA 就复现不了"同一个种子 → 同一个动作序列"。
 */

// ============================================================
// 常量：领地 / 徘徊半径
// ============================================================

/** 领地半径系数：领地半径 = 岛半径 × 0.8（与 npc_states.js 的 CHASE.homeRatio 必须一致） */
export const TERRITORY_RATIO = 0.8;
/** 徘徊采样半径系数 = 岛半径 × 0.8 × 0.75 = 0.6（任务书要求） */
export const WANDER_RATIO = TERRITORY_RATIO * 0.75;

/** 追击速度分段：近慢远快（太近时不要"怼脸冲过来"，远处要显得急） */
export const CHASE_SPEED_SEGMENTS = [
  { upTo: 2.0, speed: 0.90 },
  { upTo: 4.5, speed: 1.30 },
  { upTo: 8.0, speed: 1.80 },
  { upTo: Infinity, speed: 2.40 },
];

// ============================================================
// 可调参数（全部集中在这，QA 会读出来贴报告）
// ============================================================
export const BEHAVIOR_CFG = {
  // ---- 微动作节奏（低频）----
  actionGapMin: 3.2,        // 两个动作之间的静默（秒）
  actionGapMax: 7.0,
  firstActionDelayMin: 1.0,  // 开局第一个动作来得稍快，避免一进来像木头
  firstActionDelayMax: 2.8,
  breathAmp: 0.022,          // 呼吸起伏幅度（米）
  breathRate: 1.15,          // 呼吸频率（rad/s）
  interruptFade: 0.12,       // 被打断时偏移量归零的时长（秒）—— 短，但不是瞬间跳变（不留僵帧）

  // ---- 视线 ----
  gazeRadius: 7.0,           // 进入该半径才开始"用眼神跟"
  gazeMax: 0.55,             // 上身最多转多少（rad）≈31°，再多就该整个人转了
  gazeTurnRate: 5.0,         // 转向玩家的平滑速率（1/s）
  gazeReturnRate: 1.1,       // 转回原位朝向的速率 —— 明显慢，才叫"缓慢转回"

  // ---- 领地徘徊 ----
  wanderSpeed: 0.55,         // 徘徊走路速度 m/s（比追击慢得多，才像闲逛）
  wanderArrive: 0.28,        // 判定"到了"的距离
  wanderPauseMin: 2.5,       // 徘徊点停留
  wanderPauseMax: 5.5,
  wanderMaxTries: 8,         // 采样重试上限（任务书要求）
  wanderRatio: WANDER_RATIO,

  // ---- 追击 ----
  chaseSpeedSegments: CHASE_SPEED_SEGMENTS,
  giveUpAfterStill: 3.0,     // 玩家站着不动超过这么久（秒）→ 放弃
  giveUpCooldown: 6.0,       // 放弃后的冷静期：这段时间不再主动追（否则 3 秒一次反复拉扯，很烦）
  playerStillEps: 0.06,      // 每帧位移小于该值算"没动"（米）
  giveUpGestureDur: 1.05,    // 「手到嘴边又放下」手势时长
  returnSpeed: 1.05,         // 放弃后走回徘徊点的速度
  returnMaxSeconds: 9,       // 回位保险：走太久就直接回 idle
};

// ============================================================
// 固定种子随机数（与 rhythm_stage.js 同一套路，但这里自包含、零依赖）
// ============================================================

/** 字符串 → 稳定 32 位整数种子（FNV-1a） */
export function hashSeed(s) {
  let h = 2166136261 >>> 0;
  const str = String(s == null ? '' : s);
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

/** mulberry32：小而稳的 PRNG，同种子同序列 */
export function mulberry32(seed) {
  let a = (Number(seed) || 0) >>> 0;
  return function rnd() {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ============================================================
// 纯几何函数（导出给 QA 与状态机共用）
// ============================================================

const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
const clamp = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);

/** 角度归一到 (-PI, PI] */
function normAngle(a) {
  let x = a;
  while (x > Math.PI) x -= Math.PI * 2;
  while (x <= -Math.PI) x += Math.PI * 2;
  return x;
}
export { normAngle };

/** 领地圆心（岛心） */
export function territoryCenter(island) {
  if (!island) return { x: 0, z: 0 };
  return { x: island.pos[0], z: island.pos[2] };
}

/** 领地半径 = 岛半径 × ratio（默认 ×0.8） */
export function territoryRadius(island, ratio = TERRITORY_RATIO) {
  if (!island) return 0;
  return (island.radius || 6) * ratio;
}

/** 到岛心的水平距离 */
export function distanceToCenter(pos, island) {
  const c = territoryCenter(island);
  return Math.hypot(pos.x - c.x, pos.z - c.z);
}

/**
 * 纯函数：点是否在领地内（默认「岛半径 ×0.8」的领地圆）。
 * ratio 传 1 → 退化成"是否在岛面圆盘内"，QA 用它证明"连岛缘都没出"。
 * @param {{x:number,z:number}} pos
 * @param {{pos:number[],radius:number}} island
 * @param {number} [ratio=TERRITORY_RATIO]
 * @returns {boolean}
 */
export function isInsideTerritory(pos, island, ratio = TERRITORY_RATIO) {
  if (!island || !pos) return false;
  const c = territoryCenter(island);
  const R = territoryRadius(island, ratio);
  const d = Math.hypot(pos.x - c.x, pos.z - c.z);
  return d <= R + 1e-9;
}

/**
 * 岛内随机采样一个徘徊点。
 * 半径 = 岛半径 × ratio（默认 0.8 × 0.75 = 0.6），采完必须过 isInsideTerritory 校验；
 * 不通过就重采样，最多 maxTries 次（默认 8）；全失败则退回岛心（ok=false，绝不越界）。
 * @param {object} island
 * @param {() => number} rnd  [0,1) 随机源（固定种子）
 * @param {{ratio?:number, checkRatio?:number, maxTries?:number}} [opts]
 */
export function sampleWanderPoint(island, rnd, opts = {}) {
  if (!island) return { x: 0, z: 0, ok: false, tries: 0, radius: 0 };
  const c = territoryCenter(island);
  const ratio = Number.isFinite(opts.ratio) ? opts.ratio : WANDER_RATIO;
  const checkRatio = Number.isFinite(opts.checkRatio) ? opts.checkRatio : TERRITORY_RATIO;
  const maxTries = Math.max(1, Math.floor(Number.isFinite(opts.maxTries) ? opts.maxTries : 8));
  const R = (island.radius || 6) * ratio;
  for (let i = 1; i <= maxTries; i++) {
    const a = rnd() * Math.PI * 2;
    // sqrt 保证圆盘内均匀分布（不取 sqrt 会挤在圆心）
    const r = Math.sqrt(rnd()) * R;
    const p = { x: c.x + Math.cos(a) * r, z: c.z + Math.sin(a) * r };
    if (isInsideTerritory(p, island, checkRatio)) {
      return { x: p.x, z: p.z, ok: true, tries: i, radius: r };
    }
  }
  // 重试用尽：退回岛心（岛心必在领地内），宁可不动也不越界
  return { x: c.x, z: c.z, ok: false, tries: maxTries, radius: 0 };
}

/**
 * 沿领地边界切向滑移（和空气墙的"沿墙滑行"同一手感）。
 * 越界时不做硬停：把位移拆成「径向法向分量」+「切向分量」，只吃掉法向分量，
 * 保留切向位移，再把结果夹回边界圆上。
 *
 * @param {{x:number,z:number}} pos   当前（逻辑）位置
 * @param {{x:number,z:number}} move  本帧想走的位移
 * @param {object} island
 * @param {number} [ratio=TERRITORY_RATIO]
 * @returns {{x:number,z:number,moved:boolean,slid:boolean,radial:number,tangentKept:number,normalDropped:number}}
 */
export function slideAlongBoundary(pos, move, island, ratio = TERRITORY_RATIO) {
  const mvx = Number(move && move.x) || 0;
  const mvz = Number(move && move.z) || 0;
  const moveLen = Math.hypot(mvx, mvz);
  const c = territoryCenter(island);
  const R = territoryRadius(island, ratio);
  const px = Number(pos && pos.x) || 0;
  const pz = Number(pos && pos.z) || 0;

  const nx0 = px - c.x;
  const nz0 = pz - c.z;
  const d0 = Math.hypot(nx0, nz0);

  const nx = px + mvx;
  const nz = pz + mvz;

  if (!island) {
    return { x: nx, z: nz, moved: true, slid: false, radial: d0, tangentKept: 1, normalDropped: 0 };
  }

  // 目标点仍在领地内 → 直接走
  if (Math.hypot(nx - c.x, nz - c.z) <= R + 1e-9) {
    return { x: nx, z: nz, moved: moveLen > 1e-9, slid: false, radial: Math.hypot(nx - c.x, nz - c.z), tangentKept: 1, normalDropped: 0 };
  }

  // 越界：取当前位置的径向单位向量作为法向
  let ux;
  let uz;
  if (d0 > 1e-6) {
    ux = nx0 / d0;
    uz = nz0 / d0;
  } else if (moveLen > 1e-6) {
    ux = mvx / moveLen;
    uz = mvz / moveLen;
  } else {
    ux = 1;
    uz = 0;
  }

  const dot = mvx * ux + mvz * uz;               // 法向分量（>0 表示往外推）
  const normalDropped = dot > 0 ? dot : 0;
  const tx = mvx - ux * normalDropped;           // 切向保留
  const tz = mvz - uz * normalDropped;
  const tangentLen = Math.hypot(tx, tz);

  // 先沿切向走；再把结果夹回边界圆（否则切向直线走会跑到圆外 sqrt(R²+L²) 处）
  let sx = px + tx;
  let sz = pz + tz;
  const d1 = Math.hypot(sx - c.x, sz - c.z);
  if (d1 > R && d1 > 1e-9) {
    sx = c.x + (sx - c.x) / d1 * R;
    sz = c.z + (sz - c.z) / d1 * R;
  }

  return {
    x: sx,
    z: sz,
    moved: true,
    slid: true,
    radial: Math.min(d1, R),
    // 切向保留率：切向保留长度 / 原位移（斜着撞墙时应保留大部分）
    tangentKept: moveLen > 1e-9 ? clamp01(tangentLen / moveLen) : 0,
    normalDropped,
  };
}

/** 追击速度：按距离分段（近慢远快） */
export function chaseSpeed(dist, segments = CHASE_SPEED_SEGMENTS) {
  const d = Math.abs(Number(dist) || 0);
  for (const seg of segments) {
    if (d <= seg.upTo) return seg.speed;
  }
  return segments.length ? segments[segments.length - 1].speed : 1.75;
}

// ============================================================
// 微动作定义
// ============================================================
// 每个动作都是 u∈[0,1] 的姿态函数，**端点处必须为 0**（u=0 与 u=1 都归零），
// 这样动作自己就带着淡入淡出，不会在起止处"啪"地跳一下。
const TAU = Math.PI * 2;

export const MICRO_ACTIONS = {
  /** 呼吸起伏（基础层，低频，不参与调度） */
  breathe: {
    label: '呼吸起伏', weight: 0, dur: [2.6, 3.6],
    pose: () => ({ dx: 0, dy: 0, dz: 0, yaw: 0, pitch: 0 }),
  },
  /** 重心换脚：左右挪一点、身体轻微下沉 */
  shift_weight: {
    label: '重心换脚', weight: 3, dur: [1.3, 2.0],
    pose: (u) => ({
      dx: Math.sin(u * TAU) * 0.055,
      dy: -Math.abs(Math.sin(u * Math.PI)) * 0.018,
      dz: 0,
      yaw: Math.sin(u * TAU) * 0.05,
      pitch: 0,
    }),
  },
  /** 左右张望：先看左边再看右边 */
  glance_around: {
    label: '左右张望', weight: 3, dur: [1.5, 2.5],
    pose: (u) => ({
      dx: 0,
      dy: Math.sin(u * Math.PI) * 0.004,
      dz: 0,
      yaw: Math.sin(u * TAU) * 0.34,
      pitch: Math.sin(u * Math.PI * 4) * 0.018,
    }),
  },
  /** 抬头看天 */
  look_up: {
    label: '抬头看天', weight: 2, dur: [1.8, 2.8],
    pose: (u) => {
      const s = Math.sin(u * Math.PI);
      return { dx: 0, dy: s * 0.015, dz: 0, yaw: s * 0.06, pitch: -s * 0.28 };
    },
  },
  /** 抱谱子换姿势：往前收一点、头低下去看谱 */
  hug_songbook: {
    label: '抱谱子换姿势', weight: 2, dur: [1.6, 2.6],
    pose: (u) => {
      const s = Math.sin(u * Math.PI);
      return { dx: s * 0.028, dy: -s * 0.05, dz: s * 0.02, yaw: -s * 0.08, pitch: s * 0.13 };
    },
  },
  /**
   * 「手到嘴边又放下」—— 追击放弃时的一次性手势。
   * once=true：不受状态打断（放弃瞬间状态正好在切 return），必须播完。
   * 曲线是"抬手快（前 35%）、放下慢（后 65%）"，符合"话到嘴边又咽回去"的迟疑感。
   */
  hand_to_mouth: {
    label: '手到嘴边又放下', weight: 0, dur: [1.05, 1.05], once: true,
    pose: (u) => {
      const p = u < 0.35
        ? Math.sin((u / 0.35) * Math.PI * 0.5)          // 抬起
        : Math.cos(((u - 0.35) / 0.65) * Math.PI * 0.5); // 放下
      return { dx: 0, dy: p * 0.025, dz: p * 0.03, yaw: p * 0.22, pitch: -p * 0.12 };
    },
  },
};

const ZERO_POSE = { dx: 0, dy: 0, dz: 0, yaw: 0, pitch: 0 };
const SCALED = (p, w) => ({ dx: p.dx * w, dy: p.dy * w, dz: p.dz * w, yaw: p.yaw * w, pitch: p.pitch * w });
const r3 = (v) => Math.round(v * 1000) / 1000;

// ============================================================
// 行为层主体
// ============================================================

/**
 * @param {object} opts
 * @param {Array<{girl:string,island?:object,homeYaw?:number}>} opts.npcs
 * @param {string} [opts.seed]  固定种子：同种子 → 同动作序列（QA 复现用）
 * @param {object} [opts.cfg]   覆盖 BEHAVIOR_CFG
 */
export function createNpcBehavior({ npcs = [], seed = 'npc-behavior', cfg = {} } = {}) {
  const C = { ...BEHAVIOR_CFG, ...(cfg || {}) };
  const girls = (npcs || []).map((n) => ({
    girl: n.girl,
    island: n.island || null,
    homeYaw: Number.isFinite(n.homeYaw) ? n.homeYaw : Math.PI,
  }));

  const recs = new Map();

  for (const g of girls) {
    // 每个角色一条独立随机流：别的角色多抽一次不会污染我的序列
    const rnd = mulberry32(hashSeed(String(seed) + ':' + String(g.girl)));
    const isl = g.island;
    recs.set(g.girl, {
      girl: g.girl,
      island: isl,
      homeYaw: g.homeYaw,
      rnd,
      phase: rnd() * TAU,                 // 呼吸相位（每人不同，避免整齐划一）
      t: 0,
      action: 'none',
      u: 0,
      dur: 0,
      last: 'none',
      wait: C.firstActionDelayMin + rnd() * (C.firstActionDelayMax - C.firstActionDelayMin),
      pose: { ...ZERO_POSE },
      gaze: 0,
      fade: 0,
      fadeFrom: { ...ZERO_POSE },
      offsets: { ...ZERO_POSE },
      history: [],
      interrupts: 0,
      lastInterrupt: null,
      say: null,
      // 徘徊点：启动时先算一个，保证"回位"永远有目标
      wander: {
        x: isl ? isl.pos[0] : 0,
        z: isl ? isl.pos[2] : 0,
        has: false,
        ok: false,
        tries: 0,
        samples: 0,
        waitT: rnd() * C.wanderPauseMax,
      },
    });
    const rec = recs.get(g.girl);
    const first = sampleWanderPoint(isl, rec.rnd, { ratio: C.wanderRatio, checkRatio: TERRITORY_RATIO, maxTries: C.wanderMaxTries });
    rec.wander.x = first.x;
    rec.wander.z = first.z;
    rec.wander.has = true;
    rec.wander.ok = first.ok;
    rec.wander.tries = first.tries;
    rec.wander.samples = 1;
  }

  function pushHistory(rec, action, phase, extra) {
    rec.history.push({
      a: action,
      phase,
      at: r3(rec.t),
      ...(extra || {}),
    });
    if (rec.history.length > 64) rec.history.shift();
  }

  /** 挑下一个动作：按权重、不连续重复上一个 */
  function pickAction(rec) {
    const pool = [];
    let total = 0;
    for (const name of Object.keys(MICRO_ACTIONS)) {
      const def = MICRO_ACTIONS[name];
      if (!(def.weight > 0)) continue;
      if (name === rec.last) continue;
      pool.push([name, def.weight]);
      total += def.weight;
    }
    if (!pool.length) return null;
    let r = rec.rnd() * total;
    for (const [name, w] of pool) {
      r -= w;
      if (r <= 0) return name;
    }
    return pool[pool.length - 1][0];
  }

  function startAction(rec) {
    const name = pickAction(rec);
    if (!name) { rec.wait = C.actionGapMin; return null; }
    const def = MICRO_ACTIONS[name];
    rec.action = name;
    rec.u = 0;
    rec.dur = def.dur[0] + rec.rnd() * Math.max(1e-6, def.dur[1] - def.dur[0]);
    return name;
  }

  function finishAction(rec) {
    const was = rec.action;
    rec.action = 'none';
    rec.u = 0;
    rec.dur = 0;
    rec.pose = { ...ZERO_POSE };
    rec.last = was;
    rec.wait = C.actionGapMin + rec.rnd() * (C.actionGapMax - C.actionGapMin);
    pushHistory(rec, was, 'complete');
  }

  /**
   * 立即打断当前微动作（状态切换到 talk/pursuit/return 时调用）。
   * 语义：动作名**当下就停**（不留"正在做"），偏移量在 interruptFade 内线性归零
   * —— 归零是为了不留僵帧（半举着手的定格），fade 是为了不"啪"地跳一下。
   */
  function interrupt(girl, reason) {
    const rec = recs.get(girl);
    if (!rec) return null;
    const was = rec.action;
    // once 动作（放弃手势）是一次性强调表演：状态切换不许把它砍掉，
    // 否则「手到嘴边又放下」会在放弃当帧被 return 状态掐死（实测踩过）。
    const wasDef = was !== 'none' ? MICRO_ACTIONS[was] : null;
    if (wasDef && wasDef.once) {
      rec.lastInterrupt = { was: null, reason: String(reason || ''), at: r3(rec.t), skipped: 'once' };
      return rec.lastInterrupt;
    }
    if (was !== 'none') {
      rec.fadeFrom = { ...rec.pose };
      rec.fade = C.interruptFade;
      rec.action = 'none';
      rec.u = 0;
      rec.dur = 0;
      rec.last = was;
      rec.interrupts++;
      pushHistory(rec, was, 'interrupted', { reason: String(reason || '') });
    }
    rec.lastInterrupt = { was, reason: String(reason || ''), at: r3(rec.t) };
    return rec.lastInterrupt;
  }

  /**
   * 追击放弃：触发「手到嘴边又放下」。
   * 台词走外部注入的 hook（状态机的 onSay）；这里只产出"话没说出口"的事件结构，
   * 不新增任何文案文件 —— withheld:true 表示她张了嘴又咽回去了。
   */
  function giveUp(girl, reason = 'player_still') {
    const rec = recs.get(girl);
    if (!rec) return null;
    // 手势是一次性动作，不看状态调度，直接顶上去
    rec.action = 'hand_to_mouth';
    rec.u = 0;
    rec.dur = C.giveUpGestureDur;
    rec.last = 'hand_to_mouth';
    rec.say = {
      text: '',
      withheld: true,
      gesture: 'hand_to_mouth',
      reason: String(reason),
      at: r3(rec.t),
    };
    pushHistory(rec, 'hand_to_mouth', 'giveup', { reason: String(reason) });
    return rec.say;
  }

  /** 确保有徘徊点（回位时用）：没有就现采一个 */
  function ensureWanderPoint(girl, islandArg) {
    const rec = recs.get(girl);
    if (!rec) return null;
    const isl = rec.island || islandArg || null;
    if (!isl) return null;
    if (!rec.wander.has) {
      const p = sampleWanderPoint(isl, rec.rnd, { ratio: C.wanderRatio, checkRatio: TERRITORY_RATIO, maxTries: C.wanderMaxTries });
      rec.wander.x = p.x;
      rec.wander.z = p.z;
      rec.wander.has = true;
      rec.wander.ok = p.ok;
      rec.wander.tries = p.tries;
      rec.wander.samples++;
    }
    return { x: rec.wander.x, z: rec.wander.z };
  }

  /**
   * 徘徊推进：返回 {target, arrived, has}，位移由状态机用 wanderSpeed 去走。
   * 只在 idle 里调用；采样/停留的随机消耗都在本函数内，保证可复现。
   */
  function wanderStep(girl, dt, ctx = {}) {
    const rec = recs.get(girl);
    if (!rec) return { target: null, arrived: false, has: false };
    const isl = rec.island || ctx.island || null;
    if (!isl) return { target: null, arrived: false, has: false };
    const pos = ctx.pos || { x: rec.wander.x, z: rec.wander.z };
    const d = Math.max(0, Math.min(0.1, Number(dt) || 0));

    if (!rec.wander.has) {
      // 到达后原地待一会儿再采下一个点（不是一直在走）
      if (rec.wander.waitT > 0) {
        rec.wander.waitT -= d;
        return { target: null, arrived: false, has: false, waiting: true, waitT: r3(Math.max(0, rec.wander.waitT)) };
      }
      const p = sampleWanderPoint(isl, rec.rnd, {
        ratio: C.wanderRatio, checkRatio: TERRITORY_RATIO, maxTries: C.wanderMaxTries,
      });
      rec.wander.x = p.x;
      rec.wander.z = p.z;
      rec.wander.has = true;
      rec.wander.ok = p.ok;
      rec.wander.tries = p.tries;
      rec.wander.samples++;
      return { target: { x: p.x, z: p.z }, arrived: false, has: true, sampled: p };
    }

    const dist = Math.hypot(rec.wander.x - pos.x, rec.wander.z - pos.z);
    if (dist <= C.wanderArrive) {
      rec.wander.has = false;
      rec.wander.waitT = C.wanderPauseMin + rec.rnd() * (C.wanderPauseMax - C.wanderPauseMin);
      return { target: null, arrived: true, has: false };
    }
    return { target: { x: rec.wander.x, z: rec.wander.z }, arrived: false, has: true, dist: r3(dist) };
  }

  /**
   * 每帧推进某个角色的行为层。
   * @param {string} girl
   * @param {number} dt
   * @param {{state?:string,pos?:{x:number,z:number},playerPos?:{x:number,z:number},dialogueOpen?:boolean}} ctx
   * @returns {{dx:number,dy:number,dz:number,yaw:number,pitch:number}}
   */
  function updateGirl(girl, dt, ctx = {}) {
    const rec = recs.get(girl);
    if (!rec) return { ...ZERO_POSE };
    const d = Math.max(0, Math.min(0.1, Number(dt) || 0));
    const state = String(ctx.state || 'idle');
    // ---- TDZ 注意：这些局部量都在本函数顶部取好，下面不再引用任何后文 const ----
    const active = (state === 'idle' || state === 'notice');
    const pos = ctx.pos || { x: 0, z: 0 };
    const playerPos = ctx.playerPos || null;
    const dialogueOpen = !!ctx.dialogueOpen;

    rec.t += d;

    // ---------- 1) 状态打断 ----------
    const def = rec.action !== 'none' ? MICRO_ACTIONS[rec.action] : null;
    const blocked = !active && def && !def.once;      // once 动作（放弃手势）不被状态切换打断
    if (blocked) interrupt(girl, 'state:' + state);

    // ---------- 2) 推进动作 / 调度下一个动作 ----------
    if (rec.action !== 'none') {
      rec.u += rec.dur > 1e-9 ? d / rec.dur : 1;
      if (rec.u >= 1) finishAction(rec);
    } else if (active) {
      rec.wait -= d;
      if (rec.wait <= 0) startAction(rec);
    }

    // ---------- 3) 采样动作姿态 ----------
    let pose = { ...ZERO_POSE };
    if (rec.action !== 'none') {
      const fn = MICRO_ACTIONS[rec.action].pose;
      pose = fn(clamp01(rec.u));
    } else if (rec.fade > 0) {
      // 被打断后的短暂归零（不留僵帧）
      rec.fade = Math.max(0, rec.fade - d);
      pose = SCALED(rec.fadeFrom, clamp01(rec.fade / Math.max(1e-9, C.interruptFade)));
      if (rec.fade === 0) rec.fadeFrom = { ...ZERO_POSE };
    }
    rec.pose = pose;
    rec.offsets = pose;

    // ---------- 4) 呼吸（只在 idle/notice：站着才"呼吸"，走路/追人时不叠）----------
    let breath = 0;
    if (active) breath = Math.sin(rec.t * C.breathRate + rec.phase) * C.breathAmp;

    // ---------- 5) 视线跟随：玩家在感知圈内 → 上身朝玩家；离开 → 慢速转回 ----------
    let wantGaze = 0;
    if (state === 'idle' && !dialogueOpen && playerPos) {
      const gdx = playerPos.x - pos.x;
      const gdz = playerPos.z - pos.z;
      const gd = Math.hypot(gdx, gdz);
      if (gd > 0.05 && gd <= C.gazeRadius) {
        const target = Math.atan2(gdx, gdz);                       // 与状态机 face() 同一约定
        wantGaze = clamp(normAngle(target - rec.homeYaw), -C.gazeMax, C.gazeMax);
      }
    }
    const rate = wantGaze !== 0 ? C.gazeTurnRate : C.gazeReturnRate;
    rec.gaze += (wantGaze - rec.gaze) * Math.min(1, rate * d);
    if (Math.abs(rec.gaze) < 1e-4) rec.gaze = 0;

    return {
      dx: pose.dx,
      dy: pose.dy + breath,
      dz: pose.dz,
      yaw: pose.yaw + rec.gaze,
      pitch: pose.pitch,
    };
  }

  /** 行为层内部状态（诊断口 / QA 用） */
  function state(girl) {
    const list = girl ? [girl] : girls.map((g) => g.girl);
    return list.map((g) => {
      const rec = recs.get(g);
      if (!rec) return { girl: g, missing: true };
      const def = rec.action !== 'none' ? MICRO_ACTIONS[rec.action] : null;
      return {
        girl: g,
        action: rec.action,
        label: def ? def.label : '静止',
        u: r3(rec.u),
        dur: r3(rec.dur),
        wait: r3(rec.wait),
        pose: { dx: r3(rec.pose.dx), dy: r3(rec.pose.dy), dz: r3(rec.pose.dz), yaw: r3(rec.pose.yaw), pitch: r3(rec.pose.pitch) },
        gaze: r3(rec.gaze),
        fade: r3(rec.fade),
        wander: {
          x: r3(rec.wander.x),
          z: r3(rec.wander.z),
          has: !!rec.wander.has,
          ok: !!rec.wander.ok,
          tries: rec.wander.tries,
          samples: rec.wander.samples,
          waitT: r3(Math.max(0, rec.wander.waitT)),
        },
        interrupts: rec.interrupts,
        lastInterrupt: rec.lastInterrupt,
        say: rec.say,
        history: rec.history.slice(-10),
        t: r3(rec.t),
      };
    });
  }

  /** 动作历史（完整的，QA 贴证据用） */
  function history(girl) {
    const rec = recs.get(girl);
    return rec ? rec.history.slice() : [];
  }

  /** 动作名序列（只要名字，QA 对比同种子可复现） */
  function actionSeq(girl) {
    return history(girl).map((h) => h.a + ':' + h.phase);
  }

  return {
    cfg: C,
    girls: girls.map((g) => g.girl),
    updateGirl,
    interrupt,
    giveUp,
    wanderStep,
    ensureWanderPoint,
    state,
    history,
    actionSeq,
    /** 该角色当前徘徊点（回位目标） */
    wanderPoint: (girl) => {
      const rec = recs.get(girl);
      return rec ? { x: r3(rec.wander.x), z: r3(rec.wander.z), has: !!rec.wander.has } : null;
    },
    /** 把徘徊点挪到指定位置（放弃后"回位"目标可以指定，QA 用） */
    setWanderPoint: (girl, x, z) => {
      const rec = recs.get(girl);
      if (!rec) return null;
      rec.wander.x = x;
      rec.wander.z = z;
      rec.wander.has = true;
      return { x, z };
    },
  };
}
