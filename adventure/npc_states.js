/**
 * ============================================================
 * 冒险模式 —— NPC 状态机（FSM）
 * ============================================================
 * 参考《Game Programming Patterns》的状态模式：
 * 每个 NPC 在有限状态间迁移，状态自己决定"何时迁移 + 每帧做什么"。
 *
 * 状态：
 *   idle     原地轻微呼吸 + 低频微动作 + 岛内徘徊；玩家进入感知半径 → notice；情绪追击条件满足 → pursuit
 *   notice   面向玩家（0.5s）→ 若玩家更近则 talk，否则回 idle
 *   pursuit  情绪追击：朝玩家走去（但绝不离开自己的岛），进入对话半径 → talk
 *            · 速度按距离分段（近慢远快）
 *            · 贴到领地边界不硬停，沿边界切向滑移
 *            · 玩家站着不动超过 N 秒 → 放弃（手到嘴边又放下）→ return
 *   return   放弃追击后走回自己的徘徊点 → idle
 *   talk     停下动作，等待对话结束（由外部 dialogue.close 通知）→ cooldown
 *   cooldown 冷却，期间不再主动搭话 → idle（并缓慢走回原位）
 *
 * 两条硬规则（用户 2026-11-16 要求）：
 *   1) "角色活起来，但离不开岛屿" —— 每个 NPC 被限制在自己岛的领地圆内，
 *      追击也不会跨岛。island 由 world.islands 按初始站位就近匹配。
 *   2) "某个情绪状态会追着主角发起对话" —— 通过 emotionOf() 提供门控值，
 *      当（喜悦或悲伤门控高）且亲密度达标时进入 pursuit。
 *
 * 2026-11-17 行为层拆分：
 *   微动作 / 视线 / 徘徊采样 / 边界切向滑移 / 追击速度分段 全部搬进 `npc_behavior.js`（纯逻辑、零 THREE 依赖）。
 *   本文件只保留状态机骨架，并且**只通过行为层返回的偏移量**去改 obj，
 *   绝不直接写死 obj 的位置细节 —— 两处抢写同一个 obj 一定互相覆盖。
 *
 * 兼容性：createNpcFsm({ npcList, onTalk }) 的旧调用完全不变；
 *         新增的 world / emotionOf / chaseWhen / onSay / behaviorSeed 都是可选参数。
 */

import { PARAMS } from './config.js';
import {
  createNpcBehavior,
  chaseSpeed,
  slideAlongBoundary,
  isInsideTerritory,
  territoryRadius,
  TERRITORY_RATIO,
  normAngle,
} from './npc_behavior.js';

// 半径与时长统一由 config.js 提供（__adv.setParams 可调）
const SENSE_RADIUS = () => PARAMS.npcSenseRadius;      // 感知半径
const TALK_RADIUS = () => PARAMS.npcTalkRadius;        // 触发对话半径
const NOTICE_TIME = () => PARAMS.npcNoticeTime;        // 注意到你的过渡时长
const COOLDOWN_TIME = () => PARAMS.npcCooldown;        // 对话后冷却

// ---- 追击可调参数（不进 config.js，避免污染调参表；行为和开关见 state()）----
const CHASE = {
  speed: 1.75,            // 追击基础速度 m/s（实际速度由 chaseSpeed(距离) 分段给出）
  homeRatio: TERRITORY_RATIO,  // 领地半径 = 岛半径 × 该比例（绝不踩到岛缘外）
  maxSeconds: 14,         // 单次追击最长时长 s，超时退出（避免死缠）
  giveUpDist: 16,         // 玩家超出该距离放弃追击
  talkFactor: 1.15,       // 对话半径放宽系数（追击时用，避免"追不上"）
};

/** 默认追击门槛：喜悦或悲伤被触发 + 亲密度达标。可被 chaseWhen 覆盖。 */
function defaultChaseWhen(emo) {
  if (!emo) return false;
  const delight = Number(emo.delight) || 0;   // 门控 0~1
  const sorrow = Number(emo.sorrow) || 0;
  const intimacy = Number(emo.intimacy) || 0; // 0~100
  const happyToShare = delight >= 0.55 && intimacy >= 45;
  const sadToLean = sorrow >= 0.6 && intimacy >= 55;
  return happyToShare || sadToLean;
}

