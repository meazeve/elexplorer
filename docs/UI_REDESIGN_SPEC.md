# UI 重做规范 · 《琉璃留声》 Crystalline Gramophone

> 目标：为《Elexplorer · 电子探索》**从头到尾重做一整套 UI**。
> 唯一真相源的令牌文件：`ui/tokens.css`（本文件 §2 是其精神说明，冲突时以 tokens.css 为准）。
> 作者：Lead · 2026-11-18 · 本文件是并行分工的契约，改它要 Lead 同意。

---

## 1. 设计语言（为什么是这套）

### 1.1 世界观给的三个材质母题

| 世界观元素 | 材质转译 | 落到 UI |
|---|---|---|
| 浮空岛、音符碎片、水晶 | **冷玻璃 / 水晶折光** | 切角面板、一线折光描边、毛玻璃、色散 |
| 律析（AI 指挥家）、节拍器、留声机 | **温暖机械 / 黄铜** | 琥珀主色、VU 表针、旋钮、刻度线、唱片沟槽 |
| 失声的世界、记忆、三面一体 | **低对比的雾与暗** | 靛蓝墨底、极暗颗粒、层次靠明度而非描边 |

### 1.2 三条硬性美学原则

1. **一屏一焦点。** 任何屏幕只有 1 个 C 位（琥珀实心按钮 / 大评级 / 判定字），其余元素降为玻璃层。
2. **暖冷分工。** 琥珀 = 玩家与世界（可操作、可推进）；薄荷 = 律析与系统校验（她的状态、审计）；紫水晶 = 记忆与探索。**同一屏不得混用三种强调色做主色。**
3. **暗、静、然后一击。** 底色压到 `#04050a~#10131f`，动效克制（200ms），只有判定/连击/评级允许"炸"。

### 1.3 与旧版的关系

旧版是通用"霓虹青蓝 + 网格 + CRT 扫描线"的科幻皮（`index.html` 内联 `<style>` 的"科幻皮肤 v2"），观感偏开发工具。新版**整体替换**：
- 删除网格底纹与 CRT 扫描线 → 换唱片沟槽 + 玻璃高光斜带（纯 CSS，见 `--tex-*`）。
- 删除 `--cyan/--gold/--pink/--blue` 五色混用 → 换"墨底 + 三强调 + 三语义"。
- 侧栏从"调试面板"升级为**调音台**（AI NPC 的量化状态变成 VU 表，审计日志变成纸带记录）。
- 新增旧版没有的**四个正式页面**：标题页、选曲页、暂停页、结算页（旧版结算只是 overlay 里一段文本）。

---

## 2. 视觉令牌

全部在 `ui/tokens.css`。要点：

- **墨底** `--c-ink-900…300` 6 档；**主色** 琥珀 `--c-amber-300`；**副色** 薄荷 `--c-mint-300`；**辅色** 紫水晶 `--c-violet-300`；**语义** good/warn/bad。
- **文字** 三档 + 反白，全部满足 4.5:1（见 §7 实测）。
- **字阶** 8 级 `--fs-hero…micro`；字族全部系统字（离线可用，无 webfont）。
- **间距** 4px 基数 10 档；**圆角** 5 档 + 签名**水晶切角** `--shard`（左上/右下各切 16px）。
- **动效** `--m-*` / `--e-out|e-in|e-pop`；`prefers-reduced-motion` 已降级。
- **纹理** 全 CSS：`--tex-groove`（唱片沟槽）、`--tex-specular`（玻璃斜光）、`--tex-grain`（极细颗粒）。

### 2.1 禁止事项（评审会打回）

- ❌ 组件里写字面色值（`#ff0000`、`rgb(...)`、`hsla(...)`）→ 必须 `var(--c-*)`。
- ❌ 新增强调色（第 4 个亮色）。
- ❌ 引入外部字体/图标库/CDN 资源（必须离线可玩）。
- ❌ 用 `!important` 覆盖既有玩法样式（只准在 `ui/hud.css` 里作用于既有 HUD 元素）。
- ❌ 把 `read_image` 当验收手段（本会话图片会被省略，见 §7）。

---

## 3. 不能破坏的契约（DOM / 行为）

`main.js`、`ui.js`、`adventure/*.js` 通过 `getElementById` 抓这些节点。**重做 UI 时 id 必须保留、语义必须保留**，
只允许在其内部增删子结构或挂 class。

### 3.1 音游主体（index.html 原有 id，全部保留）

