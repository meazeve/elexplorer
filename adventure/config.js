/**
 * ============================================================
 * 冒险模式 —— 交互参数总表（config.js）
 * ============================================================
 * 单一来源（single source of truth）：所有移动速度、碰撞阈值、
 * 交互半径、相机参数都放这里，改一个数字全场景生效。
 *
 * 运行时覆盖（不改代码即可调参）：
 *   window.__adv.setParams({ moveSpeed: 6, pickupRange: 2.5 })
 *   window.__adv.getParams()
 * 覆盖值存 localStorage['bn_adv_params']，刷新后保留。
 */

const STORAGE_KEY = 'bn_adv_params';

/** 默认参数（原值来自各模块，集中后保持行为不变） */
export const DEFAULTS = {
  // ---- 移动 ----
  moveSpeed: 4.2,          // 常规移动速度 m/s
  sprintSpeed: 7.0,        // 冲刺速度 m/s
  accel: 22,               // 加/减速平滑系数
  turnLerp: 0.18,          // 转向平滑（0~1，越大转得越快）

  // ---- 跳跃 / 重力 ----
  jumpSpeed: 6.4,          // 起跳初速度 m/s
  gravity: -18,            // 重力加速度 m/s²
  fallResetY: -14,         // 低于该高度自动重生
  coyoteTime: 0.1,         // 离地后仍可跳跃的宽容时间 s（土狼时间）
  jumpBufferTime: 0.12,    // 落地前预输入跳跃的缓冲时间 s
  jumpCutMultiplier: 0.45, // 空格提前松开时，上升速度乘以此系数（可变跳跃高度）
  stepUpHeight: 0.3,       // 可直接迈上的台阶高度；更高的跑酷踏板必须跳上去

  // ---- 攀爬 ----
  climbSpeed: 2.6,         // 贴墙上升速度 m/s
  climbDownSpeed: 3.2,     // 贴墙下滑速度 m/s（比上升快，重力自然加速）
  climbSticky: 0.35,       // 离墙后粘滞时间 s（增大，松手后仍可短暂贴墙）
  climbReach: 0.62,        // 前方射线长度（碰撞检测阈值）
  wallJumpSpeed: 7.2,      // 墙跳初速度 m/s
  wallJumpPush: 5.5,       // 墙跳水平推力（离墙方向）m/s

  // ---- 碰撞体 ----
  playerRadius: 0.34,      // 玩家半径 m
  playerHeight: 1.7,       // 玩家身高 m

  // ---- 交互 ----
  pickupRange: 1.8,        // 拾取半径 m
  interactRadius: 2.2,     // 通用交互（NPC/石碑）半径 m
  npcSenseRadius: 5.0,     // NPC 感知半径 m
  npcTalkRadius: 2.4,      // NPC 触发对话半径 m
  npcNoticeTime: 0.55,     // NPC 注意到玩家的过渡时间 s
  npcCooldown: 6.0,        // NPC 对话后冷却 s

  // ---- 相机 ----
  camFov: 58,
  camPitch: 0.32,          // 初始俯角 rad
  camDist: 8.0,            // 初始距离 m（拉远：视野更大、角色不挡视线）
  camMinDist: 2.2,
  camMaxDist: 16,          // 滚轮可继续拉远的上限
  camYawSpeed: 0.0042,     // 拖拽灵敏度
  camPitchSpeed: 0.0032,
  turnSpeed: 2.6,          // A/D 转身角速度 rad/s（约 2.4 秒转一圈）
  camZoomSpeed: 7.0,       // W/S 相机远近速度 m/s

  // ---- 世界 ----
  extDensity: 12,          // 3D 扩展密度
  extVisibleRadius: 62,    // 视距剔除半径 m
};

/** 读取用户覆盖值 */
function loadOverrides() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const o = JSON.parse(raw);
    return (o && typeof o === 'object') ? o : {};
  } catch (e) { return {}; }
}

/** 当前生效参数（默认值 + 用户覆盖） */
export const PARAMS = { ...DEFAULTS, ...loadOverrides() };

/** 运行时修改参数（部分生效需重建，例如 extDensity） */
export function setParams(patch = {}) {
  let changed = false;
  for (const [k, v] of Object.entries(patch)) {
    if (!(k in DEFAULTS)) continue;
    const n = Number(v);
    if (!Number.isFinite(n)) continue;
    if (PARAMS[k] !== n) { PARAMS[k] = n; changed = true; }
  }
  if (changed) {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(PARAMS)); } catch (e) { /* 忽略 */ }
  }
  return { ...PARAMS };
}

/** 恢复默认 */
export function resetParams() {
  for (const k of Object.keys(DEFAULTS)) PARAMS[k] = DEFAULTS[k];
  try { localStorage.removeItem(STORAGE_KEY); } catch (e) { /* 忽略 */ }
  return { ...PARAMS };
}

/** 只读快照（给诊断口） */
export function getParams() { return { ...PARAMS }; }
