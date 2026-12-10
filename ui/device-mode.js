const select = document.getElementById('device-mode');
const hint = document.getElementById('device-mode-hint');
const coarse = matchMedia('(any-pointer: coarse)');
const noHover = matchMedia('(hover: none)');
const narrow = matchMedia('(max-width: 768px)');
const storageKey = 'elexplorer_device_mode';
let preference = 'auto';

try {
  const saved = localStorage.getItem(storageKey);
  if (['auto', 'desktop', 'mobile'].includes(saved)) preference = saved;
} catch (_) { /* 存储不可用时仅保留当前会话的选择。 */ }

function update() {
  const detected = coarse.matches || (narrow.matches && noHover.matches) ? 'mobile' : 'desktop';
  const mode = preference === 'auto' ? detected : preference;
  document.body.dataset.deviceMode = mode;
  select.value = preference;
  const label = mode === 'mobile' ? '手机端' : '电脑端';
  hint.textContent = `${preference === 'auto' ? '自动识别为' : '当前为'}${label} · ${mode === 'mobile' ? '普通音符：音头到判定线时点按。长音：音头到线时按住，音尾到线时松手。方向音符：从音符所在轨道沿箭头滑动或快速短划，两种都要在音头到线时松手。打歌仅支持单指，不能同时按多个轨道。暂停请点屏幕上的暂停按钮。探索模式仍用键盘和鼠标操作。' : '打歌使用 D/F/J/K 和方向键，Esc 暂停。'}`;
  const tutorialButton = document.getElementById('btn-tutorial');
  if (tutorialButton) tutorialButton.textContent = mode === 'mobile' ? '手机触控教程 · 重玩第一关' : '重玩第一关 · 新手教程';
  const pauseButton = document.getElementById('btn-pause');
  if (pauseButton) {
    const label = mode === 'mobile' ? '暂停' : '暂停（Esc）';
    pauseButton.setAttribute('aria-label', label);
    pauseButton.title = label;
  }
}

select.addEventListener('change', () => {
  preference = select.value;
  try { localStorage.setItem(storageKey, preference); } catch (_) { /* 存储不可用时仍可切换。 */ }
  update();
});
for (const query of [coarse, noHover, narrow]) {
  query.addEventListener('change', update);
}
update();
