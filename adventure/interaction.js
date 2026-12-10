/**
 * ============================================================
 * 冒险模式 —— 交互选择核心（interaction.js）
 * ============================================================
 * 纯逻辑模块：**不碰 DOM、不 import THREE**，可以直接在 Node 里单测。
 *
 * 背景问题（v1 的 createInteraction3D 只会"取最近的一个"）：
 *   1. NPC 与石碑/拾取物挨近时，谁抢到算谁（按注册顺序）
 *   2. 主线必读交互（石碑/乐台）与随手可捡的碎片，提示样式完全一样
 *   3. 标签穿墙显示（没有遮挡判断）
 *   4. 超范围时标签亮着但不响应（没有一致的可达性反馈）
 *   5. 按下 E 到对话弹出之间没有任何过渡
 * 本模块负责 1（多目标选择）+ 2（优先级）+ 3 的"数值部分"（遮挡降权），
 * 4/5 的视觉部分在 ui3d.js；ui3d 只把本模块产出的数字翻译成标签透明度/缩放/过渡动画。
 *
 * 打分规则（可配）：
 *   rawScore = w.priority * priorityScore
 *            + w.distance * distanceScore
 *            + w.facing   * facingScore
 *   score    = inRange ? rawScore * (1 - occlusionPenalty * occlusionFactor) : 0
 *
 *   priorityScore ：层级权重，主线 1.00 > 支线 0.66 > 拾取 0.33 > 环境 0.10
 *   distanceScore ：1 - dist/radius（半径边缘趋近 0）
 *   facingScore   ：cos(视线夹角) 在 [cutoffDeg, 0°] 上线性归一
 *                    → 正对 1.0，90° 约 0.15，背对 > cutoffDeg 归 0
 *   occlusionFactor：外部（ui3d 的遮挡探测）给的 0~1；完全遮挡乘 0.45（默认 penalty 0.55）
 *
 * 选择规则：
 *   - 只在 inRange 且未 disabled 的候选里选（eligible）
 *   - 按 score 降序，平手时比 priorityScore → dist → 注册顺序（保证确定性）
 *   - 粘滞（stickyMargin）：新目标必须领先当前目标超过阈值才换，避免标签每帧乱跳
 *   - cycle(dir)：在 eligible 里按排名轮换；被玩家轮换过的目标在本帧内保持选中
 *
 * 设计约束（踩过的坑）：
 *   - **所有函数只引用前面已初始化的 const/let**：本文件历史上出现过 TDZ 静默吞错
 *   - anchor 只要求 `{x, y, z}` 形状 → THREE.Vector3 天然满足，不 import THREE 也能用
 *   - state() 返回纯数据（可 JSON 序列化），落选原因给机器码，QA 好断言
 */

/** 优先级层级权重：主线 > 支线 > 拾取 > 环境 */
export const TIER_SCORE = {
  main: 1.0,     // 主线必读：石碑 / 乐台 / 剧情触发点
  side: 0.66,    // 支线：NPC 交谈
  pickup: 0.33,  // 拾取：音符碎片
  ambient: 0.1,  // 环境：纯装饰的可看点
};

/** 打分权重（默认三项和为 1，方便直观看"谁的贡献大"） */
export const DEFAULT_WEIGHTS = { priority: 0.5, distance: 0.32, facing: 0.18 };

/** 默认选项（全部可被 createInteractionCore(opts) / setOptions 覆盖） */
export const DEFAULT_OPTIONS = {
  weights: DEFAULT_WEIGHTS,
  tiers: TIER_SCORE,
  defaultTier: 'side',      // 未声明 tier 的交互点按"支线"算
  defaultRadius: 2.2,       // 未声明 radius 时的交互半径
  occlusionPenalty: 0.55,   // 完全遮挡时分数乘 (1 - 0.55) = 0.45
  stickyMargin: 0.05,       // 换目标所需的领先分差（避免抖动）
  facingCutoffDeg: 100,     // 背对超过该夹角 → 朝向分 0
  maxCandidates: 0,         // 0 = 不限制 state() 里列出的候选数
};

const EPS = 1e-6;

