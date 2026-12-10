# 四岛传送 · 打歌 可玩预览（Phase 5）

浏览器里就能跑的四岛预览：把 Phase 3 出的四座岛 GLB 接成 **「走光路 → 传送 → 解机关 → 打歌」** 的最小闭环。

- 入口：`adventure/islands.html`
- 样式：`adventure/islands.css`（复用 `ui/tokens.css` + `adventure/adventure-ui.css`，不另起视觉语言）
- 逻辑：`adventure/islands.js`（three / GLTFLoader 全部用项目自带 `vendor/`，**零 CDN、零 npm**）
- 打歌：直接复用 `adventure/rhythm_stage.js`（下落音符 / Perfect·Good·Miss / 连击 / 分数 / 失败重试）

---

## 1. 怎么打开

页面用了 ES module + `fetch`，**不能用 `file://` 直接双击**，必须起一个静态服务器，并且**以仓库根为站点根**：

```powershell
# 方式 A：项目自带（另开一个窗口，默认 8000）
python serve.py

# 方式 B：任意静态服务器，只要根目录是仓库根
python -m http.server 8000
```

然后打开：

```
http://127.0.0.1:8000/adventure/islands.html
```

可选参数：`?island=b` 直接从某座岛起步（`a|b|c|d`）；`?webglb=1` 强制探测压缩版 GLB（见 §6）。

> ⚠ `adventure/islands.html` 里有一行 `<base href="../">`，是**刻意**的：
> `adventure/rhythm_stage.js` 的连击数字图用的是站点根相对路径 `assets/ui/ui_digit_N_v2.png`，
> 本页住在 `/adventure/` 下，不做处理会 404（console 会出 4 条 error）。
> 加 `<base>` 后，本页资源写成「相对站点根」（`ui/tokens.css`、`adventure/islands.css`…）即可，
> 同时 rhythm_stage 那条相对路径也正好落回 `/assets/ui/...`。任何目录深度部署都成立，不写死 `/`。

## 2. 操作

| 键 | 作用 |
|---|---|
| `W` `A` `S` `D` / 方向键 | 移动（相对相机朝向） |
| `Shift` | 冲刺 |
| 鼠标拖拽 | 绕角色旋转相机 |
| 滚轮 | 拉近 / 拉远（4~18m） |
| `E` | 交互：踩机关 / 开始打歌 / 站在光路出口传送 |
| `Esc` | 退出打歌结算面板 / 放弃当前局 |
| 打歌中 `A` `S` `D`、`←↓→` | 三轨击打 |
| 打歌结算面板 `R` | 再试一次（rhythm_stage 原生） |
| 机关顺序门 `1/2/3`（或 `A/S/D`） | 按顺序摆唱片 / 开门 |

流程：站在**光路出口**判定圈里 → 底部提示「前往 X 岛」→ 按 `E` → 黑场淡入 → 换 GLB → 淡出。
环线固定 **A → B → C → D → A**。

## 3. 四岛内容（数值全部来自 `docs/island_gameplay_design.md`）

默认载入的是**网页压缩版** `models/scenes/web/island_*.web.glb`（JPEG 2048² 贴图、不压 Draco，8~12 MiB）；
原版 `models/scenes/island_*.glb`（46~62 MiB）只作回退，见 §6。

| 岛 | 打歌（BPM / 时长 / approach / passAcc） | 解密占位（锚点） | 判定区（锚点） | web GLB 实测 |
|---|---|---|---|---|
| A 学者岛 · 失声图书馆 | 96 / 24s / 2.6s / 0.55 | 节拍器三拍锁 §3.2（`anc_a_metronome`，周期 1.5s，命中 3 拍；连空 3 次清空） | `anc_a_desk` | 22 mesh / 234,978 tris / 8.45 MiB |
| B 市井岛 · 街角舞台 | 128 / 36s / 2.2s / 0.60 | 四拍预热闸门 §4.2（`anc_b_drum`，周期 0.75s，4 拍里中 ≥3） | `anc_b_stage` | 18 mesh / 134,988 tris / 5.55 MiB |
| C 休整岛 · 回声酒馆 | 108 / 30s / 2.4s / 0.55 | 黑胶顺序 §5.2（`anc_c_player`，2 → 1 → 3） | `anc_c_chair` | 22 mesh / 145,018 tris / 5.85 MiB |
| D 终局岛 · 遗迹乐台 | 96 / 45s / 1.8s / 0.65（Boss 近似，见 §6） | 三段顺序门 §6.2（`anc_d_arch`，2 → 1 → 3） | `anc_d_ring` | 19 mesh / 259,854 tris / 9.47 MiB |

