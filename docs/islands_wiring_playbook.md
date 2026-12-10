# 四岛锚点接线 · 作业指导书（A 岛实战总结）

> 用途：B / C / D 三岛接线时**照着做**，避免重复踩 A 岛踩过的坑。
> A 岛已完成：5/5 锚点接线，`qa_anchor_wiring.py` = PASS 14 / FAIL 0 / TODO 2（D1/D3 inventory 延后）。
> 本文每条都是**实际踩过的坑**，不是理论清单。

---

## 0. 五个"必须先知道"的事实（不知道就会返工）

### 0.1 主流程的 `interaction` / `triggers` / `dialogue` 实例**都不能直接复用**
三个都是 `index.js` 内部闭包，且**即使暴露出来也没用**：

| 实例 | 为什么不能用 | 正确做法 |
|---|---|---|
| `interaction`（`index.js:1468` `createInteraction3D(scene, ...)`） | ① 主帧在岛模式整帧早退（`index.js:2271`），`interaction.update()` 在岛内不执行 → 提示 UI 不亮；② 标签 group 绑在主 world scene（`ui3d.js:317`）→ 画不到岛画面 | **岛内自建** `createInteraction3D(islandScene, { camera: islandCamera })` |
| `triggers`（`index.js:1198` 内部闭包） | 同上，`triggers.update()` 不跑；共用实例会拿岛内玩家坐标去判主世界石碑/传送门盒 | **岛内自建** `createTriggers(islandScene)`，在岛 `update()` 里 `triggers.update(player.position, dt)` |
| `dialogue` | 它是**工厂**不是单例：`dialogue.js:684 export function createDialogue({onFlag,onClose,onRapport})`，自己 `document.body.appendChild(root)`，**不监听键盘**（靠 `index.js:2105-2112` 转发） | **岛内自建** `createDialogue({...})` + **岛内键转发**（esc 关 / 1-3 move / enter·空格 next），并把 DOM 挪进岛 HUD 宿主 |

> **统一原则：岛内自建，绑岛自己的 scene/camera，在岛自己的 update 里驱动，在 leave/dispose 里释放。**
> 这条已被判据 E3 钉死：`createInteraction3D` 的 scene 参数不能含 `world/main/advApi/root`，且必须显式带 `camera`。

### 0.2 坐标：只能信 `world_pos`，不能信 `pos`
- `pos` 是**引擎侧未取反**口径（`[x, 纵深, 高度]`），直接当 three 坐标用会**纵深镜像 + 高度串轴**，锚点飘到岛另一侧和地下；
- `world_pos = [x, z, -y]` 才是 three 世界坐标，可直接用；
- 换算公式：`anchorToWorld(pos) = {x: pos[0], y: pos[2], z: -pos[1]}`；
- trigger 的 AABB **必须用 `binds.box_three`**，不要自己换算（layout 的 y 区间取负后两端要互换，手算极易错）。

### 0.3 `island_scripts.js` 必须显式注册，否则剧本全不生效
`adventure/island_scripts.js` 头部注释写了用法但**全仓没有任何文件 import 过它**。
```js
import { ISLAND_SCRIPTS } from './island_scripts.js';
islandDialogue.registerScripts(ISLAND_SCRIPTS);   // ← 漏了这句，dialogue.start() 只会 warn 并返回 false
```
A 岛曾因此导致"故事锚点空转"（不报错、只是静默无效）。

### 0.4 进度旗标只能由**玩法结算**产出，事件旗标只能由**剧本**产出
- **进度类**（`scene_a_open` / `scene_b_clear` / `scene_c_order_213` / `scene_d_gate_open` …）→ 必须由玩法结算写；
- **事件类**（`scene_c_bar_talked` / `scene_b_wall_seen` …）→ 由剧本 `flag` 字段产出；
- 判据 C1 查"剧本不得产进度旗标"，判据 C2 查"进度旗标是否由玩法产出"。**写错地方会被判 FAIL。**
- **踩过的坑**：A 岛第一版 `scene_a_open` 全文件 0 次 → 通关后无旗标 → A→B 传送闸门永远打不开，动线断在这里。这是 P0 级功能缺口。

### 0.5 `disabled` 直接改属性即可，不要 unregister/register
`ui3d.js:425` **每帧读** `rec.disabled`；`register()` 返回的就是同一个 rec 对象。
```js
const rec = interact3d.register({ id:'anc_x', anchor:{...}, radius:1.8, tier:'pickup', disabled:true });
// 解禁：
rec.disabled = false;
```

---

## 1. 每个锚点的标准接线模板

### 1.1 键交互锚点（`interaction.register`）
```js
const rec = interact3d.register({
  id: 'anc_b_stage',                       // 与接线表/anchors 表 id 完全一致
  anchor: { x: 0, y: 1.7, z: -0.3 },       // ← 必须取 world_pos
  radius: 2.4,                              // ← 按接线表
  tier: 'main',                             // main=主线/打歌, pickup=拾取, side=支线
  disabled: false,                          // 需要前置条件时为 true
  onInteract: () => HANDLERS[rec.id]?.(rec) // 统一走分发表
});
```
**tier 决定优先级**：`interaction.js:228-234` 按 tier 排序，站两个锚点中间时主线优先。不要全写 `main`。

