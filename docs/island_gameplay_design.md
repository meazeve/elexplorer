# 四岛交互 / 叙事 / 解密 / 打歌 设计规格（Phase 1.5）

> 状态：规格（spec），可直接照此实现。作者：art2d（task-8）。
> 配套数据表：[`models/scenes/layout/interaction_anchors.json`](../models/scenes/layout/interaction_anchors.json)（4 岛 × 5 锚点 = 20 条，已用脚本对 layout 交叉校验通过）。
> 用户原话的落地目标：**「每个岛屿传送到一个空间，发生故事、解密、打歌」**——本文就是这四件事在四座岛上的具体规格。

---

## 0. 先读这段：本规格**不造引擎**，只接线

所有玩法都落在已经存在的模块上。下表是"这条规格要用的是哪个已有能力、调用哪一行"的对照，实现时**不要重写任何一个既有模块**。

| 需要的语义 | 已有实现 | 实际调用形态 | 备注 |
|---|---|---|---|
| 走近某个点才可交互、多目标择优、优先级分层 | `adventure/interaction.js` | `ix.register({ id, anchor:{x,y,z}, radius, tier:'main' / 'side' / 'pickup' / 'ambient', disabled })`；每帧 `ix.update({pos, facing})` | 层级分 `TIER_SCORE = {main:1.0, side:0.66, pickup:0.33, ambient:0.1}`；默认半径 2.2m；`state()` 给机器码 `selected / lower_score / out_of_range / disabled`，QA 可直接断言 |
| 进入某块区域触发一次剧情 | `adventure/triggers.js` | `triggers.add({ id, min, max, once:true, onEnter })`；`triggers.update(playerPos, dt)` | 回调 `return false` = 这次不消费，下一帧重试（正好用来做"对话中不打断"） |
| 事件总线 | 同上（`triggers` 自带 `on/emit`） | `triggers.on('scene:puzzle-solved', cb)`；`triggers.emit('scene:puzzle-solved', p)` | **复用 triggers 的总线，不新开一套**。区域触发同时自动 emit `'trigger:<id>'` |
| 对话 + 分支 + 好感回写 | `adventure/dialogue.js` | `dialogue.start('script_id')`；剧本在 `SCRIPTS` 里，节点形如 `{text, choices:[{text,next,flag}], end:true, effect:{trust,favor,combo}, flag}` | 现存剧本 id：`luxi_first / luxi_second / aliu_first / aliu_second / lingyue_first / lingyue_second / act3_final_choice` |
| 三轨打歌（30~45s 小关） | `adventure/rhythm_stage.js` | `rhythm.start({ girl, duration, bpm })`；判定 `WINDOWS={perfect:0.075, good:0.15}`；谱面 `buildChart({seed,bpm,duration})` 确定性生成 | `RHYTHM_CFG`：bpm 128 / duration 36 / approach 2.2 / countdown 3 / leadInBeats 4 / passAcc 0.6；**`rhythm.cfg` 就是 `RHYTHM_CFG` 本体（导出同一对象），运行时可改**（这正是本规格"难度自选"的实现依据） |
| 终局 Boss 打歌（48s 三段） | `adventure/boss_stage.js` | `createBossStage({THREE, scene, stats, flags, onFinish, onJudge})` → `canStart()` / `start()` / `update(dt)` / `hit(lane)` | 三段 `rise(96→108) / fall(108→84) / home(84→96)`，每段 16s、12 个拍点，判定 ±180ms（±80ms perfect），门槛 段≥0.6 且 总≥0.65 |
| 结局判定 | `adventure/endings.js` | `evaluateEnding(stats, flags)` → `showEnding(ending, host)` | 现成 6 个结局（resonance / ending_keep_three / order / improv / listen / broken），**不新增结局** |
| 存档 | `adventure/save.js` | `defaultStore().get/set(key, value)`，命名空间 `bn_adv_save_v2` | 本规格只**新增一个键** `scenes.state`，不动既有键 |
| 背包计数 | `adventure/inventory.js` | 存档键 `inventory.counts` / `inventory.taken` | 复用既有物品 id：`song_page` / `note_shard` / `pendant_shard` |
| 石碑线索 | `adventure/parkour.js` | `CLUE_DEFS = { stele_home:{slot:0,note:2}, stele_mid:{slot:1,note:1}, stele_high:{slot:2,note:3} }` | C 岛解密的答案 `[2,1,3]` **直接复用这组既有线索**，不加新设定 |

### 0.1 一个必须先说清的架构约束

`adventure/world.js` 的 `ISLANDS` 是**七岛**，且 `qa/airwall_qa.mjs` 对 `world.islands.length === 7` 有硬断言。
所以 **4 岛场景不能塞进 `ISLANDS` 数组**，必须是一个平行模块：

```
adventure/island_scenes.js   ← 新增（唯一新文件）
  · 加载 models/scenes/island_{a_library,b_street,c_tavern,d_ruins}.glb
  · 读 models/scenes/layout/*.json 摆件 + 读 interaction_anchors.json 注册交互
  · 复用 triggers / dialogue / rhythm_stage / boss_stage / endings / save / inventory
```

七岛探索模式与四岛场景是**两个场景上下文**，切换由 `main.js`（本轮禁改）触发一次 `enterIslandLine(islandId)`，退出时 dispose 回七岛。世界根的入口见 §2.1。

---

## 1. 全局动线与状态机

**一条动线，四个功能位，顺序不可乱**：学者岛（找谱）→ 市井岛（练打歌）→ 休整岛（拿线索）→ 终局岛（Boss + 结局）。

```mermaid
stateDiagram-v2
    [*] --> WorldRoot: 七岛探索中
    WorldRoot --> IslandA: 初始乐台光路入口<br/>(s4 五线谱光路)
    IslandA --> IslandB: scene_a_open<br/>(A 岛听写关通关)
    IslandB --> IslandC: scene_b_clear<br/>(B 岛主打歌 passAcc≥0.6)
    IslandC --> IslandD: scene_c_clue<br/>(C 岛黑胶顺序解开)
    IslandD --> Ending: scene_d_boss_clear<br/>(Boss 三段通关)
    Ending --> WorldRoot: 结局面板关闭<br/>(送回初始乐台)
    IslandA --> WorldRoot: 随时可退(未通关进度保留)
    IslandB --> WorldRoot: 随时可退
    IslandC --> WorldRoot: 随时可退
    IslandD --> WorldRoot: 终局岛无回程<br/>仅结局后统一送回
```

**贯穿四岛的"叙事钩子"**：世界之音断了，四座岛是断掉的四段。学者岛缺"谱"、市井岛缺"拍"、休整岛缺"记忆"、终局岛缺"人"。玩家每岛拿走一样，最后在终局乐台把它们拼回一首歌——正好对上既有 `endings.js` 的六结局（尤其 `ending_keep_three` 的"三个都留着"）。

**全局 HUD**（复用 `adventure-ui.css` 的 `adv-` 前缀风格，新增类名 `adv-isl-*`）：

