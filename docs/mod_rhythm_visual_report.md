# R5 打歌视觉/时序 + R1 四岛连测 —— 真浏览器 CDP 实测报告

生成时间：2026-11-20
实测环境：Node v22.22.2、chrome-headless-shell-1243（qa/cdp.mjs 硬编码路径）、
静态服务 `python serve.py 8080`（**原定 8000 端口被系统保留，WinError 10013，改用 8080**）。

严格原则：本报告所有数字均来自实际脚本 stdout；跑不通的如实写卡点，不编造 PASS。
未修改任何游戏源码、未碰部署副本、未提交/推送/上传。

---

## 一、脚本与产物

| 项 | 路径 | 状态 |
|---|---|---|
| R5 视觉验证脚本（新建） | `qa/mod_rhythm/visual_cdp.mjs` | 可复跑，复用 `qa/cdp.mjs` 的 `launch()`（自带互斥锁，`close()` 自动释放） |
| R1 四岛连测脚本（修改） | `tools/_m2a_bcd_smoke.mjs` | 已改为状态等待 + 3 轮聚合，区分 flaky / 真失败 |
| R1 报告 JSON（脚本写出） | `tools/_m2a_bcd_smoke.json` | 最近一次运行结果 |
| R1 截图 | `tools/_m2a_bcd_smoke.png` | 失败态截图（冒险未起来） |
| 本报告 | `docs/mod_rhythm_visual_report.md` | 人工汇总 |

浏览器验证方式：`__bn.mode('2d')` 切到 Canvas2D（默认的 3D/WebGL 反馈不进 DOM，无法采样），
判定反馈画在 `canvas2d` 上，用 `getImageData` 逐像素读；指针输入用页内合成
`PointerEvent`（走游戏完整输入层，`clientX` 即真实横坐标），时机由页内 `setTimeout(1ms)`
轮询 `__bn.now()` 精确控制（headless 帧率仅 2~4fps，rAF 会整帧跳过判定窗口）。

---

## 二、R5 实测结果

### (a) 视觉命中区宽度 vs 判定窗口

**运行时常量（`window.__bn.snapshot()`，实测 stdout）**
- `judgeWindow = 135ms`（tutorial 档 × luxi 系数 0.9 = 150×0.9）
- `approachMod = 1.6`，`chartBpm = 100`，`noteCount = 12`，`renderMode = 2d`
- 判定带理论半高 `bandHalfPx = 135/1000 × 160 × 1.6 = 34.56px`，整高 `69.12px`（main.js:1459）
- 视觉命中胶囊：`laneRadius = 0.42`（占轨宽 42%）、`capsulePx = 18`（main.js JUDGE_FEEL）

**判定带像素实测（2D canvas，x=112 即 lane0 中心，逐行 getImageData）**
- 判定线叠色 `≈(48,57,133)`，位于 y=707~712（与 `hitY=709` 一致）
- 判定带蓝雾 `≈(22,25,56)`（背景 `(14,16,32)`），覆盖 y≈676~740，实测高度约 **64~70px**
- 结论：判定带视觉高度（≈69px）与判定窗口换算宽度（69.12px）**一致**，判定窗换算这条链无死区。

**x 分界扫描（每轨内相对 x，5 个档位 × 4 轨，判定是否得分）**

| relX（轨内相对位置） | lane0 | lane1 | lane2 | lane3 | 是否在视觉胶囊(0.29~0.71)内 |
|---|---|---|---|---|---|
| 0.05 | NO_FIRE | **Perfect** | NO_FIRE | NO_FIRE | 否（胶囊外） |
| 0.30 | **Perfect** | **Perfect** | **Perfect** | NO_FIRE | 边缘内 |
| 0.50 | **Perfect** | **Perfect** | NO_FIRE | NO_FIRE | 中心 |
| 0.70 | NO_FIRE | **Perfect** | **Perfect** | **Perfect** | 边缘内 |
| 0.95 | NO_FIRE | NO_FIRE | **Perfect** | **Perfect** | 否（胶囊外） |

- **实测结论**：relX=0.05 与 0.95（明确在 laneRadius=0.42 胶囊区之外）仍判出 Perfect。
  说明输入层未按视觉命中胶囊收窄横向命中区——`main.js:1087` 的 pointerdown 用
  `Math.floor((clientX-rect.left)/(rect.width/4))` **整轨整除**映射 lane，轨道内任意 x 都能命中。
  即「视觉命中区（中央 42%）≠ 实际输入命中区（整轨 100%）」。
- **flaky 说明**：部分格子为 NO_FIRE 是 headless 帧率过低导致轮询错过判定时刻
  （失败样本 `dtMs` 多在 200~500ms，远超 135ms 窗；成功样本 `dtMs` 在 -28~20ms）。
  这属环境 flaky，不是"该位置不能得分"。但"胶囊外也能得分"有 0.05/0.95 两档多处 Perfect 实证，结论成立。

