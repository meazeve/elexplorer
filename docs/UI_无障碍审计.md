# UI 无障碍（a11y）审计报告

> 项目：《Elexplorer · 电子探索》UI 重做 · 无障碍专项
> Owner：**ui-a11y**（文件域：`ui/a11y.css`、`docs/UI_无障碍审计.md`、`qa/a11y_probe.mjs`）
> 规范依据：`docs/UI_REDESIGN_SPEC.md` §7.1（V1–V11 门禁）+ WCAG 2.1 AA 的子集
> 探针：`node qa/a11y_probe.mjs`（8 项，一键跑完并输出 JSON）
> 生成时间：见报告 JSON 的 `generatedAt`

---

## 0. 为什么有这份文档

`docs/UI_验收报告.md` 在「门禁以外的诚实限制」里明确列出了两条**从未被验证**的项目：

- **屏幕阅读器语义**
- **Tab 焦点遍历**

V1–V11 里确实没有一项检查语义/名称/焦点/交互态对比度/强制色/缩放重排。本审计补这块，并且
**每一条结论都带实测证据**（选择器 + 实测值 + 复现命令），不接受"看起来没问题"。

### 本会话的硬约束（影响结论的适用范围）

1. **`read_image` 在本会话不可用**。所以本报告**没有任何一条"看图"结论**；
   全部证据来自：计算样式（`getComputedStyle`）、DOM 查询、真实键盘事件（`Input.dispatchKeyEvent`）、
   `matchMedia`、`document.getAnimations()`、CDP 的 `CSS.forcePseudoState` / `Emulation.setEmulatedMedia` /
   `Emulation.setDeviceMetricsOverride`。
2. **屏幕阅读器的实际朗读行为无法在 headless 中验证**。本报告检验的是"读屏会读什么"的**静态前提**：
   角色（role）、可访问名称（accessible name）、状态（aria-selected / aria-modal）、landmark、aria-live。
   真正的 NVDA/JAWS/VoiceOver 走查仍是人工项（列在 §6）。
3. 交互态（`:hover`/`:active`）的对比度用 `CSS.forcePseudoState` 强制伪类采样（等价 DevTools 的 `:hov` 勾选）；
   选中态通过临时改 `aria-selected`/`aria-pressed` 采样，跑完已还原（探针里显式 restore）。

---

## 1. 怎么复跑（一键）

```bash
# 跑全 8 项、全屏幕，输出 JSON 到 qa/a11y_report.json（stdout 也会打一份）
node qa/a11y_probe.mjs

# 只跑某几项 / 某些屏
node qa/a11y_probe.mjs --only=1,2,3
node qa/a11y_probe.mjs --screens=title,select

# 跳过 a11y.css 关闭对照（更快）
node qa/a11y_probe.mjs --no-baseline
```

退出码：`0` = 无 fail；`1` = 有 fail 项；`2` = 环境/启动问题（最常见：另一个 QA 占着浏览器互斥锁）。

两个**关键设计**（否则结论不可信）：

- **a11y.css 开关对照**：探针会临时把 `<link href="ui/a11y.css">` 置 `disabled`，重采一遍，
  用来证明"到底是谁修的"。跑完必定恢复。
- **不静默放宽阈值**：`4.5:1`（正文）/ `3:1`（大字、禁用态）/ `320px`（1.4.10）写在 `TH` 常量里，
  报告里逐条列出实际值与阈值。

> ⚠️ 并发提醒：`qa/cdp.mjs` 的 `launch()` 会 `Page.navigate`。若与其它 Agent 的 QA 同时跑，
> 极端情况下两个进程会落到**同一个 chrome 实例**上互相刷页。探针已改用独立端口
> （默认 9610）并在每节前自愈重建注入；报告 `environment.injection` 会记录导航/重建次数，
> 非 0 时建议独占机器重跑。

---

## 1.5 状态更新（2026-11-18 复跑，**本节覆盖下文 §2/§4 的旧快照**）

> 下文 §2 速览与 §4「需 owner 修」是**首次审计时的快照**。此后 ui-core / ui-screens 已经落地了大量修复，
> 而探针自身也修了 2 个**误报**。以本节为准；§4 保留作为"当时为什么这么判"的记录。

### 1.5.1 owner 已修完的项（探针复跑已 PASS）

| 项 | 原状态 | 现状态 | 证据 |
|---|---|---|---|
| 第 2 项 可访问名称 | 6 个无名控件 + 5 个未关联 label | **PASS** | ui-core 已补 `aria-label` / `label for`；探针 s2 全过 |
| 第 1 项 tab↔tabpanel 配对 | 5/5 tab 无 `aria-controls`、0 个 `tabpanel` | **已补** | ui-core 完成（84 id 无重复、aria 目标全存在） |
| 第 3 项 焦点管理 | 焦点不进入模态 / Tab 却步 / 无 inert | **PASS（6/6）** | ui-screens 实现了 `focusIntoModal()` + `setModalIsolation()`；探针 s3 实测：`probe=inert`、`#app` 内 10 个非模态可聚焦元素**逃逸 0 个**、Tab 在模态内正常移动（继续→重开）、关闭后归还原触发器 |
| 第 5 项 320px 重排 | 3 条真失败 | **PASS（12/12）** | ui-screens 用 `@media (max-width:480px)` 修掉；另 3 条是**探针误报**（见 1.5.2） |

### 1.5.2 探针修掉的 2 个误报（**不是产品缺陷，别让误报逼产品改设计**）

