# 四岛锚点 → 主流程接线表（Phase 6）

> 执行依据 task-12（webgl 主责写代码，art2d 出接线规格）。
> 数据来源：[`interaction_anchors.json`](../models/scenes/layout/interaction_anchors.json)（20 个锚点）
> 机读版：[`anchor_wiring.json`](../models/scenes/layout/anchor_wiring.json)（20 条，与本表一一对应，同一脚本生成，不会打架）
> **状态：20/20 全覆盖 · 17 wired · 3 needs_hook · 0 deliberately_unwired · flag 链 0 断点**

---

## 0. 两个口径结论（决定第 2 列怎么写，读了源码）

### 0.1 `interaction.js` 的 anchor = **three.js 世界坐标**

| 位置 | 代码 | 含义 |
|---|---|---|
| `interaction.js:165-170` | `const a = rec.anchor` → `dx = a.x - pos.x; dy = a.y - pos.y; dz = a.z - pos.z` | 直接相减，**内部无任何坐标变换** → 传什么空间就按什么空间算 |
| `interaction.js:266` | `evaluate(rec, pos, …)`，`pos` 来自 `ctx.pos` | 传入的是玩家**世界坐标** |
| `interaction.js:75` | `normalizeFacing(yaw) → {x: sin(yaw), z: cos(yaw)}` | yaw 绕 **Y 轴**，facing 在 **XZ 平面** |

**结论**：`register({ anchor })` 必须传 three 世界坐标 = `{x: pos[0], y: pos[2], z: -pos[1]}`，**数值等于 anchors 表的 `world_pos`，直接复制，不要再算一次**。
误传 `pos` 原值的后果：纵深镜像 + 高度串轴，所有锚点飘到岛另一侧和地下。

### 0.2 `triggers.js` 的区域 = **AABB 盒**（`THREE.Box3`），不是半径

| 位置 | 代码 | 含义 |
|---|---|---|
| `triggers.js:51-56` | `new THREE.Box3(Vector3(def.min), Vector3(def.max))` | `min`/`max` 两角点，**三轴闭区间** |
| `triggers.js:77` | `contains(box, p)` → `p.x>=min.x && p.x<=max.x && …` | 盒内判定 |
| `triggers.js:57-65` | `once` 默认 **true**；`onEnter` 返回 `false` = 不消费，下帧重试 | 可用于"对话中不打断" |
| `triggers.js:113-114` | `emit('trigger:'+id)` / `emit('trigger')` | 触发后自动发事件，可直接当总线 |

**结论**：4 个到达锚点用 `binds.box_three`（已在 anchors 表里算好，**直接引用勿重算**）。
换算关系 `three = [x, z, -y]`，**layout 的 y 区间取负后两端互换**：`x[-3,3] y[5.4,7.6] z[0,2.6]` → `min[-3,0,-7.6] max[3,2.6,-5.4]`。

### 0.3 两条让 webgl 少写代码的既有能力

1. **`disabled` 是 `interaction.js` 原生能力**（`:190` `const disabled = rec.disabled === true`，`state()` 给 `reason:'disabled'`）。解禁只需 `rec.disabled = false`（`register()` 返回同一对象），**不要 unregister/register**。
2. **优先级交给 `tier`**：`tier:'main'`(1.0) / `side`(0.66) / `pickup`(0.33) / `ambient`(0.1)，`interaction.js:228-234` 的排序会保证"主线永远优先于拾取"，**不用自己写抢选逻辑**。

---

## 1. A 岛 · 学者岛 / 失声图书馆（5）

存档根：`scenes.state.islands.a_library`

