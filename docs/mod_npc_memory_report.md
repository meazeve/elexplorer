# task-19 · NPC 动态记忆回答重构 · 设计报告

> 作者：art2d · 2026-11-19
> 写作用域：`adventure/dialogue.js`、`adventure/dialogue_memory.js`、`adventure/npc_behavior.js`、`adventure/npc_states.js`、`adventure/lore.js`、`docs/mod_npc_memory_report.md`
> 本文是**设计先行**：先审计"固定回答路径"（带行号证据），再给出动态记忆驱动的目标架构、实现计划与验收口径。后续实现按 §6 分阶段落地。

---

## 0. 结论摘要（先看这段）

| 问题 | 现状 | 本设计怎么改 |
|---|---|---|
| **固定回答表** | `MAINLINE_ANCHORS`(:363, 10 条) / `SIDE_HINTS`(:376, 3×3) —— 但**只有死代码在引用**（见 §1.1），实际**已不生效** | 直接删除（零风险），不再保留"按 seed 取定文"的任何路径 |
| **按 1/2/3 返回固定字符串** | AI 面板三槽：槽 1/2 → `choices[].next` → **剧本定文**（:897 `slotsOf`、:989 `chooseNormal`）；槽 3 打字 → AI | 槽 1/2 改为**意图/情绪标签**，附 `intent` 元数据后**同样走动态生成**；剧本定文只保留在"剧情硬节点"（见 §3.3 的边界） |
| **真正的定文来源** | `localReply()`(:469) —— **4 处调用**（:229、:1132、:1234、:1284），内含 ~15 条"关键词→定文"分支 | 换成**组合式生成器** `composeLocalReply(frame)`：由记忆+状态+意图槽位组合，**同一输入不再得到同一句话** |
| **定文泄漏进 AI 上下文** | `buildMessages`(:229) 把 `localReply()` 的定文当作"已知线索"塞进 prompt | 改为注入**结构化线索对象**（来源/地点/状态），不再注入成句定文 |
| **记忆只有"3 轮原话"** | `memoryDigest()`(:185, dialogue_memory.js) 只拼最近 3 轮 `玩家：X → 她：Y` | 扩为**四层记忆**：长期事件 / 近期回合 / 关系与情绪状态 / 本轮意图（§2.1） |
| **MCP 路径还有一套活定文** | `mcp/npc_core.mjs` 是刻意移植的平行实现，`localReply` = `ackOf+anchorOf+sideOf` 三表拼接（`:366`），**不在 task-19 写作用域** | ⚠ **需 Lead 决策**：建议把生成核心抽成无 DOM 依赖的共享模块，两侧共用（§1.6 方案 A） |

一句话：**把"回答"从"查表得句子"改成"由记忆与状态组合生成"，并且让玩家的 1/2/3 只表达意图、不直接决定答案文本。**

---

## 1. 固定回答路径审计（逐条列证据）

### 1.1 死代码区：`MAINLINE_ANCHORS` / `SIDE_HINTS` / `anchorOf` / `sideOf` / `ackOf`

**证据（引用计数，`adventure/dialogue.js`）**：

| 标识符 | 出现次数 | 行号 | 判定 |
|---|---|---|---|
| `MAINLINE_ANCHORS` | 3 | 167(注释)、363(定义)、409(`anchorOf` 内) | 只被死函数引用 |
| `SIDE_HINTS` | 4 | 167(注释)、376(定义)、410×2(`sidePoolOf` 内) | 同上 |
| `anchorOf` | **1** | 409（**仅定义，无调用**） | **死代码** |
| `sideOf` | **1** | 411（**仅定义，无调用**） | **死代码** |
| `sidePoolOf` | 1 | 410（仅被 `sideOf` 引用） | 连带死代码 |
| `ackOf` | **1** | 412（**仅定义，无调用**） | **死代码** |
| `pickBy` | 4 | 404(定义)、406、409、411 | 只服务上面三个死函数 |

```js
// dialogue.js:404-416  ← 全部为"按 seed 取定文"的机制，现已无活引用
function pickBy(arr, seed) {
  if (!arr || !arr.length) return '';
  const i = Math.abs(Math.floor(Number(seed) || 0)) % arr.length;
  return arr[i];
}
function anchorOf(seed) { return pickBy(MAINLINE_ANCHORS, seed); }          // 死
function sidePoolOf(npc) { return SIDE_HINTS[npc] || SIDE_HINTS.lingyue; }  // 死
function sideOf(npc, seed) { return pickBy(sidePoolOf(npc), seed); }        // 死
function ackOf(npc) {                                                       // 死
  if (npc === 'luxi') return '哼，问这个做什么。';
  if (npc === 'aliu') return '哦哦这个我知道！';
  return '……嗯，我听见了。';
}
```

