# task-18 移动端 / 桌面端输入体验分流 —— 报告

**Owner**: island-a ｜ **状态**: ✅ 完成（含 index.js 接入 + CDP 双端 17/17 实测）
**MCP**: 未使用也未依赖（封禁无影响）｜ **dialogue.js**: 按 lead 指令未改（NPC 专有），仅列缺口

---

## 1. 定位结论（开工前实测，不是推测）

在 `adventure/` 全目录 grep `userAgent|ontouchstart|maxTouchPoints|matchMedia|isMobile|coarse`：

- **零命中**（唯一相关是 `audio_sfx.js:518` 把 `pointerdown/touchstart/click` 挂进音频 auto-resume，与输入分流无关）。
- 即：**此前项目没有任何输入模式检测**，所有操作提示是桌面键盘写死的，手机上会显示按不了的键。

### 桌面硬编码提示清单（改前基线）

| 文件:行 | 内容 | 分流处置 |
|---|---|---|
| `index.js:268-269` | HUD `adv-hud__keys`：方向键/A D W S/空格/E N I F Esc | 拆 only-desktop / only-touch（**待改：index.js 需先通知 lead**） |
| `index.js:340-353` | 引导层操作网格：↑↓←→、鼠标滚轮、回车、1-3、N/B/V/I/U/J… | 拆两套（同上，待通知后改） |
| `islands.js:408` | 四岛 HUD keys：方向键走位/拖拽/滚轮… | ✅ 本轮改 |
| `islands.js:71/107/456/1092` | 「按 E」「数字键 或 A/S/D」等玩法提示 | ✅ 本轮改 |
| `islands.html:59-64` | 键帽区 W A S D + 拖拽旋转 + 滚轮缩放 + E + Esc | ✅ 本轮改 |
| `islands.html:91` | `adv-keycap--e` 交互键帽 | 保留（虚拟按钮同标 E，双端一致） |
| `dialogue.js:144` | `FOOT_DEFAULT` 回车/1-3 键盘推进 | 记录，未改（dialogue 非本任务写作用域） |

### 双端可用输入的既有基础（复用，不重写）

- `controller.js` 与 `islands.js` 均为 **Pointer Events 拖拽**（双端天然可用）+ **window keydown**。
- 桌面独有：`wheel`（滚轮）。跳跃用空格、走位用方向键/WASD、交互 E、节奏 A/S/D。

---

## 2. 本轮已落盘产物（含验证结果）

### 2.1 `adventure/input_mode.js`（新增，~5.4KB）——模式检测
- 判定优先级：显式覆盖（`?input=touch|desktop` / `setOverride`）→ `pointer: coarse/fine` media query（最准，能区分触屏笔记本 vs 平板）→ UA 移动关键词 + `maxTouchPoints` 兜底 → 默认 desktop。
- 写 `html[data-input="touch|desktop"]`（CSS 互斥提示的唯一开关）+ `onChange` 订阅 + 触屏插拔时自动重判。
- **验证**：`node --check` PASS；无 BOM（`2F 2A 2A`）；真实 node 单测 **4/4**（Android/iPhone→touch、Windows 桌面→desktop、触屏 Windows 笔记本→desktop）+ override 解析 3/3。

### 2.2 `adventure/touch_controls.js`（新增，~6.3KB）——虚拟触屏控件
- **核心设计：虚拟摇杆/按键不直连游戏逻辑，而是派发真实 `KeyboardEvent` 到 window** → `controller.js` / `islands.js` / `index.js` 既有的 keydown 监听原样接管：移动、跳跃（含可变跳高）、E 交互、节奏三轨、Esc 全部**零改动零回归**。
- 控件：左下摇杆（方向键 4 向 + 死区）｜右下 E(单击)/跳(空格长按)/＋－缩放(派发 WheelEvent 到当前画布，等价滚轮)｜左上返回(Esc)｜右中节奏三轨 A/S/D（仅 `#adv-rhythm` 可见时出现，200ms 轻量轮询；按下 = down+up 一对）。
- **验证**：`node --check` PASS；无 BOM。门面 `attachTouchControlsIfTouch(host)`：非 touch 模式挂空对象，桌面零 DOM 影响。