| anchor_id | 接线方式（确切参数） | 触发后干什么 | flags（requires → produces） | 存档字段 | status |
|---|---|---|---|---|---|
| `anc_a_arrive` | `triggers.add` `{id:'trig_isl_a_arrive', min:[-3,0,-7.6], max:[3,2.6,-5.4], once:true}` | `onEnter`：`if(dialogue.isOpen||rhythm.isActive()) return false;` → `dialogue.start('a_arrive_intro')`；`emit('scene:island-enter')` | — → — | `current` · `visited.a_library` | **wired**（剧本待写） |
| `anc_a_metronome` | `register({anchor:{x:0,y:1.0,z:-0.2}, radius:2.4, tier:'main'})` | `islands.js onPuzzleInteract()`（`puzzle.kind='beat'`，period 1.5s / hit 0.12 / hits 3 / miss_reset 3）；emit `scene:puzzle-hit`/`solved` | — → `scene_a_metronome_done` | `phase` · `metronome_hits` · `metronome_misses` · `given_up_period` | **wired** |
| `anc_a_sheet_1` | `register({anchor:{x:-1.9,y:1.2,z:0.2}, radius:1.8, tier:'pickup', disabled:true})` | `inventory.add(song_page,1)` + 乐谱降高 2.6→1.2；emit `scene:pickup` | `metronome_hits>=1` → — | `sheets[]` · `inventory.counts.song_page` | **needs_hook** |
| `anc_a_sheet_2` | `register({anchor:{x:1.85,y:1.2,z:0.6}, radius:1.8, tier:'pickup', disabled:true})` | 同上（order 2，降高 3.3→1.2）；顺序错 → emit `scene:puzzle-fail` | `metronome_hits>=2` → — | `sheets[]` · `sheet_fails` · `inventory.counts.song_page` | **needs_hook** |
| `anc_a_desk` | `register({anchor:{x:3.6,y:1.0,z:-0.4}, radius:2.4, tier:'main', disabled:true})` | `islands.js startRhythm()`：`{girl:'luxi',bpm:96,duration:24}` + cfg `approach 2.6 / passAcc 0.55`；emit `scene:rhythm-*` | `scene_a_metronome_done` → **`scene_a_open`** | `rhythm.{plays,fails,best_acc,cleared}` · `phase='done'` | **wired** |

## 2. B 岛 · 市井岛 / 街角舞台（5）

存档根：`scenes.state.islands.b_street`

| anchor_id | 接线方式（确切参数） | 触发后干什么 | flags（requires → produces） | 存档字段 | status |
|---|---|---|---|---|---|
| `anc_b_arrive` | `triggers.add` `{id:'trig_isl_b_arrive', min:[-3.2,0,-7.8], max:[3.2,2.6,-5.6], once:true}` | `dialogue.start('b_arrive_intro')`；emit `scene:island-enter` | — → — | `current` · `visited.b_street` | **wired**（剧本待写） |
| `anc_b_drum` | `register({anchor:{x:-1.5,y:1.0,z:0.9}, radius:2.2, tier:'main'})` | `onPuzzleInteract()`（`kind='beat'`，hits 4 / min_pass 3 / period 0.75s / perfect 0.075 / good 0.18）；emit `scene:puzzle-hit`/`solved` | — → `scene_b_warmup_done` | `phase` · `warmup_hits` | **wired** |
| `anc_b_stage` | `register({anchor:{x:0,y:1.7,z:-0.3}, radius:2.8, tier:'main', disabled:true})` | `startRhythm()`：`{girl:'aliu',bpm:128,duration:36}`（默认档）；emit `scene:rhythm-*` | `scene_b_warmup_done` → **`scene_b_clear`** | `rhythm.{plays,fails,consec_fails,best_acc,cleared}` | **wired** |
| `anc_b_dj` | `register({anchor:{x:1.7,y:1.2,z:0.1}, radius:2.2, tier:'side'})` | `dialogue.start('b_dj_panel')` → 三档：118/0.55 · 128/0.60 · 140/0.66(+favor3)，写入**下一次** startRhythm；emit `scene:rhythm-config` | — → — | `rhythm.cfg.{bpm,pass_acc,mode}` | **needs_hook** |
| `anc_b_wall` | `register({anchor:{x:0,y:1.2,z:5.0}, radius:2.2, tier:'side'})` | `dialogue.start('b_wall_lore')` + `lore.js`（`CHRONICLE`/`TERMS`/`allReadables`）；emit `scene:lore-read` | — → `scene_b_wall_seen`（孤儿） | 可选标记 | **wired**（剧本待写） |

## 3. C 岛 · 休整岛 / 回声酒馆（5）

存档根：`scenes.state.islands.c_tavern`

