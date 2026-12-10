/**
 * ============================================================
 * 《Elexplorer（电子探索）》—— 界面与键盘路由（ui.js）
 * ============================================================
 * 目标：**能不碰鼠标就不碰鼠标**。
 *   Tab / Shift+Tab  切侧栏分页
 *   1~5              直达分页
 *   Space            开始 / 再来一局
 *   Esc              暂停          R  重试
 *   X                抗议（降张力）  H  借隐藏曲   G  讨徽章
 *   输入框内不拦截按键（避免打字时触发开局）。
 */

import * as Auth from './auth.js';
import { getAiConfig, serviceEndpoint } from './ai_config.js';

const TABS = ['npc', 'chart', 'score', 'settings', 'account'];

// ============================================================
// 对话表情头像（assets/ui/ui_face_*.png · 9 张已生成资产）
// ============================================================
// 资产：{aliu,lingyue,duo} × {calm,happy,sad} = 9 张。
// 三少女中 luxi 没有专属图，按契约用 duo 这张对应；石碑/歌者等也回落 duo。
// 图片缺失或加载失败时保留 dialog.js 原有的「色底 + 首字」文字兜底。
const FACE_ROLE_BY_NAME = { '律析': 'luxi', '阿琉': 'aliu', '聆月': 'lingyue' };
const FACE_ROLE_ALIAS = { luxi: 'duo', aliu: 'aliu', lingyue: 'lingyue', duo: 'duo' };
const FACE_MOODS = ['calm', 'happy', 'sad'];
const FACE_DIR = 'assets/ui/';

/** 把 emotion.js 的四情绪（含 {key,value} 形态）映射为三档表情 */
export function faceMoodFromEmotion(emotion) {
  if (!emotion) return 'calm';
  if (typeof emotion === 'object' && typeof emotion.key === 'string') {
    const key = emotion.key.toLowerCase();
    const val = Number(emotion.value) || 0;
    if (key === 'joy' || key === 'delight') return val >= 0 ? 'happy' : 'sad';
    if (key === 'sorrow' || key === 'anger') return val >= 0 ? 'sad' : 'happy';
    return 'calm';
  }
  if (typeof emotion === 'string') {
    const k = emotion.toLowerCase();
    if (k === 'happy' || k === 'joy' || k === 'delight') return 'happy';
    if (k === 'sad' || k === 'sorrow' || k === 'anger' || k === 'gloom') return 'sad';
    return 'calm';
  }
  const e = emotion;
  if (!e || typeof e !== 'object') return 'calm';
  let bestKey = ''; let bestVal = 0;
  for (const k of ['joy', 'delight', 'sorrow', 'anger']) {
    const v = Number(e[k]) || 0;
    if (Math.abs(v) > Math.abs(bestVal)) { bestKey = k; bestVal = v; }
  }
  if (!bestKey || Math.abs(bestVal) < 8) return 'calm';   // 情绪不明显 → 中性
  if (bestKey === 'joy' || bestKey === 'delight') return bestVal >= 0 ? 'happy' : 'sad';
  return bestVal >= 0 ? 'sad' : 'happy';
}

/** 角色 + 情绪 → 真实存在的图片 URL（纯函数，便于单测） */
export function resolveFaceImage(role, mood) {
  const r = FACE_ROLE_ALIAS[String(role || '').toLowerCase()] || 'duo';
  const m = FACE_MOODS.indexOf(String(mood)) >= 0 ? String(mood) : 'calm';
  return FACE_DIR + 'ui_face_' + r + '_' + m + '_v1.png';
}

/**
 * 把表情贴到头像元素上；图片加载成功前/失败时保留文字兜底。
 * 用 backgroundColor 而非 background 简写，避免覆盖掉 backgroundImage。
 */
export function applyDialogueFace(el, role, moodOrEmotion, fallbackText = '', fallbackColor = '') {
  if (!el || typeof el !== 'object') return null;
  const url = resolveFaceImage(role, faceMoodFromEmotion(moodOrEmotion));
  const txt = String(fallbackText == null ? '' : fallbackText);
  // 兜底色不再写字面色值：挂 class 交给 adventure-ui.css / components.css 用 token 上色；
  // 外部显式传 fallbackColor 时仍尊重它（旧调用方兼容）。
  el.classList.add('face-avatar');
  if (fallbackColor) el.style.backgroundColor = fallbackColor;
  el.textContent = txt;                       // 先写文字兜底
  if (typeof Image === 'undefined') { el.style.backgroundImage = ''; return url; } // Node 单测环境
  const token = (Number(el.dataset.faceToken) || 0) + 1;
  el.dataset.faceToken = String(token);       // 防竞态：旧图迟到不覆盖新角色
  const img = new Image();
  img.onload = () => {
    if (Number(el.dataset.faceToken) !== token) return;
    el.style.backgroundImage = 'url("' + url + '")';
    el.style.backgroundSize = 'cover';
    el.style.backgroundPosition = 'center';
    el.textContent = '';                      // 有图时隐藏首字
  };
  img.onerror = () => {
    if (Number(el.dataset.faceToken) !== token) return;
    el.style.backgroundImage = '';
    el.textContent = txt;                     // 404 / 无图 → 文字兜底
  };
  img.src = url;
  return url;
}