```
app  stage  canvas3d  canvas2d  bubble  mods  floats
tut-pointer  tut-hand  tut-key
overlay  overlay-title  overlay-text  btn-restart
combo  score  health  relationship  account-chip
panel  panel-toggle  (tabs: .tab[data-tab=npc|chart|score|settings|account])
(v-trust,m-trust) (v-favor,m-favor) (v-tension,m-tension)  memory  plan-state  audit
btn-start btn-adventure btn-hidden btn-gem npc-request-msg
audio-file audio-status osu-file osu-status bms-export
score-list  offset-slider offset-val  render-mode  note-style
bgm-vol bgm-vol-val  btn-tutorial  llm-status llm-endpoint llm-model llm-save llm-msg
acc-user acc-pass acc-state acc-ns acc-msg btn-login btn-register btn-guest btn-logout btn-wipe
fps  build-tag
```

**行为契约**：
1. `#overlay` 的显示/隐藏由 `main.js` 用 `style.display = 'flex'/'none'` 控制，QA 脚本靠它判断"局终"。→ 新版把 `#overlay` 做成**结算/暂停模态的根**，`display` 语义不变。
2. `#overlay-title` / `#overlay-text` 仍由 `main.js` 写 `textContent`。→ 新版把它们**设计进**新布局（标题=大标，正文=结果行），不许隐藏成 `display:none`（否则等于丢弃信息）。
3. `#m-trust/#m-favor/#m-tension` 由 `ui.js` 写 `style.width = x%`。→ 新版**只准**在 CSS 里把它们表现成 VU 电平；需要表针时由 `ui.js` 追加元素（见 §5.4）。
4. `#combo/#score/#health/#relationship` 由 `main.js` 写 `textContent`。→ 只准改外观。

### 3.2 冒险模式（运行时创建，id 固定）

```
adv-overlay  adv-pickup-prompt  adv-hud-pos  adv-hud-stats-text  adv-hud-items-text
adv-hud-trusticon  adv-dlg-avatar  adv-dlg-name
rh-area rh-cd rh-combo rh-judge rh-score rh-acc rh-leave rh-retry   (3 轨节奏关)
puzzle-msg puzzle-seq puzzle-clue-row puzzle-clue-count
```

### 3.3 诊断口（自动化依赖，不许改名/删）

`window.__bn.*`（见 main.js 末尾）、`window.__adv.*`、`window.__ui`（新增，见 §4）。

---

## 4. 新增 UI 层 API（`ui/shell.js`，由 ui-screens 实现）

挂在 `window.__ui`，**纯命令式、无框架、ESM**。main.js 只在少数几处调用它。

```js
// 全屏页面栈：boot → title → select → play → (pause | result) → 回 title/select
__ui.screen()                  // 当前屏幕名：'boot'|'title'|'select'|'play'|'pause'|'result'|'adventure'
__ui.showBoot(progress01)      // 0..1，资源加载
__ui.showTitle({ account })    // account: {name, guest} | null
__ui.showSongSelect({          // 曲目列表 + 三个入口
  tracks: [{ id, title, artist, bpm, seconds, difficulty, locked,
             best: { acc, grade, combo } | null }],
  onLaunch(id), onAdventure(), onHidden(), onImportAudio(), onImportOsu(),
  onOpenPanel(tab), onBack()
})
__ui.showPlay()                // 隐藏所有全屏页，露出舞台与 HUD
__ui.showPause({               // 暂停模态（渲染进 #overlay，class .is-pause）
  onResume(), onRestart(), onQuit(),
  offsetMs, onOffset(v), bgmVol, onVol(v), renderMode, onRender(mode)
})
__ui.showResults(data)         // 结算模态（渲染进 #overlay，class .is-result）
__ui.hideOverlay()             // 关掉 #overlay
__ui.toast(text, kind)         // kind: 'info'|'good'|'bad'
__ui.transition()              // 一次水晶碎裂转场（≤520ms，不阻塞）
__ui.setAdventureHud(bool)     // 冒险模式期间收起音游 HUD，避免两套 HUD 打架
```

`showResults(data)` 的 data 形状（main.js `finishSong` 已算出全部字段，直接透传）：

```js
{ failed:bool, acc:number, grade:'S'|'A'|'B'|'C'|'FAIL',
  stat:{Perfect,Good,Miss}, maxCombo:number, score:number, gap:number, retry:bool,
  branch:'fail'|'trust'|'rival'|'neutral', branchName:string, text:string,
  delta:{dTrust,dFavor,dTension}, now:{trust,favor,tension},
  tutorial:bool, isNewBest:bool,
  onRetry(), onQuit(), onOpenPanel(tab) }
```