| anchor_id | 接线方式（确切参数） | 触发后干什么 | flags（requires → produces） | 存档字段 | status |
|---|---|---|---|---|---|
| `anc_c_arrive` | `triggers.add` `{id:'trig_isl_c_arrive', min:[-2.6,0,-7.4], max:[2.6,2.6,-5.2], once:true}` | `dialogue.start('c_arrive_intro')`；emit `scene:island-enter` | — → — | `current` · `visited.c_tavern` | **wired**（剧本待写） |
| `anc_c_bar` | `register({anchor:{x:0,y:1.0,z:1.7}, radius:2.4, tier:'main'})` | `dialogue.start('c_lingyue_clue')`；解禁 `anc_c_player` / `anc_c_chair`（`rec.disabled=false`）；emit `scene:talk`/`clue-hint` | — → `scene_c_bar_talked` | `phase` | **wired**（剧本待写） |
| `anc_c_player` | `register({anchor:{x:-3.4,y:1.0,z:-0.2}, radius:2.2, tier:'main', disabled:true})` | `onSequenceKey()` / `solvePuzzle()`（`kind='sequence'`，`[2,1,3]`，A/S/D 或数字键）；emit `scene:puzzle-*` | `scene_c_bar_talked` → **`scene_c_clue`** + **`scene_c_order_213`** | `phase` · `order_attempts` · `order_input[]` | **wired** |
| `anc_c_chair` | `register({anchor:{x:2.6,y:1.0,z:-2.5}, radius:2.2, tier:'side', disabled:true})` | `startRhythm()`：`{girl:'lingyue',bpm:108,duration:30}` + cfg `approach 2.4 / passAcc 0.55`；emit `scene:rhythm-*` | `scene_c_bar_talked` → `scene_c_sang`（孤儿，可选） | `rhythm.{plays,cleared,best_acc}` | **wired** |
| `anc_c_wall` | `register({anchor:{x:0,y:1.3,z:4.8}, radius:2.2, tier:'ambient'})` | `dialogue.start('c_wall_hint')`（连错 3 次后灯光闪正确顺序）；emit `scene:lore-read` | — → `scene_c_wall_seen`（孤儿） | 可选标记 | **wired**（剧本待写） |

## 4. D 岛 · 终局岛 / 遗迹乐台（5）

存档根：`scenes.state.islands.d_ruins`

| anchor_id | 接线方式（确切参数） | 触发后干什么 | flags（requires → produces） | 存档字段 | status |
|---|---|---|---|---|---|
| `anc_d_arrive` | `triggers.add` `{id:'trig_isl_d_arrive', min:[-3,0,-7.8], max:[3,2.6,-5.6], once:true}` | `dialogue.start('d_arrive_intro')`；emit `scene:island-enter` | — → — | `current` · `visited.d_ruins` | **wired**（剧本待写） |
| `anc_d_arch` | `register({anchor:{x:0,y:1.0,z:5.1}, radius:2.6, tier:'main', disabled:true})` | `onSequenceKey()`/`solvePuzzle()`（`[2,1,3]`，lenient）；emit `scene:puzzle-*` | **`scene_c_order_213`（跨岛，来自 C）** → `scene_d_gate_open` | `phase` · `gate_attempts` · `gate_fails` | **wired** |
| `anc_d_ring` | `register({anchor:{x:0,y:1.5,z:-0.8}, radius:3.0, tier:'main', disabled:true})` | 预览：`startRhythm()` `{girl:'lingyue',bpm:96,duration:45,approach:1.8,passAcc:0.65}`；正式：`boss_stage.start()`（48s 三段 96→108→84→96，seg≥0.6 且 total≥0.65）；emit `scene:rhythm-*` / `scene:boss-*` | `scene_d_gate_open` → **`scene_d_boss_clear`** | `boss.{plays,consec_fails,best_total,best_seg,thresh_total,thresh_seg}` | **wired** |
| `anc_d_piano` | `register({anchor:{x:0.4,y:1.4,z:0.2}, radius:2.2, tier:'main', disabled:true})` | `dialogue.start('act3_final_choice')`（**已存在**）→ `evaluateEnding(stats,flags)` → `showEnding(ending, host)`；emit `scene:ending-pending`/`shown` | `scene_d_boss_clear` → `choice_keep` / `ending_keep_three`（被 endings.js 消费） | `phase='ended'` · `ending_id` · `endings.seen` | **wired** |
| `anc_d_tower` | `register({anchor:{x:5.4,y:1.2,z:2.0}, radius:2.4, tier:'side'})` | 纯读数：显示当前段名 + 实时 BPM（复用 `islands.js toast()` `:320`）；emit `scene:boss-segment` | — → — | 不落存档 | **wired** |

---

## 5. needs_hook 汇总（给 webgl 的行动清单）