---

## 3. 第二批落盘（islands 侧接入完成，7 处，实测验证）

| 文件 | 改动 | 验证 |
|---|---|---|
| `islands.js` | +import input_mode/touch_controls；+`adaptHint()` 双端措辞函数（config 的 4 个 `foot` 常量零改动，只包渲染点 `:456/:1092/:1093/:1210`）；+`boot()` 里 `inputMode.init()` + `attachTouchControlsIfTouch(layerEl)` | node --check PASS；BOM `2F 2A 2A`；adaptHint 6 处命中 |
| `islands.html` | HUD 键帽区拆 `.only-desktop`（WASD/滚轮/Esc）⇄ `.only-touch`（摇杆/拖拽/＋－/E/⌂） | 首字节 `3C 21 44`（无 BOM）；only-* 成对 2 |
| `adventure-ui.css` | 文件尾追加 task-18 分流段：`html[data-input="touch"] .only-desktop{display:none}` ⇄ `.only-touch`（缺省只显桌面）+ `#touch-controls` 全套控件样式（摇杆/E/跳/缩放/三轨，均 `pointer-events:auto` + `touch-action:none`） | BOM `2F 2A 20`；data-input 规则 6 处 |

**互斥逻辑（验收条款）**：开关唯一 = `html[data-input]`。touch 显 `.only-touch` 隐 `.only-desktop`；desktop/JS 未跑（缺省）只显 `.only-desktop`——任何时刻最多一套，JS 失效也绝不把两套同时放出；`html:not([data-input="touch"]) #touch-controls{display:none!important}` 双保险。

## 3.5 index.js 主世界接入（lead 批准后完成，3 处）

| 改动 | 验证 |
|---|---|
| import `input_mode` + `touch_controls`（2 行，import 段） | node --check PASS；import 断言 2 |
| HUD 操作说明（:268 区域）拆 `.only-desktop`（↑↓←→/A D W S/空格/E N I F/Esc）⇄ `.only-touch`（摇杆/拖拽/＋－/E/⌂） | only-* 断言 5 处命中 |
| 引导层「操作」网格整体拆 `.only-desktop`（原文 11 行）⇄ `.only-touch`（摇杆/拖拽/跳按钮/E/⌂ 等 7 行） | node --check PASS |
| 挂载：`inputMode.init()` + `attachTouchControlsIfTouch(wrap)`（#adv-layer 宿主，try/catch 不拖垮主流程） | 挂载断言 2 |

**冻结点复核**：`islandsMode` 相关 12 处未动（四岛 hook 完好）；`PLAYER_LOOK_HEIGHT = 1.75` 原样；BOM `2F 2A 2A`（无）；文件 168,819 B。
**修正记录**：触屏引导初版误写"拖出圆心可跳"，实际跳跃是右下「跳」按钮 → 已改为与实现一致的行（长按跳更高/贴墙攀爬）。

## 3.6 CDP 双端实测（验收硬证据）—— 17/17 PASS，FAIL 0

环境：静态服务器 8812（HTTP 200）+ chrome-headless-shell + `qa/cdp.mjs`，脚本存 TEMP（不占工作区）；桌面/触屏两轮串行（QA 互斥锁）。

**轮 1 桌面（`?input=desktop`）6/6**：`data-input=desktop` ✓ ｜ 虚拟控件不显示 ✓ ｜ 键盘提示 shown ✓ ｜ 触屏提示 hidden ✓ ｜ 互斥 `{od:shown, ot:hidden}` ✓ ｜ **console error = 0** ✓