| 元素 | 内容 | 数据来源 |
|---|---|---|
| 左上角岛名 | `A 学者岛 · 失声图书馆` | `layout.title` |
| 右上角进度 | `谱 1/3`、`拍 ✓`、`线索 ✓`、`Boss —` | `scenes.state.islands[*].phase` |
| 底部提示条 | 复用现有 `tip` 通道 | `createRhythmStage({ tip })` 用的是同一个 |

---

## 2. 坐标、锚点与进入方式

### 2.1 世界根入口（唯一一条通到四岛的光路）

七岛的初始乐台在 `world.js`：`STAGE_ISLAND = { id:'stage', pos:[12, 1.4, -8], radius:4.2 }`（three.js 坐标，Y 向上）。
在乐台**南缘**加一段 `s4_staff_path` 模块，作为四岛动线的入口：

- 入口锚点：`anc_world_root_entry`，three.js 世界坐标约 `(12, 1.4, -3.6)`，朝向 `yaw = 0`（面向 -Z 进深）。
- 触发：`triggers.add({ id:'trig_world_root_entry', min:(9.5,1.2,-5.0), max:(14.5,3.4,-2.2), once:false, cooldown:3 })`。
- 交互：E → 字幕"按下这行谱子，世界会退到你身后" → `enterIslandLine('a_library')`。
- 该锚点**不在** `interaction_anchors.json` 里（那份表只描述 4 岛内部），因为它属于七岛场景，由 lead 在接线时加。

### 2.2 岛内坐标约定（必须照抄，否则装配会摆错）

`models/scenes/layout/*.json` 用的是一套 **Z-up、+Y 向南** 的布局坐标：

| 轴 | 含义 |
|---|---|
| `+X` | 东（玩家面朝 -Y 时的右手） |
| `+Y` | **南** = 玩家/相机来向；`-Y` = 北 = 纵深 |
| `+Z` | **上**（离岛顶面 0 的高度） |

`props[].pos = [x, y]` + `height`/`z_offset` 就是这套。而 three.js 是 Y-up，且**导出时 z 被镜向**（实测：island_a 的 `a3_score_sheet` layout `[-1.9,-0.2]` → GLB 节点 `z=+0.2`；`a4_reading_desk` layout `[3.6,1.4]` → GLB 节点 `z=-1.4`）。所以转换是**一行、但 z 要取反**：

```js
// 布局坐标 pos=[X,Y,Z] → three.js 世界坐标（与 adventure/islands.js 的 anchorToWorld() 完全一致）
const world = { x: pos[0], y: pos[2], z: -pos[1] };
// 即 world_pos = [pos[0], pos[2], -pos[1]]
// yaw 数值可直接沿用：interaction.js 的 normalizeFacing(yaw) 用 {x:sin(yaw), z:cos(yaw)}，
// 与布局 x-y 平面上的 (sin,cos) 同构，不需要再补 90°。
```

> ⚠ **这条曾在本文档里写错**（早期版本写的是 `z: pos[1]`，即不取反），后果是把所有锚点在纵深上做镜像——D 岛拱门会跑到岛南侧。已按运行时唯一消费者 `adventure/islands.js` 的 `anchorToWorld()` 修正；`interaction_anchors.json` 的 `world_pos` 字段与 `qa_assertions` 都已同步为 `[pos[0], pos[2], -pos[1]]`。**以 `islands.js` 为准，不要按"直觉"取正号。**
> 校验样例：`anc_d_arch` pos `[0,-5.1,1.0]` → `world_pos [0,1.0,5.1]`（three 侧 z=+5.1，与 webgl 端读数一致）。

**锚点不是物件几何中心**。`interaction.js` 用玩家位置到 anchor 的三维距离打分，所以 anchor 取"物件朝向玩家那一面 +0.4m、胸口高 z≈1.0m"的**可交互判定点**。否则 4.2m 高的书架回廊、5.6m 高的能量塔永远够不到（默认半径只有 2.2m）。这是本次设计里最容易踩的坑，已在每个锚点的 `world_pos` 里落实。

**锚点怎么跟住会动的布局**（重要：layout 归 assembly，随时会改）：每个锚点的位置由
`pos = [props[].pos[0] + dx, props[].pos[1] + dy, (props[].z_offset||0) + dz]`
算出，`binds.component_offset = [dx,dy,dz]` 表达的是**设计意图**（"站在这个物件前方 1.7m、胸口高 1.0m"），不是绝对坐标。布局再挪物件时按下面流程重算，锚点不会漂。

#### layout 改动 → 锚点重算（可执行流程）

```js
// 步骤 1：按【完整实例 id】取 prop —— 必须带 #2/#3 后缀，不能只按 base id！
//   a3_score_sheet 有 3 个实例、c4_tavern_chair 有 3 个、a1_bookshelf_corridor 有 3 个。
//   若按 base id 建映射，会被同组最后一个实例覆盖 → 报出 2 条假不一致（已踩过）。
const props = new Map(layout.props.map((p) => [p.id, p]));   // 完整 id
const prop = props.get(anchor.binds.component);

// 步骤 2：用 component_offset 重算三轴
const [dx, dy, dz] = anchor.binds.component_offset;
anchor.pos = [
  prop.pos[0] + dx,
  prop.pos[1] + dy,
  (prop.z_offset || 0) + dz,
];

// 步骤 3：同步 three 侧（z 取反，与 adventure/islands.js 的 anchorToWorld() 一致）
anchor.world_pos = [anchor.pos[0], anchor.pos[2], -anchor.pos[1]];
```

**实际案例（2026-11-18，qa P2-2）**：`d2_harp_arch` 按声明 top_radius=7.90 不越界，但 D 岛实测顶面半径只有 **7.402**，拱门探出岩沿 0.262m（"发飘"）。assembly 把它 **y −6.4 → −6.1**（内移 0.3m）并重装 D 岛。

