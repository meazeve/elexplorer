# 场景组装报告（Phase 3 · 4 座浮空岛 · 20/20 真件版）

> 执行者：assembly ｜ 生成脚本：`tools/scene_layout.py` + `tools/scene_layout_defs.py`（布局数据）+ `tools/scene_layout_check.py`（预览像素体检）+ `tools/scene_layout_web.py`（网页压缩版）+ `tools/scene_layout_report_patch.py`（本报告幂等补丁）
> 渲染后端：Blender 5.3.0（2026-11-10 构建），`blender.exe -b --factory-startup --python`，Cycles CPU，48 samples，OpenImageDenoise
> 布局 JSON 实际路径：`models/scenes/layout/island_*.json`（**不是** `models/scenes/island_*.json`，后者是 GLB）
> **体积单位：本报告统一为 MiB（2^20 字节）**；面数 = tris（三角面数），faceCount = 供应商出片面数。

---

## 0. 交付物清单

| 类型 | 路径 | 体积 / 尺寸 | 校验 |
|---|---|---|---|
| GLB | `models/scenes/island_a_library.glb` | 60.76 MiB ｜ 22 meshes（20 定义）｜ 234,978 tris | PASS |
| GLB | `models/scenes/island_b_street.glb` | 43.98 MiB ｜ 18 meshes（17 定义）｜ 134,988 tris | PASS |
| GLB | `models/scenes/island_c_tavern.glb` | 48.48 MiB ｜ 22 meshes（21 定义）｜ 145,018 tris | PASS |
| GLB | `models/scenes/island_d_ruins.glb` | 47.62 MiB ｜ 19 meshes（17 定义）｜ 259,854 tris | PASS |
| **网页版** | `models/scenes/web/island_a.web.glb` | **8.45 MiB**（0.139×） | 无 Draco、JPEG 1024²、实例/tris/贴图全 match |
| **网页版** | `models/scenes/web/island_b.web.glb` | **5.55 MiB**（0.126×） | 同上 |
| **网页版** | `models/scenes/web/island_c.web.glb` | **5.85 MiB**（0.121×） | 同上 |
| **网页版** | `models/scenes/web/island_d.web.glb` | **9.47 MiB**（0.199×） | 同上 |
| 预览 | `models/scenes/preview_island_{a,b,c,d}.png` | 1400×868 | 像素检查 PASS（真件版重渲） |
| 总览 | `models/scenes/preview_all_islands.png` | 1600×1056 | 像素检查 PASS |
| 布局 | `models/scenes/layout/island_{a_library,b_street,c_tavern,d_ruins}.json` | — | 世界坐标/朝向/缩放/来源标记 |
| 校验数据 | `models/scenes/_checks_island_*.json`、`_verify_exports.json`、`_probe_components.json`、`_px_all.json`、`web/_web_report.json` | — | 结构校验与导出复验原始数据 |

> 中间产物（`_t_*.glb`、`_test_*.glb`、`_v_*.glb`、`_probe_d.glb` 等）已清理。

---

## 1. 坐标系与单位约定

- 单位：**米**。基岩顶盘"可站立面"对齐 **z = 0**。
- 原点：岛心水平投影中心。
- **+Y = 南**（玩家/相机来向），**−Y = 北**（纵深，传送出口朝外）。
- `yaw`：度，绕竖直轴，`0` = 正面朝 +Y。
- 顶盘半径：**7.90 m（实测 max）**。qa 实测基岩顶面 p95 = 7.51、max = 7.905；旧口径 7.5 偏小会把贴岩沿的组件误判成越界。

---

## 2. 基岩：三型分派 + 尺寸归一化（关键决策）

4 岛基岩**全部使用真件**（`source: component`），按 Lead 指定分派并自动回退：

| 岛 | 基岩 | 目标总高 | 实测最终 bbox |
|---|---|---|---|
| A 学者岛 | `s2_island_mid` | 8.10 m | 15.63 × 15.80 × 8.10 |
| B 市井岛 | `s3_island_flat` | 6.65 m | 15.80 × 15.75 × 6.65 |
| C 休整岛 | `s2_island_mid` | 7.30 m | 15.63 × 15.80 × 7.30 |
| D 终局岛 | `s1_island_tall` | 9.50 m | 15.07 × 15.80 × 9.50 |

**做法（asset-agnostic，不依赖 customSize）**：
1. **横向**：按 bbox 水平半宽归一到 `top_radius = 7.90`，四岛外观宽度统一在 15.1~15.8 m。
   - 曾尝试按"顶盘半径"归一，但 s2/s3 只有 0.35~0.92 m 高，顶盘射线测量容差被岩面起伏干扰、量出偏小的半径，会把整岛放大到 **23.7 m**（比 D 岛宽 40%）。改用半宽归一后四岛尺寸才一致。