**结论**：这 5 个函数 + 2 张表在 `adventure/dialogue.js` 里是历史遗留（早前"本地兜底 + 后置补齐"设计的一部分），**当前无任何调用点**，删除**零行为风险**。任务里"删除固定回答表"这一项，在浏览器侧实际是**清理死代码**。

> ⚠️ **重要限定**：这只是**本文件内**的死代码。同一套表在 `mcp/npc_core.mjs` 里**是活的**（`:294/:306` 定义、`:330-332` 用于 `localReply`、被 `npcAsk` 调用）——见 **§1.6**，那一节决定了任务是否真正完成。
>
> ⚠️ 另注：`adventure/footprints.js:134` 也有个同名 `sideOf`（`const sideOf = new Int8Array(poolSize)`，表示脚印左右侧），与本节无关，**不要误删**。

> ⚠ 但要注意：`MAINLINE_RX`(:396) / `SIDE_RX`(:398) **仍然活着**（被 `mainlineHit`/`sideHit` 用于观测，见 §1.4），**不能一起删**。

### 1.2 真正活着的定文：`localReply()`（:469-499）

**调用点（4 处，全部生效）**：

| 行号 | 用途 | 影响 |
|---|---|---|
| `:229` | `buildMessages()` 里 `const hint = localReply(npc, line)` | **定文泄漏进 AI prompt**（作为"已知线索"原文注入） |
| `:1284` | 打字提交瞬间 `const preLocal = localReply(npc, text)` | 同步兜底文本（QA 要求 `aiReply` 立刻非空） |
| `:1132` | 草稿 `applyDraft` 兜底 `if (!t.text) t.text = localReply(...)` | 草稿文本 |
| `:1234` | 降级 `markDegraded` 兜底 | 正式降级文本 |

**代码形态**：一整条"关键词 → 定文"链（约 15 个分支）：

```js
// dialogue.js:469-499（节选）
function localReply(npc, userText = '') {
  const line = String(userText || '').trim();
  const term = termOf(npc, CHAR_CARDS[npc]);
  const asking = /[？?]|哪|怎么|如何|什么|为何|.../.test(line);
  let answer = '';
  if (asking) {
    if (/西翼|挂坠|三瓣/.test(line)) answer = '西翼的挂坠只剩一瓣，先去找另外两瓣的下落。';
    else if (/东翼|谱页|乐谱/.test(line)) answer = '东翼的谱页缺了几小节，留意岛上别处响起的那几拍。';
    else if (/终端塔|终塔|门锁|三音符|开门/.test(line)) answer = '终端塔的门要三音符才开，先读石碑，把每声的顺序记下来。';
    // ... 共 8 条地点分支 + 7 条情绪/寒暄分支
  }
  if (!answer) {
    const topic = line.replace(/[「」“”\n\r]/g, '').slice(0, 28);
    answer = '你提到「' + topic + '」，我还想听得更明白，你最在意的是哪一点？';
  }
  const v = validateReply(term + '，' + answer, npc);
  return { text: v.text, meta: v.meta };
}
```

**问题定性（这是任务要解决的核心）**：

1. **同输入同输出**：同一句话永远得到同一句回答（除了末尾 topic 回显），三岛都是一套模板；
2. **与记忆无关**：`localReply` 签名里**没有记忆参数**，无法体现"上次聊到哪"；
3. **与关系/情绪无关**：不读 `trust/favor/combo`、不读 `emotion.js` 的情绪值；
4. **与身份只有半层关系**：只用了 `term`（称呼），没有用 `CHAR_CARDS[npc].voice/card`（声口/人设）；
5. **定文污染 AI**：`:229` 把它当"已知线索"喂给大模型 → 大模型的回答容易被这句定文带偏（这也是"AI 回答听起来像模板"的一个隐藏原因）。

> 注：`:491-495` 的 topic 回显分支是**已经做过的一次改进**（`// 离线时不编造答案`），但它只覆盖"未命中任何关键词"的情况，命中关键词仍走定文。

### 1.3 按 1/2/3 返回固定字符串的路径