> 上表的 mesh 数是 **scene graph 里 mesh 实例数**（= GLB 里 `node.mesh` 引用数）；GLB 的 `meshes[]` 定义数会更少
> （多实例共享同一份几何：如 D 是 17 个定义 / 19 个实例）。**断言请用 tris 或实例数，不要用定义数**。



- **机关不破不开打歌**：打歌热点在机关解开前是锁的，按 `E` 只提示「先解开机关」。
- 解密/打歌参数按文档口径写入 `rhythm.cfg`（`passAcc` / `approach`），**用完写回默认**（`bpm 128 / 36s / passAcc 0.6 / approach 2.2`）——`RHYTHM_CFG` 是全局单例，不还原会污染别的关。
- 软保底只做了最小实现：A 岛连败 2 次 → `passAcc 0.55→0.50`；B 岛连败 2 次 → `bpm 128→118`。

## 4. 数据来源：坐标不猜

| 用途 | 来源 |
|---|---|
| 传送点（光路出口） | `models/scenes/_checks_island_*.json` → `staff_path.exit.pos` |
| 落地点（光路入口端） | `models/scenes/layout/island_*.json` → `staff_path.y_from` |
| 机关 / 判定区锚点与半径 | `models/scenes/layout/interaction_anchors.json`（`kind=puzzle/rhythm` 的 `pos` + `radius`） |
| 参数（BPM/时长/窗口/状态机） | `docs/island_gameplay_design.md` |

跑起来后可在控制台看 `window.__islands.state()`，其中：

- `spotsSource: "anchors+checks"`、`spotsBound: "3/3"` = 三个交互点全部绑上了真实数据；
- `hotspots[].anchor` 会显示 `anc_a_metronome` / `anc_a_desk` / `checks:staff_path.exit` 这类来源；
- 任一来源读不到时会退回内置兜底坐标，并降级成 `mixed` / `fallback`（不影响可玩，只降精度）。

### 坐标系（踩过的坑，改坐标前务必读）

`layout/*.json` 与 `interaction_anchors.json` 的 `pos` 是「`[x, 纵深 y, 高度 z]`」平面表；
导出的 GLB 是 three.js 的 Y-up，两者关系是：

```
three.x = pos[0]    three.y = pos[2]    three.z = -pos[1]      ← z 要取反
```

实测依据：`island_a` 的 `a3_score_sheet` layout `[-1.9, -0.2]` → GLB 节点 `z=+0.2`；
`a4_reading_desk` layout `[3.6, 1.4]` → GLB 节点 `z=-1.4`。
所以代码里统一走 `anchorToWorld()` 做 z 取反。
`interaction_anchors.json` 的 **`world_pos` 与 `anchorToWorld()` 同口径（z 已取反），可直接使用**；
**`pos` 才是引擎侧未取反口径**（`[x, 纵深 y, 高度 z]`），用它时记得 `three.z = -pos[1]`。
（2026-11-18 art2d 已把全表 20 条 `world_pos` 统一改成 `[x, z, -y]`，此前是 `[x, z, y]`。）


## 5. 一岛一载 + 离开即释放

四个 GLB 每个 22~37 MiB、10.7 万~19.8 万三角面，一次全载会爆。做法：

1. **按岛懒加载**：进岛才 `GLTFLoader.load()` 当前岛，载入有进度条（字节级 `onProgress`）+ 3 次重试 + 失败重试按钮。
2. **离开即释放**：切岛前 `disposeIsland()` 遍历 `root.traverse` → `geometry.dispose()`、材质里所有 `isTexture` 的贴图 `dispose()`、材质 `dispose()`，再 `renderer.renderLists.dispose()`，最后清 `scene.children`（保留灯光 / 玩家）。
3. **可验证**：`window.__islands.state().gpu` 读的是 `renderer.info.memory`。