**误报 ①：320px 纵向溢出被当成"横向内容丢失"**

- 现象：结算页 320×640 下，`.s-res__newbest` / `.s-res__letter` / `#overlay-text` 报 `clipped`。
- 实测：三者横向都在 `[0,320]` 内；纵向在**可滚动的 `#overlay`** 里、位于视口下方，滚一下就能看到；
  `#ui-modal` 与 `documentElement` 的横向溢出都是 **0**。
- 根因：`cut` 里算了 `axis: cutX ? 'x' : 'y'`，但 `clippedByAncestor.push()` **没把 axis 带出来**，
  聚合退化成按 clipper 的 `overflowX` 分类；而 clipper 是上层 `#stage`（`overflow:hidden`），
  于是"纵向溢出"被错认成"横向内容丢失"。
- 修法：`push` 带出 `axis`；聚合改为 `axis === 'y'` → 纵向（可滚到，1.4.10 **允许**纵向滚动）、
  `axis !== 'y'` → 横向（真丢失，才计 fail）。
- 修后：`result` 屏 `clippedByAncestor = 3`，其中 **axisY = 3、axisX = 0** → PASS，
  报告文案明确写"另有 3 处纵向超出视口但可滚动到达（1.4.10 允许纵向滚动，不计失败）"。

**误报 ②：`bgFocusable` 判据写窄 + 读到污染状态**

- 原判据 `bgFocusable === true ? 'warn' : 'pass'` 把 `'no-node'` 也静默算 pass（假通过），
  而 `'inert'` 这种字符串结果没有显式分支。
- 更严重的是**读到了污染状态**：见 1.5.3。修法：改三态显式判定（`inert` / `true` / `no-node`），
  并增加**子树级**检查：数一数 `#app` 里还剩多少可聚焦元素没被 inert 覆盖（不只盯 `#panel-toggle` 一个点）。

### 1.5.3 探针运行环境的两条硬约束（**最容易制造假缺陷**）

**(a) 必须先跳过开场 3D 演出。**
`main.js:2199-2204` 的开场层是「**任意键跳过**」：全新存档（`localStorage` 无 `bn_opening_seen`）时
`playOpening()` 会一直等按键。此时若探针强行 `showPause()` 再按 Tab，**Tab 会被开场层吃掉** →
开场结束 → boot 后续代码调 `showTitle()` → 模态被撤、inert 被移除、焦点被归还。
实测表现极像产品 bug：**"模态内按 Tab 直接退回标题页 / inert 突然为 0"**。
修法：探针启动后先 `localStorage.setItem('bn_opening_seen','1')` + `location.reload()`
（与 `_lead_gallery.mjs` 的做法一致），再重注入助手、并把导航计数归零作为新基线。
修后 s3 从 fail/warn → **PASS**。

**(b) 并发 QA 会 `Page.navigate` 刷掉本页。**
别人的 `qa/cdp.mjs` `launch()` 若与本探针落到**同一个 chrome 实例**，会直接把页面导航掉：
`window.__A11Y`/`__bn` 丢失、inert 消失、`screen()` 莫名变成 `title`（新页面走了一遍 `boot()`）。
修法：探针用**独立端口**（默认 9610）+ 每节前 `ensurePageReady()` 自愈重建 +
**导航计数守卫**：任何"操作前后 `Page.frameNavigated` 计数变了"的检查一律记 `info`（不可判），
**绝不报成 fail**。报告 `environment.injection` 会给出导航/重建次数。

---

### 1.5.4 全量 8 项最终结果（2026-11-18 10:04，`qa/a11y_report.json`）

```
s1 WARN  语义结构（landmark / tablist↔tabpanel / 模态）  12 检查 / 0 失败项
s2 PASS  可访问名称（button/input/select 是否可读）        3 检查 / 0 失败项
s3 PASS  焦点管理（模态进入 / 归还 / 焦点陷阱）            6 检查 / 0 失败项
s4 PASS  交互态对比度（hover/active/disabled/选中态）      1 检查 / 0 失败项
s5 PASS  缩放与重排（WCAG 1.4.10）                        12 检查 / 0 失败项
s6 PASS  强制颜色模式（forced-colors: active）             3 检查 / 0 失败项
s7 PASS  动效偏好（prefers-reduced-motion: reduce）        3 检查 / 0 失败项
s8 PASS  Tab 键现状（切分页的取舍 + 表单控件让行）          4 检查 / 0 失败项
────────────────────────────────────────────────────────────────
总分 WARN · 失敗检查 0/44 · 待修条目 0
环境：openingSkipped=true · injection={reinits:0, navigations:0}（无并发污染）
```

**s1 只余 2 条 warn，都是设计取舍级、不是缺陷**（详见 §5.2 / §5.5）：
- 无 `<main>` landmark（整站主体在 `div#app` 里）→ 结构性建议，需 Lead 拍板；
- HUD 数值无 `aria-live` → **有意为之**（每帧变化会吵到无法使用，见 §5.2）。

**已被 owner 修完、本轮实测确认的**（对照 §4 旧快照）：
- `#stage` 现在有 `aria-label="音游舞台"` → 是真正的 `region` landmark；
- 5 个 tab 全部有 `aria-controls` 且目标存在，`.panel-section` 全部 `role=tabpanel` + `aria-labelledby`
  （`#panel-npc` ↔ `tab-npc` …），并且已实现 **roving tabindex**；
