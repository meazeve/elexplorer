/**
 * ============================================================
 * 判定窗口径唯一真相源（纯常量模块：零 import、零副作用、无逻辑分支）
 * ============================================================
 * 数值 = BASE_WINDOWS × RATIO；各场景只读取导出值，不复制绝对值。
 * 单位：毫秒（adventure / boss 调用方在引用处 /1000 换成秒）。
 * 规格溯源：《统一口径与取景规格.md》第一部分 1.2 / 1.3。
 */

// ① 基准窗（主线缺省，毫秒）——唯一允许写死的一组绝对值
export const BASE_WINDOWS = Object.freeze({
  perfect: 25,   // judge.js 缺省 Perfect 窗
  good: 50,      // judge.js 缺省 Good 窗
  bad: 50,       // 预留：当前引擎只发 Perfect/Good/Miss，bad 边界暂等于 good
  miss: 50,      // 预留：越过 good 即 Miss
});

// ② 各档显式系数（相对 BASE_WINDOWS）。perfect/good 可独立给值，
//    以容纳 boss 那种内部梯度 ≠ 1:2 的档位。
export const RATIO = Object.freeze({
  main:      { perfect: 1.000, good: 1.000 },
  npc: {
    luxi:    { perfect: 0.900, good: 0.900 },
    aliu:    { perfect: 1.300, good: 1.300 },
    lingyue: { perfect: 1.100, good: 1.100 },
  },
  adventure: { perfect: 3.000, good: 3.000 },
  boss:      { perfect: 3.200, good: 3.600 },
  // flick 是"音符类型"修正倍率，不是场景档；留在 judge.js 内，不进 MODE_WINDOWS
  flick:     { perfect: 1.400, good: 1.600 },
});

function round1(n) { return Math.round(n * 10) / 10; }

function derive(base, ratio) {
  const good = round1(base.good * ratio.good);
  return Object.freeze({
    perfect: round1(base.perfect * ratio.perfect),
    good,
    bad: good,
    miss: good,
  });
}

// ③ 推导结果：MODE_WINDOWS[档] = BASE_WINDOWS × RATIO[档]（毫秒）
export const MODE_WINDOWS = Object.freeze({
  main:      derive(BASE_WINDOWS, RATIO.main),
  npc: {
    luxi:    derive(BASE_WINDOWS, RATIO.npc.luxi),
    aliu:    derive(BASE_WINDOWS, RATIO.npc.aliu),
    lingyue: derive(BASE_WINDOWS, RATIO.npc.lingyue),
  },
  adventure: derive(BASE_WINDOWS, RATIO.adventure),
  boss:      derive(BASE_WINDOWS, RATIO.boss),
});

/**
 * 取值函数：按档位取推导窗（毫秒）。
 * @param {string} group 'main'|'npc'|'adventure'|'boss'
 * @param {string} [key] npc 档的少女 key：'luxi'|'aliu'|'lingyue'
 */
export function windowsFor(group, key) {
  if (group === 'npc') return MODE_WINDOWS.npc[key];
  return MODE_WINDOWS[group];
}

// ④ 难度档位表（毫秒）：主线四难度 + 教学关的 Good/Perfect 基础窗（唯一真相源）。
//    难度不再乘入判定窗——难度差异来自谱面密度与下落速度，main.js 只查表、不再乘系数。
//    少女系数（RATIO.npc）仍调制实际窗：实际 Good = TIER_WINDOWS[档].good × RATIO.npc[girl].good。
export const TIER_WINDOWS = Object.freeze({
  tutorial: Object.freeze({ good: 150, perfect: 75 }),
  easy:     Object.freeze({ good: 140, perfect: 70 }),
  normal:   Object.freeze({ good: 120, perfect: 60 }),
  hard:     Object.freeze({ good: 100, perfect: 50 }),
  expert:   Object.freeze({ good: 85,  perfect: 42 }),
});

// ⑤ 移动端触控容差（毫秒）：仅当 deviceMode==='mobile' 时叠加在 Good 窗上；
//    Perfect 由 judge.js 的 good×0.5 派生，自动得到 +5。
export const TOUCH_TOLERANCE_MS = Object.freeze({ good: 10, perfect: 5 });

/**
 * 主线判定 Good 窗（毫秒）＝ TIER_WINDOWS[档].good × RATIO.npc[girl].good（+ 移动端容差）。
 * 纯函数、不读 DOM：deviceMode 由调用方传入（main.js 传 document.body.dataset.deviceMode），
 * 便于 qa 无浏览器断言。tier 缺省回退 normal，girl 缺省按 1.0 处理。
 * @param {string} tier 'tutorial'|'easy'|'normal'|'hard'|'expert'
 * @param {string} girl 'luxi'|'aliu'|'lingyue'
 * @param {string} [deviceMode] 'mobile' 时叠加触控容差
 */
export function judgeWindowFor(tier, girl, deviceMode) {
  const t = TIER_WINDOWS[tier] || TIER_WINDOWS.normal;
  const ratio = (RATIO.npc[girl] || { good: 1 }).good;
  const tol = deviceMode === 'mobile' ? TOUCH_TOLERANCE_MS.good : 0;
  return round1(t.good * ratio + tol);
}
