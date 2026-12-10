# 本轮改动记录（Mixamo 舞蹈 + 台词门控 + 视觉修复）

> 日期：2026-11-16
> 对应需求：Mixamo 舞蹈接入、台词模板 + ReLU 语气门控、黑圆柱、穿模、场景太黑、指引画面。

---

## 一、Mixamo 舞蹈接入（14 支，全部成功）

### 目录约定

```
assets/mixamo舞蹈/          ← 你放 FBX 的地方（已按你的命名）
  Arms Hip Hop Dance.fbx
  Bellydancing.fbx
  Breakdance Uprock.fbx
  Breakdance Uprock Var 1.fbx
  Breakdance Uprock Var 2.fbx
  Dancing Twerk.fbx
  Hip Hop Dancing.fbx
  Hip Hop Dancing (1).fbx
  Jazz Dancing.fbx
  Rumba Dancing.fbx
  Salsa Dancing.fbx
  Samba Dancing.fbx
  Samba Dancing (1).fbx
  Snake Hip Hop Dance.fbx

models/dance/               ← 烘焙产物
  luxi_dance_*.glb          14 个
  _manifest_luxi.json       烘焙清单（时长/轨道/骨骼匹配）
```

### 烘焙结果（14/14 成功）

| 舞蹈 | 体积 | 时长 | 骨骼匹配 |
|---|---|---|---|
| Hip Hop Dancing | 11.24 MB | 13.63s | 52/52 |
| Hip Hop Dancing (1) | 11.17 MB | 13.03s | 52/52 |
| Snake Hip Hop Dance | 11.23 MB | 15.27s | 52/52 |
| Arms Hip Hop Dance | 11.42 MB | 21.97s | 52/52 |
| Samba Dancing | 11.58 MB | 27.87s | 52/52 |
| Samba Dancing (1) | 11.48 MB | 21.80s | 52/52 |
| Salsa Dancing | 10.89 MB | 4.50s | 52/52 |
| Rumba Dancing | 10.88 MB | 2.37s | 52/52 |
| Jazz Dancing | 10.86 MB | 2.33s | 52/52 |
| Bellydancing | 11.51 MB | 25.37s | 52/52 |
| Breakdance Uprock | 10.94 MB | 3.60s | 52/52 |
| Breakdance Uprock Var 1 | 10.89 MB | 2.10s | 52/52 |
| Breakdance Uprock Var 2 | 10.99 MB | 5.33s | 52/52 |
| Dancing Twerk | 11.28 MB | 15.20s | 52/52 |

**关键**：全部 **52/52 骨骼匹配**（我们模型就是 Mixamo 标准骨架），
并且自动**剔除了 `mixamorig:Hips` 的 position 轨道**（每支剔 1 条），
避免跳舞时角色走出舞台。

### 舞蹈与歌曲匹配（dance_lib.js）

按 **BPM + 角色人格** 挑选，实测：

```
BPM 85:  strict=bellydancing(25s)   cheerful=rumba(2.4s)      melancholy=bellydancing(25s)
BPM120:  strict=snake(15s)          cheerful=samba(27.9s)     melancholy=bellydancing(25s)
BPM150:  strict=hiphop(13.6s)       cheerful=hiphop(13.6s)    melancholy=snake(15s)
BPM175:  strict=hiphop(13.6s)       cheerful=hiphop(13.6s)    melancholy=hiphop(13.6s)
```

逻辑：
1. 先按 BPM 落在 `[bpm_min, bpm_max]` 区间筛选
2. 再按人格偏好标签筛（strict→hip-hop/break/jazz，cheerful→latin/club，melancholy→soft/flowy）
3. 优先 **时长 ≥6s** 的（太短的循环起来突兀）
4. 最后按 BPM 区间中点就近选

**实测生效**：`[3D] 舞台舞蹈 clips: ["mixamo.com"] url: models/dance/luxi_dance_Hip_Hop_Dancing.glb`

> 说明：Mixamo 导出的 clip 名统一叫 `mixamo.com`，这是 FBX 里的原始命名，正常。

---

## 二、台词模板 + ReLU 语气门控（dialogue_template.js）

### 核心机制（完全按你的要求）

```js
gate = max(0, 情绪值 - 阈值) / (上限 - 阈值)
```

**情绪值没达到阈值 → gate = 0 → 该语气完全不出现**（不是降权，是不调用）。