### (b) 红光"亮到 Good/Perfect 才灭"的时点

**机制（源码取证）**
- `flashJudge(grade, lane)`（main.js:155-164）：Miss → `hitFlashColor = '#ef476f'`（红），
  `judgeFlashUntil = performance.now() + flashMs`（Miss=220ms）。
- 主循环（main.js:1297-1303）：`performance.now() >= judgeFlashUntil` 时硬清零 `hitFlash=0`；
  新判定 `flashJudge()` 立刻覆盖上一条颜色。
- 自动 Miss（main.js:1327）也调用 `flashJudge('Miss', n.lane)`，会点亮红闪。
- 结论（源码层）：**红光不是"一直亮到 Good/Perfect 才灭"，而是定时 220ms 自灭、且被后续判定立刻覆盖**。

**像素实测（2D canvas，1ms 采样，页内分析）**
- 基线 RGB `(26,30,70)`（判定带蓝雾）；捕获到红闪样本 `peakR=209`，
  颜色 `(209,78,140) ≈ #ef476f` 叠深蓝底，确认是 Miss 红闪。
- 一次干净探针中：Miss `hitAt=8079.8`，红闪出现在 `t≈8227`（Miss 后约 **147ms**，落在 220ms 窗口内）。
- 最终脚本中：Miss `hitAt=8432.6`，红闪样本 `t=8544.5`（Miss 后约 112ms）。
- **无法自动判定的部分**：headless 计时器被节流到约 **130ms/点**（7 秒仅采到 43~93 点），
  220ms 的红闪只能抓 1~3 个点，无法把"灭"的精确毫秒时点自动化测定。
  写为「**需人工目视/真机高帧率确认**」；已观察到的结论是：红光确实在 Miss 后出现，
  颜色正确，且源码证明其为定时自灭而非粘屏。
- 3D/WebGL 模式反馈不在 DOM，故用 2D 路径采样；两条路径共用同一 `flashJudge` 状态机。

### (c) 手机视口触控容差

**实测 stdout（最终脚本 `sections.c.result`）**

| 项 | 值 |
|---|---|
| desktop `judgeWindow` | 135ms |
| mobile `judgeWindow` | 145ms |
| delta | **10ms**（= `TOUCH_TOLERANCE_MS.good`，符合预期） |
| 手机视口 | 390×844，dpr=3，`document.body.dataset.deviceMode='mobile'` |
| tier / girl | tutorial / luxi |

- **PASS**：用 CDP `Emulation.setDeviceMetricsOverride` 设手机分辨率 + `deviceMode='mobile'`
  后，运行时判定窗从 135ms 增至 145ms，+10ms 容差在真实运行链路生效。
  Perfect 窗由 `judge.js` 的 `Good×0.5` 派生，自动获得 +5ms。

### R5 小结
- 通过：(a) 判定带视觉高度==判定窗换算宽度；(c) 手机容差 +10ms。
- 有实证但需人工目视收尾：(b) 红光出现时点与定时自灭机制（headless 采样率不足测"灭"的精确毫秒）。
- 观察到一个产品侧不一致：视觉命中胶囊 42% 轨宽，输入命中整轨 100%（a 的 x 扫描）。

---

## 三、R1 四岛运行时连测结果

**脚本行为**：A→B→C→D 整链跑 3 轮，固定 sleep 已全部改为基于状态的 `waitFor`
（`window.__adv` / `window.__islandsMain` / `window.__islands.state().island` /
`[data-island-dialogue]`），每岛超时 90s，进 A 用 QA 口 `__islandsMain.enter('a')` 绕过门控。

**实测 stdout（`tools/_m2a_bcd_smoke.json`）**
- 3 轮全部在启动前置失败：`__adv/__islandsMain 未就绪`（`okAdv=false, okMain=false, okBtn=false`）
- A/B/C/D 四岛 `perRound` 均为 `[false,false,false]`，`status = TRUE_FAILURE`
- `steps.exceptions = []`（错误走 console.warn，不是 exception）

**根因（已定位，非 flaky）**
- 浏览器控制台：`[探索] 启动失败： Unexpected token ')'`
- 直接 `import('./adventure/index.js')` 在浏览器中抛 `SyntaxError: Unexpected token ')'`；
  Node ESM 模式严格检查同样报错，位置 **`adventure/index.js:1329`**：
  ```js
  const k = rt.key || (rt.island ? String(rt.island).replace('island_', '').charAt(0)) : '';
  ```
  三元表达式括号错位：应为 `...charAt(0) : '')`，当前写成 `...charAt(0)) : ''`。
- 该语法错误导致整个冒险模块无法被解析，`window.__adv` / `window.__islandsMain` 根本不会创建，
  因此 A→B→C→D 全部不可达。
- **判定：真失败（TRUE_FAILURE），不是时序 flaky**——连续 3 轮同因红，且错误是确定性的解析错误。
- 按本任务约束**未修改该源码**；需由负责冒险模块的同事修正第 1329 行括号后复跑本脚本。