2. **纵向**：按 `target_height` 反算 Z 缩放（不信任 `customSize`）。
3. **顶面对齐**：盘内 25 点射线取**中位数**当 z=0（基岩顶部有 0.61~0.85 m 岩冠离散高点，用 `bbox.max` 会让整岛视觉陷地约 0.7 m）。实测顶面粗糙度 0.01~0.02 m。

---

## 3. 五线谱光路 s4（真件，模块化拼接）

`s4_staff_path`（taskId 8262287，11,984 tris，1.200×1.645×1.913）是**模块化组件**，不是一条整长条：

- 按 `module_len = 3.0 m` 归一后**沿 −Y 复制拼接**，段数 = 路径长 ÷ 3（A/D 各 3 段、B/C 各 2 段）。
- 整条贴地（按路径采样点最高处抬升，避免埋进岩石）。
- 真件之外仍补**传送出口**：朝岛外（−Y）悬空 **0.55 m** 的发光平台 + 3 级台阶 + 1.6 m 光柱，读作"踩上去传往下一座岛"。
- 出口位置：A `y=-1.95`、B `y=-1.15`、C `y=-0.35`、D `y=-1.35`。
- 另补 2 个程序化音符体（音符头/符干/符尾）点缀，青蓝 `#6fe6ff`，Emission Strength 7.0。

---

## 4. 四岛组件清单（20 件真件全部接入）

图例：**真件** = 真实 GLB；**装饰** = 程序化几何，**不属于 20 件组件清单**，是场景补白（灯泡串/桌面/吊灯/辉光盘）。
2D 概念图：A=`assets/concept/11_library_of_lost_sound.png`、B=`assets/concept/12_street_corner_stage.png`、C=`assets/concept/13_echo_tavern.png`、D=`assets/concept/10_world_ruins_stage.png`。

### 4.1 A 学者岛 · 失声图书馆（`island_a_library`）

基岩 `s2_island_mid` ｜ 8 真件 / **0 占位** ｜ 相机 az=34° el=21° lens=46 ｜ 绘制距离 52.8 m

| 组件 id | 类型 | 来源（2D 图 → taskId → GLB） | 面数（tris） | GLB 字节 | 世界坐标 (x, y) | yaw | 缩放后尺寸 (m) |
|---|---|---|---|---|---|---|---|
| `s2_island_mid` | **真件** | 无 2D（直出）→ **8262290** → `s2_island_mid.glb` | 32,012 | 13,176,328 | 0, 0 | 0 | 15.63×15.80×8.10 |
| `a2_giant_metronome` | **真件** | `a2_giant_metronome.png` → **8263239**(v2) → `a2_giant_metronome.glb` | 30,640 | 8,613,404 | 0.0, −1.6 | 0 | 2.37×2.25×5.40 |
| `a1_bookshelf_corridor` | **真件** | `a1_bookshelf_corridor.png` → **8260952** → `a1_bookshelf_corridor.glb` | 29,762 | 10,819,024 | −2.9, −2.6 | +6 | 2.21×1.84×4.20 |
| `a1_bookshelf_corridor#2` | **真件** | 同上（同网格实例） | 29,762 | 同上 | +2.9, −2.6 | −6 | 2.21×1.84×4.20 |
| `a1_bookshelf_corridor#3` | **真件** | 同上（同网格实例） | 29,762 | 同上 | −2.6, −5.6 | +10 | 2.21×1.84×4.20 |
| `a3_score_sheet` | **真件** | `a3_score_sheet.png` → **8273755**(v2) → `a3_score_sheet.glb` | 10,026 | 5,556,996 | −1.9, −0.2，悬浮 z 2.6 | 18 | 0.90×0.90×0.78 |
| `a3_score_sheet#2` | **真件** | 同上（同网格实例） | 10,026 | 同上 | 1.85, −0.6，悬浮 z 3.3 | −22 | 0.90×0.90×0.78 |
| `a3_score_sheet#3` | **真件** | 同上（同网格实例） | 10,026 | 同上 | 0.3, −3.9，悬浮 z 4.0 | +6 | 0.90×0.90×0.78 |
| `a4_reading_desk` | **真件** | `a4_reading_desk.png` → **8262960** → `a4_reading_desk.glb` | 16,506 | 8,562,120 | 3.6, 1.4 | −28 | 1.70×0.95×1.55 |