**兼容要求**：`showResults` / `showPause` 内部必须自己把 `#overlay-title` / `#overlay-text` 的 `textContent` 也设好
（与 main.js 写的相同或更完整），保证旧 QA 脚本读到的文本不变。

---

## 5. 逐屏规格

### 5.0 通用布局网格

```
┌──────────────────────────────────────────────────────────┐
│ topbar 56px：品牌标 + 当前账号 + 三态（等级/难度/偏移）      │
├───────────────────────────────────────┬──────────────────┤
│ 舞台（canvas 3D/2D + HUD 浮层）        │ 调音台 420px      │
│  左上 气泡 / 右上 mods / 中 combo      │  （可收成 Icon rail）│
│  底部 判定带                          │                  │
├───────────────────────────────────────┴──────────────────┤
│ 底栏 34px：按键提示（游戏中淡出）+ FPS + 版本戳            │
└──────────────────────────────────────────────────────────┘
```
- 断点（**2026-11-18 按实现回写**：实现见 `ui/hud.css` §16/§16.2，验收见 `docs/UI_验收报告.md` §3.1）：
  | 视口 | 调音台 | 说明 |
  |---|---|---|
  | `≥1800` | **460px** | 超宽屏加宽一档 + 字号上探一档（大屏不该显得空）；此档由 ui-core 实现时新增，原规范只写到 1440 |
  | `≥1440` | **420px** | 主验收基线 |
  | `1024–1439` | **360px** | 中档 |
  | `<1024` | 抽屉（`position:fixed`，默认收起） | 收起态恢复按钮必须 `elementFromPoint` 命中自身 |
  | `≤760` | 音轨缩到 `--w-lane*0.72`，底栏折叠为图标 | |
- 全屏页（title/select）用 `#ui-root` 铺满 `position:fixed; inset:0; z-index:var(--z-screen)`，与舞台互斥显示。

### 5.1 启动页 boot
- 中央：品牌字标 `ELEXPLORER`（琥珀，字距 0.22em）+ 中文副标《电子探索》（薄荷细体）。
- 底：`正在唤醒世界之音` + 一条 220px 的**进度丝**（琥珀渐变，带 1px 高光尾部）。
- 背景：唱片沟槽 + 以 12s 一圈缓慢旋转的同心环（`prefers-reduced-motion` 下停）。
- 退出：`showTitle` 时整屏 320ms 上移淡出。

### 5.2 标题页 title
- 左：竖排品牌标（上 `ELEXPLORER`，下 `电子探索` + 一行小字「AI NPC · 4 键音游」）。
- 右：菜单栈（每项 52px 高，左缘 2px 琥珀竖线 + 悬停右移 4px）：
  `开始演绎` `自由选曲` `探索模式` `设置` `账号`；`开始演绎` 为唯一实心琥珀按钮。
- 底部：账号 chip（薄荷）+ 版本戳（`--c-text-mute`）+ `首次进入请先玩第一关` 提示。
- 动效：进场时品牌标字距从 0.6em 收到 0.22em（600ms，`--e-out`）；菜单项依次 40ms 错峰淡入。

### 5.3 选曲页 select
- 左 62%：曲目轨道列表。每行：序号（`--f-num`）、曲名（17px）、BPM/时长（12.5px 暗）、
  右侧难度 chip + 最佳成绩（`S · 98.2%`）。选中行：左缘琥珀 3px + 玻璃底 + 放大 2%。
- 右 38%：详情卡（切角玻璃）：封面位（无图时用唱片沟槽渐变占位）、曲名、作者、
  难度选择（4 档分段控件 EASY/NORMAL/HARD/EXPERT）、最佳成绩环、`开始演绎` 实心按钮。
- 底部工具条（次级）：`投放音频自动出谱`（file input）、`导入 .osu`（file input）、`导出 .bms`、
  `隐藏曲《失声的指挥家》`（锁定态：紫水晶描边 + 锁图标 + 条件提示「信任 ≥ 60」）。
- 键盘：`↑↓` 选曲、`Enter` 开始、`Esc` 返回标题。
- **必须复用** `#audio-file` / `#osu-file` / `#bms-export` / `#btn-hidden` 这些真实节点（不许新造 input）。