实测（`qa/shots/islands/_qa_report.json` 的 `memory` 字段）：

| 采样点 | geometries | textures |
|---|---|---|
| 首次进入 A 岛（基线） | 50 | 10 |
| A→B→C→D→A 环游一圈后回到 A | 50 | 10 |

增长 0%，且 geometries 始终是「一座岛的量」（四岛不释放会是 400+）。
最终口径用「**峰值基线 ×1.1 + 余量**」判定，不依赖单次资源版本（assembly 会重装/重导资产）。

## 6. 已知限制（都写在代码注释里，改起来是一行）

1. **压缩版 GLB 已默认启用**（assembly 出品，路径固定 `models/scenes/web/island_*.web.glb`，同名覆盖）。
   加载器策略：**读 GLB 头 → 看 `extensionsUsed`**：
   - 正常（不含 Draco）→ 直接载 web 版；
   - 含 `KHR_draco_mesh_compression` 且没有本地解码器 → 回退原版并 `console.info` 一行（**不算 error**）；
   - 404 / 探测失败 / 解析失败 → 同样回退原版。
   开关在 `adventure/islands.js` 的 `WEB_GLB = { enabled, needDraco, decoderPath }`；
   `?webglb=1` 可临时强制探测（自测回退分支用）。当前实测：四岛全部走 web 版，`extensionsUsed` 只有
   `KHR_materials_emissive_strength` / `KHR_materials_specular`，零解码器依赖；贴图是 `image/jpeg`（1024²，
   无 alpha —— 这几个岛都是不透明石/铜/木材质，够用）。

   > 曾经的风险：assembly 首版 web 版用了 Draco，而仓库无 `vendor/DRACOLoader.js` / `vendor/draco/`，
   > 按团队红线（不许指 CDN）无法解码；后改为「只转 JPEG、不压 Draco」，本条随之解除。

2. **D 岛 Boss 只是近似**：文档 §6.3 是 48s 三段 BPM 曲线（96→108→84→96）、判定 ±180/±80ms。`rhythm_stage` 单关 BPM 固定、`duration` 上限 45s，所以预览用 **96 BPM / 45s / passAcc 0.65** 近似，三段门（2-1-3）与"打完解锁结局"的叙事位保留。
   - 想完全对齐应该接 `adventure/boss_stage.js`；但它的塔身写死在主世界坐标（`TOWER_POS = [0, 14.5, -74.6]`）并自带 raw GLB，接到这四个岛上会多出一座浮空塔，故本预览未接。
3. **角色是简化胶囊体**，没有骨骼动画；移动只在半径 7m 内夹紧，没做逐件碰撞（可穿过书架/吧台，预览足够）。
4. **解密是「轻量机关」**，不是文档里的完整谱面：没有 NPC 对话、没有拾取物、没有存档（`scenes.state` 未接）。
5. **音效只用 WebAudio 合成节拍**（`rhythm_stage` 自带），没有引入音频资产。

## 7. 自测（怎么复现）

无头浏览器工具用项目自带的 `qa/cdp.mjs`（不引三方依赖）。脚本落在 `qa/shots/islands/_qa_islands.mjs`，
先起静态服务器（根目录），再：

```powershell
node qa/shots/islands/_qa_islands.mjs
```

它会做这些断言（当前结果见 `qa/shots/islands/_qa_report.json`）：