处置**不是**去改 `component_offset**（那会顺手改掉玩家站位），而是让 `pos` 跟着 prop 走、由**裁定**决定站位口径：

| 方案 | offset[1] | pos | 玩家离门（前表面≈−5.235） | 采纳 |
|---|---|---|---|---|
| 跟 prop 一起内移 | 1.3（不变） | `[0,-4.8,1.0]` | 0.435m（比原来退远 0.3m） | ✗ 等于顺手改手感 |
| **保持站位绝对值** | **1.0** | **`[0,-5.1,1.0]`（不变）** | 0.135m（与原体验一致） | ✅ **Lead 裁定** |

结论：**pos 与 world_pos 一点没变 → 运行时读取结果不变 → 不需要重跑 webgl**；改的只是 `component_offset` 这个"解释性常量"。教训：**layout 内移 ≠ 锚点必须内移**；先问"这次改动是想改视觉还是改手感"，再决定改 offset 还是只改 pos。

> 另注：本轮还把 `islands[].top_radius` 从 7.5 同步为 **7.9**（与 layout 的 `coordinate_system.top_radius` / `base.top_radius` 一致，qa 实测 max 7.90、p95 7.51），避免越界类断言与 assembly 的 `_checks_*.json` 口径打架。

### 2.3 进入方式（每岛都从 `staff_path` 走）

四份 layout 都定义了 `staff_path { width, y_from≈6.2~6.8, y_to≈-1.4~0.2, z:0.03 }`：**光路从南侧（+Y）延伸到岛心**，玩家永远从 y≈+6.4 落地、面朝 -Y 走向纵深。四岛入口锚点（`kind: story`，`mode: trigger_aabb`）：

| 岛 | trigger id | 触发盒（布局坐标 X/Y/Z） | 落地朝向 | 落地剧本 |
|---|---|---|---|---|
| A | `trig_isl_a_arrive` | x[-3.0,3.0] y[5.2,7.6] z[0,2.6] | yaw 180 | `a_arrive_intro` |
| B | `trig_isl_b_arrive` | x[-3.2,3.2] y[5.4,7.8] z[0,2.6] | yaw 180 | `b_arrive_intro` |
| C | `trig_isl_c_arrive` | x[-2.6,2.6] y[5.0,7.4] z[0,2.6] | yaw 180 | `c_arrive_intro` |
| D | `trig_isl_d_arrive` | x[-3.0,3.0] y[5.4,7.6] z[0,2.6] | yaw 180 | `d_arrive_intro` |

**出发同理复用同一个锚点**（`binds.travel`）：岛内通关后，站在落脚点按 E 打开光路选择面板，而不是另建一个传送门 —— 场景里只有一条光路，位置在岛南缘，再放第二个传送物会在视觉上和 `s4_staff_path` 抢戏。

`triggers.js` 的落地回调要写成"对话期间不消费"的形式（既有多人踩过的坑）：

```js
triggers.add({ id:'trig_isl_a_arrive', min, max, once:true, onEnter: () => {
  if (dialogue.isOpen || rhythm.isActive()) return false;   // 不消费，下一帧重试
  dialogue.start('a_arrive_intro');
} });
```

---

## 3. A 岛 · 学者岛 / 失声图书馆（找谱）

> **先说清判定口径（四岛通用，照 `rhythm_stage.js` 现有实现，不要自定义）**：
> - 准确率 `acc = (perfect×1.0 + good×0.6) / judged`（`judged = perfect+good+miss`）
> - 通关 `pass = reason !== 'abandon' && acc >= passAcc && judged > 0`
> - 结算 `result` 字段：`{girl, reason, attempts, pass, grade, accuracy, score, maxCombo, total, judged, perfect, good, miss, bpm, duration}`，`grade` 由 `gradeOf(acc)` 给 `S/A/B/C/D`（≥.95/≥.85/≥.70/≥.50）
> - **`passAcc` 不在 `rhythm.state()` 里**（`state()` 只给 `bpm/duration/windows/...`），要断言门槛必须读 `rhythm.cfg.passAcc` 或结算后的 `result.pass`
> - ⚠ `rhythm.cfg` 是**全局单例对象**：改 `passAcc/bpm` 会影响后续所有关。约定：`start()` 前写入本岛目标值，`scene:rhythm-finish` 后由 `commitProgress()` **写回默认** `{bpm:128, duration:36, passAcc:0.6, approach:2.2}`

**空间用途**：教学岛。教会玩家"听 → 对拍 → 拿谱"三件事，也是唯一允许失败的岛（失败没有代价，只是再听一遍）。

**可用真模**：`a2_giant_metronome`（✅ 本岛解密主机关）、`a1_bookshelf_corridor`（✅ 已到货，氛围件）。`a3_score_sheet`、`a4_reading_desk` 仍是占位 box —— 锚点绑 `props[].id` + `component_offset`，同名替换成真模后锚点不漂、玩法零改动。

### 3.1 主线故事（4 拍）

NPC：**律析**（`npc: 'luxi'`）。语气按既有剧本：冷静、精确、把情绪藏在"校对"里，短句，爱用节拍/误差做比喻。

| 拍 | 触发 | 内容 | 台词基调（可直接进 `SCRIPTS`） |
|---|---|---|---|
| ① | `anc_a_arrive` | 落地，图书馆只剩节拍器的空响；书架回廊把光切成一条条 | 旁白：「这里的时间被人按了暂停。只有一只节拍器还在走。」 |
| ② | `anc_a_metronome`（首次） | 律析在节拍器旁校谱，抬头看你 | 律析：「别踩线。……算了，你踩了我也听得见。」→ 三选项：`我来找谱` / `你听不见的到底是什么` / `（沉默）` |
| ③ | 节拍器命中 1~2 次 | 她开始把你当"能对上拍的人"，松口 | 律析：「第三页不在地上。它得你自己写出来。」 |
| ④ | `anc_a_desk` 听写关通过 | 第三页谱浮现，她别过头 | 律析：「……这次误差可以接受。」（`effect:{trust:8}`，`flag:'scene_a_open'`） |

剧本骨架（放进 `SCRIPTS`，与既有节点结构完全一致）：

```js
a_luxi_first_meet: {
  id: 'a_luxi_first_meet', npc: 'luxi',
  lines: [
    { text: '「别踩线。」她没抬头，「……算了，你踩了我也听得见。」' },
    { text: '「这地方只剩一只节拍器还准。你要谱子？」', choices: [
      { text: '我来找谱。', next: 2, flag: 'scene_a_honest' },
      { text: '你听不见的，到底是什么？', next: 3, flag: 'scene_a_ask' },
      { text: '（沉默地看着节拍器）', next: 4, flag: 'scene_a_silent' },
    ] },
    { text: '「诚实得让人火大。」她把谱子按在桌上，「谱不在书里，在你准不准里。」', end: true, effect: { trust: 5 } },
    { text: '「……听不出差别。」她终于抬头，「所以别再给我杂音。」', end: true, flag: 'luxi_past_revealed', effect: { trust: 7 } },
    { text: '「原来你也会听。」她把手从谱上拿开，「那就接着听。」', end: true, effect: { trust: 4 } },
  ],
},
```

### 3.2 解密机关：节拍器三拍锁（`a_metronome_lock`）

**规则（纯程序化，不依赖动画）**：节拍器摆锤相位由客户端驱动
`phase(t) = frac(t / period)`，`period = 1.5s`（初始）。玩家按 E 时读当前相位，**`|phase - 0.5| < 0.12`** 记为一次命中（即摆锤过中点附近）。命中 3 次开锁。

三次命中各自解锁一样东西，形成"越准越往上走"的节奏：

| 命中次数 | 副作用 | 玩家感受 |
|---|---|---|
| 1 | `a3_score_sheet` 从 z=2.6 降到 1.2，可拾取 | 谱自己下来了 |
| 2 | `a3_score_sheet#2` 从 z=3.3 降到 1.2，可拾取 | 第二页 |
| 3 | 解禁 `anc_a_desk`（听写关） | 律析开始"考"你 |

**拾取顺序约束**：`sheet_1.order=1`、`sheet_2.order=2`。先捡 2 后捡 1 → 计一次 `scene:puzzle-fail`，已拾取的回落原高度，提示"谱子顺序错了"（谱是有页码的，符合直觉，不需要教程）。

**惩罚**：连续 3 次按 E 都错过窗口 → 摆锤 `period` 缩短 25%（1.5s → 1.2s），并播一句律析的嘲讽；再中一次就恢复。这是"技术惩罚"，不改数值门槛。

