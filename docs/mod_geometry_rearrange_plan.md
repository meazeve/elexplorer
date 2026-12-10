# R3「活动区悬浮遮挡清理 + 重复绿荧光黑梯子」可行性方案（诚实版）

- 生成时间：2026-11-20
- 结论：**B 类——需资源重导出且缺工具链。当前环境只能给出可执行方案，无法产出可验收成品。**
- 本文只描述事实、方案与验收口径；本轮未修改任何 GLB、坐标或数据文件。

---

## 一、为什么现在做不了（工具链阻塞证据）

这项任务的产物是重新导出的场景 GLB 资源，而不是前端代码。正规改法必须回到「组件布局定义 → Blender 重排 → 重新导出 GLB」这条链，但当前环境三处阻塞同时成立：

1. `blender` 不在 `PATH`（命令行直接调用不可用）。
2. `C:\Program Files\Blender Foundation` 不存在（没有可回退的本地安装目录）。
3. `python -c "import bpy"` 失败（无 bpy 模块，无法在脚本层驱动 Blender headless）。

因此：

- 无法正规重导出 `models/scenes/island_*.glb` 与 `models/scenes/web/island_*.web.glb`；
- 无法把安全区分析结果 `models/scenes/_safezone_analysis.json` 的 P0/P1 更新到 0；
- 用其他手段（前端改坐标、改材质）绕过后，产物仍不满足验收口径（见第三、五节）。

一句话：**缺的是 Blender headless + bpy 这条导出工具链，补齐之前任何"做成"的宣称都不成立。**

---

## 二、精确改什么（P0 / P1 / 梯子清单与坐标）

以下数据来自已完成的调查（坐标源 `models/scenes/_safezone_analysis.json`、`tools/scene_layout_defs.py:32-200` 的 `ISLANDS[*].props[].pos`），本轮不重新审计，直接作为改单依据。

### 2.1 P0 = 4（传送出口被实体吞没，必须移实体或移出口）

| 岛 | 实体 | 实体 layout 坐标 | 实体 z 范围 | 传送出口坐标 |
|----|------|------------------|-------------|--------------|
| A | `a2_giant_metronome` | `[0.0, -1.6]` | `[0.00, 5.40]` | `(0.0, -1.95)` |
| B | `b1_wooden_stage` | `[0.0, -2.0]` | `[-0.00, 3.46]` | `(0.0, -1.15)` |
| D | `d1_marble_ring_stage` | `[0.0, -1.2]` | `[-0.04, 3.58]` | `(0.0, -1.35)` |
| D | `d4_grand_piano` | `[0.0, -1.4]` | `[0.39, 2.60]` | `(0.0, -1.35)` |

### 2.2 P1 = 13（交互锚点落在实体内）

- A 岛 1 处：`a3_score_sheet@anc_a_sheet_1`
- B 岛 3 处：`b1_wooden_stage@anc_b_drum`、`b1_wooden_stage@anc_b_stage`、`b1_wooden_stage@anc_b_dj`
- C 岛 3 处：`c1_bar_counter@anc_c_bar`、`c1_bar_counter@anc_c_wall`、`c3_vinyl_wall@anc_c_wall`
- D 岛 6 处：`d1_marble_ring_stage@anc_d_arch`、`d1_marble_ring_stage@anc_d_ring`、`d1_marble_ring_stage@anc_d_piano`、`d2_harp_arch@anc_d_arch`、`d4_grand_piano@anc_d_piano`、`d3_metronome_tower@anc_d_tower`

### 2.3 其他遮挡（同属"活动区悬浮遮挡清理"范围）

- 走廊受阻：18 处
- 头顶悬浮：6 处（3 张乐谱 + `b3_bulbs` + `c_lamp` + `d_core_glow`）

### 2.4 重复绿荧光黑梯子 = 3 处（均在 A 岛）

| # | 实体 | 坐标 | GLB 节点名 |
|---|------|------|-----------|
| 1 | `a1_bookshelf_corridor` | `[-2.9, -2.6]` | `geometry_0.005` |
| 2 | `a1_bookshelf_corridor` | `[2.9, -2.6]` | `geometry_0.006` |
| 3 | `a1_bookshelf_corridor` | `[-2.6, -5.6]` | `geometry_0.007` |

- 对应组件：`models/scene_components/a1_bookshelf_corridor.glb`
- 关键约束：该组件是**单 mesh 单材质**，发光横档已**烘进 `baseColorTexture`**，所以**不能靠改材质参数关灯**。要去掉重复梯子，必须在几何/布局源头删除或替换该道具实例，再重新导出；改 `emissive`/材质亮度等参数无效。

### 2.5 产物与生成链（改动的落点）

- 产物 GLB：`models/scenes/island_{a,b,c,d}.glb`（单文件 46–64 MB）与 web 版 `models/scenes/web/island_*.web.glb`。
- 源组件：`models/scene_components/` 下 20 个组件级 GLB。
- 坐标源：`tools/scene_layout_defs.py:32-200` 的 `ISLANDS[*].props[].pos`。
- 生成链：
  - `tools/scene_layout_defs.py` →（Blender headless bpy）`tools/scene_layout.py` → `island_*.glb` + `_checks_*.json` + `layout/*.json`
  - web 版：`tools/scene_layout_web.py`
