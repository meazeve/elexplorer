/**
 * ============================================================
 * 冒险模式 —— 第三人称控制器（移动 / 跳跃 / 攀爬）
 * ============================================================
 * 运动学（非物理引擎）：
 *   - 水平速度直接由输入决定（带加/减速平滑）
 *   - 垂直速度受重力积分；落地由 world.groundYAt 判定
 *   - 攀爬：前方射线命中 climbable → 贴面上升
 *
 * 相机：围绕目标的球坐标跟随，鼠标拖拽改偏航，滚轮改距离。
 */

import * as THREE from '../vendor/three.module.js';
import { PARAMS } from './config.js';

// 参数统一从 config.js 读取（运行时可用 __adv.setParams() 覆盖）。
// 这里保留大写别名只是为了少改下方代码；值仍在每次使用时实时读取。
const P = PARAMS;

export function createController({ scene, camera, dom, world, playerObj, hooks = {} }) {
  // hooks（parkour 接入点，全部可选，缺省时行为与此前完全一致）：
  //   groundYAt(x,z)      → number|null  叠加地面（跑酷踏板）
  //   constrain(pos,onGround) → boolean  空气墙水平约束，已就地修改 pos
  //   respawnTarget()     → Vector3|null 覆盖复活点（存档点）
  //   onAction(kind)      → void         动作事件（'jump' | 'land'），供音效层挂接。
  //                         落地只在"上一帧在空中 → 本帧落地"时触发一次，不会每帧播。
  const onAction = typeof hooks.onAction === 'function' ? hooks.onAction : null;
  const emit = (kind) => {
    if (!onAction) return;
    try { onAction(kind); } catch (e) { /* 钩子异常不许影响物理 */ }
  };
  const player = {
    pos: world.spawn.clone(),
    vel: new THREE.Vector3(),
    yaw: Math.PI,               // 面朝 -z（走进世界）
    onGround: true,
    climbing: false,
    speedScale: 1,
  };

  const cameraState = {
    // 注：相机水平朝向已与 player.yaw 同源（锁背模式），此处不再单独维护 yaw
    pitch: P.camPitch,                // 俯角（弧度）
    dist: P.camDist,
    target: new THREE.Vector3(),
  };

  const keys = new Set();
  let dragging = false;
  let lastX = 0;
  let lastY = 0;
  let climbStickyTimer = 0;
  let coyoteTimer = 0;        // 土狼时间：离地后仍可跳跃的剩余秒数
  let jumpBufferTimer = 0;    // 跳跃缓冲：落地前预输入的剩余秒数
  let spaceHeld = false;      // 空格当前是否按住（用于可变跳跃高度）
  let spaceEdge = false;      // 本帧是否有「刚按下空格」（边沿触发：墙跳/起爬）
  let jumpCutDone = false;    // 本次跳跃是否已执行过"松空格减速"
  let destroyed = false;
  /**
   * 输入开关：打歌小游戏（rhythm_stage）激活时由 index.js 关掉，
   * 否则 A/S/D 与 ←↓→ 会把角色带着乱跑（三轨按键和移动键是同一批键）。
   * 关掉只是不接收输入，物理（重力/落地/空气墙）照常跑，退出后一帧即恢复。
   */
  let inputEnabled = true;

  const ray = new THREE.Raycaster();
  const rayDir = new THREE.Vector3();
  const climbMeshes = world.climbables || [];

  // ---------- 输入 ----------
  function onKeyDown(e) {
    const k = (e.key || '').toLowerCase();
    keys.add(k);
    if (k === ' ') {
      e.preventDefault();
      if (!spaceHeld) spaceEdge = true;   // 只有真正的按下沿才标记（忽略长按 repeat）
      spaceHeld = true;
      // 跳跃缓冲：按下瞬间记录，落地后自动起跳（只要还在缓冲窗口内）
      jumpBufferTimer = P.jumpBufferTime;
    }
  }
  function onKeyUp(e) {
    const k = (e.key || '').toLowerCase();
    keys.delete(k);
    if (k === ' ') spaceHeld = false;
  }
  function onBlur() { keys.clear(); }

  function onPointerDown(e) {
    dragging = true;
    lastX = e.clientX;
    lastY = e.clientY;
    dom.setPointerCapture && dom.setPointerCapture(e.pointerId);
  }
  function onPointerMove(e) {
    if (!dragging) return;
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    lastX = e.clientX;
    lastY = e.clientY;
    // 相机锁在角色背后：水平拖拽直接旋转「角色朝向」，垂直拖拽仍改俯仰。
    // 这样角色朝向与相机朝向同源（都来自 player.yaw），不会再有"转身但视角不转"的错位。
    player.yaw -= dx * P.camYawSpeed;
    cameraState.pitch = Math.max(-0.25, Math.min(0.95, cameraState.pitch + dy * P.camPitchSpeed));
  }
  function onPointerUp(e) {
    dragging = false;
    dom.releasePointerCapture && e.pointerId !== undefined && dom.releasePointerCapture(e.pointerId);
  }
  function onWheel(e) {
    cameraState.dist = Math.max(P.camMinDist, Math.min(P.camMaxDist, cameraState.dist + Math.sign(e.deltaY) * 0.8));
    e.preventDefault();
  }

  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', onBlur);
  dom.addEventListener('pointerdown', onPointerDown);
  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', onPointerUp);
  dom.addEventListener('wheel', onWheel, { passive: false });

  // ---------- 攀爬检测 ----------
  function findClimbable() {
    if (!climbMeshes.length) return null;
    // 用四向水平射线探前方是否有可攀爬面
    const origin = new THREE.Vector3(player.pos.x, player.pos.y + 1.0, player.pos.z);
    let best = null;
    for (const yaw of [player.yaw, player.yaw + Math.PI / 2, player.yaw - Math.PI / 2]) {
      rayDir.set(Math.sin(yaw), 0, Math.cos(yaw)).normalize();
      ray.set(origin, rayDir);
      ray.far = 0.9;
      const hits = ray.intersectObjects(climbMeshes, false);
      if (hits.length && hits[0].distance <= 0.9) {
        best = hits[0];
        break;
      }
    }
    return best;
  }

  // ---------- 每帧 ----------
  function update(dt) {
    if (destroyed) return;
    dt = Math.min(dt, 0.05);   // 防止切后台回来一大步
    // 输入禁用期间清空按键集合：既不会移动/跳跃，也不会残留按下状态
    if (!inputEnabled) keys.clear();

    // ---------- 转身 / 相机远近（键位三分法：方向键走位、A/D 转身、W/S 镜头）----------
    // 转身放在移动方向计算之前：按 A/D 转完，方向键的"前"当帧即跟随新朝向。
    if (keys.has('a')) player.yaw += P.turnSpeed * dt;   // 左转
    if (keys.has('d')) player.yaw -= P.turnSpeed * dt;   // 右转（与鼠标右拖方向一致）
    if (keys.has('w')) cameraState.dist -= P.camZoomSpeed * dt;  // 拉近
    if (keys.has('s')) cameraState.dist += P.camZoomSpeed * dt;  // 拉远
    cameraState.dist = Math.max(P.camMinDist, Math.min(P.camMaxDist, cameraState.dist));

    // 「前」方向 = 角色朝向（相机锁在角色背后，二者同源）
    const fwdYaw = player.yaw;
    const forward = new THREE.Vector3(Math.sin(fwdYaw), 0, Math.cos(fwdYaw));
    // 屏幕"右" = forward × up。叉积算得 (-cos, 0, sin)。
    // 原先写成 (cos, 0, -sin) 正好反向，导致 A/D 左右颠倒（用户实测复现）。
    const right = new THREE.Vector3(-Math.cos(fwdYaw), 0, Math.sin(fwdYaw));

    // 输入 → 目标水平速度（只用方向键走位；WASD 已改作转身/镜头）
    let ix = 0;
    let iz = 0;
    if (keys.has('arrowup')) iz += 1;
    if (keys.has('arrowdown')) iz -= 1;
    if (keys.has('arrowleft')) ix -= 1;
    if (keys.has('arrowright')) ix += 1;

    const wish = new THREE.Vector3();
    if (ix || iz) {
      wish.addScaledVector(forward, iz).addScaledVector(right, ix).normalize();
    }
    const sprinting = keys.has('shift');
    const targetSpeed = (sprinting ? P.sprintSpeed : P.moveSpeed) * player.speedScale;

    // 水平速度平滑逼近
    const desiredVX = wish.x * targetSpeed;
    const desiredVZ = wish.z * targetSpeed;
    player.vel.x += (desiredVX - player.vel.x) * Math.min(1, P.accel * dt);
    player.vel.z += (desiredVZ - player.vel.z) * Math.min(1, P.accel * dt);
    if (Math.abs(player.vel.x) < 0.001) player.vel.x = 0;
    if (Math.abs(player.vel.z) < 0.001) player.vel.z = 0;

    // 朝向：由鼠标拖拽直接控制（相机锁背模式），移动不再覆盖角色朝向

    // ---------- 攀爬 ----------
    const climbHit = findClimbable();
    // 粘性刷新：检测到墙就续期（不管是否在地面/空中）
    if (climbHit) climbStickyTimer = P.climbSticky;
    if (climbStickyTimer > 0) climbStickyTimer -= dt;

    if (player.climbing) {
      if (spaceEdge) {
        // 墙跳：攀爬中「再按一次」空格 → 弹开墙面。
        // 必须用按下边沿（spaceEdge）而不是 keys.has(' ')，
        // 否则按住空格起爬的下一帧就会立刻弹开，永远爬不上去。
        const n = climbHit && climbHit.face ? climbHit.face.normal.clone() : new THREE.Vector3(0, 0, 1);
        player.vel.y = P.wallJumpSpeed;
        player.vel.x = n.x * P.wallJumpPush;
        player.vel.z = n.z * P.wallJumpPush;
        player.climbing = false;
        climbStickyTimer = 0;
        jumpBufferTimer = 0;   // 空格已被墙跳消耗，避免再触发普通跳
        emit('jump');
      } else if (!climbHit && climbStickyTimer <= 0) {
        // 彻底脱离墙面：结束攀爬，允许自然下落
        player.climbing = false;
        player.vel.y = Math.min(player.vel.y, 0);
      } else {
        // 保持贴墙：贴靠 + 方向键在墙面上移动（↑上爬 / ↓下滑 / ←→横移）
        if (climbHit) {
          const dist = climbHit.distance;
          if (dist > 0.05) {
            const n = climbHit.face ? climbHit.face.normal.clone() : new THREE.Vector3(0, 0, 1);
            player.pos.addScaledVector(n, -(dist - 0.03));
          }
        }
        let climbVY = 0;
        let climbVXZ = 0;
        if (keys.has('arrowup')) climbVY = P.climbSpeed;
        else if (keys.has('arrowdown')) climbVY = -P.climbDownSpeed;
        if (keys.has('arrowleft')) climbVXZ = -P.moveSpeed * 0.6;
        else if (keys.has('arrowright')) climbVXZ = P.moveSpeed * 0.6;

        player.vel.y = climbVY;
        player.vel.x *= 0.6;
        player.vel.z *= 0.6;
        if (climbVXZ) {
          // 沿角色朝向的左右方向做墙面横移
          const fwd = new THREE.Vector3(Math.sin(player.yaw), 0, Math.cos(player.yaw));
          const right2 = new THREE.Vector3(-fwd.z, 0, fwd.x);
          player.vel.x += right2.x * climbVXZ;
          player.vel.z += right2.z * climbVXZ;
        }
      }
    } else if (!player.onGround && climbHit && spaceHeld && !spaceEdge) {
      // 空中贴墙 + 按住空格 → 进入攀爬（地面按空格永远是跳跃，不会被墙抢按键）
      player.climbing = true;
      jumpBufferTimer = 0;   // 这次空格用于起爬，不再触发跳跃
      const dist = climbHit.distance;
      if (dist > 0.05) {
        const n = climbHit.face ? climbHit.face.normal.clone() : new THREE.Vector3(0, 0, 1);
        player.pos.addScaledVector(n, -(dist - 0.03));
      }
      player.vel.y = 0;
    }

    // ---------- 跳跃 / 重力 ----------
    // 地面高度 = 世界岛面/桥面 与 跑酷踏板 两者取最高（谁在上面站谁）
    // 但「比脚底高出 stepUpHeight 的踏板」不能直接当台阶走上去，必须跳上去。
    let groundY = world.groundYAt(player.pos.x, player.pos.z);
    let onParkourDeck = false;
    if (hooks.groundYAt) {
      const extra = hooks.groundYAt(player.pos.x, player.pos.z);
      if (extra !== null && extra !== undefined && (groundY === null || extra > groundY)) {
        // 只有「不高于脚底 + 可迈台阶高度」的踏板才算地面；
        // 更高的踏板留给跳跃（否则跑酷可以纯走路走过去，跳跃失去意义）
        if (extra <= player.pos.y + P.stepUpHeight) {
          groundY = extra;
          onParkourDeck = true;
        }
      }
    }

    // 计时器衰减
    coyoteTimer = Math.max(0, coyoteTimer - dt);
    jumpBufferTimer = Math.max(0, jumpBufferTimer - dt);
    // 在地面时持续刷新土狼时间（一离地就开始倒计时）
    if (player.onGround) coyoteTimer = P.coyoteTime;

    // 可变跳跃高度：上升途中松开空格 → 削减上升速度（短跳）
    if (!spaceHeld && player.vel.y > 0 && !jumpCutDone && !player.climbing) {
      player.vel.y *= P.jumpCutMultiplier;
      jumpCutDone = true;
    }

    // 跳跃判定：地面 / 土狼时间内 + 有缓冲输入 + 非攀爬。
    // 注意：不再排除「前方有墙」——探索模式里按空格必须优先跳跃，
    // 攀爬只在空中贴墙按住空格时接管（见上方攀爬段）。
    const canJump = (player.onGround || coyoteTimer > 0) && jumpBufferTimer > 0 && !player.climbing;
    if (canJump) {
      player.vel.y = P.jumpSpeed;
      player.onGround = false;
      coyoteTimer = 0;
      jumpBufferTimer = 0;
      jumpCutDone = false;
      emit('jump');
    }
    if (!player.climbing) {
      player.vel.y += P.gravity * dt;
    }
    spaceEdge = false;   // 边沿只在本帧有效（攀爬/跳跃都已消费）

    // ---------- 积分位移 ----------
    const prevX = player.pos.x;
    const prevZ = player.pos.z;
    player.pos.x += player.vel.x * dt;
    player.pos.z += player.vel.z * dt;
    player.pos.y += player.vel.y * dt;

    // 高踏板当墙：目标点踏板顶面比脚底高出 stepUpHeight 以上时，
    // 撤销本帧水平位移。否则玩家会「走进」悬空踏板内部再被顶上去（跑酷直接走路通关）。
    if (hooks.groundYAt) {
      const deckNext = hooks.groundYAt(player.pos.x, player.pos.z);
      if (deckNext !== null && deckNext !== undefined && deckNext - player.pos.y > P.stepUpHeight) {
        player.pos.x = prevX;
        player.pos.z = prevZ;
        player.vel.x = 0;
        player.vel.z = 0;
      }
    }

    // ---------- 空气墙（岛内约束，岛间走廊放行；踩踏板时让行）----------
    // 位移后、落地前判定：玩家在岛面上且不在踏板/走廊上时才推回岛缘。
    if (hooks.constrain) hooks.constrain(player.pos, player.onGround, onParkourDeck);

    // 在最终水平位置重新查询支撑，避免离开边缘后仍踩在上一帧的平台上。
    let landingY = world.groundYAt(player.pos.x, player.pos.z);
    if (hooks.groundYAt) {
      const deck = hooks.groundYAt(player.pos.x, player.pos.z);
      if (deck != null && deck <= player.pos.y + P.stepUpHeight && (landingY == null || deck > landingY)) landingY = deck;
    }
    const standingY = landingY == null ? -Infinity : landingY;

    // 落地
    if (player.pos.y <= standingY && player.vel.y <= 0) {
      const wasAirborne = !player.onGround;      // 必须在置位之前取：落地音效只认"空中→地面"这一瞬
      player.pos.y = standingY;
      player.vel.y = 0;
      player.onGround = true;
      player.climbing = false;
      jumpCutDone = false;                        // 落地后重置"松空格减速"标记，下次跳跃可再次触发
      if (wasAirborne) emit('land');
    } else if (player.pos.y > standingY + 0.02) {
      player.onGround = false;
    }

    // 坠落重生
    if (player.pos.y < P.fallResetY) {
      respawn();
    }

    // ---------- 同步到显示对象 ----------
    if (playerObj) {
      playerObj.position.copy(player.pos);
      playerObj.rotation.y = player.yaw;
      // 注意：不要在这里强制 visible = true。
      // 玩家换成带动画模型后会把胶囊体 visible 设 false，
      // 但主循环每帧覆盖成 true，导致"黑色圆柱体"和动画模型同时显示（用户实测）。
      // 可见性由加载逻辑决定，这里只在胶囊体本身没被外部禁用时保持原状。
      if (playerObj.userData.__hiddenByModel) playerObj.visible = false;
    }

    // ---------- 相机（锁在角色正后方，朝向与角色朝向同源） ----------
    cameraState.target.set(player.pos.x, player.pos.y + 1.35, player.pos.z);
    const cp = cameraState.pitch;
    const cd = cameraState.dist;
    const camYaw = player.yaw;
    const cx = cameraState.target.x - Math.sin(camYaw) * Math.cos(cp) * cd;
    const cz = cameraState.target.z - Math.cos(camYaw) * Math.cos(cp) * cd;
    const cy = cameraState.target.y + Math.sin(cp) * cd;
    camera.position.lerp(new THREE.Vector3(cx, cy, cz), Math.min(1, 10 * dt));
    camera.lookAt(cameraState.target);
  }

  function respawn() {
    // 复活点：优先用 parkour 记录的存档点（服务跑酷），否则回出生点
    const target = (hooks.respawnTarget && hooks.respawnTarget()) || world.spawn;
    player.pos.copy(target);
    player.vel.set(0, 0, 0);
    player.onGround = true;
    player.climbing = false;
  }

  /** 调试/测试：传送到指定坐标 */
  function teleport(x, y, z) {
    player.pos.set(x, y, z);
    player.vel.set(0, 0, 0);
    player.onGround = false;
    player.climbing = false;
  }

  /**
   * 调试/测试：按固定步长推进物理若干帧（确定性，不依赖真实帧率）。
   * 低帧率环境下 wait 2 秒可能只推进 0.3 秒模拟时间，用它才能可靠验证物理。
   * @param {number} frames 帧数
   * @param {number} dt 每帧步长（秒），默认 1/60
   */
  function step(frames = 1, dt = 1 / 60) {
    const n = Math.max(0, Math.min(100000, Math.floor(frames)));
    const h = Math.max(0.0001, Math.min(0.1, Number(dt) || 1 / 60));
    for (let i = 0; i < n; i++) update(h);
    return { frames: n, simulatedSeconds: +(n * h).toFixed(3) };
  }

  function state() {
    return {
      pos: { x: +player.pos.x.toFixed(3), y: +player.pos.y.toFixed(3), z: +player.pos.z.toFixed(3) },
      vel: { x: +player.vel.x.toFixed(2), y: +player.vel.y.toFixed(2), z: +player.vel.z.toFixed(2) },
      onGround: player.onGround,
      climbing: player.climbing,
      coyote: +coyoteTimer.toFixed(3),
      jumpBuffer: +jumpBufferTimer.toFixed(3),
      yaw: +player.yaw.toFixed(3),
      inputEnabled,          // 打歌关期间为 false（移动/跳跃输入被暂停）
      cam: { yaw: +player.yaw.toFixed(3), pitch: +cameraState.pitch.toFixed(3), dist: cameraState.dist },
    };
  }

  function dispose() {
    destroyed = true;
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('keyup', onKeyUp);
    window.removeEventListener('blur', onBlur);
    dom.removeEventListener('pointerdown', onPointerDown);
    window.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('pointerup', onPointerUp);
    dom.removeEventListener('wheel', onWheel);
    keys.clear();
  }

  return {
    update,
    step,
    state,
    respawn,
    teleport,
    player,
    dispose,
    // 供测试：模拟按键（空格走与真实键盘同一套按下逻辑：跳跃缓冲 + 边沿）
    press: (k) => {
      const key = String(k).toLowerCase();
      if (key === ' ') {
        if (!spaceHeld) spaceEdge = true;
        spaceHeld = true;
        jumpBufferTimer = P.jumpBufferTime;
      }
      keys.add(key);
    },
    release: (k) => {
      const key = String(k).toLowerCase();
      if (key === ' ') spaceHeld = false;
      keys.delete(key);
    },
    setCamera: (yaw, pitch, dist) => {
      // 相机锁背模式下，yaw 就是角色朝向；保持 setCamera 语义（QA 用它设面朝方向）。
      if (yaw !== undefined) player.yaw = yaw;
      if (pitch !== undefined) cameraState.pitch = pitch;
      if (dist !== undefined) cameraState.dist = Math.max(P.camMinDist, Math.min(P.camMaxDist, dist));
    },
    /** 开关移动/跳跃输入（打歌关用）。关闭时不会残留按键状态。 */
    setInputEnabled: (on) => {
      inputEnabled = on !== false;
      if (!inputEnabled) keys.clear();
      return inputEnabled;
    },
    inputEnabled: () => inputEnabled,
  };
}