### 5.4 对局 HUD play
- **顶部 HUD 迁移**：不再占一整条 header，改为**悬浮玻璃片**：左上 `combo`（大号 `--f-num`，判定时回弹 1.06）、
  右上 `score`（右对齐等宽）+ `accuracy`；`health` 做**顶部 3px 全长发丝条**（满血薄荷→低血玫瑰，`<30%` 呼吸闪烁）。
- **音轨**：4 条玻璃带（`--w-lane`），落下音符用 `assets/ui2` 的音符皮肤（见 §6），
  判定线为一条 2px 琥珀发光灯丝 + 下方 40px 渐隐辉光；长按音符为熔融带（顶部亮边）。
- **判定字**：`PERFECT`(琥珀白) / `GOOD`(薄荷) / `MISS`(玫瑰)，只出现在判定线正上方 72px，
  120ms 弹出（`--e-pop`）+ 200ms 淡出；连击里程碑时整屏一次 `rgba(琥珀,0.08)` 闪光。
- **律析气泡**：左下，切角小卡 + 2px 薄荷竖线 + 头像色点；3.2s 自淡出。
- **mods 芯片**：右上竖排，12px 玻璃胶囊；负面（dim/rush/flip）玫瑰描边，正面（shield）薄荷描边。
- 底栏按键提示在开局后 5s 淡出到 25% 不透明度（`\` 面板键与 `Esc` 常显）。

### 5.5 暂停页 pause（渲染进 #overlay，`.is-pause`）
- 居中切角玻璃卡（480×auto）：`已暂停` 大标 + 一行律析的冷话（按 currentGirl 取一句）。
- 4 个动作：`继续`(实心琥珀) `重开` `设置` `退出到选曲`。
- 设置区（行内展开，不新开页）：判定偏移滑杆（`-100..100ms`，实时显示）、BGM 音量、
  渲染模式（3D/2D）、音符造型。**这些控件必须与侧栏设置面板共享同一状态**（回调到 main.js）。
- 背景：`--t-scrim`；舞台冻结不动（时钟已停）。

### 5.6 结算页 result（渲染进 #overlay，`.is-result`）
- 布局：左侧**评级大字母**（128px，`--f-display`，S/A/B/C；FAIL 为玫瑰并轻微抖动 1 次），
  右侧数据区。
- 数据区：准确率环（SVG 圆环，琥珀→薄荷渐变，居中显示 `98.2%`）；
  三段判定计数（Perfect/Good/Miss，各自语义色）；最大连击；得分；距理论满分差值。
- 律析反应：一条引文（`data.text`），左侧薄荷竖线 + 头像色点。
- 三态增量：信任/好感/张力 各一行 `±N`（正绿负玫瑰），右侧现值小字。
- 按钮：`再来一次 (Space)` 实心 + `查看调音台` + `退出到选曲` 次级。
- 新纪录：`isNewBest` 时评级上方出现 `NEW RECORD` 紫水晶角标 + 一次扫光。
- 教程局（`tutorial:true`）：主体换成"教程完成"，按钮改为 `进入正式对局`。

### 5.7 调音台面板（右栏，原 `.panel`）
- 头部：头像色块 + 律析名 + 一句状态（由 trust/favor/tension 组合出 12 种文案）。
- **三块 VU 表**：`trust`(薄荷) `favor`(琥珀) `tension`(玫瑰)。每块 = 刻度尺（11 格）+ 电平条 + 指针 + 数值。
  指针由 `ui.js` 追加 `.vu-needle` 元素并用 `style.left = x%` 驱动（不许改 `#m-*` 的 width 语义）。
- 记忆（`#memory`）：做成纸带（左侧打孔齿），每条记忆一行。
- 本局计划（`#plan-state`）：时间轴（竖线 + 圆点 + `t=12.4s 调暗轨道`）。
- 决策日志（`#audit`）：小票样式（等宽字、虚线分隔、`✔ 放行` 薄荷 / `✘ 拦截` 玫瑰 / 理由灰）。
- Tab 改为**左侧垂直图标 rail**（48px）+ 右侧内容，5 项：律析 / 曲目 / 成绩 / 设置 / 账号。

### 5.8 冒险模式 UI（`adventure/adventure-ui.css`）
- `adv-overlay` 顶部 HUD：左 = 位置/目标（切角玻璃胶囊），右 = 信任/好感/道具数（三个 mini 胶囊）。
- `adv-pickup-prompt`：底部居中，`E` 键帽（`assets/ui2` 键帽皮肤）+ 物品名 + 1.2s 呼吸。
- 对话框：底部满宽玻璃，左 96px 圆形头像（`assets/ui` 的 `ui_face_*` 表情，按情绪切换），
  名字（薄荷）+ 打字机正文（`--lh-body`）+ 选项按钮（悬停左缘亮起）。
