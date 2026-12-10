# 普通打歌 · 判定与输入反馈 独立验收报告（task-22）

> 交付物：`qa/mod_rhythm/`（独立测试夹具）+ 本报告。
> **约束遵守：没有修改任何实现文件**（`judge.js` / `judge_windows.js` / `main.js` / `adventure/rhythm_stage.js` / `rhythm_core.ts` 全部只读）。
> 状态口径：`PASS` / `FAIL` / `NOT_IMPLEMENTED`（还没做，不算做错）/ `INFO`（只记录）。

## 0. 一句话结论

**判定数学（judge.js + judge_windows.js）全绿：32 项检查 PASS 28 / FAIL 0 / NOT_IMPLEMENTED 1 / INFO 3**；
未落地的只有「音符级红光」这一种反馈形态（`S2c`，属 task-17 范围），其余验收项静态闭合。
**运行时未观测**（视觉命中区 == 判定宽度、红光解除时点、真机触控容差）——见 §5，不建议当成已验收。

## 1. 怎么跑

```powershell
node qa/mod_rhythm/run_all.mjs           # 人类可读表格
node qa/mod_rhythm/run_all.mjs --json    # 机读（同时写 qa/mod_rhythm/_last_run.json）
```

- 退出码：`0` = 无 FAIL；`1` = 有 FAIL（`NOT_IMPLEMENTED` / `INFO` 不算失败）。
- 纯 Node，**不需要浏览器 / CDP / 服务器**（被测的判定层是零 DOM 的纯 ESM）。
- 需要 Node 18+（用到 `node:fs`、ESM、`import.meta.url`）。

## 2. 夹具结构（为什么分两层）

| 文件 | 管什么 | 为什么这么切 |
|---|---|---|
| `qa/mod_rhythm/judge_fixture.mjs` | 判定**数学**：窗口派生、三档边界、音符类型修正、计分/连击/血量/准确率、键盘vs触控 | `judge.js` 与 `judge_windows.js` 都是**纯 ESM、零 DOM**，可以在 Node 里直接 import，不需要 CDP。这是本任务最值钱的部分：判定数学可被确定性回归。 |
| `qa/mod_rhythm/static_contract.mjs` | 输入层/反馈层的**静态契约**：胶囊命中区可配置性、反馈清除闭环、输入模式分叉、窗口单一真相源 | 这些只有在真实 UI 层才"体现"，但可以用"只读取证 + 行号"锁定结构，避免为了测它去改实现或依赖浏览器。 |
| `qa/mod_rhythm/run_all.mjs` | 汇总 + 退出码 + `_last_run.json` | CI 友好。 |

与已有夹具的关系（**不重复、只叠加**）：

- `qa/judge_window.mjs`、`qa/judge_windows_contract.mjs` 已存在，覆盖的是窗口契约的一部分；
- 本任务新增的是**边界值本身/边界±ε/无死区扫描、音符类型（hold/slide/flick）修正、GameState 计分与血量、输入模式差异、以及输入/反馈层静态契约**，那两块旧夹具没有覆盖。
- 两边都保留，互不覆盖；如果将来要合并，建议以本夹具的 case 表为骨架。

## 3. 覆盖矩阵（32 项）

### 3.1 判定数学（`judge_fixture.mjs`，25 项 → 23 PASS / 2 INFO）

| 组 | 验证内容 | 结果 |
|---|---|---|
| A1 | 窗口契约 `good > perfect > 0`（main / adventure / boss / npc×3） | PASS |
| A2 | 非 1:2 档位（boss 3.2/3.6、expert 42/85）**是否有源码声明**为设计选择 | PASS（`judge_windows.js:18` 明确"perfect/good 可独立给值"） |
| A2b | judge.js 派生规则 `Perfect = 传入 Good 窗 × 0.5`（三档） | PASS |
| A3 | 难度档单调收窄（tutorial 150 → expert 85） | PASS |
| A4 | 触控容差 `mobile = desktop + 10ms`（15 组档位/少女组合） | PASS |
| A5 | `BASE_WINDOWS`(25/50ms) 是缺省唯一基准 | PASS |
| A6 | 移动端 Perfect 容差未叠加（`TOUCH_TOLERANCE_MS.perfect` 定义了但没用） | INFO |
| B1 | 三档边界：`0 / ±Perfect / ±Good / 越界`（4 组窗口 × 7 用例） | PASS |
| B2 | 无死区：`|Δ| ≤ Good` 内 41 点扫描不出现 Miss（4 窗） | PASS |
| B3 | 时间对称：早按/晚按同判 | PASS |
| C1 | 契约：`judgeNote` 不消费 `lane`（lane 匹配是调用方职责） | PASS（含证据与警示） |
| C2 | 三轨独立判定：同刻三轨各判 Perfect，互不串味 | PASS |
| C3 | 判定层不含胶囊半径字段 | INFO |
| D1 | Hold：早松过量→Miss、轻微早松→降级 Good、按时→Perfect | PASS |
| D2 | Slide：方向不符/无方向→Miss、同向→非 Miss | PASS |
| D3 | Flick 放宽倍率：Perfect=0.7×、Good=1.6×（含边界±1ms） | PASS |
| D4 | Flick 方向不符→Miss | PASS |
| E1 | Perfect 计分 + 连击 +1 | PASS |
| E2 | Miss 清空 combo 与评级日志 | PASS |
| E3 | 血量上限钳制 1（20 连 Perfect） | PASS |
| E4 | 血量归零触发 `onFail`（连续 Miss，约 19 次见底） | PASS |
| E5 | 准确率 `(Perfect + Good×0.5)/总数` | PASS |
| F1 | 键盘/触控差异**只**来自 deviceMode 容差（normal/luxi 108→118ms） | PASS |
| F2 | 两种输入共用同一判定函数（无两套判定数学） | PASS |

