# Phase 6 回归对照清单（webgl 接入四岛 → adventure 主流程）

> **基线产物**：`qa/_baseline_phase6.json`（快照 `2026-11-18T16:30:32+08:00`，8,022 B）
> **用途**：webgl 交付后逐项对照。**基线抓取为只读**，未修改任何被审文件。
> **判定原则**：改前改后比 sha256 / 字节数 / 数组长度 / key 集合；**任何「必须不变」项变了 = 回归失败**。

---

## 0. 基线速览（冻结值）

| 项 | 基线值 |
|---|---|
| `adventure/world.js`（含 ISLANDS） | 33,481 B · sha256 `898e44b6…` |
| ├ `ISLANDS` 数组长度 | **7**（`home, low, mid, west, east, high, tower`） |
| `adventure/index.js` | ~~156,206 B · sha256 `123cdab9…`~~ → **已 rebase：160,088 B · `b052627a…`**（16:47 后外部进程改写，详见 §6） |
| `index.html`（根，共改页） | 19,053 B · sha256 `76cf4106…` · **85 个 DOM id** |
| `adventure/save.js` | 32,851 B · sha256 `de2987ec…` |
| ├ `NS` / `SAVE_VERSION` | `bn_adv_save_v2` / `2` |
| ├ payload 键 | `version, createdAt, updatedAt, data, meta` |
| ├ `data` 二级键 | **10 个**：`dialogue.flags`、`dialogue.memory`、`dialogue.stats`、`emotion.state`、`inventory.counts`、`inventory.taken`、`parkour.clues`、`parkour.courses`、`parkour.respawn`、`rhythm.seen` |
| `adventure/islands.js` | 62,081 B · sha256 `6de21a70…`（webgl **承诺不重写**） |
| 4 岛 GLB（源版） | A 63,715,296 B · B 46,121,572 B · C 50,836,452 B · D 49,932,120 B |
| 4 岛 web 版 | A 8,863,636 B · B 5,824,628 B · C 6,130,856 B · D 9,925,952 B |
| airwall「7 座岛」断言位置 | `qa/airwall_qa.mjs:69` `check('世界有 7 座岛', islands.length === 7, …)` |

> **注意**：本次冻结的资产字节数与我 12:53 那轮审计不同（当时 A=61.60 MiB，现 60.76 MiB；web A 8.18→8.45 MiB），说明**中间有人重导过资产**。基线一律以 **16:30 当前态**为准；只要 webgl 不改资产，这些值就该原样保持。
>
> **mtime 不可信、以 sha256 为准**：`adventure/world.js` 的 mtime 是 `16:48:52`（比抓基线的 16:30 还"未来"），说明有进程用偏移时钟写过文件。因此对照判定**一律用 sha256/字节数，不看 mtime**。抓完基线后我立刻回验过 5 份文件的 hash，全部与基线一致（无漂移）。

---

## 1. 必须不变（变了 = 回归失败）

