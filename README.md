# Elexplorer · 电子探索

> 原名《节拍叙事者 / Beat Narrator》，2026-11-16 定名 **Elexplorer（电子探索）**。
> 一款 **AI NPC 驱动**的 4 轨下落式音游 + 3D 冒险探索模式。

NPC「律析」不只在你 Miss 时说话——她有记忆、三维关系值、会自己决定动手（调暗轨道、抢音符、镜像键位、或替你挡 Miss）。每个决定过规则层校验、写审计日志，评委可逐条复查。

> 参赛方向：AI 原生游戏 · AI NPC 专项奖（角色状态可量化 / 行为决策可校验 / 记忆持久化）

---

## UI 设计语言：《琉璃留声》 Crystalline Gramophone（2026-11-18 全量重做）

上一版 UI 是"霓虹青蓝 + 网格 + CRT 扫描线"的通用科幻皮，且**全部样式挤在 `index.html` 的内联 `<style>` 里**、冒险模式再靠 JS 内联 `cssText` 补一层——没有任何 `.css` 文件，改一个颜色要翻三处。

本轮**从头到尾重做**，材质语言取自世界观本身：

| 世界观元素 | 材质转译 | 落到 UI |
|---|---|---|
| 浮空岛、音符碎片、水晶 | 冷玻璃 / 水晶折光 | 切角面板（`--shard`）、一线折光描边、毛玻璃、色散 |
| 律析（AI 指挥家）、节拍器、留声机 | 温暖机械 / 黄铜 | 琥珀主色、VU 表针、刻度、唱片沟槽 |
| 失声的世界、记忆、三面一体 | 低对比的雾与暗 | 靛蓝墨底、极细颗粒、层次靠明度 |

三条硬性原则：**一屏一焦点**（每屏只有 1 个 C 位）；**暖冷分工**（琥珀=玩家/世界，薄荷=律析/系统，紫水晶=记忆/探索，同屏不混用）；**暗、静、然后一击**。

**新增的 4 个正式页面**（旧版没有）：标题页、选曲页、暂停页、结算页（旧版的"结算"只是 overlay 里的一段文本）。调音台把律析的三维状态做成 **VU 表**、记忆做成**纸带**、本局计划做成**时间轴**、决策审计做成**小票**。

- 设计令牌（唯一真相源）：[`ui/tokens.css`](ui/tokens.css)
- 完整规范（逐屏规格 / 组件规则 / 验收判据）：[`docs/UI_REDESIGN_SPEC.md`](docs/UI_REDESIGN_SPEC.md)
- **屏幕总览（图 + 判据，建议先看这个）**：[`docs/UI_预览.html`](docs/UI_预览.html)
- 交付说明（做了什么 / 为什么 / 诚实边界）：[`docs/UI重做说明.md`](docs/UI重做说明.md)
- 验收报告：[`docs/UI_验收报告.md`](docs/UI_验收报告.md)

### 立绘收集体系（图鉴）

按 **L** 或点顶栏「图鉴」打开。22 件藏品分五类（立绘 / 场景 / 卡司 / 设定 / 换装），
未解锁不画问号而是**磨砂玻璃后的剪影**（能看出轮廓看不出细节）+ 卡面写明解锁条件：

| 解锁类型 | 例子 |
|---|---|
| 初始 | 律析立绘、浮空遗迹、世界地图 |
| 关系值 | 阿琉立绘（信任 ≥55）、无名歌者（好感 ≥55）、律析图书馆装（双 70） |
| 累计局数 | 表情九宫格（2 局）、卡司海报（5 局） |
| 评级 | 音符八式 / 封面四人版（S）、封面三人版（A） |
| 隐藏曲 | 失声图书馆（解锁《失声的指挥家》） |
| 结局 | 初演·终章（TRUE END 共鸣线） |
| 探索收集 | 解谜道具（3 件）、赛博乐器（6 件） |

实现：`ui/gallery.js`（展示 + 解锁记录 + 纯函数 `checkUnlock`，**不读玩法状态**）+
`ui/gallery.css`（令牌驱动，随主题换肤）。玩法状态由 `main.js` 的 `galleryState()` 采集后经
`sync(state)` 传入；解锁记录按账号隔离存 `brain.store` 的 `gallery_v1`。
诊断口：`__bn.gallery()` / `__bn.galleryState()` / `__bn.galleryProgress()`。

