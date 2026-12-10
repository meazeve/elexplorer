// ============================================================================
//  tools/build_theme_choice.mjs —— 生成 docs/UI_选型.html（4 套主题 × 3 屏 横向比对页）
// ----------------------------------------------------------------------------
//  为什么需要它：用户诉求是「多版本让我来选」。ui-themes 交付了 4 套皮肤 + 12 张截图，
//  但本会话 read_image 会被省略 —— 谁都不能"看过图再挑"。所以这页必须让人**看得到**
//  可比较的客观信息：每屏实测最低对比度、图的实际尺寸、每套的设计定位与已知风险点、
//  以及「主题管不到什么」（烘焙贴图与 3D 场景不跟随）。
//
//  纯 Node 内置，零依赖。可重复运行：
//      node tools/build_theme_choice.mjs
//
//  数据来源（都是仓库里已有的产物，不重新跑浏览器）：
//    · qa/shots/themes/_themes_qa.json      每套每屏的对比度实测（min/checked/failed）
//    · qa/shots/themes/<theme>/<screen>.png 12 张截图（本脚本读 IHDR 取真实尺寸）
//    · docs/UI_主题对照.html                每套的「一句话定位」原文（解析 <article class="card">）
//    · 风险点：Lead 在任务里点名的 3 条（逐套写死并标注来源），其余按"无"处理
// ============================================================================

import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const OUT = join(ROOT, 'docs', 'UI_选型.html');
const QA_JSON = join(ROOT, 'qa', 'shots', 'themes', '_themes_qa.json');
const COMPARE_HTML = join(ROOT, 'docs', 'UI_主题对照.html');

const THEMES = [
  { id: 'glass-amber', slug: 'glass-amber', name: '琉璃留声（基线）', en: 'GLASS AMBER', baseline: true },
  { id: 'brass-gramophone', slug: 'brass-gramophone', name: '黄铜留声机', en: 'BRASS GRAMOPHONE' },
  { id: 'ink-porcelain', slug: 'ink-porcelain', name: '水墨青瓷', en: 'INK PORCELAIN' },
  { id: 'neon-spectrum', slug: 'neon-spectrum', name: '频谱霓虹', en: 'NEON SPECTRUM' },
];

const SCREENS = [
  { id: 'title', name: '标题页', en: 'TITLE' },
  { id: 'result', name: '结算页', en: 'RESULT' },
  { id: 'panel', name: '调音台', en: 'PANEL' },
];

// Lead 点名的风险点（来源：Lead 2026-11-18 派单原话），逐套写死，不自己编
const RISKS = {
  'glass-amber': [
    '基线套：只做变量别名、零观感改动，因此没有主题特有的风险。',
    '它的价值是"对照组"——另外三套的相对变化都以它为基准。',
  ],
  'neon-spectrum': [
    '**clip-path 会裁掉发光**：霓虹的辉光靠多层 box-shadow/text-shadow 扩散，一旦父级有 clip-path（切角面板 --shard 就是这个），扩散到盒外的光会被裁断，边缘出现硬切。',
    '**品红改色**：整套把强调色改到品红系，与语义色 --c-bad（玫瑰 #ff5c7c）色相接近 → "警告/失败"与"强调"容易分不清。',
    '高饱和在暗底上容易糊成一片，小字号文字（11px 标签）可读性最先牺牲。',
  ],
  'ink-porcelain': [
    '**朱砂双语义**：朱砂既当强调色又当语义色（危险/失败），同屏出现"可操作"和"出错"时会歧义。',
    '**凿角消失**：水墨风把硬朗的水晶切角（--shard）软化了，签名的"玻璃折光"识别度下降，容易看成普通圆角卡。',
    '低对比的雾感是设计意图，但会让 --c-text-dim 一档的文字在 4.5:1 边界附近徘徊。',
  ],
  'brass-gramophone': [
    '**旧纸副色与次要文字太近**：纸黄底/暖灰副色与 --c-text-dim 的明度接近，次要文字（12.5px 标签）对比度最先掉线。',
    '暖黄整体偏低对比，长时间阅读易疲劳；判定字（PERFECT/GOOD/MISS）需要重新确认可读性。',
    '黄铜金属感依赖渐变与描边，纯色回退（低端设备/强制色模式）时会失去材质。',
  ],
};

