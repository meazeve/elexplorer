# 图片验收提示词包（交给「能读图」的智能体执行）

> 用途：本会话所有执行智能体的 `read_image` 都返回 `image omitted`，拿不到像素。因此 **2D→3D 的视觉保真、场景还原度、美术缺陷** 全部只能靠代理指标（面数/包围盒/像素直方图），存在"几何对但看着错"的盲区。
> 下面 4 个提示词请**逐个独立交给一个支持视觉输入的智能体**（每个提示词自包含，可直接复制粘贴），把返回结果发回来，我据此下修复指令。

---

## 背景信息（每个任务都值得附上）

- 项目：音乐题材 3D 游戏《无事发生》，4 座浮空岛，每个岛是一个独立空间，承载「传送 → 剧情 → 解密 → 打歌」。
- 4 岛与原画对应关系：
  | 岛 | 空间 | 原画 |
  |---|---|---|
  | A | 失声图书馆（学者岛） | `assets/concept/11_library_of_lost_sound.png` |
  | B | 街角黄昏舞台（市井岛） | `assets/concept/12_street_corner_stage.png` |
  | C | 回声酒馆（休整岛） | `assets/concept/13_echo_tavern.png` |
  | D | 遗迹乐台（终局 Boss 岛） | `assets/concept/10_world_ruins_stage.png` + `14_first_stage_finale.png` |
  | 总览 | 四岛+五线谱光路世界地图 | `assets/concept/15_world_map.png` |
- 美术锚点：冷靛底 `#1b2340`、青蓝发光 `#6fe6ff`、做旧石材 + 拉丝黄铜、体积光。
- 已知限制（**不要重复报告这些**）：① 只买了 10 件真模，另 10 件是占位 box（a3/a4/b3/b4/c2/c4/d3/s2/s3/s4）；② 4 岛基岩都是同一件 s1 的不同纵向压缩；③ 已知轻微缺陷：C 岛 c3 擦岩沿 0.358m、D 岛 d2 擦岩沿 0.164m、D 岛 d1 陷地 9cm、d2 陷地 8cm、A 岛 2 号书架陷地 6.5cm、B 岛 b3 陷地 5.3cm。
- 输出语言：中文。**只描述你在图上真实看到的东西**，看不清就写"无法判断"，不要按上面的背景推测。

---

## 提示词 1：2D 组件参考图验收（20 张）

```
你是资深游戏美术总监。请对下面 20 张「3D 重建用」的 2D 概念参考图逐张验收。

图片目录：D:\Users\pyz86\Desktop\AI产品\无事发生\assets\concept\scene_components\
文件：s1_island_tall.png, s2_island_mid.png, s3_island_flat.png, s4_staff_path.png,
      a1_bookshelf_corridor.png, a2_giant_metronome.png, a3_score_sheet.png, a4_reading_desk.png,
      b1_wooden_stage.png, b2_drum_kit.png, b3_graffiti_wall.png, b4_dj_console.png,
      c1_bar_counter.png, c2_record_player.png, c3_vinyl_wall.png, c4_tavern_chair.png,
      d1_marble_ring_stage.png, d2_harp_arch.png, d3_metronome_tower.png, d4_grand_piano.png
（如逐张太慢，可先看汇总拼版：_cand\_qa_contact_sheet.jpg）

每张按这 5 条打分（1~5 分）并给一句理由：
1. 主体是否唯一且居中、四周留白是否够（图生 3D 要求单一主体、无投影、无拼贴）；
2. 该物件**是否一眼可辨认为它该是的东西**（例：a2 必须读得出"黄铜节拍器"而不是一个塔；d4 必须读得出"三角钢琴"）；
3. 风格是否符合锚点（冷靛 + 青蓝发光 + 石/铜材质），有无跑成卡通/赛博/水墨等其他风格；
4. 材质与结构信息量是否够（有没有可读的层理、木纹、金属棱线、齿轮结构），够不够支撑 3D 重建；
5. 有无必须整改的硬伤（多主体、被裁切、乱码文字、水印、透视矛盾、比例失真）。

输出格式（Markdown 表格 + 末尾总结）：
| 文件 | 辨识度 | 风格 | 信息量 | 构图 | 硬伤 | 一句话 |

末尾必须给出：
- 「必须重出的清单」（辨识度 ≤2 或 有硬伤）按优先级排序，并给一句**改图建议**（改什么词/改什么视角）；
- 「可以接受」的清单；
- 你认为 20 张里最不像原画风格的是哪 3 张。
```

---

## 提示词 2：单件 3D 渲染 ↔ 2D 参考 保真度（约 34 张）