| # | 检查项 | 基线 | 判定 FAIL 的条件 | 依据 |
|---|---|---|---|---|
| M-1 | `adventure/world.js` 的 `ISLANDS` 数组长度 | **7** | 长度 ≠ 7（**这是 airwall 断言的命门**） | `qa/airwall_qa.mjs:69` `islands.length === 7` |
| M-2 | `ISLANDS` 的 7 个 id 与顺序 | `home, low, mid, west, east, high, tower` | 任一 id 改名/删除/重排 | airwall / parkour / world_extension 都按 id 取岛 |
| M-3 | `adventure/islands.js` 的 sha256 | `6de21a70af5835d1f46fac116dae4d1947f5855ad63fdd1e4c7f0a7ee954bf26` | hash 或字节数（62,081）变化 → **webgl 违约信号**（承诺不重写；允许的例外只能是它自己声明的 bugfix，需显式说明） | 双岛入口复用该文件的 Stage/判定 |
| M-4 | 4 个 `models/scenes/island_*.glb` 字节数 | 见 §0 | 任一字节数变化（= 有人顺手重导了资产） | 资产已冻结，接入不应动 GLB |
| M-5 | 4 个 `models/scenes/web/*.web.glb` 字节数 | 见 §0 | 任一变化 | 同上 |
| M-6 | save 命名空间与版本 | `bn_adv_save_v2` / `SAVE_VERSION=2` | NS 改名或版本号变（会导致老档全失效） | `adventure/save.js` |
| M-7 | save payload 键集合 | `version, createdAt, updatedAt, data, meta` | 增/删/改名 | 导入导出与体积上限都依赖它 |
| M-8 | 既有 10 个 `data` 二级键 | 见 §0 列表 | 任一被删/改名（**新增仅允许 `scenes.state`**，见 §2） | 老存档兼容 |
| M-9 | `index.html` 既有 85 个 DOM id | 见 `qa/_baseline_phase6.json` → `dom.index_html_ids` | 任一 id 被删或改名 | 共改页；settings/account/panel 等控件靠 id 绑定 |
| M-10 | `qa/` 下断言脚本本身 | 未修改 | 任 `qa/*.mjs` 被改动（改断言 = 掩盖回归） | Lead 要求「不可动的断言」 |
| M-11 | `airwall_qa.mjs` 仍能输出「世界有 7 座岛」PASS | 4 处断言点 | 断言点消失或结果变 FAIL | 见 `airwall_islands_assert` |
| M-12 | **四岛锚点接线契约**（art2d 追加，见 §5） | 20 条锚点按 `models/scenes/layout/anchor_wiring.json` 接线 | `node qa/anchor_wiring_qa.mjs` 退出码 ≠ 0（即存在 FAIL） | 判据 `tools/qa_anchor_wiring.py`；规格 `anchor_wiring.json` |

---

## 2. 预期变化（应发生；但要「按预期」发生）

| # | 检查项 | 预期变化 | 判定 FAIL 的条件 |
|---|---|---|---|
| E-1 | `index.html`（根） | sha256 / 字节数**会变**（新增四岛入口或提示） | 若**完全没变** → 说明没接进去，FAIL；若变了但 M-9 的 id 丢 → FAIL |
| E-2 | `adventure/index.js` | sha256 / 字节数**会变**（接线四岛、新增状态机入口） | 若没变 → FAIL（未接线）；若它新增的 DOM id 与既有 85 个冲突 → FAIL |
| E-3 | `adventure/save.js` | sha256 / 字节数**会变**（持久化 `scenes.state`） | 若没变 → FAIL（没做持久化）；若 M-6/M-7/M-8 被破坏 → FAIL |
| E-4 | save `data` 二级键 | **恰好新增 1 个：`scenes.state`**（10 → 11） | 新增 >1 个、或新增的不是 `scenes.state`、或总数变成 12+ → FAIL（防止顺手塞私货） |
| E-5 | `index.html` DOM id 数 | 允许 **85 → 85+N（只增）** | 出现删/改名，或新增 id 与既有重名 |
| E-6 | `adventure/` 新文件 | 允许新增 ≤3 个（以 webgl 交付说明为准，例如 `islands_bridge.js` 之类） | 新增超出声明数量，或新增文件未在其交付说明里列出 |
| E-7 | 运行时观感 | 进 adventure 后四岛可进入/传送不崩 | console error 增加、首屏或主流程原有玩法回退 |

---

## 3. 交付后怎么跑（后验对照步骤）

```powershell
# 1) 重新抓快照到临时文件（不改基线）
<bundled python> -X utf8 C:\Users\pyz86\AppData\Local\Temp\qa_phase6_baseline.py   # 注意：会覆盖基线，正式对照时应改为输出到临时路径
# 2) 对照：sha256 / bytes / ISLANDS 长度 / save keys / DOM id 集合
#    逐项比 qa/_baseline_phase6.json，输出 必须不变 11 项的 PASS/FAIL 与 预期变化 7 项的实际差异
```

> 后验时我会把脚本改成 `--out <临时路径>` 再比对，**不会覆盖基线文件**（基线是证据，覆盖即失效）。

---

## 4. 本轮未做 / 明确不做