- 背包：4×3 网格卡（切角），空格为虚线沟槽；选中项右侧显示描述。
- 3 轨节奏关 `rh-*`：与 §5.4 同一套音轨材质（3 轨，`--w-lane*0.9`），`rh-judge` 用判定字规格。
- 结局 `endings`：全屏暗场 + 紫水晶细纹 + 结局名 + 三行诗 + `继续`。
- **要求**：把这些元素从 JS 里的 `cssText` 抽出来，改挂 class；JS 只留结构与文案。

### 5.9 其他
- 教学指引 `tut-pointer`：手型换成**琥珀发光圆环 + 向下箭头**（脉冲），键帽用新键帽皮肤。
- 谱面编辑器（E 键，`#bn-chart-editor`）：套用同一套玻璃卡 + 分段按钮，检查器网格用轨道语义色。
- 提示 `toast`：右上，玻璃胶囊，2.4s。

---

## 6. 素材清单（art 负责，`assets/ui2/`）

全部走 ModelScope `Tongyi-MAI/Z-Image-Turbo` → `tools/cutout_alpha.py` 抠透明 → 指标校验 → manifest。
旧 `assets/ui/` **不要覆盖**（保留回退）。

| 组 | 数量 | 规格 | 用途 |
|---|---|---|---|
| `ui2_note_tap_{amber,mint,violet}_v1` | 3 | 256×256 RGBA | 单点音符皮肤（三套配色） |
| `ui2_note_hold_head/tail_v1` | 2 | 256×256 | 长按音符头尾 |
| `ui2_note_slide_chevron_v1` | 1 | 256×256 | 滑动音符（四方向旋转复用） |
| `ui2_note_flick_star_v1` | 1 | 256×256 | Flick 紫色四角星 |
| `ui2_judge_perfect/good/miss_v1` | 3 | 640×160 | 判定字（需可辨认字形） |
| `ui2_rank_s/a/b/c_v1` | 4 | 256×320 | 评级字母（玻璃/水晶质感） |
| `ui2_keycap_{d,f,j,k,e}_v1` | 5 | 128×128 | 键帽 |
| `ui2_vinyl_disc_v1` | 1 | 512×512 | 唱片装饰（启动页/结算背景） |
| `ui2_frame_corner_v1` | 1 | 256×256 | 切角玻璃的角部装饰（可四角镜像） |
| `ui2_vu_face_v1` | 1 | 512×256 | VU 表盘底纹 |

**必须**（判定字与评级字母是"字形"，最容易糊）：逐张出图，禁止 sheet；出图后必须做
（a）真 RGBA 校验（alpha 极值 0 与 255 都存在）、（b）两两 alpha IoU 互异校验、（c）尺寸与体积记录。
任何一条不过就重出，不许"看起来差不多"。

---

## 7. 验收判据（程序化，不靠眼睛）

> ⚠️ 本会话 `read_image` 会自动省略图片，**任何人不得声称"我看过图"**。一律用下列机器判据。

### 7.1 每个屏幕必须过（`qa/ui_verify.mjs` 输出 JSON）

**前置：采样必须等视觉落定。** 所有判据在采集前先等 `document.getAnimations()` 里没有 `running` 的动画（上限 3s），
超时不阻塞但记 `settleTimeout=true`。**未落定的中间帧不得作为判据输入**——
2026-11-18 实测：不等落定会把淡入中的品牌字测成 1:1、把启动页测成"非背景像素 0.00%"（全是假阳性）。