```bash
# 程序化验收
node qa/ui_verify.mjs                       # 全屏 V1–V11
node qa/ui_verify.mjs --screens=play,panel  # 单屏迭代
node qa/ui_shots.mjs                        # 每屏截图 + DOM/样式快照 JSON
node tools/build_ui_preview.mjs             # 重新生成 docs/UI_预览.html
# Lead 侧交叉验证（状态机 / 多视口 / 图鉴）
node _lead_flow.mjs                         # 跨屏接线（20 项）
node _lead_viewports.mjs                    # 8 个视口基础巡检
node _lead_viewports2.mjs                   # 窄屏深检（选曲/结算/暂停/图鉴）
node _lead_gallery.mjs                      # 图鉴功能与布局（16 项）
```

> ⚠️ 本项目的 UI 验收**不依赖人眼看图**：`read_image` 在自动化会话中会被省略，所以
> 判据全部是 DOM 几何、计算样式、对比度合成、像素统计等可复核指标。审美仍需人眼，
> 机器只能证明"没有不可读 / 没有重叠 / 没有溢出 / 没有坏掉"。

---

## 快速开玩（两种方式）

### 方式 A：完整版（含 LLM 对话能力）
```bash
cd "D:\Users\pyz86\Desktop\AI产品\无事发生"
python serve.py          # http://127.0.0.1:8000/index.html
```
`serve.py` 同时做静态服务 + LLM 代理（`POST /llm/chat`）。首次运行自动生成 `llm.config.json`（API Key 被 `.gitignore` 排除）。

### 方式 B：纯本地（无模型，NPC 走本地规则，功能完整）
```bash
python -m http.server 8000   # 必须在项目目录内执行
# 浏览器打开 http://localhost:8000/index.html
```
> ⚠️ 必须走 http，直接双击 index.html（file://）会因 ES 模块 CORS 被拦，整站空白。

---

## 两种玩法

### 玩法一：4 轨下落音游（舞台）
| 键 | 作用 |
|---|---|
| `D` `F` `J` `K` | 单点 / 长按（按住不放） |
| `←` `↑` `→` `↓` | 滑动音符（方向匹配） |
| 触屏滑动 | Flick 弹击音符（方向匹配，紫色四角星） |
| `Space` | 开始 / 再来一局 |
| `Esc` | 暂停（冻结时钟，时间轴不漂移） |
| `R` | 重开本局 |
| `X` | 抗议（降张力，惹她不快） |
| `H` | 讨要隐藏曲《失声的指挥家》（信任 ≥60，专属谱 + 身世片段） |
| `G` | 讨要节拍器徽章（信任 ≥70 且通关 85%+） |
| `E` | 谱面编辑器（4 轨网格，可放置/导入/导出/试玩自制谱） |
| `Tab` / `1`~`5` | 切换侧栏分页 |

> 连击达 50 / 100 / 200 会触发全屏闪光与律析专属台词。

### 玩法二：探索模式（第三人称 3D 冒险）
点击「探索模式（第三人称）」按钮进入。七座浮空岛 + 初始乐台、可攀爬高墙、可拾取物、石碑、三位少女 NPC、**六条**剧情分支结局（含隐藏共存线）。

| 键 | 作用 |
|---|---|
| `↑↓←→` | 移动走位（前后左右，方向跟着角色朝向） |
| `A` / `D` | 转身（左 / 右） |
| `W` / `S` | 拉近 / 拉远镜头 |
| 鼠标拖拽 / 滚轮 | 转视角 / 调远近（可选） |
| `Space` | 跳跃 / 贴墙攀爬 |
| `E` | 交互（拾取 / 交谈 / 读碑 / 上乐台） |
| `N` | 让身边的少女跳一段（对话中也能用） |
| `I` | 背包 |
| `K` | 3D 草模层循环（关→三岛→遗迹） |
| `T` | 触发器线框可视化（调试） |
| `V` | 切换舞单（14 支 Mixamo 舞蹈） |
| `B` | 自己跳舞 / 停止（触发 NPC 情绪反馈） |
| `F` | 传送门（未解锁则弹三音符锁：拾齐琴键/齿轮/水晶后按 2→1→3） |
| `Esc` | 退出对话 / 背包 / 探索模式 |

> 少女闲着时会自己跳舞；选 3 打字时她会认真接话（不打断主线）。