- **没有跑完整 QA 套件**（`qa/` 下 200+ 个 .mjs，含 CDP 依赖与会话锁）：按 Lead 指示优先冻结基线，全量回归留到 webgl 交付后一起跑，届时再筛选可用脚本。
- **没有启动浏览器**：本会话 `read_image` 全队不可用，且 CDP 槽位紧张；运行时项（E-7）由 webgl 自测 + 后验抽查覆盖。
- **没有修改任何被审文件**：写作用域仅 `qa/_baseline_phase6.json` 与 `docs/qa_phase6_checklist.md`。

---

## 5. 附：四岛锚点接线契约（art2d 追加，对应 §1 的 M-12）

> 本节为 **art2d 追加**，不改变上文任何既有条目与基线；它把「20 条锚点是否按规格接上」变成可回归的断言。

| 项 | 内容 |
|---|---|
| 规格（唯一真源） | `models/scenes/layout/anchor_wiring.json`（20 条锚点 × 6 列） |
| 人读版 | `docs/islands_anchor_wiring.md` |
| 判据实现 | `tools/qa_anchor_wiring.py`（只读被验文件，不写任何东西） |
| 回归入口 | `qa/anchor_wiring_qa.mjs`（输出套用本仓库 `check(name, cond, detail)` 风格：`airwall_qa.mjs:30-36`、汇总 `:597-602`） |
| 判据自测 | `tools/qa_anchor_wiring_selftest.py`（播种 5 个错误 → 断言 5/5 检出） |
| 结果产物目录 | `qa/shots/anchor_wiring/`（**不占用** webgl 的 `qa/shots/islands_main/`） |

### 怎么跑

```powershell
# 全量 20 条锚点（12 项判据）
node qa/anchor_wiring_qa.mjs

# 只跑「地基」5 项（A1/A2/B1/B2/E1）—— m1 阶段用这个，快且只看坐标契约
node qa/anchor_wiring_qa.mjs --contract

# 机读（贴报告用）
node qa/anchor_wiring_qa.mjs --json

# 判据自身的自测（改动判据后必须先跑这个，否则 PASS 不可信）
<python> tools/qa_anchor_wiring_selftest.py
```

退出码：`0` = 全绿（允许存在 TODO）；`1` = 存在 FAIL。

### 状态语义（重要，别把 TODO 当 PASS）

| 状态 | 含义 | 计入失败吗 |
|---|---|---|
| `PASS` | 已接线且符合契约 | 否 |
| `FAIL` | **已接线但做错**（坐标口径错、tier 错、旗标双生产者、私自新增 save key） | **是** |
| `TODO` | 该里程碑尚未接线（m0/m1 属正常） | 否（只打印提醒） |

### 判据清单（12 项）

| # | 判据 | 为什么要它 |
|---|---|---|
| A1 | `anchorToWorld()` 必须是 `x=pos[0], y=pos[2], z=-pos[1]` | z 不取负会让所有锚点镜像到岛另一侧 |
| A2 | 四岛文件里不得把 anchors 的 `pos` 原值直当 three 坐标 | 最危险的错法；`index.js` 的 `world.islands[].pos` 是合法 three 坐标，已排除 |
| A3 | 是否保留 `world_pos` 交叉校验 | 双口径互证 |
| B1 | triggers 是否引用 `binds.box_three` | 自行换算容易把 y 端点忘了互换 |
| B2 | 四岛文件是否接 `triggers.add`/`createTriggers` 且引用 `trig_isl_*` | 必须只看四岛文件：`index.js` 有 4 处**世界模式**触发器，算进来会得假 PASS |
| C1 | 剧本不得产出进度旗标 | 防双生产者（A 岛曾出过双 `scene_a_open`） |
| C2 | 进度旗标由玩法侧产出 | 解锁时机可控 |
| D1 | inventory 复用既有 `inventory.counts` | 不许新增 save key（对应 M-8） |
| D2 | 未新增 `inventory.*` save key | 同上 |
| D3 | 3 条 needs_hook 现状 | 进度可见 |
| E1 | tier 档位照规格（main/pickup/side/ambient） | 全写 `main` 会让拾取物与主线抢选 |
| F1 | 进岛前必须关闭 `#adv-guide` 指引遮罩 | 该遮罩在 **capture 阶段** `preventDefault + stopPropagation` 吞掉所有按键（实测 `index.js:419` `guideKeyHandler`）→ 不关就是"画面在动、人不动"，极易被误判成架构不成立。判定：遮罩存在但四岛侧无 `dismissGuide()` → **FAIL**（不是 TODO，因为这是"做了会立刻崩"） |
| F2 | `window.__adv` 上必须能读到 `mountIslands` / `islandsDebug` | `index.js` 末尾是 `window.__adv = self`（不是返回的 `api`）；挂载口若只挂在 `api` 上，QA 从全局读会 `undefined`。判定用**花括号配平**取 `self` 对象字面量本体——按固定缩进找结束会吞掉后面的 `api`，从而给出假 PASS |

