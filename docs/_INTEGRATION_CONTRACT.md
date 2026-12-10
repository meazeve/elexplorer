# 欠账清零 · 跨文件域接口契约（团队共享，并行期间只读）

> 本文件是四文件域并行作业的唯一接口事实来源。任何域都不得改动不属于自己的文件。
> 违反文件域隔离 = 覆盖别人的改动 = 整批返工。

## 文件域归属（严格）

| 域 | 可写文件（仅限这些） | 禁止触碰 |
|---|---|---|
| A · NPC机制 | `npc_brain.js` `npc_engine.js` `chart_adjustment.py` | main.js / chartgen.js / adventure/* |
| B · 音游手感 | `judge.js` `chartgen.js` `main.js` `scene3d.js` | npc_brain.js / adventure/* |
| C · 探索结局 | `adventure/index.js` `adventure/world.js` `adventure/endings.js` `adventure/emotion.js` `adventure/lore.js` `adventure/dialogue.js` `adventure/save.js` `adventure/inventory.js` `adventure/parkour.js` | 根目录 *.js / opening.js / ui.js |
| D · 演出资产 | `opening.js` `ui.js` `boss_stage.js`(新建于 adventure/) `adventure/boss_stage.js` + 已生成资产接线 | index.js / endings.js / emotion.js / main.js |

## 契约 1 · 隐藏曲专属谱面（A ↔ B）

- **A 域**在 `npc_brain.js` 负责：`mem.flags.hiddenUnlocked` 的语义保持"已解锁"（**不得改名/改语义**，B 域依赖它）；补一段"身世片段"台词文本（可作为 `generateLocalLine` 的一个事件分支或独立导出函数，具名 `hiddenLoreLines()`）。
- **B 域**在 `chartgen.js` 新增具名导出 `buildHiddenChart(opts)`，返回标准谱面数组；在 `main.js` 把 H 键（隐藏曲）从"借谱/变灰"接到 `buildHiddenChart()` 生成的专属谱。
- **双方零交叉**：A 不碰 chartgen/main，B 不碰 npc_brain。B 只需认定 `hiddenUnlocked=true` 即代表可解锁。

## 契约 2 · 三少女共鸣度与独立情绪（C 域内部，不外溢）

- `adventure/emotion.js` 新增按角色 API：`getGirlEmotion(girl)` / `applyGirlBehavior(girl, behaviorId, opts)` / `getResonance(girl)`，girl ∈ `luxi|aliu|lingyue`。
- **向后兼容硬要求**：现有全局 API（`loadEmotion`/`saveEmotion`/`applyBehavior`/`emotionGates`/`dominantEmotion`/`defaultEmotionState`）签名与语义**一律不变**，旧存档照常可读；按角色数据是新增字段，缺省时回落到全局值。
- `adventure/endings.js` 的 `evaluateEnding(stats, flags)`：`stats` 新增可选字段 `resonance`（形如 `{luxi,aliu,lingyue}`）；缺省时行为与现在完全一致。第六结局 `ending_keep_three` 的 cond 读取 `s.resonance` 三者均达阈值 + 对应 flag。**`listEndings()` 自动包含新结局**（它就是遍历 ENDINGS）。
- 判定顺序：把 `ending_keep_three` 放在 `resonance` 之后、`broken` 之前；`broken` 仍是兜底（`cond: () => true`）。

## 契约 3 · BOSS 终局模块（D 域，独立于 index.js）

- D 域新建 `adventure/boss_stage.js`，导出 `createBossStage(ctx)`；ctx 由集成方（team-lead）传入，含 `{ THREE, scene, camera, renderer, onFinish, stats, flags }`。
- 模块**不得**自行 `import` 或改写 `adventure/index.js`；自检/诊断口用导出函数 `bossStageProbe()` 提供，不挂全局。
- 塔拼装：优先 `models/blockout/` 下 4 件 raw + 单体 glb 程序化拼装；`models/blockout/metronome_tower.glb` 能生成则生成，不能则用程序化几何并在报告注明。
- 集成由 team-lead 在 `adventure/index.js` 完成（D 域给出接线片段说明即可，不写进 index.js）。

## 契约 4 · 验证与证据

- 每项任务三步：**勘察**（记录现状/行号）→ **实现**（改代码，向后兼容）→ **验证**（跑 `node --check` 语法 + 相关 `qa/*.mjs` + 必要时截图）。
- 每个智能体完成后必须回报：改了哪些文件、跑了哪些验证命令、结果、以及"有没有违反文件域"。
- 无法在本域内解决的跨模块问题，**不要硬改别人的文件**，发消息给 team-lead。
