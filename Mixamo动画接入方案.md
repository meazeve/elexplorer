# Mixamo 动画接入方案

> 日期：2026-11-16
> 你问"我走哪个浏览器" + 你说会用 Mixamo。本文是完整对接方案。

---

## 一、我用的浏览器

**`chrome-headless-shell`**（Playwright 本地缓存里的无头 Chromium），通过裸 CDP 协议驱动。

- 路径：`C:\Users\pyz86\AppData\Local\ms-playwright\chromium_headless_shell-1243\chrome-headless-shell-win64\chrome-headless-shell.exe`
- 端口：9333
- **完全无界面**，你看不到我在里面做什么，截图是我把图存下来的

所以：**Mixamo 的网页操作得你来做**（登录 Adobe 账号、选动画、调参数、下载）。
我负责拿到 FBX 之后的全部工作——而且我已经把工具链建好了。

---

## 二、关键好消息：骨架天生兼容

我检查了项目里的绑定模型：

```
节点总数: 54
mixamo 风格骨骼数: 52
骨骼名示例: mixamorig:Head, mixamorig:Neck, mixamorig:LeftHand,
           mixamorig:LeftForeArm, mixamorig:LeftArm, mixamorig:Spine ...
skin joints: 52
```

**Lux3D 的 auto-rig 用的就是 Mixamo 标准骨架命名**（`mixamorig:` 前缀，52 根）。
也就是说 Mixamo 的动画**不需要做骨架重定向**，直接按骨骼名对上就行。

实测匹配率：

```
基准骨架 52 根
外部动画 clip 涉及 52 根骨骼
匹配 52/52 → 100%
导出 GLB 成功（10.87 MB）
```

---

## 三、你要从 Mixamo 下载什么

1. 打开 <https://www.mixamo.com>，登录（Adobe 账号免费）
2. 顶部 **Animations** 标签，搜舞蹈类关键词，例如：
   `Dance` / `Hip Hop Dancing` / `Samba Dancing` / `Breakdance` / `Robot Dance` / `Catwalk`
3. 点中一个动作，右侧调参数：
   - **Trim**：截取你要的片段
   - **Keyframe Reduction**：`none`（保精度）或 `uniform`
   - **Time**：可改播放速度
4. 点 **Download**，弹窗里选：

   | 选项 | 选什么 | 原因 |
   |---|---|---|
   | Format | **FBX Binary (.fbx)** | three.js 的 FBXLoader 支持 |
   | Skin | **Without Skin** | 我们已有带蒙皮的模型，只要动画，文件小（约 1–3 MB） |
   | FPS | 30 | 与项目一致 |
   | Keyframe Reduction | none / uniform | 保精度 |
   
   > 如果只有 "With Skin" 也行，我会只用里面的动画轨道，忽略它自带的网格。

5. 把下载的 `.fbx` 文件放到项目里，比如新建 `assets/mixamo/` 目录扔进去（或者直接告诉我路径）。

---

## 四、我这边怎么处理（工具已建好）

### 已完成的准备工作

| 文件 | 作用 |
|---|---|
| `vendor/FBXLoader.js` | three.js r160 官方 FBX 解析器（已下载，依赖路径已修正） |
| `vendor/fflate.module.js` | FBX 二进制解压依赖 |
| `vendor/NURBSCurve.js` / `NURBSUtils.js` | FBXLoader 的曲线依赖 |
| `vendor/GLTFExporter.js` / `TextureUtils.js` | 导出 GLB |
| `tools/mixamo_bake.html` | **可视化烘焙工具**（选基准模型 + 选 FBX → 导出 GLB） |

已验证：`FBXLoader` / `GLTFExporter` / `GLTFLoader` 全部加载成功，零报错。

### 两种对接方式（任选）

**方式 A：你用现成的烘焙页面（你自己就能做）**

打开 `http://127.0.0.1:8000/tools/mixamo_bake.html`

1. 选择基准模型（律析/阿琉/聆月）
2. 选你下载的 FBX
3. 填输出前缀
4. 点「开始烘焙」→ 页面会打印骨骼匹配率、clip 时长
5. 点「下载 GLB」→ 存到 `models/rigged/` 下

**方式 B：把 FBX 交给我，我全程处理**

你把 FBX 路径告诉我，我来：
1. 用无头浏览器跑烘焙（脚本化，可批量）
2. 检查产物结构（顶点/骨骼/动画）
3. 接进代码（舞台角色 / 探索模式 NPC）
4. 跑回归测试确认没坏

> 建议用 B，因为接进代码那步本来就是我做的，一步到位。

---

## 五、建议先做一个最小验证

别一次下 10 个动作。建议先来**一个**舞蹈动作（律析优先），流程：

1. 你下 1 个 FBX（比如 `Hip Hop Dancing`，Without Skin）
2. 告诉我路径
3. 我烘焙 → 接进舞台 → 你刷新看效果
4. 效果满意再批量做阿琉/聆月

这样最省时间，也避免风格不搭要返工。

---

## 六、注意事项（可能踩的坑）

| 坑 | 说明 |
|---|---|
| **原地 vs 位移** | 有些 Mixamo 动作带根位移（角色会走开）。舞台/探索需要**原地**版本，我会检查 `mixamorig:Hips` 的 position 轨道，必要时剔除位移只保留旋转 |
| **T-Pose 基准** | Mixamo 动画基于 T-Pose，我们的模型是 A-Pose 绑骨。骨骼名对得上但**静止姿态差异**会让动作略有偏差（尤其手臂）。实测 100% 骨骼匹配，先看效果再说 |
| **文件体积** | 聆月是高模（266,568 顶点），每次导出约 42MB。如果只要动画，我可以只导出 clip 数据单独加载（更省，但需要改代码支持多文件 clip） |
| **循环** | Mixamo 的 Dance 动作首尾不一定能无缝循环，我会检查首尾帧差异 |

---

## 七、我能立刻做的事（不用等你的 FBX）

1. 把 `Dance_Loop`（现有）接到结算/胜利时播
2. 用动作库再套几个（`Sit*` 休息点、`Interact` 拾取反应）
3. 把烘焙工具做成**批量 CLI**（放一堆 FBX 进去一次全转）

要哪个直接说。