### m1 阶段实测（2026-11-18，供后验对照）

`node qa/anchor_wiring_qa.mjs --contract` → **A1 PASS · A2 PASS · B1 TODO · B2 TODO · E1 TODO（0 FAIL，退出码 0）**
即坐标地基已对，锚点尚未接线（符合 `islands_integration.js` 的 `phase6-m0` 声明）。

> 追加说明：M-12 与 §5 由 art2d 添加；`qa/` 下既有断言脚本**未改动**，本清单上文 M-1~M-11、E-1~E-7 全部保持原样。

---

## 6. 风险：`adventure/index.js` 存在第三方并发写入（art2d 追加，2026-11-18 17:35）

### 6.1 事实

Lead 于 17:35 发现 **16:47 之后有外部进程（非本项目团队）**修改了仓库：

| 文件 | 变化 | 归属 |
|---|---|---|
| `adventure/index.js` | 158,991 → **160,088 B**；`d9029e16…` → `b052627a…` | ⚠ **外部进程**（不在本团队写作用域） |
| `adventure/controller.js`、`adventure/config.js`、`qa/.qa_slot.json`、`qa/shots/ui2/_verify.json`、`assets/ui2/*`、`docs/UI_验收报告.md` | 有变更 | ⚠ 外部进程 |
| `adventure/world.js` | `898e44b6…` 未变 | 团队基线，安全 |
| `adventure/islands.js` | `6de21a70…` 未变 | 团队基线，安全 |
| `index.html` | `76cf4106…` 未变 | 团队基线，安全 |
| `adventure/save.js` | `de2987ec…` 未变 | 团队基线，安全 |

**已独立复核（art2d，不依赖行号，按语义断言）**：4 个 hook 全部健在且语义未被外部改动破坏——
`frame()` 内 `dt` 与 `last` 仍在四岛早退**之前**推进（`index.js:2262-2263` → 分支 `:2269`）、岛内分支仍 `raf = requestAnimationFrame(frame)` 后 `return`（`:2272-2273`）、`update` 仍包 try/catch（`:2270`）、`onKey` 仍岛内提前 `return`（`:2067`）、`dispose()` 仍先拆四岛（`:2596`）再移除 guide capture 监听（`:2599`）、`window.__adv = self`（`:3226`）且 `self` 字面量内含 `mountIslands`/`unmountIslands`/`islandsDebug`（`:3213-3220`）。

### 6.2 对检查的影响（必须遵守）

| # | 规则 | 原因 |
|---|---|---|
| R-6.1 | **回归对照必须每次现场重算 hash**，不得引用本清单或基线里记录的任何旧值 | 外部进程随时可能再改；旧值 = 过期证据 |
| R-6.2 | **任何按行号定位的检查都不可信** | `index.js` 已从 156,206 涨到 160,088 B，行号整体后移（如 `islandsMode` 2063→2067、`frame` 分支 2265→2269、`dispose` 2573→2596、`api` 3190→3213） |
| R-6.3 | 判据要按**结构/语义**写（花括号配平、handler 名解析、正则匹配语句形态），不按 `:行号` 写 | art2d 的 `tools/qa_anchor_wiring.py` 已按此实现；F2 曾因按固定缩进找 `self` 结尾而给出**假 PASS**，改花括号配平后才正确 |
| R-6.4 | 基线已 rebase，**旧值保留在 `superseded` 字段留痕、不删除** | 需要回查"外部改动前是什么"时有据可依 |

### 6.3 基线 rebase 记录

