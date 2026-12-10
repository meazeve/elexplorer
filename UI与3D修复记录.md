# UI 与 3D 修复记录（v2）

> 日期：2026-11-16
> 用户在实机试玩后报了 5 个问题，本文是逐条定位与修复记录。

---

## 一、问题清单与修复

### 1. 探索移动体（玩家）叠加模型后全黑

**定位**：模型材质为 `MeshPhysicalMaterial`，`map` 已加载但 **`colorSpace` 未标记为 sRGB**。
three.js r152+ 会把未标记的贴图当线性空间解码，导致 baseColor 显示异常发黑。
另外模型 `metalness=0.1 / roughness=1` 且**场景无环境贴图（envMap）**，PBR 的金属反射无来源，背光面死黑。

**修复**：新增 `fixMaterials(root)`
```js
if (m.map) { m.map.colorSpace = THREE.SRGBColorSpace; m.map.needsUpdate = true; }
if (m.isMeshStandardMaterial || m.isMeshPhysicalMaterial) {
  if (m.emissive.getHex() === 0) { m.emissive = new THREE.Color(0x2a3550); m.emissiveIntensity = 0.35; }
  if (m.metalness > 0.4) m.metalness = 0.15;   // 无 envMap 时金属度越高越黑
}
```
对所有外部模型（玩家 + 三位少女）统一应用。

---

### 2. 探索模式 NPC 没着地 / 穿模

**根因**：`normalizeTo()` 已经把模型脚底对齐到 y=0（`obj.position.y -= b2.min.y`），
但紧接着 `real.position.copy(rec.pos)` **把 position 整个覆盖**，
归一化算出的居中偏移和贴地偏移**全部被丢弃** → NPC 悬空或陷进地面。

**修复**：新增 `placeModel(obj, pos, height, faceYaw)`，用外层 `Group` 承载世界位置，
内层模型保留归一化结果：
```js
const inner = normalizeTo(obj, height);
fixMaterials(inner);
const holder = new THREE.Group();
holder.add(inner);            // 内层保留居中/贴地
holder.position.copy(pos);    // 外层负责世界位置
holder.rotation.y = faceYaw;
```

**实测**：三少女模型底部 y = **0 / 1.2 / 3.4**，正好等于三座岛的地面高度。
```
[4] NPC 着地（底部 y 应 = 0/1.2/3.4）
   [0, 0, 1.2, 3.4]   ✅
```
（0 出现两次：玩家 + 出生岛的律析）

---

### 3. 角色"倒着走"

**根因**：模型正面朝 **+Z**（Aholo/Lux3D 从正面参考图生成的惯例），
而玩家 yaw 的定义是 `atan2(wish.x, wish.z)`（yaw=0 → 朝 +Z）。
原代码写 `rotation.y = yaw + Math.PI`，等于每次都多转 180° → 背对前进方向。

**修复**：
```js
// 旧：playerAnim.holder.rotation.y = (pl.yaw || 0) + Math.PI;   // 倒着走
playerAnim.holder.rotation.y = (pl.yaw || 0);                    // 跟随 yaw
```
NPC 同理：`placeModel(..., faceYaw = 0)` 让三少女面向 +Z（玩家来的方向）。

---

### 4. 按键左右反了

**根因**：相机右向量算错。
```js
forward = (sin(yaw), 0, cos(yaw))
// 错误：right = (cos, 0, -sin)   ← 正好反向
// 正确：right = forward × up = (-cos, 0, sin)
```
**修复**：
```js
const right = new THREE.Vector3(-Math.cos(camYaw), 0, Math.sin(camYaw));
```
**实测**：相机在 +z 看向 -z 时按 D → `Δx = +4.62`（屏幕右 = +x）✅

---

### 5. 初始 UI 不够科幻 / 右侧栏不能收缩

**修复（CSS 科幻皮肤 v2）**：
- 双色径向渐变背景（蓝 + 青）+ **网格底纹**（`mask-image` 径向遮罩）
- **CRT 扫描线**叠加层（`repeating-linear-gradient` + multiply 混合）
- 标题发光（`text-shadow` 三层：白 + 蓝 + 青）
- 侧栏玻璃拟态（`backdrop` + 内阴影 + 左侧青色高光线）
- Tab 选中态：青色下划线 + 渐变背景 + 文字发光
- 按钮 hover：青色描边 + 双层光晕 + 按下位移
- 进度条 `box-shadow: 0 0 10px currentColor`（发光跟随色值）