### 3.2 输入层/反馈层静态契约（`static_contract.mjs`，7 项 → 5 PASS / 1 NI / 1 INFO）

| 组 | 验证内容 | 结果 |
|---|---|---|
| S1 | 三轨胶囊/命中区**可配置**（命名常量） | **PASS**：`main.js` 已有 `laneRadius: 0.42`, `capsulePx: 18`（随 task-17 落盘同步变绿；首轮跑时这两行还不存在，当时的判定是 NOT_IMPLEMENTED） |
| S2a | adventure 打歌闪字：`judgeFlashT` 设置→递减→清除 + 语义 class `is-<kind>` | PASS |
| S2b | 普通打歌判定反馈：写入 → 下一轮清空（不粘屏）+ 气泡出口 | PASS |
| S2c | 音符级红/绿状态类成对（防"一直红到结束"） | **NOT_IMPLEMENTED**：`main.js` 目前没有音符级 `is-miss/is-good/is-perfect` 类 → 该反馈形态尚未落地（task-17 范围） |
| S3a | 键盘与指针两条独立入口同时存在 | PASS |
| S3b | `deviceMode` 来源明确（tutorialMode 或 `body.dataset.deviceMode`） | PASS |
| S3c | 移动端不出现键盘提示（文案受 deviceMode 分叉） | PASS（当前无"按 X 键"硬文案） |
| S4 | 判定窗口单一真相源 | INFO：`rhythm_core.ts` 自带第二套 25/50ms，但**无任何运行时文件 import 它**（`judge.js` 头注释"移植自 rhythm_core.ts"）→ 参考实现，风险是"文档级双源" |

## 4. 过程中修正的两个**夹具自身缺陷**（值得记档）

判据写错比实现写错更危险，因为会给出与事实不符的信号。本次抓到两处：

1. **假红（判据过严）**：初版 `A1/A2` 要求"所有档位 Perfect == Good×0.5"，于是把 `boss(80/180)` 与 `expert(42/85)` 判成 FAIL。
   实际 `judge_windows.js:18` 明确写着"perfect/good **可独立给值**，以容纳 boss 那种内部梯度 ≠ 1:2 的档位"。
   → 改为：**偏离 1:2 的档位必须有源码声明**（有声明=PASS，无声明=FAIL），并另加 `A2b` 锁死 judge.js 层的派生规则。
2. **假绿（判据过松）**：`S2c` 初版用 `/\.red/` 找"红光"，结果命中的是 `array.reduce(`，把"根本没实现"报成了 PASS。
   → 改为类名级判据（`classList.add/remove('is-miss'…)`、`note*.className=…is-`），并明确三分支：无置红=NOT_IMPLEMENTED、有置红无清红=FAIL、成对=PASS。

这两条印证了项目里"假 PASS 与假 FAIL 是同一类错误"的判断，夹具已按此口径加固。

## 5. 未观测项（不要当成已验收）

| 项 | 为什么没验 | 建议验法 |
|---|---|---|
| 视觉命中区宽度 == 判定宽度 | 静态只能证明常量存在，不能证明同一常量同时驱动"画音符"与"选音符" | CDP：同 Δ 下逐 px 移动指针，找命中/不命中的分界，与 `laneRadius/capsulePx` 换算比对 |
| 音符红光"亮到 Good/Perfect 才灭"的**时点** | 该反馈形态尚未落地（S2c） | task-17 落地后，用本夹具 S2c 转 PASS + CDP 采样 class 时序 |
| 真机触控容差 | 无移动端 UA/触控设备 | CDP `Emulation.setDeviceMetricsOverride` + `dataset.deviceMode='mobile'` 跑一遍 F1 |
| 三轨胶囊在**斜向**滑动（slide/flick）时的实际判定 | judge.js 只吃方向字符串，几何在输入层 | 输入层几何单测（需要 main.js 暴露 pick 函数） |

## 6. 给下游的建议（不改实现，只提建议）

1. `S4` 的"文档级双源"：`rhythm_core.ts` 建议在文件头加一行"⚠ 历史参考实现，运行时以 judge.js/judge_windows.js 为准"，成本一行、收益是防止后人照它改窗口。
2. `A6`：`TOUCH_TOLERANCE_MS.perfect=5` 定义了但 `judgeWindowFor()` 只加 `good`；因为 judge.js 的 Perfect 恒为 Good×0.5，移动端 Perfect 会被动 +5ms。若产品上不想放大 Perfect，需要显式处理（属设计决策，故只记录）。
3. `S2c` 落地时**务必置红/清红成对**，本夹具会在下一次运行自动检查；若只加置红会立刻转 FAIL。

## 7. 复现与结果留存

- 结果文件：`qa/mod_rhythm/_last_run.json`（含 `generatedAt`、每项 status/detail、FAIL 明细）。
- 本报告数据来自 `2026-11-19` 一次运行：`合计 32 项：PASS 28 · FAIL 0 · NOT_IMPLEMENTED 1 · INFO 3`。
- 注意：`main.js` 正被 task-17 并发改动，**行号会漂移**；夹具所有静态检查都是"按模式匹配+行号取证"，不写死行号，重跑即最新状态。