- `qa/_baseline_phase6.json`：`files["adventure/index.js"]` 已重抓为 **160,088 B / `b052627a7ce86672`**
- 旧值保留在 `files["adventure/index.js"].superseded_baseline`（156,206 B / `123cdab9…`，原 m1 抓取时刻）
- 顶层新增 `superseded`（逐文件 old/new）与 `baseline_rebase`（触发原因、规则、受影响文件）
- `snapshot_at` 保留原始抓取时间 `16:31:47` 作为留痕，新增 `snapshot_at_rebased`
- **原值未删除**：只追加 superseded 说明

---

### 6.4 基线策略变更：从"固定一份"改为"每次终检现场快照"（2026-11-18 20:45，Lead 批准）

**触发**：外部/并行改动已出现 **3 次**（`index.js` 的 sha256 前后变了 3 代），固定一份基线会持续失真。

| 代 | bytes | sha256 | 说明 |
|---|---|---|---|
| gen1 | 156,206 | `123cdab9b950a3b7` | 原始 m1 基线（16:31:47 抓取） |
| gen2 | 160,088 | `b052627a7ce86672` | 第 1 次外部改动后 rebase（16:47 之后外部进程改 `index.js`） |
| gen3 | 160,403 | `c80e2edfc9837ae0` | 第 2 次改动后 rebase（20:39 终检现场快照；来源未确认，可能是并行 agent 或外部进程） |

**新规则（写入 `qa/_baseline_phase6.json` 的 `baseline_policy`）**：

| 概念 | 内容 |
|---|---|
| **基线 ≠ 静态文件** | 基线 = **每次终检时的现场快照** + 一份**必须不变的红线清单** |
| **红线清单（固定，永远不许变）** | `world.js` `898e44b6…` · `islands.js` `6de21a70…` · `index.html` `76cf4106…` · `save.js` `de2987ec…` |
| **红线判定** | 这 4 个文件 hash 变了 = **回归失败**（是违约，不是"漂移"） |
| **允许漂移的文件** | `index.js` / `island_scenes.js` / `islands_integration.js` —— 允许漂移，但**每次终检必须现场重算 hash 并追加到 `supersede_chain`**，旧值不删除 |
| **留痕** | 3 代全部保留在 `files["adventure/index.js"].supersede_chain`，可随时回查任一时刻的形态 |

> 这条判断的要点：**把"必须不变"和"允许变化但需留痕"分开**。前者是契约（红线），后者是过程记录（快照链）。混成一份静态基线，既挡不住真正的违约，又会被正常改动不断打脸。

---

## 7. 判据设计原则：中间态必须给出有意义的信号（art2d 追加，2026-11-18 20:10）

### 7.1 事故：E1 判据过严 → 假红

`E1` 原判据是「**四个档位 main/pickup/side/ambient 必须都出现过**」。
island-a 按 Lead 拍板的 B 方案先只接 **1 条**锚点（`anc_a_metronome`，`tier='main'`），此时场景里本来就不该有 `pickup`/`side`/`ambient` 的锚点 → **E1 报 FAIL**。

这是**判据问题，不是接线问题**：要求"四档齐全"在任何增量中间状态都必然 FAIL，会让增量开发永远红着。
它和之前抓的「**假 PASS**」是**同一类错误**——判据给出的信号与事实不符。

### 7.2 修正后的 E1 判据

| 判定 | 条件 |
|---|---|
| **FAIL** | 出现**非法 tier**（不在 `{main, pickup, side, ambient}` 内，如 `'critical'`）；或已注册锚点的 tier 与 `anchor_wiring.json` 规格**逐条不一致** |
| **PASS** | 已注册锚点的 tier 全部合法且与规格一致 —— **哪怕只有 1 个 `main`** |
| **TODO** | 完全没有 `.register({...})` 调用（尚未接线） |

配套拆分：
- **E1b（提示项，不判 FAIL）**：仅当 `main` 与 `pickup` **并存**时，检查 `pickup` 的 `radius` 是否小于 `main`（防拾取物与主线抢选——这是原判据 "pickup/1.8" 的本意）。两者不并存时记 `SKIP`。
- **E3（新增）**：B 方案＝岛内自建 `createInteraction3D` 实例，必须绑**岛自己的 `scene`/`camera`**，否则交互标签会画到主世界 scene 上（看不见/错位）。这是 B 方案的唯一风险点，Lead 已授权新增。