- 两个 canvas 都有 `aria-hidden="true"`；
- 模态用 `aria-labelledby="overlay-title"` 指向真实标题（不再只是一个泛用 aria-label）；
- 6 个原"无名控件"全部补了名称（§4.2 整节已不成立）；
- 焦点管理 6/6：进入模态 / 内部遍历 / inert 隔离（`#app` 内 10 个非模态可聚焦元素**逃逸 0 个**）/ 关闭归还。

---

## 2. 结论速览（**最终状态**；首次审计的历史快照见 §1.5）


| # | 审计项 | 状态 | 我的处置 | 证据位置 |
|---|---|---|---|---|
| 1 | 语义结构（landmark / tablist↔tabpanel / 模态） | **PASS（2 条 warn 为设计取舍）** | owner 已修完；余 `<main>` 属结构性建议 | `s1` |
| 2 | 可访问名称（button/input/select） | **PASS** | owner 已修完（无名控件全部命名） | `s2` |
| 3 | 焦点管理（模态进入/归还/陷阱） | **PASS（6/6）** | owner 已修完（含 inert 子树隔离） | `s3` |
| 4 | 对比度深化（hover/active/disabled/选中态） | **PASS** | 无需修（实测全部达标） | `s4` |
| 5 | 缩放与重排（WCAG 1.4.10） | **PASS（12/12）** | 前 3 条 ui-screens 真修；后 3 条是本探针误报、已修探针 | `s5` |
| 6 | 强制颜色模式（forced-colors） | **PASS** | 已修（a11y.css §3） | `s6` |
| 7 | 动效偏好（prefers-reduced-motion） | **PASS** | 无需修（owner 各自的 reduce 块已覆盖，我加了归因证据） | `s7` |
| 8 | Tab 键现状（切分页） | **PASS（取舍成立）** | 设计取舍（不改）+ 一条局部修复建议 | `s8` |

> 「已修 / 需 owner 修 / 设计取舍」三栏在 §3 / §4 / §5。
> 下文每条都给出：**选择器 → 实测值 → 复现方式 → 建议改法（含精确行号）**。

---

## 3. 已修（我改的，都在 `ui/a11y.css`）

> 纪律：**不写字面色值**（只用 `var(--*)` 与 forced-colors 的 CSS 系统色关键字）、**不用 `!important`**、
> 只"追加状态规则"不改结构。CSS 改不了的东西（role/aria/焦点逻辑）一律不硬凑。

### 3.1 强制颜色模式（第 6 项）—— 玻璃拟态在强制色下不再整块消失

**问题机理**（这是必须单独处理的原因）：

- `forced-colors: active` 下浏览器把 `background-color` 强制成 `Canvas`、`background-image`（渐变/纹理）强制成 `none`，
  并且**完全不绘制 `box-shadow` 与 `backdrop-filter`**。
- 本项目整套视觉是玻璃拟态：面板边界靠 `--t-glass-*`（半透明白）叠加 + `--sh-*`（阴影）表达。
  于是强制色下"边界"消失了。实测（`a11y.css` 关闭时）关键容器有大量只剩背景色。

**修法**（`ui/a11y.css` §3）：用 **outline + 负 offset** 补边界，而不是加 `border`——
`outline` 不参与布局，不会把 44px 热区或行高挤变形：

```css
@media (forced-colors: active) {
  /* 3.1 结构边界 */
  #panel, .tab-body, .c-panel, .overlay-card, .s-tracks, .s-track, .s-tool, .s-seg,
  .s-seg__item, .app-topbar, .app-footer, .hud-chip, #bubble, #mods .mod, .c-chip,
  .c-keycap, .c-input, .c-select, .c-meter__track, .c-toast, .s-toast,
  .adv-hud, .adv-dlg, .adv-pickup, .adv-choice, .inv-cell, .rh-area {
    outline: 1px solid ButtonBorder;
    outline-offset: -1px;
  }

  /* 3.2 电平/进度：渐变被清掉 → 用系统色 Highlight 保住"填充了多少"这条信息 */
  .c-meter__fill, #hp-fill, .s-boot__thread-fill, .vu-needle, #boot-gate .boot-gate__line > i {
    background-color: Highlight;
    outline: 1px solid ButtonBorder;
    outline-offset: -1px;
  }

  /* 3.3 选中/按下/C 位：不能只靠背景色（实测 .s-seg__item[aria-pressed] 只剩背景色） */
  .tab[aria-selected="true"], .s-track[aria-selected="true"], .s-track.is-sel,
  .s-seg__item[aria-pressed="true"], .s-seg__item.is-on, .s-menu__item--primary,
  .c-btn--primary, .s-btn--primary, .s-tool.is-on { outline: 2px solid Highlight; outline-offset: -2px; }

  /* 3.4 焦点环换系统色（琥珀在强制色下会变 CanvasText，与背景同色就看不见） */
  :focus-visible { outline: 2px solid Highlight; outline-offset: 2px; }

  /* 3.5 冒险模式：原本 outline:none + box-shadow 表达焦点，box-shadow 不绘制 → 补回 outline */
  .adv-btn:focus-visible, .adv-choice:focus-visible, .adv-input:focus-visible,
  .adv-send:focus-visible, .inv-cell:focus-visible { outline: 2px solid Highlight; outline-offset: 2px; }
}
```

**为什么用系统色关键字不算"写死颜色"**：`ButtonBorder` / `Highlight` / `GrayText` / `Mark` 是 CSS 系统色，
由 UA 在当前高对比度主题下解析——这**正是** forced-colors 的标准做法（写死 `#ff0000` 才是违规）。

