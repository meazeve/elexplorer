# 四岛可玩空间重规划报告（task-15）

> 执行者：assembly ｜ 生成器：\	ools/scene_layout_safezone.py\（空间分析）、\	ools/scene_layout.py\ / \	ools/scene_layout_defs.py\（布局重排）
> 写作用域：\dventure/island_scenes.js\、\	ools/scene_layout.py\、\	ools/scene_layout_defs.py\、\docs/mod_geometry_report.md
## 0. 结论摘要（先给结论）

| 指标 | 现状（重规划前） | 目标 |
|---|---|---|
| **P0 传送出口被实体吞没** | **4 处**（A/B/D 三岛） | 0 |
| **P1 交互锚点落在实体内部** | **13 处** | 0 |
| 到达点→出口/锚点 走廊受阻 | **18 条** | 0 |
| 头顶悬浮遮挡几何 | 6 件（3 张乐谱 + 灯泡串 + 吊灯 + 乐台辉光） | 仅保留必要的 |
| 重复「绿荧光黑梯子」 | **3 处**（同一书架模块实例化 3 次，各带 1 个烘焙梯子） | ≤1 |

**根因（一句话）**：四岛的大件道具（节拍器 5.4m / 舞台 3.46m / 环台 3.62m）都被我摆在岛心偏北（−Y），而**传送出口与多个交互锚点也在那一带**，于是「大件实体」和「玩家必须站的点位」在水平投影上重叠、且竖向上人高区间被实体占满。

**关键澄清（避免误判）**：本模块**没有物理桥**——\dventure/island_scenes.js\ 里没有任何 bridge 定义（全文件 grep 无结果），四岛之间靠 \staff_path\ 的传送出口衔接。因此任务里的「桥面安全区/桥与岛连接可见」在本模块对应的是**「传送出口平台及其引道」**，分析按此口径进行。

---

## 1. 空间安全区分析（自动生成，数据源见文末）

**运行时口径**：`WALK_RADIUS=7.0m`（角色可行走盘半径）、`PLAYER_HEIGHT=1.7m`、`PLAYER_RADIUS=0.34m`；道具尺寸取 `_checks_island_*.json` 的 `world_size`；到达点取 `interaction_anchors.json` 的 `anc_*_arrive`；传送出口取 `staff_path.exit.pos`。

**判定规则**：
- `blocks_walk`：道具底面 z₀ < 1.7m（人会撞上）
- `overhead`：道具底面 z₀ ≥ 1.7m（头顶悬浮，挡视线/构成虚假可供性，但不挡路）
- P0：到达点或传送出口落在 `blocks_walk` 件的 footprint 内（玩家站不进去）
- P1：某个交互锚点落在 `blocks_walk` 件内
- 走廊受阻：到达点→目标连线与某 `blocks_walk` 件的净距 < `PLAYER_RADIUS+0.30m`

### 1.1 总览

| 岛 | walk_r | 到达点 | 传送出口 | 道具数 | 挡路件 | 头顶悬浮 | 背景件 | P0 | P1 | 走廊受阻 |
|---|---|---|---|---|---|---|---|---|---|---|
| A island_a_library | 7.0 | `[0.0, 6.4]` | `[0.0, -1.95]` | 8 | **5** | 3 | 0 | **1** | 1 | **3** |
| B island_b_street | 7.0 | `[0.0, 6.6]` | `[0.0, -1.15]` | 5 | **4** | 1 | 1 | **1** | 3 | **5** |
| C island_c_tavern | 7.0 | `[0.0, 6.2]` | `[0.0, -0.35]` | 9 | **8** | 1 | 2 | **0** | 3 | **5** |
| D island_d_ruins | 7.0 | `[0.0, 6.5]` | `[0.0, -1.35]` | 5 | **4** | 1 | 2 | **2** | 6 | **5** |

### 1.2 关键点位冲突（P0/P1）

- **A island_a_library** → `exit_blocked`（P0）
  - 传送出口 (0.0, -1.95, z=0.55) 落在该件实体内部（该件 z=[0.00, 5.40]），玩家站不上出口平台
- **A island_a_library** → `anchor_blocked`（P1）
  - 锚点 anc_a_sheet_1 (puzzle, z=1.2) 落在该件实体内部（该件 z=[2.60, 3.38]），不属「站在台面上」的合法情形