/** 只读 localStorage 里的旧键（emotion.js 一直双写，保证存在），零跨模块依赖 */
function readEmotionForFace() {
  try {
    const raw = localStorage.getItem('bn_adv_emotion');
    const s = raw ? JSON.parse(raw) : null;
    return s && typeof s === 'object' ? s : null;
  } catch (e) { return null; }
}

// avatar 元素 → 上次应用的 key（ WeakMap 保证重建的对话框会重新贴图）
const _faceKeys = typeof WeakMap !== 'undefined' ? new WeakMap() : new Map();
let _faceObserver = null;

/**
 * 自动接线：监听 #adv-dlg-avatar 的出现/变化，按说话人 + 当前情绪贴图。
 * 这样无需修改 C 域的 dialogue.js；dialog.js 自己重设的「色底+首字」仍是不依赖图片的兜底。
 */
export function wireDialogueFaces() {
  if (typeof document === 'undefined' || _faceObserver) return !!_faceObserver;
  _faceObserver = new MutationObserver(() => {
    const avatar = document.getElementById('adv-dlg-avatar');
    if (!avatar) return;
    const nameEl = document.getElementById('adv-dlg-name');
    const name = nameEl ? String(nameEl.textContent || '').trim() : '';
    const role = FACE_ROLE_BY_NAME[name] || 'duo';
    const mood = faceMoodFromEmotion(readEmotionForFace());
    const key = role + '|' + mood + '|' + name;
    if (_faceKeys.get(avatar) === key) return;   // 自身写入的属性变化不再重复处理
    _faceKeys.set(avatar, key);
    applyDialogueFace(avatar, role, mood, name.slice(0, 1) || '？');
  });
  _faceObserver.observe(document.body, { childList: true, subtree: true, attributes: true, characterData: true });
  return true;
}

/** 自检口：QA 用（不挂全局） */
export function faceProbe() {
  return {
    wired: !!_faceObserver,
    roles: Object.keys(FACE_ROLE_ALIAS),
    moods: FACE_MOODS.slice(),
    sample: resolveFaceImage('aliu', 'happy'),
  };
}

// ============================================================
// 新版 UI 层（《琉璃留声》）—— 只增结构 / 挂 class，不改玩法契约
// ============================================================
// 铁律（docs/UI_REDESIGN_SPEC.md §3）：
//   · #m-trust/#m-favor/#m-tension 的 style.width 语义不改（仍由本文件写）；
//   · 只追加子结构（.vu-needle / 刻度格）与 class，不改 id、不写内联色值；
//   · 视觉全部由 ui/base.css · components.css · hud.css 的 class 决定。

const METER_TICKS = 11;               // VU 刻度：11 格（§5.7）
const METER_PAIRS = [
  ['#v-trust', '#m-trust', 'trust'],
  ['#v-favor', '#m-favor', 'favor'],
  ['#v-tension', '#m-tension', 'tension'],
];

/** HTML 转义：计划/审计文本可能来自模型，别让 innerHTML 变成注入面 */
function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** 把百分比收敛到 0..100（NaN/超界都不许把指针甩出表盘） */
function clampPct(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(100, n));
}

/**
 * 顶部 HUD 浮层兜底守卫。
 * index.html 已经给了 #hud-layer；只有它缺失时才把 4 个既有 id 搬进浮层。
 * 不碰 #health 的 textContent 语义、不做反推宽度（血量条由 main.js 写 #hp-fill）。
 */
function mountHud() {
  if (typeof document === 'undefined') return;
  if (document.getElementById('hud-layer')) return;      // 正常路径：markup 已提供
  const stageEl = document.getElementById('stage');
  const combo = document.getElementById('combo');
  if (!stageEl || !combo) return;
  const layer = document.createElement('div');
  layer.id = 'hud-layer';
  layer.className = 'hud-layer';
  const meta = [
    ['combo', 'combo', 'COMBO'],
    ['score', 'score', 'SCORE'],
    ['health', 'health', 'HP'],
    ['relationship', 'rel', '好感'],
  ];
  for (const [id, tone, label] of meta) {
    const val = document.getElementById(id);
    if (!val) continue;
    const chip = document.createElement('div');
    chip.className = 'hud-chip hud-chip--' + tone;
    const tag = document.createElement('i');
    tag.textContent = label;
    chip.appendChild(val);        // 移动节点：id 与 textContent 契约不变
    chip.appendChild(tag);
    layer.appendChild(chip);
  }
  stageEl.appendChild(layer);
}