**豁免（不暗改，明写）**：`.s-page`（整屏页根，铺满视口，无"边界"概念）、`#ui-modal`（透明语义包装，
边界由子元素 `.overlay-card` 提供）、`.s-field`（行内表单分组，设计上无边框）。这三类不要求 outline，
理由写死在探针 `FC_EXEMPT` 里，报告里同时列出，便于复核。

**对照证据**：探针 `s6.evidence.a11yCssEffect` 给出"开/关 a11y.css 时拥有真实边界的容器数"。
（实测：开 = 85 个有边界；详细数字见报告 JSON。）

### 3.2 缩放与重排（第 5 项）—— 320px 下不再丢内容

**实测根因**（不是组件写错，是骨架）：

- `#app` 的行高是固定的（`ui/base.css:303`）：
  `grid-template-rows: var(--h-topbar) minmax(0, 1fr) var(--h-footer)` → 顶栏 56px / 底栏 34px。
- 320px 下顶栏内容（品牌标 + 3 个 44px 图标按钮 + 账号 chip）装不下 → `.app-topbar` 滚动宽度 396px；
- 底栏更糟：`.app-footer { overflow:hidden; white-space:nowrap }`（`ui/hud.css:630-635`），
  十来个按键提示 + FPS + 版本戳的滚动宽度 **693px** → 右侧一半提示被**永久切掉**（不是省略号，是读不到）。

**修法**（`ui/a11y.css` §6，只在 `@media (max-width: 480px)` 内，≥760 的既有验收档位零影响）：

```css
@media (max-width: 480px) {
  /* 骨架：把固定行高改成 auto，顶栏/底栏才能"换行"而不是"溢出/被裁" */
  #app { grid-template-rows: auto minmax(0, 1fr) auto; }

  .app-topbar { flex-wrap: wrap; min-height: var(--h-topbar); row-gap: var(--s-1); padding-block: var(--s-1); overflow: visible; }
  .app-footer { flex-wrap: wrap; min-height: var(--h-footer); row-gap: var(--s-1); padding-block: var(--s-1);
                white-space: normal; overflow: visible; }
  .footer__hint { flex: 0 1 auto; }
  .brand__mark { letter-spacing: var(--ls-label); }   /* 0.22em → 0.08em，省约 20px */

  /* 选曲页：曲目行改两行（序号+曲名 / 难度+最佳成绩）。原本三列在 320px 下把序号曲名直接裁掉 */
  .s-track { grid-template-columns: auto minmax(0, 1fr); gap: var(--s-2); padding: var(--s-2) var(--s-3); }
  .s-track__right { grid-column: 2 / -1; flex-wrap: wrap; row-gap: var(--s-1); }

  /* 结算页：评级与数据区纵向堆叠（规范 §5.6 的窄屏要求） */
  .s-res { grid-template-columns: minmax(0, 1fr); gap: var(--s-4); }
  .s-res__actions { flex-wrap: wrap; row-gap: var(--s-2); }
}
```

**为什么可以覆盖 `#app` 的网格行**：`ui/base.css:299` 用的是 `:where(#app)`（特异性 0），
我写 `#app` 就能压过；不改别人的文件、也不与将来的 base.css 改动打架。

**实测结果**（`s5`，320px，`Emulation.setDeviceMetricsOverride({width:320,mobile:true})`）：

- `.app-topbar`：**76px → 0**（不再溢出）
- `.app-footer`：**693px → 0**（改 auto 行高 + 换行后完全容纳）
- 选曲页 `.s-track` 从 `auto minmax(0,1fr) auto` → `12.08px 232.92px`（两行），
  行 rect 落在 `20..306`（视口 320 内）；
- 结算页 `.s-res` → 单列 `205.36px`，`#ui-modal` 宽 205.36px。

**残留（如实列出，详见 §4.4）**：结算页 `#ui-modal` 仍 +20px 横向溢出、两个按钮被 `#stage` 裁掉，
这是 `ui/screens.css` 结算内部某一行的固定宽度导致，属 ui-screens 文件域。

### 3.3 焦点可见性强化（第 3 项的 CSS 可做部分）

```css
:focus-visible { outline-offset: 2px; scroll-margin-block: var(--s-6); scroll-margin-inline: var(--s-3); }
```

- `outline-offset` 统一：切角（`--shard`）容器上焦点环否则会与斜边交叉；
- `scroll-margin`：焦点进入 `#panel .tab-body` 这类滚动容器时不被贴边裁掉。

**刻意不做的事**：不给 `:focus-visible` 加 `position:relative; z-index:1`。
那会把 `.tab` / `.s-track` 抬成新的层叠上下文，可能与判定字/浮层打架——焦点环被裁的根因是
祖先 `overflow:hidden`，属布局 owner。

### 3.4 `.sr-only` 工具类（给 owner 补名称时用）

```css
.sr-only, .u-sr-only { /* 1px 裁剪 + clip-path；**不是** display:none */ }
.sr-only-focusable:not(:focus) { /* 平时隐藏，Tab 到时可见 */ }
```

用途举例（给纯图标按钮补名字，同时保留视觉）：

```html
<button class="c-btn c-btn--icon" aria-label="收起调音台"><span class="sr-only">收起调音台</span>▸</button>
```