| anchor_id | 缺什么 | 在哪个文件补 | 建议做法 |
|---|---|---|---|
| `anc_a_sheet_1`<br>`anc_a_sheet_2` | `islands.js` 没有背包集成（grep `inventory`/`pickup`/`song_page` 全无），拾取无落库、无降高动画 | `adventure/islands_integration.js`（新建层） | `import { createInventory } from './inventory.js'`，用 `inventory.counts.song_page` 记账；降高直接用 `islands.js` 的 `tween()`（`:306`）改 GLB 节点 y。**不要扩 `interaction.js`**，register 本身装得下 |
| `anc_b_dj` | 难度三档无入口：`islands.js applyRhythmCfg(cfg)`（`:1319`）每次 `startRhythm` 都从只读 `ISLANDS[].rhythm` 覆写，且仓内无难度选择 UI | `adventure/islands_integration.js` + 可选最小改 `islands.js` | 优先：integration 维护 `override{aug_bpm,aug_passAcc}`，在 `startRhythm()` 前后包一层（先 `applyRhythmCfg` 再覆盖 `rhythm.cfg`）。若坚持不改 `islands.js`，则用 `__islands`/事件在 start 前写入 `rhythm.cfg`（`rhythm.cfg` 是可变对象），但仍需一个"下一次 start 读它"的钩子 → 最省事是给 `islands.js` 加 10 行 setter（**先跟 Lead 报备**，task-12 允许"接口确实缺 hook 时最小化扩展"） |

**其余 17 条 wired**：只靠 `register`/`triggers.add` + 既有模块既有 API（`dialogue.start` / `rhythm.start` / `islands.js` 的 `onPuzzleInteract`/`onSequenceKey`/`solveProblem`/`startRhythm` / `endings.evaluateEnding` / `lore.js`）即可接上，**不需要扩 `interaction.js` 或 `triggers.js`**。

---

## 6. 四岛 flag 解锁链（Mermaid）

```mermaid
flowchart TD
    A0["A 落地 anc_a_arrive"] --> A1["anc_a_metronome<br/>节拍锁 3 拍<br/>→ scene_a_metronome_done"]
    A1 --> A2["anc_a_sheet_1/2<br/>拾取 requires hits≥1/≥2"]
    A1 --> A3["anc_a_desk<br/>听写关 96BPM/24s/passAcc .55"]
    A3 -->|produces| F_OPEN["scene_a_open"]
    F_OPEN -->|travel 闸门| B0["进入 B 岛"]
    B0 --> B1["anc_b_drum<br/>预热 4 拍<br/>→ scene_b_warmup_done"]
    B1 -->|解禁 disabled| B2["anc_b_stage<br/>128BPM/36s/passAcc .60"]
    B2 -->|produces| F_BCLEAR["scene_b_clear"]
    F_BCLEAR -->|travel 闸门| C0["进入 C 岛"]
    C0 --> C1["anc_c_bar<br/>聆月线索<br/>→ scene_c_bar_talked"]
    C1 -->|解禁| C2["anc_c_player<br/>黑胶顺序 2-1-3"]
    C1 -->|解禁| C3["anc_c_chair<br/>跟唱 108BPM/30s（可选）"]
    C2 -->|produces| F_CLUE["scene_c_clue"]
    C2 -->|produces| F_213["scene_c_order_213"]
    F_CLUE -->|travel 闸门| D0["进入 D 岛"]
    F_213 -->|跨岛 requires| D1["anc_d_arch<br/>三段顺序门 2-1-3<br/>→ scene_d_gate_open"]
    D0 --> D1
    D1 --> D2["anc_d_ring<br/>Boss 打歌 48s 三段"]
    D2 -->|produces| F_BOSS["scene_d_boss_clear"]
    F_BOSS --> D3["anc_d_piano<br/>act3_final_choice + evaluateEnding"]
    D3 --> E["6 结局之一（endings.js 既有）"]

    C3 -.->|孤儿·可选| O1["scene_c_sang"]
    C4["anc_c_wall"] -.->|孤儿| O2["scene_c_wall_seen"]
    B4["anc_b_wall"] -.->|孤儿| O3["scene_b_wall_seen"]
    style O1 fill:#3a3a20,stroke:#d0a020
    style O2 fill:#3a3a20,stroke:#d0a020
    style O3 fill:#3a3a20,stroke:#d0a020
    style F_213 fill:#204a3a,stroke:#40c090
```

### 断点检查结论（脚本核过，不是目测）

| 检查项 | 结果 |
|---|---|
| 每个 `requires.flag` 都有 producer | ✅ **0 断点**（14 个旗标全部有产出方） |
| 有 producer 无 consumer（孤儿） | ⚠️ **3 个**：`scene_b_wall_seen` / `scene_c_sang` / `scene_c_wall_seen` —— 均为**支线/可选**内容，只用于进度或关系值，**不阻塞动线**（Mermaid 里虚线圈出）。`choice_keep` / `ending_keep_three` 由 `endings.js` 消费，不算孤儿 |
| A 岛双产出冲突 | ✅ 已修：原本 `anc_a_metronome` 与 `anc_a_desk` 都写 `scene_a_open`，已把节拍器改成内部的 `scene_a_metronome_done`（`scene_a_open` 只由听写关产出） |