实测 ReLU 截断（warm 阈值 60）：
```
favor=  0 → 0.000
favor= 59 → 0.000
favor= 60 → 0.000    ← 刚好等于阈值仍是 0
favor= 61 → 0.025    ← 超过一点才开始激活
favor= 80 → 0.500
favor=100 → 1.000
```

### 九个语气片段及其门控条件

| 语气 | 依赖维度 | 阈值 | 说明 |
|---|---|---|---|
| warm 温柔 | favor 好感 | ≥60 | |
| playful 玩笑 | favor | ≥45 | |
| tender 珍重 | favor | ≥78 | |
| honest 坦白 | trust 信任 | ≥55 | |
| revealing 吐露 | trust | ≥75 | |
| guarded 防备 | tension 张力 | ≥40 | |
| sharp 尖锐 | tension | ≥62 | |
| cold 冷淡 | tension | ≥80 | |
| soft 柔和 | tension | ≤20（反向） | 越平静越柔和 |

### 设计要点：信息骨架恒定，语气只做修饰

每条模板都有 **base**（信息，永远输出）和 **decor**（语气修饰，按门控附加）：

```js
greet: {
  base: '你来了。',
  decor: {
    weak: ...,
    warm:   { after: '今天也一起吧。' },
    playful:{ after: '今天想打哪首？' },
    tender: { after: '我一直在这里等你。' },
  }
}
```

这样保证：**任何情绪状态都有完整台词，不会出现空字符串**（已测 4 模板 × 5 情绪 = 20 组合，全部非空）。

### 同一信息 → 不同语气（实测）

```
陌生人    → "你来了。"
普通朋友   → "你来了。今天想打哪首？"
亲近     → "你来了。今天想打哪首？今天也一起吧。"
交心     → "你来了。今天想打哪首？今天也一起吧。"
全零情绪   → "你来了。"      ← 无语气激活，只留骨架
```

### 角色差异（同一情绪 trust55/favor62/tension50）

```
律析 luxi    → "这一串不错。再多打几个我看看。"      （好感权重 0.85，更克制）
阿琉 aliu    → "这一串不错。再多打几个我看看。我记下了。"（好感权重 1.25，更热情）
聆月 lingyue → "这一串不错。"                      （好感权重 0.70，最克制）
```

### 已接入游戏

`npc_engine.generateDialogue()` 改为**优先走模板 + ReLU 门控**，失败回落旧词库。
同时做了**旧三维 → 新三维的兼容映射**：

```js
tension = 100 - favor*0.6 - combo*1.2     // 旧 trust/favor/combo → 新 trust/favor/tension
```

实测（miss 事件）：
```
陌生人 strict     → "再来一次。稳住节奏。……手滑而已。"   [guarded+sharp+cold]
熟一点 cheerful   → "再来一次。没关系，慢一点。我在旁边看着。" [warm+playful+guarded+soft]
```

---

## 三、黑圆柱体重叠（终于找到真凶）

### 根因

`adventure/controller.js` 第 208 行：

```js
if (playerObj) {
  playerObj.position.copy(player.pos);
  playerObj.rotation.y = player.yaw;
  playerObj.visible = true;        // ← 每帧强制可见！
}
```

玩家换成带动画模型后，`adventure/index.js` 会设 `playerObj.visible = false`，
但**主循环每帧又把它改回 true** → 胶囊体和动画模型同时渲染，
深蓝胶囊（`#2c3763`）在暗场景里就像一根黑圆柱。

### 修复

controller 改为读取标记，不再强制可见：
```js
if (playerObj.userData.__hiddenByModel) playerObj.visible = false;
```
index.js 加载成功时打标记：
```js
playerObj.userData.__hiddenByModel = true;
playerObj.visible = false;
```

**实测**：`{"可见链":[true,false],"结论":"✅ 已隐藏"}`

---

## 四、场景太黑 + 穿模

### 提亮

| 项 | 原值 | 新值 |
|---|---|---|
| 背景色 | `#05070f`（近黑） | `#0a1024`（深空靛蓝） |
| 雾密度 | 0.016（太重，远处糊黑） | 0.0085 |
| Ambient | 1.05 | **1.55** |
| 主光 | 2.2 | **2.8** |
| 补光 | 0.9 | **1.4** |
| 点光 | 30 / 距离 60 | **60 / 距离 90** |
| 新增青色地光 | — | `0x2ee6c8` 强度 45 |
| 新增渐变天空球 | — | 半径 140，三段渐变（青地平线→深靛→暗紫） |