- 可改范围：只改 `tools/scene_layout_defs.py` 中的坐标定义，以及由此生成的资产/JSON；**不需要碰** `world.js`、`adventure/islands.js`、`index.html`、`save.js`。

---

## 三、为什么不能靠改代码绕过

有人会问：能不能不改 GLB，直接在前端把道具挪开、或把梯子材质改掉，让检查通过？答案是不能，且属于红线：

1. `adventure/island_scenes.js` 在加载 GLB 后**只对玩家模型做归一化**（约 243–266 行），**没有对场景道具的运行时重定位机制**。要挪道具就得新写一套运行时变换系统，这既不是"重排资源"，也改变不了离线判定。
2. `adventure/islands.js:908-915` 现有一个 hack，但它**只换材质、不改位置**，并且该文件是**红线文件**，不能碰。
3. `safezone` 判定读的是离线 JSON（`_safezone_analysis.json`），由 `tools/scene_layout_safezone.py` 基于 `_checks_*.json` 与 `layout/*.json` 生成。改前端代码不会让 P0/P1 变成 0，验收口径仍不满足。
4. 梯子发光烘在贴图里，前端改材质参数关不掉（见 2.4）。

结论：**任何纯前端或纯材质层面的"绕过"都不改变几何与离线判定，不能作为交付。**

---

## 四、补齐 Blender 后的重排步骤（含命令）

前置条件：安装 Blender 并确保 `blender` 可在命令行调用，且 `python -c "import bpy"` 成功（或将 Blender 自带 Python 加入环境）。

### 步骤 1（改坐标源）
在 `tools/scene_layout_defs.py` 的 `ISLANDS[*].props[].pos` 中调整：

- P0 四个实体：移开被吞没的传送出口，或挪动实体，使出口不再落在实体体积内。
- P1 十三个锚点：移开与交互锚点重叠的实体。
- 走廊受阻 18 处、头顶悬浮 6 处：上移/侧移对应道具。
- A 岛三处重复梯子：删除或替换 `a1_bookshelf_corridor` 的重复实例（改坐标源，不是改材质）。

### 步骤 2（Blender headless 正式重导出）
```bash
blender -b --python tools/scene_layout.py -- build
```
产出 `island_*.glb`、`_checks_*.json`、`layout/*.json`。

### 步骤 3（导出 web 版）
```bash
python tools/scene_layout_web.py
```
产出 `models/scenes/web/island_*.web.glb`。

### 步骤 4（重跑安全区分析到 0）
```bash
python tools/scene_layout_safezone.py
```
该脚本为纯标准库，读 `models/scenes/_checks_island_*.json` + `layout/*.json`，输出 `models/scenes/_safezone_analysis.json`，并打印 `[summary]` 的 P0/P1。目标：P0=0、P1=0。

### 步骤 5（几何审计，独立复核）
```bash
python tools/mod_geometry_audit.py --md <out>
```
只读 GLB 审计，确认重复梯子节点 `geometry_0.005/006/007` 已消除、其余几何无回归。

> 补充：当前环境可先跑步骤 4/5 作为基线复核（步骤 4 只读生成结果，当前仍会输出 P0=4/P1=13）；但步骤 2/3 在补齐 Blender 前无法执行。

---

## 五、验收标准

必须同时满足：

1. `python tools/scene_layout_safezone.py` 输出 `[summary]`：**P0 = 0**、**P1 = 0**。
2. 几何审计确认**重复绿荧光黑梯子 = 0**（A 岛不再出现 `geometry_0.005/006/007` 三处重复实例）。
3. 走廊受阻 18 处、头顶悬浮 6 处已清理。
4. 产物 GLB（含 web 版）已正规重导出，且 `_checks_*.json`、`layout/*.json`、`_safezone_analysis.json` 同步更新。
5. **红线文件 hash 不变**：`world.js`、`adventure/islands.js`、`index.html`、`save.js` 等未改动（验收时比对 hash）。
6. 仅改动 `tools/scene_layout_defs.py` 坐标及生成资产/JSON，未触碰 `.deployment-client/studio` 或任何部署副本、未提交/推送/上传/部署。

---

## 六、诚实声明

- 本轮**只写这份方案文档**，未修改任何 GLB、未改任何坐标、未跑出 P0=0/P1=0。
- 结论 B 类成立的原因不是设计不清，而是**当前环境缺 Blender headless + bpy 工具链**，无法正规重导出资源；缺工具链前，本任务**不可真正完成、不可验收**。
- 第二节的 P0/P1/梯子清单与坐标来自既有调查事实，本轮未重新审计、未核验其准确性；实施时应以重新导出的资源与安全区分析结果为准。
- 第三步、第四步的命令是补齐环境后的可执行路径；在本环境中直接执行第二步/第三步会失败，属预期行为。