function clamp01(v) {
  if (!Number.isFinite(v)) return 0;
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function num(v, d) {
  return Number.isFinite(v) ? v : d;
}

/** 把 yaw（three.js 约定：前 = (sin yaw, 0, cos yaw)）或 {x,z} 归一成单位朝向 */
function normalizeFacing(facing, yaw) {
  if (facing && Number.isFinite(facing.x) && Number.isFinite(facing.z)) {
    const l = Math.hypot(facing.x, facing.z);
    if (l > EPS) return { x: facing.x / l, z: facing.z / l };
    return null;
  }
  if (Number.isFinite(yaw)) return { x: Math.sin(yaw), z: Math.cos(yaw) };
  return null;
}

/**
 * 创建交互选择核心。
 * @param {object} options 见 DEFAULT_OPTIONS；额外支持 { weights: {priority,distance,facing} }
 * @returns {object} 见下方 return 对象
 */
export function createInteractionCore(options = {}) {
  const opts = options || {};
  const weights = { ...DEFAULT_WEIGHTS, ...(opts.weights || {}) };
  const tiers = { ...TIER_SCORE, ...(opts.tiers || {}) };
  const cfg = { ...DEFAULT_OPTIONS, ...opts, weights, tiers };

  const recs = [];                 // 注册表（保持注册顺序）
  const seqOf = new Map();         // id → 注册序号（用于确定性平手裁决）
  const recById = new Map();       // id → 注册的 rec（annotate 要写 rec.active）
  let seqCounter = 0;

  let selectedId = null;
  let prevSelectedId = null;
  let ranked = [];                 // 上一次 update 的 eligible 候选（已排序，元素是候选对象）
  let candidates = [];             // 上一次 update 的全部候选快照
  let byId = new Map();            // id → 候选对象
  let cycleIndex = 0;
  let cycled = false;
  let frame = 0;
  let nowMs = 0;
  let changed = false;

  /** 注册一个交互点；返回同一个对象（ui3d 会把自己的 label/ring 挂在上面） */
  function register(def) {
    const rec = def || {};
    if (rec.id === undefined || rec.id === null || rec.id === '') {
      rec.id = 'ix_' + (++seqCounter);
    }
    if (seqOf.has(rec.id)) return find(rec.id);      // 同 id 重复注册视为幂等
    seqOf.set(rec.id, seqCounter++);
    if (rec.tier === undefined || rec.tier === null) rec.tier = cfg.defaultTier;
    if (!Number.isFinite(rec.radius)) rec.radius = cfg.defaultRadius;
    // 优先级分数：优先用显式 priority(0~1)，否则查 tier 表
    if (Number.isFinite(rec.priority)) rec._tierScore = clamp01(rec.priority);
    else rec._tierScore = clamp01(num(tiers[rec.tier], tiers[cfg.defaultTier] ?? 0.5));
    rec._seq = seqOf.get(rec.id);
    rec.active = false;
    recs.push(rec);
    recById.set(rec.id, rec);
    return rec;
  }

  function find(id) {
    return recById.get(id) || null;
  }

  function unregister(id) {
    const key = id && id.id ? id.id : id;
    const r = recById.get(key);
    if (!r) return false;
    r.active = false;
    const i = recs.indexOf(r);
    if (i >= 0) recs.splice(i, 1);
    recById.delete(key);
    seqOf.delete(key);
    if (selectedId === key) selectedId = null;
    return true;
  }

  function clear() {
    for (const r of recs) r.active = false;
    recs.length = 0;
    seqOf.clear();
    recById.clear();
    selectedId = null;
    prevSelectedId = null;
    ranked = [];
    candidates = [];
    byId = new Map();
    cycleIndex = 0;
    cycled = false;
    changed = false;
  }

  /** 单个交互点打分（纯函数式，不改 rec） */
  function evaluate(rec, pos, facing, occlusion) {
    const a = rec.anchor || { x: 0, y: 0, z: 0 };
    const dx = num(a.x, 0) - num(pos.x, 0);
    const dy = num(a.y, 0) - num(pos.y, 0);
    const dz = num(a.z, 0) - num(pos.z, 0);
    const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
    const radius = Math.max(EPS, num(rec.radius, cfg.defaultRadius));
    const horiz = Math.hypot(dx, dz);

    let angleDeg = null;
    let facingScore = 1;
    if (facing) {
      if (horiz > EPS) {
        // 视线夹角：cos(角) = 单位朝向 · 单位水平指向
        const rawCos = Math.max(-1, Math.min(1, (dx / horiz) * facing.x + (dz / horiz) * facing.z));
        const cosCut = Math.cos((num(cfg.facingCutoffDeg, 100) * Math.PI) / 180);
        facingScore = clamp01((rawCos - cosCut) / (1 - cosCut));
        angleDeg = (Math.acos(rawCos) * 180) / Math.PI;
      } else {
        facingScore = 1;
        angleDeg = 0;
      }
    }

    const priorityScore = clamp01(num(rec._tierScore, 0.5));
    const disabled = rec.disabled === true;
    const inRange = !disabled && dist <= radius;
    const distanceScore = inRange ? clamp01(1 - dist / radius) : 0;
    const rawScore = inRange
      ? weights.priority * priorityScore + weights.distance * distanceScore + weights.facing * facingScore
      : 0;

    let occ = 0;
    if (typeof occlusion === 'function') {
      try { occ = clamp01(num(occlusion(rec, dist), 0)); } catch (e) { occ = 0; }
    } else if (occlusion && typeof occlusion === 'object') {
      occ = clamp01(num(occlusion[rec.id], 0));
    }
    const score = rawScore * (1 - clamp01(num(cfg.occlusionPenalty, 0.55)) * occ);

    return {
      id: rec.id,
      tier: rec.tier,
      priority: +priorityScore.toFixed(4),
      radius: +radius.toFixed(3),
      dist: +dist.toFixed(3),
      angleDeg: angleDeg === null ? null : +angleDeg.toFixed(2),
      inRange,
      eligible: inRange,
      disabled,
      priorityScore: +priorityScore.toFixed(4),
      distanceScore: +distanceScore.toFixed(4),
      facingScore: +facingScore.toFixed(4),
      occlusionFactor: +occ.toFixed(3),
      rawScore: +rawScore.toFixed(4),   // 遮挡前的分（QA 对比"降权前后"用）
      score: +score.toFixed(4),         // 最终分（遮挡后）
      seq: num(rec._seq, 0),
      rank: -1,
      selected: false,
      reason: disabled ? 'disabled' : (!inRange ? 'out_of_range' : 'lower_score'),
    };
  }

  /** 排序：分数降序 → 优先级降序 → 距离升序 → 注册顺序升序（完全确定） */
  function compare(a, b) {
    if (Math.abs(b.score - a.score) > EPS) return b.score - a.score;
    if (Math.abs(b.priorityScore - a.priorityScore) > EPS) return b.priorityScore - a.priorityScore;
    if (Math.abs(a.dist - b.dist) > EPS) return a.dist - b.dist;
    return a.seq - b.seq;
  }

  /** 把 selectedId 的标记同步回候选/注册对象（update 与 cycle 共用） */
  function annotate() {
    for (const c of candidates) {
      const isSel = c.id === selectedId;
      c.selected = isSel;
      c.active = isSel;
      if (c.disabled) c.reason = 'disabled';
      else if (!c.inRange) c.reason = 'out_of_range';
      else if (isSel) c.reason = 'selected';
      else c.reason = 'lower_score';
      const rec = recById.get(c.id);
      if (rec) rec.active = isSel;   // index.js 的 interactList() 读这个字段
    }
  }

  /**
   * 每帧打分并选出当前最优目标。
   * @param {object} ctx { pos:{x,y,z}, facing?:{x,z}, yaw?:number, occlusion?:{id:factor}|fn, timeMs?, dt? }
   * @returns {object|null} 选中的 rec（与注册时同一个对象）
   */
  function update(ctx = {}) {
    const c = ctx || {};
    frame += 1;
    nowMs = num(c.timeMs, nowMs + num(c.dt, 0) * 1000);
    const pos = c.pos || { x: 0, y: 0, z: 0 };
    const facing = normalizeFacing(c.facing, c.yaw);
    const occlusion = c.occlusion || c.occluded || null;

    const list = [];
    for (const rec of recs) {
      const cand = evaluate(rec, pos, facing, occlusion);
      rec._dist = cand.dist;
      rec._cand = cand;
      list.push(cand);
    }

    const elig = list.filter((x) => x.eligible);
    elig.sort(compare);
    ranked = elig;
    candidates = list;
    byId = new Map(list.map((x) => [x.id, x]));
    for (let i = 0; i < elig.length; i++) elig[i].rank = i;

    prevSelectedId = selectedId;
    let chosen = null;
    if (elig.length) {
      const prevCand = selectedId === null ? null : byId.get(selectedId);
      const prevEligible = prevCand && prevCand.eligible ? prevCand : null;
      if (cycled && prevEligible) {
        chosen = prevEligible;                        // 玩家轮换过的目标：保持不变
      } else if (prevEligible) {
        const best = elig[0];
        chosen = best.score - prevEligible.score > cfg.stickyMargin + EPS ? best : prevEligible;
        if (chosen !== prevEligible) cycled = false;
      } else {
        chosen = elig[0];
        cycled = false;
      }
    }
    if (!chosen) {
      selectedId = null;
      cycleIndex = 0;
      cycled = false;
    } else {
      selectedId = chosen.id;
      const idx = elig.indexOf(chosen);
      cycleIndex = idx < 0 ? 0 : idx;
    }
    annotate();
    changed = prevSelectedId !== selectedId;
    return selectedId === null ? null : find(selectedId);
  }

  /**
   * 在多目标间轮换（默认向后；dir=-1 反向）。
   * 只在 eligible（半径内、未禁用）的候选里按排名轮换；单目标时为空操作。
   * @returns {string|null} 轮换后的目标 id
   */
  function cycle(dir = 1) {
    const n = ranked.length;
    if (n === 0) return null;
    if (n === 1) { selectedId = ranked[0].id; cycled = false; cycleIndex = 0; annotate(); changed = prevSelectedId !== selectedId; return selectedId; }
    const d = dir < 0 ? -1 : 1;
    let i = ranked.findIndex((x) => x.id === selectedId);
    if (i < 0) i = 0;
    const nxt = ranked[(i + d + n) % n];
    selectedId = nxt.id;
    cycleIndex = (i + d + n) % n;
    cycled = true;
    changed = prevSelectedId !== selectedId;
    annotate();
    return selectedId;
  }

  function current() {
    return selectedId === null ? null : find(selectedId);
  }

  function list() {
    return recs.slice();
  }

  function reset() {
    selectedId = null;
    prevSelectedId = null;
    cycleIndex = 0;
    cycled = false;
    changed = false;
    for (const r of recs) r.active = false;
    for (const c of candidates) c.selected = false;
  }

  /** 运行期改权重/阈值（例如 __adv.setParams 联动） */
  function setOptions(patch = {}) {
    const p = patch || {};
    if (p.weights) Object.assign(weights, p.weights);
    if (p.tiers) Object.assign(tiers, p.tiers);
    for (const k of ['defaultTier', 'defaultRadius', 'occlusionPenalty', 'stickyMargin', 'facingCutoffDeg', 'maxCandidates']) {
      if (p[k] !== undefined && Number.isFinite(Number(p[k])) === (typeof DEFAULT_OPTIONS[k] === 'number')) {
        cfg[k] = typeof DEFAULT_OPTIONS[k] === 'number' ? Number(p[k]) : p[k];
      }
    }
    // 重新解析每个 rec 的层级分（tier 表可能变了）
    for (const r of recs) {
      if (!Number.isFinite(r._tierScore) || p.tiers) {
        r._tierScore = Number.isFinite(r.priority)
          ? clamp01(r.priority)
          : clamp01(num(tiers[r.tier], tiers[cfg.defaultTier] ?? 0.5));
      }
    }
    return { weights: { ...weights }, ...cfg };
  }

  /** 全量状态快照（纯数据；落选原因给机器码） */
  function state() {
    const targetCand = selectedId === null ? null : byId.get(selectedId) || null;
    const copy = (x) => ({ ...x });
    const limit = num(cfg.maxCandidates, 0);
    const shown = limit > 0 ? candidates.slice(0, limit) : candidates;
    return {
      hasTarget: !!targetCand,
      targetId: selectedId,
      previousTargetId: prevSelectedId,
      changed: frame > 0 ? changed : false,
      eligibleCount: ranked.length,
      target: targetCand ? copy(targetCand) : null,
      candidates: shown.map(copy),
      rankedIds: ranked.map((x) => x.id),
      cycle: { index: cycleIndex, count: ranked.length, cycled },
      weights: { ...weights },
      options: {
        defaultTier: cfg.defaultTier,
        defaultRadius: cfg.defaultRadius,
        occlusionPenalty: cfg.occlusionPenalty,
        stickyMargin: cfg.stickyMargin,
        facingCutoffDeg: cfg.facingCutoffDeg,
      },
      frame,
      timeMs: Math.round(nowMs),
    };
  }

  return {
    register,
    unregister,
    clear,
    update,
    cycle,
    current,
    find,
    list,
    reset,
    setOptions,
    state,
    /** 当前 eligible（半径内、未禁用）候选数 */
    eligibleCount: () => ranked.length,
    /** 上一次 update 的 eligible 候选（已排序；元素为内部候选对象，只读） */
    ranked: () => ranked.slice(),
  };
}

/** 便捷：按层级名取权重（供外部 UI 显示"主线 1.00"这类文案） */
export function tierScoreOf(tier, tiers = TIER_SCORE) {
  return clamp01(num((tiers || {})[tier], 0));
}