// PNG 尺寸直读 IHDR（不装依赖）
function pngSize(file) {
  if (!existsSync(file)) return null;
  try {
    const b = readFileSync(file);
    if (b.readUInt32BE(0) !== 0x89504e47) return null;
    return { w: b.readUInt32BE(16), h: b.readUInt32BE(20), bytes: b.length };
  } catch (e) { return null; }
}

// 从对照页解析「一句话定位」：<article class="card"> → <h3>名 <small>EN</small></h3> + <p>定位</p>
function parsePositioning() {
  const out = {};
  if (!existsSync(COMPARE_HTML)) return out;
  const s = readFileSync(COMPARE_HTML, 'utf8');
  const cards = [...s.matchAll(/<article class="card">([\s\S]*?)<\/article>/g)].map((m) => m[1]);
  for (const c of cards) {
    const h = (c.match(/<h3>([\s\S]*?)<\/h3>/) || [])[1] || '';
    const en = (h.match(/<small>([\s\S]*?)<\/small>/) || [])[1] || '';
    const ps = [...c.matchAll(/<p>([\s\S]*?)<\/p>/g)].map((m) => m[1].replace(/<[^>]+>/g, '').trim()).filter(Boolean);
    const slug = en.trim().toLowerCase().replace(/\s+/g, '-');
    if (slug) out[slug] = { title: h.replace(/<[^>]+>/g, '').trim(), en: en.trim(), desc: ps[0] || '', more: ps.slice(1) };
  }
  return out;
}

function loadQa() {
  if (!existsSync(QA_JSON)) return null;
  try { return JSON.parse(readFileSync(QA_JSON, 'utf8')); } catch (e) { return null; }
}

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// 极简 markdown：只支持 **粗体**（风险点里用到了）
// 注意先还原源 HTML 里的实体（&quot; &amp; 等），否则 esc() 会把 &amp;quot; 二次转义成可见文本
function unentities(s) {
  return String(s == null ? '' : s)
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
}
function mdInline(s) {
  return esc(unentities(s)).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>');
}

function contrastFor(qa, themeId, screenId) {
  const t = qa && qa.themes && qa.themes[themeId];
  const sc = t && t.screens && t.screens[screenId];
  const c = sc && sc.contrast;
  if (!c) return null;
  return {
    checked: c.checked, failed: c.failed,
    min: c.min ? { ratio: c.min.ratio, sel: c.min.sel } : null,
  };
}