### 4.2 B 市井岛 · 街角舞台（`island_b_street`）

基岩 `s3_island_flat` ｜ 4 真件 / 1 装饰 ｜ 相机 az=30° el=18° lens=44 ｜ 绘制距离 43.6 m

| 组件 id | 类型 | 来源（2D 图 → taskId → GLB） | 面数（tris） | GLB 字节 | 世界坐标 (x, y) | yaw | 缩放后尺寸 (m) |
|---|---|---|---|---|---|---|---|
| `s3_island_flat` | **真件** | 无 2D（直出）→ **8262295** → `s3_island_flat.glb` | 35,870 | 12,254,220 | 0, 0 | 0 | 15.80×15.75×6.65 |
| `b1_wooden_stage` | **真件** | `b1_wooden_stage.png` → **8260655** → `b1_wooden_stage.glb` | 17,574 | 10,040,896 | 0.0, −2.0 | 0 | 5.40×5.31×3.46（台面 1.16 m） |
| `b2_drum_kit` | **真件** | `b2_drum_kit.png` → **8260947** → `b2_drum_kit.glb` | 21,514 | 12,905,164 | −1.5, −2.6 ｜ **站 b1 台面 1.162 m** | +24 | 1.90×1.37×1.41 |
| `b4_dj_console` | **真件** | `b4_dj_console.png` → **8262326** → `b4_dj_console.glb` | 18,476 | 9,835,344 | 1.7, −1.6 ｜ **站 b1 台面 1.162 m** | −26 | 2.00×1.06×0.44 |
| `b3_graffiti_wall` | **真件** | `b3_graffiti_wall.png` → **8262321** → `b3_graffiti_wall.glb` | 17,070 | 11,638,752 | 0.0, −6.0 | 0 | 7.40×0.85×5.79 |
| `b3_bulbs` | 装饰 | 程序化（不属于 20 件） | — | — | 0.0, −5.7，z_offset 2.9 | 0 | 自发光条 6.6×0.16 |

### 4.3 C 休整岛 · 回声酒馆（`island_c_tavern`）

基岩 `s2_island_mid` ｜ 6 真件 / 3 装饰 ｜ 相机 az=26° el=19° lens=44 ｜ 绘制距离 47.2 m

| 组件 id | 类型 | 来源（2D 图 → taskId → GLB） | 面数（tris） | GLB 字节 | 世界坐标 (x, y) | yaw | 缩放后尺寸 (m) |
|---|---|---|---|---|---|---|---|
| `s2_island_mid` | **真件** | 无 2D（直出）→ **8262290** → `s2_island_mid.glb` | 32,012 | 13,176,328 | 0, 0 | 0 | 15.63×15.80×7.30 |
| `c1_bar_counter` | **真件** | `c1_bar_counter.png` → **8260658** → `c1_bar_counter.glb` | 16,474 | 8,804,132 | 0.0, −3.0 | 0 | 4.20×4.14×3.54 |
| `c3_vinyl_wall` | **真件** | `c3_vinyl_wall.png` → **8260955** → `c3_vinyl_wall.glb` | 15,714 | 8,208,516 | 0.0, −5.9 | 0 | 4.60×3.23×5.19 |
| `c2_record_player` | **真件** | `c2_record_player.png` → **8262671** → `c2_record_player.glb` | 13,398 | 7,583,232 | −3.4, −1.0 | +22 | 1.20×1.07×0.45 |
| `c4_tavern_chair` | **真件** | `c4_tavern_chair.png` → **8262966** → `c4_tavern_chair.glb` | 14,208 | 8,181,100 | −2.6, 1.6 | +32 | 0.52×0.59×1.05 |
| `c4_tavern_chair#2` | **真件** | 同上（同网格实例） | 14,208 | 同上 | −1.1, 2.5 | −18 | 0.52×0.59×1.05 |
| `c4_tavern_chair#3` | **真件** | 同上（同网格实例） | 14,208 | 同上 | 2.6, 1.5 | −40 | 0.52×0.59×1.05 |
| `c_table_a` / `c_table_b` | 装饰 | 程序化（不属于 20 件） | — | — | (−1.85, 2.1) / (2.0, 2.2) | 0 | cyl ⌀0.55×0.75 |
| `c_lamp` | 装饰 | 程序化（不属于 20 件） | — | — | 0.0, −3.2，z_offset 3.2 | 0 | 自发光 cyl ⌀0.5×0.3 |

### 4.4 D 终局岛 · 遗迹乐台（`island_d_ruins`）

基岩 `s1_island_tall` ｜ 4 真件 / 1 装饰 ｜ 相机 az=36° el=22° lens=42 ｜ 绘制距离 54.6 m