**三槽构造**（`:897-912`）：

```js
function slotsOf(line) {
  const raw = (line.choices || []).slice();
  const slots = [];
  for (let i = 0; i < 2; i++) {
    slots.push(raw[i] ? { ...raw[i], __free: false }
      : { text: '（ continue · 继续听她说 ）', next: lineIdx + 1, __free: false, __filler: true });
  }
  const third = raw[2];
  slots.push({
    text: third ? third.text : '……（输入你想说的话）',
    next: third ? third.next : undefined,
    flag: third && third.flag,
    __free: true,
  });
  return slots.slice(0, 3);
}
```

**提交**（`:964-997`）：

```js
function commitChoice(idx) {
  const ch = slots[idx];
  if (ch.__free) { inputMode = true; ... return; }   // 槽3：打字 → 走 AI
  chooseNormal(ch);                                   // 槽1/2：直接跳剧本行
}
function chooseNormal(ch) {
  if (ch.flag) { flags[ch.flag] = true; saveFlags(flags); onFlag && onFlag(ch.flag, script.npc); }
  if (ch.effect) applyEffect(ch.effect, ...);
  advanceTo(ch.next);                                 // ← 跳到 lines[ch.next]，读定文
}
```

**问题定性**：

- 槽 1/2 是"**玩家的选择直接等于答案选择**"：选了就展示 `lines[next].text`（写死的剧本台词），玩家的输入不参与生成；
- 三槽里**只有第三个有打字输入**（`adv-guide` 也是这么教的：「选 3 → 第一句话可自定义」）；
- 任务要求"玩家选择只作为意图/情绪输入，不直接决定答案文本"——对应改造点就是**槽 1/2 也要带意图去生成**（§3.3）。

### 1.4 后置校验的词表耦合（保留但降级）

```js
// :457-466 validateReply：只截句数 + 记录命中，不再补齐（已改造过一轮）
function validateReply(text, npc, seed = 0) {
  const out = capToSentences(src, MAX_SENTENCES);
  return { text: out.slice(0, 260), meta: { mainline: mainlineHit(out), side: sideHit(out), fixed } };
}
```

- `mainlineHit`/`sideHit` 依赖 `MAINLINE_RX`/`SIDE_RX` 两张**正则词表**；
- 目前它们**只写 meta、不影响放行**（`fixed` 恒为 false），所以保留成本低；
- 但 `meta.mainline/side` 被 QA 与 `logAi` 消费，**不能删**，只能改为"从结构化线索推导"（§3.4）。

### 1.5 记忆层的现状（`dialogue_memory.js`）

| 项 | 现状 | 局限 |
|---|---|---|
| 存储 | `save.js` 的 `dialogue.memory`（权威）+ 旧键 `bn_adv_dlg_memory`（双写、永不删） | ✅ 设计良好，**不动** |
| turn 结构 | `{at,user,reply,source,mainline,side,degraded}` | 只有"原话 + 回答 + 三个布尔"，**无意图、无情绪、无涉及实体** |
| 摘要 | `memoryDigest()` 拼最近 3 轮："1. 玩家：X → 她：Y（已拉回主线）" | 只给"说过什么"，**不给"关系如何、她当时什么心情、聊过哪些话题"** |
| 上限 | `MAX_TURNS=6` 存、`PROMPT_TURNS=3` 进 prompt | 轮数够用，**维度不够** |

---

### 1.6 ⚠ 重大发现：固定回答表在 `mcp/npc_core.mjs` 里**还有一套活的**

这是审计中最重要的发现，**决定了任务的完整性**——请 Lead 先看这一节。

### 事实

`mcp/npc_core.mjs`（30,520 B / 704 行）是从 `dialogue.js` **刻意移植的平行实现**。它自己的头注释写得很清楚：

> 「角色卡 / prompt / 后置校验：**从 adventure/dialogue.js 的 buildMessages / validateReply 移植**；不行部分是模块私有。因为 createDialogue 要吃 DOM，无法直接 import，所以移植只搬"逻辑"」

它 `import` 的是 `../story_bible.js`（共享人设），**不 import `adventure/dialogue.js`**，因此**两边各有自己的一份定文表**：