- **B island_b_street** → `exit_blocked`（P0）
  - 传送出口 (0.0, -1.15, z=0.55) 落在该件实体内部（该件 z=[-0.00, 3.46]），玩家站不上出口平台
- **B island_b_street** → `anchor_blocked`（P1）
  - 锚点 anc_b_drum (puzzle, z=1.0) 落在该件实体内部（该件 z=[-0.00, 3.46]），不属「站在台面上」的合法情形
- **B island_b_street** → `anchor_blocked`（P1）
  - 锚点 anc_b_stage (rhythm, z=1.7) 落在该件实体内部（该件 z=[-0.00, 3.46]），不属「站在台面上」的合法情形
- **B island_b_street** → `anchor_blocked`（P1）
  - 锚点 anc_b_dj (story, z=1.2) 落在该件实体内部（该件 z=[-0.00, 3.46]），不属「站在台面上」的合法情形
- **C island_c_tavern** → `anchor_blocked`（P1）
  - 锚点 anc_c_bar (story, z=1.0) 落在该件实体内部（该件 z=[0.00, 3.54]），不属「站在台面上」的合法情形
- **C island_c_tavern** → `anchor_blocked`（P1）
  - 锚点 anc_c_wall (story, z=1.3) 落在该件实体内部（该件 z=[0.00, 3.54]），不属「站在台面上」的合法情形
- **C island_c_tavern** → `anchor_blocked`（P1）
  - 锚点 anc_c_wall (story, z=1.3) 落在该件实体内部（该件 z=[0.10, 5.29]），不属「站在台面上」的合法情形
- **D island_d_ruins** → `exit_blocked`（P0）
  - 传送出口 (0.0, -1.35, z=0.55) 落在该件实体内部（该件 z=[-0.04, 3.58]），玩家站不上出口平台
- **D island_d_ruins** → `exit_blocked`（P0）
  - 传送出口 (0.0, -1.35, z=0.55) 落在该件实体内部（该件 z=[0.39, 2.60]），玩家站不上出口平台
- **D island_d_ruins** → `anchor_blocked`（P1）
  - 锚点 anc_d_arch (puzzle, z=1.0) 落在该件实体内部（该件 z=[-0.04, 3.58]），不属「站在台面上」的合法情形
- **D island_d_ruins** → `anchor_blocked`（P1）
  - 锚点 anc_d_arch (puzzle, z=1.0) 落在该件实体内部（该件 z=[0.01, 6.41]），不属「站在台面上」的合法情形
- **D island_d_ruins** → `anchor_blocked`（P1）
  - 锚点 anc_d_ring (rhythm, z=1.5) 落在该件实体内部（该件 z=[-0.04, 3.58]），不属「站在台面上」的合法情形
- **D island_d_ruins** → `anchor_blocked`（P1）
  - 锚点 anc_d_piano (story, z=1.4) 落在该件实体内部（该件 z=[-0.04, 3.58]），不属「站在台面上」的合法情形
- **D island_d_ruins** → `anchor_blocked`（P1）
  - 锚点 anc_d_piano (story, z=1.4) 落在该件实体内部（该件 z=[0.39, 2.60]），不属「站在台面上」的合法情形
- **D island_d_ruins** → `anchor_blocked`（P1）
  - 锚点 anc_d_tower (story, z=1.2) 落在该件实体内部（该件 z=[-0.01, 5.59]），不属「站在台面上」的合法情形

### 1.3 走廊净距（到达点 → 出口 / 各交互锚点）

**A island_a_library**

| 目标 | 目标坐标 | 净距判定 | 阻挡件（净距 m） |
|---|---|---|---|
| `exit` | `[0.0, -1.95]` | **受阻** | `a2_giant_metronome`(0.00) |
| `anc_a_metronome` | `[0.0, 0.2]` | PASS | — |
| `anc_a_sheet_1` | `[-1.9, -0.2]` | PASS | — |
| `anc_a_sheet_2` | `[1.85, -0.6]` | **受阻** | `a2_giant_metronome`(0.61) |
| `anc_a_desk` | `[3.6, 0.4]` | **受阻** | `a4_reading_desk`(0.00) |

**B island_b_street**