```mermaid
stateDiagram-v2
    [*] --> Sealed: 进入 A 岛
    Sealed --> Hit1: E 命中窗口<br/>(sheet_1 降下)
    Sealed --> Sealed: 错过(计 miss)
    Hit1 --> Hit2: 再命中一次<br/>(sheet_2 降下)
    Hit1 --> Hit1: 错过×3 → period×0.8<br/>(惩罚态, 命中即恢复)
    Hit2 --> DeskUnlocked: 第三次命中
    DeskUnlocked --> Done: 听写关 passAcc ≥ 0.55<br/>flag: scene_a_open
    DeskUnlocked --> DeskUnlocked: 听写失败(可无限重试)
    Done --> [*]: 可出发去 B 岛
```

### 3.3 打歌挑战：律析的听写关（`anc_a_desk`）

用 `adventure/rhythm_stage.js`，只是**参数换成全游戏最慢最松的一档**（教学关）：

| 参数 | 值 | 为什么 |
|---|---|---|
| `bpm` | **96** | 全游戏最低，拍间距 0.625s，够看清 |
| `duration` | **24s** | 短关，失败重来不烦 |
| `approach` | **2.6s** | 下落最慢，留反应时间 |
| `countdown` / `leadInBeats` | 3s / 4 拍 | 既有默认，给呼吸 |
| 轨数 / 按键 | 3 轨 `A S D`（或 ←↓→） | 既有 `LANE_KEYS` |
| 判定窗口 | perfect **±75ms** / good **±150ms** | 既有 `WINDOWS`，不改 |
| 谱面 | `buildChart({seed:'island_a_library', bpm:96, duration:24})` → 约 **20~26 个音符** | 密度自然偏低（前 8 拍更稀） |
| 通关 | `passAcc ≥ **0.55**` | 比默认 0.6 松 |
| 判定区 | 轨道底部判定线（既有 `.rh-line`），音符从上往下落 | 复用现有 DOM/CSS |

**调用**：`__adv.startRhythm({ girl:'luxi', bpm:96, duration:24 })`（`index.js` 已经支持传 `{girl,duration,bpm}` 覆盖 `rhythm.cfg`）。

**失败反馈**：结算面板显示 `再听一遍` + 本轮最高连击；2s 后可直接重开。**连续 2 次失败 → `approach` 2.6→3.0、`passAcc` 0.55→0.50**（软保底，成功后恢复默认）。失败不扣任何数值，不写 `fail_count` 到存档以外的地方。

**通过奖励**：`song_page +1`（第三页谱浮现）、`flag: scene_a_open`、`trust +8`。

---

## 4. B 岛 · 市井岛 / 街角舞台（练打歌）

**空间用途**：主玩法岛。第一次真正的打歌考核，也是后期反复回来刷分数的岛（因为可以选择难度）。
**可用真模**：`b1_wooden_stage`（✅ 本岛打歌主场）、`b2_drum_kit`（✅ 已到货，预热闸门因此是真件支撑）。`b4_dj_console`、`b3_graffiti_wall` 仍为占位。

### 4.1 主线故事（4 拍）

NPC：**阿琉**（`npc: 'aliu'`）。语气：大声、热、动作多、把"搭档"挂嘴边，情绪转折时突然安静（既有剧本里她"笑着笑着安静下来"就是这个调）。

| 拍 | 触发 | 内容 | 台词基调 |
|---|---|---|---|
| ① | `anc_b_arrive` | 阿琉从 `b3` 砖墙上翻下来（复用 `npc_behavior` 的跳跃动作），灯泡串一路亮起 | 阿琉：「嘿！搭档！你也听见了吧？这地方的风能打拍！」 |
| ② | `anc_b_drum` | 她把鼓棒塞给你：「先跟我打四下——不然上台是丢人。」 | 「四下，别抢拍。抢拍的人脸上写着你抢拍了。」 |
| ③ | `anc_b_stage` 上舞台 | 舞台灯亮，观众是几只乌鸦 | 「这条街以前有鼓手。后来他走了，鼓还在响。」 |
| ④ | 舞台通关 | 她跳上台沿坐着，声音低下来 | 「你打得比他还准。……那他是不是白走了。」（`effect:{favor:10, trust:4}`） |

### 4.2 解密机关：四拍预热闸门（`b_warmup_gate`）

不是"谜题"而是"操作闸门"，但状态机完整、纯程序可实现：

**规则**：在 `anc_b_drum` 按 E 进入 `warmup` 相位，节拍周期 `0.75s`（80 BPM 的慢速教学拍）。玩家在每个拍点按 `A/S/D` 任一轨，按 E 时刻与"最近拍点"的时间差判：

- `|Δ| ≤ 0.075s` → perfect（沿用 `WINDOWS.perfect`）
- `0.075 < |Δ| ≤ 0.18s` → good
- 否则 miss

打 **4 拍**，`perfect+good ≥ 3` 即通过 → `anc_b_stage` 从 `disabled=true` 变 `false`（这是 `interaction.js` 原生支持的能力，不需要改它）。

```mermaid
stateDiagram-v2
    [*] --> Sealed
    Sealed --> Warmup: 在鼓前按 E
    Warmup --> Warmup: 第 1~4 拍判定<br/>(perfect/good 累加)
    Warmup --> Ready: 命中 ≥3/4<br/>scene_b_warmup_done
    Warmup --> Fail: 命中 ≤2/4
    Fail --> Warmup: 可立即重考(无惩罚)
    Ready --> [*]: 舞台锚点解禁
```

**失败反馈**：阿琉笑你一句「手抖？再来。」鼓面暗 0.6s。**无惩罚、无限重考**。

### 4.3 打歌挑战：街角主打歌（`anc_b_stage`）

| 参数 | 值 |
|---|---|
| `bpm` | **128**（既有 `RHYTHM_CFG` 默认，市井岛的"标准速度"） |
| `duration` | **36s**（既有默认，落在任务要求的 30~45s 内） |
| `approach` | 2.2s |
| 判定 | perfect ±75ms / good ±150ms（不改） |
| 谱面 | `seed:'island_b_street'` → 约 **45~55 个音符**（前 8 拍稀、之后 52%/82% 落点、约 11% 双押） |
| 通关 | `passAcc ≥ **0.60**`（默认门槛） |
| 判定区 | 底部判定线 + 3 轨 |

**难度自选（`anc_b_dj`，支线但影响玩法）**：打碟台给出三档，写入 `rhythm.cfg` 后对**下一次** `anc_b_stage` 生效：

| 档 | bpm | passAcc | 额外 |
|---|---|---|---|
| 降速 | 118 | 0.55 | — |
| 标准 | 128 | 0.60 | — |
| 加速 | 140 | 0.66 | 通关 `favor +3` |

**失败反馈**：
1. 舞台灯转红、灯泡串掉电 0.4s；阿琉台词「停！这拍我听见了，你下次听见它。」
2. 立即重试（`R` 键既有），不消耗东西。
3. **连续 2 次失败** → 自动 `bpm 128→118`（并在 DJ 台提示"我给你降了速"）；**第 3 次仍未过** → `passAcc 0.6→0.55`。成功后回到玩家自选档位。

**通过奖励**：`flag: scene_b_clear`、`favor +10`、记录 `best_acc` 进 `scenes.state`（供 HUD 显示"这条街最好成绩"）。