| 标识符 | `mcp/npc_core.mjs` 行号 | 状态 |
|---|---|---|
| `MAINLINE_ANCHORS` | 294（定义）、330（用于 `anchorOf`） | **活** |
| `SIDE_HINTS` | 306（定义）、331（用于 `sideOf`） | **活** |
| `MAINLINE_RX` / `SIDE_RX` | 323 / 324 | 活 |
| `anchorOf` / `sideOf` / `ackOf` / `pickBy` | 330 / 331 / 332 / 329 | **活**（被 `localReply` 调用） |
| `localReply` | **366** | **活**（导出，被 `npcAsk`/`npcGroundedReply` 使用，见 :624/:629、:665/:670） |

而它的 `localReply` 是**最纯粹的定文形态**——三张表字面拼接：

```js
// mcp/npc_core.mjs:366-370
export function localReply(npc, seed = 0) {
  const text = ackOf(npc) + anchorOf(seed) + sideOf(npc, seed);   // ← 定文表 × 3 拼接
  const v = validateReply(text, npc, seed);
  return { text: v.text, meta: { mainline: v.meta.mainline, side: v.meta.side, fixed: { mainline: false, side: ... } } };
}
```

注意它是 `seed` 驱动（`seedFrom()` 把输入串哈希成种子再取模），所以**同一句话永远得到同一句回答**——正是任务要求消除的行为。

### 影响判定

| 项 | 结论 |
|---|---|
| 游戏内路径（`adventure/dialogue.js`） | 改完后是动态的 |
| **MCP 路径（`mcp/npc_core.mjs`）** | **保持定文** —— `npcAsk` / `npcGroundedReply` 仍会返回"三表拼接"的回答 |
| 后果 | 若外部（QA / 评测 / 对外 MCP 工具）走 MCP，会看到"NPC 还是会说模板话"，**任务等于只做了一半** |

### 建议（需 Lead 决策，因为 `mcp/npc_core.mjs` **不在 task-19 的写作用域**）

**方案 A（推荐）**：把 `mcp/npc_core.mjs` 纳入写作用域，与 `dialogue.js` **共用同一个生成核心**。
做法：把 `buildContextFrame` + `composeLocalReply` 放到一个**无 DOM 依赖**的共享模块（如 `adventure/npc_reply_core.js`），两侧都 import：
- `adventure/dialogue.js`（浏览器，有 DOM）→ import 共享核心；
- `mcp/npc_core.mjs`（Node，无 DOM）→ import 同一份核心，删掉它私有的三张表。
这样**定文表全仓只剩零处**，且天然避免"两边逻辑漂移"（这正是它当初手工移植的隐患）。

**方案 B**：只改 `dialogue.js`，`mcp/npc_core.mjs` 记为"已知不一致"，留到后续任务。
风险：任务验收若包含 MCP 路径，会被判"未完成"。

**方案 C**：`mcp/npc_core.mjs` 直接 `import` 浏览器版（`adventure/dialogue.js` 顶层若有 DOM 引用会崩）——**不可行**，因为它明确写了"createDialogue 要吃 DOM，无法直接 import"。

> 我倾向 **方案 A**：它同时解决"定文残留"和"两份实现漂移"两个问题，且共享核心是纯函数，天然可被两侧复用。**但这需要你扩写作用域**（现在 `mcp/` 不在列），所以先报你决策，我不擅自改。

---

## 2. 目标架构：动态记忆驱动

### 2.1 四层记忆模型（核心）

```
┌─ L1 长期事件记忆 (Chronicle)  —— 不随轮次衰减
│    来源：lore.js 的 CHRONICLE/STELE/TERMS、存档 flags（场景/任务进度）、
│          parkour.clues（石碑线索）、inventory.counts（碎片/谱页/挂坠）
│    用途：让她的回答带上"这个世界现在发生了什么"
│
├─ L2 近期回合记忆 (Episodes) —— 最近 N 轮，带结构化标签
│    在现有 turn 上**新增字段**（不改存储键）：
│      intent:'ask'|'share'|'joke'|'comfort'|'probe_past'|'refuse'|'silent'
│      emotion:'calm'|'tired'|'afraid'|'happy'|'sad'
│      entities:['西翼','挂坠']      // 从玩家话里抽的实体（复用 lore TERMS + 岛名表）
│      topicId:'topic.west_pendant'   // 归一化话题，用于"是否聊过"
│    用途：避免重复、承接上一轮、判断"这个话题她上次没说完"
│
├─ L3 关系与情绪状态 (State) —— 实时读，不存
│    loadStats() → {trust, favor, combo}；toneLine() → 关系描述句
│    emotion.js → getGirlEmotion(npc)（EMOTION_KEYS）/ getResonance()
│    用途：决定"她现在愿意说多少、用什么语气"
│
└─ L4 本轮意图 (Intent) —— 一次请求一算
│    来源：玩家打字内容 + （新）槽 1/2 的意图标签
│    用途：决定"这一轮回答要满足什么"，而不是"回答哪句话"
```

