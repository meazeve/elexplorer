# 四岛剧本正文 —— 合并说明（11 篇）

> 文件：[`adventure/island_scripts.js`](../adventure/island_scripts.js)
> 设计依据：[`docs/island_gameplay_design.md`](island_gameplay_design.md) §3.1 / §4.1 / §5.1 / §6.1（每岛 3~5 拍结构）
> 接线依据：[`models/scenes/layout/anchor_wiring.json`](../models/scenes/layout/anchor_wiring.json)（哪个锚点调哪个剧本 id）
> 作者：art2d · **本文档不涉及改 `dialogue.js`**

---

## 0. 一句话结论：合并**不需要改 `dialogue.js`**

`createDialogue()` 早就导出了外部剧本注册口：

```js
// dialogue.js:1551-1554
registerScripts: (map) => {
  Object.assign(externalScripts, map || {});
  return Object.keys(externalScripts).length;
},
```

而剧本查找顺序是：

```js
// dialogue.js:1388
const s = SCRIPTS[scriptId] || externalScripts[scriptId];
```

所以合并只要**两行**：

```js
// islands_integration.js（webgl 的集成层）里，替换掉 PLACEHOLDER_SCRIPTS
import { ISLAND_SCRIPTS } from './island_scripts.js';
dialogue.registerScripts(ISLAND_SCRIPTS);          // ← 就这一行，11 篇全部生效
```

`SCRIPTS`（内置）与 `externalScripts` 有同名 key 时**内置优先**——本文件 11 个 id 全是新 id，不存在覆盖风险（已核：`dialogue.js` 的 `SCRIPTS` 与 `lore.js` 的 `ISLAND_NPC_SCRIPTS` 都没有这些 id）。

> 这也顺带回答了 Lead 的一个担心：**不需要动主流程文件**，webgl 那边只要把 `PLACEHOLDER_SCRIPTS` 的 `registerScripts(...)` 入参换成 `ISLAND_SCRIPTS`。

---

## 1. 严格照既有 schema（字段来源逐条对应）

| 字段 | 类型 | 依据 |
|---|---|---|
| `script.id` | string | `dialogue.js:1388` 按 id 查表；`settleLine` 里用 `script.id` 记 effect 去重键 |
| `script.npc` | `'luxi' \| 'aliu' \| 'lingyue'` | `dialogue.js:851-857` 的显示名/头像色只从 `npc_engine.js:71-75` 的 `GIRLS` 取 |
| `script.lines[]` | array | `dialogue.js:849` `const line = script.lines[lineIdx]` |
| `line.text` | string | `paintLine()` 只读 `line.text`（`:862`），打字机逐字上屏 |
| `line.choices[]` | `[{text, next, flag?}]` | `:886` 读 choices；`:952-984` `commitChoice` 用 `ch.next` 跳转、写 `ch.flag` |
| `line.end` | `true` | `:1376` `if (line.end) return close('end', true)` |
| `line.flag` | string | `:1312` `settleLine` 写 flag 并持久化 |
| `line.effect` | `{trust?, favor?, combo?}` | `:1313` `applyEffect(line.effect, …)`（`loadStats` 默认三键 `:501-503`） |
| `line.next` | number | `:1326-1329` `advanceTo` 越界即 `close('end')`；`lore.js` 的 `yanchi_first` 已用此写法 |

**没有自创字段**：没加 `speaker`/`expr`/`avatar`/`cond`——这些 dialogue.js 都不读。说话人由 `script.npc` 决定，旁白写在 `line.text` 里用 `【】` 开头（沿用 `yanchi_first` 的既有写法）。

**推进语义**（也是我校验脚本的口径）：
- 无 `choices` 的行 → `settleLine(line)` 后 `advanceTo(lineIdx + 1)`（`:1375-1377`），所以**线性前进**；
- 有 `choices` 的行 → 等玩家选，`commitChoice` 后 `advanceTo(ch.next)`，**不线性前进**；
- `end:true` → 关闭对话。

---

## 2. 11 篇剧本 ↔ 锚点 ↔ 旗标 对照表