---

## 5. C 岛 · 休整岛 / 回声酒馆（拿线索）

**空间用途**：节奏上的"喘气"。低难度跟唱 + 一次性线索解密；也是全游戏唯一能坐着的地方。
**可用真模**：`c1_bar_counter`（✅ 本岛线索主场）、`c3_vinyl_wall`（✅ 已到货，兜底提示锚点因此是真件支撑）。`c2_record_player`（解密主机关）、`c4_tavern_chair`（跟唱座位）仍为占位 —— 这两处是**有意保留的占位承载**，理由见 §9 末尾。

### 5.1 主线故事（3 拍，短、暖、给线索）

NPC：**聆月**（`npc: 'lingyue'`）。语气：轻、绕、常用"梦/风铃/听"作比喻，句子短，不直接给答案。

| 拍 | 触发 | 内容 | 台词基调 |
|---|---|---|---|
| ① | `anc_c_arrive` | 落地先静场 3s：炉火、风铃、酒馆里没有音乐——因为唱片机坏了 | 旁白：「这里最安静，所以最适合听。」 |
| ② | `anc_c_bar` | 聆月擦杯子，抬头 | 聆月：「你身上有三段声音。……有一段不对序。」→「先扬，然后塌下去，最后回到原处。记住这个感觉。」 |
| ③ | `anc_c_player` 解开 | 唱机转起来，四岛动线打开 | 聆月：「顺序不是数字，是你听的时候心里那一下起伏。」（`flag: scene_c_clue`） |

**线索设计要点**：聆月**只说感觉（先扬→后抑→终归位），不说数字**。数字 `[2,1,3]` 要靠黑胶机解，且正好等于 `parkour.js` 三块石碑的既有线索（slot0→2、slot1→1、slot2→3），也正好等于 `boss_stage.js` 的三段顺序。**三个系统共用同一组数字**，这是刻意的一致性，不是巧合。

### 5.2 解密机关：黑胶顺序（`c_vinyl_order`）

**规则**：在 `anc_c_player` 按 E 进入选盘模式，用 `A / S / D` 分别代表"先扬 / 后抑 / 终归位"三段。玩家敲 3 下组成序列，与 `[2,1,3]`（即 S→A→D 的按键序，见下）比较。

按键映射（明确写死，避免和节奏关的三轨语义打架）：

| 键 | 语义 | 对应 boss 段 |
|---|---|---|
| `A` | 1 | 后抑 `fall` |
| `S` | 2 | 先扬 `rise` |
| `D` | 3 | 终归位 `home` |

因此正解输入 = **`S → A → D`**。

```mermaid
stateDiagram-v2
    [*] --> Idle: 未和聆月说话(锚点 disabled)
    Idle --> Listening: scene_c_bar_talked<br/>在唱机前按 E
    Listening --> Listening: 第 1 声/第 2 声<br/>(已敲的音高亮, 唱片转)
    Listening --> Solved: 第 3 声 == 正解 [2,1,3]<br/>scene_c_clue
    Listening --> Reset: 任一声错
    Reset --> Listening: 唱针滑落, 3 张唱片回落<br/>(无惩罚, 无限次)
    Solved --> [*]: 解锁去 D 岛
```

**失败反馈**：唱针"呲"一声滑回起点，三张唱片同时回落 0.5s，聆月轻声「再听一次」。**无惩罚、无次数上限**（休整岛的定位就是不许打脸）。连错 3 次 → `anc_c_wall` 的提示自动加强一次（把三张唱片的正确顺序用灯光闪一遍，作为不给答案的兜底）。

### 5.3 打歌挑战：点唱机跟唱（`anc_c_chair`）

坐进 `c4_tavern_chair#3`（占位件）戴上耳机跟唱。**全游戏最松**：

| 参数 | 值 | 理由 |
|---|---|---|
| `bpm` | **108** | 比市井岛慢，比教学关快 |
| `duration` | **30s** | |
| `approach` | **2.4s** | 比默认 2.2 慢，容错更大 |
| 判定 | perfect ±75ms / good ±150ms | 不改 |
| 谱面 | `seed:'island_c_tavern'` → 约 **34~40 音符** | |
| 通关 | `passAcc ≥ **0.55**` | 最松 |
| `tier` | `side` | **支线**：不通过也能拿到线索去 D 岛 |

**失败反馈**：酒馆灯暖一下（不是红），聆月笑：「跑调也是调。」可无限重试；不写失败次数，不影响动线。通过 → `flag: scene_c_sang`、`trust +6`（只加关系值，卡关卡）。

---

## 6. D 岛 · 终局岛 / 遗迹乐台（Boss + 结局）

**空间用途**：终局。**只有一个入口、没有回程**，把前面三岛拿到的东西在这里用掉。
**可用真模**：`d1_marble_ring_stage`（✅ Boss 主场）、`d4_grand_piano`（✅ 结局）、`d2_harp_arch`（✅ 已到货，三段顺序门因此是真件支撑）；基岩 `s1_island_tall` **已到货**（✅）。`d3_metronome_tower` 仍为占位（纯可视化读数塔，不承载玩法）。

### 6.1 主线故事（4 拍）

NPC：**无名歌者（残影）**（`npc: 'nameless_singer'`，既有 `assets/concept/06_nameless_singer_triview.png`）。语气：极短句、像从很远的地方传来、只问不答。

| 拍 | 触发 | 内容（含台词基调） |
|---|---|---|
| ① | `anc_d_arrive` | 落地，环形乐台空着，竖琴拱门后有风声。旁白：「这里以前站满了人。现在只剩台阶。」 |
| ② | `anc_d_arch` | 门不认钥匙，认顺序；玩家自己把 `2-1-3` 敲进去。残影：「你带回来的是顺序，不是答案。」 |
| ③ | `anc_d_ring` Boss 打歌 | 塔身把三段 BPM 画在谱面上；打完，乐台中央辉光盘亮起。残影：「先扬，后抑，终归位。……你还记得。」 |
| ④ | `anc_d_piano` 弹琴 | 直接进既有 `act3_final_choice`，然后 `evaluateEnding`。残影：「把我拼回来，或者，让她们都留下。」 |

### 6.2 解密机关：三段顺序门（`d_gate_sequence`）

把 C 岛学到的顺序**亲手敲一遍**——这是本岛唯一"用脑"的地方，也是把 C 的线索兑现的仪式。

**规则**：`anc_d_arch` 前按 E，进入 `gate_input`，用 `A/S/D` 敲 3 下（映射同 §5.2：S=先扬、A=后抑、D=终归位）。序列 == `[2,1,3]` → 门开（`scene_d_gate_open`）。`lenient=true`：**前 2 次错只重播**，第 3 次错 → 塔身上的谱面自动闪一次正确顺序（不锁死，可继续试）。

**前置**：`requires.flag == 'scene_c_order_213'`（没在 C 岛拿到线索 → 锚点 `disabled`，只显示"门上的谱是空的"）。