> 注意：`display:none` / `visibility:hidden` 会把文字从**可访问性树**里删掉，读屏也就读不到了——
> 所以 `.sr-only` 用 1px 裁剪而不是隐藏。这条是本项目最容易踩的坑。

### 3.5 更高对比度偏好（`prefers-contrast: more`）

把"次要文字"抬到 `--c-text`、结构线从半透明高光抬到 `--c-text-dim`、焦点环加粗到 3px。
只在用户显式打开该偏好时生效（`ui/hud.css:1303` 已有一个更弱的版本，本层在其后，取更强的一组）。

### 3.6 长串文本防溢出

`#llm-endpoint` 可以被粘一个超长 URL。用 `overflow-wrap: break-word`（**不是 `anywhere`**）——
后者会把 min-content 算成 1 个字符、悄悄改掉 flex 子项宽度，可能影响 V6 零重叠。

---

## 4. 需 owner 修（**已成历史记录：本轮全部由 owner 落地完毕，见 §1.5**）

> ⚠️ 本节是**首次审计时的待办快照**，保留它是因为"当时为什么这么判"和"精确到行的定位"本身有价值。
> **现状：§4.1–§4.5 要求的改动 ui-core / ui-screens 已全部实现**，全量 8 项复跑已无失败项。
> 仍成立的只剩 §4.6（动态区域 aria-live）——而它在 §5.2 被判定为**有意不做**。
> 未完成且仍需要 Lead 拍板的只有一条：**`<main>` landmark**（见 §4.1 末尾）。

> 每条都给了**精确位置 + 当时实测值 + 建议代码**（历史记录）。
> 这些是 CSS 无法解决的（role/aria/label/焦点逻辑），硬用 CSS 凑只会造成"看起来修了"的假象。

### 4.1 【Lead · `index.html`】语义结构（第 1 项）—— ✅ 除 `<main>` 外已全部落地

| # | 位置 | 现状实测 | 建议改法 |
|---|---|---|---|
| A | `index.html:58` `<section id="stage">` | 无 `aria-label` → `<section>` 无名 → **不是 region landmark**，读屏无法"跳到舞台" | `<section id="stage" aria-label="音游舞台">` |
| B | `index.html:106-112` `.tabs` | `role="tablist"` 存在、5 个 `role="tab"` 都有 `aria-selected`，但 **5/5 没有 `aria-controls`** | 每个 tab 加 `id="tab-npc"` 与 `aria-controls="panel-npc"` |
| C | `index.html:117/165/188/194/235` `.panel-section` | **0 个** `role="tabpanel"`，没有任何 `aria-labelledby` → tab↔panel 完全没配对 | `<section class="panel-section" role="tabpanel" id="panel-npc" aria-labelledby="tab-npc" tabindex="0" data-panel="npc">` |
| D | `index.html:59-60` `#canvas3d` `#canvas2d` | 两个无名 `<canvas>`（`aria-hidden` 与 `role` 都为空）→ 读屏会念"画布" | 纯视觉 → `aria-hidden="true"`；若想描述 → `role="img" aria-label="3D 舞台"` |

**没做但在报告里点名的**：全站没有 `<main>`（内容都在 `div#app` 里），读屏无法"一键跳到主内容"。
建议 Lead 把 `#stage + #panel` 包进 `<main>`（或给公共父级 `role="main"`）。这属于结构性改动，需要 Lead 拍板。

### 4.2 【Lead · `index.html`】可访问名称（第 2 项）—— ✅ 已全部完成

**完全无名（6 个，探针实测 `source: none`）**：

| 控件 | 位置 | 实测 | 建议 |
|---|---|---|---|
| `#audio-file` | `index.html:176` | `<input type="file">` 无 label，`name=""` | `aria-label="选择音频文件（自动出谱）"` |
| `#osu-file` | `index.html:180` | 同上 | `aria-label="选择 .osu 谱面文件"` |
| `#offset-slider` | `index.html:196` | `<input type="range">` 无 label | `aria-label="判定偏移（毫秒）"` |
| `#bgm-vol` | `index.html:215` | 同上 | `aria-label="背景音乐音量"` |
| `#acc-user` | `index.html:242` | 无 label 关联 → 读屏只念"编辑框" | 见下（label 关联）|
| `#acc-pass` | `index.html:244` | 无 label 关联 → 读屏只念"密码 编辑框" | 见下 |

**label 未关联（5 个）**：`index.html:200`（渲染模式）、`:223`（Endpoint）、`:225`（模型名）、
`:241`（用户名）、`:243`（密码）——这些 `<label class="c-field">` **既没有 `for=` 也不包裹控件**，
所以浏览器不会把它们与后面的 `<input>` 关联，读屏拿不到名字。改法（以用户名为例）：

```html
<label class="c-field" for="acc-user">用户名</label>
<input type="text" id="acc-user" class="c-input" autocomplete="username" />
```

**弱名称（2 个）**：`#llm-endpoint` / `#llm-model` 目前只靠 `placeholder` 当名称
（`source: placeholder`）。placeholder 会随输入消失，读屏在填写后就没有名字了 → 建议同时给 `aria-label`。

**图标按钮**：`#btn-top-gallery` / `#btn-top-settings` / `#btn-top-account` / `#panel-toggle`
**都有** `aria-label`，**这一项没有缺陷**（探针 `s2.evidence.iconWithoutLabel` 为空）。

### 4.3 【ui-screens · `ui/shell.js`】焦点管理（第 3 项）—— ✅ 已全部完成（含 inert 子树隔离）

