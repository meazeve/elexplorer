/**
 * ============================================================
 * 冒险模式 —— 编排入口（createAdventure）
 * ============================================================
 * 独立覆盖层 + 独立渲染器，与音游舞台完全隔离。
 * 退出时销毁一切（rAF / 监听 / GPU 资源 / DOM）。
 *
 * 用法：
 *   const adv = await createAdventure({ onExit: () => {} });
 *   adv.dispose();
 *
 * 诊断口：window.__adv = { state(), press(k), release(k), pickup(), talk(id), inv(on) }
 */

import * as THREE from '../vendor/three.module.js';
import { GLTFLoader } from '../vendor/GLTFLoader.js';
import { buildWorld } from './world.js';
import { createController } from './controller.js';
import { createInventory } from './inventory.js';
import { createDialogue } from './dialogue.js';
import { createTriggers } from './triggers.js';
import { createNpcFsm } from './npc_states.js';
import { createParkour } from './parkour.js';
import { createRhythmStage } from './rhythm_stage.js';
import { createFootprints } from './footprints.js';
import { createSfx } from './audio_sfx.js';
import { loadBlockoutPoints } from './blockout_layer.js';
import { evaluateEnding, listEndings, showEnding } from './endings.js';
import { createWorldExtension } from './world_extension.js';
import { createInteraction3D, createNameplate, createOffscreenPointer } from './ui3d.js';
import { ACT_SCRIPTS, STELE, CHRONICLE, allReadables } from './lore.js';
// 三岛 NPC（task-19 交付）：站位 / 档案 / 剧本索引。registerNpcProfiles 是幂等的显式注入。
import {
  NPC_PLACEMENTS, NPC_PROFILES, NPC_SCRIPT_INDEX, registerNpcProfiles,
} from './lore.js';
import { GIRLS } from '../npc_engine.js';
import { PARAMS, getParams, setParams, resetParams, DEFAULTS } from './config.js';
// 玩家跳舞 + NPC 情绪反馈：舞单复用 dance_lib（14 支已烘焙 Mixamo），判定在 dance_react（纯逻辑、有单测）
import { listDances, syncDanceToBPM } from '../dance_lib.js';
// D域集成：BOSS 终局模块（契约3，独立模块；本文件只负责注入 ctx 与生命周期）
import { createBossStage } from './boss_stage.js';
// Phase 6：四岛关卡挂载层（同 renderer 换 scene；它自己注入 islands_main.css，index.html 零改动）
import { attachIslands } from './islands_integration.js';
import {
  loadEmotion, saveEmotion, resetEmotion as resetEmotionStore, applyBehavior, applyIntimacy,
  emotionGates, dominantEmotion, defaultEmotionState,
  getGirlEmotion, applyGirlBehavior, getResonance, getAllResonance, GIRL_IDS,
} from './emotion.js';
import {
  evaluateDanceReaction, danceAffinity, classifyDance, GIRL_PROFILES, RULES as DANCE_RULES, storyNode,
} from './dance_react.js';
// task-18 输入分流：模式检测（写 html[data-input]，CSS 提示互斥的唯一开关）+ 触屏虚拟控件
import { inputMode } from './input_mode.js';
import { attachTouchControlsIfTouch } from './touch_controls.js';

// 三位少女的 id 集合（onRapport 判"说话的是不是少女"用）
const GIRL_IDS_SET = new Set(GIRL_IDS);
// 共存结局门槛（三人都 ≥60）—— HUD 共鸣行据此打 ✓
const RESONANCE_GOAL = 60;
const GIRL_HUD_NAMES = { luxi: '律析', aliu: '阿琉', lingyue: '聆月' };

// 静态兜底模型（**只在带动画模型加载失败时才用**）。
// A1（2026-11-17）：改用 `_opt` 精简版（3.76/3.62/3.41 MB，原版 10.07/9.74/8.75）。
// 必须与 opening.js 的 B1 成对改 —— 那是另一套加载入口（开场演出），只改一处会一半走老路径。
const NPC_MODELS = {
  luxi: 'models/opening/luxi_opt.glb',
  aliu: 'models/opening/aliu_opt.glb',
  lingyue: 'models/opening/lingyue_opt.glb',
};

/**
 * 带动画（auto-rig + retarget）的角色变体。
 * 用于「对话时播说话动作」这类需要多套 clip 的场合。
 * 没有则回落到 NPC_MODELS 的静态模型。
 */
const NPC_ANIM_MODELS = {
  luxi: {
    idle: 'models/rigged/luxi_idle_animation.glb',
    talking: 'models/rigged/luxi_talking_animation.glb',
    walk: 'models/rigged/luxi_walk_animation.glb',
    dance: 'models/rigged/luxi_dance_animation.glb',
    climb: 'models/rigged/luxi_climb_animation.glb',
    jump: 'models/rigged/luxi_jump_animation.glb',
    climb_down: 'models/rigged/luxi_climb_down_animation.glb',
    jumping_loop: 'models/rigged/luxi_jumping_loop_animation.glb',
  },
  // 阿琉：绑骨 + 待机/说话/行走/拾取（2026-11-16）
  aliu: {
    idle: 'models/rigged/aliu_idle_animation.glb',
    talking: 'models/rigged/aliu_talking_animation.glb',
    walk: 'models/rigged/aliu_walk_animation.glb',
    pickup: 'models/rigged/aliu_pickup_animation.glb',
  },
  // 聆月：A-Pose 绑骨 + 待机/说话/行走/拾取（2026-11-16）
  // A2（2026-11-17）：四条动画改用 `_lod` 减面版（12.57/12.66/12.52/12.53 MB，
  // 原版各 42.9 MB → 合计 214.39 → 62.69 MB，省 151.70 MB）。
  // ⚠️ 减面 63%（324,716 → 119,970 三角面），**手指/面部视觉未经人眼确认**；
  //    回退方式：把四条路径的 `_lod` 后缀去掉（原文件都在 models/rigged/）。
  // ⚠️ 不要和 `index.js` 里 `graft_lingyue_outfit_lod.glb` 搞混 —— 那是**换装** LOD，与动画无关。
  lingyue: {
    idle: 'models/rigged/lingyue_idle_animation_lod.glb',
    talking: 'models/rigged/lingyue_talking_animation_lod.glb',
    walk: 'models/rigged/lingyue_walk_animation_lod.glb',
    pickup: 'models/rigged/lingyue_pickup_animation_lod.glb',
  },
};

/** 走近 NPC 自动触发的剧本（首次 / 二次；二次需已与该角色谈过） */
const BASE_NPC_SCRIPTS = {
  luxi: { first: 'luxi_first', second: 'luxi_second', firstFlag: 'luxi_honest' },
  aliu: { first: 'aliu_first', second: 'aliu_second', firstFlag: 'aliu_believe' },
  lingyue: { first: 'lingyue_first', second: 'lingyue_second', firstFlag: 'lingyue_her' },
};
/**
 * 老三位 + 三岛新三位（NPC_SCRIPT_INDEX 由 lore.js 从 NPC_PLACEMENTS 派生，
 * 结构与上面完全一致，直接合并即可被 FSM 的 onTalk / E 键交互复用）。
 */
const NPC_SCRIPTS = { ...BASE_NPC_SCRIPTS, ...NPC_SCRIPT_INDEX };

/** 三岛 NPC 的模型（task-19 交付；身高已按 1.68/1.75/1.82 做好，**不要再 normalizeTo**） */
const EXTRA_NPC_MODELS = {
  west: 'models/generated/npc_west.glb',
  east: 'models/generated/npc_east.glb',
  tower: 'models/generated/npc_tower.glb',
};

/** '#rrggbb' → THREE 颜色数值；取不到就用兜底色（姓名牌/交互环都用它） */
function hexColorOf(str, fallback = 0x94d2bd) {
  const s = String(str || '').trim();
  const m = /^#?([0-9a-f]{6})$/i.exec(s);
  if (!m) return fallback;
  const v = parseInt(m[1], 16);
  return Number.isFinite(v) ? v : fallback;
}

/** 取角色显示名（优先 GIRLS，表里没有就回落到 id） */
function girlNameOf(girl) {
  const g = GIRLS && GIRLS[girl];
  return (g && g.name) || girl;
}

/**
 * 加载 GLB，返回**完整 gltf**（含 scene + animations）。
 * 注意：早先这里只 resolve(g.scene)，导致 animations 被丢弃，
 * 带动画模型永远拿不到 clip（表现为 animInfo 为空、角色不动）。
 * 调用方若只需要场景对象，用 .scene 即可。
 */
function loadGLB(url) {
  return new Promise((resolve) => {
    try {
      new GLTFLoader().load(url, (g) => resolve(g || null), undefined, () => resolve(null));
    } catch (e) {
      resolve(null);
    }
  });
}

function makeSilhouette(color, height = 1.9) {
  const g = new THREE.Group();
  g.userData.__placeholder = true;   // 标记：这是剪影占位，不是真实模型
  const m = new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 0.3, roughness: 0.85 });
  const body = new THREE.Mesh(new THREE.CapsuleGeometry(height * 0.17, height * 0.42, 5, 10), m);
  body.position.y = height * 0.5;
  const head = new THREE.Mesh(new THREE.SphereGeometry(height * 0.115, 12, 10), m);
  head.position.y = height * 0.87;
  g.add(body, head);
  return g;
}

function normalizeTo(obj, height) {
  const box = new THREE.Box3().setFromObject(obj);
  const size = box.getSize(new THREE.Vector3());
  const s = height / Math.max(size.y || 1, 0.0001);
  obj.scale.setScalar(s);
  const b2 = new THREE.Box3().setFromObject(obj);
  obj.position.x -= (b2.min.x + b2.max.x) / 2;
  obj.position.z -= (b2.min.z + b2.max.z) / 2;
  obj.position.y -= b2.min.y;
  return obj;
}

/**
 * 修正 GLB 材质的颜色空间与亮度。
 * image-to-3D / Aholo 输出的贴图若未标记 sRGB，在 three.js r152+ 会被当线性解码，
 * 表现为模型发黑。这里统一纠正，并给 PBR 材质一点自发光保底，避免背光面死黑。
 */
function fixMaterials(root) {
  const seen = new Set();
  root.traverse((o) => {
    if (!o.isMesh && !o.isSkinnedMesh) return;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    for (const m of mats) {
      if (!m || seen.has(m)) continue;
      seen.add(m);
      // 贴图颜色空间纠正（baseColor 必须是 sRGB）
      if (m.map) {
        m.map.colorSpace = THREE.SRGBColorSpace;
        m.map.needsUpdate = true;
      }
      if (m.emissiveMap) m.emissiveMap.colorSpace = THREE.SRGBColorSpace;
      // 环境贴图缺失时，纯 PBR 的金属面会死黑；给一点自发光让轮廓可见
      if (m.isMeshStandardMaterial || m.isMeshPhysicalMaterial) {
        if (m.emissive && m.emissive.getHex() === 0) {
          m.emissive = new THREE.Color(0x2a3550);
          m.emissiveIntensity = 0.35;
        }
        // 降低过高的金属度（无 envMap 时金属度越高越黑）
        if (m.metalness > 0.4) m.metalness = 0.15;
        m.needsUpdate = true;
      }
    }
  });
}

/**
 * 把模型装进 holder 并放到指定世界位置（保留 normalizeTo 的居中/贴地）。
 * 直接改 obj.position 会覆盖归一化结果，导致 NPC 悬空/穿模——必须用外层 Group。
 */
function placeModel(obj, pos, height = 1.9, faceYaw = Math.PI) {
  const inner = normalizeTo(obj, height);
  fixMaterials(inner);
  const holder = new THREE.Group();
  holder.add(inner);
  holder.position.copy(pos);
  holder.rotation.y = faceYaw;
  return holder;
}

