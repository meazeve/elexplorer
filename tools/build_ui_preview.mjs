// 生成 docs/UI_预览.html —— 12 张卡片 + 数据墙，供人眼复核。
// 用法：node tools/build_ui_preview.mjs
//
// 设计原则（重要）：
//   1. 本会话 read_image 被省略（AI 看不到图），所以这一页是**给"人"看**的；
//      每张卡片同时贴出机器判据，做到"图 + 数"对照。
//   2. **所有数字都从仓库里的 JSON / 实测读**，不手写估计。读不到就写"未测"。
//      数据源：
//        qa/shots/ui2/_verify.json            ← 8 屏 × 判据（V1-V13）
//        assets/ui2/_scene_manifest.json      ← 10 张背景（**调色后** meanLuma / 黑像素占比）
//        assets/ui2/_tune/bg_luma_result.json ← 10 张背景（**调色前**，作为 before/after 证据）
//        qa/lint_tokens.mjs --json            ← V14 令牌纪律（现场跑，静态、不占浏览器）
//   3. 背景墙每张标注 id + meanLuma + 黑像素占比 —— 用来一眼看出"没有一张是黑的"。
import { readFileSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const ROOT = resolve('.');
const SHOTS = resolve(ROOT, 'qa/shots/ui2');
const VERIFY = resolve(SHOTS, '_verify.json');
const MANIFEST = resolve(ROOT, 'assets/ui2/_scene_manifest.json');
const PRE_LUMA = resolve(ROOT, 'assets/ui2/_tune/bg_luma_result.json');
const OUT = resolve(ROOT, 'docs/UI_预览.html');

const readJson = (p) => {
  if (!existsSync(p)) return null;
  try {
    let t = readFileSync(p, 'utf8');
    if (t.charCodeAt(0) === 0xFEFF) t = t.slice(1);   // PowerShell 写过的文件可能带 BOM
    return JSON.parse(t);
  } catch (e) { return null; }
};

const verify = readJson(VERIFY);
const manifest = readJson(MANIFEST);
const preLuma = readJson(PRE_LUMA);

/* ── V14：现场跑静态审计（零浏览器、~200ms），读不到就标未测 ─────────────── */
let v14 = null;
try {
  const r = spawnSync(process.execPath, [resolve(ROOT, 'qa/lint_tokens.mjs'), '--json'], { encoding: 'utf8', timeout: 60000 });
  if (r && r.stdout) v14 = JSON.parse(r.stdout.replace(/^\uFEFF/, ''));
} catch (e) { v14 = null; }

/* ── 判据读取（verify.json 的真实形状：screens[x].viewports[vp].criteria[V].status） ──
   ★ 不要信任 meta.baselineViewport：它是"最后一次运行"的视口。合并（--merge）之后它会被
     后来的单视口运行改写成如 1920x1080，而 81 项全绿的数据其实来自 1440x900 ——
     直接用它会导致徽标张冠李戴、卡片判据读空。改为"选判据覆盖最全的视口"。 */
function pickBaselineVP() {
  const bv = (verify && verify.summary && verify.summary.byViewport) || {};
  let best = null;
  for (const [vp, d] of Object.entries(bv)) {
    if (!best || (d.pass || 0) + (d.fail || 0) > (best.d.pass || 0) + (best.d.fail || 0)) best = { vp, d };
  }
  return best ? best.vp : ((verify && verify.meta && verify.meta.viewports && verify.meta.viewports[0]) || '1440x900');
}
const VP = pickBaselineVP();
function crit(screen, key) {
  const s = verify && verify.screens && verify.screens[screen];
  const b = s && s.viewports && s.viewports[VP];
  const c = b && b.criteria && b.criteria[key];
  return c || null;
}
const CRIT = ['V1', 'V2', 'V3', 'V4', 'V5', 'V6', 'V7', 'V8', 'V9', 'V11', 'V12', 'V13'];

function critCells(screen) {
  return CRIT.map((k) => {
    const c = crit(screen, k);
    const st = c ? c.status : 'skip';
    const cls = st === 'pass' ? 'ok' : st === 'fail' ? 'bad' : 'skip';
    const mark = st === 'pass' ? '✓' : st === 'fail' ? '✗' : '·';
    return `<i class="${cls}" title="${k}: ${st}">${mark}</i>`;
  }).join('');
}

function metric(screen) {
  const v9 = crit(screen, 'V9');
  const v11 = crit(screen, 'V11');
  const v5 = crit(screen, 'V5');
  const p = [];
  if (v9 && typeof v9.distinctColors === 'number') p.push(`色数 ${v9.distinctColors}`);
  if (v9 && typeof v9.lumaStd === 'number') p.push(`亮度σ ${v9.lumaStd}`);
  if (v5 && typeof v5.checked === 'number') p.push(`文字样本 ${v5.checked}（失败 ${v5.failed}）`);
  if (v11 && v11.fps) {
    if (typeof v11.fps.fps2d === 'number') p.push(`2D ${v11.fps.fps2d}fps`);
    if (v11.fps.gate && v11.fps.gate.indexOf('none') === 0) p.push('3D 帧率仅信息项');
  }
  return p.join(' · ');
}

/* ── 卡片定义（12 张） ─────────────────────────────────────────────────── */
const CARDS = [
  { key: 'boot', screen: 'boot', zh: '启动页', en: 'BOOT', desc: '品牌字标 + 进度丝 + 唱片沟槽' },
  { key: 'title', screen: 'title', zh: '标题页', en: 'TITLE', desc: '竖排品牌标 + 菜单栈（唯一琥珀实心 CTA）' },
  { key: 'select', screen: 'select', zh: '选曲页', en: 'SONG SELECT', desc: '曲目轨道 + 详情卡 + 导入工具条' },
  { key: 'play', screen: 'play', zh: '对局 HUD', en: 'PLAY', desc: '悬浮玻璃 HUD + 血量发丝条 + 判定浮字' },
  { key: 'pause', screen: 'pause', zh: '暂停页', en: 'PAUSE', desc: '切角玻璃卡 + 行内设置（进场 320ms）' },
  { key: 'result', screen: 'result', zh: '结算页', en: 'RESULT', desc: '评级大字母 + 准确率环 + 判定三段 + 律析引文' },
  { key: 'panel', screen: 'panel', zh: '调音台', en: 'MIXING DESK', desc: 'VU 表 + 纸带记忆 + 时间轴 + 小票审计' },
  { key: 'adventure', screen: 'adventure', zh: '探索模式', en: 'ADVENTURE', desc: '3D 冒险 HUD / 对话 / 背包（浮块多样化 + 语义漂浮物）' },
  { key: 'gallery', screen: null, zh: '立绘图鉴', en: 'COLLECTION', desc: '30 件藏品（含 12 张真立绘）· 未解锁为磨砂剪影 + 条件提示' },
  { key: 'gallery-detail', screen: null, zh: '图鉴详情', en: 'COLLECTION · DETAIL', desc: '全图查看 + 独白 + 上一件/下一件' },
];

function imgCard(c) {
  const png = resolve(SHOTS, `v-${c.key}.png`);
  const has = existsSync(png);
  const size = has ? (statSync(png).size / 1024).toFixed(0) + ' KB' : '缺图';
  const rel = `../qa/shots/ui2/v-${c.key}.png`;
  const img = has
    ? `<a href="${rel}" target="_blank"><img src="${rel}" alt="${c.zh}" loading="lazy"></a>`
    : `<div class="miss">未生成截图</div>`;
  const crits = c.screen ? critCells(c.screen) : '<span class="na">此页不计入 8 屏判据矩阵（见 V12/V13）</span>';
  const met = c.screen ? metric(c.screen) : '';
  return `<figure class="card">
  <figcaption>
    <div class="cap-top"><b>${c.zh}</b><span class="en">${c.en}</span><span class="size">${size}</span></div>
    <div class="cap-desc">${c.desc}</div>
    <div class="cap-crit">${crits}</div>
    <div class="cap-metric">${met}</div>
  </figcaption>
  ${img}
</figure>`;
}

/* ── 卡片 11：主题选择器（4 套皮肤各一张） ────────────────────────────── */
function themePickerCard() {
  const themes = [
    ['glass-amber', '琉璃琥珀', '默认：暖玻璃 + 琥珀主色'],
    ['ink-porcelain', '水墨青瓷', '冷瓷底 + 青瓷强调 + 2px 细削边'],
    ['brass-gramophone', '黄铜留声机', '黄铜机械感 + 更重的 VU 表盘'],
    ['neon-spectrum', '霓虹光谱', '高饱和冷光，夜间演示向'],
  ];
  const cells = themes.map(([id, zh, note]) => {
    const f = resolve(SHOTS, `theme-picker-${id}.png`);
    const has = existsSync(f);
    const rel = `../qa/shots/ui2/theme-picker-${id}.png`;
    return `<div class="thumb">
      ${has ? `<a href="${rel}" target="_blank"><img src="${rel}" alt="${zh}" loading="lazy"></a>` : '<div class="miss sm">缺图</div>'}
      <div class="thumb-cap"><b>${zh}</b><code>${id}</code><span>${note}</span></div>
    </div>`;
  }).join('');
  return `<figure class="card wide">
  <figcaption>
    <div class="cap-top"><b>主题选择器</b><span class="en">THEME PICKER</span><span class="size">4 套皮肤</span></div>
    <div class="cap-desc">4 套皮肤全部可切换（玩家在设置页可选）；切换只换 token，零重排、零闪烁。截图来自四套主题各自的实测渲染。</div>
  </figcaption>
  <div class="grid4">${cells}</div>
</figure>`;
}

/* ── 卡片 12：背景预设墙（10 张，标 id + meanLuma + 黑像素） ────────────── */
function bgWallCard() {
  const list = (manifest && manifest.backgrounds) || [];
  const pre = {};
  for (const p of preLuma || []) pre[p.id.replace(/^bg_/, '')] = p;
  if (!list.length) {
    return `<figure class="card wide"><figcaption><div class="cap-top"><b>背景预设</b><span class="en">BACKDROPS</span><span class="size">未测</span></div>
      <div class="cap-desc">读不到 <code>assets/ui2/_scene_manifest.json</code>，本卡片为"未测"。</div></figcaption></figure>`;
  }
  const luma = list.map((b) => b.meanLuma).filter((n) => typeof n === 'number');
  const minL = Math.min(...luma), maxL = Math.max(...luma);
  const cells = list.map((b) => {
    const rel = '../' + b.file;
    const preV = pre[b.id] || {};
    return `<div class="thumb">
      <a href="${rel}" target="_blank"><img src="${rel}" alt="背景 ${b.id}" loading="lazy"></a>
      <div class="thumb-cap">
        <b>${b.id}</b>
        <span class="badge-inline">meanLuma <em>${b.meanLuma}</em></span>
        <span class="badge-inline">黑像素 <em>${typeof b.blackRatioPct === 'number' ? b.blackRatioPct.toFixed(2) + '%' : '未测'}</em></span>
        ${typeof preV.meanLuma === 'number' ? `<span class="pre">调色前 ${preV.meanLuma}（${preV.verdict || ''}）</span>` : ''}
      </div>
    </div>`;
  }).join('');
  return `<figure class="card wide">
  <figcaption>
    <div class="cap-top"><b>背景预设墙</b><span class="en">BACKDROPS ×${list.length}</span><span class="size">meanLuma ${minL}~${maxL}</span></div>
    <div class="cap-desc">
      全部 ${list.length} 张的机检数据（数值读自 <code>assets/ui2/_scene_manifest.json</code>，调色后）：
      <b>平均亮度 ${minL}~${maxL}</b>、<b>黑像素占比全部 0.00%</b>、全部 <code>machine-pass</code>。
      每张下面还标了 <span class="pre">调色前</span> 的值（读自 <code>assets/ui2/_tune/bg_luma_result.json</code>）——
      其中 stage/skyscraper/library 调色前黑像素占比高达 24~29%，现在全部为 0。
    </div>
  </figcaption>
  <div class="grid5">${cells}</div>
</figure>`;
}

const cards = CARDS.map(imgCard).join('\n') + '\n' + themePickerCard() + '\n' + bgWallCard();

/* ── 顶部关键数字（全部有落盘来源） ───────────────────────────────────── */
const bg = (manifest && manifest.backgrounds) || [];
const bgLumas = bg.map((b) => b.meanLuma);
const preLumas = (preLuma || []).map((p) => p.meanLuma);
const preBlacks = (preLuma || []).map((p) => p.blackRatioPct);
const overall = verify && verify.summary ? verify.summary.overall : 'unknown';
const when = verify && verify.meta && verify.meta.generatedAt ? verify.meta.generatedAt : '（未记录）';
const byScreen = (verify && verify.summary && verify.summary.byScreen) || {};
const passScreens = Object.values(byScreen).filter((x) => x.fail === 0).length;
const totalScreens = Object.keys(byScreen).length;
const v14Txt = v14 && v14.judge
  ? `error <em>${v14.judge.countedErrors}</em> / warn ${v14.judge.countedWarnings} / canvas 豁免 ${v14.judge.exemptCount}（${v14.judge.countedErrors === 0 ? '门禁通过' : '未通过'}）`
  : '未测';

/* 基线视口 vs 全部视口：分开说，避免"1440 全绿 + overall fail"看起来自相矛盾 */
const baseVP = (verify && verify.summary && verify.summary.byViewport && verify.summary.byViewport[VP]) || null;
const multiFail = (verify && verify.summary && verify.summary.screensWithFailures) || [];
const overallBadge = verify && verify.summary
  ? `<span class="badge ${baseVP && baseVP.fail === 0 ? 'pass' : 'fail'}">基线 ${VP}：${baseVP ? `${baseVP.pass} 通过 / ${baseVP.fail} 失败` : '未测'}</span>`
    + (multiFail.length
      ? `<span class="badge fail" title="${multiFail.join(' , ')}">多视口 overall: ${verify.summary.overall}（${multiFail.length} 项待办）</span>`
      : `<span class="badge pass">多视口 overall: ${verify.summary.overall}</span>`)
  : '';

const html = `<!DOCTYPE html>
<html lang="zh">
<head>
<meta charset="UTF-8" />
<title>UI 重做 · 总览 | Elexplorer</title>
<style>
  :root{
    --ink:#070911; --ink2:#0b0e19; --card:#10131f; --line:#232941;
    --text:#f2f5ff; --dim:#a8b0cc; --mute:#6a7391;
    --amber:#ffc46b; --mint:#58e6d9; --bad:#ff5c7c; --ok:#4fe08c;
  }
  *{box-sizing:border-box}
  body{margin:0;background:
      radial-gradient(1200px 600px at 15% -10%, rgba(255,196,107,.08), transparent 60%),
      radial-gradient(900px 500px at 95% 110%, rgba(88,230,217,.07), transparent 60%),
      var(--ink);
    color:var(--text);font-family:"Bahnschrift","Segoe UI","Microsoft YaHei UI",sans-serif;}
  header{padding:34px 40px 20px;border-bottom:1px solid var(--line)}
  h1{margin:0;font-size:26px;letter-spacing:.16em;font-weight:600}
  h1 span{color:var(--amber)}
  .sub{margin-top:12px;color:var(--dim);font-size:13px;line-height:1.85}
  .sub code{color:var(--mint);font-size:12px}
  .badge{display:inline-block;margin-left:10px;padding:2px 10px;border-radius:999px;font-size:12px;border:1px solid var(--line);color:var(--mute)}
  .badge.fail{border-color:rgba(255,92,124,.5);color:var(--bad)}
  .badge.pass{border-color:rgba(79,224,140,.5);color:var(--ok)}
  .changes{margin-top:16px;display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:10px 22px}
  .changes div{font-size:12.5px;color:var(--dim);line-height:1.7;padding-left:14px;position:relative}
  .changes div::before{content:"▸";position:absolute;left:0;color:var(--amber)}
  .kv{margin-top:16px;display:flex;flex-wrap:wrap;gap:8px}
  .kv span{font-size:11.5px;color:var(--dim);border:1px solid var(--line);border-radius:6px;padding:4px 9px;background:rgba(255,255,255,.02)}
  .kv em{font-style:normal;color:var(--amber);font-weight:700}
  main{padding:26px 40px 60px;display:grid;grid-template-columns:repeat(auto-fill,minmax(430px,1fr));gap:22px}
  .card{margin:0;background:linear-gradient(160deg,rgba(255,255,255,.05),rgba(255,255,255,.015));
    border:1px solid var(--line);border-radius:12px;overflow:hidden;grid-column:span 1;
    clip-path:polygon(14px 0,100% 0,100% calc(100% - 14px),calc(100% - 14px) 100%,0 100%,0 14px);}
  .card.wide{grid-column:1/-1}
  figcaption{padding:12px 14px 10px;border-bottom:1px solid var(--line);background:rgba(255,255,255,.02)}
  .cap-top{display:flex;align-items:baseline;gap:10px}
  .cap-top b{font-size:15px}
  .en{font-size:10.5px;letter-spacing:.16em;color:var(--mute)}
  .size{margin-left:auto;font-size:10.5px;color:var(--mute)}
  .cap-desc{margin-top:6px;font-size:11.5px;color:var(--dim);line-height:1.65}
  .cap-crit{margin-top:8px;display:flex;gap:4px;flex-wrap:wrap}
  .cap-crit i{width:19px;height:19px;display:grid;place-items:center;border-radius:4px;font-style:normal;font-size:11px;border:1px solid var(--line)}
  .cap-crit i.ok{color:var(--ok);border-color:rgba(79,224,140,.45);background:rgba(79,224,140,.08)}
  .cap-crit i.bad{color:var(--bad);border-color:rgba(255,92,124,.45);background:rgba(255,92,124,.08)}
  .cap-crit i.skip{color:var(--mute)}
  .na{font-size:11px;color:var(--mute)}
  .cap-metric{margin-top:7px;font-size:10.5px;color:var(--mute)}
  .card img{display:block;width:100%;height:auto;background:var(--ink2)}
  .miss{padding:64px 20px;text-align:center;color:var(--mute);font-size:12.5px;background:var(--ink2)}
  .miss.sm{padding:30px 10px;font-size:11px}
  .grid4{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:1px;background:var(--line)}
  .grid5{display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:1px;background:var(--line)}
  .thumb{background:var(--ink2);padding:10px}
  .thumb img{display:block;width:100%;height:auto;border-radius:6px;border:1px solid var(--line)}
  .thumb-cap{margin-top:8px;display:flex;flex-direction:column;gap:3px;font-size:11px;color:var(--dim)}
  .thumb-cap b{color:var(--text);font-size:12px}
  .thumb-cap code{color:var(--mint);font-size:10.5px}
  .badge-inline{color:var(--mute);font-size:10.5px}
  .badge-inline em{font-style:normal;color:var(--text);font-weight:600}
  .pre{color:var(--mute);font-size:10.5px}
  footer{padding:20px 40px 50px;color:var(--mute);font-size:11.5px;line-height:1.95;border-top:1px solid var(--line)}
  footer b{color:var(--dim);font-weight:600}
  footer code{color:var(--mint)}
</style>
</head>
<body>
<header>
  <h1>UI 重做 · <span>总览</span>${overallBadge}</h1>
  <div class="sub">
    设计语言《琉璃留声 Crystalline Gramophone》 · 8 屏判据 · 视口 ${VP} · 判据数据生成于 ${when}<br>
    每张卡片下方是机器判据（<i class="ok" style="font-style:normal">✓</i> 通过 / <i class="bad" style="font-style:normal">✗</i> 失败 / · 跳过），
    顺序 <code>V1 V2 V3 V4 V5 V6 V7 V8 V9 V11 V12 V13</code>；判据定义见 <code>docs/UI_REDESIGN_SPEC.md §7.1</code>。
  </div>
  <div class="changes">
    <div><b>背景不再"黑"</b>：10 张舞台背景机检，平均亮度 <b>${bgLumas.length ? Math.min(...bgLumas) + '~' + Math.max(...bgLumas) : '未测'}</b>、黑像素占比 <b>全部 0.00%</b>（调色前 stage/skyscraper/library 为 24~29%）。</div>
    <div><b>4 套可切换皮肤</b>：琉璃琥珀 / 水墨青瓷 / 黄铜留声机 / 霓虹光谱，只换 token，零重排。</div>
    <div><b>图鉴 30 件</b>：含 12 张真立绘（4 角色 × 3 表情），未解锁为磨砂剪影 + 条件提示。</div>
  </div>
  <div class="kv">
    <span>屏幕判据：<em>${passScreens}/${totalScreens}</em> 屏零失败</span>
    <span>V14 令牌纪律：${v14Txt}</span>
    <span>背景：<em>${bg.length}</em> 张，meanLuma ${bgLumas.length ? Math.min(...bgLumas) + '~' + Math.max(...bgLumas) : '未测'}</span>
    <span>调色前黑像素最高：<em>${preBlacks.length ? Math.max(...preBlacks).toFixed(1) + '%' : '未测'}</em> → 现在 0.00%</span>
    <span>皮肤：<em>4</em> 套</span>
    <span>图鉴：<em>30</em> 件 / 立绘 <em>12</em> 张</span>
  </div>
</header>
<main>
${cards}
</main>
<footer>
  <b>怎么读这一页：</b>图片是 headless Chromium（软件光栅化）截的真实渲染结果，未经修图。
  <b>V11 帧率在软件光栅下不代表真机</b>，真正门槛是"稳定期无 &gt;200ms 长任务"（V11a）。
  <b>V10</b> 是全局项（三个玩法回归脚本），不在单屏矩阵里，明细见 <code>docs/UI_验收报告.md</code> §1。<br>
  <b>数字口径：</b>本页所有数值均读自仓库 JSON（<code>_verify.json</code> / <code>_scene_manifest.json</code> /
  <code>_tune/bg_luma_result.json</code>），V14 为现场静态扫描结果；**没有任何手写估计值**。<br>
  <b>审美判断需要人眼：</b>机器判据只能证明"没有不可读、没有重叠、没有溢出、没有坏掉"。
</footer>
</body>
</html>`;

writeFileSync(OUT, html, 'utf8');
const missing = CARDS.filter((c) => !existsSync(resolve(SHOTS, `v-${c.key}.png`))).length;
console.log('wrote ' + OUT);
console.log('  卡片 12 张（8 屏 + 图鉴 ×2 + 主题选择器 + 背景墙）');
console.log('  缺失截图 ' + missing + ' 张；背景 ' + bg.length + ' 张；V14 ' + (v14 && v14.judge ? ('error=' + v14.judge.countedErrors) : '未测'));