### 1.2 区域触发锚点（`triggers.add`）
```js
triggers.add({
  id: 'trig_isl_b_arrive',                                  // 必须用 trig_isl_* 前缀（判据按此前缀识别）
  min: [-3, 0, -7.6], max: [3, 2.6, -5.4],                  // ← 必须取 binds.box_three
  once: true,
  onEnter: () => {
    if (islandDialogue?.isOpen || rhythm?.isActive()) return false;  // false = 不消费，下一帧重试
    islandDialogue.start('b_arrive_intro');
    emit({ type: 'scene:island-enter', island: 'island_b_street' });
  }
});
```
**必须**在岛 `update()` 里有 `triggers.update(player.position, dt)`，否则盒永远不判定；**并且**要在 `wireTriggers()` 末尾把触发 id 存到变量（A 岛用 `trigArrivalId`）供 update 守卫。

### 1.3 分发表（把"按 E 之后干什么"集中管理）
```js
const HANDLERS = {
  anc_b_stage:  (rec) => startRhythm('b', rec),
  anc_b_drum:   () => bumpPrewarm(),
  anc_b_dj:     () => cycleDifficulty(),
  anc_b_wall:   () => islandDialogue.start('b_wall_seen'),
};
```
好处：接线（坐标/半径/tier）与玩法（动作）分离，后面改玩法不用碰坐标。

---

## 2. 每岛的验收清单（缺一不可）

| # | 检查 | 判据/方法 |
|---|---|---|
| 1 | 锚点坐标 == `world_pos` | `qa_anchor_wiring.py` A1/A2 + 人工比对 |
| 2 | trigger 用 `binds.box_three` | B1 |
| 3 | `triggers.add`/`createTriggers` 在四岛文件里 | B2 |
| 4 | tier 合法且与规格一致 | E1（逐条比对，不要求四档齐全） |
| 5 | pickup radius < main radius | E1b（提示项） |
| 6 | 岛内实例绑岛 scene + camera | E3 |
| 7 | 剧本不产进度旗标 | C1 |
| 8 | 进度旗标由玩法产出 | C2 |
| 9 | inventory 复用 `inventory.counts`，不新增 save key | D1/D2 |
| 10 | `node --check` + 无 BOM | 手动 |

**自测纪律**：改判据后**先跑 `tools/qa_anchor_wiring_selftest.py`**（8/8 检出 + 正向回归 PASS），再出结论。A 岛期间因此抓到 3 次假 PASS、2 次假 FAIL。

---

## 3. 三条实现红线

1. **`rhythm.cfg` 是全局单例**：`start` 前写 `approach`/`passAcc`，`finish`/`leave` 后**必须写回默认**，否则污染后续关卡。
2. **`passAcc` 不在 `rhythm.state()` 里**：断言要读 `cfg.passAcc` 或 `result.pass`。
3. **四岛不能进 `world.js` 的 `ISLANDS`**：`qa/airwall_qa.mjs:69` 断言运行时 `world.islands.length === 7`，改了必红。

---

## 4. 冻结文件清单（一个字节都不许改）

| 文件 | sha256 前 16 | 说明 |
|---|---|---|
| `adventure/islands.js` | `6de21a70af5835d1` | 预览页原实现，复用但不重写 |
| `adventure/world.js` | `898e44b600e18776` | 含 `ISLANDS` 数组 |
| `index.html` | `76cf4106fffda86a` | 85 个 DOM id 必须全在 |
| `adventure/save.js` | `de2987ec7f5f959b` | data 二级键 10→11，只许加 `scenes.state` |

`adventure/index.js` **允许漂移**（有外部进程在并发改，已漂 3 代），但每次终检要现场重算 hash 并留痕。

---

## 5. B / C / D 的差异点（照 A 岛模板做，但注意这些不同）

| 岛 | 锚点数 | 特殊点 |
|---|---|---|
| B 市井岛 | 5 | 鼓组预热（4 拍闸门）、DJ 台**只有两档难度**（第三档 140 改为"二次按 E 循环切换"，不占对话分支，因为 `dialogue.js:885-890` 第三槽恒为打字输入） |
| C 休整岛 | 5 | 黑胶顺序门 `S→A→D` = `[2,1,3]`，与 `parkour.js` 三石碑线索同源；跟唱可跳过 |
| D 终局岛 | 5 | 顺序门消费 C 的 `scene_c_order_213`；Boss 打歌需注意 `rhythm_stage` 单 BPM 限制（A 岛用 96BPM/24s 近似）；残影由聆月代言（不注册新 NPC） |

---

## 6. 报错/卡住时的检查顺序

1. **"按 E 没反应"** → `interact3d.update()` 有没有在岛 `update()` 里被调？E 键有没有接 `tryInteract()`？
2. **"走进区域不触发"** → `triggers.update()` 调了吗？`trigArrivalId` 被赋值了吗？盒的 min/max 是不是 `box_three`？
3. **"对话不出现"** → `island_scripts.js` 的 `registerScripts` 调了吗？剧本 id 拼对了吗？
4. **"通关后没反应"** → 进度旗标写了吗？`emit({type:'flag'})` 抛给上层了吗？
5. **"锚点位置飘"** → 是不是把 `pos` 当 three 坐标用了？（最常见）