```
你是 3D 资产验收专家。任务：判断「图生 3D」的结果是否忠实还原了 2D 参考图，
以及有没有生成失败（畸形、破面、多主体粘连、贴图错乱）。

3D 渲染截图目录：D:\Users\pyz86\Desktop\AI产品\无事发生\models\scene_components\_preview\
每件有 3 个视角（front / side / 3q，个别有 top），命名 preview_<id>_<视角>.png
对应 2D 参考图目录：D:\Users\pyz86\Desktop\AI产品\无事发生\assets\concept\scene_components\<id>.png

需要验收的 10 件真模：s1_island_tall, a1_bookshelf_corridor, a2_giant_metronome,
b1_wooden_stage, b2_drum_kit, c1_bar_counter, c3_vinyl_wall,
d1_marble_ring_stage, d2_harp_arch, d4_grand_piano

对每件，把 2D 参考图和它的 3 张渲染图**并排对比**，回答：
1. 轮廓/剪影是否一致（1~5）？有没有丢掉最具识别性的特征（节拍器的摆锤、三角钢琴的琴盖曲线、竖琴的琴弦、书架的分层隔板、架子鼓的鼓组数量）？
2. 结构是否完整（1~5）？有没有该有而没有的部件、比例是否离谱（比如钢琴腿过长/琴身过扁）；
3. 贴图是否干净（1~5）？有没有糊成一片、UV 撕裂、色块错位、发黑（金属该亮却全黑）、发白过曝；
4. 是否畸形（破面、法线翻转、多个物体粘成一坨、底座和本体分离、悬空部件）；
5. **能否直接放进场景**（可以 / 需要缩放 / 需要修 / 不可用）。

特别注意 3 个已知疑点，请重点确认：
- `a2_giant_metronome`：几何 bbox 只有 0.128×0.280×0.117（比同批小约 10 倍）。请确认它的渲染图里**本体是否完整、没有细小碎块散落**，以及它读起来是否还是"节拍器"。
- `d2_harp_arch`：bbox 1.375×0.485×1.8（很薄）。请确认侧视/正视里**琴弦与拱弧是否成形**，还是塌成一块薄板。
- `s1_island_tall`：请确认它是**倒锥形岩体（上宽下尖）+ 顶面平整**，且侧面有可读的层理；若它是"柱状"或"顶面朝下"请明确指出。

输出格式：
| id | 剪影 | 结构 | 贴图 | 畸形 | 处置结论 | 关键缺陷一句 |
末尾给出「必须返工/重生成」的 id 排序（理由要具体到部件），以及「可以进场景」的 id 清单。
```

---

## 提示词 3：4 岛场景预览 ↔ 原画 还原度（5 张）

```
你是关卡美术总监。判断 4 张 3D 场景预览是否还原了对应原画的空间气质与布局，
以及场景里有没有一眼可见的错误（穿模、悬空、比例失衡、暗到看不见、占位块太扎眼）。

场景预览目录：D:\Users\pyz86\Desktop\AI产品\无事发生\models\scenes\
文件：preview_island_a.png, preview_island_b.png, preview_island_c.png,
      preview_island_d.png, preview_all_islands.png（四岛总览）
对应原画：assets/concept/11_library_of_lost_sound.png（A）、12_street_corner_stage.png（B）、
          13_echo_tavern.png（C）、10_world_ruins_stage.png 与 14_first_stage_finale.png（D）、
          15_world_map.png（总览）

对每张场景预览回答（1~5 分 + 证据）：
1. **可读性**：一眼能否看出这是"图书馆 / 街角舞台 / 酒馆 / 遗迹乐台"？最主要的识别物是否在场且够醒目？
2. **构图**：主体是否占画面合理比例（我方统计主体占宽 37~48%、占高 45% 左右）；有没有大块死黑或大片空白；
3. **布局还原**：相对原画，主要构件的位置关系对不对（例：A 岛中央应有巨型节拍器 + 两列书架形成纵深；D 岛中央大理石环台 + 后方竖琴拱门 + 台上三角钢琴）；
4. **光影**：是否"看得清"——轮廓与材质有没有被暗部吃掉（我方全图平均亮度约 0.20，怀疑偏暗）；有没有过曝或光源方向矛盾；
5. **明显错误**：构件穿模/重叠、悬空、陷进地里、占位方块大到破坏画面、五线谱光路是否真的发光且能读出"通往另一座岛"。

**占位件说明（不要当成 bug 重复报告）**：a3/a4/b3/b4/c2/c4/d3/s2/s3/s4 是灰/棕色占位方块，属预算限制的已知情况。但请**指出哪些占位块最破坏画面**，以便我决定优先补买哪几件。

输出格式：
| 预览 | 可读性 | 构图 | 布局还原 | 光影 | 明显错误 |
最后给出：
- 4 座岛里**最需要重渲**的一座及原因（是相机、灯光、还是布局）；
- 最破坏画面的 3 个占位块（给 id）；
- 一句话总评：这套场景现在能不能作为可玩 Demo 的场景交付。
```

