# 移动端输入改造规格（MOBILE_TOUCH_SPEC.md）

> 目标：移动端（input=touch）**去除所有物理键盘依赖**，全部操作改由界面上的**半透明虚拟按键**完成，
> 参考 Kotlin 移动端游戏设计（圆角、半透明、按压反馈、防误触）。
> 桌面端（desktop）键盘玩法不变。只改**根目录源文件**；部署包由 workbuddy 重新部署时同步。

## 一、全局键盘门禁（adventure/input_mode.js）

在既有 `inputMode` 单例上扩展：

- 当模式为 `touch` 时，在 `window` 注册 **capture 阶段** `keydown`/`keyup` 监听：
  `e.preventDefault()` + `e.stopPropagation()`，使任何既有键盘监听（main.js / ui.js /
  adventure/controller.js / islands.js 等）都收不到**物理键盘**事件。
- 当模式为 `desktop` 时不挂门禁。
- 用一个全局 flag `synthetic`：**只有本项目的虚拟按键层派发的合成事件**（`e.__synthetic=true`）
  才放行；真实物理键盘（`isTrusted===true`）在 touch 模式下全部拦截。
  提供：`inputMode.pauseKeyboard(bool)`（开/关门禁）、`inputMode.isKeyboardGated()`、`inputMode.signalSynthetic(bool)`（窗口期置位，供派发合成事件的模块用）。
- 门禁随 `inputMode` 的模式变化自动开/关（模式变更回调里同步）。
- 与既有 `html[data-input="touch"]` 属性保持同源。

> 实现要点：真实键盘事件 `isTrusted===true`；合成事件 `isTrusted===false` 且可由代码置 `__synthetic`。
> 判定：`e.__synthetic === true` 才放行，否则在 touch 模式一律拦截。

## 二、顶层音游虚拟按键层（index.html + main.js + ui/touch.css）

仅 `html[data-input="touch"]` 时显示；桌面隐藏。半透明、圆角、按压态。

**按键 → 直接调用 main.js 函数（不派发键盘事件）：**

| 按键 | 动作 | 调用 |
|---|---|---|
| 4 轨 D/F/J/K | 命中所落轨道 | `handleLanePress(lane, audioCtx.currentTime, true)` / 抬起 `releaseHold(lane, corrected(audioCtx.currentTime) - songStart)` |
| 滑动 ←↑→↓ | 滑动音符 | `handleSlide(dir, audioCtx.currentTime)`（若保留舞台 swipe 则按键可选） |
| 暂停 ❚❚ | 暂停 | `togglePause()` |
| 重开 ⟳ | 重来一局 | `startGame()` |
| 抗议 ✕ | NPC 抗议 | `ui.protest()` |
| 隐藏曲 ♪ | 请求隐藏曲 | `doRequestChart()` |
| 徽章 ✦ | 讨要徽章 | `doRequestGem()` |

**main.js 事实签名（以此为准）：**
- `LANE_COUNT = 4`；`KEY_TO_LANE = {d:0, f:1, j:2, k:3}`；`SLIDE_KEYS = {ArrowLeft:'left',ArrowRight:'right',ArrowUp:'up',ArrowDown:'down'}`
- `handleLanePress(lane, pressTime, skipSwipeNotes=false)`（main.js:893）
- `handleSlide(dir, pressTime, laneFilter=null)`（main.js:919）
- `releaseHold(lane, time)`（main.js:943）
- `togglePause(force)`（main.js:1226）
- `doRequestChart()`（main.js:715）、`doRequestGem()`（main.js:758）
- `startGame(opts={})`（main.js:513）
- `ui.protest()`：`initUI` 的 hooks 里 `protest`（main.js:212），调用 `ui.protest()` 即可触发 NPC 抗议
- 长按（hold）键需「按下=press、抬起=release」两段；单点（tap）键一次 press+release。

**结构**：`index.html` 在 `<section id="stage">` 内新增 `#touch-keys` 根节点（或由 main.js 动态创建，
避免干扰既有结构）。CSS 放 `ui/touch.css`，在 `index.html` 的 `adventure-ui.css` 之后引入。

## 三、冒险模式 touch_controls.js 重构（adventure/touch_controls.js）

当前实现（task-18）向 window 派发合成 KeyboardEvent，由 controller/island 监听接管。
配合键盘门禁后，改为：

- **移动/跳跃**：controller 暴露 `press(k)`/`release(k)`（adventure/controller.js:434-447），
  摇杆与跳跃键直接调 `controller.press('ArrowUp')` / `controller.release('ArrowUp')` / `press(' ')`。
  `touch_controls.js` 需要拿到当前 controller 实例 —— 通过 `window.__adv`（adventure/index.js 挂的全局，
  见 main.js:611 `window.__adv`）。需先确认 `__adv` 暴露 controller 的 API（否则加一个访问器）。
- **交互 E / 返回 Esc / 节奏 A/S/D**：分别对应 island_scenes.js / islands.js / rhythm_stage.js 的
  keydown 处理。优先找各层的「直接方法」（如 `islandDialogue.next()/move()/close()`、rhythm `hit(lane)`）。
- 若某些动作无法无侵入直接调用，退路：仍派发合成 KeyboardEvent，但置 `e.__synthetic=true`，
  键盘门禁会放行它（见规格一）。

## 四、半透明 Kotlin 风格 CSS（ui/touch.css）

- 圆角、半透明（毛玻璃冷玻璃/琥珀，用 tokens.css 变量）、按压 `:active` 反馈、`touch-action:none`、
  `-webkit-user-select:none`、`user-select:none`、`-webkit-tap-highlight-color:transparent`。
- 尺寸按触屏：最小 44×44px 可点区，4 轨在底部横排、元操作在右上角等。
- 只在 `html[data-input="touch"]` 显示（`html[data-input="touch"] .touch-...`）。

## 五、验收 / 冒烟

- `?input=touch` 打开：真实键盘按下 D/F/J/K 不触发玩法；虚拟 4 轨按键可命中。
- 暂停/重开/抗议/隐藏/徽章按键可用。
- 冒险模式摇杆动角色、跳跃可用。
- 桌面 `?input=desktop` 或自动检测桌面：键盘照常。
- 改动写入 智能体协作留言板.md，标注 workbuddy 重新部署需同步部署包。

## 关键文件与行号锚点
- adventure/input_mode.js（键盘门禁）
- main.js:38-42（LANE_COUNT/KEY_TO_LANE/SLIDE_KEYS）、513/715/758/893/919/943/1226（可调函数）、212（ui.protest）
- index.html（#stage 结构、footer 提示、device-mode.js 文本）
- ui/touch.css（新建）
- ui/device-mode.js:20（手机端操作提示文案）
- adventure/touch_controls.js、adventure/controller.js:434-447（press/release）
- 智能体协作留言板.md（部署说明）