> 打歌关卡：与 NPC 首遇剧本读完自动进入 3 轨节奏关（`A`/`S`/`D` 或 `←`/`↓`/`→`）。
> 终局挑战：拾齐三件解谜道具、解开三音符锁后，登终端塔可发起节拍器塔三段敲奏（`__adv.bossStart()`）。

---

## 目录结构

```
index.html         页面骨架（顶栏 + 舞台 + 调音台 + 底栏；只留结构，样式全在 ui/）
ui/                ★ UI 层（本轮重做，无框架、离线、零依赖）
  tokens.css         设计令牌：颜色/字阶/间距/圆角/阴影/动效/纹理（唯一真相源）
  base.css           重置、字体栈、纹理背景、焦点可见、减少动效降级
  components.css     组件族：c-btn / c-panel / c-meter(VU) / c-chip / c-keycap / c-input / c-tabs
  hud.css            舞台 HUD、模态根 #overlay、调音台 #panel
  screens.css        全屏页：启动 / 标题 / 选曲 / 暂停 / 结算
  shell.js           window.__ui 页面栈（boot/title/select/play/pause/result）
main.js            装配层：音游主循环 + 探索入口 + UI 接线（uiShell() 守卫，UI 缺失自动降级）
judge.js           判定数学（Perfect ±25ms / Good ±50ms / Miss）
chartgen.js        随机谱面 + 节拍器
timing.js          拍点网格与时钟
chartformat.js     标准谱面 JSON / .osu 导入 / .bms 导出
chartfromaudio.js  投入音乐 → 自动出谱（RMS + BPM 估算）
npc_brain.js       ★ NPC 大脑：三维状态、记忆、决策、规则校验、审计、LLM 规划器
npc_engine.js      台词词库（本地兜底）
scene3d.js         three.js 3D 舞台（可退回 2D）
opening.js         开场 3D 动画（45 秒 / 8 镜头 / 可跳过）
tutorial.js        新手教学（Yarn 风格顺序节点）
character.js       程序化二次元 Q 版角色
bgm.js             程序化循环 BGM
ui.js / auth.js    侧栏界面 / 本地账号（PBKDF2 加盐，按账号隔离）
serve.py           静态服务 + LLM 代理

adventure/         探索模式模块
  index.js           编排入口（createAdventure）
  world.js           三岛 + 高墙 + 物品 + 模型装饰
  controller.js      第三人称控制器（移动/跳跃/攀爬）
  inventory.js       背包与拾取
  dialogue.js        对话 UI + 分支逻辑（数据驱动）
  npc_states.js      NPC 有限状态机
  npc_brain.js...    （NPC 逻辑）
  endings.js         六条剧情分支结局（含隐藏共存线 ending_keep_three）
  lore.js            编年史 + 石碑 + 三幕剧本
  ui3d.js            3D 世界空间互动界面
  world_extension.js 程序化 3D 扩展（实例化 ×N）
  blockout_layer.js  3DGS 草模点云层
  config.js          交互参数总表（单一来源）

models/
  opening/          角色模型（luxi/aliu/lingyue/singer…）
  blockout/         场景道具（altar/pillar/metronome/baton/…）
  rigged/           绑骨 + 动作模型（luxi_idle/walk/talking/…）
  3dgs/             3DGS 场景草模（PLY/SPZ/点云）

tools/              3D 生产工具
  lux3d_fetch.py / task_report.py / glb_info.py / upload_glb.py
  fetch_retarget.py / ply_to_points.py / aholo_world.py / blender_blockout.py …
  （详见《3D资产与动画管线说明.md》）

qa/                 自动化实测套件（裸 CDP，零第三方依赖）
vendor/             three.js 与 GLTFLoader（本地化，离线可用）
```

---

## 关于三份部署包：为什么历史上有三份，这个仓库为什么一份都不带

如果你翻过开发过程的记录，会看到源目录里曾并存过三个 `modelscope-*-package/` 文件夹。
它们**不是备份，也不是重复内容**，而是同一个问题——"云模型需要后端代理，但静态托管没有后端"——
在不同阶段的三种答案：

| 包 | 出现时间 | 部署形态 | 结局 |
|---|---|---|---|
| `modelscope-static-package/` | 2026-11-16~18 | 纯静态文件 | 游戏能跑，但 `/llm/chat` 404，NPC 只能用本地规则 |
| `modelscope-ai-package/` | 2026-11-17 | Docker + Python 服务 | 保留 AI 后端的可行方案草稿，标注"not published"，未上线 |
| `modelscope-gradio-package/` | 2026-11-18 | FastAPI + Gradio 6.29.1 | 从 ai-package 复制演化而来，**当前线上创空间运行的就是它** |