| # | 剧本 id | 岛 | npc | 触发锚点 | 触发时机 | 剧本产出的 flag | 数值 |
|---|---|---|---|---|---|---|---|
| 1 | `a_arrive_intro` | A | 律析 | `anc_a_arrive` | 落地区域触发（一次） | — | `trust +5/+3` |
| 2 | `a_luxi_first_meet` | A | 律析 | `anc_a_metronome` | 首次按 E 交互 | — | `trust +4/+2` |
| 3 | `a_desk_pass` | A | 律析 | `anc_a_desk` | 听写关 `passAcc≥0.55` 通过后 | `scene_a_desk_written` | `trust +8,+4 / favor +2` |
| 4 | `b_arrive_intro` | B | 阿琉 | `anc_b_arrive` | 落地区域触发（一次） | — | `favor +6/+3 / trust +2` |
| 5 | `b_aliu_first_meet` | B | 阿琉 | `anc_b_drum` | 首次按 E | — | `favor +4/+7 / trust +3/+4` |
| 6 | `b_dj_panel` | B | 阿琉 | `anc_b_dj` | 按 E 开面板 | `rhythm_slow` / `rhythm_normal` | `trust +3 / favor +3` |
| 7 | `b_wall_lore` | B | 阿琉 | `anc_b_wall` | 按 E 读墙 | **`scene_b_wall_seen`** | `favor +4 / trust +5` |
| 8 | `c_arrive_intro` | C | 聆月 | `anc_c_arrive` | 落地区域触发（一次） | — | `trust +3` |
| 9 | `c_lingyue_clue` | C | 聆月 | `anc_c_bar` | 按 E 对话 | **`scene_c_bar_talked`** | `trust +4/+6 / favor +2` |
| 10 | `c_wall_hint` | C | 聆月 | `anc_c_wall` | 按 E（连错 3 次后更有用） | **`scene_c_wall_seen`** | `trust +2` |
| 11 | `d_arrive_intro` | D | 聆月（代「残影」） | `anc_d_arrive` | 落地区域触发（一次） | — | `trust +3` |

**统计**：11 篇 / 42 行 / 平均 3.8 行；每篇都有 `end` 行；每行都可达（BFS 按上面推进语义验过）。

### 旗标分工（关键，避免再次出现"双生产者"）

| 类别 | 谁产出 | 具体 |
|---|---|---|
| **事件类**（"做过这件事"） | **剧本 `line.flag`** | `scene_b_wall_seen`、`scene_c_bar_talked`、`scene_c_wall_seen`，加上若干情绪分支旗标（`scene_a_honest` / `scene_b_humble` / `rhythm_slow` …） |
| **进度类**（"关卡解锁"） | **玩法逻辑**（`islands.js` 结算 / integration） | `scene_a_metronome_done`、`scene_a_open`、`scene_b_warmup_done`、`scene_b_clear`、`scene_c_clue`、`scene_c_order_213`、`scene_d_gate_open`、`scene_d_boss_clear` |

剧本**刻意不写**任何进度类旗标——A 岛就曾因为 `anc_a_metronome` 与 `anc_a_desk` 都写 `scene_a_open` 而错乱，这次从剧本侧再从根上避开。校验脚本里有一条硬断言：剧本 flag **不得**出现在进度旗标集合里。

---

## 3. 与设计文档四拍结构的对应

| 岛 | 设计文档节 | 四拍落点 | 剧本承载 |
|---|---|---|---|
| A 学者岛 | §3.1 | ①落地安静（只剩节拍器）→ ②她抬头问你「来做什么」（3 选项）→ ③松口「对上三拍」→ ④听写过关「误差可以接受」 | ①②=`a_arrive_intro`；③=`a_luxi_first_meet`；④=`a_desk_pass` |
| B 市井岛 | §4.1 | ①翻墙落地、灯泡串亮 → ②鼓棒塞给你「别抢拍」→ ③「以前有鼓手，后来他走了」→ ④打完安静下来 | ①②=`b_arrive_intro`；②后半=`b_aliu_first_meet`；③=`b_wall_lore`（世界之音断掉的侧面）；④=`b_dj_panel` 的调性 |
| C 休整岛 | §5.1 | ①静场（唱针悬空）→ ②只说感觉「先扬→塌下去→回原处」→ ③「顺序不是数字，是心里的起伏」 | ①=`c_arrive_intro`；②③=`c_lingyue_clue`；兜底=`c_wall_hint` |
| D 终局岛 | §6.1 | ①台阶空着 → ②「门只认顺序」→ ③残影点出三段名 → ④结局交给 `act3_final_choice`（**已存在**） | ①②③=`d_arrive_intro` |

### 语气锚（照设计文档，可核对）
- **律析**：短句、用节拍/误差打比方、情绪藏在"校对"里（「诚实得让人火大」；「误差可以接受」；「别踩线」）
- **阿琉**：大声、"搭档"挂嘴边，高点后突然安静（「后来他走了。鼓留在台上，一直是热的」「她愣了一下，笑意还在，声音低了下去」）
- **聆月**：轻、绕、只说感觉不说数字（「顺序不是数字。是你听的时候，心里那一下起伏」——全程没出现 `2-1-3` 任何数字）

---

## 4. D 岛「无名歌者 · 残影」的处理（一个需要你知道的取舍）

`GIRLS`（`npc_engine.js:71-75`）只有 `luxi / aliu / lingyue` 三个具名角色。`dialogue.js:843-846` 的显示名只从 `GIRLS` 取，未注册的 npc 会把**名字原样显示成 id 字符串**（头像退回"首字+角色色"）。