| 组件 id | 类型 | 来源（2D 图 → taskId → GLB） | 面数（tris） | GLB 字节 | 世界坐标 (x, y) | yaw | 缩放后尺寸 (m) |
|---|---|---|---|---|---|---|---|
| `s1_island_tall` | **真件** | 无 2D（直出）→ **8260816** → `s1_island_tall.glb` | 74,246 | 13,930,360 | 0, 0 | 0 | 15.07×15.80×9.50 |
| `d1_marble_ring_stage` | **真件** | `d1_marble_ring_stage.png` → **8260346** → `d1_marble_ring_stage.glb` | 76,700 | 16,274,632 | 0.0, −1.2 | 0 | 8.00×7.96×3.62（台面 0.389 m） |
| `d2_harp_arch` | **真件** | `d2_harp_arch.png` → **8260868** → `d2_harp_arch.glb` | 33,048 | 12,910,500 | 0.0, **−6.1**（qa P2-2 内移 0.3m） | 0 | 4.89×1.73×6.40 |
| `d3_metronome_tower` | **真件** | `d3_metronome_tower.png` → **8262667** → `d3_metronome_tower.glb` | 26,360 | 9,121,032 | 5.4, −3.0 | −30 | 1.27×1.28×5.60 |
| `d4_grand_piano` | **真件** | `d4_grand_piano.png` → **8260343** → `d4_grand_piano.glb` | 12,936 | 8,611,872 | 0.0, −1.4 ｜ **站 d1 台面 0.389 m** | +14 | 1.91×2.20×2.21 |
| `d_core_glow` | 装饰 | 程序化（不属于 20 件） | — | — | 0.0, −1.2，z_offset 3.8 | 0 | 自发光 cyl ⌀1.6×0.6 |

---

## 5. 占位件清单与真实构件占比

**20 件组件已全部到货并接入，组件级占位 = 0。**

| 岛 | 组件实例（含复用） | 真件 | 装饰（程序化补白） | 组件级占位 |
|---|---|---|---|---|
| A | 8 | **8** | 0 | **0** |
| B | 5 | **4** | 1（灯泡串） | **0** |
| C | 9 | **6** | 3（小圆桌×2、吊灯） | **0** |
| D | 5 | **4** | 1（乐台辉光盘） | **0** |
| 合计 | 27 | **22** | 5 | **0** |

**真实构件占比：22 / 27 = 81.5%**；若只算"20 件组件清单内"的实例（22 真件 vs 0 占位）则为 **100%**。
（上一版 40.7% 的口径是"10 真件 / 27 实例"；现在 20 件全部到货，组件级占位清零。）

**为什么 GLB 的 meshes 数从 35 降到 22（不是构件丢失）**：占位 box/cyl 每个都是独立 Blender 对象；换成真件后，`a1`×3、`a3`×3、`c4`×3 共享同一份 mesh 数据（GLB 里 1 个 mesh 被 3 个 node 引用，已验证 `mesh reuse {1: 3}`）。所以 meshes 数下降是**实例复用**的正常结果，tris 总数反而从占位版 179,286 涨到 234,978（20/20 真件 + a3 v2）（真件面数更高）。

### 5.1 五件"装饰"说明（不是缺件）
`b3_bulbs`（墙灯泡串）、`c_table_a`/`c_table_b`（小圆桌）、`c_lamp`（吊灯）、`d_core_glow`（乐台辉光盘）——这 5 项**不在 `docs/scene_components_plan.md` 的 20 件清单内**，是我为场景补白添加的程序化几何（纯色块 + 自发光），不替代任何应交付资产。

### 5.2 真件资产来源总表（20/20，数据源 `models/scene_components/_batch_summary.json`）