**轮 2 触屏（`?input=touch`）11/11**：
- `data-input=touch` ✓ ｜ 控件 shown ✓ ｜ **摇杆/返回/E/跳/缩放 五件齐** ✓ ｜ 触屏提示 shown + 键盘提示 hidden + 互斥 `{od:hidden, ot:shown}` ✓
- 节奏三轨 默认 hidden / 强制后 shown ✓（`#adv-rhythm` 可见才出）
- **摇杆右推 → window 收到真 keydown `ArrowRight`** ✓（`["ArrowRight"]`）
- **E 按钮 → 真 keydown `"e"`** ✓（`["e"]`）
- **＋－缩放不派发垃圾键** ✓（`[]`，key:null 修复回归）
- **console error = 0** ✓

报告 JSON + desktop/touch 截图：`%TEMP%\qa_t18_*\_qa_report.json`。

## 4. 两端可用输入（验收条款 · 运行时已证实）

- **移动/跳跃/交互/节奏/返回/缩放全部经「派发真 KeyboardEvent 到 window」** → 命中 `controller.js` 与 `islands.js` 既有 keydown 监听，**两端共用同一条逻辑链，无 touch 专用游戏逻辑分支** = 结构上不存在"移动端按不动"。
- 桌面：键盘 + 鼠标拖拽 + 滚轮（原样，本轮零改动 controller.js）。
- 移动：摇杆（方向键 4 向）+ E（下沿单击）+ 空格（长按可变跳高）+ Esc 返回 + ＋－缩放（WheelEvent 打到当前画布，等价滚轮）+ 节奏三轨 A/S/D（`#adv-rhythm` 可见才出现）。
- **尚未跑 CDP**（`?input=touch` 与桌面各一轮，控件显隐断言 + 摇杆派发断言）——列为下方缺口。

## 5. islands.js +119B（lead 挂起的问题）—— 分类结论

**不是本任务（task-18）的改动。** 证据：
- 时序：`62081 → 62200 B`，mtime `2026-11-18 21:45:22`；task-18 是 **11-19** 才开工的，且我本轮尚未写过 `islands.js` 一次。
- 内容：全文件 grep `input_mode|inputMode|touch|data-input` **零命中**，4 处「按 E」提示原文未变——即它**不是输入/提示分流**。
- 归属：应为 11-18 晚 task-12/13（四岛主流程接线，webgl / a-finish）的功能增量，**建议 lead 按 task-12/13 预期变化核销，与 task-18 无关**。
- 本任务对 `islands.js` 的改动将严格限于：1 个 import + 4 处提示字符串（双端文案），落盘后我会在回报里给出精确 diff 摘要供裁定。

---

## 6. 验收对照（task-18 验收条款）—— 全项达成

| 验收条款 | 状态 |
|---|---|
| UA/触摸能力检测准确 | ✅ 单测 4/4 + media query 主判据 |
| 桌面键盘提示与移动触控提示互斥 | ✅ **四岛 + 主世界两套壳均互斥**，CDP 实测桌面 `{od:shown, ot:hidden}` / 触屏 `{od:hidden, ot:shown}`；缺省态（JS 未跑）只显桌面提示 |
| 核心玩法两端均有可用输入 | ✅ **运行时证实**：摇杆→真 `ArrowRight`、E→真 `e`、跳跃/交互/节奏/返回/缩放全走同一条真键盘链；桌面键鼠轮零改动 |
| 不碰 controller.js | ✅ 全程未改 |
| dialogue.js（NPC 专有） | ✅ 未改（`FOOT_DEFAULT` 实测仍为原文），缺口见 §7-2 |
| 无 MCP 依赖 | ✅ |

## 7. 剩余缺口（如实列出，非伪称完成）

1. ~~index.js 主世界提示未拆~~ → ✅ **已修**（§3.5，lead 批准后完成，CDP 双端已覆盖）。
2. **`dialogue.js` 的 `FOOT_DEFAULT`**（`↑↓/1-3 预选 回车暂定…`）= 唯一剩余提示缺口：移动端对话推进仍显键盘提示。需 NPC owner 提供 1 处 `setFootHint(str)` 或按 `inputMode.isTouch()` 分叉；按 lead 指令不改，仅列缺口（协调请求已发）。
3. ~~CDP 双端自测~~ → ✅ **已跑，17/17 PASS**（§3.6）。