所以 `d_arrive_intro` 我让**聆月代言残影**（`npc:'lingyue'`），正文第一句用「我是残影。她听不见你，我替你听。」点明说话的是谁。理由：
1. 世界观里聆月就是"只会听"的那一个，结局三人合回歌者，由她转述最不违和；
2. 不引入新 npc id，**零风险**（不会出现 `nameless_singer` 这种英文 id 冒到玩家脸上）。

**若你/美术想给残影独立名牌**（推荐，D 岛终局质感更好），只需在 `npc_engine.js` 的 `GIRLS` 里加**一行**（这不是本文件该做的事，故未改）：

```js
// npc_engine.js:75 之后追加
nameless_singer: { name: '无名歌者 · 残影', personality: 'melancholy', judgeWindow: MODE_WINDOWS.npc.lingyue.good, missHealth: 0.07, perfectHealth: 0.02, bpmPref: [70, 120], color: '#b8a6ff' },
```

然后把 `d_arrive_intro.npc` 改成 `'nameless_singer'` 即可（头像仍走 `stone` 回退，不影响运行）。**不改也能上线**，只是名字栏显示"聆月"。

---

## 5. 校验清单（已跑，可复核）

| 检查 | 结果 |
|---|---|
| `node --check`（ESM 语法） | ✅ PASS |
| 无 UTF-8 BOM（前 3 字节 `2F 2A 2A` = `/**`） | ✅ PASS |
| 11 篇齐全，id 与 `anchor_wiring.json` 的 `action.script` **双向一致**（无多余、无缺失） | ✅ 11/11 |
| `npc` 全部 ∈ `{luxi, aliu, lingyue}` | ✅ |
| `choices` 均为 2~3 项（第三项由 dialogue 自动补"自由输入"槽，见 `:885-890`） | ✅ |
| 所有 `next`（含 `line.next`）不越界 | ✅ |
| 每篇至少 1 个 `end:true` | ✅ |
| 每行都可达（按"无 choices 线性 +1、有 choices 跳 ch.next、end 终止"的 BFS） | ✅ 42/42 |
| `effect` 只用 `trust/favor/combo` 且为整数 | ✅ |
| 剧本 flag 命名 `[a-z0-9_]`，且**不含任何进度类旗标** | ✅ |
| 与既有 11 个 flag（`luxi_honest` 等）无命名冲突 | ✅ |

---

## 6. 合并后的建议顺序（给 webgl / Lead）

1. `islands_integration.js`：`import { ISLAND_SCRIPTS } from './island_scripts.js'` → **删掉 `PLACEHOLDER_SCRIPTS`** → `dialogue.registerScripts(ISLAND_SCRIPTS)`（在创建 dialogue 实例之后调用一次即可；`registerScripts` 可重复调用，`Object.assign` 幂等）。
2. 4 个 `*_arrive` 锚点的 `triggers.add` 回调里 `dialogue.start('x_arrive_intro')` —— 注意 `onEnter` 要写成 `if (dialogue.isOpen || rhythm.isActive()) return false;`（不消费，下帧重试）。
3. `c_lingyue_clue` / `b_wall_lore` / `c_wall_hint` 的 `line.flag` 会经 `onFlag` 回调出来 → 用它解禁 `anc_c_player` / `anc_c_chair`，并把 `scene_c_bar_talked` 记进 `scenes.state.islands.c_tavern`。
4. `b_dj_panel` 的两个 `rhythm_slow` / `rhythm_normal` flag 用来决定下一局 `rhythm.cfg`（`rhythm_fast` 我留了位置：若你想把"加速档"也做进对话，加第三个分支即可，但当前 `choices` 只有 2 个真分支，**第三槽是 dialogue 自动补的"自由输入"**，不是我的档位选项——这点别误会）。
5. `a_desk_pass` 只在听写关通过后调（`passAcc≥0.55`，见 `island_wiring.md` 的 `anc_a_desk`）。

---

## 7. 已知限制（诚实标注）

1. **B 岛只做了两档难度**（慢/原速）：设计文档写了三档（含 140 加速档 + `favor+3`）。原因：`line.choices` 的真实分支超过 2 个时，`dialogue.js:885-890` 的"第三槽恒为打字输入"会与第三个选项抢位，体验冲突。**建议**：加速档做成按 E 二次交互循环切换（不占对话分支），或等 dialogue 支持三真分支。
2. **`b_dj_panel` 的档位选择只落 flag**，真正写 `rhythm.cfg` 需要 `islands_integration.js` 消费（这与接线表里 `anc_b_dj` 是 `needs_hook` 一致）。
3. **旁白没有独立说话人框**：`【】` 前缀是既有 `yanchi_first` 的写法，视觉上仍是 NPC 名字 + 括号文本。要真旁白框需扩 dialogue schema（本轮不做）。
4. 台词长度按"单行 ≤ 2 句"控制（打字机式上屏，太长会等很久）；`MAX_SENTENCES=3` 的硬上限只约束 **AI 回复**，不约束手写剧本，但我仍按同一手感写的。