/**
 * 底栏"常显键位"标记：§5.4 要求开局后按键提示淡到 25%，但 Esc（暂停）与 \（收侧栏）
 * 必须常显。这里按 <kbd> 文案判定（不依赖 DOM 顺序，index.html 调整顺序也不会错），
 * 只挂 class，视觉规则见 ui/hud.css §17。
 */
function pinFooterHints() {
  if (typeof document === 'undefined') return;
  const hints = document.querySelectorAll('.app-footer .footer__hint');
  hints.forEach((h) => {
    const keys = Array.from(h.querySelectorAll('kbd')).map((k) => (k.textContent || '').trim());
    const joined = keys.join('');
    const pinned = /esc/i.test(joined) || joined.indexOf('\\') >= 0;
    h.classList.toggle('footer__hint--pin', pinned);
  });
}

/**
 * 动态区域（审计 §4.6）：
 *   · #bubble（律析台词）→ polite live：她说话时读屏该听到；
 *   · #audit（决策日志）→ role="log"：新条目追加时可播报，且不打断当前朗读。
 * 刻意**不给** #combo/#score/#health 加 live（每帧变化会把读屏吵死），
 * 那 4 个数字在 index.html 里用 aria-hidden 隐藏，结算时由对话框播报最终成绩。
 */
function wireLiveRegions() {
  if (typeof document === 'undefined') return;
  const bubble = document.getElementById('bubble');
  if (bubble) {
    if (!bubble.getAttribute('aria-live')) bubble.setAttribute('aria-live', 'polite');
    if (!bubble.getAttribute('role')) bubble.setAttribute('role', 'status');
  }
  const audit = document.getElementById('audit');
  if (audit && !audit.getAttribute('role')) {
    audit.setAttribute('role', 'log');
    audit.setAttribute('aria-live', 'polite');
    audit.setAttribute('aria-relevant', 'additions');
    audit.setAttribute('aria-label', '律析的决策日志');
  }
}

/** 找到某条电平的轨道元素（新版 .c-meter__track，旧版 .bar，兜底用父节点） */
function meterTrackOf(fillEl) {
  if (!fillEl) return null;
  return fillEl.closest('.c-meter__track') || fillEl.parentElement;
}

/**
 * VU 表结构补齐（幂等）：
 *   轨道里补 11 格刻度 .c-meter__ticks 与指针 .vu-needle。
 * 电平条宽度仍由 #m-* 的 style.width 表达，本函数绝不写 width。
 */
function ensureMeterChrome() {
  if (typeof document === 'undefined') return;
  const needles = [];
  for (const [, fillSel] of METER_PAIRS) {
    const fill = document.querySelector(fillSel);
    const track = meterTrackOf(fill);
    if (!track) continue;

    // 无障碍（审计 §4.6 末条）：电平条本质上是 progressbar，数值由 aria-valuenow 同步。
    // 名称取同表头的 .c-meter__name（"信任 trust"），没有就用 id 兜底。
    if (fill) {
      const meterBox = fill.closest('.c-meter') || track.parentElement;
      const nameEl = meterBox ? meterBox.querySelector('.c-meter__name') : null;
      if (!fill.getAttribute('role')) {
        fill.setAttribute('role', 'progressbar');
        fill.setAttribute('aria-valuemin', '0');
        fill.setAttribute('aria-valuemax', '100');
      }
      if (!fill.getAttribute('aria-label')) {
        const label = nameEl && nameEl.textContent ? nameEl.textContent.trim() : (fill.id || '数值');
        fill.setAttribute('aria-label', label);
      }
      if (!fill.getAttribute('aria-valuenow') && fill.style.width) {
        fill.setAttribute('aria-valuenow', String(Math.round(clampPct(parseFloat(fill.style.width)))));
      }
    }

    let ticks = track.querySelector('.c-meter__ticks');
    if (!ticks) {
      ticks = document.createElement('div');
      ticks.className = 'c-meter__ticks';
      ticks.setAttribute('aria-hidden', 'true');
      track.insertBefore(ticks, track.firstChild);
    }
    if (ticks.childElementCount !== METER_TICKS) {
      ticks.innerHTML = '<i></i>'.repeat(METER_TICKS);
    }

    // 指针挂在刻度尺**内部**：既是刻度子元素（叠放关系被 V6 的"包含"豁免），
    // 又天然以刻度盒为定位基准（刻度盒 inset:0 覆盖整条轨道）。
    let needle = ticks.querySelector('.vu-needle');
    if (!needle) {
      needle = document.createElement('div');
      needle.className = 'vu-needle';
      needle.setAttribute('aria-hidden', 'true');
      ticks.appendChild(needle);
    }
    // 首帧先按当前电平摆好指针，避免它从 0 弹一下
    if (fill && fill.style.width) needle.style.left = clampPct(parseFloat(fill.style.width)) + '%';
    needles.push(needle);
  }
  return needles;
}

