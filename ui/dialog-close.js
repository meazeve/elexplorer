/**
 * ============================================================
 * 对话框统一关闭按钮（dialog-close.js）
 * ============================================================
 * 需求：所有对话框右上角都要有一个「×」，方便玩家主动关闭。
 *
 * 设计原则（为什么这样做）：
 *   - 项目里的对话框大多是 JS 动态创建的（探索指引 #adv-guide、四岛门控
 *     #islands-main-gate、NPC 对话 #adv-dialogue、通用模态 #overlay 等），
 *     逐个改源文件既易漏又易和别的智能体撞车。这里用「配置表 + 观察 DOM」统一注入，
 *     只新增本文件 + index.html 一行引入 + 一段 CSS，改动集中、可整体回退。
 *   - 每个「×」调用的是该对话框【已有的真实关闭逻辑】，而不是粗暴 display:none：
 *     · 暂停/结算 #overlay → window.__ui.hideOverlay()（语义=回到游戏，已由 shell 定义）
 *     · 探索指引 → 派发 click（该层已监听 click=closeGuide，含延迟加载收尾）
 *     · 四岛通行条件 → 派发自定义 dialogclose 事件，由 islands_integration 处理隐藏
 *     · NPC 对话 → 派发 Escape 键让既有对话流程正常收尾（close('external')）
 *   - 按钮带 data-dialog-close 标记 + 幂等：同一对话框只注入一次，重复扫描不叠加。
 *   - 这是一层「纯增强」：即便本模块加载失败，原对话框照常工作（点击/按键/Esc 都能关）。
 */

const CLOSE_GLYPH = '×';

// 每个对话框：how 决定 × 点了之后怎么关。card 是「× 相对定位的容器」。
const TARGETS = [
  {
    id: 'overlay',
    host: '#overlay',
    card: '.overlay-card',
    label: '关闭',
    close() {
      // 暂停/结算层：走 shell 的 hideOverlay，语义是回到游戏（不是跳过结算数据）
      try { window.__ui && window.__ui.hideOverlay && window.__ui.hideOverlay(); } catch (e) {}
    },
  },
  {
    id: 'adv-guide',
    host: '#adv-guide',
    card: '.adv-guide__card',
    label: '关闭指引',
    close(node) {
      // 指引层已监听 click=closeGuide（含延迟加载 flush），直接派发到卡片即可
      const guide = node.closest('#adv-guide') || node;
      guide.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    },
  },
  // 四岛通行条件 #islands-main-gate 的 × 由其自身在 renderGate 里内嵌
  // （面板每 400ms 用 innerHTML 重写，通用注入会被冲掉），此处不再重复注入。
  {
    id: 'adv-dialogue',
    host: '#adv-dialogue',
    card: '.adv-dlg-card, .adv-dlg__card, #adv-dialogue',
    label: '关闭对话',
    close() {
      // 对话层监听 Escape（详见 dialogue.js 的 onKey），派发合成 Esc 走正常收尾
      try {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      } catch (e) {}
    },
  },
  {
    id: 'ui-modal',
    host: '#ui-modal',
    card: '#ui-modal .c-panel, #ui-modal',
    label: '关闭',
    close(node) {
      const host = node.closest('#ui-modal');
      if (!host) return;
      host.dispatchEvent(new CustomEvent('dialogclose', { bubbles: true, detail: { id: 'ui-modal' } }));
      host.style.setProperty('display', 'none', 'important');
    },
  },
  // 下面几个用「点面板内已有的原生关闭按钮」实现，保证走各自的真实收尾逻辑，
  // 不复制状态机。btn 是相对 card 的选择器。
  {
    id: 'boss-result', host: '.boss-result', card: '.boss-result',
    label: '关闭结算', btn: '#boss-continue',
  },
  {
    id: 'rh-result', host: '.rh-result', card: '.rh-result',
    label: '关闭结算', btn: '#rh-leave',
  },
  {
    id: 'adv-ending', host: '#adv-ending', card: '.adv-ending',
    label: '关闭结局', btn: '#adv-ending-close',
  },
  // #ui-select 自由选曲是全屏主流程页（非弹窗）且自带「‹ 返回」，不加 ×
  {
    id: 'adv-inventory', host: '#adv-inventory', card: '#adv-inventory',
    label: '关闭背包',
    close() {
      // 背包没有关闭按钮，走 window.__adv.inv(false)（index.js 暴露的正规入口）
      try { window.__adv && window.__adv.inv && window.__adv.inv(false); } catch (e) {}
    },
  },
];

const injected = new WeakSet();

function injectFor(cfg, host) {
  if (!host || injected.has(host)) return;
  const card = host.querySelector(cfg.card) || host;
  if (!card) return;
  // 卡片需要可定位，否则 × 会飘到别处；只在没定位时补 relative
  const pos = getComputedStyle(card).position;
  if (pos === 'static') card.style.position = 'relative';
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'dlg-close';
  btn.setAttribute('aria-label', cfg.label);
  btn.title = cfg.label;
  btn.textContent = CLOSE_GLYPH;
  btn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    try {
      if (cfg.btn) {
        // 走面板内已有的原生关闭按钮（真实收尾逻辑）
        const native = card.querySelector(cfg.btn) || host.querySelector(cfg.btn);
        if (native) { native.click(); return; }
      }
      if (typeof cfg.close === 'function') cfg.close(host);
    } catch (err) { /* 关闭逻辑异常不影响其它 UI */ }
  });
  card.appendChild(btn);
  injected.add(host);
}

function scan() {
  for (const cfg of TARGETS) {
    const host = document.querySelector(cfg.host);
    if (!host) continue;
    // 只对「可见」的对话框补 ×（隐藏的等它显示时再补，避免给死节点加按钮）
    const hidden = host.hidden || host.style.display === 'none' || getComputedStyle(host).display === 'none';
    if (hidden) continue;
    injectFor(cfg, host);
  }
}

let observer = null;
let timer = null;

export function installDialogClose() {
  if (typeof document === 'undefined') return;
  scan();
  // 动态创建的对话框：DOM 变化时补扫
  if (typeof MutationObserver !== 'undefined' && !observer) {
    observer = new MutationObserver(() => scan());
    observer.observe(document.body, { childList: true, subtree: true });
  }
  // 兜底轮询：覆盖「同一节点从 display:none 变可见」这种不触发 childList 的情况
  if (!timer) timer = setInterval(scan, 600);
}

if (typeof window !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', installDialogClose, { once: true });
  } else {
    installDialogClose();
  }
}

export default installDialogClose;