| # | 判据 | 阈值 |
|---|---|---|
| V1 | 页面无 console error / 无未捕获异常 | 0 条 |
| V2 | 屏幕根节点存在且可见（`offsetParent` 非空、`opacity>0.95`），且**不被遮挡层压住**。遮挡层须三条同时成立：① 裁剪后可见矩形覆盖视口 ≥90%；② 背景不透明（`bgColor` alpha>0.15 或 `backgroundImage≠none`）；③ `pointer-events` 不是 `none`。任一不满足 → 归为 HUD/结构层白名单（可复核）。命中遮挡先尝试 Space/Enter/Esc/点击中心关掉再重测 | 必过 |
| V3 | 无横向溢出 `scrollWidth <= clientWidth+1` | 必过 |
| V4 | 主要可交互元素热区 | ≥ 44×44px |
| V5 | 可见文字对比度（前景/背景解析后的实际渲染色，含 alpha 合成）。**分类**：有效不透明度 <0.5 → `skipped(invisible)`；`aria-hidden="true"`（含祖先）→ `skipped(decorative)`；`background-clip:text` → `skipped(gradient)`。skip 清单必须留在报告里，防止"该读的字被漏掉" | ≥ 4.5:1（大字 ≥3:1） |
| V6 | 同屏主组件包围盒**零重叠**（白名单：舞台 HUD 允许叠画布；全屏页/模态覆盖舞台；水晶粒子层） | 0 对重叠 |
| V7 | 焦点可见：`:focus-visible` 有描边（`--sh-focus`）。真实 Tab 被游戏键位占用时，退化为 `CSS.forcePseudoState` 强制伪类验样式层，并在报告标注 `tabHijacked` | 必过 |
| V8 | 字体族解析命中（`--f-*` 非 fallback-only，`measureText` 宽差法 + `document.fonts.check` 交叉验证） | 必过 |
| V9 | 截图非空，三条**同时**满足：① 唯一色数 ≥ 400；② 整屏亮度标准差 ≥ 8（防"渐变成了纯色"）；③ 单色占比 ≤ 98%（防"整屏一个色"）。<br>「非背景像素占比 3%~85%」**降为参考信息**（`reference_spec70BandVerdict`），不进门槛——满幅渐变是合法设计（实测 select 屏 100%、旧口径必然误判） | 必过 |
| V10 | 玩法回归：`qa/e2e.mjs`、`qa/e2e3d.mjs`、`qa/adventure.mjs` 退出码全 0 | 必过 |
| V11a | **长任务门禁（环境无关）**：本屏"安静下来之后"的稳定期里，无 >200ms 长任务。加载期长任务单列 `loadJank` 信息项，不参与判定 | 0 个 |
| V11b | **帧率（分模式）**：`renderMode=2d` 静默后连采 3 次取最好，须 ≥ 50fps；`renderMode=3d` 只作信息项（headless 软件光栅化不代表真机）。探索模式自带 3D 渲染器、`__bn.mode('2d')` 关不掉 → 该屏记 `gate: none(不适用)` | 2D ≥ 50fps |

**门禁以外的诚实限制**（每轮报告必须列出）：纯审美、`:hover`/`:active` 态、多断点（除 1440 抽测）、真机 GPU 帧率、触屏手势、屏幕阅读器语义。


### 7.2 变更纪律

- 一处改动只落在一个 owner 的文件域内（见 §8）；跨域改动先在任务板留言。
- 每个 owner 交付时必须附 `模拟数据 → 截图 → 判据 JSON` 三件套。
- Lead 做最终合并验收，跑 V1–V11 全量。

---

## 8. 文件域归属（并行期严格，防互踩）

| Owner | 可写 | 只读 |
|---|---|---|
| **Lead** | `docs/UI_REDESIGN_SPEC.md`、`ui/tokens.css`、`index.html`、`main.js`、`README.md` | 全部 |
| **ui-core** | `ui/base.css`、`ui/components.css`、`ui/hud.css`、`ui.js` | `ui/tokens.css`、`index.html` |
| **ui-screens** | `ui/screens.css`、`ui/shell.js` | `ui/tokens.css`、`ui/base.css`、`main.js` |
| **adv-ui** | `adventure/adventure-ui.css`、`adventure/{dialogue,inventory,endings,index,ui3d,rhythm_stage,boss_stage}.js` | `ui/tokens.css`、`ui/components.css` |
| **art** | `assets/ui2/**`、`tools/ui2_*.py`、`tools/ui2_jobs*.json`、`tools/ai2d.config.json` | `tools/cutout_alpha.py`、`assets/ui/**` |
| **qa** | `qa/ui_verify.mjs`、`qa/ui_shots.mjs`、`qa/shots/ui2/**`、`docs/UI_验收报告.md` | 全部 |

**共同约定**
1. CSS 入口顺序固定（`index.html` 里）：`tokens.css → base.css → components.css → hud.css → screens.css → adventure-ui.css`。
2. 新增 class 前缀：`u-`（原子）、`c-`（组件）、`s-`（屏幕）、`adv-`（冒险）。
3. 交付前自测：`node qa/ui_verify.mjs --screens=你负责的屏幕名`。