**关键点**：L1-L3 是**每次请求重新读的活数据**，L4 是当次输入。回答由这四层**组合**生成，因此"同一句话在不同进度/关系/心情下会有不同回答"。

### 2.2 `ContextFrame`（统一上下文结构）

新增一个纯函数 `buildContextFrame(npc, input, opts)`（放在 `dialogue_memory.js`，因为它是纯数据组装），返回：

```js
{
  npc, name, term,
  voice: CHAR_CARDS[npc].voice,           // 声口约束（身份）
  card: CHAR_CARDS[npc].card,             // 人设（身份）
  relation: { trust, favor, combo, tone: toneLine(...), stage: '初识'|'熟悉'|'托付' },
  emotion: { keys: {...}, dominant: 'calm', resonance: 0.4, gates: [...] },
  chronicle: [ {id:'stele.west', text:'...', seen:true}, ... ],  // L1，带 seen 标记
  episodes: [ {user, reply, intent, emotion, entities, topicId, at}, ... ],  // L2 最近 3 轮
  topicsSeen: ['topic.west_pendant', ...],   // 用于"这个话题聊过了"
  intent: { kind:'ask', entities:['挂坠'], emotion:'calm', from:'slot2' },  // L4
  env: { island:'west', stage:'浮空岛探索', flags:['...'] },
}
```

**约束**：
- 纯函数、**不读 DOM、不写存储**（便于 QA 单测）；
- 所有字段**必须可序列化**（便于 `logAi` 记录 + 复现）；
- 任一来源缺失时给**安全默认值**（离线/隐私模式下也要能跑）。

### 2.3 prompt 改造（`buildMessages`）

| 现在 | 改成 |
|---|---|
| `roleText` 只有 name+card+voice+term | 保留，**再加** `relation.stage` 与 `emotion.dominant`（"她此刻的心情"） |
| `digest` = 3 轮原话拼接 | `episodes` 结构化注入：每轮带 `intent/emotion/entities`，并标注"这轮她没说完" |
| `hint = localReply(...)` → 把**定文**当"已知线索"注入 | **删除**。改为注入 `chronicle` 里与本轮 `intent.entities` **相关**的**结构化线索**（只给事实，不给成句），并明确"按问题自然解释，不要照抄" |
| `当前：浮空岛探索` | `env` 全量（岛名/阶段/关键 flags） |
| 无"别重复"约束 | 新增：本轮**避开** `topicsSeen` 已充分讨论的话题，或明确"换个角度" |

> 硬约束全部保留：`MAX_SENTENCES=3`、称呼强制、开头多样、`SPOILER_GUARD`、禁第四面墙、`{"reply":...}` JSON 输出。

### 2.4 槽 1/2 改为意图输入（`slotsOf`/`commitChoice`）

**新增字段**（剧本数据里**可选**，不写也不崩）：

```js
{
  text: '我来找谱。',          // 玩家看到的话（仍是人类可读的一句）
  intent: 'probe_past',        // ← 新增：意图标签
  emotion: 'calm',             // ← 新增：情绪色彩
  next: 3,                     // 保留：剧情硬节点仍然跳转
  mode: 'scripted' | 'dynamic' // ← 新增：默认 scripted（不破坏 11 篇剧本）
}
```

**分发逻辑**：

- `mode === 'scripted'`（默认）→ 现有行为不变（跳 `next` 读剧本定文）。**11 篇剧本全部走这条，零回归。**
- `mode === 'dynamic'` → 不跳转，把 `{intent, emotion, text}` 作为 L4 传给 `requestAiReply`，**回答由生成器产出**；
- 槽 3 打字 → `intent` 从玩家文本推断（`classifyIntent`），走生成。

这样"按 1/2/3 返回固定字符串"的旧路径对**动态模式**失效，而**剧情脚本**（真正需要确定台词的地方，如结局、关键抉择）**保留**——这是刻意划的边界，见 §3.3。

### 2.5 离线回退：组合式生成器（替代定文表）