---

## 7. 三条实现红线（每条都对应一个真坑）

| # | 红线 | 具体做法 |
|---|---|---|
| **R1** | `rhythm.cfg` 是**全局单例**（`rhythm_stage.js:721` `cfg: RHYTHM_CFG` 就是导出对象本体） | `start()` 前写本岛值；`scene:rhythm-finish` 后调 `islands.js restoreRhythmCfg()`（`:1334`）或手写照回 `{bpm:128,duration:36,passAcc:0.6,approach:2.2}`。不恢复会污染下一岛与主玩法 |
| **R2** | **`passAcc` 不在 `rhythm.state()`** | 断言门槛读 `rhythm.cfg.passAcc` 或结算后的 `result.pass` / `result.accuracy`。`state()` 只给 `bpm/duration/windows/...` |
| **R3** | **4 岛绝不能进 `world.js` 的 `ISLANDS`** | `qa/airwall_qa.mjs` 断言 `world.islands.length === 7`。四岛走 `islands.js`（GLB + 锚点 + 机关/打歌）→ `islands_integration.js`（挂主流程）这条平行线 |

---

## 8. 装饰件检查（Lead 特别关心的一项）

**结论：20 个锚点无一绑定装饰件，`decor_component` 全为 `false`。**

| 被怀疑的装饰件 | 是否被锚点绑定 |
|---|---|
| `b3_bulbs` | ❌ 未绑定（`anc_b_wall` 绑的是 `b3_graffiti_wall` 本件） |
| `c_table_a` / `c_table_b` | ❌ 未绑定 |
| `c_lamp` | ❌ 未绑定 |
| `d_core_glow` | ❌ 未绑定（Boss 通关点亮是视觉，不挂锚点） |

⚠ 一个需要区分的情况：**4 个 `*_arrive` 锚点的 `component` 是 `staff_path`**，它不是 `props[]` 里的条目，而是 layout 的**顶层 section**（`{width, y_from, y_to, z}`）。表里 `component_kind: "layout_section"` 标出来了，**这不是缺件**，webgl 不要去找 `staff_path.glb`。

---

## 9. 内容缺口（不是接线缺口，但会挡住验收"故事锚点打通"）

以下剧本 id 在接线表里被 `dialogue.start()` 引用，但**目前不存在**（`dialogue.js` 的 `SCRIPTS` 与 `lore.js` 的 `ISLAND_NPC_SCRIPTS` 里都没有）：`a_arrive_intro`、`a_luxi_first_meet`、`a_desk_pass`、`b_arrive_intro`、`b_aliu_first_meet`、`b_dj_panel`、`b_wall_lore`、`c_arrive_intro`、`c_lingyue_clue`、`c_wall_hint`、`d_arrive_intro`（11 个）。
`act3_final_choice` **已存在**，D 岛结局可直接用。

建议：webgl 先放**最小骨架剧本**（每个 2~3 句 + `end:true`）打通流程，正文由我按 `docs/island_gameplay_design.md` §3.1/§4.1/§5.1/§6.1 的 4 拍结构补齐——**别等文案阻塞接线验收**。

---

## 10. 机读字段说明（`anchor_wiring.json`）

| 字段 | 含义 |
|---|---|
| `anchor_id` / `island` / `kind` | 与 anchors 表一致 |
| `component` / `component_kind` / `decor_component` | `prop` 或 `layout_section`；装饰件标记（全 false） |
| `wiring.api` / `wiring.kinds` / `wiring.params` | `interaction.register` 的参数（`anchor` 直接等于 `world_pos`）或 `triggers.add` 的参数（`min`/`max` 直接等于 `binds.box_three`） |
| `action` | 调用哪个模块的哪个 API、哪个剧本 id、emit 哪些事件 |
| `flags.requires` / `.produces` / `.consumed_by` | 解锁链的输入/输出/**谁消费它**（这一列专门用来抓断点） |
| `save.path` / `save.keys` | 存档根 + 具体 key（全部落在 `scenes.state.islands.<a_library·b_street·c_tavern·d_ruins>`） |
| `status` / `status_reason` / `content_gap` | 接线状态（**20 条无空值**）；needs_hook 的原因；剧本缺口 |