```mermaid
stateDiagram-v2
    [*] --> Locked: 无 C 岛线索(disabled)
    Locked --> Inputting: 拿到 scene_c_order_213<br/>在拱门前按 E
    Inputting --> Inputting: 敲第 1/2 下
    Inputting --> Open: 敲完且 == [2,1,3]<br/>scene_d_gate_open
    Inputting --> Hint: 第 3 次错
    Hint --> Inputting: 谱面闪一次正确顺序(不惩罚)
    Open --> [*]: Boss 锚点解禁
```

### 6.3 打歌挑战：Boss 三段（`anc_d_ring`）

**直接复用 `adventure/boss_stage.js`，不要重写谱面**。它的设计意图正好就是终局：

| 段 | 时间 | BPM | 段内门槛 |
|---|---|---|---|
| rise 先扬 | 0–16s | 96 → 108 | ≥ 0.60 |
| fall 后抑 | 16–32s | 108 → 84 | ≥ 0.60 |
| home 终归位 | 32–48s | 84 → 96 | ≥ 0.60 |

| 参数 | 值 |
|---|---|
| 总长 | 48s（3 段 × 16s，每段 12 个拍点） |
| 判定 | ±180ms（±80ms = perfect）—— 比小关宽，因为 boss 谱更密 |
| 通关 | 每段 ≥0.60 **且** 总 ≥0.65 |
| 谱面 | `CHART_SEED = 'tower_finale'`（确定性，QA 可复现） |
| 视觉 | 塔（`d3_metronome_tower` 占位 1.0×1.0×5.6m）随 BPM 摆锤；`d_core_glow` 辉光盘在通关后点亮 |
| 触发 | `boss.canStart()`（内部 gate 检查 inventory + clues + `portal_tower`）→ `boss.start()` |

**判定区**：`boss_stage.js` 自带的 HUD（`.boss-hud__track` / `__lane` / `__line`），三轨 A/S/D。**不要和 `rhythm_stage` 的 DOM 同时存在**——`index.js` 里 `rhythm.isActive()` 已经会让 `E`/`I`/`V`/`B` 提前 return，接线时同样要保证 `boss.state().running` 时屏蔽其他交互。

**失败与重来**：
1. 失败 → 回到 `boss` 相位（门保持开着，不用重解谜），结算面板显示三段准确率；保留 `maxCombo` 与 `best_seg`。
2. `R` 立即重试（沿用 `rhythm_stage` 的键位习惯）。
3. **连续 3 次失败** → 软保底：`thresh_total 0.65→0.58`、`thresh_seg 0.60→0.55`（BPM 不动，因为谱面由固定 BPM 曲线生成；改阈值比改谱安全，也不会让 QA 的确定性谱失效）。
4. 放弃（Esc）→ 退回岛上，进度保留。

### 6.4 结局：钢琴（`anc_d_piano`）

`Boss` 通关 → `flag: scene_d_boss_clear` → `anc_d_piano` 解禁 → E 起手弹琴 → `dialogue.start('act3_final_choice')`（**既有剧本**）→ 用户选完后：

```js
const ending = evaluateEnding(stats, flags);   // 既有 6 结局，不新增
showEnding(ending, host, () => exitIslandLine());  // 关闭后统一送回世界根
```

- `stats = { trust, favor, combo, resonance }`（`resonance` 可选，既有 endings.js 已按契约 2 宽容处理）
- `flags` 里本动线贡献的是 `scene_a_open / scene_b_clear / scene_c_clue / scene_d_boss_clear`，以及既有的 `shared_memory_core / luxi_past_revealed / choice_keep / ending_keep_three`。
- **不新增结局**、不改判定顺序（`resonance → ending_keep_three → order → improv → listen → broken`）。

---

## 7. 需要新增的状态字段（存档）

**只加一个键**：`scenes.state`（存在既有 `bn_adv_save_v2` 命名空间里，由 `defaultStore()` 读写）。

```jsonc
// store.set('scenes.state', { ... })
{
  "schema": 1,
  "current": "island_a_library",          // 当前所在岛，null = 在七岛
  "visited": { "a_library": true, "b_street": false, "c_tavern": false, "d_ruins": false },
  "islands": {
    "a_library": {
      "phase": "sealed|calibrating|desk_unlocked|done",
      "metronome_hits": 0,              // 0..3
      "metronome_misses": 0,            // 连续 miss，用于惩罚态
      "given_up_period": 1.5,           // 当前摆锤周期（惩罚后 1.2）
      "sheets": [],                     // 已拾取：["a3_score_sheet","a3_score_sheet#2"]
      "sheet_fails": 0,
      "rhythm": { "plays": 0, "fails": 0, "best_acc": 0, "cleared": false }
    },
    "b_street": {
      "phase": "sealed|warmup|ready|cleared",
      "warmup_hits": 0,                 // 0..4
      "rhythm": {
        "plays": 0, "fails": 0, "consec_fails": 0, "best_acc": 0, "cleared": false,
        "cfg": { "bpm": 128, "pass_acc": 0.6, "mode": "normal" }   // DJ 台写入
      }
    },
    "c_tavern": {
      "phase": "sealed|talked|solved",
      "order_attempts": 0, "order_input": [],          // 最近一次输入
      "rhythm": { "plays": 0, "cleared": false, "best_acc": 0, "optional": true }
    },
    "d_ruins": {
      "phase": "sealed|gate_open|boss|cleared|ended",
      "gate_attempts": 0, "gate_fails": 0,
      "boss": { "plays": 0, "consec_fails": 0, "best_total": 0,
                "best_seg": [0, 0, 0], "thresh_total": 0.65, "thresh_seg": 0.6 },
      "ending_id": null
    }
  },
  "travel": { "from": null, "to": null, "at_ms": 0 }
}
```

**新增对话 flag**（走既有 `bn_adv_flags` 通道，经 `createDialogue({ onFlag })` 回写）：

`scene_a_open`、`scene_a_honest`、`scene_a_ask`、`scene_a_silent`、`scene_b_warmup_done`、`scene_b_clear`、`scene_b_wall_seen`、`scene_c_bar_talked`、`scene_c_clue`、`scene_c_order_213`、`scene_c_wall_seen`、`scene_d_gate_open`、`scene_d_boss_clear`。

> 命名统一 `scene_<岛>_<语义>`，与既有的 `luxi_past_revealed / shared_memory_core` 等不冲突。

---

## 8. 事件名一览（复用 `triggers` 的总线）

`triggers.js` 本身就有 `on(event)` / `emit(event, payload)`，**直接当事件总线用**，不新建 EventEmitter。