`composeLocalReply(frame)` —— **不是查表，而是"槽位组合"**：

```
句式骨架（按 intent 选骨架族，骨架内部有 3-4 变体）
  × 实体填充（intent.entities / chronicle 相关项）
  × 关系措辞（relation.stage 决定称呼亲密度与冗余度）
  × 情绪修饰（emotion.dominant 决定语气词与句长）
  × 记忆承接（有 episodes 则加"接着上次/你刚才说"的引导；无则用初见措辞）
  × 去重（与最近 2 轮的 reply 做相似度检查，撞了就换变体）
```

**保证"每次不同"的三道机制**：
1. **变体池**：每个槽位 ≥3 变体（不是定文，是片段）；
2. **状态参与选择**：`hash(npc + intent + emotion + trust 档 + episodes 摘要)` 作为变体选择的种子 → 状态变了回答就变；
3. **去重回退**：若生成的句子与最近 2 轮相似度 > 阈值，换下一个变体（最多 3 次，仍撞则加"承接"前缀）。

> 这满足任务要求"回退也需基于记忆和上下文变化"：种子含 `episodes`/`relation`/`emotion`，所以**离线同一句话在不同进度下回答不同**。

---

## 3. 与既有约束的兼容（不能破坏的东西）

### 3.1 QA 与外部契约（必须保持）

| 契约 | 现状 | 本设计 |
|---|---|---|
| `state().dialogue.aiReply` 提交后**同步非空** | `:1284` 同步 `preLocal` | 保留：`composeLocalReply` 也是同步纯函数 |
| `meta.mainline` / `meta.side` 存在且为 bool | `validateReply` | 保留，改为由 `frame.intent/chronicle` 推导（§3.4） |
| `degraded` 时序：`draftMs` 出草稿、`degradeMs` 正式降级、AI 到达替换 | `:1304-1306` | **完全不动** |
| `memoryStats().key === 'bn_adv_dlg_memory'` | `dialogue_memory.js:209` | **不动**（只加字段） |
| save 键 `dialogue.memory` / 旧键双写 | `:55`、`:149` | **不动** |
| `MAX_SENTENCES=3` 硬截断 | `:428` | **不动** |
| `registerScripts` / `externalScripts` | `:1551` | **不动** |

### 3.2 声口与安全约束（全部保留）

称呼强制、开头多样、口癖克制、`SPOILER_GUARD`、禁第四面墙/工程词、"被问是不是 AI 要岔开"——这些都在 `buildMessages` 的 sys 里，本设计**只增不减**。

### 3.3 边界：什么时候仍然允许"固定台词"

**必须保留 scripted 的三类**（否则会破坏叙事与 QA）：

1. **主线/结局硬节点**：`act3_final_choice`、各岛 `*_arrive_intro`、结局分支 —— 这些是"必须一字不差"的剧情；
2. **flag 副作用**：选择需要写 flag（`scene_c_bar_talked` 等）时，`next` 跳转是副作用载体；
3. **11 篇手写剧本**：`island_scripts.js` 全部 `mode` 缺省 = `scripted`。

**判定规则**：只有**明确标注 `mode:'dynamic'`** 的选项才走生成。默认不动 = 零回归。

### 3.4 `meta.mainline/side` 的新推导方式

```
mainline = frame.intent.kind === 'ask' && 命中 chronicle 条目（有对应线索可给）
side     = 回答里出现了 frame.chronicle 之外的地点/人物专名（= 给了额外线索）
```

保留旧正则作为**兜底**（`mainlineHit/sideHit` 继续存在），两者取或。这样词表不再是唯一判据，但也不会因词表缺失而误报。

---

## 4. 数据流对比（改造前 vs 改造后）

**改造前**
```
玩家打字 ──► requestAiReply ──► buildMessages(roleText, digest, localReply定文, stage) ──► LLM
                  │                      ▲
                  └─ 同步兜底：localReply(关键词→定文)          └─ 定文污染上下文

玩家点 1/2 ──► chooseNormal ──► advanceTo(next) ──► 显示 lines[next].text（定文，无生成）
```