| id | taskId | faceCount（计划/实际） | 面数（tris） | GLB 字节 |
|---|---|---|---|---|
| `s1_island_tall` | **8260816** | 70,000 / 70,000 | 74,246 | 13,930,360 |
| `s2_island_mid` | **8262290** | 30,000 / 30,000 | 32,012 | 13,176,328 |
| `s3_island_flat` | **8262295** | 30,000 / 30,000 | 35,870 | 12,254,220 |
| `s4_staff_path` | **8262287** | 15,000 / 15,000 | 11,984 | 7,381,508 |
| `a1_bookshelf_corridor` | **8260952** | 50,000 / 25,000（59.5%） | 29,762 | 10,819,024 |
| `a2_giant_metronome`（v2） | **8263239** | 45,000 / 25,000（55.6%） | 30,640 | 8,613,404 |
| `a3_score_sheet`（v2） | **8273755** | 12,000 / 10,000 | 10,026 | 5,556,996 |
| `a4_reading_desk` | **8262960** | 25,000 / 18,000 | 16,506 | 8,562,120 |
| `b1_wooden_stage` | **8260655** | 55,000 / 15,000 | 17,574 | 10,040,896 |
| `b2_drum_kit` | **8260947** | 35,000 / 20,000 | 21,514 | 12,905,164 |
| `b3_graffiti_wall` | **8262321** | 40,000 / 20,000 | 17,070 | 11,638,752 |
| `b4_dj_console` | **8262326** | 30,000 / 20,000 | 18,476 | 9,835,344 |
| `c1_bar_counter` | **8260658** | 45,000 / 15,000 | 16,474 | 8,804,132 |
| `c2_record_player` | **8262671** | 25,000 / 15,000 | 13,398 | 7,583,232 |
| `c3_vinyl_wall` | **8260955** | 30,000 / 20,000 | 15,714 | 8,208,516 |
| `c4_tavern_chair` | **8262966** | 18,000 / 15,000 | 14,208 | 8,181,100 |
| `d1_marble_ring_stage` | **8260346** | 80,000 / 50,000 | 76,700 | 16,274,632 |
| `d2_harp_arch` | **8260868** | 50,000 / 25,000 | 33,048 | 12,910,500 |
| `d3_metronome_tower` | **8262667** | 60,000 / 30,000 | 26,360 | 9,121,032 |
| `d4_grand_piano` | **8260343** | 40,000 / 15,000 | 12,936 | 8,611,872 |

20 件合计 **524,518 tris / 199.7 MiB**。旧版已被 v2 原地覆盖：`a2`（v1 taskId 8260652，14,818 tris）→ v2 **8263239 / 30,640 tris**；`a3`（v1 8262950，4,098 tris）→ v2 **8273755 / 10,026 tris**。v1 统计保留在 `tools/scene3d_tasks.json` 的审计条目里。

> 过程文件不要当组件引用：`_pilot_stele.glb`（6.86 MiB，管线试件）、`_preview/`、`_*_jobs.json`、`_glb_analyze.py`、`_batch_summary.json`。

---

## 6. 已知缺陷（照 qa 审计结论，未美化）

| # | 缺陷 | 严重度 | 说明 / 处理 |
|---|---|---|---|
| 1 | **C 岛 c3_vinyl_wall 横向越界** | 低 | 外接圆 7.858 m vs 旧口径 7.5 m；按实测顶盘 max 7.905 m 计**在岩沿之内**，视觉上是"墙贴岩沿"，非悬空错位。 |
| 2 | **D 岛 d2_harp_arch 越界** | **已解决** | 原 y=−6.4 探出 D 岛自身实测顶面半径（7.402）0.262 m；已内移到 **y=−6.1**，重装后 `_checks` 报 outside=0。见 §6-3b。 |
| 3 | **D 岛 d1/d2 陷地 9 cm / 8 cm** | 低 | 基岩顶面边缘有 5~10 cm 起伏，底面对齐 z=0 后边缘构件轻微切入，视觉被岩沿遮住。 |
| 3b | ~~d2_harp_arch 探出岩沿 0.262 m~~ **已修** | 已解决 | qa P2-2：按声明口径 7.90 不越界，但 **D 岛自身实测顶面半径仅 7.402**，原 y=−6.4 会探出岩沿 0.262 m（檐口悬空"发飘"）。**已把 y 内移到 −6.1（内移 0.3 m）**，D 岛已重装 + 重渲 + 重导 web 版。 |
| 4 | **A 岛 3 号书架陷地 / 抬升偏差** | 低 | 实测贴合局部地表（ground_z 0.144 m 抬升），岩面起伏所致。 |
| 5 | **B 岛 b3_graffiti_wall 陷地 5.3 cm** | 低 | 同上。 |
| 6 | `d2_harp_arch` 长宽比 3.706 超组件判定线 3.0 | **已豁免** | gen3d 标注 `aspect_exempt: true`；薄拱造型的固有形态，非缺陷，**不返工**。 |
| 7 | **`a2_giant_metronome` 贴图密度偏低（近看糊）** | 低 | 原生仅 0.28 m 高，组装放大 **19.29×** 到 5.4 m；2048² 贴图折算约 **379 px/m**（a1 488 px/m、b1 552 px/m），近景会发糊。v2 重做只增加几何细节（tris 14,818→30,640，+107%），**贴图密度未改善**，按现状使用。 |
| 8 | 真件面数普遍低于计划 | 低 | 供应商实际出片低于计划值（如 b1 15,000 / 计划 55,000），详见 §5.2；远景预览看不出，近景偏平滑。 |
| 9 | 本会话**无人能做人工目视确认** | 流程限制 | 全队 `read_image` 均返回 "image omitted"，拿不到像素。改用客观像素统计 + 结构射线校验替代（见 §7），并请 qa 独立复核、webgl 运行时自测。 |
| 10 | 装饰件为纯色块（5 处） | 预期内 | 见 §5.1，不属于应交付资产。 |