演变逻辑：静态包最快但没 AI → Docker 包能跑 AI 但需要自定义镜像且始终是草稿 →
Gradio 包是平台原生支持的形态，既保留了同源 `/llm/chat` 代理，又能被 ModelScope 正确渲染，
于是成为最终选择。线上那些和后端的坑（根路径被 Gradio 壳页占用导致黑屏、iframe 自引用循环、
密钥要从平台 Secret 注入）都是在这个包上踩完并修好的。

**为什么这个发布仓库一份都不带？** 三份包的主体都是同一套游戏文件的拷贝
（`web/` 下就是本仓库的 `index.html` / `main.js` / `adventure/` 等），
每份还各自复制了 2.3GB 的 3D 模型。仓库里保留三份只会制造重复和体积负担。
本仓库发布的是**唯一的规范源码（canonical source）**：部署包要用的话，
从这份源码加上对应的入口文件与 Secret 配置重新生成即可。

> 一句话：三份包是"决策过程的化石"，这个仓库是"结论本身"。

---

## 文档索引

| 文档 | 内容 |
|---|---|
| `世界观设定.md` | 灵魂与救赎：三少女同一灵魂、六条分支（含隐藏共存线） |
| `NPC与剧情设计.md` | 律析人设 + 剧情分支树 |
| `AI_NPC设计.md` | 状态模型 / 行动清单 / 规则表 / 审计 |
| `PRD.md` | 需求拆解 + PRD + 任务拆分 |
| `世界观与3D互动界面.md` | 探索模式世界观 + 3D 交互界面 |
| `3D资产与动画管线说明.md` | 3D 生产台账 / 绑骨 / 动画 / 接入（★ 最新） |
| `3D化说明.md` | 第一版 3D 化过程 |
| `美术资产与3D生成指南.md` | 2D/3D 提示词模板 |
| `开场3D动画提示词.md` | 开场动画分镜 + 提示词 |
| `实测报告.md` / `创作手记.md` | 实机验证 / 开发过程 |
| `完善方向.md` / `完善提示词.md` | 迭代记录与后续路线 |
| **`本轮改动记录-欠账清零.md`** | **★ 最新**：欠账审计 + 四域并行实现 + 集成验证（本轮全貌） |
| `docs/_INTEGRATION_CONTRACT.md` | 团队并行接口契约（文件域隔离 / 隐藏曲 / 共鸣度 / BOSS） |
| **`参考对标与优化清单.md`** | **★ 谱面域**：外部参考 → 诊断 → 曲式谱改造 → 393 条机检 |
| `诊断.html` | 浏览器环境自检（协议/模块/WebGL/WebAudio） |

---

## 自动化实测

```bash
# 需先 python serve.py
node qa/test-chart.mjs        # 谱面格式单测
node qa/test-audio.mjs        # 音频出谱离线单测
node qa/chart_musicality.mjs  # 谱面音乐性/可读性机检（纯逻辑，不需要 serve.py）
node qa/audio_chart.mjs       # 音乐驱动出谱机检：检测/BPM/相位/十六分不压缩/复现/可读性
node qa/tutorial_contract.mjs # 教学关契约：四符号覆盖/解锁顺序/光标提示/整拍对齐
node qa/e2e3d.mjs             # 音游端到端回归
node qa/test_dialogue_tree.mjs# 对话树一致性检查
node qa/stress_switch.mjs     # 探索模式 10 次反复切换 + 物理/碰撞回归
node qa/anim_test.mjs         # 带动画角色加载验收
node qa/act_flow.mjs          # 三幕剧情 → 结局串联
```

---

## 3D 生产说明

3D 资产生成（Aholo/Lux3D）、绑骨、套动作、接入代码的完整流程，见 **《3D资产与动画管线说明.md》**。三个关键结论：
1. 连续生成失败先**换 Key**，别反复改 prompt（旧 Key 额度/限流，换 Key 后一次成功）。
2. 绑骨要求 **T-Pose/A-Pose**，否则 `MODEL_NOT_RIGGABLE`。
3. retarget 返回是 JSON，需 `tools/fetch_retarget.py` 解析下载。

---

## 开源说明

MIT 协议。`llm.config.json` 含密钥，请勿提交；`serve.py` 会用你自己的 Key 重新生成。