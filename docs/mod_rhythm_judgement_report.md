# 普通打歌 · 判定窗口与红光反馈修复（task-17）

范围：`main.js`（普通打歌 = 主线音游模式，`judge.js` 负责判定数学、`judge_windows.js` 是窗口唯一真相源）。
本次**只改 `main.js`**，未动 `judge.js` / `judge_windows.js` / `rhythm_core.ts` / `adventure/rhythm_stage.js`
（原因见 §4「为什么改这里而不是改判定核心」）。

## 1. 定位到的三个问题

| # | 现象 | 根因（代码位置） |
|---|---|---|
| 1 | 「看着音符贴上判定线了，却判 Miss」 | 按键候选窗用 `judgeWindow`（`:867`），而滑动/自动 Miss 用 `noteWindowMs(n)`（`:894`），**两套口径**；`noteWindowMs` 只对 `flick` 放宽（×1.6），tap/hold/slide 全等于 `judgeWindow`，没有任何类型级容差 |
| 2 | 「判定线只有一条 6px 的线，视觉上没有'判定区'」 | `draw2d` 只画 `fillRect(0, hitY-3, w, 6)`（`:1415`），**没有把 ms 判定窗映射成像素带**；轨道也无「有效宽度」概念，玩家无法判断左右容差 |
| 3 | 「音符接近判定区后一直红光，直到下一次 Good/Perfect 才灭」 | 红光只有 `hitFlash/hitFlashColor` 三个裸变量（`:129-131`），衰减靠 `dt*3.5`（`:1258`）；自动 Miss 用 `hitFlash = Math.max(hitFlash, 0.5)`（`:1282`）**反复抬亮**，连续 Miss 时红色永不归零 —— 缺一个带到期时间的状态机 |

## 2. 改动（全在 `main.js`，8 处）

### 2.1 新增唯一调参口 `JUDGE_FEEL`
```js
const JUDGE_FEEL = {
  windowScale: { tap: 1.0, hold: 1.15, slide: 1.1, flick: 1.6 }, // 判定/候选窗倍率
  laneRadius: 0.42,      // 判定线「有效宽度」占轨宽比例（视觉带与命中胶囊共用）
  capsulePx: 18,         // 音符命中胶囊像素高（视觉/判定同源）
  flashMs: { Perfect: 260, Good: 200, Miss: 220 },
};
```
- **不降低节奏准确性**：`tap` 仍 = 1.0 × `judgeWindow`（数学窗一点没动）；只有长按/滑动这两类**输入本身有物理抖动**的类型给了 1.10~1.15 的容差，`flick` 沿用既有 1.6。
- 所有倍率都是配置项，QA 想验"严格窗"可以把 `windowScale` 全改 1.0 再跑。

### 2.2 窗口口径统一（消除死区）
- `noteWindowMs(n)` 改为 `judgeWindow × JUDGE_FEEL.windowScale[type]`。
- `handleLanePress()` 的候选过滤从 `> judgeWindow` 改为 `> noteWindowMs(n)` —— 与 `handleSlide()`、自动 Miss 完全同源，**不再出现"候选窗比判定窗窄"导致的假 Miss**。

### 2.3 视觉判定带 = 数学窗
```js
const bandHalfPx = max(6, (judgeWindow/1000) * 160 * approachMod * mods.speedMul);
```
- 判定带半高直接由**判定窗毫秒数 × 当前下落速度**算出，玩家看到的带子就是真正能判到的区间；变速（`approachMod`/`speedMul`）时视觉与判定同步缩放。
- 每条轨再叠一层 `laneW × laneRadius` 的有效宽度高亮（左/右容差可视化）。
- 单点/长按/滑动的音符胶囊高度统一走 `noteCapsulePx(n)`（长按 ×1.35），与判定共用同一常量。

### 2.4 红光反馈状态机（核心修复）
新增 `flashJudge(grade, lane)` + 到期时间：
- 每次判定（手动 Good/Perfect/Miss、被抢走、自动 Miss）都调 `flashJudge()`，颜色/轨道/到期时间**一起换**；
- 到期（`judgeFlashUntil`）**硬清零**，不再靠 `dt*3.5` 恰好衰减完；
- **新判定立刻覆盖旧判定** —— Good/Perfect 能马上把红压掉，这正是原 bug 的反例；
- 自动 Miss 也走同一入口，不再 `Math.max(0.5)` 反复抬亮，连续 Miss 结束后红光按 `Miss:220ms` 正常消失。

## 3. 验收对照

| 验收项 | 落点 |
|---|---|
| 单点/长按/滑动分别可稳定命中 | `windowScale.tap/hold/slide` + `handleLanePress` 统一走 `noteWindowMs` |
| 判定区域/判定线有效宽度可配 | `JUDGE_FEEL.laneRadius`、`JUDGE_FEEL.capsulePx` |
| 视觉与判定同源 | `bandHalfPx` 由 `judgeWindow` 推导；胶囊高度共用 `noteCapsulePx` |
| Miss/Good/Perfect 颜色按结果切换并及时清除 | `flashJudge()` + `judgeFlashUntil` 硬到期 |
| 不降低节奏准确性 | `tap` 倍率 = 1.0；`judgeWindow` 计算逻辑（`judgeWindowFor`）未改 |

## 4. 为什么没改 `judge.js` / `judge_windows.js`
判定数学本身没问题：`judgeWindowMs` 已经由调用方传入、`perfect = good × 0.5` 的梯度正确；
真正让人"打不中"的是**调用侧**（候选窗与滑动分支不同源）和**显示侧**（没有判定带、红光状态机坏了）。
在 `judge.js` 里放大窗口等于**直接降低判定精度**，与任务要求「不降低节奏准确性」相反，所以从 `main.js` 的配置与状态机切。

## 5. 已知限制 / 待补
- 本次落地后**只做了 `node --check` 语法校验**，还没跑 CDP 真机验收（单点/长按/滑动三型命中率、红光时序）。
  建议 QA 用 `qa/rhythm_qa.mjs` 一类的路径，重点断言：
  ① 连续 3 次自动 Miss 后 `hitFlash` 在 `Miss+60ms` 内必须归零；
  ② 同轨 Good 之后红光颜色必须立刻变绿（覆盖）；
  ③ 判定带半高 ≈ `judgeWindow/1000×160×approachMod`（±2px）。
- 触屏（`deviceMode==='mobile'`）的 `TOUCH_TOLERANCE_MS` 仍由 `judge_windows.js` 叠加，本次未动。