**改造后**
```
玩家打字 ──► classifyIntent + 抽实体 ──┐
玩家点 1/2(dynamic) ──► intent/emotion ─┤
                                       ▼
                              buildContextFrame(npc, input)
                              ├ L1 chronicle（活数据：flags/clues/inventory/lore）
                              ├ L2 episodes（最近3轮，带 intent/emotion/entities）
                              ├ L3 relation+emotion（loadStats/emotion.js）
                              └ L4 intent（本轮）
                                       │
                     ┌─────────────────┴─────────────────┐
                     ▼                                   ▼
            buildMessages(frame)                composeLocalReply(frame)
            （结构化线索，无定文）               （骨架×变体×状态种子×去重）
                     │                                   │
                     ▼                                   ▼
                   LLM ────► 到达则替换 ────► 兜底/降级文本也随状态变化
```

---

## 5. 实施计划（分阶段，每阶段可独立验收）

| 阶段 | 内容 | 文件 | 风险 | 可回滚 |
|---|---|---|---|---|
| **P1** | 删除死代码：`MAINLINE_ANCHORS`/`SIDE_HINTS`/`anchorOf`/`sideOf`/`sidePoolOf`/`ackOf`/`pickBy` | `dialogue.js` | **零**（无调用点，已核 §1.1） | 纯删除 |
| **P2** | `dialogue_memory.js`：turn 增字段（`intent/emotion/entities/topicId`）+ `buildContextFrame()` + `classifyIntent()` | `dialogue_memory.js` | 低（只加字段，旧 turn 缺字段给默认值） | 加 `normalizeTurn` 默认值即可兼容旧档 |
| **P3** | `composeLocalReply(frame)` 替换 `localReply`（保留旧函数名为薄壳，内部转调，便于对比/回退） | `dialogue.js` | 中（QA 依赖 `aiReply` 非空与句数） | 保留开关 `USE_DYNAMIC_LOCAL` |
| **P4** | `buildMessages` 改用 `frame`：删定文注入、加结构化线索、加"别重复"约束 | `dialogue.js` | 中（prompt 改动会影响 LLM 输出风格） | 开关 `PROMPT_V2` |
| **P5** | 槽 1/2 `mode:'dynamic'` 支持（`slotsOf`/`commitChoice`/`submitFreeInput`） | `dialogue.js` | 低（默认 scripted，不标注就等于没改） | 数据驱动，删标注即回退 |
| **P6** | `meta.mainline/side` 双判据（frame 推导 ∨ 旧正则） | `dialogue.js` | 低 | 取或，不会更差 |
| **P7**（待批准） | 抽 `adventure/npc_reply_core.js`：`buildContextFrame` + `composeLocalReply` + `classifyIntent`（**纯函数、零 DOM**）；`dialogue.js` 与 `mcp/npc_core.mjs` 双侧 import，删掉两侧定文表 | 新文件 + `dialogue.js` + **`mcp/npc_core.mjs`（需扩作用域）** | 中（MCP 侧要回归） | 保留旧 `localReply` 薄壳 |

**开关策略**：P3/P4 各留一个模块级常量开关（默认 `true`），出问题一行改回 `false` 即恢复旧行为——**这是任务要求"兼容离线回退"的工程保障**。

---

## 6. 验收口径

### 6.1 必过断言（不破坏既有 QA）

- [ ] 提交后 `state().dialogue.aiReply.text` **同步非空**（不依赖定时器）
- [ ] 所有回答 `≤3` 个句号级停顿（`capToSentences` 仍生效）
- [ ] `meta.{mainline,side,degraded}` 字段类型与存在性不变
- [ ] `degraded` 时序不变（`draftMs` 草稿 / `degradeMs` 降级 / AI 到达替换）
- [ ] `memoryStats().key === 'bn_adv_dlg_memory'`、`saveKey === 'dialogue.memory'`
- [ ] 11 篇 `island_scripts.js` 剧本**全部仍能跑**（默认 scripted）
- [ ] 旧存档（turn 无新字段）读入不报错、不丢记忆

### 6.2 动态性断言（本任务的核心指标）

| 断言 | 判定方法 |
|---|---|
| **同输入不同状态 → 不同回答** | 固定一句话，分别以 `trust=0` 与 `trust=60` 调用 `composeLocalReply`，文本必须不同 |
| **同输入同状态但记忆不同 → 不同回答** | 同句、同状态，`episodes` 为空 vs 有 3 轮，文本必须不同 |
| **连续同一句话不重复** | 连投同一句 5 次，相邻回答相似度 < 阈值（去重机制生效） |
| **槽 1/2 不再直接决定文本** | `mode:'dynamic'` 的选项点选后，走 `requestAiReply`（有 `logAi` 记录），且屏幕上不是剧本行文本 |
| **定文不再进 prompt** | `buildMessages` 输出里**不含** `localReply` 的成句定文（可单测 sys+user 字符串） |
| **离线也随记忆变化** | 断网跑：同句在不同 `episodes` 下回答不同 |