/**
 * 判定浮动字配色归一化：main.js 传的 text 决定 tone（不再写内联 color）。
 *   PERFECT → 琥珀白；GOOD/GUARD → 薄荷；MISS/被抢走 → 玫瑰；其余中性。
 */
function floatTone(text) {
  const t = String(text == null ? '' : text);
  if (/PERFECT/i.test(t)) return 'perfect';
  if (/GOOD|GUARD/i.test(t)) return 'good';
  if (/MISS|被抢|抢走/i.test(t)) return 'miss';
  return 'neutral';
}

export function initUI(hooks) {
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => Array.from(document.querySelectorAll(s));

  // ---------- 分页 ----------
  let activeTab = 'npc';
  function setTab(name) {
    if (!TABS.includes(name)) return;
    activeTab = name;
    // ARIA APG · Tabs 的 roving tabindex：选中项在 Tab 序列里（0），其余移出（-1）。
    // 这样"Tab 切分页"的既有语义不变，同时分页按钮不会再占 5 个 Tab 停靠点。
    $$('.tab').forEach((t) => {
      const on = t.dataset.tab === name;
      t.setAttribute('aria-selected', String(on));
      t.setAttribute('tabindex', on ? '0' : '-1');
    });
    $$('.panel-section').forEach((s) => s.classList.toggle('active', s.dataset.panel === name));
    if (name === 'account') refreshAccount();
    if (name === 'npc') refreshNpc();
    if (name === 'score') refreshScores();
  }
  /** 把焦点送到某个分页按钮（方向键导航用；不滚动页面以免把侧栏拉走） */
  function focusTab(name) {
    const t = $('.tab[data-tab="' + name + '"]');
    if (!t) return;
    try { t.focus({ preventScroll: true }); } catch (e) { try { t.focus(); } catch (e2) { /* 忽略 */ } }
  }
  $$('.tab').forEach((t) => t.addEventListener('click', () => setTab(t.dataset.tab)));
  // 初始 roving tabindex（index.html 里的 tab 没写 tabindex，这里统一补齐）
  setTab(activeTab);

  // ---------- 气泡 ----------
  const bubble = $('#bubble');
  let bubbleTimer = null;
  function say(text, keepMs = 2600) {
    if (!text) return;
    bubble.textContent = text;
    bubble.classList.add('show');
    clearTimeout(bubbleTimer);
    bubbleTimer = setTimeout(() => bubble.classList.remove('show'), keepMs);
  }

  // ---------- 干扰徽章 ----------
  function setMods(list) {
    const box = $('#mods');
    box.innerHTML = '';
    for (const m of list) {
      const el = document.createElement('div');
      el.className = 'mod' + (m.good ? ' good' : '');
      el.textContent = m.text;
      box.appendChild(el);
    }
  }

  // ---------- NPC 面板 ----------
  function refreshNpc() {
    const brain = hooks.getBrain();
    if (!brain) return;
    const s = brain.state;

    // 三块 VU 表：数值 / 电平宽度（契约：仍写 #m-* 的 width）/ 指针位置
    const live = { trust: s.trust, favor: s.favor, tension: s.tension };
    for (const [valSel, fillSel, key] of METER_PAIRS) {
      const raw = live[key];
      const valEl = $(valSel);
      const fillEl = $(fillSel);
      if (valEl) valEl.textContent = String(Math.round(raw));
      if (fillEl) {
        fillEl.style.width = raw + '%';                       // 语义不变
        fillEl.setAttribute('aria-valuenow', String(Math.round(clampPct(raw))));   // 读屏同步
        const needle = meterTrackOf(fillEl)?.querySelector('.vu-needle');
        if (needle) needle.style.left = clampPct(raw) + '%';   // 指针 ← 同一份数据
      }
    }

    // 模型计划：把"她准备做什么"摊开给玩家/评委看（时间轴结构）
    const planBox = $('#plan-state');
    if (planBox) {
      const b = brain;
      if (!b.llm) {
        planBox.innerHTML = '<div class="tl-empty">本地规则模式：未接入模型。</div>';
      } else if (b._pendingLlm) {
        planBox.innerHTML =
          '<div class="tl-item">' +
            '<span class="tl-time">思考中</span>' +
            '<span class="tl-act">律析正在思考…</span>' +
            '<span class="tl-state">模型一次往返约 20~40 秒</span>' +
          '</div>';
      } else if (b.plan && b.plan.length) {
        planBox.innerHTML = b.plan.map((p) =>
          '<div class="tl-item' + (p.done ? ' is-done' : '') + '">' +
            '<span class="tl-time">t=' + esc(p.at) + 's</span>' +
            '<span class="tl-act">' + esc(p.action) + '</span>' +
            '<span class="tl-state">' + (p.done ? '已执行' : '待执行') + '</span>' +
            (p.line ? '<span class="tl-quote">「' + esc(p.line) + '」</span>' : '') +
          '</div>'
        ).join('');
      } else {
        planBox.innerHTML = '<div class="tl-empty">还没有计划（等她开口）。</div>';
      }
    }

    // 记忆：纸带（每条一行，左侧打孔齿由 CSS 画）
    const d = brain.memoryDigest();
    const memRows = [
      { cls: 'paper-row paper-row--num', text: `交手 ${d.sessions} 局 · 近 5 局均准确率 ${d.recentAvgAcc}%` },
      { cls: 'paper-row ' + (d.failStreak > 0 ? 'paper-row--bad' : 'paper-row--mute'),
        text: d.failStreak > 0 ? `连续失败 ${d.failStreak} 局` : '近期没连着崩过' },
      { cls: 'paper-row', text: `印象：${d.weakest}` },
      { cls: 'paper-row paper-row--num', text: `长按断 ${d.holdBreak} 次 · 滑动方向错 ${d.slideWrong} 次` },
      { cls: 'paper-row', text: `隐藏曲${d.hiddenUnlocked ? '已借出' : '锁着'} · 徽章${d.gemGiven ? '已交付' : '在她手里'}` },
    ];
    const memBox = $('#memory');
    if (memBox) {
      memBox.innerHTML = memRows
        .map((r) => `<div class="${r.cls}">${esc(r.text)}</div>`)
        .join('');
    }

    renderAudit(brain);
  }

  function renderAudit(brain) {
    const box = $('#audit');
    const rows = brain.audit.slice(-14).reverse();
    if (!rows.length) {
      box.innerHTML = '<div class="row why">还没有决策记录。开一局，她会开始动手。</div>';
      return;
    }
    box.innerHTML = rows.map((e) => {
      // ★ 每行保留 .row：qa/e2e3d.mjs 用 document.querySelectorAll('#audit .row') 计数
      const flag = e.allowed ? '<span class="ok">✔ 放行</span>' : '<span class="no">✘ 拦截</span>';
      const src = e.source === 'llm' ? 'LLM' : e.source === 'player-request' ? '你的请求' : e.source === 'player-protest' ? '你的抗议' : e.source === 'session-end' ? '结算' : '本地规则';
      const t = e.songTime != null ? ` ${e.songTime}s` : '';
      return `<div class="row">
        <div>${flag} · ${esc(e.label)}${t} <span class="why">[${src}]</span></div>
        <div class="why">${esc(e.reason || '')}</div>
        ${e.line ? `<div class="line">「${esc(e.line)}」</div>` : ''}
      </div>`;
    }).join('');
  }

  // ---------- 成绩 ----------
  function refreshScores() {
    const list = hooks.getScores();
    const box = $('#score-list');
    if (!list.length) { box.innerHTML = '还没有记录。'; return; }
    box.innerHTML = list.slice().reverse().map((s) => {
      const grade = s.clear ? (s.acc >= 95 ? 'S' : s.acc >= 85 ? 'A' : s.acc >= 70 ? 'B' : 'C') : 'FAIL';
      return `<div class="score-item">
        <span>${grade} · ${s.acc}% · 连击 ${s.maxCombo}</span>
        <span class="hint">${new Date(s.ts).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}</span>
      </div>`;
    }).join('');
  }

  // ---------- 账号 ----------
  function refreshAccount() {
    const u = Auth.currentUser();
    const guest = Auth.isGuest();
    const chip = $('#account-chip');
    const state = $('#acc-state');
    const ns = $('#acc-ns');
    if (u) {
      chip.textContent = (guest ? '游客 · ' : '') + u;
      chip.classList.add('on');
      state.textContent = guest ? '游客（不存档）' : '已登录';
      ns.textContent = guest ? '不写入' : 'bn_u_' + u + '_*';
    } else {
      chip.textContent = '未登录';
      chip.classList.remove('on');
      state.textContent = '未登录';
      ns.textContent = '—';
    }
  }

  function accMsg(text, ok) {
    const el = $('#acc-msg');
    el.textContent = text;
    // 同时挂 .c-msg 与旧的 .msg（两条 CSS 都认，外部选择器不受影响）
    el.className = 'c-msg msg ' + (ok ? 'ok' : 'err');
  }

  $('#btn-register').onclick = async () => {
    const r = await Auth.register($('#acc-user').value, $('#acc-pass').value);
    if (r.ok) { accMsg('注册成功，已登录为 ' + r.name, true); afterAuth(); }
    else accMsg(r.error, false);
  };
  $('#btn-login').onclick = async () => {
    const r = await Auth.login($('#acc-user').value, $('#acc-pass').value);
    if (r.ok) { accMsg('欢迎回来，' + r.name, true); afterAuth(); }
    else accMsg(r.error, false);
  };
  $('#btn-guest').onclick = () => { Auth.enterGuest(); accMsg('以游客身份进入（不写存档）', true); afterAuth(); };
  $('#btn-logout').onclick = () => { Auth.logout(); accMsg('已退出', true); afterAuth(); };
  $('#btn-wipe').onclick = () => {
    if (!Auth.currentUser()) { accMsg('先登录再清空', false); return; }
    Auth.wipeCurrentUserData();
    accMsg('本账号数据已清空（她的记忆也没了）', true);
    afterAuth();
  };

  function afterAuth() {
    refreshAccount();
    hooks.onAccountChange();
  }

  // ---------- 设置：LLM ----------
  async function detectLlm() {
    const box = $('#llm-status');
    const cfg = getAiConfig();
    $('#llm-endpoint').value = cfg.endpoint || '';
    $('#llm-model').value = cfg.model || '';
    try {
      let r = await fetch(serviceEndpoint('/llm/routes', cfg.endpoint), { cache: 'no-store' });
      if (!r.ok) r = await fetch(serviceEndpoint('/health', cfg.endpoint), { cache: 'no-store' });
      if (!r.ok) throw new Error('no health');
      const j = await r.json();
      const hasKey = j.hasKey ?? j.has_key ?? (Array.isArray(j.providers) && j.providers.some(p => p.has_key || p.hasKey));
      const model = j.default_model || j.model || '';
      box.textContent = hasKey
        ? `AI 后端已就绪${model ? ' · 模型 ' + model : ''} · Key 由服务端持有`
        : 'AI 后端已连接，但未检测到已配置的 Key；请求失败时使用本地规则';
    } catch (e) {
      box.textContent = '未检测到 AI 后端；请求失败时使用本地规则。';
    }
  }

  $('#llm-save').onclick = () => {
    const endpoint = $('#llm-endpoint').value.trim();
    const model = $('#llm-model').value.trim();
    const el = $('#llm-msg');
    try {
      hooks.setLlm({ endpoint, model });
      el.textContent = '已保存；留空时使用同源 AI 后端';
      el.className = 'msg ok';
      detectLlm();
    } catch (e) {
      el.textContent = e.message || '配置保存失败';
      el.className = 'msg err';
    }
  };

  // ---------- 渲染模式 ----------
  $('#render-mode').onchange = (e) => hooks.setRenderMode(e.target.value);

  // 音符造型
  const nsSel = $('#note-style');
  if (nsSel) {
    nsSel.value = localStorage.getItem('bn_note_style') || 'music';
    nsSel.onchange = (e) => hooks.setNoteStyle && hooks.setNoteStyle(e.target.value);
  }

  // BGM 音量
  const vol = $('#bgm-vol');
  if (vol) {
    const v0 = Math.round(parseFloat(localStorage.getItem('bn_bgm_vol') || '0.35') * 100);
    vol.value = v0;
    $('#bgm-vol-val').textContent = 'BGM 音量 ' + v0 + '%（菜单/教学时播放，开局自动静音）';
    vol.oninput = (e) => {
      const v = Number(e.target.value);
      $('#bgm-vol-val').textContent = 'BGM 音量 ' + v + '%（菜单/教学时播放，开局自动静音）';
      if (hooks.setBgmVolume) hooks.setBgmVolume(v / 100);
    };
  }

  // 重玩教学
  const tutBtn = $('#btn-tutorial');
  if (tutBtn) tutBtn.onclick = () => hooks.replayTutorial && hooks.replayTutorial();

  // ---------- 全局键位 ----------
  const typing = (el) => el && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName);
  // 注意：panelCollapsed 必须在 keydown 监听器之前声明 ——
  // 监听器里会读它，若声明在后面就是 TDZ（本项目踩过两次，错误还会被事件机制静默吞掉）。
  let panelCollapsed = false;

  document.addEventListener('keydown', (e) => {
    if (typing(e.target)) return;
    // ⚠ 冒险模式优先（真实玩家 bug，2026-11-17 修）：
    //   事件链事实：document 是 window 的子节点，**冒泡阶段 document 先于 window** ——
    //   所以这里（document）必然抢在 index.js 的 onKey（window）之前，把 1~5 抢去 setTab 并 return。
    //   玩家在对话里按 1/2/3 → 实际切了"冒险模式下根本看不见"的侧栏分页 → 表现为选项键完全没反应。
    //   更坑的是：这轮 bug 被"__adv.move('3') 诊断口直调"的测试藏了整整一轮（诊断口绕过整条事件链）。
    //   修法：冒险模式激活时，只放行"游戏自己要用的键"，其余（\ 收侧栏）保留。
    //   判据用 state().disposed（index.js dispose 时会 delete window.__adv，但保险起见两个都判）。
    let inAdventure = false;
    try {
      const adv = window.__adv;
      inAdventure = !!adv && (!adv.state || !adv.state().disposed);
    } catch (err) { inAdventure = !!window.__adv; }
    if (inAdventure) {
      const k0 = e.key;
      // 游戏键（对话选项 1~5 / 分页 Tab / 跳跃空格）一律不抢，交给 index.js 的 onKey；
      // 反斜杠（收/展侧栏）保留，其它（Esc/R/X/H/G）在冒险模式里也不该触发主菜单行为。
      if (!(k0 === '\\' || k0 === '|')) return;
    }
    if (e.defaultPrevented) return;
    const k = e.key;

    if (k === 'Tab') {
      // ① 模态（暂停/结算）打开时**优先让行**：焦点遍历与焦点陷阱必须交给浏览器/模态自己，
      //    否则键盘用户在暂停页/结算页里按 Tab 完全没反应（docs/UI_无障碍审计.md §4.5 问题一）。
      //    判据：`#overlay` 可见（main.js 用 display:flex|none 控制）+ 内含 [role="dialog"]
      //    （ui/shell.js 的 #ui-modal 就挂在 #overlay > .overlay-card 里）或本身有 #ui-modal。
      //    这里不 preventDefault、不切分页，直接 return。
      const ovBox = document.getElementById('overlay');
      const modalEl = document.getElementById('ui-modal');
      const modalOpen = !!(
        (ovBox && getComputedStyle(ovBox).display !== 'none' &&
          (ovBox.querySelector('[role="dialog"]') || modalEl)) ||
        (modalEl && getComputedStyle(modalEl).display !== 'none')
      );
      if (modalOpen) return;

      // ② Tab 默认仍是"切分页"（既有设计，多个 QA 脚本依赖它）。
      //    但焦点落在调音台里的**表单控件**上时让行：不 preventDefault、不切分页，
      //    交给浏览器做原生焦点遍历 —— 否则键盘用户进了输入框就再也出不去。
      //    注意：这里刻意只认 input/select/textarea，不认 button——
      //    qa/panel_toggle_qa.mjs（真鼠标点 #panel-toggle 后按 Tab）与
      //    qa/input_route_qa.mjs（点 #btn-adventure 后回主菜单按 Tab）
      //    都依赖"焦点在按钮上时 Tab 仍然切分页"。
      const ae = document.activeElement;
      const panelBox = $('#panel');
      if (ae && panelBox && panelBox.contains(ae) &&
          ae.matches('input, select, textarea') && !ae.disabled) {
        return;                     // 放行给浏览器
      }
      e.preventDefault();
      // 用户实测反馈：「隐藏栏隐藏后打不开，tab 键没用」。
      // 收起状态下 Tab 的本意是"让面板回来"，所以先展开、再谈切分页；
      // 展开状态下保持旧行为（切分页）。
      if (panelCollapsed) { setPanelCollapsed(false); return; }
      const i = TABS.indexOf(activeTab);
      const next = (i + (e.shiftKey ? TABS.length - 1 : 1)) % TABS.length;
      setTab(TABS[next]);
      return;
    }

    // ARIA APG · Tabs 模式的方向键导航（第 8 项的补完，见审计 §4.5 问题二）。
    // ★ 双重保险，绝不抢玩法的方向键（←→↑↓ 是滑动音符键，被抢走就是灾难性回归）：
    //   ① 只在焦点真的落在分页按钮上时才接管（closest('.tabs .tab')）；
    //   ② 对局中（__bn.snapshot().playing）一律不接管 —— 哪怕焦点恰好停在 tab 上。
    if (k === 'ArrowRight' || k === 'ArrowDown' || k === 'ArrowLeft' || k === 'ArrowUp' || k === 'Home' || k === 'End') {
      const cur = document.activeElement;
      const tabBtn = cur && cur.closest ? cur.closest('.tabs .tab') : null;
      // ui.js 的 hooks 里没有 playing（main.js 没有暴露），所以走 §3.3 的诊断口。
      // 任何异常都按"未对局"处理，保证最坏情况下也不会把方向键吞掉：
      // 判断不出来时宁可不接管（tablist 导航只是加分项，漏音符是事故）。
      let inRun = false;
      try { inRun = !!(window.__bn && window.__bn.snapshot && window.__bn.snapshot().playing); } catch (e) { inRun = false; }
      if (tabBtn && !inRun) {
        e.preventDefault();
        const i = TABS.indexOf(tabBtn.dataset.tab);
        let next = i < 0 ? 0 : i;
        if (k === 'ArrowRight' || k === 'ArrowDown') next = (i + 1) % TABS.length;
        else if (k === 'ArrowLeft' || k === 'ArrowUp') next = (i + TABS.length - 1) % TABS.length;
        else if (k === 'Home') next = 0;
        else next = TABS.length - 1;
        setTab(TABS[next]);
        focusTab(TABS[next]);
        return;
      }
    }
    if (/^[1-5]$/.test(k)) {
      // 面板收起时数字键也先展开，否则"切了但看不见"
      if (panelCollapsed) setPanelCollapsed(false);
      setTab(TABS[+k - 1]);
      return;
    }

    if (k === ' ' || k === 'Spacebar') { e.preventDefault(); hooks.startGame(); return; }
    // 反斜杠：收起/展开右侧栏（Tab 已被分页占用）
    if (k === '\\' || k === '|') { e.preventDefault(); togglePanel(); return; }
    if (k === 'Escape') { hooks.togglePause(); return; }
    if (k === 'r' || k === 'R') { hooks.startGame(); return; }
    if (k === 'x' || k === 'X') { hooks.protest(); return; }
    if (k === 'h' || k === 'H') { hooks.requestChart(); return; }
    if (k === 'g' || k === 'G') { hooks.requestGem(); return; }
  });

  // ---------- 侧栏收缩 ----------
  const appEl = $('#app');
  const panelEl = $('#panel');
  const panelToggle = $('#panel-toggle');
  function setPanelCollapsed(v) {
    panelCollapsed = !!v;
    if (panelEl) panelEl.classList.toggle('collapsed', panelCollapsed);
    if (appEl) appEl.classList.toggle('panel-collapsed', panelCollapsed);
    if (panelToggle) panelToggle.textContent = panelCollapsed ? '◂' : '▸';
    try { localStorage.setItem('bn_panel_collapsed', panelCollapsed ? '1' : '0'); } catch (e) { /* 忽略 */ }
    // 舞台尺寸变了，触发一次 resize
    if (typeof hooks.onResize === 'function') hooks.onResize();
  }
  function togglePanel() { setPanelCollapsed(!panelCollapsed); }
  if (panelToggle) panelToggle.addEventListener('click', togglePanel);
  // 启动时恢复上次状态
  try {
    if (localStorage.getItem('bn_panel_collapsed') === '1') setPanelCollapsed(true);
  } catch (e) { /* 忽略 */ }

  // 对话表情头像：自动接线（dialogue.js 属 C 域，本文件只在本域内实现）
  wireDialogueFaces();

  // 新版 UI 结构补齐（幂等）：顶部 HUD 浮层兜底 + 三块 VU 表的刻度与指针 + 底栏常显键位
  mountHud();
  ensureMeterChrome();
  pinFooterHints();
  wireLiveRegions();

  // ---------- 对外 ----------
  return {
    say,
    setMods,
    refreshNpc,
    refreshScores,
    refreshAccount,
    detectLlm,
    setTab,
    togglePanel,
    setPanelCollapsed,
    isPanelCollapsed: () => panelCollapsed,
    getActiveTab: () => activeTab,
    requestMsg(text, ok) {
      const el = $('#npc-request-msg');
      el.textContent = text;
      el.className = 'c-msg msg ' + (ok ? 'ok' : 'err');
    },
  };
}