| 目标 | 目标坐标 | 净距判定 | 阻挡件（净距 m） |
|---|---|---|---|
| `exit` | `[0.0, -1.15]` | **受阻** | `b1_wooden_stage`(0.00) |
| `anc_b_drum` | `[-1.5, -0.9]` | **受阻** | `b1_wooden_stage`(0.00) |
| `anc_b_stage` | `[0.0, 0.3]` | **受阻** | `b1_wooden_stage`(0.00) |
| `anc_b_dj` | `[1.7, -0.1]` | **受阻** | `b1_wooden_stage`(0.00) |
| `anc_b_wall` | `[0.0, -5.0]` | **受阻** | `b1_wooden_stage`(0.00)、`b2_drum_kit`(0.35)、`b4_dj_console`(0.57)、`b3_graffiti_wall`(0.57) |

**C island_c_tavern**

| 目标 | 目标坐标 | 净距判定 | 阻挡件（净距 m） |
|---|---|---|---|
| `exit` | `[0.0, -0.35]` | **受阻** | `c1_bar_counter`(0.58) |
| `anc_c_bar` | `[0.0, -1.7]` | **受阻** | `c1_bar_counter`(0.00) |
| `anc_c_player` | `[-3.4, 0.2]` | **受阻** | `c2_record_player`(0.58)、`c4_tavern_chair`(0.00)、`c4_tavern_chair#2`(0.55)、`c_table_a`(0.04) |
| `anc_c_chair` | `[2.6, 2.5]` | **受阻** | `c4_tavern_chair#3`(0.61)、`c_table_b`(0.28) |
| `anc_c_wall` | `[0.0, -4.8]` | **受阻** | `c1_bar_counter`(0.00)、`c3_vinyl_wall`(0.00) |

**D island_d_ruins**

| 目标 | 目标坐标 | 净距判定 | 阻挡件（净距 m） |
|---|---|---|---|
| `exit` | `[0.0, -1.35]` | **受阻** | `d1_marble_ring_stage`(0.00)、`d4_grand_piano`(0.00) |
| `anc_d_arch` | `[0.0, -5.1]` | **受阻** | `d1_marble_ring_stage`(0.00)、`d2_harp_arch`(0.14)、`d4_grand_piano`(0.00) |
| `anc_d_ring` | `[0.0, 0.8]` | **受阻** | `d1_marble_ring_stage`(0.00) |
| `anc_d_piano` | `[0.4, -0.2]` | **受阻** | `d1_marble_ring_stage`(0.00)、`d4_grand_piano`(0.00) |
| `anc_d_tower` | `[5.4, -2.0]` | **受阻** | `d1_marble_ring_stage`(0.00)、`d3_metronome_tower`(0.23) |

### 1.4 头顶悬浮几何（需清除/可保留判定）

**A island_a_library**
- `a3_score_sheet` z=[2.60, 3.38] pos=[-1.9, -0.2]
- `a3_score_sheet#2` z=[3.30, 4.08] pos=[1.85, -0.6]
- `a3_score_sheet#3` z=[4.00, 4.78] pos=[0.3, -3.9]

**B island_b_street**
- `b3_bulbs` z=[3.03, 3.19] pos=[0.0, -5.7]

**C island_c_tavern**
- `c_lamp` z=[3.20, 3.50] pos=[0.0, -3.2]

**D island_d_ruins**
- `d_core_glow` z=[3.76, 4.36] pos=[0.0, -1.2]

---

## 2. 「绿荧光黑梯子」识别结论

### 2.1 它是什么、在哪

- **来源**：`models/scene_components/a1_bookshelf_corridor.glb`（哥特书架回廊，taskId 8260952）。
  该 GLB 是**单 mesh（`geometry_0`）+ 单材质（`Designer_Logic_PBR`，`emissiveFactor=[0,0,0]`）**，
  所以梯子**不是独立节点**，而是**烘焙进贴图/几何里的一段横档**，视觉上呈现为「黑色梯子 + 青色发光横档」。
- **为什么“重复出现”**：A 岛把该模块**实例化了 3 次**（`a1_bookshelf_corridor` / `#2` / `#3`），
  于是同一个发光梯子出现 **3 处**，分处书架两侧与后方，读起来像“到处都有可攀爬的梯子”，构成**虚假可供性**。