/** 就近匹配 NPC 所属岛（作为不可逾越的领地） */
function findIsland(world, pos) {
  const islands = (world && world.islands) || [];
  let best = null;
  let bestD = Infinity;
  for (const isl of islands) {
    const d = Math.hypot(pos.x - isl.pos[0], pos.z - isl.pos[2]);
    if (d < bestD) { bestD = d; best = isl; }
  }
  return best;
}

export function createNpcFsm({ npcList, onTalk, world, emotionOf, chaseWhen, onSay, behaviorSeed, behaviorCfg }) {
  const items = npcList.map((n) => ({
    girl: n.girl,
    obj: n.obj,
    baseY: n.pos.y,
    homeX: n.pos.x,
    homeZ: n.pos.z,
    island: findIsland(world, n.pos),
    homeYaw: Math.PI,        // 初始朝向（行为层的"原位朝向"基准）
    state: 'idle',
    t: 0,
    yaw: Math.PI,
    cooldown: 0,
    chaseT: 0,
    // ---- 放弃判定的两个计时（语义必须分开，否则会误伤/漏判）----
    // playerStationaryT: 玩家连续静止了多久（任意状态都累加；玩家一动立刻清零）
    // chaseSessionT   : 这次"追击会话"持续了多久（pursuit + 被拒后的冷却空档都算）
    // 放弃条件 = 两者都 >= giveUpAfterStill。只看前者会在 pursuit 刚触发时秒放弃；
    // 只看后者会把"震荡冷却"的时间漏掉（实测 8s 只累计到 2.72s，永远不触发）。
    playerStationaryT: 0,
    chaseSessionT: 0,
    afterReject: false,      // 上一帧是因为"够得着但开不了口"退回 idle 的
    prevPlayerX: undefined,
    prevPlayerZ: undefined,
    returnT: 0,              // return 状态已走多久
    slid: false,             // 上一帧是否发生了"沿边界切向滑移"
    off: { x: 0, y: 0, z: 0 }, // 行为层上一帧叠加的偏移（每帧开头要减回去，否则会累积漂移）
    lastTransition: null,
  }));

  const gate = typeof chaseWhen === 'function' ? chaseWhen : defaultChaseWhen;
  const readEmotion = typeof emotionOf === 'function' ? emotionOf : () => null;

  // ---------- 行为层（微动作 / 视线 / 徘徊 / 滑移 / 速度分段）----------
  // 注意：这个 const 必须在使用它的函数**之前**声明；TDZ 问题踩过两次，别挪到下面去。
  const behavior = createNpcBehavior({
    npcs: items.map((it) => ({ girl: it.girl, island: it.island, homeYaw: it.homeYaw })),
    seed: behaviorSeed || 'npc-behavior-v1',
    cfg: behaviorCfg || {},
  });
  const BCFG = behavior.cfg;
  const sayLog = [];        // 放弃时的"话没说出口"事件（台词由外部 onSay 注入，不新增文案）

  /** 把 NPC 限制在领地圆内（岛内），返回是否发生夹取 */
  function clampToIsland(it) {
    if (!it.island) return false;
    const cx = it.island.pos[0];
    const cz = it.island.pos[2];
    const R = (it.island.radius || 6) * CHASE.homeRatio;
    const dx = it.obj.position.x - cx;
    const dz = it.obj.position.z - cz;
    const d = Math.hypot(dx, dz);
    if (d > R && d > 1e-4) {
      it.obj.position.x = cx + dx / d * R;
      it.obj.position.z = cz + dz / d * R;
      return true;
    }
    return false;
  }

  /**
   * 朝目标走一步（受领地约束，越界时沿边界切向滑移而不是硬停）。
   * 手感与空气墙的"沿墙滑行"一致：只吃掉径向法向分量，保留切向分量。
   */
  function moveToward(it, tx, tz, speed, dt) {
    const dx = tx - it.obj.position.x;
    const dz = tz - it.obj.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 1e-4) return { moved: 0, slid: false };
    const step = Math.min(speed * dt, dist);
    const res = slideAlongBoundary(
      { x: it.obj.position.x, z: it.obj.position.z },
      { x: (dx / dist) * step, z: (dz / dist) * step },
      it.island,
      CHASE.homeRatio,
    );
    it.obj.position.x = res.x;
    it.obj.position.z = res.z;
    it.slid = !!res.slid;
    clampToIsland(it);          // 兜底（保险丝，正常路径下不会触发）
    it.obj.position.y = it.baseY; // 始终贴着自己岛面
    return { moved: step, slid: !!res.slid, tangentKept: res.tangentKept };
  }

  /** 追击一步：速度按距离分段（近慢远快） */
  function chaseToward(it, dx, dz, dist, dt) {
    if (dist < 1e-4) return;
    const speed = chaseSpeed(dist, BCFG.chaseSpeedSegments);
    moveToward(it, it.obj.position.x + dx, it.obj.position.z + dz, speed, dt);
  }

  /** 面向玩家平滑转向（只改逻辑 yaw，真正写 rotation 在每帧末尾统一做） */
  function face(it, dx, dz, dt, rate = 8) {
    const targetYaw = Math.atan2(dx, dz);
    const diff = normAngle(targetYaw - it.yaw);
    it.yaw += diff * Math.min(1, rate * dt);
  }

  /** 缓慢转回原位朝向（玩家离开后用；速率远低于 face，所以是"缓慢转回"） */
  function faceHome(it, dt, rate = 0.9) {
    const diff = normAngle(it.homeYaw - it.yaw);
    it.yaw += diff * Math.min(1, rate * dt);
  }

  /** 状态迁移：统一记录来源/去向，并**立即打断**正在播的微动作（不留僵帧） */
  function transition(it, next, reason) {
    const prev = it.state;
    if (prev === next) return false;
    const at = +it.t.toFixed(2);          // 先取时间再清零，否则 at 永远是 0
    it.state = next;
    it.t = 0;
    it.lastTransition = { from: prev, to: next, reason: String(reason || ''), at };
    behavior.interrupt(it.girl, 'state:' + next);
    return true;
  }

  /**
   * 放弃判定的计时（每帧、每个 NPC 都跑，**必须在状态分支之前**）。
   *
   * 为什么拆成两个量（2026-11-17 第二版修复）：
   *   · 只用"玩家静止时长" → pursuit 刚触发时该值可能已经很大（玩家早就在站着），
   *     于是第一帧就放弃，NPC 根本没去追 → 误伤。
   *   · 只用"追击会话时长" → 被拒后回 idle 冷却的那 1.5s 不计时，
   *     实测 8 秒真实时间只累计到 2.72s，永远到不了 3s → 漏判（dev-adventure 的场景）。
   *   所以：静止时长看"玩家动没动"，会话时长看"她还在不在尝试"，两者都达标才放弃。
   */
  function tickStillAndSession(it, dt, playerPos) {
    const px = Number(playerPos && playerPos.x) || 0;
    const pz = Number(playerPos && playerPos.z) || 0;
    if (it.prevPlayerX === undefined) { it.prevPlayerX = px; it.prevPlayerZ = pz; }
    const moved = Math.hypot(px - it.prevPlayerX, pz - it.prevPlayerZ);
    const speed = dt > 0 ? moved / dt : 0;
    it.prevPlayerX = px;
    it.prevPlayerZ = pz;
    if (speed > BCFG.playerStillSpeed) {
      // 玩家动了：静止计时、会话计时、被拒标记全部作废
      it.playerStationaryT = 0;
      it.chaseSessionT = 0;
      it.afterReject = false;
    } else {
      it.playerStationaryT += dt;
    }
    // 会话计时：追击中，或"因够得着但开不了口而暂时退回 idle"的冷却空档，都算在同一次尝试里
    if (it.state === 'pursuit' || (it.state === 'idle' && it.afterReject)) {
      it.chaseSessionT += dt;
    } else if (it.state !== 'pursuit') {
      it.chaseSessionT = 0;
    }
  }

  /** 是否该放弃了：玩家确实不动 + 她确实已经尝试了足够久 */
  function shouldGiveUp(it) {
    return it.playerStationaryT >= BCFG.giveUpAfterStill && it.chaseSessionT >= BCFG.giveUpAfterStill;
  }

  /** 玩家是否在追击中站着不动（旧接口保留：给外部/诊断用，返回布尔） */
  function trackPlayerStill(it, dt, playerPos) {
    tickStillAndSession(it, dt, playerPos);
    return it.playerStationaryT >= BCFG.giveUpAfterStill;
  }

  /** 退出追击。原因 is 'player_still' 时才是"放弃"：手到嘴边又放下 + 走回徘徊点 */
  function exitPursuit(it, reason) {
    it.chaseT = 0;
    it.playerStationaryT = 0;    // 两个计时一起清：这次尝试结束了，下次从零开始
    it.chaseSessionT = 0;
    it.afterReject = false;
    it.slid = false;
    behavior.interrupt(it.girl, 'pursuit_exit:' + reason);
    if (reason === 'player_still') {
      // 顺序很重要：先切状态（apply 打断），再触发手势 ——
      // 反过来的话 transition() 里的 interrupt 会把手势当场掐掉（实测踩过）。
      transition(it, 'return', reason);
      it.returnT = 0;
      it.cooldown = BCFG.giveUpCooldown;   // 放弃后的冷静期：别 3 秒一次反复拉扯
      const say = behavior.giveUp(it.girl, reason);
      behavior.ensureWanderPoint(it.girl, it.island);
      if (say) {
        sayLog.push({ girl: it.girl, ...say });
        if (sayLog.length > 20) sayLog.shift();
        if (typeof onSay === 'function') {
          try { onSay(it.girl, say); } catch (e) { /* 外部台词 hook 失败不许影响行为层 */ }
        }
      }
    } else {
      transition(it, 'idle', reason);
      it.cooldown = 1.0;
    }
  }

  /** 外部通知：某人的对话结束了 */
  function notifyTalkEnd(girl) {
    const it = items.find((n) => n.girl === girl);
    if (!it) return;
    transition(it, 'cooldown', 'talk_end');
    it.t = 0;
    it.cooldown = COOLDOWN_TIME();
    it.cooldownUntil = Date.now() + COOLDOWN_TIME() * 1000;
  }

  function update(dt, playerPos, tGlobal, dialogueOpen) {
    const emo = readEmotion();
    for (const it of items) {
      it.t += dt;

      // ---- 每帧开头把上一帧的行为偏移减回去：让 obj.position 回到"逻辑位置" ----
      // 不减会累积：偏移量每帧重新算，叠加到位置上就变成了永久漂移。
      it.obj.position.x -= it.off.x;
      it.obj.position.y -= it.off.y;
      it.obj.position.z -= it.off.z;
      it.off.x = 0;
      it.off.y = 0;
      it.off.z = 0;

      const dx = playerPos.x - it.obj.position.x;
      const dz = playerPos.z - it.obj.position.z;
      const dist = Math.hypot(dx, dz);

      // ---- 放弃计时（必须早于所有状态分支，否则会被早退吞掉）----
      tickStillAndSession(it, dt, playerPos);
      if (it.state !== 'idle') it.afterReject = false;   // 只要离开 idle，被拒标记就失效

      switch (it.state) {
        case 'idle': {
          it.obj.position.y = it.baseY;
          if (it.cooldown > 0) { it.cooldown -= dt; break; }   // 冷却中不主动搭话
          // 情绪追击优先于普通 notice
          if (!dialogueOpen && gate(emo) && dist < SENSE_RADIUS() * 2.2 && dist > 0.1) {
            transition(it, 'pursuit', 'emotion');
            it.chaseT = 0;
            // 注意：这里**不要**清任何计时。玩家静止/会话时长由 tickStillAndSession 统一维护，
            // 在进入 pursuit 时清零会导致"震荡多少次都到不了阈值"（2026-11-17 修）。
            // 玩家静止时长要跨"pursuit↔idle 振荡"累计，否则永远到不了放弃阈值（2026-11-17 修）。
            it.prevPlayerX = Number(playerPos.x) || 0;
            it.prevPlayerZ = Number(playerPos.z) || 0;
            break;
          }
          if (!dialogueOpen && dist < SENSE_RADIUS()) {
            transition(it, 'notice', 'sensed');
            break;
          }
          // ---- 领地徘徊：玩家不在附近时才闲逛（岛内随机点，越界沿边界切向滑移）----
          const w = behavior.wanderStep(it.girl, dt, {
            pos: { x: it.obj.position.x, z: it.obj.position.z },
            island: it.island,
          });
          if (w && w.target && it.island) {
            const r = moveToward(it, w.target.x, w.target.z, BCFG.wanderSpeed, dt);
            if (r && r.moved > 0) face(it, w.target.x - it.obj.position.x, w.target.z - it.obj.position.z, dt, 3.0);
          } else {
            faceHome(it, dt);          // 站住时缓慢转回原位朝向
          }
          break;
        }
        case 'notice': {
          face(it, dx, dz, dt);
          it.obj.position.y = it.baseY + 0.02;   // 注意到你：身子微微立起来
          if (it.t >= NOTICE_TIME()) {
            if (dist < TALK_RADIUS() && !dialogueOpen) {
              const started = onTalk ? onTalk(it.girl) !== false : false;
              if (started) { transition(it, 'talk', 'notice_talk'); }
              else { transition(it, 'idle', 'talk_rejected'); it.cooldown = 1.2; }
            } else if (!dialogueOpen && gate(emo) && dist < CHASE.giveUpDist) {
              // 注意到了但还在对话半径外：情绪达标就主动追过去，而不是一直站桩
              transition(it, 'pursuit', 'notice_emotion');
              it.chaseT = 0;
              // 同上：不清零计时（跨振荡累计，否则放弃判定永远不触发）
              it.prevPlayerX = Number(playerPos.x) || 0;
              it.prevPlayerZ = Number(playerPos.z) || 0;
            } else if (dist >= SENSE_RADIUS()) {
              transition(it, 'idle', 'lost_interest');
            }
          }
          break;
        }
        case 'pursuit': {
          it.chaseT += dt;
          face(it, dx, dz, dt);
          // 追击被打断：玩家走太远 / 超时 / 对话已被别人开启 / 情绪门控消失
          if (dialogueOpen || dist > CHASE.giveUpDist || it.chaseT > CHASE.maxSeconds || !gate(emo)) {
            exitPursuit(it, dialogueOpen ? 'dialogue_open'
              : dist > CHASE.giveUpDist ? 'player_far'
                : it.chaseT > CHASE.maxSeconds ? 'timeout' : 'gate_lost');
            break;
          }
          // ---- 玩家静止 + 尝试够久 → 放弃（手到嘴边又放下）----
          // 这段必须放在 `dist < talkR` 之前：否则"追到对话半径但开不了口"会直接早退回 idle，
          // 永远走不到放弃分支（dev-adventure 报的 bug，2026-11-17 修）。
          const giveUpNow = shouldGiveUp(it);
          const talkR = TALK_RADIUS() * CHASE.talkFactor;
          if (dist < talkR) {
            const started = onTalk ? onTalk(it.girl) !== false : false;
            if (started) {
              it.playerStationaryT = 0;            // 真开上对话了：计时作废
              it.chaseSessionT = 0;
              it.afterReject = false;
              transition(it, 'talk', 'pursuit_arrive');
              it.obj.position.y = it.baseY;
            } else if (giveUpNow) {
              // 够得着但一直开不了口（对话冷却/别人在对话）+ 玩家也没动 → 放弃，别原地死贴
              exitPursuit(it, 'player_still');
            } else {
              // 先退回 idle 喘一口，但**保留会话计时**（afterReject），下次追击继续累计
              transition(it, 'idle', 'talk_rejected');
              it.afterReject = true;
              it.cooldown = 1.5;
            }
            break;
          }
          // ---- 够不着（玩家在领地外 / 隔着边界）：同样按双计时判定 ----
          if (giveUpNow) {
            exitPursuit(it, 'player_still');
            break;
          }
          chaseToward(it, dx, dz, dist, dt);
          break;
        }
        case 'return': {
          it.returnT += dt;
          const wp = behavior.wanderPoint(it.girl);
          const tx = wp ? wp.x : it.homeX;
          const tz = wp ? wp.z : it.homeZ;
          const rdx = tx - it.obj.position.x;
          const rdz = tz - it.obj.position.z;
          const rd = Math.hypot(rdx, rdz);
          if (rd > 0.06) {
            moveToward(it, tx, tz, BCFG.returnSpeed, dt);
            face(it, rdx, rdz, dt, 4.0);
          } else {
            transition(it, 'idle', 'returned');
            // 保留放弃时设的冷静期（不要覆盖成 1 秒，否则刚放弃就又扑上来）
            it.cooldown = Math.max(it.cooldown, 1.0);
            break;
          }
          if (it.returnT > BCFG.returnMaxSeconds) {
            transition(it, 'idle', 'return_timeout');
            it.cooldown = Math.max(it.cooldown, 1.0);
          }
          it.obj.position.y = it.baseY;
          break;
        }
        case 'talk': {
          face(it, dx, dz, dt);
          it.obj.position.y = it.baseY;
          if (!dialogueOpen) {
            transition(it, 'cooldown', 'talk_closed');
            it.cooldownUntil = Date.now() + COOLDOWN_TIME() * 1000;
          }
          break;
        }
        case 'cooldown': {
          it.obj.position.y = it.baseY;
          // 缓慢走回自己的原位（仍在岛内），让"活起来"的角色会归位
          const hd = Math.hypot(it.homeX - it.obj.position.x, it.homeZ - it.obj.position.z);
          if (hd > 0.05) {
            moveToward(it, it.homeX, it.homeZ, BCFG.returnSpeed, dt);
            face(it, it.homeX - it.obj.position.x, it.homeZ - it.obj.position.z, dt, 4.0);
          } else {
            faceHome(it, dt);
          }
          const now = Date.now();
          if (!it.cooldownUntil || now >= it.cooldownUntil) {
            transition(it, 'idle', 'cooldown_end');
            it.cooldownUntil = 0;
            it.cooldown = 0;
          }
          break;
        }
        default:
          transition(it, 'idle', 'unknown_state');
      }

      // ---- 行为层：算这一帧的偏移量（微动作/呼吸/视线），叠加到 obj 上 ----
      const b = behavior.updateGirl(it.girl, dt, {
        state: it.state,
        pos: { x: it.obj.position.x, z: it.obj.position.z },
        playerPos: { x: playerPos.x, z: playerPos.z },
        dialogueOpen: !!dialogueOpen,
      });
      it.obj.position.x += b.dx;
      it.obj.position.y += b.dy;
      it.obj.position.z += b.dz;
      it.off.x = b.dx;
      it.off.y = b.dy;
      it.off.z = b.dz;
      // 朝向：逻辑 yaw（身体）+ 行为层 gaze/微动作偏移
      it.obj.rotation.y = it.yaw + b.yaw;
      it.obj.rotation.x = b.pitch;
    }
  }

  function states() {
    return items.map((n) => {
      const b = behavior.state(n.girl)[0] || {};
      const pos = {
        x: +n.obj.position.x.toFixed(2),
        z: +n.obj.position.z.toFixed(2),
      };
      // 逻辑位置（去掉行为偏移的"身体位置"）—— 领地判定用它，误差不受微动作影响
      const lx = n.obj.position.x - n.off.x;
      const lz = n.obj.position.z - n.off.z;
      const isl = n.island;
      const c = isl ? { x: isl.pos[0], z: isl.pos[2] } : { x: 0, z: 0 };
      const R = territoryRadius(isl, CHASE.homeRatio);
      const logicalDist = Math.hypot(lx - c.x, lz - c.z);
      const islandR = isl ? (isl.radius || 0) : 0;
      return {
        girl: n.girl,
        state: n.state,
        t: +n.t.toFixed(2),
        isle: n.island ? n.island.id : null,
        pos,
        // ---- 领地实测（QA 直接断言"任何状态都不跨岛"）----
        territory: {
          islandId: n.island ? n.island.id : null,
          islandRadius: islandR,
          territoryRadius: +R.toFixed(3),
          logicalDist: +logicalDist.toFixed(3),
          insideTerritory: logicalDist <= R + 1e-6,
          insideIsland: logicalDist <= islandR + 1e-6,
          renderDist: +Math.hypot(pos.x - c.x, pos.z - c.z).toFixed(3),
          slid: !!n.slid,
        },
        // ---- 行为层（微动作 / 视线 / 徘徊点）----
        action: b.action,
        actionLabel: b.label,
        actionU: b.u,
        gaze: b.gaze,
        wander: b.wander,
        interrupts: b.interrupts,
        lastInterrupt: b.lastInterrupt,
        lastSay: b.say,
        lastTransition: n.lastTransition,
        // 放弃判定的两个计时都暴露出来（QA / 诊断看得到"为什么还没放弃"）
        playerStationaryT: +n.playerStationaryT.toFixed(2),
        chaseSessionT: +n.chaseSessionT.toFixed(2),
        afterReject: !!n.afterReject,
        chaseT: +n.chaseT.toFixed(2),
      };
    });
  }

  return {
    update,
    notifyTalkEnd,
    states,
    CHASE,
    clampToIsland,
    // ---- 新增（行为层）----
    behavior,
    sayLog: () => sayLog.slice(),
    isInsideTerritory,
  };
}