/**
 * 判定文字层（dpr 感知，避免模糊）
 * @param {HTMLElement} el 容器
 * @param {(text:string)=>string} [imageFor] 可选：给定判定文本返回素材 URL；返回空串则纯文字。
 *        依赖注入而非直接 import ui2_assets，保持 ui.js 与素材层的解耦（签名向后兼容）。
 */
export function makeFloatLayer(el, imageFor) {
  let items = [];
  return {
    /**
     * spawn(text, color, x, y)
     * ★ color 参数保留（签名兼容），但**不再写内联 style.color**：
     *   配色改由 class 驱动（.float--perfect / --good / --miss / --neutral），
     *   保证颜色只来自 ui/tokens.css，且不被内联样式压过。
     * ★ 素材接入：若 imageFor(text) 给出 URL，用图片做视觉、文本保留但透明
     *   （QA/可访问性仍读得到 textContent），缺图则退回原纯文字。
     */
    spawn(text, color, x, y) {
      const node = document.createElement('div');
      node.className = 'float float--' + floatTone(text);
      node.textContent = text;
      const url = typeof imageFor === 'function' ? imageFor(text) : '';
      if (url) {
        node.classList.add('float--skinned');
        node.style.backgroundImage = 'url("' + url + '")';
      }
      node.style.left = x + 'px';
      node.style.top = y + 'px';
      node.style.opacity = '1';
      el.appendChild(node);
      items.push({ node, born: performance.now(), x, y });
    },
    tick() {
      const now = performance.now();
      items = items.filter((it) => {
        const age = (now - it.born) / 620;
        if (age >= 1) { it.node.remove(); return false; }
        it.node.style.opacity = String(1 - age);
        it.node.style.top = it.y - age * 30 + 'px';
        return true;
      });
    },
    clear() { items.forEach((i) => i.node.remove()); items = []; },
  };
}