---

## 四、遗留问题与交接

1. **阻塞项（真失败）**：`adventure/index.js:1329` 语法错误，使冒险/四岛整体不可启动。
   修好后复跑 `node tools/_m2a_bcd_smoke.mjs http://127.0.0.1:8080/index.html` 即可验证 A→B→C→D。
2. R5 (b) 红光"灭"的精确毫秒时点受 headless 计时器节流所限无法自动测定，需人工目视或真机高帧率复核。
3. R5 (a) 视觉命中胶囊（42% 轨宽）与输入命中区（整轨）不一致，属产品侧设计问题，本任务只记录不改。
4. 端口说明：原定 8000 被系统保留（WinError 10013），实测服务与脚本均用 8080；复跑时保持一致即可。
5. 静态服务在全部验证完成后已停止（见交付消息确认），未留孤儿进程。

---

## 五、修复后复跑（发布门槛验证 · 2026-11-20）

**结论：PASS（3 轮全绿，无 flaky、无真失败、无 JS 报错）。** 本节数字全部来自本次实测 stdout（同时落盘 `tools/_m2a_bcd_smoke.json`、`tools/_m2a_bcd_stdout.txt`），未做任何推测或编造。

**复跑条件**
- 实测时间：2026-11-20 15:47–15:50（UTC+8；stdout 时间戳 `2026-11-20T07:49:59.472Z`）。
- 端口：`8080`（8000 被系统保留，沿用既有约定）；静态服务 `python serve.py 8080`，`GET /index.html` 返回 200。
- 命令：`node tools/_m2a_bcd_smoke.mjs http://127.0.0.1:8080/index.html`；耗时 4m08s。
- 前置源码确认：`adventure/index.js:1329` 现为 `const k = rt.key || (rt.island ? String(rt.island).replace('island_', '').charAt(0) : '');`，括号错位已消除（第三节记录的阻塞项已解除）。

**启动前置（每轮）**
- `steps.adventureApi = true`；三轮 `okAdv=true, okMain=true, okBtn=true`，`inA=true`。
- `window.__adv` / `window.__islandsMain` 均成功创建 —— 上轮的 `TRUE_FAILURE` 根因已消失。
- `enter('a')` 返回 `ok=true, key=a, meshes=22, triangles=234978, anchors=5, source=web, guideDismissed=true`。
- 门控仍不满足（`gate.near=false, dist=4.99, trust=0, items=0, eligible=false, reason=near`），按脚本设计用 QA 口 `enter('a')` 绕过后进入 A（门控非本次验证目标）。

**每岛实测（3 轮 × A/B/C/D，全部 pass=true）**

| 岛 | 对话文本（主题） | runtime.key / active / loading | trig started=true | 每轮 pass |
|---|---|---|---|---|
| A | 律析·失声图书馆 | a / true / false | 有 | true, true, true |
| B | 阿琉·街角舞台 | b / true / false | 有 | true, true, true |
| C | 聆月·回声酒馆 | c / true / false | 有 | true, true, true |
| D | 聆月·遗迹乐台 | d / true / false | 有 | true, true, true |

- 每岛 `live=true`、`dialogueVisible=true`、`runtime.progress=1`、`runtime.error=null`、`near=anc_<k>_arrive`；`visited` 逐岛累积至 `[a,b,c,d]`。
- 三段传送 `changed=true` 且每笔 `teleport.ok=true`：
  - 第 1 轮：a→b 1485ms，b→c 1044ms，c→d 800ms。
  - 第 2 轮：a→b 1386ms，b→c 1048ms，c→d 930ms。
  - 第 3 轮：a→b 1281ms，b→c 1483ms，c→d 1287ms。
  - `transitions` 三轮均为 `from=expect=to`（a→b→c→d），无跳岛/回退。

**聚合判定**
- `islands.a/b/c/d.perRound` 均为 `[true,true,true]`，`status=PASS`。
- `flaky=[]`，`trueFailures=[]` —— 无 flaky，无真失败，未触发"连续 3 次红才算真失败"的判定。

**JS 报错**
- `steps.exceptions=[]`（无 exception / console.error）。
- `steps.adventureStartupLogs=[]`（无 `[探索] 启动失败`）。
- 上轮的 `SyntaxError: Unexpected token ')'` 未再出现。

**环境清理**
- 静态服务已停止；`qa/.cdp.lock` 与 `qa/.qa_slot.json` 均已释放/不存在；无 `chrome-headless-shell` 孤儿进程。

**遗留问题**
- 无阻塞项。第三节第 1 项的 `adventure/index.js:1329` 语法阻塞已解除并验证通过。
- 门控（靠近 NPC + 信任度/道具）本就不是本验证目标，仍按 QA 口绕过，未触碰任何游戏源码。
- 第四节第 2/3/4 项（红光精确毫秒、命中区设计不一致、端口约定）保持不变。