### 7.3 判据设计新规则

| # | 规则 |
|---|---|
| R-7.1 | **判据必须能在里程碑中间态给出有意义的信号**，不能只在"全部完工"时才绿。中间态的正确输出是 `PASS`（已做的部分对不对）或 `TODO`（还没做），**不该是 `FAIL`** |
| R-7.2 | `FAIL` 只保留给「**做了但做错**」：非法值、与规格不一致、语义破坏。**"没做全"不是错误** |
| R-7.3 | 判据的严格程度要随**规格里的状态**走（例如按 `anchor_wiring.json` 里每条锚点自己的 `tier` 比对），不要按"全集齐全"走 |
| R-7.4 | 每加/改一条判据，**自测必须同时覆盖"能检出错误"与"不误判合法中间态"两个方向**（本项目 `tools/qa_anchor_wiring_selftest.py` 已实现：8 个错误播种 + 1 个正向回归用例） |

### 7.4 当前判据规模与状态（2026-11-18 20:10）

- 判据总数 **16 项**（含 1 项 `SKIP` 提示项 E1b）
- 实测：**PASS 11 · FAIL 0 · TODO 5**（TODO 均为 B/C/D 岛锚点尚未接线，符合当前进度）
- 自测：**8/8 错误全检出** + **正向回归（只接 1 条 main 不误判）PASS**

---

## 8. B1/B2 的静态调用链核验（art2d，2026-11-18 20:50）

B1/B2 是**静态判据**，只能证明"代码里用了 `box_three`、调了 `createTriggers`"，**不能证明运行时会触发**。
为把风险说清楚，art2d 逐环追了这条链，结论：**静态链路闭合，仅缺运行时观测**。

| 环 | 位置 | 内容 | 结论 |
|---|---|---|---|
| ① | `index.js:2271` | `frame()` 岛内分支：`try { islandsMode.update(dt) } catch` → `render` → `requestAnimationFrame(frame)` → `return` | 存在且每帧执行（rAF 重注册） |
| ② | `islands_integration.js:103-106` | `controller.update: (dt) => { if (!engaged) return; if (runtime && runtime.isActive()) runtime.update(dt); }` | 转发到 runtime，且有 `engaged`/`isActive` 双重门禁 |
| ③ | `island_scenes.js:1049` | `function update(dt)` —— 岛自己的帧循环 | 存在 |
| ④ | `island_scenes.js:1099` | `if (interact3d) interact3d.update(player.position, camera, d);` | 交互实例每帧更新 |
| ⑤ | `island_scenes.js:1100` | `if (trigArrivalId) { try { triggers.update(player.position, d); } catch (...) }` | **区域触发器每帧更新** |
| ⑥ | `island_scenes.js:581` | `enter()` 里 `wireAnchors(spots); wireTriggers(spots);` | 进岛时注册 |
| ⑦ | `island_scenes.js:1015` | `wireTriggers()` 末尾 `trigArrivalId = 'trig_isl_a_arrive'` | 触发 id 被赋值 → ⑤ 的条件成立 |
| ⑧ | `island_scenes.js:615` | `leave/dispose` 里 `triggers.remove(trigArrivalId); trigArrivalId = null; triggers.reset()` | 离开时摘除，防重复触发 |

**链路定性**：`frame → islandsMode.update → controller.update → runtime.update → triggers.update(player.position, d)` —— **每一环都存在、参数正确、条件可满足**（`trigArrivalId` 在 `wireTriggers` 末尾赋值）。

**风险等级：中 → 低**。降级理由：
1. 链路闭合，无断点；
2. 每一环都有 try/catch 或 `if` 守卫，异常不会静默中断主循环；
3. 同名机制在 `islands.js`/`index.js` 里已经过 CDP 验证，本次是**同构复用**。

**仍然只写「静态 PASS / 静态链路闭合，待运行时观测」，不写"已验证"**。静态无法证明的仍是：玩家真实走进 AABB 时是否触发、`once:true` 语义在 `triggers.reset()` 后是否符合预期、`onEnter` 返回 `false` 的重试路径是否真的在下一帧重试。