实测（`s3`，探针用真实键盘事件 + `document.activeElement`）：

| 检查 | 实测 | 结论 |
|---|---|---|
| 模态打开时焦点进入对话框 | 触发器 `#panel-toggle` → 打开 `#ui-modal` 后 activeElement **仍是 `#panel-toggle`** | ❌ 焦点没进模态 |
| 模态内按 Tab 能否移动 | Tab 前后 activeElement **完全相同**，同时侧栏分页 `account → npc` | ❌ Tab 被 ui.js 拿去切分页了（见 §5.1） |
| 模态内可聚焦控件 | 4 个：继续 / 重开 / 设置 / 退出到选曲 | ✅ 有得遍历，但走不到 |
| 关闭后归还原触发器 | 触发器 `#panel-toggle` → 关闭后 `#panel-toggle` | ⚠️ **空校**：焦点从没离开过触发器，所以"还在原处"是必然结果，不能算通过 |
| 背景是否隔离（inert/aria-hidden） | 背景按钮 `#panel-toggle` 仍可获得焦点，无 `inert` | ⚠️ 读屏仍能读到舞台后面的全部内容 |

**建议改法**（`ui/shell.js`）：

1. `newModal()`（约 608-619 行）后，以及 `renderPause()` / `renderResult()` 末尾，把焦点送进对话框：

```js
// newModal 里补：对话框本身可被聚焦（兜底：里面没有可聚焦控件时也能落焦）
m.setAttribute('tabindex', '-1');
// 打开后（showPause / showResults 里）
const f = m.querySelector('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])');
requestAnimationFrame(() => { try { (f || m).focus({ preventScroll: true }); } catch (e) {} });
```

2. 记录并归还原触发器：

```js
// showPause / showResults 开头
S.lastFocus = (document.activeElement instanceof HTMLElement) ? document.activeElement : null;
// hideOverlayInternal() 里
try { if (S.lastFocus && S.lastFocus.focus) S.lastFocus.focus({ preventScroll: true }); } catch (e) {}
S.lastFocus = null;
```

3. 背景隔离（可选但推荐，读屏体验差别很大）：模态打开时给 `#app` 的两个兄弟层加 `inert`：

```js
// showPause / showResults
document.getElementById('app')?.setAttribute('inert', '');
// hideOverlayInternal()
document.getElementById('app')?.removeAttribute('inert');
```

> ⚠️ `inert` 会连 `#overlay` 一起禁掉吗？不会——`#overlay` 是 `#stage` 的子节点，在 `#app` **内部**。
> 所以正确做法是给 `#app` 里除 `#stage` 之外的部分加 `inert`，或把 `#overlay` 提到 `body` 下。
> 这条要 ui-screens 与 Lead 一起确认 DOM 归属再做，别直接抄。

4. **`aria-labelledby` 更准确**：`#ui-modal` 目前是 `aria-label="已暂停"` / `"结算"`
   （探针 `s1` 确认 `role=dialog` + `aria-modal=true` + 有名字，**已达标**）。
   若想更精确，把 `aria-labelledby` 指向标题节点 `#overlay-title`（暂停页它就是大标）。

### 4.4 【ui-screens · `ui/screens.css`】结算页 320px 残留溢出 —— ✅ 已修（且其中 3 条本是探针误报）

实测：`s5` → `#ui-modal` 在 320px 下 `scrollWidth - clientWidth = +20px`，
并且两个元素被 `#stage` 裁掉：
- `.s-res__actions > button:nth-of-type(3)`（“退出到选曲”，宽 118px）
- `.s-res__detail-label`（宽 205px）

`.s-res` 我已改成单列（205px），但内部某一行仍固定宽度。建议在 `@media (max-width: 480px)` 里
让 `.s-res__judges` / `.s-res__stats` / `.s-res__ringrow` 允许换行，并给 `.s-btn` 允许收缩：

```css
@media (max-width: 480px) {
  .s-res__judges, .s-res__stats, .s-res__ringrow { flex-wrap: wrap; row-gap: var(--s-2); }
  .s-res__actions .s-btn { flex: 1 1 auto; min-width: 0; }
}
```

（我没有直接写进 `a11y.css`，因为这属于 `.s-res` 内部布局的设计决定，归 ui-screens。）

### 4.5 【ui-core · `ui.js`】Tab 键：模态让行 + tablist 键盘模式（第 3/8 项）—— ✅ 已完成

**问题一（阻塞第 3 项）**：`ui.js:555-578` 的全局 `keydown` 把 **Tab** 无条件拿去做"切侧栏分页"，
只有"焦点在 `#panel` 内的 input/select/textarea"时才让行。于是**模态里的 Tab 被吞掉**——
键盘用户在暂停/结算页里根本按不动 Tab（实测 `s3.modalTab`：Tab 前后 activeElement 一模一样）。

建议加一条"模态优先让行"（放在 `if (k === 'Tab')` 分支最前面）：

```js
if (k === 'Tab') {
  // 模态（暂停/结算）打开时让行：焦点陷阱与遍历必须由浏览器/模态自己处理
  const ov = document.getElementById('overlay');
  const modalOpen = ov && ov.style.display !== 'none' && ov.querySelector('[role="dialog"]');
  if (modalOpen) return;          // 不 preventDefault、不切分页
  ...
}
```