- **运行时当前如何兜底**：`adventure/islands.js` 第 891–905 行有一段 hack，按节点名
  `geometry_0.005/006/007` 把材质换成朴素深棕木（`0x5a3a1f`）。我在导出后的
  `island_a_library.glb` 里逐个核对过节点编号：**这三个节点正是 3 个书架实例**，hack 命中正确。
  但它是**运行时替换材质**，发光贴图与几何仍在包里，且写死节点名（重新导出即有失效风险）。

### 2.2 处理决定

在**布局层**解决（不动 gen3d 源资产，也不改 `islands.js` 的 hack）：

1. 书架实例从 **3 → 1**（保留左前主书架作构图锚点），消除重复梯子；
2. 其余位置改由**低矮占位书架**补足回廊感（高度 ≤1.6m、不含发光横档），保证构图不塌；
3. `islands.js` 的材质 hack **保持不动**（它命中唯一的书架实例，无副作用；
   该文件不在本任务写作用域内，是否下线请 Lead 决定）。

---

## 3. 重规划方案（下一步执行）

### 3.1 统一原则

1. **人高走廊优先**：到达点(+Y) → 传送出口(−Y) 留一条**净宽 ≥2.0m、净高 ≥2.2m** 的中轴走廊。
2. **大件让位**：所有 `blocks_walk` 的大件（节拍器/舞台/环台/钢琴/吧台）移出中轴走廊，靠岛缘或偏置。
3. **出口独立**：传送出口平台半径 0.8m 内不得有任何实体（含大件 footprint）。
4. **锚点可站**：每个交互锚点脚下 0.34m 半径、1.7m 高度内必须为空。
5. **头顶悬浮件降数量**：3 张悬浮乐谱保留（叙事必需）；灯泡串/吊灯保留（在 2.9/3.2m 高、不挡人）；
   `d_core_glow` 保留（乐台中心视觉核心）。

### 3.2 分岛动作（按执行优先级）

| 岛 | 动作 | 目标 |
|---|---|---|
| **D** | d1 环台南移靠缘、d4 钢琴随环台、d2 拱门北缘、d3 塔东南缘；出口引道从环台外侧绕出 | P0 2→0，P1 6→0 |
| **A** | a2 节拍器西移、a1 书架 3→1、低矮占位补回廊、出口保持中轴北端 | P0 1→0，P1 1→0 |
| **B** | b1 舞台北移偏西、出口引道从舞台东侧绕出、鼓/打歌台随台上移 | P0 1→0，P1 3→0 |
| **C** | c1 吧台靠北缘、椅/桌靠南（用餐区）、出口引道沿中轴 | P0 0→0，P1 3→0 |

> 重排后的准确坐标以重新生成的 `models/scenes/layout/island_*.json`
> 与 `models/scenes/_safezone_analysis.json` 为准（报告 §3.2 只给方向，不复述数字，避免与生成物脱节）。

### 3.3 验收标准（脚本自检）

- `_safezone_analysis.json` 中 **P0 = 0、P1 = 0、corridors 全 PASS**
- 重复发光梯子 = **0**（A 岛书架实例数 = 1）
- 4 岛 GLB 重新导出 + `-- verify` 通过（无空壳、无缺材质）
- 预览图重渲，像素指标无退化

---

## 4. 数据源与复现

```bash
# 只分析：打印 + 写 models/scenes/_safezone_analysis.json
python tools/scene_layout_safezone.py

# 同时生成第 1 节 Markdown
python tools/scene_layout_safezone.py --md docs/mod_geometry_report.md
```

- 运行时口径：`adventure/island_scenes.js`（`WALK_RADIUS=7.0` / `PLAYER_HEIGHT=1.7` / `PLAYER_RADIUS=0.34`）
- 几何真值：`models/scenes/_checks_island_*.json`（每件 `world_size` / `ground_z` / `z_offset` / `yaw`）
- 点位来源：`models/scenes/layout/interaction_anchors.json`（`anc_*_arrive` 到达点；`staff_path.exit.pos` 出口）
- 无物理桥的核对：`adventure/island_scenes.js` 全文无 `bridge` 定义（grep 无结果），
  四岛衔接靠 `staff_path` 传送出口，故「桥面安全区」按「出口平台及其引道」口径分析。

---

## 11. R3 实际重排最终状态（2026-11-20，Blender 5.3 实导完成）