---

## 提示词 4（可选）：终局总评 + 补齐决策

```
基于前面 3 份验收结果（会附上），做一次终局判断：
1. 以「可玩 Demo」为标准，现在这套 4 岛场景能给几分（10 分制），最掉的 3 分在哪；
2. 如果只能再花 3 件 3D 生成额度（约 150 credits，单价约 50/件），应该补哪 3 个占位件，理由按"对画面识别的贡献"排序；
3. 如果只能改 1 处灯光/相机参数，改什么最划算（给具体数值建议，例如主光强度 +X 倍、环境光 +Y、机位距离 ×Z）；
4. 一句话：交付、还是继续迭代一轮。
```

---

## 我需要拿回的结论（回传格式）

请让对方按这个 JSON 回传，方便我直接下指令：

```json
{
  "2d_redraw":        [{"file": "...", "why": "...", "fix_hint": "..."}],
  "3d_regen":         [{"id": "a2_giant_metronome", "defect": "...", "action": "regen|rescale|accept"}],
  "scene_rerender":   [{"island": "island_c_tavern", "reason": "lighting|layout|camera", "params": "..."}],
  "worst_placeholders": ["b3_graffiti_wall", "c2_record_player", "a4_reading_desk"],
  "can_ship_as_demo": true,
  "top3_fixes": ["...", "...", "..."]
}
```

---

## 提示词 5（重要）：6 个"来源不明"的整岛 GLB 要不要用

```
背景：项目里挖出 6 个来源不明的整场景 GLB（文件名被误写成 .png，实际是 ZIP，内含 mesh/tex_mesh.glb + 3dgs/gaussian.ply）。
它们是"单网格整场景"：每件 1 mesh / 1 material / 27万~48万三角面，无法拆成可交互构件，
但可能可以直接当"整岛背景"用。我需要你判断：值不值得替换掉现在程序化组装的四岛场景。

图片目录：D:\Users\pyz86\Desktop\AI产品\无事发生\models\raw_zips\_preview\
文件：preview_1_floating_island_3q.png（浮空岛基岩）、
      preview_2_pentagram_path_*、preview_3_scholar_island_*、preview_4_city_island_*、
      preview_5_tavern_island_*、preview_6_boss_island_*（30×28.8×18.4 单位的整场景，最值得看）

参考基准：assets/concept/15_world_map.png（世界地图总览）、10~14 号原画。
对照对象：models/scenes/preview_island_{a,b,c,d}.png（现在用的程序化组装版）

对每个 GLB 的预览回答：
1. 它**画的是什么**？能否一眼认出对应主题（浮空岛/五线谱路径/图书馆/街景/酒馆/遗迹乐台）？
2. 形体是否完整干净，还是有明显 AI 生成痕迹（融化、粘连、结构错乱、贴图糊成一片）？
3. 风格与项目锚点（冷靛 #1b2340 + 青蓝 #6fe6ff + 石材/黄铜）是否一致？还是跑到别的风格去了？
4. 如果和现有 `preview_island_*.png` 比，**哪边更好**？（现有版是"比例正确但 40% 是占位方块"，这批是"整场景完整但不可交互"）
5. 结论三选一：**直接可用 / 修材质后可用 / 不可用**。

最后给一句判断：这 6 个整岛 GLB **是否值得引入**？如果值得，建议怎么用（整岛替换？只当远景背景？只取 6_boss_island 当 D 岛？）。
注意：我这边读不到像素，完全依赖你的判断；如果有任何看不清的地方，直接说"无法判断"，不要臆测。
```

---

## 附：这些图分别对应什么（防止审图的人看错对象）

| 图 | 是什么 | 谁产的 | 用途 |
|---|---|---|---|
| `assets/concept/scene_components/*.png`（20 张） | ModelScope Z-Image-Turbo 出的 2D 组件参考图 | art2d | 图生 3D 的输入 |
| `models/scene_components/_preview/preview_<id>_*.png`（34 张） | Lux3D G1 图生 3D 后，用 three.js 渲染的多视角截图 | gen3d | 验证 3D 是否还原 2D |
| `models/scenes/preview_island_*.png`（4 张） | Blender Cycles 渲染的四岛成品场景 | assembly | 验证场景布局与光影 |
| `models/scenes/preview_all_islands.png` | 四岛摆一圈的总览 | assembly | 验证四岛之间是否有"同一世界"的整体感 |
| `assets/concept/1X_*.png`（10~15 号） | 最初的人工原画（美术基准） | 用户/美术 | 一切验收的**唯一基准** |