**侧栏收缩**：
- 新增 `#panel-toggle` 按钮（吸附在侧栏左缘，▸/◂ 图标）
- `#app.panel-collapsed` 把 grid 从 `1fr 372px` 变成 `1fr 0px`，舞台自动铺满
- 快捷键 **`\`**（反斜杠）切换
- 状态存 `localStorage.bn_panel_collapsed`，刷新后保留
- 窄屏（<880px）自动改为浮层抽屉

**实测**：收起后 `grid-template-columns: 900px 0px` ✅

---

### 6. 打歌时少女僵住不动 → 让她们跳舞

**根因**：舞台原本加载的是**静态模型**（`models/opening/luxi.glb`，0 骨骼 0 动画），
所以只会被程序化变换驱动，看起来僵住。

**修复**：
1. `main.js` 的 `GIRL_MODEL` 改为**带动画版本**：
   ```js
   luxi: 'models/rigged/luxi_dance_animation.glb',      // Dance_Loop
   aliu: 'models/rigged/aliu_idle_animation.glb',
   lingyue: 'models/rigged/lingyue_idle_animation.glb',
   ```
   并保留 `GIRL_MODEL_FALLBACK`（静态模型）做二级兜底。
2. `scene3d.setCharacterFromUrl` 早已支持骨骼动画（会建 `AnimationMixer` 并循环播第一条 clip），
   加载后调用 `playCharClip(0)` 播放。
3. **启动即预加载**（关键）：原来只在 `startGame()` 里加载，18MB 模型来不及；
   现在 `initStage()` 之后立刻 `applyGirlModel(currentGirl)`。

**实测**：
```
[1] 舞台角色跳舞（启动预加载）
   ✅ 舞台 clips=["animation_1"] playing=["animation_1"]   （启动 2 秒内）
```

> 关于「下载开源宅舞数据」：本轮**没有**引入外部宅舞资源（Mixamo 需账号、其他源授权不明）。
> 用的是自研管线生成的 `Dance_Loop`（Aholo auto-rig + retarget），授权干净。
> 若要更丰富的宅舞，可用同一管线套 `Dance_Loop` 之外的 70+ 动作库，或后续接入 Mixamo CC 资源。

---

## 二、新增/修改文件

| 文件 | 改动 |
|---|---|
| `adventure/index.js` | 新增 `fixMaterials()` / `placeModel()`；NPC 与玩家改用它们；修正模型朝向；启用 `pickup` 动作 |
| `adventure/controller.js` | 修正相机右向量（左右颠倒） |
| `main.js` | `GIRL_MODEL` 换带动画版 + 二级兜底；启动预加载；新增 `charAnim()` / `playCharClip()` / `togglePanel()` 诊断口 |
| `index.html` | 科幻皮肤 v2（网格/扫描线/发光）+ `#panel-toggle` 按钮 + 收缩样式 |
| `ui.js` | 侧栏收缩逻辑（点击 + `\` 快捷键 + 持久化 + 触发 resize） |

---

## 三、验证汇总

```
[1] 舞台角色跳舞（启动预加载）   ✅ clips=["animation_1"] playing=["animation_1"]
[2] 侧栏收缩                    ✅ grid: 900px 0px
[3] 进入探索模式                ✅
[4] NPC 着地（底部 y）           ✅ [0, 0, 1.2, 3.4] = 三岛地面高度
[5] 左右方向（按D Δx）           ✅ +4.62
[6] 三少女动画                  ✅ luxi:idle, aliu:idle, lingyue:idle
错误：无
```

---

## 四、诚实边界

- **全黑问题**：已按「贴图 colorSpace + metalness + 补自发光」修正，静态检查逻辑正确；
  但**我没有肉眼确认最终观感**（当前模型无法读图），请你打开看一眼是否还有发黑。
- **模型朝向**：按「模型正面朝 +Z」的惯例修正。若实际仍反，改 `adventure/index.js`
  里 `playerAnim.holder.rotation.y` 和 `placeModel(..., faceYaw)` 两处即可（加/减 PI）。
- **宅舞**：见上文，未引入外部资源。
- 帧率数据仍来自软件渲染，真机 GPU 未测。