export async function createAdventure(opts = {}) {
  const { onExit = null } = opts;

  // ---------- 覆盖层 ----------
  // 结构 + id 契约在这里；视觉全部在 adventure/adventure-ui.css（class 前缀 adv-）。
  const wrap = document.createElement('div');
  wrap.id = 'adv-layer';
  wrap.className = 'adv-layer';
  const canvas = document.createElement('canvas');
  canvas.className = 'adv-canvas';
  wrap.appendChild(canvas);

  // UI 覆盖层：所有 HUD / 对话框 / 背包 / 提示 / 结局 / 音符锁都挂在这里。
  // 默认 pointer-events:none，交互元素各自放开；结构上它仍整体随 wrap 一起销毁。
  const overlay = document.createElement('div');
  overlay.id = 'adv-overlay';
  overlay.className = 'adv-overlay';
  wrap.appendChild(overlay);


  // HUD（§5.8）：左侧「位置/目标」切角玻璃胶囊；右侧「信任/好感/道具」三个 mini 胶囊。
  // id 契约不变：adv-hud / adv-hud-pos / adv-hud-items-text / adv-hud-stats-text /
  //              adv-hud-trusticon（外加素材接线用的 adv-hud-noteicon / adv-hud-shardicon）。
  const hud = document.createElement('div');
  hud.id = 'adv-hud';
  hud.className = 'adv-hud';
  hud.innerHTML = [
    // ---- 左：位置 + 目标 + 按键速查 ----
    '<div class="adv-hud__left">',
    '  <div class="adv-hud__eyebrow">',
    // 素材缺失时 onerror 隐藏自己 —— HUD 退回纯文字，绝不出现碎图标
    '    <img id="adv-hud-noteicon" class="adv-hud__ico" src="assets/ui/slices/ui_iconset_16_v1__note.png" alt="" onerror="this.style.display=\'none\'">',
    '    <span class="adv-hud__title">探索模式</span>',
    '  </div>',
    '  <div id="adv-hud-pos" class="adv-hud__pos">—</div>',
    '  <div id="adv-hud-goal" class="adv-hud__goal">下一步 <b>与三位少女交谈</b></div>',
    '  <div class="adv-hud__keyswrap" id="adv-hud-keyswrap">',
    '    <button class="adv-hud__keys-toggle" type="button" id="adv-hud-keys-toggle" aria-expanded="false">',
    '      <span class="adv-hud__keys-toggle-ico">⌨</span>',
    '      <span>操作说明</span>',
    '      <span class="adv-hud__keys-chev">▾</span>',
    '    </button>',
    '    <div class="adv-hud__keys">'
    + '<span class="only-desktop">↑↓←→ 走位　A/D 转身　W/S 镜头　空格 跳/攀爬<br>'
    + '      E 互动　N 让她跳舞　I 背包　F 传送门　Esc 退出</span>'
    // task-18 触屏提示：与键盘套互斥（html[data-input] + adventure-ui.css 的 .only-* 规则）
    + '<span class="only-touch">左下摇杆 移动/跳跃　拖拽 转身　＋－ 远近　E 互动　⌂ 退出</span>'
    + '</div>',
    '  </div>',
    '</div>',
    // ---- 右：三个 mini 胶囊 + 一行情绪明细 ----
    '<div class="adv-hud__right">',
    '  <div id="adv-hud-stats" class="adv-hud__pills">',
    '    <div class="adv-mini adv-mini--trust">',
    // 信任图标按信任值切三档（manifest：high_v1 / mid_v2 / low_v2），由主循环换 src
    '      <img id="adv-hud-trusticon" src="assets/ui/ui_emotion_trust_low_v2.png" alt="" onerror="this.style.display=\'none\'">',
    '      <span class="adv-mini__k">信任</span><b class="adv-mini__v" id="adv-hud-trust-num">0</b>',
    '    </div>',
    '    <div class="adv-mini adv-mini--favor">',
    '      <span class="adv-mini__k">好感</span><b class="adv-mini__v" id="adv-hud-favor-num">0</b>',
    '    </div>',
    '    <div id="adv-hud-items" class="adv-mini adv-mini--items">',
    '      <img id="adv-hud-shardicon" src="assets/ui/slices/ui_iconset_16_v1__shard.png" alt="" onerror="this.style.display=\'none\'">',
    '      <span id="adv-hud-items-text">收集 0</span>',
    '    </div>',
    '  </div>',
    '  <div id="adv-hud-stats-text" class="adv-hud__detail">情绪 —　亲密 —</div>',
    '  <div id="adv-hud-reso" class="adv-hud__detail">共鸣 —</div>',
    '</div>',
  ].join('');
  overlay.appendChild(hud);

  // 操作说明折叠面板：点击「操作说明」按钮展开/收起完整键位表。
  // 只切 class（is-open），不写内联样式；展开态不持久化（每次进入探索默认收起）。
  const keysWrap = hud.querySelector('#adv-hud-keyswrap');
  const keysToggle = hud.querySelector('#adv-hud-keys-toggle');
  if (keysWrap && keysToggle) {
    keysToggle.addEventListener('click', () => {
      const open = keysWrap.classList.toggle('is-open');
      keysToggle.setAttribute('aria-expanded', String(open));
    });
  }

  /**
   * HUD 共鸣行：「共鸣 律析 12/60 · 阿琉 0/60 · 聆月 5/60」，达到共存门槛的名字前加 ✓。
   * function 声明（提升），onRapport / 跳舞 / 打歌结算 / 主循环都能安全调用。
   */
  function refreshResonanceHud() {
    try {
      const el = hud.querySelector('#adv-hud-reso');
      if (!el) return;
      const all = getAllResonance() || {};
      const parts = GIRL_IDS.map((g) => {
        const v = Math.round(Number(all[g]) || 0);
        return (v >= RESONANCE_GOAL ? '✓' : '') + (GIRL_HUD_NAMES[g] || g) + ' ' + v + '/' + RESONANCE_GOAL;
      });
      const text = '共鸣 ' + parts.join(' · ');
      if (el.textContent !== text) el.textContent = text;
    } catch (e) { /* HUD 刷新失败不影响游戏 */ }
  }

  // ---------- 开场指引画面（用户要求：要有指引） ----------
  // 视觉在 CSS（.adv-guide*）；这里只有结构 + 文案。
  const guide = document.createElement('div');
  guide.id = 'adv-guide';
  guide.className = 'adv-guide';
  guide.innerHTML = [
    '<div class="adv-guide__card">',
    '<div class="adv-guide__title">探索模式 · 指引</div>',
    '<div class="adv-guide__sub">ELEXPLORER / 电子探索</div>',

    '<div class="adv-guide__h">你的目标</div>',
    '<div class="adv-guide__text">',
    '七座浮空岛 + 一座初始乐台、三位少女。沿路<b>拾取 9 件乐符碎片</b>、',
    '<b>与少女对话</b>、<b>读遍石碑</b>、<b>找齐三件解谜道具</b>（使用顺序藏在石碑里），',
    '解开传送门后登上终端塔的乐台，触碰中央雕塑，见证属于你的结局。',
    '</div>',

    '<div class="adv-guide__h">操作</div>',
    // task-18：两套操作说明互斥显示（.only-desktop ⇄ .only-touch，开关 = html[data-input]）
    '<div class="adv-guide__grid only-desktop">',
    '<span class="adv-guide__k">↑↓←→</span><span class="adv-guide__v">移动走位（前后左右，跟着角色朝向）</span>',
    '<span class="adv-guide__k">A / D</span><span class="adv-guide__v">转身　·　<b>W / S</b> 拉近 / 拉远镜头</span>',
    '<span class="adv-guide__k">鼠标滚轮</span><span class="adv-guide__v">也能转视角、调远近（可选，不用也行）</span>',
    '<span class="adv-guide__k">空格</span><span class="adv-guide__v">跳跃；贴着高墙时持续按 = 攀爬</span>',
    '<span class="adv-guide__k">靠近少女</span><span class="adv-guide__v">自动开启对话　·　<b>走开</b> 自动结束（不必按 Esc）</span>',
    '<span class="adv-guide__k">↑↓ / 1-3</span><span class="adv-guide__v">预选对话选项　·　<b>回车</b> 暂定 → 再回车确定</span>',
    '<span class="adv-guide__k">选 3</span><span class="adv-guide__v">打一句话自由发言，她会认真回应你</span>',
    '<span class="adv-guide__k">E</span><span class="adv-guide__v">拾取 / 交谈 / 读碑 / 上乐台　·　<b>F</b> 传送门</span>',
    '<span class="adv-guide__k">N / B / V</span><span class="adv-guide__v">让身边的少女跳一段 / 自己跳 / 换舞</span>',
    '<span class="adv-guide__k">I / U / J</span><span class="adv-guide__v">背包 / NPC 换装 / 玩家外观　·　<b>K / T</b> 草模 / 触发体（调试）</span>',
    '<span class="adv-guide__k">Esc</span><span class="adv-guide__v">兜底退出探索模式</span>',
    '</div>',
    '<div class="adv-guide__grid only-touch">',
    '<span class="adv-guide__k">左下摇杆</span><span class="adv-guide__v">移动走位（推杆方向 = 前后左右）</span>',
    '<span class="adv-guide__k">拖拽</span><span class="adv-guide__v">转身　·　<b>＋ / －</b> 拉近 / 拉远镜头（右侧按钮）</span>',
    '<span class="adv-guide__k">跳 按钮</span><span class="adv-guide__v">跳跃；<b>长按</b> 跳更高，贴着高墙时持续按 = 攀爬</span>',
    '<span class="adv-guide__k">靠近少女</span><span class="adv-guide__v">自动开启对话　·　<b>走开</b> 自动结束（不必退出）</span>',
    '<span class="adv-guide__k">点选项</span><span class="adv-guide__v">直接点台词选项或第 3 项自由发言，她会认真回应你</span>',
    '<span class="adv-guide__k">E 按钮</span><span class="adv-guide__v">拾取 / 交谈 / 读碑 / 上乐台（右侧圆形 E）</span>',
    '<span class="adv-guide__k">⌂ 按钮</span><span class="adv-guide__v">兜底退出探索模式（左上角）</span>',
    '</div>',

    '<div class="adv-guide__foot">',
    '提示：靠近少女会自动触发对话；你说的话她会记在心里，',
    '不同的相处方式会改变信任与好感，最终走向 6 种结局之一。',
    '闲下来的时候，她们也会自己跳起舞来。',
    '</div>',
    '<div class="adv-guide__cta">点击任意处 或 按任意键 开始</div>',
    '</div>',
  ].join('');
  overlay.appendChild(guide);

  // ---------- 延迟加载队列（启动性能） ----------
  // 2026-11-17 实测（qa/perf_glb.mjs + CDP Network initiator 归因）：
  //   冒险模式创建瞬间会并发拉 5 个 glb 共 45.73MB（玩家 18.25 + 石台 9.77 +
  //   岛面 6.51 + 水晶 6.11 + 石碑 5.09），全部压在首帧前，玩家看到的是长时间空转。
  // 其中「石台/水晶/石碑」都只是**视觉升级**，本来就有程序化几何体兜底（world.js 自带），
  // 所以在玩家关掉指引前完全不必要。这里改成：首帧只载「玩家角色 + 岛面」，
  // 其余三个等玩家点掉指引（说明他已开始玩、能接受资产陆续到位）或 8s 兜底再取。
  // 注意声明位置：必须在 closeGuide 之前（它是同步段代码，改到后面会踩 TDZ）。
  const deferredVisual = [];
  let deferredFlushed = false;
  function queueDeferredVisual(label, fn) {
    deferredVisual.push({ label, fn });
  }
  /** 触发延迟加载（幂等）。reason 只用于日志。 */
  function flushDeferredVisual(reason = 'manual') {
    if (deferredFlushed) return 0;
    deferredFlushed = true;
    if (deferredVisual.length) console.log('[启动] 开始加载延迟的视觉升级 ×' + deferredVisual.length + '（' + reason + '）');
    // 串行错峰：每个文件 5~10MB，同一瞬间并发会互相抢带宽、拖慢首帧后的第一秒
    deferredVisual.forEach((job, i) => {
      setTimeout(() => {
        // 这里**不要引用 disposed**：它在本函数后半段才 let 声明（TDZ 血泪教训）。
        // 用「覆盖层 DOM 是否还挂在文档上」判断实例是否已销毁，零 TDZ 风险。
        if (wrap.isConnected === false) return;
        try {
          job.fn();
        } catch (e) {
          console.warn('[延迟加载] ' + job.label + ' 异常:', e && e.message);
        }
      }, i * 120);
    });
    return deferredVisual.length;
  }

  let guideClosed = false;
  function closeGuide() {
    if (guideClosed) return;
    guideClosed = true;
    // 淡出：过渡时长在 CSS（#adv-guide.adv-guide 的 transition），这里只写状态值
    guide.style.opacity = '0';
    setTimeout(() => { guide.style.display = 'none'; }, 380);
    // 玩家已开始玩 → 现在才值得取「视觉升级」那批模型（见上方延迟加载队列）
    flushDeferredVisual('指引已关闭');
  }
  // 兜底：万一玩家一直不关指引（或脚本环境不按键），8s 后也把视觉升级取上，
  // 避免"永远停在程序化几何体"这种静默降级。这个时长远大于启动测量窗口。
  setTimeout(() => flushDeferredVisual('8s 兜底'), 8000);
  guide.addEventListener('click', closeGuide);
  // 指引打开期间拦截按键，按任意键关闭，避免同时触发游戏操作。
  const guideKeyHandler = (e) => {
    if (guideClosed) return;
    e.preventDefault();
    e.stopPropagation();
    closeGuide();
  };
  window.addEventListener('keydown', guideKeyHandler, true);
  const guideKeyUpHandler = (e) => {
    if (guideClosed) return;
    e.preventDefault();
    e.stopPropagation();
  };
  window.addEventListener('keyup', guideKeyUpHandler, true);

  // 交互提示（底部）——显隐由 style.display 控制（qa/wiring_qa.mjs 读它），外观在 CSS
  const tip = document.createElement('div');
  tip.id = 'adv-tip';
  tip.className = 'adv-tip';
  overlay.appendChild(tip);

  const exitBtn = document.createElement('button');
  exitBtn.type = 'button';
  exitBtn.id = 'adv-exit';
  exitBtn.className = 'adv-btn adv-exit';
  exitBtn.setAttribute('aria-label', '退出探索模式（Esc）');
  exitBtn.textContent = '退出探索 (Esc)';
  overlay.appendChild(exitBtn);

  /**
   * HUD / 退出键的统一显隐（纯显示）。
   * 两处调用方：① 诊断口 hud(false) 截"干净"图；② 结局全屏模态弹出时让它让位。
   */
  function setHudShown(show) {
    hud.style.display = show ? 'block' : 'none';
    exitBtn.style.display = show ? 'block' : 'none';
  }

  document.body.appendChild(wrap);

  // 生命周期标志：必须最先声明。
  // 下方异步加载逻辑会读取它做"实例已销毁则丢弃结果"的守卫，
  // 若声明靠后（TDZ）会导致 silent ReferenceError（曾让带动画模型永远加载不上）。
  let disposed = false;
  /**
   * Phase 6：四岛关卡控制器（由 islands_integration.js 通过 mountIslands() 注入）。
   * 非空且 isActive() 为真时，frame() 只跑岛内更新 + 渲染岛内 scene，主世界这一帧完全跳过。
   * 属于单个 adventure 实例的生命周期，所以放函数内而不是模块顶层。
   */
  let islandsMode = null;
  /**
   * 本实例对外的"那一个对象"的引用（createAdventure 的返回值）。
   * 为什么需要它：dispose 里要判断 window.__adv 是不是**自己**（全局单例清理必须校验归属），
   * 但 window.__adv 有两个合法持有者 —— 内部挂的 `self`，或调用方把返回值赋上去的那个新对象。
   * 用 `let apiRef = { current: null }` 而不是 `let api = null`：dispose 里读的是 `.current`，
   * 不存在"声明在后"的 TDZ 风险（对象本身在函数体前段就初始化）。
   */
  const apiRef = { current: null };

  // ---------- 渲染器 ----------
  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  } catch (e) {
    wrap.remove();
    throw new Error('WebGL 不可用：' + (e && e.message));
  }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  // 背景与雾：从"近黑"改为"深空靛蓝 + 青色地平线"，提升科幻感与可读性
  renderer.setClearColor(0x0a1024, 1);

  const scene = new THREE.Scene();
  scene.fog = new THREE.FogExp2(0x0a1024, 0.0085);   // 雾更淡（原 0.016 太重，远处糊成黑）
  // 远景天空球：渐变，避免"纯黑背景"观感
  // 注意：这段必须在 `const scene` 之后，否则会踩 TDZ（Cannot access 'scene' before initialization）
  {
    const skyGeo = new THREE.SphereGeometry(140, 24, 16);
    const skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {
        top: { value: new THREE.Color(0x14224a) },
        mid: { value: new THREE.Color(0x0d1530) },
        bot: { value: new THREE.Color(0x1b4a5c) },
      },
      vertexShader: 'varying float vy; void main(){ vy = normalize(position).y; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.0); }',
      fragmentShader: [
        'varying float vy; uniform vec3 top; uniform vec3 mid; uniform vec3 bot;',
        'void main(){',
        '  float t = clamp(vy*0.5+0.5, 0.0, 1.0);',
        '  vec3 c = t < 0.5 ? mix(bot, mid, t*2.0) : mix(mid, top, (t-0.5)*2.0);',
        '  gl_FragColor = vec4(c, 1.0);',
        '}',
      ].join('\n'),
    });
    scene.add(new THREE.Mesh(skyGeo, skyMat));
  }
  const camera = new THREE.PerspectiveCamera(58, 1, 0.1, 400);
  camera.position.set(0, 4, 8);

  // 灯光（与开场同一套语言：冷色主光 + 青色补光）
  // 整体提亮：Ambient 1.05→1.55，主光 2.2→2.8，补光 0.9→1.4，并补一盏青色点光做科幻底色
  scene.add(new THREE.AmbientLight(0x9fb0f0, 1.55));
  const key = new THREE.DirectionalLight(0xffffff, 2.8);
  key.position.set(8, 16, 10);
  scene.add(key);
  const fill = new THREE.DirectionalLight(0x8fb0ff, 1.4);
  fill.position.set(-8, 6, -6);
  scene.add(fill);
  const rim = new THREE.PointLight(0x5b6cff, 60, 90);
  rim.position.set(0, 8, -10);
  scene.add(rim);
  // 科幻青色地光：让岛底边缘与角色轮廓有青色环境反射
  const cyan = new THREE.PointLight(0x2ee6c8, 45, 80);
  cyan.position.set(0, 1.5, 6);
  scene.add(cyan);

  // ---------- 世界 ----------
  const world = buildWorld();
  scene.add(world.group);

  // 程序化世界扩展：把 3D 内容量级放大（实例化，1 draw call 画上千物件）
  // 密度可通过 __adv.setDensity(n) 运行时调整；默认读 localStorage，缺省 12
  const DENSITY_KEY = 'bn_adv_density';
  let density = Number(localStorage.getItem(DENSITY_KEY)) || 12;
  let ext = null;
  function buildExtension(d) {
    if (ext) {
      scene.remove(ext.group);
      ext.dispose();
    }
    ext = createWorldExtension({ density: d, baseIslands: world.islands });
    scene.add(ext.group);
    return ext;
  }
  buildExtension(density);

  // 物品模型升级：用 Aholo 生成的 crystal.glb 替换几何体（失败保留几何体）
  // 延迟加载：水晶 6.11MB 只是把占位八面体换成更好看的模型，首帧前不必要。
  queueDeferredVisual('物品模型 crystal.glb', () => {
    world.upgradeItemModels(GLTFLoader).then((n) => {
      if (n > 0) console.log('[世界] 已用 3D 模型替换 ' + n + ' 个物品');
    }).catch((e) => console.warn('[世界] 物品模型升级异常:', e && e.message));
  });

  // 场景装饰：石台 + 断柱 + 主题道具（Aholo 草模，失败静默保留程序化几何体）
  // 延迟加载：石台 9.77MB 是最大的一件装饰，且 decorateWithModels 内部是**串行 await**
  // （altar → pillar → metronome → baton → windchime），放首帧前会连续占住网络好几秒。
  queueDeferredVisual('场景装饰 altar/pillar/metronome', () => {
    world.decorateWithModels(GLTFLoader).then((n) => {
      if (n > 0) console.log('[世界] 已放置 ' + n + ' 个场景模型');
    }).catch((e) => console.warn('[世界] 场景装饰异常:', e && e.message));
  });

  // 岛面视觉升级：models/island/island_platform.glb（image-to-3D 生成）替换程序化圆柱。
  // 碰撞仍走解析圆盘，缩放按"模型平盘半径 = 碰撞盘半径"对齐；失败静默保留圆柱。
  // ★ 这一件**保持立即加载**：它是脚下地面，换成模型前后视觉差异最明显，
  //   延迟会出现"玩家站在程序化圆柱上、一秒后地面换成石头"的穿帮。
  world.upgradeIslandModels(GLTFLoader).then((n) => {
    if (n > 0) console.log('[世界] 岛面视觉已升级 ' + n + ' 座');
  }).catch((e) => console.warn('[世界] 岛面升级异常:', e && e.message));

  // 玩家角色（占位方块人；后续可换成生成模型）
  const playerObj = new THREE.Group();
  {
    const skin = new THREE.MeshStandardMaterial({ color: 0x2c3763, emissive: 0x1a2246, emissiveIntensity: 0.5, roughness: 0.7 });
    // 占位体与两套 J 键外观共用同一视觉高度（1.75m），避免异步模型就绪时跳变。
    const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.3, 0.95, 6, 12), skin);
    body.position.y = 0.775;
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.21, 14, 12), skin);
    head.position.y = 1.54;
    const nose = new THREE.Mesh(new THREE.ConeGeometry(0.08, 0.18, 8), new THREE.MeshStandardMaterial({ color: 0x8fe8ff, emissive: 0x6fe6ff, emissiveIntensity: 0.8 }));
    nose.position.set(0, 1.54, 0.2);
    nose.rotation.x = Math.PI / 2;
    playerObj.add(body, head, nose);
  }
  scene.add(playerObj);

  // 玩家使用独立的模型实例和动画路径，避免舞蹈选择修改 NPC 配置。
  // 两套 J 键外观统一归一到 1.75m，切换时保持一致；不改变控制器的运动或碰撞参数。
  const PLAYER_LOOK_HEIGHT = 1.75;
  const playerLooks = [
    { id: 'stage', label: '舞台形态', idle: NPC_ANIM_MODELS.luxi.idle },
    { id: 'cyber', label: '深靛机能风', idle: 'models/generated/graft_luxi_outfit.glb' },
  ];
  let playerLookId = 'stage';
  try { if (localStorage.getItem('bn_adv_player_look') === 'cyber') playerLookId = 'cyber'; } catch (e) { /* 存储不可用 */ }
  let playerLookLoading = false;
  const playerAnim = { mixer: null, clips: {}, current: null, urlSet: { ...NPC_ANIM_MODELS.luxi }, rec: null };
  async function applyPlayerLook(id) {
    if (playerLookLoading) return false;
    const look = playerLooks.find((item) => item.id === id);
    if (!look) return false;
    playerLookLoading = true;
    try {
      const idleGltf = await loadGLB(look.idle);
      if (disposed || !idleGltf || !(idleGltf.animations || []).length) return false;
      const obj = normalizeTo(idleGltf.scene || idleGltf, PLAYER_LOOK_HEIGHT);
      fixMaterials(obj);   // 纠正贴图颜色空间 + 补自发光，解决"全黑"
      const holder = new THREE.Group();
      holder.add(obj);
      holder.position.copy(playerObj.position);
      scene.add(holder);

      const mixer = new THREE.AnimationMixer(obj);
      const clips = {};
      for (const clip of (idleGltf.animations || [])) {
        const act = mixer.clipAction(clip);
        act.setLoop(THREE.LoopRepeat, Infinity);
        clips.idle = act;
      }
      if (!clips.idle) { scene.remove(holder); return false; }
      clips.idle.play();
      if (playerAnim.mixer) playerAnim.mixer.stopAllAction();
      if (playerAnim.holder) scene.remove(playerAnim.holder);

      // 隐藏胶囊体：打标记，让 controller 每帧维持隐藏（否则会被覆盖成 visible=true）
      playerObj.userData.__hiddenByModel = true;
      playerObj.visible = false;
      playerAnim.rec = {
        mixer, clips, current: 'idle', urlSet: { ...NPC_ANIM_MODELS.luxi },
      };
      playerAnim.mixer = mixer;
      playerAnim.clips = clips;
      playerAnim.current = 'idle';
      playerAnim.holder = holder;
      playerAnim.model = obj;
      playerAnim.baseScale = obj.scale.clone();
      playerLookId = look.id;
      try { localStorage.setItem('bn_adv_player_look', look.id); } catch (e) { /* 存储不可用 */ }
      console.log('[世界] 玩家角色已换成带动画模型:', look.label);
      return true;
    } catch (e) {
      console.warn('[动画] 玩家模型加载失败:', e && e.message);
      return false;
    } finally {
      playerLookLoading = false;
    }
  }
  applyPlayerLook(playerLookId).then((ok) => {
    if (!ok && !disposed && playerLookId !== 'stage') applyPlayerLook('stage');
  });

  // 跳跃挤压/拉伸（无 jump 动画时的程序化补偿）
  let squashScale = 1;       // 当前垂直缩放系数，1 = 常态
  let prevOnGround = true;   // 上一帧是否在地面（用于检测落地瞬间）

  // ---------- NPC 模型（异步替换，缺失用剪影） ----------
  // 优先用「auto-rig + retarget」的带动画模型（能真动），失败回落到静态 GLB。
  const npcObjs = [];
  const npcAnim = [];      // { girl, mixer, clips:{idle,talking,...}, current }

  // ---------- 换装配置（必须在"加载动画 NPC"的 IIFE 之前声明） ----------
  // 踩过的坑：这些声明原来放在下面 applyOutfit 附近，而加载 IIFE 里有 await，
  // 恢复服装那段会先执行到 → 引用尚未初始化的 const → TDZ 报错（错误被 async IIFE 吞成 unhandled rejection）。
  // 配置是纯数据，提前声明没有任何副作用。
  // 技术背景：Lux3D「材质重绘」输出不保留 skin（实测 skins=1 → 0），
  // 所以换装走「重绘贴图 → 移植回绑骨原模型」（tools/gen3d_topo_match.py + gen3d_texture_graft.py），
  // 产物实测 nodes=54 / skins=1 / animations=1，骨骼与动画都在。
  // v1 限制：只替换 idle 这一条 clip 的模型，其余动作回落到 idle（避免"走一步换回原衣服"）。
  const OUTFITS = {
    luxi: [
      { id: 'stage', label: '舞台形态（默认）', idle: null },   // null = 用 NPC_ANIM_MODELS 原配置
      { id: 'cyber', label: '深靛机能风', idle: 'models/generated/graft_luxi_outfit.glb' },
    ],
    aliu: [
      { id: 'street', label: '街角原装（默认）', idle: null },
      { id: 'outfit', label: '换装·阿琉', idle: 'models/generated/graft_aliu_outfit.glb' },
    ],
    lingyue: [
      { id: 'moon', label: '月白原装（默认）', idle: null },
      {
        id: 'outfit',
        label: '换装·聆月',
        idle: 'models/generated/graft_lingyue_outfit.glb',
        // 聆月是全项目最重的角色（26.7 万顶点 / 32.5 万面），LOD 版减面 70.8%、
        // 顶点只降 58.2%（UV 接缝分裂顶点），骨骼/权重/动画都保留。
        // 默认仍用全量版；?lod=1 或 localStorage['bn_adv_lingyue_lod']='1' 时用 LOD。
        idleLod: 'models/generated/graft_lingyue_outfit_lod.glb',
      },
    ],
  };
  const outfitNow = {};   // girl -> { id, label }

  /** 是否启用 LOD（默认关；?lod=1 或 localStorage 打开） */
  function lodEnabled() {
    try {
      const q = new URLSearchParams(location.search).get('lod');
      if (q === '1' || q === 'true') return true;
      return localStorage.getItem('bn_adv_lingyue_lod') === '1';
    } catch (e) {
      return false;
    }
  }
  // ---------- 三岛 NPC 站位（task-19：NPC_PLACEMENTS）----------
  // 约定与 world.js 生成老 NPC 的公式一致：最终坐标 = 岛心 + (dx, dz)，y 取岛面高度。
  // 老三位是 dx=-0.55*radius / dz=-0.6，NPC_PLACEMENTS 沿用同一偏移，观感一致。
  // 先把三位新角色档案注入 GIRLS（幂等）：姓名牌、对话头像、交互环颜色都读它。
  try {
    const added = registerNpcProfiles(GIRLS);
    if (added && added.length) console.log('[NPC] 已注册三岛角色档案: ' + added.join(','));
  } catch (e) {
    console.warn('[NPC] 注册三岛角色档案失败（姓名牌将回落为 id）:', e && e.message);
  }
  const extraNpcSpots = (NPC_PLACEMENTS || []).map((p) => {
    const isl = (world.islands || []).find((i) => i.id === p.island);
    if (!isl) {
      console.warn('[NPC] NPC_PLACEMENTS 里的岛不存在: ' + p.island + '（跳过 ' + p.girl + '）');
      return null;
    }
    return {
      girl: p.girl,
      pos: new THREE.Vector3(isl.pos[0] + p.dx, isl.pos[1], isl.pos[2] + p.dz),
      islandId: p.island,
      name: p.name,
      color: p.color,
      role: p.role,
      model: EXTRA_NPC_MODELS[p.island] || null,
      // 朝向：三岛 NPC 都站在岛心偏 -Z 侧（dz=-0.6），玩家从 +Z 方向来 → 面朝 +Z。
      // 模型正面朝 +Z 是本管线惯例（老三位 placeModel(..., 0) 就是朝 +Z），所以 homeYaw=0；
      // 实测若发现背对，把 homeYaw 改成 Math.PI 即可（不改资产）。
      homeYaw: 0,
      isExtra: true,
    };
  }).filter(Boolean);

  const allNpcSpots = [...world.npcs, ...extraNpcSpots];
  for (const spot of allNpcSpots) {
    const prof = GIRLS[spot.girl] || {};
    const placeholder = makeSilhouette(hexColorOf(prof.color, 0x94d2bd));
    placeholder.position.copy(spot.pos);
    scene.add(placeholder);
    // isExtra 标记：后面"静态模型兜底"那一段要跳过他们（他们没有 NPC_MODELS 条目，
    // 不排除的话会拿空 URL 去 load，白打一次 404 并污染控制台）。
    npcObjs.push({ girl: spot.girl, obj: placeholder, pos: spot.pos, isExtra: !!spot.isExtra });
  }

  /** 加载一个带动画的 NPC（成功返回 {obj, mixer, clips}，失败 null） */
  async function loadAnimatedNpc(girl) {
    const set = NPC_ANIM_MODELS[girl];
    if (!set) { console.log('[动画] 无动画配置:', girl); return null; }
    // 优先 idle（必须），其余按需
    const idle = await loadGLB(set.idle);
    if (!idle) { console.log('[动画] idle 加载失败:', set.idle); return null; }
    const obj = idle.scene || idle;
    const mixer = new THREE.AnimationMixer(obj);
    const clips = {};
    for (const clip of (idle.animations || [])) {
      const act = mixer.clipAction(clip);
      act.setLoop(THREE.LoopRepeat, Infinity);
      clips.idle = act;      // 第一条作为 idle
    }
    if (!clips.idle) {
      console.log('[动画] idle 无 animation clip，animations=', (idle.animations || []).length);
      return null;
    }
    clips.idle.play();
    return { obj, mixer, clips };
  }

  // 加载所有「有动画配置」的角色（luxi/aliu…），逐一换成带动画模型；
  // 其余（如 lingyue 的 A-Pose 未完成）用静态模型兜底。
  (async () => {
    const animatedGirls = Object.keys(NPC_ANIM_MODELS).filter((g) => NPC_ANIM_MODELS[g] && NPC_ANIM_MODELS[g].idle);
    for (const girl of animatedGirls) {
      if (disposed) return;
      let animated = null;
      try {
        animated = await loadAnimatedNpc(girl);
      } catch (e) {
        console.log('[动画] ' + girl + ' 加载异常:', e && e.message);
        animated = null;
      }
      if (!animated) continue;
      const idx = npcObjs.findIndex((n) => n.girl === girl);
      if (idx >= 0) {
        const rec = npcObjs[idx];
        // 用 placeModel 包一层 holder：直接改 position 会覆盖 normalizeTo 的居中/贴地，
        // 导致 NPC 悬空或陷入地面（用户实测到的"没着地/穿模"）。
        const real = placeModel(animated.obj, rec.pos, 1.9, 0);   // 面向 +Z（玩家来的方向）
        scene.add(real);
        rec.obj.visible = false;
        rec.obj = real;
        npcAnim.push({ girl, mixer: animated.mixer, clips: animated.clips, current: 'idle', urlSet: NPC_ANIM_MODELS[girl] });
        console.log('[世界] ' + girl + ' 已加载带动画模型（' + Object.keys(animated.clips).length + ' 个 clip）');
      }
    }
    // 其余无动画配置的 NPC 用静态模型兜底
    // 注意排除三岛 NPC（isExtra）：他们走下面自己的加载器，NPC_MODELS 里没有条目，
    // 不排除会拿空 URL 去 load（白打一次 404 + 控制台噪音）。
    const statics = npcObjs.filter((n) => !n.isExtra
      && (!NPC_ANIM_MODELS[n.girl] || !NPC_ANIM_MODELS[n.girl].idle));
    if (statics.length) {
      const res = await Promise.allSettled(statics.map((n) => loadGLB(NPC_MODELS[n.girl] || '')));
      if (disposed) return;
      res.forEach((r, i) => {
        if (r.status !== 'fulfilled' || !r.value) return;
        const rec = statics[i];
        const sceneObj = r.value.scene || r.value;
        if (!sceneObj) return;
        const real = placeModel(sceneObj, rec.pos, 1.9, 0);
        scene.add(real);
        rec.obj.visible = false;
        rec.obj = real;
      });
    }

    // 恢复上次选择的服装（只恢复非默认项；默认项不用多加载一次）
    for (const girl of Object.keys(OUTFITS)) {
      if (disposed) return;
      let saved = null;
      try { saved = localStorage.getItem('bn_adv_outfit_' + girl); } catch (e) { saved = null; }
      const list = OUTFITS[girl];
      const defId = list && list[0] ? list[0].id : null;
      if (saved && saved !== defId && list.some((o) => o.id === saved)) {
        try { await applyOutfit(girl, saved); } catch (e) { console.warn('[换装] 恢复失败:', e && e.message); }
      }
    }
  })();

  // ---------- 三岛 NPC 模型加载（与老三位分开走，因为三条硬约束） ----------
  // ① **不调 normalizeTo**：三个文件已按目标身高做好（east 1.68 / west 1.75 / tower 1.82），
  //    脚底都在 y=0。normalizeTo 是按 Y 等比缩放，一调三个人身高差就没了，只剩配色能区分。
  // ② **clip 只有 `idle`**：所以 urlSet 里只放 idle —— 上层请求 walk/talking 时会因没有 url
  //    而安全返回 false（switchMixerClip 的既有行为），角色保持 idle 而不是"静默不动"。
  // ③ 失败必须可见：模型加载失败 → console.warn（不吞），占位剪影继续显示，不影响玩法。
  (async () => {
    for (const spot of extraNpcSpots) {
      if (disposed) return;
      try {
        const gltf = await loadGLB(spot.model);
        if (!gltf || !gltf.scene) {
          console.warn('[世界] 三岛 NPC 模型加载失败（保留剪影占位）: ' + spot.girl + ' ← ' + spot.model);
          continue;
        }
        const obj = gltf.scene;
        fixMaterials(obj);                     // 只纠正贴图色彩空间/金属度，不动缩放与位置
        const holder = new THREE.Group();
        holder.add(obj);
        holder.position.copy(spot.pos);
        holder.rotation.y = spot.homeYaw;      // 朝向（见 extraNpcSpots 里的说明）
        holder.name = 'npc-model-' + spot.girl;
        scene.add(holder);

        const rec = npcObjs.find((n) => n.girl === spot.girl);
        if (rec) { rec.obj.visible = false; rec.obj = holder; }

        const mixer = new THREE.AnimationMixer(obj);
        const clips = {};
        const anims = gltf.animations || [];
        const idleClip = anims.find((c) => /^idle$/i.test(String(c.name || ''))) || anims[0] || null;
        if (idleClip) {
          const act = mixer.clipAction(idleClip);
          act.setLoop(THREE.LoopRepeat, Infinity);
          act.play();
          clips.idle = act;
        } else {
          console.warn('[世界] 三岛 NPC 没有可用 clip，将静止站立: ' + spot.girl);
        }
        npcAnim.push({
          girl: spot.girl,
          mixer,
          clips,
          current: clips.idle ? 'idle' : null,
          urlSet: { idle: spot.model },   // ★ 只有 idle：其余动作请求会安全失败并保持 idle
        });
        console.log('[世界] 三岛 NPC 就位: ' + spot.girl + ' @' + spot.islandId
          + '（clip ' + (idleClip ? idleClip.name : '无') + '，身高沿用资产原值）');
      } catch (e) {
        console.warn('[世界] 三岛 NPC 装载异常: ' + spot.girl + ' → ' + (e && e.message));
      }
    }
  })();

  /** 切换某个 NPC 的动画（异步加载对应 clip 文件） */
  async function switchNpcAnim(girl, name) {
    const rec = npcAnim.find((n) => n.girl === girl);
    if (!rec) return false;
    return switchMixerClip(rec, name);
  }

  // ---------- 换装系统（v1） ----------
  // 配置在文件上方（紧跟 npcAnim 声明），这里只放行为。
  // 技术背景与 v1 限制见上方 OUTFITS 的注释。
  /**
   * 给某个 NPC 换装。成功返回 {ok:true,...}，失败返回 {ok:false, reason}（不抛错）。
   */
  async function applyOutfit(girl, id) {
    const list = OUTFITS[girl];
    if (!list || !list.length) return { ok: false, reason: 'no_outfits' };
    const rec = npcAnim.find((n) => n.girl === girl);
    const npc = npcObjs.find((n) => n.girl === girl);
    if (!rec || !npc) return { ok: false, reason: 'npc_not_ready' };
    const def = list.find((o) => o.id === id) || list[0];
    // LOD 优先：只有该服装提供 idleLod 且开关打开时才替换
    const useLod = !!(def.idleLod && lodEnabled());
    const url = useLod ? def.idleLod : (def.idle || NPC_ANIM_MODELS[girl].idle);

    const gltf = await loadGLB(url);
    if (!gltf) return { ok: false, reason: 'load_failed', url };
    const src = gltf.scene || gltf;
    const mixer = new THREE.AnimationMixer(src);
    const clips = {};
    for (const clip of (gltf.animations || [])) {
      const act = mixer.clipAction(clip);
      act.setLoop(THREE.LoopRepeat, Infinity);
      clips.idle = act;
    }
    if (!clips.idle) { console.warn('[换装] 模型没有动画 clip:', url); return { ok: false, reason: 'no_clip', url }; }
    clips.idle.play();

    const oldHolder = npc.obj;
    const holder = placeModel(src, npc.pos, 1.9, 0);   // 面向 +Z（玩家来的方向）
    scene.add(holder);
    npc.obj = holder;

    try { rec.mixer.stopAllAction(); } catch (e) { /* 忽略 */ }
    if (oldHolder && oldHolder !== holder) {
      const parent = oldHolder.parent || scene;
      parent.remove(oldHolder);
      // 释放旧模型：几何体 + 材质 + 贴图都要 dispose。
      // 只 dispose 几何体会导致纹理泄漏（实测：连切 3 次换装，textures 31→42，
      // 切回默认后涨到 51 —— 每换一次都多留一套贴图在显存里）。
      try {
        oldHolder.traverse((o) => {
          if (o.geometry) o.geometry.dispose();
          const mats = o.material ? (Array.isArray(o.material) ? o.material : [o.material]) : [];
          for (const m of mats) {
            if (!m) continue;
            for (const key of ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap', 'aoMap', 'alphaMap', 'specularMap']) {
              const tex = m[key];
              if (tex && typeof tex.dispose === 'function') tex.dispose();
            }
            if (typeof m.dispose === 'function') m.dispose();
          }
        });
      } catch (e) { /* 忽略 */ }
    }

    rec.mixer = mixer;
    rec.clips = clips;
    rec.current = 'idle';
    // 换装态下只允许 idle（其余动作请求会因 urlSet 里没有该键而安全失败）
    rec.urlSet = def.idle ? { idle: def.idle } : NPC_ANIM_MODELS[girl];

    outfitNow[girl] = { id: def.id, label: def.label };
    try { localStorage.setItem('bn_adv_outfit_' + girl, def.id); } catch (e) { /* 忽略 */ }
    console.log('[换装] ' + girl + ' → ' + def.label + '  (' + url + ')');
    return { ok: true, girl, id: def.id, label: def.label, url };
  }

  /** 循环切换某个 NPC 的服装（U 键用） */
  async function cycleOutfit(girl = 'luxi') {
    const list = OUTFITS[girl];
    if (!list || !list.length) return { ok: false, reason: 'no_outfits' };
    const cur = (outfitNow[girl] && outfitNow[girl].id) || list[0].id;
    const i = Math.max(0, list.findIndex((o) => o.id === cur));
    const next = list[(i + 1) % list.length];
    return applyOutfit(girl, next.id);
  }

  // ---------- 玩家跳舞 + NPC 情绪反馈 ----------
  // 舞单直接复用 dance_lib 里 14 支已烘焙 Mixamo 舞蹈（52/52 骨骼、根位移已剔除）。
  // 判定在 dance_react.js（纯逻辑，qa/test_dance_react.mjs 60 条断言覆盖），这里只负责：
  //   播放/停止 → 找最近 NPC → 按判定改情绪与关系值 → 播 NPC 反应动作 → 写审计。
  const ARCH_LABEL = { hiphop: '嘻哈', break: '布雷克', jazz: '爵士', latin: '拉丁', club: '夜店', soft: '身韵' };
  const DANCE_LIST = listDances().map((d) => {
    const cls = classifyDance(d);
    return { ...d, label: (ARCH_LABEL[cls.archetype] || cls.archetype) + '·' + d.id, archetype: cls.archetype };
  });
  let danceIdx = 0;
  let playerDancing = false;
  let danceTargetBpm = null;          // D域集成：可选目标 BPM（诊断口 setDanceBpm 设置），null=保持原速
  let emotion = loadEmotion();        // {joy,anger,sorrow,delight,intimacy}，可负
  const lastReactAt = {};             // girl -> 秒（冷却）
  const danceLog = [];                // 审计环形缓冲（最近 30 条）
  let lastDanceDecision = null;

  const currentDance = () => DANCE_LIST[danceIdx] || DANCE_LIST[0];
  const publicDance = (d) => (d ? {
    id: d.id, label: d.label, file: d.file, bpm: d.bpm, dur: d.dur, tags: d.tags, archetype: d.archetype,
  } : null);

  function danceTip(text, ms = 2600) {
    tip.textContent = text;
    tip.style.display = 'block';
    clearTimeout(danceTip._t);
    danceTip._t = setTimeout(() => { tip.style.display = 'none'; }, ms);
  }

  /** 找最近的少女（水平距离） */
  function nearestGirl(maxDist = DANCE_RULES.senseRadius) {
    let best = null;
    const p = controller.player.pos;
    for (const n of npcObjs) {
      const d = Math.hypot(n.pos.x - p.x, n.pos.z - p.z);
      if (d <= maxDist && (!best || d < best.dist)) best = { girl: n.girl, dist: d };
    }
    return best;
  }

  /**
   * 待机自转：让玩家附近的一位少女跳一段舞（自娱自乐）。
   * 返回触发了谁，没触发返回 null。供主循环在玩家静止时自动调用，
   * 也供诊断口手动调用（"让她跳给我看"）。
   */
  function triggerIdleDance(opts = {}) {
    const near = nearestGirl(opts.maxDist || 7);
    if (!near) return null;
    const set = NPC_ANIM_MODELS[near.girl] || {};
    if (!set.dance) return null;   // 该角色没有舞蹈动画资源
    const rec = npcAnim.find((n) => n.girl === near.girl);
    if (!rec) return null;
    const nowMs = performance.now();
    idleDanceLocks.set(near.girl, nowMs + IDLE_DANCE_DURATION);
    switchNpcAnim(near.girl, 'dance').catch(() => {});
    lastIdleDanceMs = nowMs;
    // 到点自动解锁——解锁后主循环下一帧会把她拉回 idle
    setTimeout(() => {
      idleDanceLocks.delete(near.girl);
    }, IDLE_DANCE_DURATION);
    if (!opts.silent) danceTip(`${npcName(near.girl)}哼起旋律，轻轻跳了起来`, 2600);
    return { girl: near.girl, dist: +near.dist.toFixed(2) };
  }

  /** npcName 兜底（避免待机提示写死"她"） */
  function npcName(girl) {
    return ({ luxi: '律析', aliu: '阿琉', lingyue: '聆月', duo: '律析' })[girl] || '她';
  }

  /** 选下一支舞（V 键）。跳舞中先停，避免边跳边换。 */
  function cycleDance() {
    if (playerDancing) stopDance();
    danceIdx = (danceIdx + 1) % DANCE_LIST.length;
    const d = currentDance();
    const near = nearestGirl(6);
    let hint = '';
    if (near) {
      const aff = danceAffinity(d, near.girl);
      hint = `（${GIRL_PROFILES[near.girl].name}在旁边：${aff.compatible ? '合她口味' : aff.disliked ? '她不吃的' : '不对味'}）`;
    }
    danceTip(`选舞 [${danceIdx + 1}/${DANCE_LIST.length}]：${d.label}${hint}`, 2400);
    return { index: danceIdx, dance: publicDance(d), hint };
  }

  /** 把玩家换成指定舞（同一个 rec 复用到玩家模型上） */
  async function playPlayerDance(dance) {
    const rec = playerAnim.rec;
    if (!rec) return { ok: false, reason: 'player_model_not_ready' };
    // 只有"换了一支舞"才丢弃缓存。之前无条件 delete，导致同一支舞重跳也要重新下载 11MB，
    // 实测这让一次"重跳"耗时数秒（顺手把反馈冷却都等过期了，也让手感变钝）。
    if (rec.urlSet.dance !== dance.url) {
      rec.urlSet.dance = dance.url;
      delete rec.clips.dance;
      rec.pending = null;
    }
    const started = await switchMixerClip(rec, 'dance');
    // 若是同一支舞且已经停在 dance，switchMixerClip 会早退 true；重新播一次让它从头开始
    if (started && rec.current === 'dance' && rec.clips.dance) {
      try { rec.clips.dance.reset(); rec.clips.dance.play(); } catch (e) { /* 忽略 */ }
    }
    // D域集成：舞蹈踩点同步——有目标 BPM 时按 action 级 timeScale 调整（不影响 idle/走路）。
    // danceTargetBpm 缺省为 null（未设目标）→ 保持原速，行为与接入前完全一致。
    let appliedRate = 1;
    if (started && rec.clips.dance && Number.isFinite(Number(danceTargetBpm))) {
      appliedRate = syncDanceToBPM(dance, Number(danceTargetBpm));
      try { rec.clips.dance.setEffectiveTimeScale(appliedRate); } catch (e) { /* 忽略 */ }
    }
    return { ok: !!started, current: rec.current, url: dance.url, rate: appliedRate };
  }

  /** 开始跳舞（B 键） */
  async function startDance() {
    if (dialogue.isOpen) return { ok: false, reason: 'dialogue_open' };
    if (playerLookLoading) { danceTip('外观正在加载，请稍后跳舞'); return { ok: false, reason: 'player_look_loading' }; }
    if (playerDancing) return { ok: true, already: true, dance: publicDance(currentDance()) };
    const dance = currentDance();
    const r = await playPlayerDance(dance);
    if (!r.ok) {
      danceTip(`${dance.label} 加载失败（${r.reason}）`, 2200);
      return { ok: false, reason: r.reason, dance: publicDance(dance) };
    }
    playerDancing = true;
    const near = nearestGirl();
    const decision = near ? reactToDance(dance, near) : null;
    if (!near) danceTip(`你在跳 ${dance.label}（附近没有人在看）`, 2200);
    return { ok: true, dance: publicDance(dance), decision };
  }

  /** 停止跳舞（B 键 / 开始移动时自动） */
  function stopDance() {
    if (!playerDancing) return { ok: true, already: true };
    playerDancing = false;
    const rec = playerAnim.rec;
    if (rec) switchMixerClip(rec, 'idle').catch(() => {});
    return { ok: true };
  }

  /**
   * 判定 + 施加反馈。
   * 情绪变化幅度由亲密度加权（applyBehavior 内部乘 intimacyWeight），
   * 关系的信任/好感/张力走原有 dialogue.addStat，保证结局判定不受影响。
   */
  function reactToDance(dance, near) {
    const nowSec = performance.now() / 1000;
    const flags = dialogue.flags();
    const decision = evaluateDanceReaction({
      dance, danceId: dance.id, girl: near.girl, distance: near.dist,
      flags, emotion, nowSec, lastReactionSec: lastReactAt[near.girl] ?? -Infinity,
    });
    lastDanceDecision = decision;

    if (!decision.activated) {
      pushDanceLog({ t: +nowSec.toFixed(2), activated: false, dance: dance.id, girl: near.girl, reason: decision.reason });
      return decision;
    }

    lastReactAt[near.girl] = nowSec;

    const applied = applyBehavior(emotion, decision.behaviorId);
    emotion = applyIntimacy(applied.state, decision.intimacyDelta);
    saveEmotion(emotion);
    // 契约 2：跳舞反馈同步给"正在看的那位"少女，让她的共鸣度真实增长（其他人不动）
    applyGirlBehavior(near.girl, decision.behaviorId, { intimacyOverride: applied.state.intimacy });
    refreshResonanceHud();

    for (const [k, v] of Object.entries(decision.statEffect || {})) {
      if (v) dialogue.addStat(k, v);
    }

    // NPC 反应动作：有 dance 资源就一起跳，没有就用说话/待机
    const set = NPC_ANIM_MODELS[near.girl] || {};
    const want = decision.anim === 'dance' && set.dance
      ? 'dance'
      : (decision.anim === 'talking' && set.talking ? 'talking' : 'idle');
    if (set[want]) {
      switchNpcAnim(near.girl, want).then(() => {
        if (want !== 'idle') {
          setTimeout(() => {
            if (!dialogue.isOpen) switchNpcAnim(near.girl, 'idle').catch(() => {});
          }, 4200);
        }
      }).catch(() => {});
    }

    danceTip(`${decision.girlName}：${decision.line}`, 5200);
    pushDanceLog({
      t: +nowSec.toFixed(2),
      activated: true,
      dance: dance.id,
      girl: near.girl,
      klass: decision.klass,
      hitRule: decision.hitRule,
      node: decision.node,
      gates: decision.gates,
      deltas: applied.deltas,
      weight: applied.weight,
      intimacy: emotion.intimacy,
      line: decision.line,
    });
    console.log('[跳舞] ' + decision.girlName + ' ' + decision.klass + '（' + decision.hitRule + '）: ' + decision.line);
    return decision;
  }

  function pushDanceLog(rec) {
    danceLog.unshift(rec);
    if (danceLog.length > 30) danceLog.length = 30;
  }

  /**
   * 从多 clip GLB 里挑"这次动作该用哪一条"。
   * 坑：Mixamo 分层导出会在文件里留一堆 `Armature|mixamo.com|Layer0.00X` 占位 clip，
   * 真正要播的（Jump / Jumping / ClimbDown）往往排在最后（实测：
   *   luxi_jumping_loop_animation.glb 第 5 条才是 Jumping、
   *   luxi_climb_down_animation.glb  第 4 条才是 ClimbDown）。
   * 以前直接取 animations[0] → 播到占位层，跳跃/下滑动作看起来"没动对"。
   * 这里先滤掉占位层，再按动作名做模糊匹配，匹配不到才回退第一条。
   * @param {string} name 动作名（idle/talking/walk/climb/climb_down/jump/jumping_loop/dance/pickup）
   * @param {Array} clips THREE.AnimationClip 数组
   */
  function pickClipFor(name, clips) {
    if (!clips || !clips.length) return clips && clips[0];
    const isPlaceholder = (c) => /^Armature\|mixamo\.com\|Layer0\.\d+$/i.test(String(c.name || '').trim());
    const real = clips.filter((c) => !isPlaceholder(c));
    const pool = real.length ? real : clips.slice();
    const n = String(name || '').toLowerCase();
    const cn = (c) => String(c.name || '').toLowerCase();
    const target = pool.find((c) => cn(c) === n)                       // 完全同名
      || pool.find((c) => {
        const cname = cn(c);
        if (n.includes('climb_down')) return /climb.?down|jump.?down/.test(cname);   // 下滑
        if (n.includes('jumping_loop')) return /jumping/.test(cname);               // 滞空循环
        if (n.includes('jump')) return /jump/.test(cname);                          // 起跳
        if (n.includes('climb')) return /climb/.test(cname);                        // 上爬
        if (n.includes('pickup')) return /pickup|pick.?up/.test(cname);
        if (n.includes('dance')) return /dance|mixamo/.test(cname);
        return cname.includes(n);                                                  // 其余：包含即算
      })
      || pool[0];
    return target;
  }

  /**
   * 通用：给某个 mixers 记录切换到指定 clip（异步加载对应文件，缓存复用）。
   * @param {object} rec { mixer, clips, current, urlSet }
   * @param {string} name idle/talking/walk/climb/climb_down/jump/jumping_loop/dance
   */
  async function switchMixerClip(rec, name) {
    if (rec.current === name) return true;
    if (rec.pending === name) return false;   // 已经在加载同一个 clip，避免重复请求
    const url = rec.urlSet[name];
    if (!url) return false;
    if (rec.clips[name]) {
      for (const [k, act] of Object.entries(rec.clips)) {
        if (k === name) { act.reset(); act.setEffectiveWeight(1); act.play(); }
        else act.fadeOut(0.2);
      }
      rec.current = name;
      return true;
    }
    // 关键：18MB 级 clip 加载需要几百毫秒，期间每帧都会调用本函数。
    // 没有 pending 守卫会导致"雷群"——同帧发起几十个相同请求，
    // 表现为状态长期停在旧动作、切换明显滞后。
    rec.pending = name;
    try {
      const gltf = await loadGLB(url);
      if (disposed || !gltf || !gltf.animations || !gltf.animations.length) return false;
      // 多 clip 文件里挑"这次动作对应那条"（滤掉 Mixamo 占位层，见 pickClipFor）。
      // 老单 clip 文件 animations[0] 就是唯一 clip，行为不变。
      const clip = pickClipFor(name, gltf.animations);
      const act = rec.mixer.clipAction(clip);
      act.setLoop(THREE.LoopRepeat, Infinity);
      rec.clips[name] = act;
      for (const [k, a] of Object.entries(rec.clips)) {
        if (k === name) { a.reset(); a.setEffectiveWeight(1); a.play(); }
        else a.fadeOut(0.2);
      }
      rec.current = name;
      return true;
    } finally {
      if (rec.pending === name) rec.pending = null;
    }
  }

  // ---------- 子系统 ----------
  const triggers = createTriggers(scene);
  const inventory = createInventory({ items: world.items });
  const dialogue = createDialogue({
    onFlag: (flag) => {
      tip.textContent = '剧情标记：' + flag;
      tip.style.display = 'block';
      setTimeout(() => { tip.style.display = 'none'; }, 1600);
      // 剧情选择也喂给情绪层：不同行为按亲密度加权改变喜怒哀乐（不是每个 flag 都算）
      const id = String(flag || '');
      const behavior = /honest|believe|her$|truth_accepted|echo_awakened/.test(id) ? 'talk_honest'
        : /rude|refuse|cold|reject/.test(id) ? 'talk_rude'
          : null;
      if (behavior) {
        const applied = applyBehavior(emotion, behavior);
        emotion = applied.state;
        saveEmotion(emotion);
        // 少女的独立共鸣度不再按 flag 名猜，统一走 onRapport（按剧本 effect 结算）
        console.log('[情绪] 对话行为 ' + behavior + '（权重 ' + applied.weight + '×）→ ' + JSON.stringify(applied.deltas));
      }
    },
    // 对话里的信任/好感变化 → 同步给说话的少女（每句台词只结算一次）
    // 第三参 scriptId 由 dialogue.applyEffect 传入（旧两参调用兼容：undefined 不过滤）
    onRapport: (npc, amount, scriptId) => {
      if (!GIRL_IDS_SET.has(npc)) return;
      // 防刷：第三幕抉择（act3_*）紧贴结局判定，+18信任/+12好感 若换算共鸣
      // 等于临判定前白送律析 +15 共鸣。终幕只记剧情，不计共鸣。
      if (String(scriptId || '').startsWith('act3_')) {
        tip.textContent = '终幕的抉择已记下（此刻的话语不再改变共鸣）';
        tip.style.display = 'block';
        setTimeout(() => { tip.style.display = 'none'; }, 1800);
        return;
      }
      const gain = Math.sign(amount) * Math.max(1, Math.round(Math.abs(amount) / 2));
      const r = applyGirlBehavior(npc, gain > 0 ? 'talk_kind' : 'talk_rude', {
        resonanceDelta: gain, intimacyOverride: emotion.intimacy,
      });
      const name = (GIRLS[npc] || {}).name || npc;
      tip.textContent = name + ' 共鸣 ' + (gain > 0 ? '+' : '') + gain + ' → ' + Math.round(r.resonance);
      tip.style.display = 'block';
      setTimeout(() => { tip.style.display = 'none'; }, 1800);
      refreshResonanceHud();
    },
    // 关对话后 1.2s 内不再自动搭话（时间戳式，不依赖帧循环）
    onClose: () => { dialogueCooldownUntil = Date.now() + 1200; },
    // 动态回答的环境来源：主世界时为初始乐台；四岛模式传当前岛，让 NPC 按场景/进度记忆
    // 真实岛状态在 window.__islandsMain.state().runtime（islands_integration.js 暴露），
    // 而非注入的 islandsMode.state()——后者没有 state() 方法，旧写法永远回退 island:'a'。
    getEnvironment: () => {
      if (islandsMode && islandsMode.isActive && islandsMode.isActive()) {
        try {
          const api = (typeof window !== 'undefined') ? window.__islandsMain : null;
          const st = (api && typeof api.state === 'function' ? api.state() : null) || {};
          const rt = st.runtime || {};
          const k = rt.key || (rt.island ? String(rt.island).replace('island_', '').charAt(0) : '');
          if (k) return { island: k, stage: rt.title || (k + ' 岛'), via: 'island' };
        } catch (_) { /* 读不到走兜底 */ }
        return { island: 'a', stage: 'A 岛', via: 'island' };
      }
      return { island: 'main', stage: '初始乐台', via: 'main' };
    },
  });
  // 背包面板 / 拾取提示 / 对话框全部挂进 UI 覆盖层（随 wrap 一起销毁，压力测试不残留）
  overlay.appendChild(inventory.el);
  overlay.appendChild(inventory.prompt);
  overlay.appendChild(dialogue.el);

  // ---------- 三件解谜道具 → 音符锁的严格校验（C4） ----------
  // 数字即"使用道具"：2=先扬琴键 / 1=后抑齿轮 / 3=终归位水晶。
  // 必须三件都拾到，且按 2→1→3 输入，才允许 parkour 真正解锁传送门。
  const PUZZLE_PROP_BY_DIGIT = {
    2: { type: 'piano_key', name: '先扬 · 钢琴琴键' },
    1: { type: 'gear_part', name: '后抑 · 节拍齿轮' },
    3: { type: 'echo_crystal', name: '终归位 · 回声水晶' },
  };
  const PUZZLE_PROP_ORDER = ['2', '1', '3'];
  function puzzlePropGate(digit, input) {
    const counts = inventory.state().counts;
    // 1) 三件道具必须全部在背包里（缺任何一件都不许开始"使用"）
    for (const key of PUZZLE_PROP_ORDER) {
      const p = PUZZLE_PROP_BY_DIGIT[key];
      if (!(Number(counts[p.type]) > 0)) {
        return { ok: false, reason: '还缺「' + p.name + '」。三件道具都在对应石碑的岛上，先去找齐。' };
      }
    }
    if (digit === '__submit__') return { ok: true };
    // 2) 同一件不能用两次；3) 必须严格按先扬→后抑→终归位
    const d = String(digit);
    if (!PUZZLE_PROP_BY_DIGIT[d]) return { ok: false, reason: '这里只有三件道具可用。' };
    if ((input || []).some((x) => String(x) === d)) return { ok: false, reason: '同一件道具不能用两次。' };
    if (d !== PUZZLE_PROP_ORDER[(input || []).length]) {
      return { ok: false, reason: '锁没有反应。再想想石碑上的话：先扬，后抑，终归位。' };
    }
    return { ok: true };
  }

  // ---------- 跑酷 / 空气墙 / 存档点 / 传送 / 解密 ----------
  const parkour = createParkour({ scene, world, puzzleGate: puzzlePropGate });

  // ---------- D域集成：BOSS 终局模块（契约3，独立模块 + 诊断口驱动）----------
  // 默认不创建（4 件 raw 共 43.85MB，绝不进首屏）；只在玩家主动发起终局挑战时创建。
  let boss = null;
  let bossLastResult = null;
  let bossResultEl = null;         // BOSS 结算面板 DOM（一次只挂一个）
  let lastBossSfxAt = -Infinity;   // BOSS 判定音效节流（≥60ms 一次，避免密集拍点刷成噪音）
  function startBoss(opts = {}) {
    if (boss && boss.state().running) return { ok: false, reason: 'already_running' };
    // 组装 gate 判据所需快照（与 BOSS 模块 gateFromStats 的宽容读取对齐）
    const pkSnap = parkour.state();
    const snap = {
      inventory: { counts: inventory.state().counts },
      parkour: { clues: pkSnap.clues || {}, portals: pkSnap.portals || [] },
    };
    boss = createBossStage({
      THREE, scene, camera, renderer,
      towerPos: opts.towerPos,
      stats: snap, flags: dialogue.flags(),
      // 判定音效：只用 audio_sfx.js 已有的名字（checkpoint/ui_click/puzzle_fail/combo）。
      // 每 10 连击的里程碑优先播 'combo'；其余 perfect→checkpoint / good→ui_click / miss→puzzle_fail。
      onJudge: (j) => {
        try {
          const now = performance.now();
          if (now - lastBossSfxAt < 60) return;
          const judgement = j && j.judgement;
          const combo = Number(j && j.combo) || 0;
          let name = null;
          if (judgement !== 'miss' && combo > 0 && combo % 10 === 0) name = 'combo';
          else if (judgement === 'perfect') name = 'checkpoint';
          else if (judgement === 'good') name = 'ui_click';
          else if (judgement === 'miss') name = 'puzzle_fail';
          if (!name) return;
          lastBossSfxAt = now;
          playSfx(name, name === 'combo' ? { comboIndex: combo } : undefined);
        } catch (e) { /* 音效失败绝不影响判定 */ }
      },
      onFinish: (result) => {
        bossLastResult = result || null;
        const passed = !!(result && result.passed);
        const overall = Number(result && result.overall) || 0;
        const segments = Array.isArray(result && result.segments) ? result.segments : [];
        const hits = Number(result && result.hits) || 0;
        const misses = Number(result && result.misses) || 0;
        const maxCombo = Number(result && result.maxCombo) || 0;
        showBossResult({
          passed, overall, segments, hits, misses, maxCombo,
          retry: () => startBoss({ towerPos: opts.towerPos }),
        });
        // 世界入口进 BOSS 时停了移动输入，结束（无论成败）立刻还回去
        try { controller.setInputEnabled(true); } catch (e) { /* 忽略 */ }
        // 只消费分段评级，不新增/改写结局分支（契约3；结局仍走既有 openEnding 入口）
      },
    });
    if (!boss.canStart()) return { ok: false, reason: 'gate_locked', gate: boss.gate() };
    boss.start();
    return { ok: true, gate: boss.gate() };
  }

  /** BOSS 结算面板：结构与文案在此，视觉全在 CSS（.boss-result 等） */
  function showBossResult({ passed, overall, segments, hits, misses, maxCombo, retry }) {
    if (bossResultEl) { bossResultEl.remove(); bossResultEl = null; }
    const host = document.getElementById('adv-layer') || document.body;
    const el = document.createElement('div');
    el.className = 'boss-result ' + (passed ? 'is-pass' : 'is-fail');
    const accPct = Math.round(overall * 100) + '%';
    const segHtml = segments.map((s) => {
      const name = (s && s.name) || '分段';
      const acc = Math.round((Number(s && s.acc) || 0) * 100) + '%';
      return '<div class="boss-result__seg">' +
        '<span class="boss-result__seg-name">' + name + '</span>' +
        '<span class="boss-result__seg-acc">' + acc + '</span>' +
        '</div>';
    }).join('');
    el.innerHTML = [
      '<div class="boss-result__card">',
      '  <div class="boss-result__title">',
      passed ? '节拍共鸣 · 塔归位' : '节拍紊乱 · 再来',
      '  </div>',
      '  <div class="boss-result__grade">' + accPct + '</div>',
      '  <div class="boss-result__line">',
      '    命中 <b>' + hits + '</b>　·　失误 <b>' + misses + '</b>　·　最大连击 <b>' + maxCombo + '</b>',
      '  </div>',
      '  <div class="boss-result__segs">' + segHtml + '</div>',
      '  <div class="boss-result__acts">',
      '    <button type="button" class="adv-btn adv-btn--primary" id="boss-retry">再来一次</button>',
      '    <button type="button" class="adv-btn adv-btn--ghost" id="boss-continue">继续</button>',
      '  </div>',
      '</div>',
    ].join('');
    host.appendChild(el);
    bossResultEl = el;
    const retryBtn = el.querySelector('#boss-retry');
    const contBtn = el.querySelector('#boss-continue');
    const close = () => { if (bossResultEl === el) { bossResultEl.remove(); bossResultEl = null; } };
    if (contBtn) contBtn.addEventListener('click', close);
    if (retryBtn) retryBtn.addEventListener('click', () => {
      close();
      const r = typeof retry === 'function' ? retry() : null;
      if (r && r.ok) {
        try { controller.setInputEnabled(false); } catch (e) { /* 忽略 */ }
        showTip('终局节拍 · A / S / D 或 ← ↓ → 击打　Esc 中止');
      } else if (r && r.reason === 'gate_locked') {
        const g = r.gate || {};
        const missing = [
          !g.shards && '找齐碎片（坠饰×1 · 歌页×1 · 音符碎片×8）',
          !g.stele && '读齐三块石碑的线索',
          !g.portal && '解锁通往终端塔的传送门',
        ].filter(Boolean).join('；');
        showTip('节拍器还没醒：' + (missing || '条件未满足'));
      }
    });
  }

  const showTip = (text) => {
    tip.textContent = text;
    tip.style.display = 'block';
    clearTimeout(parkour._tipTimer);
    parkour._tipTimer = setTimeout(() => { tip.style.display = 'none'; }, 1800);
  };
  parkour.setTip(showTip);

  // ---------- 音效（task-12 / audio_sfx.js）：全程序化合成，零音频资产 ----------
  // 契约（模块文档给的挂载清单）：createSfx({volume}) + attachAutoResume()（首次按键/点击自动 resume，
  // 躲开浏览器自动播放策略）；play(name, opts) 播放。
  // 失败绝不能影响玩法：模块构造抛错 → sfx 退化为 no-op 桩。
  let sfx = null;
  try {
    sfx = createSfx({ volume: 0.7 });
    if (sfx && typeof sfx.attachAutoResume === 'function') sfx.attachAutoResume();
  } catch (e) {
    console.warn('[音效] 初始化失败，本次静音运行:', e && e.message);
    sfx = null;
  }
  /** 安全播放：模块缺失/名字不对/音频上下文未就绪 一律静默 */
  const playSfx = (name, opts) => {
    if (!sfx || !name) return false;
    try { return sfx.play(name, opts) !== false; } catch (e) {
      console.warn('[音效] 播放失败 ' + name + ':', e && e.message);
      return false;
    }
  };

  // ---------- 足迹（task-17 / footprints.js） ----------
  // 契约：createFootprints({ scene }) + 每帧 update(dt, { pos, yaw, onGround, groundY, speed })
  let footprints = null;
  try {
    footprints = createFootprints({ scene });
  } catch (e) {
    console.warn('[足迹] 初始化失败，跳过:', e && e.message);
    footprints = null;
  }

  const controller = createController({
    scene, camera, dom: canvas, world, playerObj,
    hooks: {
      groundYAt: (x, z) => parkour.groundYAt(x, z),
      constrain: (pos, onGround, onDeck) => parkour.constrain(pos, onGround, onDeck),
      respawnTarget: () => parkour.respawnPoint(),
      // 跳跃/落地音效：落地由 controller 用"上一帧在空中 → 本帧落地"的状态变化触发，
      // 不会每帧播（否则贴地行走会刷成机关枪）。
      onAction: (kind) => {
        if (kind === 'jump') playSfx('jump');
        else if (kind === 'land') playSfx('land');
      },
    },
  });

  // 结局状态（供雕塑交互与主循环共用）
  let endingOpen = false;
  let lastEnding = null;
  let endingDanceLock = false;   // 结局演出期间锁住 NPC 动画，不让主循环切回 idle
  let pickupReactionTimer = null; // 拾取反应动作的复位定时器
  let pendingEnding = false;

  // 待机自转：玩家闲着时，附近少女偶尔自己跳一段。
  // idleDanceLocks: girl → 到期时间戳(ms)，期间主循环不把她强行拉回 idle。
  const idleDanceLocks = new Map();
  let lastIdleDanceMs = -Infinity;   // 上次自动跳舞时刻，用于冷却
  const IDLE_DANCE_COOLDOWN = 24000; // 冷却 24s，避免跳得太频繁打扰玩家
  // 锁时长需覆盖 dance GLB 首次按需加载（数 MB，实测可占 1~4s）+ 跳舞演出，
  // 否则会出现"舞刚起来锁就到期、被 talking/idle 覆盖"的闪断。
  const IDLE_DANCE_DURATION = 7000;  // 7s：给加载留足余量

  // ---------- 世界观与剧情：注册三幕剧本 ----------
  dialogue.registerScripts(ACT_SCRIPTS);

  // ---------- 3D 世界空间互动界面 ----------
  // cycleOnPress: 半径内有多个目标时，连按 E 可切换目标（task-7 / ui3d.js）。
  // 向后兼容：没有多目标时 tryInteract() 行为与原来完全一致。
  const interaction = createInteraction3D(scene, { camera, cycleOnPress: true });
  // NPC 头顶姓名牌（含好感弧）
  const nameplates = [];
  for (const n of npcObjs) {
    // 姓名牌读 GIRLS（registerNpcProfiles 注入的三位新角色也在里面）。
    // 原来是"非 luxi/aliu 一律显示聆月"的三元兜底 —— 三岛 NPC 接进来后会全部误显示成「聆月」，
    // 看着像数据没加载，实际是兜底逻辑，必须改成查表。
    const prof = GIRLS[n.girl] || {};
    const np = createNameplate(
      girlNameOf(n.girl),
      hexColorOf(prof.color, 0x94d2bd),
    );
    np.sprite.position.set(n.pos.x, n.pos.y + 2.35, n.pos.z);
    scene.add(np.sprite);
    // 记下 name：姓名牌文字是画进 canvas 的 sprite，读不出来；
    // 存一份明文供 QA 断言"三个新人头顶不是聆月"。
    nameplates.push({ girl: n.girl, np, name: girlNameOf(n.girl) });
  }
  // 离屏目标指示器
  const pointer = createOffscreenPointer();
  overlay.appendChild(pointer.el);

  // ---------- 注册 3D 交互对象 ----------
  // 1) 三位少女：走近显示「[E] 交谈」，按 E 与她对话；
  //    打过首遇节奏关的（loadRhythmSeen 有记录）追加「[R] 再合奏一曲」。
  //    初始 label 保持素文案：RHYTHM_SEEN_KEY 在下方才初始化（TDZ），
  //    这里不能调 loadRhythmSeen()；由 refreshNpcReplayLabels() 在首个慢速 HUD tick 补齐。
  const npcInteractRecs = {};
  for (const n of npcObjs) {
    npcInteractRecs[n.girl] = interaction.register({
      id: 'npc_' + n.girl,
      label: '[E] 交谈',
      anchor: new THREE.Vector3(n.pos.x, n.pos.y, n.pos.z),
      radius: PARAMS.interactRadius,
      labelHeight: 2.0,
      colorHex: hexColorOf((GIRLS[n.girl] || {}).color, 0x94d2bd),
      onInteract: () => {
        const cfg = NPC_SCRIPTS[n.girl];
        if (!cfg) return;
        const flags = dialogue.flags();
        const talked = Object.keys(flags).some((f) => f.startsWith(n.girl + '_'));
        dialogue.start(talked ? cfg.second : cfg.first);
      },
    });
  }
  /** 按首遇打歌记录同步 NPC 交互文案（幂等：文字没变不重绘 canvas） */
  function refreshNpcReplayLabels() {
    const seen = loadRhythmSeen();
    for (const [girl, rec] of Object.entries(npcInteractRecs)) {
      if (!rec) continue;
      const text = seen[girl] ? '[E] 交谈　[R] 再合奏一曲' : '[E] 交谈';
      if (rec.labelText === text) continue;
      rec.labelText = text;
      rec._variant = null;   // 强制 ui3d.applyVariant 按新文字重建标签贴图
    }
  }

  // 2) 可拾取物：走近显示「[E] 拾取」
  for (const it of world.items) {
    const rec = interaction.register({
      id: 'item_' + it.id,
      label: '[E] 拾取 · ' + it.name,
      anchor: it.mesh.position.clone(),
      radius: PARAMS.pickupRange,
      labelHeight: 0.85,
      colorHex: 0x6fe6ff,
      onInteract: () => {
        const ok = inventory.pick(it);
        if (ok) tip.textContent = '已拾取：' + it.name;
        else tip.textContent = '这里已经空了';
        tip.style.display = 'block';
        setTimeout(() => { tip.style.display = 'none'; }, 1400);
        // 拾取后禁用交互，避免对空气反复提示
        rec.disabled = true;
        // NPC 拾取反应：最近的少女播一次 pickup 动作（播完自动回 idle）
        if (ok) triggerNearbyPickupReaction();
      },
    });
    rec.__item = it;   // 供每帧同步浮动位置
  }

  // 3) 石碑：走近显示「[E] 阅读」
  //
  // 坐标不再写死。v1（三岛，跨度 26m）时代这里写的是固定 Vector3：
  //   stele_mid  (2.2, 1.2, -13.2)   → v2 七岛布局下正好落在 low 岛半径内，但 y 比岛面低 1.4m：
  //                                    实测碑顶 2.4 / 岛面 2.6 → 整块埋进岛面以下，肉眼看不见
  //   stele_high (-2.0, 3.4, -27.6)  → 该点 groundYAt() 返回 null（不在任何地面盘上）
  //                                    实测从 +8m 丢下去一路掉到 y=-214，即"悬空在虚空里"
  // 现在改成「岛 id + 岛内偏移」推导：岛一移动，石碑自动跟随，贴地高度直接取岛面 y。
  // 偏移都在对应岛的碰撞盘（r*1.0）范围内，保证站得上去、按得到 E。
  const STELE_SPOTS = {
    stele_home: { island: 'home', dx: 2.4, dz: 2.6 },     // 出生岛·断碑（出生环旁）
    stele_stage: { island: 'stage', dx: 0, dz: 2.4 },     // 初始乐台·归合碑（台心靠前）
    stele_mid: { island: 'mid', dx: 1.4, dz: -2.3 },      // 中岛·墙下碑（攀爬墙前）
    stele_high: { island: 'high', dx: -2.2, dz: -1.6 },   // 高岛·乐台碑（聆月那侧）
  };
  function steleWorldPos(id) {
    const spot = STELE_SPOTS[id];
    if (!spot) return null;
    // 初始乐台与七岛数据分开维护（保住 qa/airwall_qa.mjs 的 7 岛断言），这里补一个查找回落
    const isl = (world.islands || []).find((i) => i.id === spot.island)
      || (world.stageIsland && world.stageIsland.id === spot.island ? world.stageIsland : null);
    if (!isl) return null;
    return new THREE.Vector3(isl.pos[0] + spot.dx, isl.pos[1], isl.pos[2] + spot.dz);
  }
  const steleSlabs = [];
  for (const s of STELE) {
    const pos = steleWorldPos(s.id);
    if (!pos) continue;
    // 石碑本体（一块倾斜石板）——模型加载成功时会被 stele.glb 替换
    const slab = new THREE.Mesh(
      new THREE.BoxGeometry(0.7, 1.2, 0.16),
      new THREE.MeshStandardMaterial({ color: 0x2d3654, roughness: 0.9, metalness: 0.08 }),
    );
    slab.position.copy(pos);
    slab.position.y += 0.6;
    slab.rotation.z = 0.06;
    scene.add(slab);
    steleSlabs.push({ id: s.id, slab, pos });

    interaction.register({
      id: 'stele_' + s.id,
      label: '[E] 阅读 · ' + s.title,
      anchor: new THREE.Vector3(pos.x, pos.y + 0.1, pos.z),
      radius: PARAMS.interactRadius,
      labelHeight: 1.5,
      colorHex: 0xcdd6f4,
      onInteract: () => {
        // 读碑 = 拿到「音符锁」的一个位（三块碑各给一个音，要跑三个岛才能解）
        const isNew = parkour.seeStele(s.id);
        dialogue.readText(s.title, s.text, '石碑');
        if (isNew) {
          playSfx('stele_open');          // ★★ 石碑翻开（首次读到线索才响，重复读不响）
          const n = parkour.clueCount();
          showTip('石碑线索 ' + n + '/3' + (n >= 3 ? '　·　去归航门按 F 解音符锁' : ''));
        }
      },
    });
  }

  // 石碑 3D 模型升级：models/blockout/stele_v2.glb 存在就用它替换石板（底面 y=0、朝 -Z、高 2.2m）。
  // 2026-11-17 A3：v1（5.09MB）→ v2（14.28MB）。v2 是新主石碑资产（更细），
  // 体积变大但**不影响启动**：它在 queueDeferredVisual 里，玩家关掉指引后才取。
  // 取不到（404/解析失败）→ 静默保留程序化石板，玩法不受影响（loadGLB 内部已 return null）。
  // 回退：把下面这行换回 'models/blockout/stele.glb' 即可，其余代码不用动。
  //
  // 注意这里**不要引用 `disposed`**：它在本函数后半段才 `let` 声明，
  // 而这段 async 闭包可能在声明执行前就被微任务唤醒 → TDZ 报错
  // （实测症状：错误被 .catch 吞掉，石碑"有时换成模型、有时没换"）。
  // 改用 wrap（覆盖层 DOM）是否还挂在文档上来判断实例是否已销毁，零 TDZ 风险。
  queueDeferredVisual('石碑模型 stele_v2.glb', () => {
    (async () => {
      const g = await loadGLB('models/blockout/stele_v2.glb');
      if (!g || !g.scene || !steleSlabs.length) return;
      if (wrap.isConnected === false) return;   // 已 dispose
      const src = g.scene;
      for (const rec of steleSlabs) {
        try {
          const obj = normalizeTo(src.clone(true), 2.2);
          fixMaterials(obj);
          obj.position.add(rec.pos);       // normalizeTo 已把脚底对到 y=0，这里叠加世界坐标
          obj.rotation.y = -0.35;          // 略斜，正面对着岛心来路
          obj.name = 'stele-model-' + rec.id;
          scene.add(obj);
          rec.slab.visible = false;        // 藏掉占位石板
          rec.model = obj;
        } catch (e) {
          console.warn('[石碑] 模型放置失败:', rec.id, e && e.message);
        }
      }
      console.log('[石碑] 已用 3D 模型替换 ' + steleSlabs.filter((r) => r.model).length + ' 块石碑');
    })().catch((e) => console.warn('[石碑] 装载钩子异常:', e && e.message));
  });

  // 4) 三幕主线：到达指定位置触发（只触发一次）
  // 注意：出生点在 (0,0.05,2.2)，第一幕盒子必须放在出生点之外，
  // 否则开局立刻触发、once 被消耗，玩家再也看不到。
  //
  // 第二幕（三面）：剧本说的是「高岛的风比别处冷。乐符雕塑立在那里」，
  // 而雕塑 v2 起立在终端塔（第 7 座岛，0,14.5,-72）。旧盒子 (z -29..-23, y 3..7.5)
  // 在 v2 里悬在 low→mid 的桥上方，玩家踩桥就触发，和"高岛/雕塑"完全对不上。
  // 现在改成终端塔落岛即触发。
  const ACT_TRIGGERS = [
    { id: 'act1', script: 'act1_open', box: { min: { x: -5, y: 0, z: -2.5 }, max: { x: 5, y: 3, z: 0.6 } } },
    { id: 'act2', script: 'act2_memory', box: { min: { x: -3.5, y: 14.5, z: -75.0 }, max: { x: 3.5, y: 18.2, z: -69.0 } } },
  ];
  for (const a of ACT_TRIGGERS) {
    triggers.add({
      id: a.id,
      min: a.box.min,
      max: a.box.max,
      once: true,
      cooldown: 0,
      onEnter: () => {
        // 正在对话中：返回 false，让触发器不消耗 once，等玩家出来后重试
        if (dialogue.isOpen || endingOpen) return false;
        return dialogue.start(a.script) ? true : false;
      },
    });
  }

  // 初始乐台：沿现有岛间机制（出生岛→stage 的桥，见 world.js ALL_BRIDGES）走上来即提示一次。
  // 桥面/岛面碰撞由 world.js 的 ALL_ISLANDS / ALL_BRIDGES + groundYAt 统一提供，无需新移动系统。
  const STAGE = world.stageIsland;
  if (STAGE) {
    const [sx, sy, sz] = STAGE.pos;
    triggers.add({
      id: 'stage_arrive',
      min: { x: sx - STAGE.radius, y: sy - 1.0, z: sz - STAGE.radius },
      max: { x: sx + STAGE.radius, y: sy + 3.0, z: sz + STAGE.radius },
      once: true,
      cooldown: 0,
      onEnter: () => {
        if (dialogue.isOpen || endingOpen) return false;
        showTip('初始乐台 · 三瓣曾在这里合鸣');
        return true;
      },
    });
  }

  // ---------- NPC 状态机（替代原触发器刷屏写法） ----------
  // 对话冷却：2026-11-17 改为**绝对时间戳**。
  // 原来用 `dialogueCooldown -= dt` 在主循环里累减 —— 一旦帧循环被节流/暂停
  // （切后台标签页、窗口失焦、rAF 节流、Esc 暂停），冷却就冻结，NPC 会一直"走过来但不说话"。
  // 时间戳式读取时算差值，任何情况下都正确衰减，不依赖"有没有人帮我累减"。
  let dialogueCooldownUntil = 0;
  /** 剩余冷却毫秒（>0 表示还在冷却） */
  const cooldownLeft = () => Math.max(0, dialogueCooldownUntil - Date.now());
  /**
   * "话没说出口"事件缓冲（dev-npc 的 onSay hook 提供）。
   * 语义：情绪追击中玩家一直站着不动 → NPC 放弃追击、手到嘴边又放下，
   * npc_behavior 给出的 say.text 是空串（withheld:true，即"没说出口"），
   * 所以这里只做提示，不新增任何文案。
   */
  const npcSayLog = [];
  const npcFsm = createNpcFsm({
    npcList: npcObjs.map((n) => ({ girl: n.girl, obj: n.obj, pos: n.pos })),
    world,
    // 情绪追击门槛：把当前有符号情绪换成门控值 + 亲密度（见 emotion.js）
    emotionOf: () => ({ ...emotionGates(emotion), intimacy: emotion.intimacy }),
    // 话没说出口 → 底部提示（不抢对话、不改情绪、不影响剧情）
    onSay: (girl, say) => {
      if (!say) return;
      const name = (GIRL_PROFILES[girl] && GIRL_PROFILES[girl].name) || girl;
      npcSayLog.unshift({
        girl, withheld: !!say.withheld, gesture: say.gesture || null,
        reason: say.reason || null, at: Math.round(performance.now()),
      });
      if (npcSayLog.length > 20) npcSayLog.length = 20;
      if (say.withheld) {
        // 追击被"站着不动"放弃：她在你面前张了张嘴，最后什么也没说
        showTip(name + '张了张嘴，把话咽了回去');
      }
    },
    onTalk: (girl) => {
      if (dialogue.isOpen || cooldownLeft() > 0) return false;
      const cfg = NPC_SCRIPTS[girl];
      if (!cfg) return false;
      // 谈过一次（flag 已写）→ 走二次剧本，体现"关系会推进"
      const flags = dialogue.flags();
      const talkedBefore = Object.keys(flags).some((f) => f.startsWith(girl + '_'));
      const sid = talkedBefore ? cfg.second : cfg.first;
      if (sid && dialogue.start(sid)) {
        talkingGirl = girl;
        return true;
      }
      return false;
    },
  });
  // ---------- 打歌关卡（rhythm_stage.js）：首遇剧本读完 → 进入 3 轨节奏关 ----------
  // 设计取舍（为什么不接 main.js 的 startGame）：
  //   · main.js / index.html 本轮禁改；
  //   · 音游主流程会接管整个覆盖层与音频生命周期，和探索模式互相打断，回滚面太大。
  // 所以这里是 adventure/ 自包含的轻量节奏关：DOM 表现 + WebAudio 合成节拍，零新增资产。
  const RHYTHM_SEEN_KEY = 'bn_adv_rhythm_seen';
  const rhythmLog = [];                       // 审计环形缓冲（最近 20 次）

  function loadRhythmSeen() {
    try {
      const o = JSON.parse(localStorage.getItem(RHYTHM_SEEN_KEY) || '{}');
      return (o && typeof o === 'object') ? o : {};
    } catch (e) { return {}; }
  }
  function markRhythmSeen(girl, res) {
    const seen = loadRhythmSeen();
    seen[girl] = {
      at: Date.now(), pass: !!res.pass, grade: res.grade,
      accuracy: res.accuracy, attempts: res.attempts, reason: res.reason,
    };
    try { localStorage.setItem(RHYTHM_SEEN_KEY, JSON.stringify(seen)); } catch (e) { /* 忽略 */ }
  }
  const girlName = (g) => ((GIRL_PROFILES[g] && GIRL_PROFILES[g].name) || g);

  const rhythm = createRhythmStage({
    host: overlay,          // 挂 UI 覆盖层：随 wrap 一起销毁、层级统一
    tip: (msg) => showTip(msg),
    onFinish: (res) => handleRhythmFinish(res),
  });

  /** 进入打歌关（真实交互路径与诊断口共用这一条） */
  function startRhythmFor(girl, reason = 'first-meet') {
    if (!girl) return { ok: false, reason: 'no_girl' };
    if (rhythm.isActive()) return { ok: false, reason: 'already_active' };
    // ★ 三轨键（A/S/D、←↓→）和移动键是同一批：关内必须停掉移动输入，
    //   否则玩家打歌时角色会满岛乱跑。退出时（onFinish）立刻恢复。
    controller.setInputEnabled(false);
    const r = rhythm.start({ girl });
    if (!r || !r.ok) {
      controller.setInputEnabled(true);
      return r || { ok: false, reason: 'start_failed' };
    }
    showTip('节奏共鸣 · ' + girlName(girl) + '　A / S / D 或 ← ↓ → 击打　Esc 放弃');
    rhythmLog.unshift({ t: Math.round(performance.now()), type: 'start', girl, reason, notes: r.notes });
    if (rhythmLog.length > 20) rhythmLog.length = 20;
    console.log('[打歌] 进入节奏关：' + girl + '（' + reason + '）音符 ' + r.notes + ' 个');
    return { ...r, reason };
  }

  /**
   * 结算回写（复用 emotion.js 的 applyBehavior / applyIntimacy + dialogue.addStat + npc_states 冷却）。
   * 规则（可调）：准确率 ≥85% 视为"完美共鸣"，≥55% 为"有共鸣"，否则"没接上"。
   * 失败/放弃都**不改剧情走向**，只是这次情绪加成低 —— 不硬卡。
   */
  function handleRhythmFinish(res) {
    controller.setInputEnabled(true);      // ★ 无论成功失败/放弃，键盘立刻还回去
    if (!res || !res.girl) return null;
    const girl = res.girl;
    const behavior = res.accuracy >= 0.85 ? 'play_perfect'
      : res.accuracy >= 0.55 ? 'play_combo'
        : 'play_miss';
    const scale = res.reason === 'abandon' ? 0.35 : (res.pass ? 1 : 0.6);
    const applied = applyBehavior(emotion, behavior, { scale });
    const intimacyDelta = res.reason === 'abandon' ? 0
      : (res.pass ? 2 + res.accuracy * 4 : 0.5 + res.accuracy);
    emotion = applyIntimacy(applied.state, intimacyDelta);
    saveEmotion(emotion);
    // 契约 2：打歌是本作共鸣度的主要来源 —— 结算同步给打歌的那位少女（完美 +5 / 连击 +4）
    applyGirlBehavior(girl, behavior, { scale, intimacyOverride: applied.state.intimacy });
    refreshResonanceHud();

    // 关系值：好感为主，信任只在通关时给一点（避免"打歌就能刷满信任"）
    const favorDelta = res.pass ? Math.round(2 + res.accuracy * 4) : 1;
    dialogue.addStat('favor', favorDelta);
    if (res.pass) dialogue.addStat('trust', 1);
    dialogue.addStat('combo', res.pass ? 2 : 1);

    // NPC 状态机：进冷却（不会立刻又贴上来搭话）；通关时跳一支庆祝舞
    try { npcFsm.notifyTalkEnd(girl); } catch (e) { /* 忽略 */ }
    if (res.pass && !endingDanceLock) {
      switchNpcAnim(girl, 'dance').then((ok) => {
        if (!ok) return;
        setTimeout(() => {
          if (!dialogue.isOpen && !rhythm.isActive()) switchNpcAnim(girl, 'idle').catch(() => {});
        }, 4200);
      }).catch((e) => console.warn('[打歌] 庆祝动作失败:', e && e.message));
    }

    markRhythmSeen(girl, res);
    refreshNpcReplayLabels();   // 打完首遇关 → NPC 提示立刻追加「[R] 再合奏一曲」
    const entry = {
      t: Math.round(performance.now()), type: 'finish', girl, reason: res.reason,
      pass: res.pass, grade: res.grade, accuracy: res.accuracy, score: res.score,
      maxCombo: res.maxCombo, perfect: res.perfect, good: res.good, miss: res.miss,
      behavior, emotionAfter: { ...emotion }, deltas: applied.deltas, weight: applied.weight,
      favorDelta, intimacyDelta: +intimacyDelta.toFixed(2),
    };
    rhythmLog.unshift(entry);
    if (rhythmLog.length > 20) rhythmLog.length = 20;
    console.log('[打歌] ' + girl + ' 结算 ' + res.grade + '（准确 ' + Math.round(res.accuracy * 100) + '%）'
      + ' → ' + behavior + ' 情绪' + JSON.stringify(applied.deltas) + ' 好感+' + favorDelta);
    return entry;
  }

  /**
   * 首遇剧本"读完"后自动进入打歌关。
   * 只认 reason==='end'（正常读完）：中途 Esc / 走远关掉的对话不算，避免把玩家硬塞进小游戏。
   * 已经打过一次的（localStorage 有记录）不再自动触发 —— 重试走结算面板的「再试一次」。
   */
  function maybeStartRhythmAfterFirstMeet(closed) {
    if (!closed || closed.reason !== 'end') return null;
    const m = String(closed.scriptId || '').match(/^(luxi|aliu|lingyue)_first$/);
    if (!m) return null;
    const girl = m[1];
    if (loadRhythmSeen()[girl]) return null;
    const npc = npcObjs.find((n) => n.girl === girl);
    if (!npc || !npc.obj) return null;
    const pos = controller.player.pos;      // 注意：不要用名叫 p 的局部变量（TDZ 坑）
    const d = Math.hypot(pos.x - npc.obj.position.x, pos.z - npc.obj.position.z);
    if (d > PARAMS.npcTalkRadius * 2.2) return null;   // 已经走开了 → 不追着塞小游戏
    return startRhythmFor(girl, 'first-meet');
  }

  // 对话关闭时通知状态机
  const _origOnClose = dialogue.state;   // 占位，避免未使用告警
  triggers.add({
    id: 'npc_states_sync',
    min: { x: 1e6, y: 1e6, z: 1e6 },      // 永不触发的占位（保留触发器系统演示）
    max: { x: 1e6 + 1, y: 1e6 + 1, z: 1e6 + 1 },
    once: false,
  });
  // 5) 结局雕塑：交互式（E 键）——
  //    先演第三幕抉择剧本；剧本读完后（对话关闭且 pendingEnding）再判定结局。
  //
  // 锚点必须贴着雕塑本体。雕塑 v2 起在终端塔（0,14.5,-72，雕塑核心在塔面 +2.2m）。
  // 旧锚点 (0,3.4,-28.2) 实测在 low→mid 桥中间：玩家走到 z=-26~-30 就显示「[E] 走上乐台」，
  // 一按就提前触发结局，而真正的雕塑在 44 米外的塔顶上。
  const TOWER_POS = (() => {
    const t = (world.islands || []).find((i) => i.id === 'tower');
    return t ? new THREE.Vector3(t.pos[0], t.pos[1], t.pos[2]) : new THREE.Vector3(0, 14.5, -72);
  })();
  interaction.register({
    id: 'statue_final',
    label: '[E] 走上乐台',
    anchor: TOWER_POS.clone(),
    radius: 3.2,
    labelHeight: 2.6,
    colorHex: 0x8fe8ff,
    onInteract: () => {
      if (endingOpen) return;
      const flags = dialogue.flags();
      const talked = Object.keys(flags).some((k) => !k.startsWith('__'));
      if (!talked) {
        tip.textContent = '乐符雕塑在震动……（先去和她们说说话吧）';
        tip.style.display = 'block';
        setTimeout(() => { tip.style.display = 'none'; }, 2400);
        return;
      }
      // 播第三幕抉择；关闭后由主循环检测 pendingEnding 弹结局
      if (dialogue.start('act3_final_choice')) pendingEnding = true;
    },
  });

  // 6) 节拍器（BOSS 终局的世界入口）：终端塔上与雕塑错开锚点（岛半径 4.6m，
  //    偏移 3.77m 仍在岛面），labelHeight 1.5 与雕塑的 2.6 分层，提示不打架；
  //    两目标同圈时靠 cycleOnPress 连按 E 切换。
  interaction.register({
    id: 'boss_metronome',
    label: '[E] 敲响节拍器',
    anchor: TOWER_POS.clone().add(new THREE.Vector3(3.2, 0, 2.0)),
    radius: 2.4,
    labelHeight: 1.5,
    tier: 'side',   // 与雕塑（main）同圈时雕塑优先，连按 E 切到节拍器
    colorHex: 0xffc874,
    onInteract: () => {
      if (endingOpen || dialogue.isOpen || rhythm.isActive()) return;
      if (boss && boss.state().running) return;
      // 门槛：至少解开过一座传送门的音符锁（与 refreshObjectiveHud 同一口径）
      const pk = parkour.state() || {};
      const portalOpen = (pk.portals || []).some((x) => x && x.unlocked);
      if (!portalOpen) {
        showTip('节拍器沉默着……（先去传送门解开音符锁）');
        return;
      }
      // towerPos 要数组（boss_stage.buildTower 读 pos[0..2]）
      const r = startBoss({ towerPos: [TOWER_POS.x, TOWER_POS.y, TOWER_POS.z] });
      if (r && r.ok) {
        controller.setInputEnabled(false);   // 三轨键与移动键同批，关内停移动（onFinish/Esc 恢复）
        showTip('终局节拍 · A / S / D 或 ← ↓ → 击打　Esc 中止');
      } else if (r && r.reason === 'gate_locked') {
        const g = r.gate || {};
        const missing = [
          !g.shards && '找齐碎片（坠饰×1 · 歌页×1 · 音符碎片×8）',
          !g.stele && '读齐三块石碑的线索',
          !g.portal && '解锁通往终端塔的传送门',
        ].filter(Boolean).join('；');
        showTip('节拍器还没醒：' + (missing || '条件未满足'));
      }
    },
  });

  /**
   * 拾取反应：让离玩家最近的少女播一次 pickup 动作，播完回 idle。
   * 找不到近处少女、或该角色没有 pickup 动作时静默跳过。
   */
  function triggerNearbyPickupReaction() {
    if (!npcAnim.length) return;
    const p = controller.player.pos;
    let best = null;
    let bestD = Infinity;
    for (const rec of npcAnim) {
      const npc = npcObjs.find((n) => n.girl === rec.girl);
      if (!npc || !npc.obj) continue;
      const d = Math.hypot(npc.obj.position.x - p.x, npc.obj.position.z - p.z);
      if (d < bestD && d < 8) { bestD = d; best = rec; }
    }
    if (!best || !best.urlSet || !best.urlSet.pickup) return;
    // 播一次：用 setTimeout 在动画切换后回到 idle（pickup 是单次动作，我们循环播一遍就切回）
    switchNpcAnim(best.girl, 'pickup').catch(() => {});
    pickupReactionTimer = setTimeout(() => {
      pickupReactionTimer = null;
      if (!endingDanceLock && best) switchNpcAnim(best.girl, 'idle').catch(() => {});
    }, 1800);
  }

  /**
   * 结局判定输入：三少女共鸣度（契约 2）随 dialogue.stats() 一起传给 evaluateEnding。
   * 抽成函数是为了 openEnding 与 __adv.previewEnding 用同一份数据，避免两处口径不一致。
   */
  function endingStats() {
    return { ...dialogue.stats(), resonance: getAllResonance() };
  }

  /** 弹出结局（供第三幕结束后调用） */
  function openEnding() {
    if (endingOpen) return;
    const ending = evaluateEnding(endingStats(), dialogue.flags());
    endingOpen = true;

    // 结局演出：好结局让律析跳舞，坏结局保持待机（用已生成的 Dance_Loop 动作）。
    // 只在有好结局时切 dance，避免 Bad End 还欢天喜地。
    const happy = ending.id === 'resonance' || ending.id === 'ending_keep_three'
      || ending.id === 'order' || ending.id === 'improv' || ending.id === 'listen';
    if (happy) {
      switchNpcAnim('luxi', 'dance').catch(() => {});
      // 让跳舞动作停不下来的问题不存在：结局表关闭后主循环会把状态切回 idle
    } else {
      switchNpcAnim('luxi', 'idle').catch(() => {});
    }

    // 结局是全屏模态：HUD 让位（纯显示协调，不参与任何判定），关闭时恢复。
    overlay.classList.add('is-ending');
    setHudShown(false);

    showEnding(ending, overlay, () => {
      endingOpen = false;
      overlay.classList.remove('is-ending');
      setHudShown(true);
      endingDanceLock = false;   // 解除锁定，主循环恢复 idle/talking 切换
      tip.textContent = '结局已记录。按 Esc 可退出探索。';
      tip.style.display = 'block';
      setTimeout(() => { tip.style.display = 'none'; }, 2600);
    });
    lastEnding = { id: ending.id, name: ending.name, grade: ending.grade };
    endingDanceLock = happy;   // 结局期间锁住动画，不让主循环切回 idle
  }

  // ---------- 3DGS 草模参考层（K 键循环：关 → 草模1 → 草模2 → 关） ----------
  // 两套都来自 Aholo World（3DGS）生成，用于对照 AI 空间构图与手工关卡。
  const BLOCKOUT_SETS = [
    { id: 'blockout', label: '草模·三岛俯视', url: 'models/blockout/3dgs/scene.points.json', scale: 0.55 },
    { id: 'ruins', label: '草模·浮空遗迹', url: 'models/blockout/3dgs_ruins/scene.points.json', scale: 0.022 },
  ];
  const blockoutCache = {};      // id -> layer
  let blockoutIdx = -1;          // -1 = 全部关闭
  let blockoutLoading = false;

  function hideAllBlockout() {
    for (const k in blockoutCache) blockoutCache[k].setVisible(false);
  }

  async function cycleBlockout() {
    if (blockoutLoading) return null;
    const nextIdx = blockoutIdx + 1 >= BLOCKOUT_SETS.length ? -1 : blockoutIdx + 1;

    if (nextIdx === -1) {
      hideAllBlockout();
      blockoutIdx = -1;
      tip.textContent = '草模参考层：关';
      tip.style.display = 'block';
      setTimeout(() => { tip.style.display = 'none'; }, 1200);
      return -1;
    }

    const set = BLOCKOUT_SETS[nextIdx];
    blockoutLoading = true;
    try {
      if (!blockoutCache[set.id]) {
        const layer = await loadBlockoutPoints(set.url);
        layer.object.scale.setScalar(set.scale);
        layer.object.position.set(0, 0, 0);
        scene.add(layer.object);
        blockoutCache[set.id] = layer;
      }
      hideAllBlockout();
      blockoutCache[set.id].setVisible(true);
      blockoutIdx = nextIdx;
      tip.textContent = `${set.label}：${blockoutCache[set.id].count} 点`;
      tip.style.display = 'block';
      setTimeout(() => { tip.style.display = 'none'; }, 2000);
      return nextIdx;
    } catch (e) {
      console.warn('[草模] 加载失败：', e && e.message);
      tip.textContent = '草模加载失败（先跑 tools/ply_to_points.py）';
      tip.style.display = 'block';
      setTimeout(() => { tip.style.display = 'none'; }, 2600);
      return null;
    } finally {
      blockoutLoading = false;
    }
  }

  // ---------- 输入 ----------
  // 交互设计（用户 2026-11-16 重做）：不锁死、不必按 Esc。
  //   · 对话打开时**只接管选项/推进键**，移动键照常放行 → 玩家可以走开。
  //   · 走近 NPC 自动开对话（FSM），走远自动关闭（见 frame 的远离退出）。
  //   · 三选：↑↓ 或 1/2/3 预选 → 回车暂定 → 再回车确定；选项3 = 打字框。
  //   · F 使用传送门（未解锁则弹三音符解密）。Esc 仅作兜底退出。
  function onKey(e) {
    // Phase 6：四岛模式期间主世界不处理按键（岛内自己 attachInput 收键，Esc 返回主世界）
    if (islandsMode && islandsMode.isActive()) return;
    const k = (e.key || '').toLowerCase();
    // ---------- BOSS 终局关：三轨键 A/S/D → boss.hit(0/1/2)，Esc 中止 ----------
    if (boss && boss.state().running) {
      const lane = ({ a: 0, s: 1, d: 2, arrowleft: 0, arrowdown: 1, arrowright: 2 })[k];
      if (lane !== undefined) { e.preventDefault(); boss.hit(lane); return; }
      if (k === 'escape') { e.preventDefault(); boss.stop(); controller.setInputEnabled(true); return; }
      return;   // BOSS 进行中不透传其它世界键
    }
    // ---------- 打歌关：关内不处理任何世界按键 ----------
    // 三轨键（A/S/D、←↓→）由 rhythm_stage 自己在 capture 阶段拦下并 stopPropagation，
    // 这里只兜住"其余键"（I 背包 / V 选舞 / B 跳舞 / K 草模 …），避免打歌时被误触。
    // 结算面板出现后键盘已释放，此时只转发 R（再试）/ Esc·回车（离开）。
    if (rhythm.isActive()) {
      const rs = rhythm.state();
      if (rs.phase === 'result') {
        if (k === 'r') { e.preventDefault(); rhythm.retry(); return; }
        if (k === 'escape' || k === 'enter' || k === ' ') {
          e.preventDefault();
          rhythm.close();
          controller.setInputEnabled(true);
          return;
        }
      }
      return;
    }
    if (k === 'escape') {
      // 打字输入框自己处理 Esc（取消输入），这里不抢
      // 结局弹窗打开时，Esc 只负责关结局，不许连带退出探索模式（2026-11-18 Lead 修既有按键路由缺陷：
      // endings.js 在 capture 阶段已消费这次 Esc，事件继续冒泡到这里会多走一次 exit()）
      if (endingOpen) return;
      if (dialogue.state().inputMode) return;
      if (dialogue.isOpen) { dialogue.close(); return; }
      if (inventory.state().visible) { inventory.toggle(false); return; }
      exit();
      return;
    }
    if (dialogue.isOpen) {
      const ds = dialogue.state();
      if (ds.inputMode) return;                       // 输入框内交给 inputEl
      if (k === 'arrowup' || k === 'arrowdown' || (k >= '1' && k <= '3')) {
        e.preventDefault(); dialogue.move(k); return;
      }
      if (k === 'enter') { e.preventDefault(); dialogue.next(); return; }
      if (k === ' ') { dialogue.next(); return; }      // 空格推进，但不吞（保留跳跃手感）
      // N 键对话中也能用：让正在跟你说话的少女跳一段（不打断对话）
      if (k === 'n') {
        const r = triggerIdleDance({ maxDist: 8 });
        if (!r) danceTip('身边没有人会跳舞');
        return;
      }
      // 其余游戏交互键在对话中一律跳过，移动键(WASD)由 controller 独立监听、照常生效
      if (['e', 'f', 'i', 'u', 'v', 'b', 'k', 't'].includes(k)) return;
      return;
    }
    if (k === 'r') {
      // 再合奏一曲：只对打过首遇节奏关的少女生效（loadRhythmSeen 有记录）。
      // R 不与 BOSS/打歌三轨（A/S/D、方向键）和移动键冲突；关内/对话中已在上方提前 return。
      // 打字框聚焦时不抢键（对话 inputMode 之外还有背包等潜在输入元素）。
      const tag = String((e.target && e.target.tagName) || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || (e.target && e.target.isContentEditable)) return;
      if (dialogue.isOpen || rhythm.isActive() || (boss && boss.state().running) || endingOpen) return;
      const near = nearestGirl(PARAMS.interactRadius);
      if (!near || !loadRhythmSeen()[near.girl]) return;
      e.preventDefault();
      startRhythmFor(near.girl, 'replay');
      return;
    }
    if (k === 'f') {
      // 传送门：未解锁 → 三音符解密；已解锁 → 传送到对侧
      const r = parkour.tryUsePortal(controller.player.pos);
      if (r && r.teleport) controller.teleport(r.teleport.x, r.teleport.y, r.teleport.z);
      return;
    }
    if (k === 'e') {
      // 优先走 3D 交互（NPC 交谈 / 石碑阅读 / 拾取），回退到旧拾取
      if (!interaction.tryInteract()) inventory.tryPickup();
      return;
    }
    if (k === 'i') { inventory.toggle(); return; }
    if (k === 't') { triggers.toggleDebug(); return; }
    if (k === 'k') { cycleBlockout(); return; }
    if (k === 'u') {
      // 换装：给"身边那位"换（开放世界语义比"只给律析换"自然）。附近没人时退回律析。
      const near = nearestGirl(6);
      const target = near ? near.girl : 'luxi';
      tip.textContent = '换装中…（' + ((GIRL_PROFILES[target] && GIRL_PROFILES[target].name) || target) + '）';
      tip.style.display = 'block';
      cycleOutfit(target).then((r) => {
        tip.textContent = r && r.ok
          ? ((GIRL_PROFILES[target] && GIRL_PROFILES[target].name) || target) + ' 换装：' + r.label
          : '换装失败：' + ((r && r.reason) || '未知');
        setTimeout(() => { tip.style.display = 'none'; }, 1800);
      }).catch((e) => {
        tip.textContent = '换装失败：' + (e && e.message);
        setTimeout(() => { tip.style.display = 'none'; }, 1800);
      });
      return;
    }
    if (k === 'j') {
      const tag = String((e.target && e.target.tagName) || '').toLowerCase();
      if (e.repeat || tag === 'input' || tag === 'textarea' || (e.target && e.target.isContentEditable)) return;
      if (playerLookLoading || (playerAnim.rec && playerAnim.rec.pending)) { danceTip('模型或动作正在加载，请稍后再试'); return; }
      if (playerDancing) stopDance();
      const next = playerLooks[(playerLooks.findIndex((look) => look.id === playerLookId) + 1) % playerLooks.length];
      danceTip('正在切换玩家外观…');
      applyPlayerLook(next.id).then((ok) => danceTip(ok ? '玩家外观：' + next.label : '玩家外观加载失败'));
      return;
    }
    if (k === 'v') { cycleDance(); return; }
    if (k === 'b') {
      if (playerDancing) {
        stopDance();
        danceTip('停下舞步');
      } else {
        startDance().catch((e) => danceTip('跳舞失败：' + (e && e.message)));
      }
      return;
    }
    if (k === 'n') {
      // 让身边的少女跳一段给你看（区别于 B＝玩家自己跳）
      const r = triggerIdleDance();
      if (!r) danceTip('附近没有会跳舞的人');
      return;
    }
  }
  window.addEventListener('keydown', onKey);

  // ---------- 尺寸 ----------
  function resize() {
    const w = wrap.clientWidth || window.innerWidth;
    const h = wrap.clientHeight || window.innerHeight;
    renderer.setSize(w, h, false);
    camera.aspect = Math.max(0.3, w / h);
    camera.updateProjectionMatrix();
  }
  resize();
  window.addEventListener('resize', resize);

  // ---------- 主循环 ----------
  let raf = 0;
  // disposed 已在函数开头声明（供上方异步加载逻辑安全引用）
  let last = performance.now();
  let prevDialogueOpen = false;
  let prevDlgScriptId = null;      // 关闭前那一段剧本的 id（打歌关卡触发判定用）
  // 闸门提示去重 + 跑酷状态边沿检测（音效只在变化沿播放）
  let lastBlockedGateId = null;
  const prevPk = { portalsOpen: null, lastSaveId: undefined, combo: 0, puzzleSolved: false };
  let talkingGirl = null;
  let lastInvTotal = inventory.state().total;   // 用于检测"新拾取"
  let climbedOnce = false;
  let extTick = 0;
  let hudSlowAt = -Infinity;   // 慢速 HUD（目标 / 共鸣）上次刷新时刻（秒），0.5s 节流

  /**
   * 左上 HUD 实时目标：#adv-hud-pos 显示进度「线索 2/3 · 道具 1/3 · 少女 3/3」，
   * #adv-hud-goal 显示按顺序第一个未完成的下一步。只由主循环节流调用，不每帧拼 DOM。
   */
  function refreshObjectiveHud() {
    try {
      const pk = parkour.state() || {};
      const clues = Math.min(3, Number(parkour.clueCount ? parkour.clueCount() : Object.keys(pk.clues || {}).length) || 0);
      const counts = (inventory.state() || {}).counts || {};
      const props = ['piano_key', 'gear_part', 'echo_crystal'].filter((k) => Number(counts[k]) > 0).length;
      const portalOpen = (pk.portals || []).some((x) => x && x.unlocked);
      const flagKeys = Object.keys(dialogue.flags() || {});
      const talked = GIRL_IDS.filter((g) => flagKeys.some((f) => f.startsWith(g + '_'))).length;

      const posEl = hud.querySelector('#adv-hud-pos');
      if (posEl) {
        // 紧凑图标行：线索 📜 / 道具 💎 / 少女 👧，每项 图标 + 数字 + /3，语义色在 CSS。
        const items = [
          { cls: 'adv-hud__pos-item--clue', icon: '📜', n: clues },
          { cls: 'adv-hud__pos-item--prop', icon: '💎', n: props },
          { cls: 'adv-hud__pos-item--girl', icon: '👧', n: talked },
        ];
        const html = items.map((it) =>
          '<span class="adv-hud__pos-item ' + it.cls + '">' +
            '<span class="adv-hud__pos-icon">' + it.icon + '</span>' +
            '<b class="adv-hud__pos-num">' + it.n + '</b>' +
            '<span class="adv-hud__pos-sep">/3</span>' +
          '</span>'
        ).join('');
        if (posEl.innerHTML !== html) posEl.innerHTML = html;
      }
      const goalEl = hud.querySelector('#adv-hud-goal');
      if (goalEl) {
        // BOSS 通关判定：startBoss 的 onFinish 把结果存进 bossLastResult（passed 才算完成）。
        // 标（可选）：endings.js 的 evaluateEnding 只读 trust/favor/combo/resonance/flags，
        // 完全不读 BOSS 结果 —— 不打 BOSS 也能触发全部结局分支。
        const bossDone = !!(bossLastResult && bossLastResult.passed);
        const next = talked < 3 ? `与三位少女交谈（${talked}/3）`
          : clues < 3 ? `读遍三块石碑（${clues}/3）`
            : props < 3 ? `找齐三件解谜道具（${props}/3）`
              : !portalOpen ? '去传送门（F）解开音符锁'
                : !bossDone ? '敲响终端塔旁的节拍器（可选）'
                  : '登上终端塔，触碰中央雕塑';
        const html = '下一步 <b>' + next + '</b>';
        if (goalEl.innerHTML !== html) goalEl.innerHTML = html;
      }
    } catch (e) { /* HUD 刷新失败不影响游戏 */ }
  }

  function frame(now) {
    if (disposed) return;
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    const t = now / 1000;

    // ---- Phase 6：四岛关卡模式 ----
    // 岛内自有 scene / camera / 输入 / HUD。主世界的更新与渲染这一段整帧跳过。
    // rAF 必须在这里重新注册（否则从岛内回来时主循环已死）；last 上面已推进，回来首帧 dt 正常。
    if (islandsMode && islandsMode.isActive()) {
      try { islandsMode.update(dt); } catch (e) { console.warn('[islands] update 异常:', e && e.message); }
      renderer.render(islandsMode.scene, islandsMode.camera);
      raf = requestAnimationFrame(frame);
      return;
    }

    // 冷却现在是时间戳式（cooldownUntil），不需要每帧累减 —— 这里不再做任何事。

    // 对话开关沿检测：关闭时通知 NPC 状态机进入冷却
    const dlgOpen = dialogue.isOpen;
    // 底部拾取提示的让位（纯显示协调，避免和对话框/3 轨关抢同一块底部区域；
    // 不影响任何判定/时序。CSS 侧见 adventure-ui.css 的 is-dialogue / is-rhythm）。
    overlay.classList.toggle('is-dialogue', dlgOpen);
    overlay.classList.toggle('is-rhythm', rhythm.isActive());
    // 记录"关闭前"的剧本 id：dialogue.close() 之后 script 已清空，只能提前存下来，
    // 否则首遇剧本读完时无从判断"刚关掉的是谁的首遇剧本"。
    let dlgScriptIdNow = null;
    if (dlgOpen) {
      const stNow = dialogue.state();
      dlgScriptIdNow = stNow.scriptId;
      if (dlgScriptIdNow) prevDlgScriptId = dlgScriptIdNow;
    }
    if (prevDialogueOpen && !dlgOpen && talkingGirl) {
      npcFsm.notifyTalkEnd(talkingGirl);
      talkingGirl = null;
      dialogueCooldownUntil = Date.now() + 1000;
    }
    // 首遇剧本读完 → 进打歌关卡（dialogue.lastClose() 区分"读完"和"中途关掉"）
    if (prevDialogueOpen && !dlgOpen) {
      const closed = dialogue.lastClose();
      if (closed && closed.scriptId === prevDlgScriptId) {
        try {
          maybeStartRhythmAfterFirstMeet(closed);
        } catch (e) {
          console.warn('[打歌] 自动进入失败:', e && e.message);
        }
      }
      prevDlgScriptId = null;
    }
    // 第三幕抉择读完 → 弹结局
    if (prevDialogueOpen && !dlgOpen && pendingEnding) {
      pendingEnding = false;
      openEnding();
    }
    // ---------- 远离角色自动退出对话（靠近激活，远离退出，不锁死）----------
    // 只针对 NPC 剧本（*_first / *_second）——石碑、三幕剧情、结局抉择不该被走远打断。
    // 不依赖 talkingGirl（诊断口 talk() 直接开对话也要能退出），用 scriptId 反推角色。
    if (dlgOpen) {
      const dlgState = dialogue.state();
      const sid = String(dlgState.scriptId || '');
      const npcMatch = sid.match(/^(luxi|aliu|lingyue)_(first|second)$/);
      if (npcMatch && !dlgState.inputMode && !dlgState.inputBusy && !dlgState.armed && !dlgState.aiReply) {
        const npc = npcObjs.find((n) => n.girl === npcMatch[1]);
        if (npc) {
          // 注意：此处不要用局部变量 p —— 它在下方 `const p = controller.player.pos` 才声明，
          // 提前引用会触发 TDZ（Cannot access 'p' before initialization），整个 frame 每帧中断。
          const pos = controller.player.pos;
          const dx = pos.x - npc.obj.position.x;
          const dz = pos.z - npc.obj.position.z;
          if (Math.hypot(dx, dz) > PARAMS.npcSenseRadius * 1.7) {
            dialogue.close();   // 走远 → 自然结束对话
          }
        }
      }
    }
    prevDialogueOpen = dlgOpen;

    // 对话不再冻结移动：玩家可以边说边走开，走远即自动退出对话（不锁死）
    controller.update(dt);

    const p = controller.player.pos;
    triggers.update(p, dt);
    inventory.update(p);
    world.animate(t);
    parkour.update(dt, p, controller.player.onGround);
    // 打歌关：每帧推进（用真实 dt；QA 可用 __adv.tick(frames, dt) 确定性推进同一套逻辑）
    rhythm.update(dt);
    // BOSS 终局：每帧推进（未启动时 update 内部早退，零开销）
    if (boss) boss.update(dt);

    // ---------- 足迹：跟玩家踩点 ----------
    // 地面高度三级回退：跑酷踏板 → 岛面/桥面 → 玩家脚下（都取不到时别让脚印悬空）
    if (footprints) {
      const cst = controller.state();
      const gy = parkour.groundYAt(p.x, p.z);
      const wy = world.groundYAt ? world.groundYAt(p.x, p.z) : null;
      const groundYHere = (gy !== null && gy !== undefined) ? gy
        : (wy !== null && wy !== undefined) ? wy
          : p.y;
      try {
        footprints.update(dt, {
          pos: p,
          yaw: controller.player.yaw,
          onGround: controller.player.onGround,
          groundY: groundYHere,
          speed: cst.vel ? Math.hypot(cst.vel.x, cst.vel.z) : 0,
        });
      } catch (e) {
        console.warn('[足迹] update 异常:', e && e.message);
      }
    }

    // ---------- 闸门提示（task-16）：被锁住的路只提示一次 ----------
    // 数据来自 parkour.state().lastBlockedBy（airwall.js 的 gateBlockedInfo：
    //   { gateId, requires, state, progress }）；同一条闸门不重复刷屏。
    {
      const pkNow = parkour.state();
      // 注意路径：lastBlockedBy 挂在 state().airwall 下（parkour.state() 的 airwall 快照），不是顶层
      const bb = (pkNow.airwall && pkNow.airwall.lastBlockedBy) || null;
      const gid = bb && bb.gateId ? bb.gateId : null;
      if (gid && gid !== lastBlockedGateId) {
        lastBlockedGateId = gid;
        const g = (pkNow.gates || []).find((x) => x.id === gid);
        const label = (g && g.label)
          || ('这条路被锁着：需要 ' + [].concat(bb.requires || []).join(' + '));
        showTip(label);
      } else if (!gid) {
        lastBlockedGateId = null;      // 离开闸门后重置，下次再碰还会提示一次
      }
      // 跑酷事件音（解密/存档点/连跳/传送门解锁）：只在状态边沿播
      // 这些都只读 parkour.state()，不动 dev-parkour 的模块内部。
      const portalsOpenNow = (pkNow.portals || []).every((x) => x.unlocked);
      if (portalsOpenNow && prevPk.portalsOpen === false) playSfx('portal_open');
      if (pkNow.lastSaveId && pkNow.lastSaveId !== prevPk.lastSaveId && prevPk.lastSaveId !== undefined) {
        playSfx('checkpoint');
      }
      const comboNow = (pkNow.feel && pkNow.feel.combo) || 0;
      if (comboNow > (prevPk.combo || 0)) playSfx('combo', { comboIndex: comboNow });
      if (pkNow.puzzleSolved === true && prevPk.puzzleSolved === false) playSfx('puzzle_ok');
      prevPk.portalsOpen = portalsOpenNow;
      prevPk.lastSaveId = pkNow.lastSaveId;
      prevPk.combo = comboNow;
      prevPk.puzzleSolved = pkNow.puzzleSolved === true;
    }

    // ---------- 玩家角色：位置同步 + 动画状态 ----------
    if (playerAnim.rec) {
      const rec = playerAnim.rec;
      try { rec.mixer.update(dt); } catch (e) { /* 忽略 */ }
      // 跟住玩家的位置与朝向
      const pl = controller.player;
      playerAnim.holder.position.set(pl.pos.x, pl.pos.y, pl.pos.z);
      // 模型朝向 -Z，玩家 yaw 的 0 是 +Z（见 controller），这里补 PI 对齐
      // 朝向对齐：模型正面朝向 +Z（Aholo/Lux3D 从正面参考图生成的模型惯例）。
      // 玩家 yaw 的定义：yaw=0 → 朝 +Z（见 controller 的 atan2(wish.x, wish.z)）。
      // 所以直接跟随 yaw 即可；此前写成 yaw+PI 会让角色背对前进方向（用户实测"倒着走"）。
      playerAnim.holder.rotation.y = (pl.yaw || 0);

      // 状态 → 动画（攀爬 > 空中 > 行走 > 待机）
      const st = controller.state();
      const speed = st.vel ? Math.hypot(st.vel.x, st.vel.z) : 0;
      const vy = st.vel ? st.vel.y : 0;
      const airborne = !st.onGround;
      // 跳舞中：玩家一迈步就自动停舞（舞是原地演出，不然会"边走边跳"看起来像滑步）
      if (playerDancing && (speed > 0.8 || st.climbing)) {
        stopDance();
      }
      let wanted = 'idle';
      if (st.climbing) {
        // 攀爬：上爬用 climb，下滑用 climb_down
        wanted = vy < -0.3 && rec.urlSet.climb_down ? 'climb_down' : 'climb';
      } else if (airborne) {
        // 空中——「不同跳跃用不同动作」：
        //   上升段（刚起跳，vy 向上）  → jump（起跳/上升）
        //   滞空/下落段（vy 到顶后回落）→ jumping_loop（空中循环，Mixamo 的 Jumping）
        //   没有 jumping_loop 时回退到 jump，保证"至少有动作"。
        wanted = vy > 0.3 && rec.urlSet.jump
          ? 'jump'
          : (rec.urlSet.jumping_loop ? 'jumping_loop' : (rec.urlSet.jump ? 'jump' : 'idle'));
      } else if (speed > 0.8) {
        wanted = 'walk';
      }
      // 跳舞期间不覆盖当前 clip（否则每帧都会被切回 idle）
      if (!playerDancing && rec.current !== wanted) {
        switchMixerClip(rec, wanted).catch((e) => {
          console.warn('[动画] 玩家切换失败', wanted, e && e.message);
        });
      }

      // ---------- 程序化挤压/拉伸（保留作为无动画时的兜底；有骨骼动画时自动对齐 1.0）----------
      squashScale = 1;  // 有骨骼动画时禁用程序化缩放，让动画接管
      prevOnGround = st.onGround;
    }
    // NPC 状态机 + 骨骼动画
    // 打歌关进行中把 dialogueOpen 视为 true：否则玩家站在原地打歌时，
    // 状态机会把"靠近但没对话"当成机会，直接过来开一段新对话（小游戏被盖住）。
    npcFsm.update(dt, p, t, dlgOpen || rhythm.isActive());
    for (const rec of npcAnim) {
      try { rec.mixer.update(dt); } catch (e) { /* 忽略 */ }
    }
    // 待机自转：玩家站着不动、没在对话/打歌/结局演出时，附近少女偶尔自己跳一段。
    // 用 speed 判断静止（<0.3）；冷却由 lastIdleDanceMs 控制，避免打扰。
    if (!endingDanceLock && !dlgOpen && !rhythm.isActive() && !pickupReactionTimer && !(boss && boss.state().running)) {
      const idleVel = controller.player.vel;
      const idleSpeed = idleVel ? Math.hypot(idleVel.x, idleVel.z) : 0;
      if (idleSpeed < 0.3 && (t * 1000 - lastIdleDanceMs) > IDLE_DANCE_COOLDOWN && idleDanceLocks.size === 0) {
        triggerIdleDance();
      }
    }
    // 三位少女骨骼动画：对话中的那位播"说话"动作，其余保持待机。
    // 结局演出（endingDanceLock）、拾取反应、待机自转（idleDanceLocks）期间不干预被锁的角色。
    if (!endingDanceLock && !pickupReactionTimer) {
      const nowMs = performance.now();
      for (const rec of npcAnim) {
        if (idleDanceLocks.has(rec.girl) && idleDanceLocks.get(rec.girl) > nowMs) continue; // 正在自己跳舞
        const wanted = (dlgOpen && talkingGirl === rec.girl) ? 'talking' : 'idle';
        if (rec.current !== wanted) switchNpcAnim(rec.girl, wanted).catch(() => {});
      }
    }

    // 扩展世界：按玩家位置做视距剔除（每 6 帧一次，避免每帧重算矩阵）
    extTick = (extTick + 1) % 6;
    if (extTick === 0 && ext) ext.updateVisibility(p);

    // 3D 交互界面更新：先同步物品浮动的锚点，再算最近对象
    for (const rec of interaction.items) {
      if (rec.__item) {
        if (rec.__item.taken) { rec.disabled = true; continue; }
        rec.anchor.copy(rec.__item.mesh.position);
      }
    }
    interaction.update(p, camera, dt);
    // NPC 姓名牌：跟随位置 + 好感弧
    const statsNow = dialogue.stats();
    for (const { girl, np } of nameplates) {
      np.setFavor(statsNow.favor);
      // NPC 会情绪追击而移动，姓名牌与交互锚点跟随其实时位置
      const rec = npcObjs.find((n) => n.girl === girl);
      if (rec && rec.obj) {
        np.sprite.position.set(rec.obj.position.x, rec.obj.position.y + 2.35, rec.obj.position.z);
        const anchor = interaction.items.find((it) => it.id === 'npc_' + girl);
        if (anchor) anchor.anchor.set(rec.obj.position.x, rec.obj.position.y, rec.obj.position.z);
      }
    }
    // 离屏指示器：指向最近的未拾取物品
    if (!dlgOpen) {
      let nearest = null; let nd = Infinity;
      for (const it of world.items) {
        if (it.taken) continue;
        const dx = it.mesh.position.x - p.x;
        const dz = it.mesh.position.z - p.z;
        const d = Math.hypot(dx, dz);
        if (d < nd) { nd = d; nearest = it; }
      }
      if (nearest && nd > 6) {
        const v = nearest.mesh.position.clone().project(camera);
        const onScreen = v.z < 1 && Math.abs(v.x) < 0.92 && Math.abs(v.y) < 0.92;
        const cw = wrap.clientWidth || window.innerWidth;
        const chh = wrap.clientHeight || window.innerHeight;
        pointer.setSize(cw, chh);
        pointer.update(
          { x: (v.x * 0.5 + 0.5) * cw, y: (-v.y * 0.5 + 0.5) * chh },
          onScreen,
          '音符碎片 ' + Math.round(nd) + 'm',
        );
      } else {
        pointer.hide();
      }
    } else {
      pointer.hide();
    }

    // 默契值真实来源：拾取物品 +2、首次攀爬成功 +3
    const invState = inventory.state();
    if (invState.total > lastInvTotal) {
      dialogue.addStat('combo', 2 * (invState.total - lastInvTotal));
      lastInvTotal = invState.total;
    }
    const ctrlState = controller.state();
    if (ctrlState.climbing && !climbedOnce) {
      climbedOnce = true;
      dialogue.addStat('combo', 3);
    }

    // HUD（§5.8：左侧实时目标/进度，右侧信任/好感/道具三个 mini 胶囊 + 情绪明细 + 三人共鸣）
    // 目标与共鸣要读 localStorage / 遍历 flags，节流到每 0.5 秒一次
    if (t - hudSlowAt >= 0.5) {
      hudSlowAt = t;
      refreshObjectiveHud();
      refreshResonanceHud();
      refreshNpcReplayLabels();   // 首遇打歌记录 → NPC 提示补「[R] 再合奏一曲」（幂等，文字没变不重绘）
    }
    const itemEl = document.getElementById('adv-hud-items-text');
    if (itemEl) itemEl.textContent = '收集 ' + inventory.state().total;
    const s = dialogue.stats();
    // 信任 / 好感：拆成两个胶囊里的数字（id 不变的那两个仍然存在，语义也不变）
    const trustNum = document.getElementById('adv-hud-trust-num');
    if (trustNum) trustNum.textContent = String(Math.round(s.trust));
    const favorNum = document.getElementById('adv-hud-favor-num');
    if (favorNum) favorNum.textContent = String(Math.round(s.favor));
    const statsEl = document.getElementById('adv-hud-stats-text');
    if (statsEl) {
      // 情绪是有符号的（可负），显示时带 +/-；亲密度单独显示，别和情绪混为一谈。
      // 这一行原来挤在 stats 胶囊里，现在降为 HUD 的次级明细（信息一条不丢）。
      const sign = (v) => (v > 0 ? '+' : '') + Math.round(v);
      statsEl.textContent = `情绪 喜${sign(emotion.joy)} 怒${sign(emotion.anger)} 哀${sign(emotion.sorrow)} 乐${sign(emotion.delight)}`
        + ` · 亲密 ${Math.round(emotion.intimacy)}`;
    }
    // 信任图标：三档切图（assets/ui/_manifest_ui.json 的 css_usage 指定 high_v1 / mid_v2 / low_v2）
    const trustIcon = document.getElementById('adv-hud-trusticon');
    if (trustIcon) {
      const want = s.trust >= 60 ? 'assets/ui/ui_emotion_trust_high_v1.png'
        : s.trust >= 25 ? 'assets/ui/ui_emotion_trust_mid_v2.png'
          : 'assets/ui/ui_emotion_trust_low_v2.png';
      if (trustIcon.getAttribute('src') !== want) trustIcon.setAttribute('src', want);
    }

    renderer.render(scene, camera);
    raf = requestAnimationFrame(frame);
  }
  raf = requestAnimationFrame(frame);

  // ---------- 退出 / 清理 ----------
  function exit() {
    dispose();
    onExit && onExit();
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    cancelAnimationFrame(raf);
    window.removeEventListener('keydown', onKey);
    window.removeEventListener('resize', resize);
    // Phase 6：先拆四岛（释放岛 GLB / 摘岛内输入监听 / 移除入口按钮）
    try { if (islandsMode) { islandsMode.dispose(); islandsMode = null; } } catch (e) { /* 忽略 */ }
    // 清理指引画面的按键监听（capture 阶段注册的，必须显式移除）
    try {
      window.removeEventListener('keydown', guideKeyHandler, true);
      if (typeof guideKeyUpHandler === 'function') window.removeEventListener('keyup', guideKeyUpHandler, true);
    } catch (e) { /* 忽略 */ }
    controller.dispose();
    triggers.dispose();
    try { rhythm.dispose(); } catch (e) { /* 忽略 */ }
    try { if (boss) { boss.dispose(); boss = null; } } catch (e) { /* 忽略 */ }
    // 足迹与音效：必须显式释放（足迹持有 InstancedMesh/贴图，音效持有 AudioContext 与监听）
    try { if (footprints && footprints.dispose) footprints.dispose(); } catch (e) { /* 忽略 */ }
    try { if (sfx && sfx.dispose) sfx.dispose(); } catch (e) { /* 忽略 */ }
    try { parkour.dispose(); } catch (e) { /* 忽略 */ }
    try { interaction.dispose(); } catch (e) { /* 忽略 */ }
    try { pointer.dispose(); } catch (e) { /* 忽略 */ }
    for (const { np } of nameplates) {
      try { scene.remove(np.sprite); np.dispose(); } catch (e) { /* 忽略 */ }
    }
    if (ext) {
      try {
        scene.remove(ext.group);
        ext.dispose();
      } catch (e) { /* 忽略 */ }
      ext = null;
    }
    for (const k in blockoutCache) {
      try {
        scene.remove(blockoutCache[k].object);
        blockoutCache[k].dispose();
      } catch (e) { /* 忽略 */ }
      delete blockoutCache[k];
    }
    scene.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) {
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        mats.forEach((m) => m.dispose && m.dispose());
      }
    });
    renderer.dispose();
    wrap.remove();
    // ★ 竞态修复（2026-11-17）：只删**自己那一份**。
    // 原来是无条件 `if (window.__adv) delete window.__adv`，于是：
    //   QA/未来"返回菜单再进探索"的流程里，旧实例 dispose 的异步收尾（定时器、模型加载回调）
    //   可能晚于新实例的 create（create 里会 `window.__adv = self`）→ 旧实例把**新实例**摘掉
    //   → 后续所有 window.__adv.* 调用崩。症状是"轮询明明看到 has:true，紧接着却 undefined"，
    //   调大超时永远修不好（这是竞态，不是时长问题）。
    // 原则：全局单例的清理必须校验归属。
    //
    // 归属判据有两个合法值（踩过坑）：index.js 内部挂的是 `self`；
    // 但 createAdventure 的**返回值**是 `{...self, dispose, canvas, scene, world, camera, renderer}`
    // —— 一个**新对象**，调用方（main.js / qa 的 reboot）常把 window.__adv 覆盖成返回值。
    // 所以必须同时认 `self` 和 `apiRef.current`，只比 `self` 会导致"该删的没删"。
    if (window.__adv === self || window.__adv === apiRef.current) delete window.__adv;
  }

  exitBtn.addEventListener('click', exit);

  // ---------- 诊断口 ----------
  const self = {
    // D域集成诊断口：BOSS 终局挑战（默认未启动，调用 bossStart() 才创建，不进首屏）
    bossStart: (opts) => startBoss(opts || {}),
    boss: () => (boss ? { ...boss.state(), gate: boss.gate(), lastResult: bossLastResult } : null),
    bossChart: () => (boss ? boss.chart() : null),
    setDanceBpm: (bpm) => { danceTargetBpm = Number.isFinite(Number(bpm)) ? Number(bpm) : null; return danceTargetBpm; },
    // 诊断口：按 type 直接授予道具（供 QA 跳过跑图；生产玩法走真实拾取，不受影响）
    grantProp: (type) => {
      const it = (world.items || []).find((x) => x.type === type && !x.taken);
      return it ? inventory.pick(it) : false;
    },
    state: () => ({
      disposed,
      player: controller.state(),
      // 四岛入口门控需要：当前位置 / 各少女站位 / 信任好感 / 已收集数
      npcList: npcObjs.map((n) => ({ girl: n.girl, x: +n.pos.x.toFixed(2), z: +n.pos.z.toFixed(2) })),
      stats: dialogue.stats(),
      inventory: inventory.state(),
      dialogue: dialogue.state(),
      triggers: triggers.list(),
      flags: dialogue.flags(),
      itemCount: world.items.length,
      parkour: parkour.state(),
      rhythm: rhythm.state(),
      // ---- 子系统接线状态（给 e2e 断言用；只放摘要，不把 state() 撑重）----
      interaction: (() => {
        const s = (() => { try { return interaction.state(); } catch (e) { return null; } })();
        return {
          wired: true,
          cycleOnPress: !!(s && s.cycle && s.cycle.enabled),
          targetId: s ? s.targetId : null,
          eligibleCount: s ? s.eligibleCount : 0,
          registered: (interaction.items || []).length,
          active: (() => { try { return interaction.activeId(); } catch (e) { return null; } })(),
        };
      })(),
      footprints: (() => {
        if (!footprints) return { wired: false };
        let st = null; let lf = null;
        try { st = footprints.state(); } catch (e) { st = null; }
        try { lf = footprints.lastFrame(); } catch (e) { lf = null; }
        return {
          wired: true,
          active: st ? st.active : null,          // 当前活着的脚印数
          spawned: st ? st.spawned : null,        // 累计生成数
          capacity: st ? st.capacity : null,
          lastFrameSpawned: lf ? lf.spawned : null,
        };
      })(),
      sfx: (() => {
        if (!sfx) return { wired: false, reason: 'module_init_failed' };
        let st = null;
        try { st = sfx.state(); } catch (e) { st = null; }
        return {
          wired: true,
          supported: st ? !!st.supported : null,
          ctxState: st ? st.ctxState : null,
          playCount: st ? st.playCount : null,
          volume: st ? st.volume : null,
          muted: st ? !!st.muted : null,
          lastPlay: st ? st.lastPlay : null,
          // 分项计数（jump/land/...各播了几次）：e2e 断言"某个事件确实触发过"必需，
          // 只给 playCount 无法区分是哪个事件。
          byName: st ? { ...(st.byName || {}) } : {},
          dropped: st ? st.dropped : null,
        };
      })(),
      save: (() => {
        const pk = (() => { try { return parkour.state(); } catch (e) { return null; } })();
        const rp = (pk && pk.respawnPersist) || null;
        return {
          wired: !!(rp && rp.storage && rp.storage !== 'none'),
          storage: rp ? rp.storage : null,       // 'save.js' | 'localStorage' | 'none'
          /**
           * 盘上到底有没有记录。**found=false 表示首次进入，不是"有档没读到"，更不是故障**。
           * 区分"正常无档"和"真出问题"要看 reason，不要只看 restored。
           */
          found: rp ? !!rp.found : null,
          restored: rp ? !!rp.restored : null,   // 本次启动是否真的应用了存档点
          /**
           * ★ 判读依据（2026-11-17 新增，dev-parkour 钉死的形状）：
           *   'applied'         → 已从存档恢复（正常）
           *   'no-save'         → 首次进入、盘上无档（**正常**，restored=false 是对的）
           *   'invalid-save'    → 有档但校验没过（**这才是异常**）
           *   'storage-missing' → 存储层不可用（隐私模式/被禁用）
           * ⚠️ `restored:false` **不等于出错**：首次进入时 `{found:false, reason:'no-save'}` 是正确值。
           *    本轮已经有人把 S10 误判成 BLOCKED，就是因为缺这个字段。
           */
          reason: rp ? rp.reason : null,
          key: rp ? rp.key : null,
          lastSaveId: rp ? rp.lastSaveId : (pk ? pk.lastSaveId : null),
          saveIdKnown: rp ? !!rp.saveIdKnown : null,
          savePoints: pk ? pk.savePoints : null,
        };
      })(),
      emotion: { ...emotion },
      fsm: npcFsm.states(),
    }),
    press: (k) => controller.press(k),
    release: (k) => controller.release(k),
    pickup: () => inventory.tryPickup(),
    inv: (on) => inventory.toggle(on),
    talk: (id) => dialogue.start(id),
    next: () => dialogue.next(),
    choose: (i) => dialogue.choose(i),
    move: (k) => dialogue.move(k),
    triggers: () => triggers.toggleDebug(),
    // ---- 跑酷 / 传送 / 解密诊断口 ----
    parkour: () => parkour.state(),
    usePortal: () => {
      const r = parkour.tryUsePortal(controller.player.pos);
      if (r && r.teleport) controller.teleport(r.teleport.x, r.teleport.y, r.teleport.z);
      return r;
    },
    openPuzzle: () => parkour.openPuzzle(),
    unlockPortals: () => parkour.unlockPortals(),
    parkourCfg: (patch) => parkour.setConfig(patch),
    // ---- 打歌关卡诊断口 ----
    /** 节奏关当前状态（active/phase/分数/连击/判定计数/结算/键盘是否被接管…） */
    rhythm: () => rhythm.state(),
    /** 进入节奏关：__adv.startRhythm() 或 __adv.startRhythm('aliu') 或 {girl,duration,bpm} */
    startRhythm: (opts = {}) => {
      const o = typeof opts === 'string' ? { girl: opts } : (opts || {});
      const girl = o.girl || (nearestGirl(6) ? nearestGirl(6).girl : 'luxi');
      if (Number.isFinite(Number(o.duration)) || Number.isFinite(Number(o.bpm))) {
        // 测试用：允许临时改参数（不写回配置）
        if (Number.isFinite(Number(o.duration))) rhythm.cfg.duration = Number(o.duration);
        if (Number.isFinite(Number(o.bpm))) rhythm.cfg.bpm = Number(o.bpm);
      }
      return startRhythmFor(girl, o.reason || 'diag');
    },
    /** 打歌关内直接击打某轨（等价按 A/S/D）：0/1/2 */
    rhythmHit: (lane) => rhythm.hit(Number(lane) || 0),
    /** 关掉/打开节奏关的主循环自动推进（. QA 用 tick 拿时间轴，断言判定必需） */
    rhythmPause: (on) => rhythm.setAutoAdvance(on === false ? false : true),
    /** 提前结束节奏关（测试结算路径用） */
    rhythmFinish: () => {
      const r = rhythm.abandon();
      return { ...r, state: rhythm.state() };
    },
    /** 打歌审计日志（最近 20 条：start / finish，含情绪增量与好感增量） */
    rhythmLog: () => rhythmLog.slice(),
    /** 首遇打歌记录（localStorage） */
    rhythmSeen: () => loadRhythmSeen(),
    /** 清掉"已打过首遇节奏关"的记录（测试用：让自动触发可复现） */
    resetRhythmSeen: (girl) => {
      const seen = loadRhythmSeen();
      if (girl) delete seen[girl]; else for (const k of Object.keys(seen)) delete seen[k];
      try { localStorage.setItem(RHYTHM_SEEN_KEY, JSON.stringify(seen)); } catch (e) { /* 忽略 */ }
      return seen;
    },
    /** 强制把"延迟加载的视觉升级"立刻取上（测试/兜底用；指引关闭与 8s 定时也会触发） */
    flushDeferred: () => {
      const n = flushDeferredVisual('诊断口手动触发');
      return { triggered: n > 0, alreadyFlushed: n === 0, queued: deferredVisual.length };
    },
    // ---- 音效 / 足迹 / 交互 cycle / 闸门提示 的诊断口（task-8 第一批接线自检用）----
    /** 音效状态（模块缺失时为 null，说明静音运行） */
    sfxState: () => {
      if (!sfx) return { wired: false, reason: 'module_init_failed' };
      let st = null;
      try { st = sfx.state(); } catch (e) { st = null; }
      return {
        wired: true,
        names: (() => { try { return sfx.names(); } catch (e) { return []; } })(),
        volume: (() => { try { return sfx.volume(); } catch (e) { return null; } })(),
        state: st,
      };
    },
    /** 直接播一个音效（测试接线用） */
    sfxPlay: (name, opts) => playSfx(name, opts),
    /** 足迹状态（活跃数/累计/最近帧统计） */
    footprintsState: () => {
      if (!footprints) return { wired: false };
      let st = null;
      let lf = null;
      try { st = footprints.state(); } catch (e) { st = null; }
      try { lf = footprints.lastFrame(); } catch (e) { lf = null; }
      return { wired: true, state: st, lastFrame: lf };
    },
    /** 交互 cycle：是否开启 + 当前目标 + 半径内可切换目标数 */
    interactionCycle: () => {
      let st = null;
      try { st = interaction.state(); } catch (e) { st = null; }
      return {
        cycleOnPress: true,
        hasSetOccluders: typeof interaction.setOccluders === 'function',
        state: st,
      };
    },
    /** 闸门提示状态：最近一次被挡的闸门（去重用） */
    gatePrompt: () => ({
      lastGateId: lastBlockedGateId,
      blockedBy: (() => { const s = parkour.state(); return (s.airwall && s.airwall.lastBlockedBy) || null; })(),
    }),
    /** 模拟"读了某块石碑"（给线索系统用）：默认三块全读 */
    readSteles: (ids) => {
      const list = ids && ids.length ? ids : STELE.map((s) => s.id);
      const seen = list.map((id) => ({ id, isNew: parkour.seeStele(id) }));
      return { seen, clues: parkour.state().clues, clueCount: parkour.clueCount() };
    },
    /** 直接设置线索（绕过石碑）：patch 形如 {0:2, 1:1, 2:3} */
    setClues: (patch) => parkour.setClues(patch),
    /** 设置情绪（测试 NPC 追击门槛用）：patch 形如 {delight:80,intimacy:60} */
    setEmotion: (patch) => {
      for (const k of ['joy', 'anger', 'sorrow', 'delight', 'intimacy']) {
        if (Number.isFinite(Number(patch[k]))) emotion[k] = Number(patch[k]);
      }
      saveEmotion(emotion);
      return { ...emotion };
    },
    setEmotionGates: () => ({ ...emotionGates(emotion), intimacy: emotion.intimacy }),
    setCamera: (y, p, d) => controller.setCamera(y, p, d),
    respawn: () => controller.respawn(),
    teleport: (x, y, z) => controller.teleport(x, y, z),
    /** 确定性物理步进（测试用，不依赖真实帧率） */
    step: (frames, dt) => controller.step(frames, dt),
    /** 确定性推进 NPC 状态机+跑酷逻辑（测试追击/存档用，绕开低帧率 rAF） */
    tick: (frames = 60, dt = 1 / 60) => {
      const h = Math.max(0.0001, Math.min(0.1, Number(dt) || 1 / 60));
      for (let i = 0; i < frames; i++) {
        const pos = controller.player.pos;
        npcFsm.update(h, pos, performance.now() / 1000 + i * h, dialogue.isOpen || rhythm.isActive());
        parkour.update(h, pos, controller.player.onGround);
        // 打歌关也走同一套确定性推进（tick 绕过 autoAdvance，QA 靠它复现判定）
        rhythm.tick(1, h);
      }
      return { frames, simulatedSeconds: +(frames * h).toFixed(2), rhythm: rhythm.state().phase };
    },
    items: () => world.items.filter((i) => !i.taken).map((i) => ({ id: i.id, type: i.type, pos: i.mesh.position.toArray() })),
    /** 岛清单（七岛 + 初始乐台；七岛仍单独由 world.islands 暴露，保住既有 QA 契约） */
    islands: () => [...(world.islands || []), world.stageIsland].filter(Boolean).map((i) => ({
      id: i.id, pos: [...i.pos], radius: i.radius,
    })),
    stageIsland: () => world.stageIsland,
    /** 隐藏/显示所有 UI（用于截"干净"的草模参考图） */
    hud: (on) => {
      const show = on !== false;
      setHudShown(show);
      tip.style.display = 'none';
      document.getElementById('adv-pickup-prompt') && (document.getElementById('adv-pickup-prompt').style.display = 'none');
      return show;
    },
    /** NPC 状态机内部状态（排查用） */
    fsm: () => npcFsm.states(),
    /** 对话冷却剩余秒数（FSM 的 onTalk 在 >0 时会拒绝搭话；QA 诊断用） */
    dialogueCooldown: () => +(cooldownLeft() / 1000).toFixed(2),   // 剩余秒数（时间戳式）
    /** 当前每个 NPC 的剧本绑定（first/second）——排查"走近不说话"用 */
    npcScripts: () => Object.fromEntries(Object.keys(NPC_SCRIPTS).map((g) => [g, { ...NPC_SCRIPTS[g] }])),
    /** "话没说出口"事件（dev-npc 的 onSay hook 落点，最近 20 条） */
    npcSay: () => npcSayLog.slice(),
    /**
     * 三岛 NPC（task-19）接线自检：站位 / 所在岛 / 姓名 / 朝向 / 实测身高 / clip。
     * 身高是**现场量包围盒**得到的 —— 用来证明三条都还是 1.68/1.75/1.82，
     * 验证"没有误调 normalizeTo 把身高抹平"。
     */
    npcPlacements: () => (NPC_PLACEMENTS || []).map((p) => {
      const rec = npcObjs.find((n) => n.girl === p.girl);
      const anim = npcAnim.find((n) => n.girl === p.girl);
      const isl = (world.islands || []).find((i) => i.id === p.island);
      let height = null;
      let box = null;
      if (rec && rec.obj && rec.obj.visible !== false) {
        try {
          const b = new THREE.Box3().setFromObject(rec.obj);
          height = +(b.max.y - b.min.y).toFixed(3);
          box = { minY: +b.min.y.toFixed(3), maxY: +b.max.y.toFixed(3) };
        } catch (e) { height = null; }
      }
      const npRec = nameplates.find((x) => x.girl === p.girl);
      return {
        girl: p.girl,
        name: girlNameOf(p.girl),
        island: p.island,
        expected: isl ? { x: +(isl.pos[0] + p.dx).toFixed(2), y: +isl.pos[1].toFixed(2), z: +(isl.pos[2] + p.dz).toFixed(2) } : null,
        pos: rec && rec.obj ? {
          x: +rec.obj.position.x.toFixed(2),
          y: +rec.obj.position.y.toFixed(2),
          z: +rec.obj.position.z.toFixed(2),
        } : null,
        height,
        box,
        modelLoaded: !!(rec && rec.obj && rec.obj.name === 'npc-model-' + p.girl),
        clips: anim ? Object.keys(anim.clips) : [],
        current: anim ? anim.current : null,
        urlSet: anim ? Object.keys(anim.urlSet || {}) : [],
        yaw: rec && rec.obj ? +rec.obj.rotation.y.toFixed(3) : null,
        scriptFirst: NPC_SCRIPTS[p.girl] ? NPC_SCRIPTS[p.girl].first : null,
        scriptSecond: NPC_SCRIPTS[p.girl] ? NPC_SCRIPTS[p.girl].second : null,
        nameplate: !!npRec,
        nameplateText: npRec ? (npRec.name || null) : null,
      };
    }),
    /** GIRLS 里注册了什么（证明 registerNpcProfiles 生效） */
    girlProfiles: () => Object.fromEntries(Object.keys(GIRLS || {}).map((k) => [k, {
      name: GIRLS[k].name, color: GIRLS[k].color || null, role: GIRLS[k].role || null,
    }])),
    /** 空气墙接线情况：source=module 表示 airwall.js 接管了 constrain（含每岛走廊半角推导） */
    airwallInfo: () => {
      const st = parkour.state();
      return {
        source: (st.airwall && st.airwall.source) || 'unknown',
        moduleFound: !!(st.airwall && st.airwall.moduleFound),
        initError: (st.airwall && st.airwall.error) || null,
        lastWall: st.lastWall || null,
        // 只读参考：内联回退用的全局半角（airwall 接管时不参与计算）
        inlineCorridorHalfAngle: st.config ? st.config.corridorHalfAngle : null,
        internal: (st.airwall && st.airwall.internal) || null,
      };
    },
    /** UI 素材接线自检：HUD 里的图标/信任图是否真的加载成功 */
    uiAssets: () => {
      const img = (id) => {
        const el = document.getElementById(id);
        if (!el) return null;
        return {
          src: el.getAttribute('src'),
          ok: el.complete !== false && el.naturalWidth > 0,
          w: el.naturalWidth, h: el.naturalHeight,
          hidden: el.style.display === 'none',
        };
      };
      const text = (id) => {
        const el = document.getElementById(id);
        return el ? { text: el.textContent } : null;
      };
      return {
        note: img('adv-hud-noteicon'),
        shard: img('adv-hud-shardicon'),
        trust: img('adv-hud-trusticon'),
        items: text('adv-hud-items-text'),
        stats: text('adv-hud-stats-text'),
      };
    },
    /** 结局：当前应触发哪一条（不弹窗，纯判定） */
    previewEnding: () => {
      const e = evaluateEnding(endingStats(), dialogue.flags());
      return { id: e.id, name: e.name, grade: e.grade, text: e.text, stats: e.stats };
    },
    /** 契约 2：三少女共鸣度 / 单角色情绪（诊断用，不写盘） */
    resonance: () => getAllResonance(),
    girlEmotion: (girl) => getGirlEmotion(girl),
    /** 结局：列出全部六条（listEndings 遍历 ENDINGS，自动含第六结局） */
    endings: () => listEndings(),
    /** 结局：最近一次触发的 */
    lastEnding: () => lastEnding,
    /** 结局内部状态（排查用） */
    endingState: () => ({ endingOpen, pendingEnding, danceLock: endingDanceLock }),
    /** 数值调试：直接设置（测试用） */
    setStats: (s) => {
      const cur = dialogue.stats();
      for (const k of ['trust', 'favor', 'combo']) {
        const target = Number(s[k]);
        if (Number.isFinite(target)) dialogue.addStat(k, target - cur[k]);
      }
      return dialogue.stats();
    },
    blockout: () => cycleBlockout(),
    blockoutInfo: () => {
      const active = BLOCKOUT_SETS[blockoutIdx];
      if (!active) return { idx: -1, visible: false, count: 0, loaded: Object.keys(blockoutCache) };
      const layer = blockoutCache[active.id];
      return {
        idx: blockoutIdx,
        id: active.id,
        label: active.label,
        count: layer ? layer.count : 0,
        visible: layer ? layer.object.visible : false,
        loaded: Object.keys(blockoutCache),
      };
    },
    /** 场景统计：用于确认 NPC 模型 / 装饰模型是否真的进了场景 */
    sceneStats: () => {
      let meshes = 0; let skinned = 0; let points = 0; let groups = 0; let verts = 0;
      let tris = 0; let instanced = 0; let instancedCount = 0;
      scene.traverse((o) => {
        if (o.isSkinnedMesh) skinned++;
        if (o.isInstancedMesh) { instanced++; instancedCount += o.count; }
        if (o.isMesh) {
          meshes++;
          const g = o.geometry;
          if (g && g.attributes && g.attributes.position) {
            verts += g.attributes.position.count;
            const idxCount = g.index ? g.index.count : g.attributes.position.count;
            tris += idxCount / 3;
          }
        } else if (o.isPoints) points++;
        else if (o.isGroup) groups++;
      });
      return {
        meshes, skinned, points, groups, verts,
        tris: Math.round(tris),
        instanced, instancedCount,
        drawCalls: renderer && renderer.info ? renderer.info.render.calls : null,
        children: scene.children.length,
        npcs: npcObjs.map((n) => ({
          girl: n.girl,
          isPlaceholder: !!(n.obj && n.obj.userData && n.obj.userData.__placeholder),
          childCount: n.obj ? n.obj.children.length : 0,
          pos: n.obj ? n.obj.position.toArray().map((v) => +v.toFixed(2)) : null,
        })),
      };
    },
    /** 渲染器信息（draw call / 三角形） */
    renderInfo: () => (renderer && renderer.info ? {
      calls: renderer.info.render.calls,
      triangles: renderer.info.render.triangles,
      points: renderer.info.render.points,
      geometries: renderer.info.memory.geometries,
      textures: renderer.info.memory.textures,
    } : null),
    scene: () => scene,
    /** 地面高度查询（诊断用，直连 world.groundYAt；null = 该点悬空） */
    ground: (x, z) => world.groundYAt(x, z),
    /** 地面盘列表（诊断用：碰撞面到底注册了哪些） */
    groundDiscs: () => world.groundDiscs,
    camera: () => camera,
    renderer: () => renderer,
    /** 世界扩展统计（3D 量级） */
    extStats: () => (ext ? ext.geometryStats() : null),
    /** 运行时改密度并重建（测试性能用） */
    setDensity: (d) => {
      density = Math.max(0.1, Number(d) || 1);
      localStorage.setItem(DENSITY_KEY, String(density));
      buildExtension(density);
      return { density, stats: ext.geometryStats() };
    },
    getDensity: () => density,
    setExtVisible: (v) => { if (ext) ext.setVisible(v); return !!(ext && ext.group.visible); },
    /** 3D 交互：当前可交互对象 id / 注册列表 / 触发 */
    interactActive: () => interaction.activeId(),
    interactList: () => interaction.items.map((i) => ({
      id: i.id,
      label: String(i.labelText || ''),
      active: !!i.active,
      dist: typeof i._dist === 'number' ? +i._dist.toFixed(2) : null,
      // 锚点与半径：诊断"这个交互点玩家到底够不够得着"必需
      anchor: i.anchor ? i.anchor.toArray().map((v) => +v.toFixed(2)) : null,
      radius: i.radius || 2.2,
    })),
    interact: () => interaction.tryInteract(),
    /** 世界文本（编年史 + 石碑） */
    readables: () => allReadables(),
    chronicle: () => CHRONICLE,
    /** 三幕剧本 id 列表 */
    actScripts: () => Object.keys(ACT_SCRIPTS),
    triggerDiag: () => triggers.diag(),
    /** 交互参数：读 / 改 / 恢复默认（移动速度、碰撞阈值、交互半径…） */
    getParams: () => getParams(),
    setParams: (patch) => setParams(patch),
    resetParams: () => resetParams(),
    paramDefaults: () => ({ ...DEFAULTS }),
    /** 骨骼动画：切换 / 状态（诊断与演示用） */
    playAnim: (girl, name) => switchNpcAnim(girl, name),
    /** 待机自转：手动让附近少女跳一段 / 查状态 / 重置冷却（诊断用） */
    idleDance: (opts = {}) => triggerIdleDance(opts),
    idleDanceState: () => ({
      locks: [...idleDanceLocks.entries()].map(([girl, until]) => ({ girl, remainMs: Math.max(0, until - performance.now()) })),
      cooldownMs: Math.max(0, IDLE_DANCE_COOLDOWN - (performance.now() - lastIdleDanceMs)),
    }),
    resetIdleDanceCooldown: () => { lastIdleDanceMs = -Infinity; idleDanceLocks.clear(); return true; },
    /** 换装：列表 / 当前（诊断用） */
    outfits: (girl = 'luxi') => ({
      list: (OUTFITS[girl] || []).map((o) => ({ id: o.id, label: o.label, idle: o.idle })),
      current: outfitNow[girl] || null,
    }),
    /** 换装：直接指定（诊断用，返回真实结果） */
    setOutfit: (girl, id) => applyOutfit(girl, id),
    /** 换装：循环下一套（U 键同款） */
    cycleOutfit: (girl) => cycleOutfit(girl),
    /** 舞单（14 支，含舞种 archetype） */
    dances: () => DANCE_LIST.map((d, i) => ({ index: i, ...publicDance(d) })),
    /** 选舞：支持下标或 id */
    selectDance: (idOrIndex) => {
      const i = typeof idOrIndex === 'number'
        ? idOrIndex
        : DANCE_LIST.findIndex((d) => d.id === String(idOrIndex));
      if (i < 0 || i >= DANCE_LIST.length) return { ok: false, reason: 'not_found' };
      if (playerDancing) stopDance();
      danceIdx = i;
      return { ok: true, index: i, dance: publicDance(currentDance()) };
    },
    /** 开始 / 停止跳舞（与 B 键同一条路径） */
    startDance: () => startDance(),
    stopDance: () => stopDance(),
    /** 跳舞状态 + 最近一次判定（含 audit） */
    danceState: () => ({
      dancing: playerDancing, index: danceIdx,
      dance: publicDance(currentDance()), nearest: nearestGirl(),
      last: lastDanceDecision,
    }),
    /** 审计日志（最近 30 条：判定、门控、增量和台词） */
    danceLog: () => danceLog.slice(),
    /** 清空反馈冷却（仅测试用：让连续判定可确定性复现，不必干等 6 秒） */
    clearDanceCooldown: (girl) => {
      if (girl) delete lastReactAt[girl];
      else for (const k of Object.keys(lastReactAt)) delete lastReactAt[k];
      return { ok: true, cleared: girl || 'all' };
    },
    /** 情绪（喜怒哀乐可负 + 亲密度权重） */
    emotion: () => ({
      ...emotion,
      gates: emotionGates(emotion),
      dominant: dominantEmotion(emotion),
      weight: +(0.35 + (emotion.intimacy / 100) * 1.3).toFixed(3),
    }),
    /** 直接设情绪（测试/演示用），返回设置后的快照 */
    setEmotion: (patch = {}) => {
      for (const k of ['joy', 'anger', 'sorrow', 'delight']) {
        if (Number.isFinite(Number(patch[k]))) emotion[k] = Math.max(-100, Math.min(100, Number(patch[k])));
      }
      if (Number.isFinite(Number(patch.intimacy))) emotion.intimacy = Math.max(0, Math.min(100, Number(patch.intimacy)));
      saveEmotion(emotion);
      return {
        ...emotion, gates: emotionGates(emotion), dominant: dominantEmotion(emotion),
      };
    },
    /** 重置情绪与亲密度 */
    resetEmotion: () => { emotion = resetEmotionStore(); return emotion; },
    /** 剧情节点（按 flags 推） */
    storyNode: () => storyNode(dialogue.flags()),
    /**
     * 只读预览一次跳舞反馈（不播动画、不改情绪、不写审计）——测试与调参用。
     * 可注入 flags / emotion，方便验证"不同剧情节点 / 不同情绪 → 不同反馈"。
     */
    previewDanceReaction: (opts = {}) => {
      const dance = opts.danceId
        ? DANCE_LIST.find((d) => d.id === String(opts.danceId)) || currentDance()
        : currentDance();
      const near = nearestGirl(opts.maxDist || DANCE_RULES.senseRadius);
      const girl = opts.girl || (near ? near.girl : 'luxi');
      const dist = Number.isFinite(Number(opts.distance)) ? Number(opts.distance) : (near ? near.dist : 2);
      return evaluateDanceReaction({
        dance, danceId: dance.id, girl, distance: dist,
        flags: opts.flags || dialogue.flags(),
        emotion: opts.emotion || emotion,
        nowSec: 1e9,                  // 避开冷却
        lastReactionSec: -Infinity,
      });
    },
    animInfo: () => npcAnim.map((n) => ({
      girl: n.girl,
      current: n.current,
      clips: Object.keys(n.clips),
    })),
    /** 玩家角色动画状态（诊断用） */
    playerAnim: () => (playerAnim.rec ? {
      current: playerAnim.rec.current,
      clips: Object.keys(playerAnim.rec.clips),
      pending: playerAnim.rec.pending || null,
      visible: !!(playerAnim.holder && playerAnim.holder.visible),
      pos: playerAnim.holder ? playerAnim.holder.position.toArray().map((v) => +v.toFixed(2)) : null,
    } : null),
    /** 直接给玩家切动画（诊断用，返回真实结果） */
    playerAnimSet: (name) => (playerAnim.rec ? switchMixerClip(playerAnim.rec, name) : Promise.resolve(false)),
    /**
     * Phase 6：四岛关卡挂载口。islands_integration.js 通过它把控制器交进来，
     * frame() 据此决定「岛内接管渲染」还是「主世界照常」。
     * 注意：必须挂在 self 上（window.__adv === self），不要只挂在返回的 api 上。
     */
    mountIslands: (controller) => { islandsMode = controller || null; return true; },
    unmountIslands: () => { islandsMode = null; return true; },
    /** Phase 6 诊断：四岛模式是否真的接管了 frame() / 场景相机是否就绪 */
    islandsDebug: () => ({
      mounted: !!islandsMode,
      active: !!(islandsMode && islandsMode.isActive()),
      hasScene: !!(islandsMode && islandsMode.scene),
      hasCamera: !!(islandsMode && islandsMode.camera),
    }),
    exit: () => exit(),
    /** 销毁实例（window.__adv.dispose 供 QA 的 reboot 用；此前只在返回值里，诊断口拿不到） */
    dispose: () => dispose(),
  };
  window.__adv = self;

  const api = {
    ...self,
    /* 四岛的 mount/unmount 与诊断口挂在 self 上（见下方 self.islandsDebug） */
    dispose,
    canvas,
    scene,
    world,
    camera,
    renderer,
  };
  // 记录"对外那一份"，供 dispose 校验 window.__adv 归属（见 apiRef 注释）
  apiRef.current = api;

  // task-18 输入分流：写 html[data-input]（提示互斥开关）+ 触屏时挂虚拟控件到 #adv-layer。
  // 虚拟键派发真实 KeyboardEvent → 走本文件既有 window keydown（onKey）与 controller，零逻辑改动。
  try {
    inputMode.init();
    attachTouchControlsIfTouch(wrap);
  } catch (e) { console.warn('[input] 触控控件挂载失败:', e && e.message); }

  // Phase 6：挂四岛（失败不影响主流程：只是没有入口按钮 / 岛内 HUD）
  try {
    attachIslands(api, {
      onEvent: (evt) => {
        if (!evt || !evt.type) return;
        // ---- 岛内奖励入账（2026-11-18）----
        // 此前这些问题事件只被转发到 triggers.emit，没有任何消费方：
        //   拾取乐谱不进背包、岛内对话不结算共鸣、岛内打歌不加信任。
        try {
          if (evt.type === 'anchor:pickup' && evt.item) {
            const id = 'island:' + (evt.island || '') + ':' + (evt.anchor || evt.item);
            if (inventory.grant(evt.item, 1, id)) {
              tip.textContent = '拾取入账 · ' + evt.item;
              tip.style.display = 'block';
              setTimeout(() => { tip.style.display = 'none'; }, 1200);
            }
          } else if (evt.type === 'dialogue:rapport' && GIRL_IDS_SET.has(evt.npc)) {
            const amount = Number(evt.amount) || 0;
            if (amount) {
              // 与主世界 onRapport 同一套换算：信任/好感之和 ÷2 转共鸣
              const gain = Math.sign(amount) * Math.max(1, Math.round(Math.abs(amount) / 2));
              applyGirlBehavior(evt.npc, gain > 0 ? 'talk_kind' : 'talk_rude', {
                resonanceDelta: gain, intimacyOverride: emotion.intimacy,
              });
              refreshResonanceHud();
            }
          } else if (evt.type === 'rhythm:finish' && evt.result && evt.result.pass) {
            // 岛内打歌通过：与主世界结算口径一致（信任 +1、连击 +2）
            dialogue.addStat('trust', 1);
            dialogue.addStat('combo', 2);
            refreshResonanceHud();
          }
        } catch (e) {
          console.warn('[islands] 奖励结算异常:', e && e.message);
        }
        try { triggers.emit('islands:' + evt.type, evt); } catch (e) { /* 忽略 */ }
      },
    });
  } catch (e) {
    console.warn('[islands] attachIslands 失败:', e && e.message);
  }

  return api;
}