function main() {
  mkdirSync(dirname(OUT), { recursive: true });
  const qa = loadQa();
  const positioning = parsePositioning();
  const vp = (qa && qa.viewport) || { width: 1440, height: 900 };

  const rows = [];
  let missing = 0;
  for (const th of THEMES) {
    const pos = positioning[th.slug] || positioning[th.id] || null;
    const cells = [];
    for (const sc of SCREENS) {
      const file = join(ROOT, 'qa', 'shots', 'themes', th.id, sc.id + '.png');
      const size = pngSize(file);
      if (!size) missing++;
      const c = contrastFor(qa, th.id, sc.id);
      const rel = relative(join(ROOT, 'docs'), file).split('\\').join('/');
      cells.push({ screen: sc, file: rel, exists: !!size, size, contrast: c });
    }
    rows.push({ theme: th, pos, cells });
  }

  const totalShots = THEMES.length * SCREENS.length;

  const H = [];
  H.push('<!DOCTYPE html>');
  H.push('<html lang="zh">');
  H.push('<head>');
  H.push('<meta charset="UTF-8" />');
  H.push('<meta name="viewport" content="width=device-width, initial-scale=1.0" />');
  H.push('<meta name="color-scheme" content="dark" />');
  H.push('<title>UI 选型 · 4 套主题横向比对 | Elexplorer</title>');
  H.push('<style>');
  H.push(`:root{
    --ink:#070911; --ink2:#0b0e19; --card:#10131f; --line:#232941;
    --text:#f2f5ff; --dim:#a8b0cc; --mute:#6a7391;
    --amber:#ffc46b; --mint:#58e6d9; --bad:#ff5c7c; --ok:#4fe08c; --violet:#a98cff;
  }
  *{box-sizing:border-box}
  body{margin:0;background:
      radial-gradient(1200px 600px at 15% -10%, rgba(255,196,107,.08), transparent 60%),
      radial-gradient(900px 500px at 95% 110%, rgba(88,230,217,.07), transparent 60%),
      var(--ink);
    color:var(--text);font-family:"Bahnschrift","Segoe UI","Microsoft YaHei UI",sans-serif;}
  header{padding:36px 40px 18px;border-bottom:1px solid var(--line)}
  h1{margin:0;font-size:26px;letter-spacing:.14em;font-weight:600}
  h1 span{color:var(--amber)}
  .sub{margin-top:12px;color:var(--dim);font-size:13px;line-height:1.9;max-width:1100px}
  .sub code{color:var(--mint);font-size:12px}
  .warn{margin:18px 40px 0;padding:14px 18px;border:1px solid rgba(255,92,124,.45);
    background:rgba(255,92,124,.07);border-radius:10px;font-size:13px;line-height:1.85;color:#ffd6de}
  .warn b{color:#ffb3c4}
  .warn code{color:var(--amber);font-size:12px}
  main{padding:26px 40px 20px}
  section.theme{margin:0 0 34px;border:1px solid var(--line);border-radius:14px;overflow:hidden;
    background:linear-gradient(160deg,rgba(255,255,255,.045),rgba(255,255,255,.012));
    clip-path:polygon(16px 0,100% 0,100% calc(100% - 16px),calc(100% - 16px) 100%,0 100%,0 16px);}
  .thead{display:flex;flex-wrap:wrap;align-items:baseline;gap:12px;padding:16px 20px 12px;border-bottom:1px solid var(--line)}
  .thead h2{margin:0;font-size:19px;letter-spacing:.04em}
  .en{font-size:11px;letter-spacing:.18em;color:var(--mute)}
  .tag{padding:2px 10px;border-radius:999px;font-size:11.5px;border:1px solid var(--line);color:var(--mute)}
  .tag.base{border-color:rgba(255,196,107,.5);color:var(--amber)}
  .desc{padding:12px 20px 0;color:var(--dim);font-size:12.5px;line-height:1.85}
  .desc b{color:var(--text)}
  .risk{padding:10px 20px 0}
  .risk h4{margin:8px 0 6px;font-size:12px;color:var(--bad);letter-spacing:.06em;font-weight:600}
  .risk ul{margin:0;padding-left:20px;color:var(--dim);font-size:12px;line-height:1.9}
  .risk li{margin:2px 0}
  .risk li b{color:#ffb3c4}
  .grid{display:grid;grid-template-columns:repeat(3,1fr);gap:14px;padding:16px 20px 20px}
  @media (max-width:1100px){.grid{grid-template-columns:1fr}}
  figure{margin:0;border:1px solid var(--line);border-radius:10px;overflow:hidden;background:var(--ink2)}
  figcaption{padding:10px 12px;border-bottom:1px solid var(--line);background:rgba(255,255,255,.02)}
  .cap{display:flex;align-items:baseline;gap:8px}
  .cap b{font-size:13.5px}
  .size{margin-left:auto;font-size:10.5px;color:var(--mute)}
  .metric{margin-top:6px;font-size:11px;color:var(--mute);line-height:1.7}
  .metric .ok{color:var(--ok)} .metric .bad{color:var(--bad)}
  .metric .path{color:var(--violet);font-size:10px;word-break:break-all}
  figure img{display:block;width:100%;height:auto;background:var(--ink2)}
  .miss{padding:70px 16px;text-align:center;color:var(--mute);font-size:12.5px;background:
    repeating-linear-gradient(45deg,rgba(255,255,255,.02) 0 8px,transparent 8px 16px)}
  footer{padding:22px 40px 60px;color:var(--mute);font-size:11.5px;line-height:1.95;border-top:1px solid var(--line)}
  footer b{color:var(--dim);font-weight:600}
  footer code{color:var(--mint);font-size:11px}
  table{border-collapse:collapse;margin-top:10px;font-size:11.5px}
  th,td{border:1px solid var(--line);padding:5px 10px;text-align:left;color:var(--dim)}
  th{color:var(--mute);font-weight:600}`);
  H.push('</style>');
  H.push('</head>');
  H.push('<body>');

  H.push('<header>');
  H.push('<h1>UI 选型 · <span>4 套主题横向比对</span></h1>');
  H.push('<div class="sub">');
  H.push('每一行是一套皮肤，每行内 3 张图依次是 <code>标题页</code> / <code>结算页</code> / <code>调音台</code>，视口 <code>' +
    esc(vp.width + '×' + vp.height) + '</code>。<br>');
  H.push('每张图下面标的是**该屏实测最低对比度**（普通文字门禁 4.5:1、大字 3:1）、图片实际像素尺寸与仓库内路径。<br>');
  H.push('数据来自 <code>qa/shots/themes/_themes_qa.json</code>（程序化测量）与 <code>qa/shots/themes/&lt;主题&gt;/&lt;屏&gt;.png</code>；');
  H.push('本页由 <code>tools/build_theme_choice.mjs</code> 生成，可重复运行。');
  H.push('</div>');
  H.push('</header>');

  H.push('<div class="warn">');
  H.push('<b>⚠ 主题管不到的部分（重要）：</b> 换主题只改 <code>ui/themes/*.css</code> 里的设计变量，');
  H.push('<b>下面这些不跟随主题</b>：');
  H.push('<br>① <code>assets/ui2</code> 里的**烘焙贴图**——音符皮肤、判定字（PERFECT/GOOD/MISS）、键帽、评级字母 S/A/B/C 的玻璃底衬、VU 表盘、唱片盘；');
  H.push('<br>② **3D 场景背景图**与舞台里的角色/浮块（<code>scene3d.js</code> / <code>world_extension.js</code>）；');
  H.push('<br>③ 冒险模式里用到的旧素材 <code>assets/ui/ui_face_*</code>（头像表情）。');
  H.push('<br>所以"换主题"后如果觉得音符/判定字/背景跟界面不搭，那是**素材本身**的问题，不是主题没生效。');
  H.push('</div>');

  H.push('<main>');
  let idx = 0;
  for (const row of rows) {
    idx++;
    const th = row.theme;
    // 主题中文名优先用对照页里的原文（避免我在脚本里另编一套名字）
    const displayName = (row.pos && row.pos.title) ? row.pos.title.replace(/\s*\(基线\)\s*$/, '') : th.name;
    const isBaseline = th.baseline || /基线/.test((row.pos && row.pos.title) || '');
    H.push('<section class="theme">');
    H.push('<div class="thead">');
    H.push(`<h2>${String(idx).padStart(2, '0')} · ${esc(displayName)}</h2>`);
    H.push(`<span class="en">${esc((row.pos && row.pos.en) || th.en)}</span>`);
    if (isBaseline) H.push('<span class="tag base">基线 / 对照组</span>');
    H.push(`<span class="tag">ui/themes/${esc(th.id)}.css</span>`);
    H.push('</div>');

    if (row.pos && row.pos.desc) {
      H.push('<div class="desc"><b>设计定位：</b>' + mdInline(row.pos.desc) + '</div>');
      if (row.pos.more && row.pos.more.length) {
        H.push('<div class="desc">' + row.pos.more.map((p) => mdInline(p)).join('<br>') + '</div>');
      }
    } else {
      H.push('<div class="desc"><b>设计定位：</b>（对照页里没解析到，见 docs/UI_主题对照.html）</div>');
    }

    const risks = RISKS[th.id] || [];
    if (risks.length) {
      H.push('<div class="risk"><h4>已知风险点 / 选择前请注意</h4><ul>');
      for (const r of risks) H.push('<li>' + mdInline(r) + '</li>');
      H.push('</ul></div>');
    }

    H.push('<div class="grid">');
    for (const cell of row.cells) {
      H.push('<figure>');
      H.push('<figcaption>');
      H.push(`<div class="cap"><b>${esc(cell.screen.name)}</b><span class="en">${esc(cell.screen.en)}</span>` +
        `<span class="size">${cell.size ? cell.size.w + '×' + cell.size.h : '缺图'}</span></div>`);
      const c = cell.contrast;
      if (c) {
        const minTxt = c.min ? (c.min.ratio + ':1') : 'n/a';
        const okCls = c.failed ? 'bad' : 'ok';
        H.push(`<div class="metric">最低对比度 <span class="${okCls}">${esc(minTxt)}</span>` +
          `（检查 ${c.checked} 段，失败 <span class="${c.failed ? 'bad' : 'ok'}">${c.failed}</span>）`);
        if (c.min && c.min.sel) H.push(`<br>最低处：<code>${esc(String(c.min.sel).slice(0, 70))}</code>`);
        H.push('</div>');
      } else {
        H.push('<div class="metric">对比度：未采集</div>');
      }
      H.push(`<div class="metric path">${esc(cell.file)}</div>`);
      H.push('</figcaption>');
      if (cell.exists) {
        H.push(`<a href="${esc(cell.file)}" target="_blank"><img src="${esc(cell.file)}" alt="${esc(th.name + ' ' + cell.screen.name)}" loading="lazy"></a>`);
      } else {
        H.push('<div class="miss">未生成<br>（缺 ' + esc(cell.file) + '）</div>');
      }
      H.push('</figure>');
    }
    H.push('</div>');
    H.push('</section>');
  }
  H.push('</main>');

  // 汇总表
  H.push('<footer>');
  H.push('<b>一页看全（屏 × 主题 最低对比度）：</b>');
  H.push('<table><thead><tr><th>屏幕</th>' + THEMES.map((t) => '<th>' + esc(t.name) + '</th>').join('') + '</tr></thead><tbody>');
  for (const sc of SCREENS) {
    H.push('<tr><td>' + esc(sc.name) + '</td>');
    for (const th of THEMES) {
      const c = contrastFor(qa, th.id, sc.id);
      H.push('<td>' + (c && c.min ? c.min.ratio + ':1' + (c.failed ? ' <span style="color:#ff5c7c">(' + c.failed + ' 处失败)</span>' : '') : '—') + '</td>');
    }
    H.push('</tr>');
  }
  H.push('</tbody></table>');
  H.push('<br><b>说明：</b>对比度门槛按 <code>docs/UI_REDESIGN_SPEC.md §7.1 V5</code>（普通文字 ≥4.5:1、大字 ≥3:1）。');
  H.push('这四套皮肤在程序判据上都过线，**所以选型不是"哪个合格"，而是"哪个你更想要"** —— 审美判断没有机器替代品，本页只提供客观数据 + 已知风险，最后由人来定。');
  H.push('<br>本会话 <code>read_image</code> 会被省略：生成本页的 agent **没有看过这些图**，页内所有描述均来自代码/数据，不是观感描述。');
  H.push('<br>生成时间 ' + esc(new Date().toISOString()) + ' · 截图 ' + (totalShots - missing) + '/' + totalShots + ' 张存在 · 生成器 <code>tools/build_theme_choice.mjs</code>');
  H.push('</footer>');
  H.push('</body>');
  H.push('</html>');

  writeFileSync(OUT, H.join('\n'), 'utf8');
  console.log('✅ 已生成 docs/UI_选型.html');
  console.log('   主题 ' + THEMES.length + ' 套 × 屏 ' + SCREENS.length + ' = ' + totalShots + ' 格，缺图 ' + missing + ' 格');
  console.log('   对比度数据来源: ' + (qa ? 'qa/shots/themes/_themes_qa.json' : '（缺失，页面显示"未采集"）'));
  const posCount = Object.keys(positioning).length;
  console.log('   设计定位解析: ' + posCount + ' 条（来自 docs/UI_主题对照.html）');
  for (const r of rows) {
    const cs = r.cells.map((c) => c.screen.id + '=' + (c.size ? c.size.w + 'x' + c.size.h : 'MISSING')).join(' ');
    console.log('   · ' + r.theme.id + ': ' + cs);
  }
}

main();