**实测亮度**：
```
改前 guide2.png  均亮 18.8   非黑像素 30.4%
改后 bright3.png 均亮 63.4   非黑像素 93.0%
```

### 穿模（NPC 悬空）

已在上轮修复（`placeModel` 用外层 Group 承载世界坐标）。
本轮实测确认：三少女包围盒底部 y = `[0, 0, 1.2, 3.4]`，**正好等于三岛地面高度**。

---

## 五、指引画面（新增）

进入探索模式时显示全屏指引遮罩，包含：

- **你的目标**：拾取 6 件碎片 / 与三人对话 / 读三块石碑 / 登高岛乐台触发结局
- **操作表**：WASD 移动、空格跳跃与攀爬、鼠标拖拽转视角、滚轮远近、E 交互、I 背包、K 草模层、T 触发体、Esc 退出
- **提示**：靠近少女自动对话，选项改变信任/好感，5 种结局

交互设计：
- 点击任意处 或 按 **空格/回车** 关闭
- **指引打开期间拦截所有按键**，防止玩家在遮罩后面盲走
- 关闭后自动移除监听（`dispose` 里也清理，无残留）

**实测**：指引可见 → 空格关闭 → **探索模式仍存活**（修复了之前按任意键导致退出的问题）

---

## 六、本轮修掉的一个严重 Bug（自己引入的）

**TDZ 错误导致探索模式完全无法启动**：

```
[探索] 启动失败： Cannot access 'scene' before initialization
```

原因：我把"天空球"代码插入到渲染器初始化区（`renderer.setClearColor` 附近），
但那里 `const scene = new THREE.Scene()` **还没声明**，而天空球代码里有 `scene.add(...)`。

修复：把天空球整段移到 `const scene` 声明之后，并加注释标记这个坑。

> 教训：改大块代码后必须**立刻跑一次实际启动测试**，
> 而不是只看语法检查通过——TDZ 是运行时错误，语法检查发现不了。

---

## 七、验证汇总（全部实测）

```
[1] 舞台舞蹈（BPM 匹配 Mixamo）  ✅ clips=["mixamo.com"]  url=...Hip_Hop_Dancing.glb
[2] 探索 + 指引画面              ✅ 可见 → 空格关闭 → 探索仍存活
[3] 黑胶囊体                    ✅ 已隐藏（可见链 [true,false]）
[4] 三少女动画                  ✅ luxi:idle, aliu:idle, lingyue:idle
[5] NPC 着地                    ✅ [0, 0, 1.2, 3.4]
[6] 场景亮度                    ✅ 均亮 18.8 → 63.4，非黑 30.4% → 93.0%
错误：无
```

---

## 八、还没做的（诚实边界）

| 项 | 状态 |
|---|---|
| **地图规模** | ⚠️ **本记录写于 v1（3 岛/26m），已过期**：`adventure/world.js` 现在是 **v2 七岛、跨度 74 米**（home/low/mid/west/east/high/tower + 7 座桥 + 中岛攀爬墙）。布局换了，**依赖旧坐标的东西没有全部跟着换**，见下方实测报告 |
| **更大的地图 / 3D 生成新地形** | 程序化扩展已做（`world_extension.js`，密度 12 时 120 座环绕装饰岛，纯视觉、**无碰撞**）；手作真岛仍 7 座。3D 资产生成的扩容见 `实测报告-石碑与地面盘.md` 与 3D 子智能体交付 |
| 阿琉/聆月各自的舞蹈（而非复用律析的） | 未单独烘焙。三少女骨架一致，复用同一批舞蹈文件没有功能问题 |
| 舞蹈与音乐节拍的实时同步 | 只做了 BPM 选曲，没有做"动作踩点对齐到歌曲拍点" |
| 真机 GPU 帧率 | 未测（所有数据来自软件渲染） |

### 下一步建议（按性价比）

1. **扩地图**：用 Aholo World 生成更大的 3DGS 地形，或程序化把岛扩到 5~7 座、跨度 60m+
2. **舞蹈踩点**：把动画播放速度按 `BPM/原始BPM` 缩放，让动作和歌曲同拍
3. **给阿琉/聆月单独烘焙**：只需把 `bake_mixamo.mjs` 的角色参数换成 `aliu`/`lingyue`