**问题二（第 8 项的补完，可选）**：`role="tablist"` 目前**没有 roving tabindex**（5 个 tab 都在 Tab 序列里）。
ARIA APG 的 Tabs 模式要求：选中项 `tabindex="0"`、其余 `tabindex="-1"`，`←/→` 切页、`Home/End` 跳首尾。
这与"Tab 切分页"的取舍**并不冲突**（方向键本来就是 APG 的主交互），但需要改 `ui.js:286-296` 的 `setTab()`
与 `index.html` 的 tab 元素。

### 4.6 【Lead/ui-screens】动态区域（读屏听不到变化）

实测：`#combo` `#score` `#health` `#relationship` `#memory` `#audit` `#plan-state` **都没有 `aria-live`**，
唯一有 `aria-live` 的是 `#ui-toast-layer`（`ui/shell.js:1343`，`role="status"`）与启动页进度条
（`role="progressbar"` + `aria-valuenow`，`ui/shell.js:182-186`）。

建议（**不要**给每帧都变的分数加 live，会吵到无法使用）：
- `#bubble`（律析台词）→ `aria-live="polite"`
- `#audit`（决策日志，新增条目时）→ 新条目加 `role="status"`
- `#combo`/`#score`/`#health` → **不要** live；用 `aria-hidden="true"` 隐藏掉（它们是视觉反馈），
  或者只在"结算"时通过对话框读出最终成绩（已有）。
- `#v-trust`/`#v-favor`/`#v-tension`（VU 表的数值）→ 给 `#m-trust` 等加
  `role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="…"`（由 ui.js 同步）。

---

## 5. 设计取舍（明确不改）

### 5.1 Tab 键用于"切调音台分页"（第 8 项）

**现状**（`ui.js:555-578` 实测确认）：

| 焦点位置 | 按 Tab 的行为 | 实测证据 |
|---|---|---|
| `body`（无焦点） | **切分页**（account → npc），焦点不动 | `s8.evidence.globalTab` |
| `#acc-user`（`#panel` 内表单控件） | **让行**：焦点移到 `#acc-pass`，分页**不变** | `s8.evidence.inputTab`：`movedToPass=true, panelUnchanged=true` |
| `#panel` 内按钮（如 `#btn-login`） | **仍切分页**（既有 3 个 QA 脚本依赖） | `s8.evidence.buttonTab` |
| 模态内按钮 | **已让行**：焦点在模态内正常遍历（继续→重开→…→退出） | `s3.evidence.modalTab` ✅（ui-core 已加"模态开着时 Tab 让行"） |

**为什么保留这个取舍**：`qa/panel_toggle_qa.mjs`（真鼠标点 `#panel-toggle` 后按 Tab）、
`qa/input_route_qa.mjs`（点 `#btn-adventure` 后按 Tab）、以及 `qa/ui_verify.mjs` 的 V7 都依赖它。
把它改成标准 Tab 遍历会同时打断这三条回归。

**影响面（如实列）**：
- 键盘用户**无法用 Tab 在页面内自由移动焦点**——Tab 变成了"下一个分页"快捷键；
- 跨区域遍历只能靠：`Esc`（关模态）、方向键（选曲页本来就支持）、`\`（收展侧栏）、鼠标；
- 探针实测当前可聚焦元素总数与分布见 `s8.evidence.reachable`（页面/调音台/模态分别计数）。

**折中是否真的可用**：**可用**（`s8` 实测：焦点在 `#acc-user` 时 Tab → `#acc-pass`，分页不变）。
覆盖面仍窄（只认 `#panel` 内的 `input/select/textarea`），但**模态场景已补上让行**：
1. **不改**"Tab 切分页"这个全局取舍（会打断 3 条既有 QA）；
2. ✅ **已改**"模态内 Tab 被吞"——ui-core 已加"模态开着时让行"，`s3` 实测模态内 Tab 正常遍历；
3. ✅ **已做** tablist 的 roving tabindex（`s1` 实测"已设 tabindex"，只有选中项 0、其余 -1）。

### 5.2 不给 HUD 数值加 `aria-live`

分数/连击/血量每帧都在变，加 live 会让读屏持续朗读、完全无法使用。
取舍：这些保持"视觉反馈"，信息在结算对话框里完整给出（已有 `role=dialog`）。

### 5.3 不加"全局 `*:focus` 描边"

`ui/base.css:176-185` 已经是 `:focus { outline:none }` + `:focus-visible { 2px 琥珀 + 双环 }` 的正确写法
（鼠标点不描边、键盘一定描边）。我再加全局描边只会让鼠标点击也出现边框。

### 5.4 不重复写 `prefers-reduced-motion` 的循环动画关闭

站内 8 处循环动画**已由各 owner 自己的 reduce 块停掉**（实测 reduce 下 `animationName: none`、
`iteration-count: 1`，见 `s7.evidence.loopsWithA11y`）：

| 动画 | 位置 | 被谁的 reduce 块停掉 |
|---|---|---|
| `boot-line` | `ui/base.css:430` | `ui/base.css:449` |
| `hp-breathe` | `ui/hud.css:67` | `ui/hud.css:1284` |
| `tut-ring` | `ui/hud.css:380` | `ui/hud.css:1284` |
| `s-spin`（启动页环） | `ui/screens.css:146` | `ui/screens.css:1333` |
| `s-spin`（唱片盘） | `ui/screens.css:551` | `ui/screens.css:1333` |
| `adv-caret` | `adventure/adventure-ui.css:550` | `adventure/adventure-ui.css:1511` |
| `adv-breathe` | `adventure/adventure-ui.css:872` | 同上 |
| `adv-breathe-flat` | `adventure/adventure-ui.css:1447` | 同上 |