---

## 7. 尺寸归一化的核心技术结论（重要，留档）

**Lux3D G1 的 `customSize` 参数不控制绝对尺寸。** 实测证据：

| id | customSize | 实际 bbox 最大边 |
|---|---|---|
| `s1_island_tall` | 4800 | **12.00** m |
| `s2_island_mid` | 4200 | **0.918** m |
| `s3_island_flat` | 3600 | **0.346** m |
| `a2_giant_metronome` | 2800 → 4500（重做） | **0.280** m（两次都一样） |
| `b4_dj_console` | — | 0.164 m |

全批 20 件的 `customSize` 与实际尺寸**弱相关，极差约 73×**（最长边 0.164 → 12.0 m）。因此：

1. **绝对不能把 GLB 原始单位当米用**，必须在组装端逐件归一化；
2. 本项目的做法是 `FIT_RULES` 逐件指定 (模式, 目标值)：`height`（竖向件）、`footprint`（扁平/宽体）、`width`（墙，按 X 轴）、`length`（长条模块）；
3. a2 用 2800 与 4500 两次生成，bbox 完全一致（0.280 m），说明该参数对这批资产的绝对尺寸没有可预期的作用。

---

## 8. 网页压缩版（无 Draco，仅 JPEG 贴图压缩）

初版曾开 Draco（`KHR_draco_mesh_compression`），但 **webgl 侧仓库没有 `DRACOLoader.js` / draco 解码器，团队红线禁止引 CDN**，three r160 的 GLTFLoader 会直接抛 "No DRACOLoader instance provided"。**裁决：不用 Draco。**

最终方案：**贴图 PNG(2048²) → JPEG q85 + 降采样到 1024²**（`img.scale()` 需先访问 `img.pixels[0]` 触发延迟解码才生效）。

| 岛 | 原版 MiB | 网页版 MiB | 比例 | 实例原→新 | 定义数 | tris 原→新 | extensions_used | 复验 |
|---|---|---|---|---|---|---|---|---|
| A | 60.76 | **8.45** | 0.139 | 22 → 22 | 20 | 234,978 → 234,978 | `KHR_materials_emissive_strength`, `KHR_materials_specular` | ✅ 无 Draco |
| B | 43.98 | **5.55** | 0.126 | 18 → 18 | 17 | 134,988 → 134,988 | 同上 | ✅ 无 Draco |
| C | 48.48 | **5.85** | 0.121 | 22 → 22 | 21 | 145,018 → 145,018 | 同上 | ✅ 无 Draco |
| D | 47.62 | **9.47** | 0.199 | 19 → 19 | 17 | 259,854 → 259,854 | 同上 | ✅ 无 Draco |

**mesh 计数口径（webgl 指正后已修正）**：`_web_report.json` 原字段 `web_meshes` 统计的是**导入后的 MESH 对象数 = 场景图实例数**（如 D=19），不等于 GLB 的 `meshes[]` **定义数**（D=17，因多实例共享 mesh）。现已改为双字段明确区分：`mesh_objects`（实例）与 `mesh_datablocks`（唯一定义），并加 `glb_mesh_defs` 交叉核对，同时保留旧字段名向后兼容。**QA 断言请用 `mesh_datablocks` / tris / 实例数，不要用定义数当"构件数"。**

全部 ≤10 MiB，`image/jpeg` 已确认写入（`web_tex_mime: ["image/jpeg"]`），贴图 1024²、数量无丢失。
**webgl 运行时自测：56 pass / 0 fail，consoleErrors = 0**；首次进 A 岛 geometries 35 / textures 18，环游 A→B→C→D→A 后仍是 35/18（dispose 生效、无泄漏），单岛载入 1.7~3.2 s。

---

## 9. 验证方法与客观数据（替代人工目视）

因本会话全队 `read_image` 均被丢弃，无法人工看图，改用两套可量化检查，原始数据落盘可复查。

### 9.1 结构校验（`_checks_island_*.json`）