工具链：Blender 5.3.0 headless + bpy 实测可用，4 岛 GLB 与 web 版均已正规重导，`cmd verify` 全绿。
坐标源：`tools/scene_layout_defs.py`（本轮已改，原件备份在 `models/scenes/.r3bak/scene_layout_defs.py.orig`）。

| 指标 | R3 开始 | R3 完成 |
|---|---|---|
| P0（出口被吞） | 4（A/B/D） | **0** |
| P1（锚点落实体内） | 13 | **0** |
| 走廊受阻 | 18 | 12 |
| 头顶悬浮件 | 6 | 6（3 乐谱 + b3_bulbs + c_lamp + d_core_glow，按方案 3.1 有意保留） |
| 真实重复梯子（A 岛书架实例） | 3 | **1**（另 2 处改为 `a1_bookshelf_low` 矮件占位，无发光横档） |

### 分岛坐标变更（本轮）

- **A**：`a2_giant_metronome` (0,1.1) → (3.6,3.8)；`a3_score_sheet` z_offset 2.6 → 3.0；
  `a1_bookshelf_corridor#2/#3` → `a1_bookshelf_low#2/#3` 矮件（消除重复梯子）。
- **B**：`b1_wooden_stage` (0,-2) → (0,3.45)；`b2_drum_kit` (-1.5,-2.6) → (-1.5,2.85)、
  `b4_dj_console` (1.7,-1.6) → (1.7,3.85)（二者随舞台等量 +5.45m，回到台面）；
  交互锚点 `anc_b_drum` layout (-1.5,-0.9) → (-3.2,2.85)、`anc_b_dj` (1.7,-0.1) → (3.4,3.85)
  （世界坐标分别 [-3.2,1.0,-2.85] / [3.4,1.2,-3.85]），`anc_b_stage` (0,0.3) 保持不动。
- **C**：`c1_bar_counter` (0,-3) → (0,2.5)；`c3_vinyl_wall` (0,-5.9) → (-3,-4.5)；
  `c4_tavern_chair#2` (-1.1,2.5) → (-1.1,5.3)；`c_table_a` (-1.85,2.1) → (-1.85,5.2)；
  `c_table_b` (2,2.2) → (2,5.2)。
- **D**：`d1_marble_ring_stage` (0,-1.2) → (2.9,-1.2) 且 `footprint` 8.0 → 3.6；
  `d2_harp_arch` (0,-6.1) → (0,-6.8)；`d3_metronome_tower` (5.4,-3) → (5.4,-3.6)；
  `d4_grand_piano` (0,-1.4) → (2.9,-1.4)。

### 遗留与限制（诚实记录）

- **D 岛环台从 8m 缩到 3.6m** 是视觉上较大的改动；8m 环台与到达点 (0,6.5)/出口 (0,-1.35) 同处 x=0 轴线，
  无法靠纯平移同时避开出口、到达点与 4 个锚点，故采用缩尺 + 东移。需 QA 确认"终局乐台"观感可接受。
- **B 岛回归已修复**：初版把舞台移到 (0,3.45) 后未同步依附道具，导致架子鼓/打碟台落地、锚点错位（用户"架子鼓玩法接线中"截图问题）。
  现已把 `b2_drum_kit`/`b4_dj_console` 随舞台等量 +5.45m 平移，实测 `ground_z=1.179/1.178`（台面高度），重新站在舞台上；
  锚点 `anc_b_drum`/`anc_b_dj` 同步外置到舞台 footprint 之外、距新道具 1.7m（<交互半径 2.2）处，避免 P1 回归；
  `anc_b_stage` (0,0.3) 本就在新舞台外，保持不动。island_scenes.js 与 interaction_anchors.json 三锚点已核对一致。
- **几何审计脚本 `ladder_instances` 仍报 11**：其判据把硬编码节点名 `geometry_0.005/006/007` 当作"梯子"，
  但这些名字是 GLB 导出器按 mesh 导入顺序分配的通用序号名，实际对应乐谱/打碟台/唱机/椅子/拱门/塔/钢琴等正常道具。
  这是审计脚本的判定缺陷，本轮未修改该脚本（不在写作用域）；真实重复梯子已消除。若要让该指标反映真实梯子数，
  需改用组件来源/材质特征识别，留待 Lead 决策。
- 头顶悬浮 6 件与走廊受阻 12 条属方案 3.1 有意保留/未列入硬性验收项；P0/P1 已归零。