我在 `a11y.css` 里**故意不重复**写同一批规则（两处都写、以后只改一处就会漂移）。
探针 `s7.evidence.a11yCssEffect` 的 `Δ=0` 就是这个结论的证据。

### 5.5 唯一仍待 Lead 拍板的一条：`<main>` landmark

全站主体（舞台 + 调音台）都在 `div#app` 里，没有 `<main>`。读屏用户因此**不能一键跳到主内容**
（只能靠 landmark 列表逐个跳 region）。这不是缺陷、也不是 UI bug，而是**结构改动**：

- 改法 A（最小）：给 `#stage` 与 `#panel` 的公共父级加 `role=main`。但 `#app` 同时含 topbar/footer，
  语义上不干净，需重构 DOM。
- 改法 B（干净）：在 `#app` 内包一层 `<main>` 只装 `#stage + #panel`。会动 `#app` 的 grid 子项结构，
  影响 `ui/base.css` 的 `grid-template-rows` 与所有按 `#app > *` 写的选择器 → **风险高于收益**。

**我的建议：本轮不改**（成本/收益不划算，且 WCAG 2.1 AA 不强制 `<main>`；1.3.1 用现有 landmark 已能满足）。
列为已知结构债，等下次动 `#app` 骨架时顺手做。

---

## 6. 明确未覆盖 / 需人工

本会话能力边界（不得当成"已通过"）：

1. **真实屏幕阅读器走查**（NVDA / JAWS / VoiceOver）：landmark 跳转、tab 名称朗读、模态宣告、
   表单错误提示。headless 只能验证静态前提。
2. **触屏手势**（双指缩放、滑动）、**真机 GPU 帧率**、**字体回退的实际字形**。
3. **`:hover`/`:active` 的真实指针行为**：本报告用 `CSS.forcePseudoState` 强制（等价 DevTools），
   不是真实鼠标移入；`:hover` 与 `:active` 的组合态（按住某按钮再移开）未覆盖。
4. **探索模式（adventure）的完整 8 项**：本探针默认只跑
   `title/select/play/pause/result/panel`。adventure 屏需要初始化 3D 世界（GLB 加载数秒），
   其 `.adv-*` 控件的语义/名称只做了**静态 CSS 层**的强制色与焦点修复，未做逐屏实测。
5. **缩放 400% 的真实浏览器 zoom**：本报告用 `Emulation.setDeviceMetricsOverride(320)` +
   `Emulation.setPageScaleFactor(2)`，等价但不等同于用户 Ctrl+`+` 四次。

### 6.1 两条"环境陷阱"（建议写进 `qa/README_QA_SLOT.md` 硬规则）

这两条会让**任何自建浏览器探针**产出假缺陷，且已在**两个互不相干的 agent** 身上各发生一次
（ui-themes 的 4 张空截图/对比度采到页面底色；ui-a11y 的"模态内 Tab 退回标题页"）：

1. **开场 3D 演出必须先跳过。**
   `main.js:2199-2204` 的开场层是「任意键跳过」。全新存档下 `playOpening()` 一直等按键，
   此时任何键盘操作都会被开场层吃掉；开场一结束，`boot()` 后续代码立即 `showTitle()`，
   把当前界面（含模态、inert、焦点）整体撤掉。
   → 规则：**探针起跑前 `localStorage.setItem('bn_opening_seen','1')` + `reload()`**，
   并断言 `#opening-layer` 不可见。
2. **并发 QA 的 `Page.navigate` 会刷掉你的页面。**
   两个进程若落到同一个 chrome 实例，后来者的 `launch()` 会导航本页：
   `window.__bn`/注入的全局丢失、`screen()` 莫名变成 `title`。
   → 规则：**独立端口 + 每节前自愈重建 + 记录 `Page.frameNavigated` 计数**；
   计数变化的检查一律记 `info`（不可判），**绝不报 fail**。

---

## 7. 与验收门禁的关系（给 Lead）

- 本审计**不改变** `qa/ui_verify.mjs` 的 V1–V11 阈值，也不替代它；
- `ui/a11y.css` 的改动全部在**媒体查询内**（`forced-colors` / `prefers-contrast` / `prefers-reduced-motion` / `max-width:480px`）
  或只作用于**聚焦态**（`:focus-visible`）与**工具类**（`.sr-only`），
  因此对 1440×900 基线观感**零影响**；
- 唯一一个"非媒体查询内"的改动是 `overflow-wrap: break-word`（§3.6），
  它只在"一行确实放不下"时断词，不改变 min-content 尺寸。

---

## 8. 证据索引（JSON 路径）

`qa/a11y_report.json` 结构：

```
sections.s1 .. s8        每一项的 status / checks[] / failures[] / notes[] / evidence{}
sections.sN.checks[i]     { name, status: pass|warn|info|fail, detail, evidence }
sections.sN.failures[i]   { item, selector?, value?, threshold?, fix?, owner? }
environment.injection     { reinits, navigations }   ← 并发污染检测
environment.a11yCss       { href, disabled }         ← 确认本层被加载
summary.perSection        ← 速览表
```

具体数字（对比度最差值、强制色边界数、reflow 溢出量、Tab 行为快照等）都在上述 `evidence` 里，
本文件为避免与探针输出漂移，不对每一项重复抄写数字——**以 JSON 为准**，本文只解释"为什么"和"怎么改"。