### 8.1 ⭐ 口径升级：A 岛已获得运行时实测证据（2026-11-18 20:49）

a-finish 在补 C2 时做了一次 CDP 实测，抓到 Phase 6 **唯一一条运行时证据**。**原样留档**（勿改写）：

```
[islands] trig_isl_a_arrive enter · a_arrive_intro started=true
islandsDebug = {"mounted":true,"active":true,...}
```

**这条证据一次性证明了此前只能静态推断的三件事**：

| # | 已证事实 | 对应的静态推断（此前） |
|---|---|---|
| 1 | 岛内自建 `createTriggers` **真的触发**（AABB 判定生效，不是死代码） | 静态只能说"代码里调了 `triggers.update`" |
| 2 | 岛内自建 `createDialogue` **真的 start**（`registerScripts(ISLAND_SCRIPTS)` 生效，无"未知剧本"告警） | 静态只能说"调了 registerScripts" |
| 3 | **8 环调用链真的通**（`frame → islandsMode.update → controller.update → runtime.update → triggers.update`） | 静态只能逐环列出、称"无断点" |

**口径变更（Lead 2026-11-18 批准）**：

| 岛 | B1/B2 口径 | 风险 |
|---|---|---|
| **A 岛** | ~~静态链路闭合，待运行时观测~~ → **「A 岛已实测触发通过（`trig_isl_a_arrive` + `a_arrive_intro`）」** | **低** |
| **B / C / D 岛** | 仍为**「静态 PASS / 待运行时观测」** | 中 |

> **为什么 B/C/D 不能推及**：机制（triggers/dialogue/调用链）是同构复用的，但**每岛的 `HANDLERS` 内容、锚点坐标、旗标产出都是新的**。A 岛通过只证明"这套机制能跑通"，不证明"B 岛的 5 条锚点接对了"。这是"静态通过 ≠ 运行时能跑"的典型分界。

---

## 9. 已知限制（Phase 6，art2d 终检记录）

### 9.1 `adv-dialogue` 重复 DOM id（不影响功能，HTML 不合法）

| 项 | 内容 |
|---|---|
| **现象** | `dialogue.js` 内部把根节点 `id` 硬编码为 `adv-dialogue`。岛内自建第二个 `createDialogue` 实例后，DOM 里同时存在**两个同 id 节点**（主世界一个、岛内一个） |
| **影响** | **样式没坏**（CSS 靠 id 命中，两份都命中同一条规则）；但 HTML 不合法，且 `querySelector('#adv-dialogue')` 可能摸到主世界那份 |
| **a-finish 的处置** | 未改 id（改会丢样式），只给岛内那份加 `data-island-dialogue="1"` 标记，供诊断/QA 区分 |
| **正确修法** | 把 `createDialogue({ rootId })` 参数化，岛内传 `adv-dialogue--island`；**但同时必须改 CSS** |
| **⚠ 修的时候的风险点** | `adventure-ui.css:526` 的选择器是 `#adv-dialogue.adv-dlg-root`——**按 id 命中**，class 只是附加。改 id 必须同步改这条选择器（以及任何其他 `#adv-dialogue` 硬编码），否则岛内对话框**完全丢样式** |
| **建议** | 留到 Phase 6 之后做；现在功能无影响，收益只是 HTML 合法性 |

### 9.2 CDP 脚本 flaky（非本次改动引入）

a-finish 报告：第二次跑 CDP 时 `waitFor('!!window.__adv...')` 超时、`#islands-main-entry` 不存在（进探索模式的时序问题）。

- **它的判断是对的**：这是 CDP 脚本的时序脆弱，不是接线问题；
- **处置口径（终检沿用）**：**遇到 flaky 不判失败**，按"证据不足"记录，改为"先做完 B/C/D 再做一次连跑四岛的实测"；
- **终检时的区分原则**：`flaky（时序/环境）` vs `真失败（断言红）` —— 前者重跑取证，后者才报 FAIL。若同一脚本连续 3 次红在同一断言，则按真失败处理。

### 9.3 TODO 剩余项

`D1` / `D3`（inventory 集成，`inventory.counts`）属 webgl 主线范围，**不阻塞 B/C/D 锚点接线**；终检时按 TODO 记录，不判失败。
