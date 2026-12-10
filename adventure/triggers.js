/**
 * ============================================================
 * 冒险模式 —— 触发器系统（Trigger Volume + 事件总线）
 * ============================================================
 * 一个触发器 = 一个 AABB 方块 + 进入/离开回调。
 * 支持：一次性（once）、冷却（cooldown）、可视化调试（线框盒）。
 *
 * 用法：
 *   const trig = createTriggers(scene);
 *   trig.add({ id:'gate', min:{x:-2,y:0,z:-2}, max:{x:2,y:3,z:2}, once:true,
 *              onEnter: () => dialogue.start('gate') });
 *   trig.update(playerPos, dt);   // 每帧
 */

import * as THREE from '../vendor/three.module.js';

const now = () => performance.now() / 1000;

export function createTriggers(scene) {
  /** @type {Array} */
  const list = [];
  const insideSet = new Set();
  const firedOnce = new Set();
  const lastFireAt = new Map();
  const handlers = new Map();       // eventName -> [cb]
  let debugGroup = null;
  let debugOn = false;

  function emit(event, payload) {
    const cbs = handlers.get(event);
    if (!cbs) return;
    for (const cb of cbs) {
      try { cb(payload); } catch (e) { console.warn('[trigger] 回调异常', event, e); }
    }
  }

  function on(event, cb) {
    if (!handlers.has(event)) handlers.set(event, []);
    handlers.get(event).push(cb);
    return () => {
      const arr = handlers.get(event) || [];
      const i = arr.indexOf(cb);
      if (i >= 0) arr.splice(i, 1);
    };
  }

  /**
   * 添加触发器
   * @param {object} def {id, min, max, onEnter, onExit, once, cooldown}
   */
  function add(def) {
    if (!def || !def.id) throw new Error('触发器必须有 id');
    const box = new THREE.Box3(
      new THREE.Vector3(def.min.x, def.min.y, def.min.z),
      new THREE.Vector3(def.max.x, def.max.y, def.max.z),
    );
    const t = {
      id: def.id,
      box,
      once: def.once !== false,          // 默认一次性
      cooldown: def.cooldown || 0,
      onEnter: def.onEnter || null,
      onExit: def.onExit || null,
      enabled: def.enabled !== false,
    };
    list.push(t);
    if (debugOn) ensureDebug();
    return t;
  }

  function remove(id) {
    const i = list.findIndex((t) => t.id === id);
    if (i >= 0) list.splice(i, 1);
    insideSet.delete(id);
  }

  function contains(box, p) {
    return p.x >= box.min.x && p.x <= box.max.x
      && p.y >= box.min.y && p.y <= box.max.y
      && p.z >= box.min.z && p.z <= box.max.z;
  }

  /**
   * 每帧检测
   * @param {{x:number,y:number,z:number}} p 玩家位置
   * @param {number} dt
   */
  function update(p, dt = 0.016) {
    const t = now();
    for (const trig of list) {
      if (!trig.enabled) continue;
      const wasInside = insideSet.has(trig.id);
      const isInside = contains(trig.box, p);

      if (isInside && !wasInside) {
        insideSet.add(trig.id);
        // 一次性 & 已触发过 → 只记录位置，不回调
        const blockedOnce = trig.once && firedOnce.has(trig.id);
        const blockedCool = trig.cooldown > 0 && (t - (lastFireAt.get(trig.id) || -1e9)) < trig.cooldown;
        if (!blockedOnce && !blockedCool) {
          // 关键：回调可能因为"当前正处于对话中"等原因选择不处理。
          // 此时不应把 once 记成已消耗，否则玩家永远看不到这段剧情。
          let handled = true;
          try {
            if (trig.onEnter) {
              const r = trig.onEnter({ id: trig.id, player: p });
              if (r === false) handled = false;   // 回调明确表示"这次不算"
            }
          } catch (e) { console.warn(e); }
          if (handled) {
            firedOnce.add(trig.id);
            lastFireAt.set(trig.id, t);
            emit('trigger:' + trig.id, { id: trig.id, player: p });
            emit('trigger', { id: trig.id, player: p });
          } else {
            // 没处理：把玩家视作还没进来，下一帧重新尝试
            insideSet.delete(trig.id);
          }
        }
      } else if (!isInside && wasInside) {
        insideSet.delete(trig.id);
        try { trig.onExit && trig.onExit({ id: trig.id, player: p }); } catch (e) { console.warn(e); }
        emit('trigger-exit:' + trig.id, { id: trig.id, player: p });
      }
    }
  }

  // ---------- 可视化调试（按键 T 开/关） ----------
  function ensureDebug() {
    if (debugGroup || !scene) return;
    debugGroup = new THREE.Group();
    debugGroup.name = 'trigger-debug';
    scene.add(debugGroup);
    for (const t of list) {
      const size = t.box.getSize(new THREE.Vector3());
      const center = t.box.getCenter(new THREE.Vector3());
      const box = new THREE.Mesh(
        new THREE.BoxGeometry(size.x, size.y, size.z),
        new THREE.MeshBasicMaterial({
          color: 0x6fe6ff, wireframe: true, transparent: true, opacity: 0.45,
        }),
      );
      box.position.copy(center);
      box.userData.triggerId = t.id;
      debugGroup.add(box);
    }
  }

  function toggleDebug(force) {
    debugOn = force === undefined ? !debugOn : !!force;
    if (debugOn) {
      if (!debugGroup) ensureDebug();
      if (debugGroup) debugGroup.visible = true;
    } else if (debugGroup) {
      debugGroup.visible = false;
    }
    return debugOn;
  }

  function reset() {
    insideSet.clear();
    firedOnce.clear();
    lastFireAt.clear();
  }

  return {
    add,
    remove,
    update,
    on,
    emit,
    toggleDebug,
    reset,
    list: () => list.map((t) => ({ id: t.id, once: t.once, enabled: t.enabled })),
    isInside: (id) => insideSet.has(id),
    /** 诊断：谁在盒子内、谁已被一次性消耗 */
    diag: () => ({
      inside: Array.from(insideSet),
      fired: Array.from(firedOnce),
      items: list.map((t) => ({
        id: t.id,
        inside: insideSet.has(t.id),
        fired: firedOnce.has(t.id),
        once: t.once,
        enabled: t.enabled,
        box: {
          min: { x: t.box.min.x, y: t.box.min.y, z: t.box.min.z },
          max: { x: t.box.max.x, y: t.box.max.y, z: t.box.max.z },
        },
      })),
    }),
    dispose() {
      if (debugGroup) {
        scene && scene.remove(debugGroup);
        debugGroup.traverse((o) => { o.geometry && o.geometry.dispose(); });
        debugGroup = null;
      }
      list.length = 0;
      insideSet.clear();
      handlers.clear();
    },
  };
}