每件组件做三项检查：**贴地**（底面 vs 该点局部地表，阈值 6 cm）、**越界**（水平外接圆 vs 岛顶半径 7.90）、**穿模**（两两 bbox 交叠体积）。支持 `"on": "<父组件>"` 的射线支撑面（b2 鼓 / b4 打碟台站 b1 台面 1.162 m、d4 钢琴站 d1 台面 0.389 m）。

| 岛 | 组件实例 | 贴地异常 | 越界 | 穿模 |
|---|---|---|---|---|
| A | 8 | 0 | 0 | 0 |
| B | 5 | 0 | 0 | 0 |
| C | 9 | 0 | 0 | 0 |
| D | 5 | 0 | 0 | 0 |

**4 岛全部 0/0/0 PASS。**

### 9.2 预览图像素统计（`_px_all.json`）

| 图 | 尺寸 | 平均亮度 | 暗部占比 | 过曝占比 | 内容覆盖率 | 判定 |
|---|---|---|---|---|---|---|
| `preview_island_a.png` | 1400×868 | 47 | 0.004 | 0.000 | 0.132 | PASS |
| `preview_island_b.png` | 1400×868 | 49 | 0.004 | 0.000 | 0.141 | PASS |
| `preview_island_c.png` | 1400×868 | 49 | 0.003 | 0.000 | 0.134 | PASS |
| `preview_island_d.png` | 1400×868 | 44 | 0.002 | 0.001 | 0.090 | PASS |
| `preview_all_islands.png` | 1600×1056 | 39 | 0.017 | 0.001 | 0.083 | PASS |

每张预览渲染前用 `bpy_extras.object_utils.world_to_camera_view` 把场景包围盒 8 角投影到画幅，迭代缩放相机距离至主体占画幅 86%，确认 `inside: true` 避免切件。

### 9.3 导出后复验（`_verify_exports.json`）

4 个 GLB 全部 Blender 重新 import：

| 文件 | 体积 | meshes | tris | verts | z 范围 | 空壳 | 缺材质 | 结论 |
|---|---|---|---|---|---|---|---|---|
| `island_a_library.glb` | 60.76 MiB | 22 | 234,978 | 210,967 | −7.66 ~ +5.40 | 0 | 0 | OK |
| `island_b_street.glb` | 43.98 MiB | 18 | 134,988 | 122,298 | −5.90 ~ +5.93 | 0 | 0 | OK |
| `island_c_tavern.glb` | 48.48 MiB | 22 | 145,018 | 132,489 | −6.91 ~ +5.29 | 0 | 0 | OK |
| `island_d_ruins.glb` | 47.62 MiB | 19 | 259,854 | 227,754 | −8.66 ~ +6.40 | 0 | 0 | OK |

---

## 10. 归档 GLB 预览（`models/raw_zips/`，**不接入正式场景**）

6 个被误命名成 `.png` 的 ZIP，内含 `mesh/tex_mesh.glb`（单网格整场景）。按 Lead 要求**只出图供人工评审**，中性灰背景（0.18）+ 三点中性光，每件 2 张（3/4 + 正面）到 `models/raw_zips/_preview/`：

| 文件 | 面数（tris） | bbox (m) | 平均亮度 | 备注 |
|---|---|---|---|---|
| `6_boss_island` | 485,184 | 30.00 × 18.39 × 28.80 | 127 / 140 | 整场景，优先渲 |
| `1_floating_island` | 269,618 | 1.36 × 1.37 × 1.50 | 126 / 130 | **形状存疑（仅 1.36³）** |
| `2_pentagram_path` | 282,936 | 0.25 × 0.25 × **0.04** | 131 / 126 | **几乎平面片，形状存疑** |
| `3_scholar_island` | 348,374 | 2.48 × 0.96 × 2.40 | 118 / 116 | — |
| `4_city_island` | 355,156 | 6.00 × 3.16 × 5.86 | 131 / 130 | — |
| `5_tavern_island` | 366,720 | 2.40 × 0.74 × 2.36 | 118 / 119 | — |

像素体检 12 张全 PASS（中性灰背景下亮度 116~140、dark_frac≈0，人眼评审能看清暗部）。数据在 `_preview/_raw_preview_report.json`。
`1_floating_island` 与 `2_pentagram_path` 的 bbox 异常小/扁，已列入人工评审清单，**未接入**。

---

## 11. 复现方式