| 事件 | payload | 谁发 | 谁听 |
|---|---|---|---|
| `trigger:trig_isl_<x>_arrive` | `{id, player}` | triggers 自动 | 落地剧本、HUD 切岛名 |
| `scene:island-enter` | `{island, from}` | 落地回调 | HUD、镜头、BGM 切换 |
| `scene:island-leave` | `{island}` | 出发回调 | dispose 常驻件 |
| `scene:travel-open` / `scene:travel-commit` | `{from, to}` | 落脚锚点 | 光路面板 |
| `scene:talk` | `{script_id, npc}` | `dialogue.start` 前后 | 记忆/情绪系统 |
| `scene:pickup` | `{item, count, anchor}` | 拾取 | inventory、HUD |
| `scene:puzzle-hit` | `{puzzle, index, quality}` | 三个解密 | 音效、HUD、镜头微推 |
| `scene:puzzle-fail` | `{puzzle, reason}` | 同上 | 失败提示 |
| `scene:puzzle-solved` | `{puzzle, flags}` | 同上 | 解禁下一个锚点 |
| `scene:rhythm-start` | `{anchor, cfg}` | 打歌前 | 屏蔽其他交互 |
| `scene:rhythm-config` | `{mode, bpm, pass_acc}` | DJ 台 | 下次 start 读它 |
| `scene:rhythm-finish` | `{acc, grade, passed, plays, fails}` | `onFinish` | 存档、HUD、软保底判定 |
| `scene:boss-start` / `scene:boss-segment` / `scene:boss-finish` | `{seg, bpm}` / `{result}` | boss_stage 钩子 | 塔身谱面、结局解禁 |
| `scene:ending-pending` / `scene:ending-shown` | `{ending_id}` | 钢琴锚点 | 结局层、送回世界根 |
| `scene:lore-read` | `{lore_id}` | 墙类锚点 | lore 系统、图鉴 |

**接线纪律**：所有 `rhythm` / `boss` 结算都走**同一个** `scene:rhythm-finish` / `scene:boss-finish` 形状收敛，存档写入集中在 `island_scenes.js` 的一个 `commitProgress()` 里，不要散落在各锚点回调。

---

## 9. 锚点一览（与 `interaction_anchors.json` 一致）

| 岛 | 锚点 | kind | tier | 绑定的真实/占位件 | 玩法 |
|---|---|---|---|---|---|
| A | `anc_a_arrive` | story | — | `staff_path`（trigger） | 落地剧本 + 出发面板 |
| A | `anc_a_metronome` | puzzle | main | `a2_giant_metronome` ✅ | 三拍锁（本岛解密） |
| A | `anc_a_sheet_1` | puzzle | pickup | `a3_score_sheet` | 第 1 页谱（顺序 1） |
| A | `anc_a_sheet_2` | puzzle | pickup | `a3_score_sheet#2` | 第 2 页谱（顺序 2） |
| A | `anc_a_desk` | rhythm | main | `a4_reading_desk` | 听写关（本岛打歌）→ 第 3 页谱 |
| B | `anc_b_arrive` | story | — | `staff_path` | 落地 + 出发面板 |
| B | `anc_b_drum` | puzzle | main | `b2_drum_kit` ✅ | 四拍预热闸门 |
| B | `anc_b_stage` | rhythm | main | `b1_wooden_stage` ✅ | 主打歌（本岛打歌） |
| B | `anc_b_dj` | story | side | `b4_dj_console` | 难度自选（改写 cfg） |
| B | `anc_b_wall` | story | side | `b3_graffiti_wall` | 世界观点缀 |
| C | `anc_c_arrive` | story | — | `staff_path` | 落地 + 出发面板 |
| C | `anc_c_bar` | story | main | `c1_bar_counter` ✅ | 聆月给线索感觉 |
| C | `anc_c_player` | puzzle | main | `c2_record_player` | 黑胶顺序（本岛解密） |
| C | `anc_c_chair` | rhythm | side | `c4_tavern_chair#3` | 跟唱（本岛打歌，可跳过） |
| C | `anc_c_wall` | story | ambient | `c3_vinyl_wall` ✅ | 兜底提示 |
| D | `anc_d_arrive` | story | — | `staff_path` | 落地（无回程） |
| D | `anc_d_arch` | puzzle | main | `d2_harp_arch` ✅ | 三段顺序门 |
| D | `anc_d_ring` | rhythm | main | `d1_marble_ring_stage` ✅ | Boss 三段（本岛打歌） |
| D | `anc_d_piano` | story | main | `d4_grand_piano` ✅ | 结局（`act3_final_choice`） |
| D | `anc_d_tower` | story | side | `d3_metronome_tower` | BPM/段位监视（纯读） |

**"按现实已有什么来设计"的落地**（2026-11-18 复核磁盘：20 件里 **10 件真模**、10 件占位）：

- **真模 10 件**：`s1_island_tall`、`a1_bookshelf_corridor`、`a2_giant_metronome`、`b1_wooden_stage`、`b2_drum_kit`、`c1_bar_counter`、`c3_vinyl_wall`、`d1_marble_ring_stage`、`d2_harp_arch`、`d4_grand_piano`
- **占位 10 件**：`a3_score_sheet`、`a4_reading_desk`、`b3_graffiti_wall`、`b4_dj_console`、`c2_record_player`、`c4_tavern_chair`、`d3_metronome_tower`、`s2_island_mid`、`s3_island_flat`、`s4_staff_path`
- **20 个锚点里 8 个已是真模支撑**（A 解密、B 预热、B 打歌、C 线索、C 提示、D 门、D Boss、D 结局）；剩下 12 个中 **4 个是落脚点**（都指向尚未到货的 `s4_staff_path`），8 个落在占位件上。

**关于"要不要把支线锚点改绑到已成真模的件上"的判断：不改，因为这是空操作。**

锚点从一开始绑的就是 `props[].id`（`b2_drum_kit`、`c3_vinyl_wall`、`d2_harp_arch` 从来没被写成"占位块"），而 assembly 是**用同名 id 把占位几何换成真 GLB** —— 所以真件一到货，这些锚点自动就是真件支撑，位置/半径/玩法一行都不用改。真正需要动的只是元数据：`component_reality`（真/占位名单）和每个锚点的 `backing` 字段（`real` / `placeholder` + `glb` 路径），已更新。

**仍压在占位件上的 8 个锚点里，只有 C 岛两处（`anc_c_player` 唱片机解密、`anc_c_chair` 椅子跟唱）算"有真件可换而不换"**，其余是纯叙事/可视化（`a3` 拾取、`a4` 听写、`b3` 墙、`b4` 面板、`d3` 塔），换不换都不影响玩法。C 岛这两处**刻意不改绑**：唱机解密需要"能放唱片、会转"的载体，跟唱需要"坐具"语义；强行改绑 `c3_vinyl_wall`（墙）或 `c1_bar_counter`（吧台）会让玩法与 fiction 脱节，而这两个锚点的判定逻辑（输入序列 / rhythm 参数）与其几何**零耦合**，真模到货时同名替换即自动升级。**用叙事正确换"绑定真件"的账面好看，不划算。**

**没有任何核心玩法绑在买不起的件上**：四岛最关键的交互（A 解密、B 打歌、C 线索、D Boss、D 结局）全部落在**已到货的真模**上。

---

## 10. 实施清单（谁改哪个文件）