### 6.3 每个断言都要有"能检出错误"的方向

沿用 Phase 6 的教训：**每条断言都要有反向用例**（故意构造"同输入同输出"的实现，断言必须红），否则"通过"没有意义。

---

## 7. 风险与回滚

| 风险 | 影响 | 缓解 |
|---|---|---|
| prompt 改动导致 LLM 输出变长/跑题 | 中 | `capToSentences` 硬截断兜底；P4 用开关；保留旧 prompt 分支可 A/B |
| `composeLocalReply` 组合出不通顺的句子 | 中 | 变体池先小规模（每槽 3 个）；加"最低可读性"人工抽查；保留旧 `localReply` 薄壳可切回 |
| 新增 turn 字段撑大存档 | 低 | 字段极短（枚举 + 最多 3 个实体），且 `MAX_TURNS=6` 截断 |
| `mode:'dynamic'` 被误标到主线选项 → 剧情错乱 | 中 | **默认 scripted**；只允许在"闲聊/支线"选项上标注；QA 断言主线选项全部 scripted |
| 情绪/关系数据缺失（隐私模式） | 低 | `buildContextFrame` 全字段给默认值，缺失即走"初识/平静"分支 |

**回滚路径**：P1 纯删除（git 可还原）；P2 只加字段（旧档兼容）；P3/P4 有开关；P5 是数据驱动（删标注即回退）。

---

## 8. 附：本次审计的行号索引（便于实现时对照）

| 位置 | 内容 |
|---|---|
| `dialogue.js:167` | 注释提到"MAINLINE_ANCHORS（10 条）/ SIDE_HINTS（三岛线索池）"（描述已过期） |
| `dialogue.js:363-374` | `MAINLINE_ANCHORS` 10 条定文 |
| `dialogue.js:376-392` | `SIDE_HINTS` 3 角色 × 3 条 |
| `dialogue.js:396-402` | `MAINLINE_RX` / `SIDE_RX`（**仍活，保留**） |
| `dialogue.js:404-416` | `pickBy`/`anchorOf`/`sidePoolOf`/`sideOf`/`ackOf`（**死代码，删**） |
| `dialogue.js:428-451` | `MAX_SENTENCES` + `capToSentences`（**保留**） |
| `dialogue.js:457-466` | `validateReply`（保留，meta 推导方式改造） |
| `dialogue.js:469-499` | `localReply` 定文链（**替换**为 `composeLocalReply`） |
| `dialogue.js:187-237` | `buildMessages`（改造：删定文注入、加 frame） |
| `dialogue.js:229` | `const hint = localReply(npc, line)` ← 定文泄漏点 |
| `dialogue.js:897-912` | `slotsOf`（加 `mode`/`intent` 支持） |
| `dialogue.js:964-997` | `commitChoice`/`chooseNormal`（dynamic 分支） |
| `dialogue.js:1284` | 同步兜底 `preLocal`（改为 `composeLocalReply`） |
| `dialogue.js:1296-1314` | `memoryDigest` → `requestAiReply`（改为传 `frame`） |
| `dialogue_memory.js:13-21` | turn 结构定义（扩字段） |
| `dialogue_memory.js:185-194` | `memoryDigest`（改为结构化 episodes 注入） |
| `dialogue_memory.js:200-212` | `memoryStats`（**契约不变**） |
| `npc_behavior.js:501-518` | `giveUp` 产出"话没说出口"事件（**无定文，不动**） |
| `npc_states.js:258-264` | `onSay` 外部注入台词（**不动**） |
| `story_bible.js` | `CHAR_CARDS`（身份）/ `toneLine`（关系）/ `WORLD_BRIEF`（环境）/ `SPOILER_GUARD` |
| `emotion.js` | `getGirlEmotion` / `getResonance` / `EMOTION_KEYS`（情绪状态源） |

---

## 9. 下一步

本文是设计先行。请 Lead 确认后按 §5 的 **P1 → P6** 顺序实现；建议先做 P1（纯删除死代码，零风险）+ P2（加记忆字段与 `buildContextFrame`），再做 P3（组合式兜底），最后 P4/P5（prompt 与槽位改造）。