- **载入**：4 个 GLB 全部请求到且 status 全 200（按"不同文件名覆盖 4 个 + 全部 200"判定，不数字符串次数——传送会重复请求同一岛）；`extensionsUsed`、`meshes/tris`、实际用 web 还是原版都记在 `loads` 里。
- **传送**：`A→B→C→D→A` 真走 4 次（`warpTo('exit')` 把人挪到出口 + **真实按 `E`**）；额外测「连按 4 次 `E` 只触发一次」（`busy` 标志），防重复加载。
- **打歌**：每岛按 `E` 起局 → 断言 `bpm/duration` 与文档一致、`passAcc/approach` 已写入 `rhythm.cfg`、退出后写回默认；A 岛用真实 `A/S/D` 按键打谱面，断言 score / perfect+good / maxCombo 都涨；再**故意全 miss** 跑到结算，断言 `result.pass === false`、`counts.miss > 0`、出现「再试一次 / 离开」按钮，点重试断言 `attempts === 2`。
- **解密**：A/B 用「按页面时钟 sleep 到拍点前 N ms 再发键」打节拍锁（CDP 发键延迟抖动 150~680ms，必须用 `beat().nextBeatAt` 精确对拍 + 用 `lastHit.signedMs` 自适应提前量）；C/D 按 `2→1→3` 发数字键。
- **operations**：`W` 位移、滚轮改距离、拖拽改 yaw。
- **console**：`error` / 未捕获异常必须为 **0**（`warning` 允许，实测只有 WebGL driver 的 `GPU stall due to ReadPixels` 性能提示）。
- **文件编码**：4 个交付文件（html/css/js/README）首字节都**不能是 UTF-8 BOM**（BOM 浏览器会剥、功能无害，但会让严格解析器翻车、且只让一个文件带 BOM 属于不一致）。
- **截图**：4 次传送各一张 + 打歌得分 + 结算失败 + 每岛机关，全部落在 `qa/shots/islands/`。

### 最近一次实测结果（2026-11-18，assembly 最后两处改动 a3 v2 / d2 内移 0.3m 之后重跑，全绿）

| 项 | 结果 |
|---|---|
| 断言 | **56 pass / 0 fail** |
| console error / 未捕获异常 | **0**（warning 3 条，全是 WebGL driver 的 `GPU stall due to ReadPixels` 性能提示） |
| 网络 | 4 个岛 GLB 全部 200（10 次请求，覆盖 4 个文件名，因环游重复请求 A 岛）；无任何 4xx/5xx |
| 载入 | 全部走 `web` 版：A 8.45 MiB / 241ms，B 5.55 MiB / 141ms，C 5.85 MiB / 184ms，D 9.47 MiB / 309ms |
| 传送 | A→B→C→D→A 4 次全成功（1.57~1.94s/次，含淡入淡出与 GLB 载入）；连按 4 次 E 只触发 1 次 |
| 打歌 · 得分 | score 156、perfect 1 + good 1、maxCombo 2（真实按键；headless 帧率低，命中率低但分数确实在涨） |
| 打歌 · 失败路径 | 故意全 miss → `result.pass=false`、`miss 32`、出现 `#rh-retry` / `#rh-leave`，点重试后 `attempts=2` |
| 打歌 · 参数 | A 96/24s/passAcc .55/approach 2.6；B 128/36s/.60/2.2；C 108/30s/.55/2.4；D 96/45s/.65/1.8，退出后全部写回默认 |
| 解密 | A 节拍器 3 拍、B 四拍闸门、C/D 顺序门 2→1→3 全部解开 |
| dispose 内存 | 首次进 A：geometries 35 / textures 20；环游一圈回 A：**35 / 20**（峰值 36 / 20，增长 −3% / 0%） |

逐岛内存采样（证明不是「4 座岛都留着」）：

```
boot:A          35 geoms / 20 tex
after:A→B       32 / 12
after:B→C       36 / 16
after:C→D       32 / 12
after:D→A       35 / 20
after:cycle回A  35 / 20      ← 与首次进 A 完全一致
```


## 8. 文件清单

| 文件 | 说明 |
|---|---|
| `adventure/islands.html` | 入口页（含 `<base>`、HUD / 载入遮罩 / 提示 / 面板骨架） |
| `adventure/islands.css` | 本页独有骨架（HUD / 进度条 / 提示 / 解密面板 / 节拍环 / 载入遮罩 / 黑场），颜色字阶全用 `ui/tokens.css` |
| `adventure/islands.js` | three 场景、懒加载与释放、相机与移动、锚点绑点、机关状态机、rhythm_stage 接入、`window.__islands` 调试口 |
| `qa/shots/islands/_qa_islands.mjs` | 无头自测脚本（复制自本轮验收脚本，用于复现） |
| `qa/shots/islands/_qa_report.json` | 最近一次自测的结构化结果 |
| `qa/shots/islands/*.png` | 传送 / 打歌 / 机关截图 |