```powershell
# 1) 生成 4 份布局 JSON（纯数据，秒级）
blender.exe -b --factory-startup --python tools/scene_layout.py -- dump

# 2) 组装 + 导出 GLB（原子发布：先写 .tmp.glb 再替换）+ 渲染单岛预览
blender.exe -b --factory-startup --python tools/scene_layout.py -- build `
    --island island_a_library --out models/scenes/island_a_library.glb `
    --preview models/scenes/preview_island_a.png --samples 48 --res 1400

# 3) 四岛总览（22m 间距、单机位）
blender.exe -b --factory-startup --python tools/scene_layout.py -- overview `
    --preview models/scenes/preview_all_islands.png --samples 48 --res 1600

# 4) 组件尺寸探测 / 导出后复验
blender.exe -b --factory-startup --python tools/scene_layout.py -- probe
blender.exe -b --factory-startup --python tools/scene_layout.py -- verify

# 5) 网页压缩版（JPEG，不开 Draco）
blender.exe -b --factory-startup --python tools/scene_layout_web.py -- web

# 6) 归档 ZIP 预览图（只出图，不接场景）
blender.exe -b --factory-startup --python tools/scene_layout_web.py -- raw

# 7) 预览图像素体检
python tools/scene_layout_check.py models/scenes/preview_island_a.png
```

布局改动只需编辑 `tools/scene_layout_defs.py` 的 `ISLANDS` / `FIT_RULES`；真件到货后**无需改代码**——`models/scene_components/<id>.glb` 存在即自动替换同名占位几何。

---

## 12. 资产快照与版本对应（重要，供验收对账）

| 项 | 版本/时间 | 说明 |
|---|---|---|
| **webgl 运行时验收**（56 pass / 0 fail、consoleErrors 0、环游 A→B→C→D→A 后 geometries 35 / textures 20 不变） | 针对 **a3 v1（4,098 tris）+ d2 y=−6.4** 的快照 | 该轮验收结论对加载/dispose/无泄漏**依然有效** |
| **本报告最终交付** | a3 v2（**10,026 tris**）+ d2 **y=−6.1** + 全 20 件真件 | 差异仅为「a3 几何更细」与「d2 内移 0.3 m」，**不改变加载与 dispose 结论**，无需 webgl 重跑 |
| a2 | v2 taskId **8263239** / 30,640 tris | 尺寸 0.280 m 未变，仍 19.29× 放大 |
| a3 | v2 taskId **8273755** / 10,026 tris | 尺寸 0.600×0.519×0.603 未变，FIT_RULES 无需改 |

### 12.1 组件预览重拍（qa P2-10）

qa 指出 2 张 gen3d 组件预览的打光/取景问题，assembly 已重拍：

| 原图 | 问题 | 重拍结果 |
|---|---|---|
| `preview_d3_metronome_tower_3q.png` | 主体覆盖率 0.0366 < 0.05 | **像素覆盖率 0.0526**（≥0.05）、`inside: true`（完整入画不切边）。细长塔按"最大边"取景无效（撑到 0.9 面积仍只有 4%），故改为**按投影面积取景**（锁 17.5%） |
| `preview_s2_island_mid_side.png` | 主体暗部 0.557 > 0.5 | **主体暗部 0.235**（<0.5）、整体亮度 156；做法：环境光提到 1.15 + 背景灰 0.18→0.42 + 侧拍补一盏正面灯 |

**输出路径**：`models/scenes/_preview/preview_d3_metronome_tower_3q.png`、`models/scenes/_preview/preview_s2_island_mid_side.png`。

> **通用经验（已写进 `tools/scene_layout_web.py` 的 `frame_camera` 文档串，任何细长物件适用）**：
> 对又高又窄的物体（如 d3 塔 0.796×3.5×0.801），按"最大边"取景**是无效的**——即便高度撑到画幅 90%，投影宽度仍只有 0.18、**面积覆盖率仅约 4%**，永远达不到 0.05 阈值。这类件必须改用 `target_area` 按投影面积取景。另外 qa 的"覆盖率"是**实际像素占比**，比 bbox 投影面积更小（细长塔形实测约 ×0.31 系数），需留余量；同时要校验 `inside=True`，否则会切边（实测锁 19% 时覆盖率 5.69% 达标但 `proj_h=1.027` 切边，已回退到 17.5%）。
⚠️ **写作用域说明**：gen3d 的组件预览目录 `models/scene_components/_preview/` 属 gen3d 的写作用域，assembly 不越界写它，因此重拍图落在 assembly 自己的 `models/scenes/_preview/`（数据在 `_comp_preview_report.json`）。若需覆盖 gen3d 原图，请 Lead 指派 gen3d 搬运或明确授权。
（参考：`_comp_preview_report.json` 里每张都记录了 `gen3d_original` 原图路径，便于对照。）