| 文件 | 动作 | 说明 |
|---|---|---|
| `adventure/island_scenes.js` | **新增** | 唯一新文件。`createIslandScenes({ THREE, scene, camera, renderer, stats, flags })` → `enter(id)` / `exit()` / `update(dt)` / `state()` / `interact()` / `dispose()`。内部：加载 GLB、读 layout 摆件、读 `interaction_anchors.json` 注册 `ix` 与 `triggers`、调各玩法模块、集中 `commitProgress()` |
| `adventure/dialogue.js` | 追加数据 | 在 `SCRIPTS` 里加 §3.1 等岛剧本（8~12 个剧本 id）；**不改** `createDialogue` 结构 |
| `adventure/config.js` | 新增参数（可选） | 如需岛内专属移动/相机参数，加 `islandCam: {...}` 到 `DEFAULTS`；不加也能跑（复用现有 `camDist 8.0`） |
| `adventure/adventure-ui.css` | 追加类 | `adv-isl-*`（岛名/进度/光路面板/预热 UI）。沿用现有 `adv-btn` / `adv-keycap` / `adv-ending` 变量 |
| `adventure/index.js` | 接线（≤30 行） | 世界根入口触发 → `enterIslandLine()`；`state()` 里加 `scenes: islandScenes.state()`；诊断口加 `__adv.scenes()` |
| `models/scenes/layout/*.json` | **不改** | 锚点表引用其 `props[].id` 与坐标，layout 由 assembly 拥有（写作用域分离） |
| `main.js` / `index.html` | **不改**（硬约束） | 四岛场景作为 `adventure/` 内部上下文切换 |

**四个解密/打歌模块的状态都不要自己存**：全部经 `scenes.state` 一个键读写，`enter(id)` 时 `load()`、任何 phase 变化 `commitProgress()`，这样 QA 的 `reboot` 也能复现。

---

## 11. QA 可断言点（照这个写测试）

诊断口：`__adv.scenes()` → 返回 `scenes.state` 的副本 + 当前锚点列表。

| # | 断言 | 怎么做 |
|---|---|---|
| 1 | 锚点表与 layout 一致 | 脚本已做：20 条锚点、每岛恰好 5 个、`component` 必须存在于对应 layout 的 `props[].id`（**按完整实例 id 比对**，含 `#2`/`#3`）、`pos === prop.pos + component_offset`、`world_pos === [pos[0], pos[2], -pos[1]]` |
| 2 | 每岛 puzzle ≥1、rhythm ≥1 | 同上（A 曾缺 rhythm，已修） |
| 3 | 动线不越级 | `enter('b_street')` 在无 `scene_a_open` 时必须 `{ok:false, reason:'locked'}` |
| 4 | 解密可确定性复现 | 三拍锁用 `__adv.tick(frames, dt)` 定相位后按 E；黑胶顺序直接 `input([2,1,3])`；顺序门同理。**不要依赖真实时钟** |
| 5 | 打歌参数真的生效 | `startRhythm` 后读 `rhythm.state()` 的 `bpm/duration`（A 岛 96/24、B 岛 128/36、C 岛 108/30）；门槛读 `rhythm.cfg.passAcc`（A 0.55 / B 0.6 / C 0.55）与结算 `result.pass`。注意 `passAcc` 不在 `state()` 里 |
| 6 | 软保底只在规定次数后触发 | A：连败 2 次 → approach 3.0 / passAcc 0.50；B：连败 2 次 → bpm 118，3 次 → passAcc 0.55；D：连败 3 次 → total 0.58 / seg 0.55 |
| 7 | Boss 不重复造谱 | `boss.chart()` 长度 === 36（3×12），`CHART_SEED='tower_finale'` 两次调用完全一致 |
| 8 | 结局不新增 | `listEndings().length === 6`；四岛全清 + 任意 stats → `evaluateEnding` 命中既有 6 个之一 |
| 9 | 存档只加一个键 | `Object.keys(store.all()).filter(k => k.startsWith('scenes.'))` 只含 `scenes.state` |
| 10 | 七岛回归不破 | `world.islands.length === 7` 仍成立（四岛是平行模块，没进 `ISLANDS`） |

---

## 12. 明确不做（避免范围蔓延）

1. **不新增结局**、不改 `endings.js` 的判定顺序。
2. **不重写 boss 谱面**：48s 三段、36 个拍点、`tower_finale` 全程复用。
3. **不做血条 / 多阶段变身 / 新音效**（沿用 `boss_stage.js` 既有边界 + `audio_sfx.js` 既有音效 id）。
4. **不加新物品 id**：`song_page`、`note_shard`、`pendant_shard` 够用；第三页谱也记 `song_page`。
5. **不改 layout JSON**（属 assembly 写作用域）；锚点靠 `props[].id + offset` 与 layout 解耦。
6. **不做多人 / 排行榜 / 每日任务**。
7. **不碰 `main.js` / `index.html`**（本轮硬约束）。

---

## 13. 风险与依赖

| 风险 | 影响 | 处置 |
|---|---|---|
| ~~`s1_island_tall` 未到货~~ **已到货（✅）** | D 岛基岩已是真模；`anc_d_*` 的 z 以岛顶面 0 为基准，本来就不依赖基岩几何 | 已解除；layout 的 fallback 仍保留作兜底 |
| `s4_staff_path` 未到货（唯一还没到的核心件） | 四岛之间没有看得见的光路，只有锚点与面板 | 入口/出发用 trigger + `staff_path` 占位条；真模到货后同名替换自动生效（4 个落脚锚点的 `backing` 已标 `placeholder`） |
| 占位件尺寸与真模差异 | 锚点若按几何中心写会漂 | 已统一按 `props[].id + component_offset` 算；**layout 由 assembly 拥有且本次任务期间已改过一版**，锚点已重算对齐。layout 再变时按 §2.2 那一行重算，不要手改 `pos` |
| 并行写作用域冲突 | task-7（assembly）与我（art2d）都碰 `models/scenes/layout/` | 我只写 `interaction_anchors.json` 一个文件，`island_*.json` 完全不动；锚点靠 offset 与 layout 解耦，避免互相踩 |
| 四岛场景 vs 七岛模式的相机/输入切换 | 可能出现双份输入监听 | 复用 `rhythm.isActive()` / `boss.state().running` / `dialogue.isOpen` 三重门禁，`enter/exit` 时 `ix.clear()` + `triggers.reset()` |
| 打歌失败挫败感 | 玩家卡在 B 岛 | 三档难度自选 + 自动降速（§4.3），保底后 `bpm 118 / passAcc 0.55` |
| 玩家读不到"顺序"线索 | 卡在 C/D 岛 | C 岛连错 3 次 → `anc_c_wall` 灯光兜底；D 岛连错 3 次 → 塔身闪谱面 |

---

## 附：一条动线的时长估算（给节奏把控）

| 岛 | 故事 | 解密 | 打歌 | 合计（首次，中等水平） |
|---|---|---|---|---|
| A 学者岛 | ~1.5 min | ~2.5 min（含 1 次失败） | 24s × 1.3 ≈ 0.5 min | **≈ 4.5 min** |
| B 市井岛 | ~2 min | ~1 min（预热） | 36s × 1.5 ≈ 0.9 min | **≈ 4 min** |
| C 休整岛 | ~1.5 min | ~1.5 min | 30s（可选）≈ 0.5 min | **≈ 3.5 min** |
| D 终局岛 | ~2 min | ~1 min | 48s × 2 ≈ 1.6 min | **≈ 4.5 min** |
| **合计** | | | | **≈ 16~17 min**（熟练后 ≈ 10 min） |

四岛各 3~5 分钟、一条动线 15 分钟上下，符合"每个岛屿传送到一个空间，发生故事、解密、打歌"的体量定位。
