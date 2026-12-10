/**
 * ============================================================
 * 《Elexplorer（电子探索）》—— 3D 舞台（scene3d.js，three.js 本地 vendor）
 * ============================================================
 * 设计原则：**只换渲染，不动判定**。main.js 的时间轴/判定/血量一行不改，
 * 只需把 draw(songTime) 换成 stage.render(frame)。
 *
 * 坐标约定：
 *   判定面 z = 0，相机在 +z 侧；音符从 -z 远处飞向判定面（dt>0 → z<0）。
 *   4 轨固定 x = [-2.4, -0.8, 0.8, 2.4]。
 *
 * 角色（二选一，接口一致）：
 *   - chibi：程序化二次元 Q 版「律析」（character.js），情绪/动作全程可控；
 *   - robot：CC0 模型 models/RobotExpressive.glb（14 个动画，GLTFLoader 加载）。
 *
 * 音符造型（设置页可切）：gem 宝石 / music 立体音符 / star 星星 / crystal 水晶。
 */

import * as THREE from './vendor/three.module.js';
import { GLTFLoader } from './vendor/GLTFLoader.js';
import { createChibiGirl } from './character.js';
// 背景预设/漂浮物清单/选片逻辑（纯数据，不碰 three.js）
// ★ 这里必须与 scene_visuals.js 的 export 一一对应：少一个具名导入就会在运行时抛
//   ReferenceError（node --check 查不出来），而且会被下面的 try/catch 吞成一行 warn。
//   加新调用前先 `grep "^export" scene_visuals.js` 对一遍。
import {
  BACKDROPS, FLOATERS, pickBackdrop, backdropById, backdropIds,
  loadSceneManifest, manifestBackdropFile, manifestFloaterFile,
  manifestFloaterGlowFile, hashString,
} from './scene_visuals.js';

const LANE_X = [-2.4, -0.8, 0.8, 2.4];
const Z_FAR = 5.2;          // 音符最远端
const NOTE_COLORS = { tap: 0x06d6a0, hold: 0xffd166, slide: 0xef476f, flick: 0x9b5de5 };

export async function createScene3D(canvas, opts = {}) {
  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  } catch (e) {
    return { ok: false, error: String(e && e.message || e) };
  }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.setClearColor(0x07080f, 1);

  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog(0x07080f, 8, 20);

  const camera = new THREE.PerspectiveCamera(56, 16 / 9, 0.1, 60);
  camera.position.set(0, 3.4, 8.5);
  camera.lookAt(0, 0.6, -1.5);
  // 横向视野固定 54°：不管舞台多窄（右侧面板会吃掉 40% 宽度），4 轨都必须框得住。
  // 之前写死垂直 fov=56，窄屏时横向只剩 ±2.6 单位，最外侧轨道和台上角色会被切掉。
  const HFOV_DEG = 54;

  // ==========================================================================
  // 远景背景层（task-15：修「打歌背景全黑」）
  // --------------------------------------------------------------------------
  // 改前实测：舞台区域平均亮度 10.7/255（p50 8.3），镜头里除音轨外全黑。
  // 这里加三样东西，全部**不参与玩法**（不碰音轨/判定条/相机 FOV/charApi）：
  //   ① 远景背景板：z=-30 的 1×1 平面，按相机 FOV 动态缩放铺满视野
  //   ② 2 片极淡渐变雾片：盖住地面远端边缘（否则雾推远后能看到地板"断口"）
  //   ③ 8~14 个 billboard 漂浮物：缓慢浮动 + 极慢自转，透明度 0.25~0.6
  // ★ 素材（assets/ui2/ui2_bg_*.png / ui2_obj_*.png）由 `_scene_manifest.json` 声明；
  //   没有 manifest 就全部走程序化兜底（画布渐变 + 程序化水晶），所以"背景不黑"
  //   这件事**不依赖美术到货**，也不会产生 404 控制台错误。
  // 性能：新增绘制调用 = 1(背景板) + 2(雾片) + 10(漂浮物) = 13 个（红线 ≤20）。
  // ==========================================================================
  const BG_Z = -30;                 // 背景板深度（相机在 z=8.5，距离 38.5 < far=60）
  const BG_Y = 5.0;                 // 背景板中心高度（略高于视平线，天空占比更大）
  // ---- 背景压暗薄幕（规格《统一口径与取景规格.md》§2.3，10% 薄幕档）----
  // 纯视觉叠加层：不进入任何判定/音轨/时序路径，只压判定带纵向一段的背景亮度。
  // 几何映射：上屏纵向 f=0（顶）→1（底），与背景板同覆盖；f 落在 [VEIL_F_TOP, VEIL_F_BOT]
  // 之间时 alpha 从 0 线性升到 VEIL_ALPHA_MAX，段外分别保持 0 / 满档。
  const VEIL_F_TOP = 0.70;           // 上屏 70% 线：此线之上不压暗
  const VEIL_F_BOT = 0.92;           // 上屏 92% 线：此线之下压满薄幕峰值
  const VEIL_ALPHA_MAX = 0.10;       // 10% 薄幕档（§2.3：判定带峰值 0.70–0.85 取 10%）
  const VEIL_RGB = [8, 9, 20];        // 蒙版近似暗度 L_m≈0.06，对齐主线暗色面板 rgba(8,9,20)
  let currentBackdrop = null;       // 当前预设对象
  let currentBackdropId = 'stage';
  let sceneManifest = null;         // _scene_manifest.json 的解析结果（可能为空）
  // ---- 背景层失败观测（task-26 教训）----
  // 为什么需要：这次的 "manifestFloaterFile is not defined" 被 try/catch 吞成一行 warn，
  // 功能整体失效但 e2e 全绿、V1 也抓不到（warn 不是 error）。静态审计防住了"漏 import"，
  // 但防不住未来其它被吞掉的失败 —— 所以留一个**通用的、可读的**失败观测点。
  //
  // ★ 关键设计：成功**不清空** lastError。
  //   否则"偶发失败被后面一次成功抹掉"，就重演了"静默失败不可见"的老坑。
  //   想区分"曾经失败过"和"现在坏了"，看 lastErrorAt 与 lastSuccessAt 的时间戳先后。
  let lastError = null;             // { at, phase:'init'|'switch'|'unknown-id', id, message }
  let lastSuccessAt = 0;            // 最近一次成功应用背景的时间戳
  let backdropSuccessCount = 0;     // 累计成功次数（连续失败时这个数不涨）
  let backdropFailCount = 0;        // 累计失败次数
  let _savedFog = null;             // debugBackdrop 关雾时暂存原 fog（恢复用）
  // 背景板贴图缓存：file → Texture。切回同一张预设时**同步**命中，不会闪一下程序化渐变。
  const bgTexCache = new Map();
  const floaterMats = new Map();    // `${kind}:${tier}` → 共享材质

  const backdropGroup = new THREE.Group();
  backdropGroup.name = 'backdrop-layer';
  scene.add(backdropGroup);

  /** 0xRRGGBB + alpha → css rgba() 字符串 */
  function hexCss(hex, alpha = 1) {
    const h = Number(hex) >>> 0;
    const r = (h >> 16) & 255; const g = (h >> 8) & 255; const b = h & 255;
    return `rgba(${r},${g},${b},${alpha})`;
  }

  /** 把颜色按比例压暗（0=全黑，1=原色）：暂停时压暗雾色用 */
  function dimHex(hex, k = 0.55) {
    const h = Number(hex) >>> 0;
    const r = Math.round(((h >> 16) & 255) * k);
    const g = Math.round(((h >> 8) & 255) * k);
    const b = Math.round((h & 255) * k);
    return (r << 16) | (g << 8) | b;
  }

  /** 稳定伪随机（mulberry32）：同一个 seed 每次生成同样的漂浮物分布，QA 可复现 */
  function makeRng(seedStr) {
    let a = hashString(seedStr) >>> 0;
    return function rnd() {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /**
   * 程序化天空：**用顶点色渐变，不用贴图**。
   * 为什么不是 CanvasTexture：headless 的 SwiftShader 是软件光栅化，逐像素采样纹理很贵；
   * 实测"贴图版背景 + 2 片大雾片 + 10 个半透明漂浮物"把帧率从 22fps 压到 9.7fps。
   * 顶点色只在 6 个顶点上插值，逐像素没有纹理采样，软件光栅下便宜得多。
   * 3 排顶点 = 3 个色标（顶/中/底），正好对应 preset.sky。
   *
   * ★ 色彩空间（踩过的坑）：顶点色在 three.js 里被当作**线性**值，
   *   而我们写的是 sRGB 十六进制。直接把 sRGB 数值塞进 attribute 会让画面比预期亮一大截
   *   （实测同样一组色标，mean 亮度 60 vs 预期 40）。所以必须用
   *   `Color.setHex(hex, THREE.SRGBColorSpace)` 先转成线性再写。
   */
  function applySkyVertexColors(preset) {
    const sky = preset.sky || [preset.clear, preset.fog, preset.fog];
    const tint = preset.tint;
    // 中段掺一点预设染色，让六套背景一眼可区分（不用额外画一层辉光）
    const mid = mixHex(sky[1], tint, 0.16);
    const bottom = mixHex(sky[2], preset.fog, 0.35);
    const col = bgGeo.getAttribute('color');
    // PlaneGeometry(1,1,1,2)：2 列 × 3 行 = 6 顶点，顶点顺序为
    // (0,0)(1,0) → (0,1)(1,1) → (0,2)(1,2)，即从"下"到"上"
    const stops = [bottom, mid, sky[0]];      // 行 0=底，行 2=顶
    const tmp = new THREE.Color();
    for (let row = 0; row < 3; row++) {
      tmp.setHex(stops[row], THREE.SRGBColorSpace);   // sRGB → 线性
      for (let k = 0; k < 2; k++) {
        const idx = row * 2 + k;
        col.setXYZ(idx, tmp.r, tmp.g, tmp.b);
      }
    }
    col.needsUpdate = true;
  }

  /** 颜色线性混合：a*(1-k) + b*k（k=0 → a） */
  function mixHex(a, b, k) {
    const A = Number(a) >>> 0; const B = Number(b) >>> 0;
    const ar = (A >> 16) & 255; const ag = (A >> 8) & 255; const ab = A & 255;
    const br = (B >> 16) & 255; const bg2 = (B >> 8) & 255; const bb = B & 255;
    const r = Math.round(ar * (1 - k) + br * k);
    const g = Math.round(ag * (1 - k) + bg2 * k);
    const bl = Math.round(ab * (1 - k) + bb * k);
    return (r << 16) | (g << 8) | bl;
  }

  /** 竖直方向的渐变雾片贴图：从"预设雾色"渐隐到透明（去硬边 + 盖住地板断口） */
  function makeHazeTexture(preset, invert = false) {
    const W = 8; const H = 256;
    const cv = document.createElement('canvas');
    cv.width = W; cv.height = H;
    const ctx = cv.getContext('2d');
    if (!ctx) return null;
    const g = ctx.createLinearGradient(0, 0, 0, H);
    const c = preset.fog;
    if (invert) {
      g.addColorStop(0, hexCss(c, 0.0));
      g.addColorStop(0.55, hexCss(c, 0.34));
      g.addColorStop(1, hexCss(c, 0.82));
    } else {
      g.addColorStop(0, hexCss(c, 0.78));
      g.addColorStop(0.5, hexCss(c, 0.30));
      g.addColorStop(1, hexCss(c, 0.0));
    }
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  }

  /**
   * 压暗薄幕竖向渐变贴图：上屏 70% 线 alpha≈0，92% 线 alpha=VEIL_ALPHA_MAX，中间线性。
   * 只承载 alpha 渐变；颜色由 VEIL_RGB 写进 rgba，材质不再二次染色。
   */
  function makeVeilTexture() {
    const W = 2; const H = 256;
    const cv = document.createElement('canvas');
    cv.width = W; cv.height = H;
    const ctx = cv.getContext('2d');
    if (!ctx) return null;
    const [vr, vg, vb] = VEIL_RGB;
    const g = ctx.createLinearGradient(0, 0, 0, H);
    g.addColorStop(VEIL_F_TOP, `rgba(${vr},${vg},${vb},0)`);
    g.addColorStop(VEIL_F_BOT, `rgba(${vr},${vg},${vb},${VEIL_ALPHA_MAX})`);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  }

  // ---- ① 远景背景板（顶点色渐变；有真素材时改贴图）----
  // 分段 2 行：3 排顶点 → 3 个色标，正好画出一条竖向天空渐变
  const bgGeo = new THREE.PlaneGeometry(1, 1, 1, 2);
  bgGeo.setAttribute('color', new THREE.Float32BufferAttribute(
    new Float32Array(bgGeo.attributes.position.count * 3).fill(1), 3,
  ));
  const bgMat = new THREE.MeshBasicMaterial({
    vertexColors: true,     // 程序化模式：顶点色渐变（软件光栅下比纹理采样便宜）
    map: null,              // 真素材可用时切到贴图模式
    fog: false,             // 背景板不吃雾，否则被雾吃掉（任务明确要求）
    depthWrite: false,      // 只当"底"，不参与深度写入
    toneMapped: false,      // 不受色调映射影响，保证亮度可预期
  });
  const bgMesh = new THREE.Mesh(bgGeo, bgMat);
  bgMesh.position.set(0, BG_Y, BG_Z);
  bgMesh.renderOrder = -100;   // 永远最先画
  bgMesh.frustumCulled = false;
  backdropGroup.add(bgMesh);

  // ---- ①b 背景压暗薄幕（§2.3，10% 薄幕档；纯视觉，不参与判定）----
  // 挂在背景板前方 1 单位（仍远在判定面 z=0 之后），只盖背景亮带；
  // 不碰音轨/判定条/相机 FOV，也不改纹理 offset/repeat 与 fitBackdrop 的 16% 余量。
  let veilEnabled = true;
  const veilGeo = new THREE.PlaneGeometry(1, 1);
  const veilTex = makeVeilTexture();
  const veilMat = new THREE.MeshBasicMaterial({
    map: veilTex,
    transparent: true,
    fog: false,
    depthWrite: false,
    toneMapped: false,
  });
  const veilMesh = new THREE.Mesh(veilGeo, veilMat);
  veilMesh.position.set(0, BG_Y, BG_Z + 1);
  veilMesh.renderOrder = -99;   // 背景板(-100)之后、雾片(-90)之前
  veilMesh.frustumCulled = false;
  if (!veilTex) { veilEnabled = false; veilMesh.visible = false; }  // 画布不可用：不渲染，避免白层盖背景
  backdropGroup.add(veilMesh);

  // ---- ② 渐变雾片（1 片，盖住地面远端断口；雾推远后没有它会看到地板"断口"）----
  // 只用 1 片是有意的：实测 2 片大面积半透明平面在软件光栅下 overdraw 太贵（帧率 22→9.7）。
  const hazeGeo = new THREE.PlaneGeometry(1, 1);
  const hazeMats = [];
  const hazeMeshes = [];
  {
    const m = new THREE.MeshBasicMaterial({
      map: null, fog: false, depthWrite: false, transparent: true, toneMapped: false,
    });
    const mesh = new THREE.Mesh(hazeGeo, m);
    mesh.position.set(0, 2.6, -19.6);      // 紧贴地面远端（floor: z=-4 尺寸 30 → 远端 -19）
    mesh.renderOrder = -90;
    mesh.frustumCulled = false;
    hazeMats.push(m);
    hazeMeshes.push(mesh);
    backdropGroup.add(mesh);
  }

  // ---- ③ 漂浮物（billboard）----
  const floaterGeo = new THREE.PlaneGeometry(1, 1);
  const floaters = [];
  // 8 个：任务允许 8~14；取偏少的个数是因为半透明 billboard 在软件光栅下是 overdraw 成本
  const FLOATER_N = 8;
  // task-26：真图贴图缓存（按文件路径共享，跨预设复用；6 张图服务 8 个 billboard）
  const floaterTexCache = new Map();
  let floaterTexGen = 0;
  // task-26b：外发光垫片缓存（目前只有 deadtree / vinyl_frag 两张）
  const glowTexCache = new Map();

  /** 取外发光贴图（同步返回：先给一张占位，加载完成再回填；失败保持空白不影响本体） */
  function glowTexFor(file) {
    const hit = glowTexCache.get(file);
    if (hit) return hit;
    // 占位：1×1 全透明，等真图到了再换（避免 glow 层在加载期间显示白块）
    const cv = document.createElement('canvas');
    cv.width = 1; cv.height = 1;
    const placeholder = new THREE.CanvasTexture(cv);
    placeholder.colorSpace = THREE.SRGBColorSpace;
    glowTexCache.set(file, placeholder);
    try {
      new THREE.TextureLoader().load(file, (t) => {
        t.colorSpace = THREE.SRGBColorSpace;
        glowTexCache.set(file, t);
        // 把所有引用占位贴图的 glow 材质换成真图
        for (const f of floaters) {
          if (f.glow && f.glow.material && f.glow.material.map === placeholder) {
            f.glow.material.map = t;
            f.glow.material.needsUpdate = true;
          }
        }
        try { placeholder.dispose(); } catch (e) { /* 忽略 */ }
      }, undefined, () => { /* 加载失败：保持透明占位，本体照常显示 */ });
    } catch (e) { /* 忽略 */ }
    return placeholder;
  }

  /** 程序化漂浮物贴图：水晶/音符/碎片/光环，按 kind 各画一张（96×96） */
  function makeFloaterTexture(kind, colorHex) {
    const S = 96;
    const cv = document.createElement('canvas');
    cv.width = S; cv.height = S;
    const ctx = cv.getContext('2d');
    if (!ctx) return null;
    const cx = S / 2; const cy = S / 2;
    ctx.clearRect(0, 0, S, S);
    const glow = ctx.createRadialGradient(cx, cy, 2, cx, cy, S * 0.5);
    glow.addColorStop(0, hexCss(colorHex, 0.85));
    glow.addColorStop(0.45, hexCss(colorHex, 0.22));
    glow.addColorStop(1, hexCss(colorHex, 0));
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, S, S);

    ctx.strokeStyle = hexCss(colorHex, 0.95);
    ctx.fillStyle = hexCss(colorHex, 0.55);
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    if (kind === 'note') {
      // 音符：实心符头 + 符干
      ctx.ellipse(cx - 6, cy + 16, 11, 8, -0.4, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(cx + 4, cy + 14);
      ctx.lineTo(cx + 4, cy - 22);
      ctx.stroke();
    } else if (kind === 'ring') {
      ctx.arc(cx, cy, S * 0.30, 0, Math.PI * 2);
      ctx.stroke();
    } else if (kind === 'shard') {
      // 碎片：细长菱形
      ctx.moveTo(cx, cy - 26); ctx.lineTo(cx + 11, cy); ctx.lineTo(cx, cy + 26); ctx.lineTo(cx - 11, cy);
      ctx.closePath(); ctx.fill(); ctx.stroke();
    } else {
      // 水晶：六边形切面轮廓
      for (let i = 0; i < 6; i++) {
        const a = (Math.PI / 3) * i - Math.PI / 2;
        const px = cx + Math.cos(a) * 24; const py = cy + Math.sin(a) * 26;
        if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
      }
      ctx.closePath(); ctx.fill(); ctx.stroke();
    }
    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  }

  /**
   * 取/建一个共享材质。**优先写真图（art 的 ui2_obj_*.png），缺图回退程序化形状。**
   *
   * task-26：art 的 6 张贴图已到货（manifest 的 floaters），用户点名要"音符、陨石、枯树"之类
   * 的具体物件，所以这里按 FLOATERS 的 id 去 manifest 查文件：
   *   · manifest 里有 → TextureLoader 加载真图（同 file 共享一张贴图，6 张图服务 8 个 billboard）
   *   · 没有 / 加载失败 → 保持程序化水晶/音符（**不抛错、不黑屏**）
   * 材质键 = fdef.id + tier + color：同一 id 的 8 个里只有两档透明度，材质实例数 ≤ 12。
   */
  function floaterMat(fdef, tier, colorHex) {
    const key = fdef.id + ':' + tier + ':' + colorHex;
    let m = floaterMats.get(key);
    if (m) return m;
    const proceduralMap = makeFloaterTexture(fdef.kind, colorHex);
    m = new THREE.MeshBasicMaterial({
      map: proceduralMap,
      transparent: true,
      opacity: tier,
      depthWrite: false,
      fog: false,
      toneMapped: false,
      // 本体保留 DoubleSide（art 建议 glow 用默认 FrontSide，我采纳在 glow 层）。
      // 本体这里的理由很具体：干扰效果会做镜像（render 里 camera.scale.x 在 1 ↔ -1 之间插值），
      // 负行列式会翻转三角面绕序 → 用 FrontSide 的话 billboard 会在翻转瞬间被背面剔除**整个消失**。
      // 本体是普通混合，背面重画一次只是覆盖（不会双倍加亮），所以双面更安全。
      side: THREE.DoubleSide,
    });
    // 记录"当前 map 是不是程序化产物"，释放时据此决定要不要 dispose（真图是共享缓存，不能乱销毁）
    m.userData.proceduralMap = true;
    // 真图可用就异步换上去（失败静默保留程序化）
    const realFile = manifestFloaterFile(sceneManifest, fdef.id);
    if (realFile) {
      const cached = floaterTexCache.get(realFile);
      if (cached) {
        m.map = cached;
        m.userData.proceduralMap = false;
        proceduralMap.dispose();
        m.needsUpdate = true;
      } else {
        try {
          const gen = ++floaterTexGen;
          new THREE.TextureLoader().load(realFile, (t) => {
            t.colorSpace = THREE.SRGBColorSpace;
            floaterTexCache.set(realFile, t);
            // 防竞态：这期间可能换了预设、材质已废弃
            if (gen > 0 && floaterMats.get(key) === m) {
              m.map = t;
              m.userData.proceduralMap = false;
              m.needsUpdate = true;
            }
          }, undefined, () => { /* 加载失败：保留程序化贴图，不报错 */ });
        } catch (e) { /* 忽略 */ }
      }
    }
    floaterMats.set(key, m);
    return m;
  }

  /** 释放并清空共享材质池（换预设时颜色变了，旧材质不能复用，否则染色停留在上一套） */
  function clearFloaterMats() {
    for (const m of floaterMats.values()) {
      try {
        // 只 dispose 程序化贴图；真图在 floaterTexCache 里跨预设共享，留到 dispose() 统一释放
        if (m.map && m.userData.proceduralMap) m.map.dispose();
        m.dispose();
      } catch (e) { /* 忽略 */ }
    }
    floaterMats.clear();
  }

  /** 按预设重建漂浮物（位置/材质/染色都随预设变，但数量固定 FLOATER_N 个） */
  function buildFloaters(preset) {
    for (const f of floaters) {
      backdropGroup.remove(f.mesh);
      if (f.glow) {
        backdropGroup.remove(f.glow);
        // glow 材质是每个漂浮物各自 new 的（不进 floaterMats 池），必须在这里释放，
        // 否则每次换预设都会漏 2 个材质。贴图在 glowTexCache 里共享，留给 dispose() 统一释放。
        try { f.glow.material.dispose(); } catch (e) { /* 忽略 */ }
      }
    }
    floaters.length = 0;
    clearFloaterMats();                       // ★ 颜色随预设变，必须重建材质（缓存键里带颜色也无所谓）
    const rnd = makeRng((preset && preset.id ? preset.id : 'stage') + ':floaters');
    // 预设染色与三强调色混合，让漂浮物有"这套背景的色调"
    const palette = [preset.tint, 0xffc46b, 0x58e6d9, 0xa98cff, preset.tint];
    // 素材选取：6 种轮着用。
    // （曾经为 "vinyl_frag × stage 只有 ΔL 9.1" 做过避让；art 已交付 glow 垫片，
    //  该组合 ΔL 提升到 64.1，所以避让取消 —— 见下面的 glow 层。）
    const defs = FLOATERS;
    for (let i = 0; i < FLOATER_N; i++) {
      // 8 个 billboard 轮着用素材（art 的 crystal/note/note_beam/meteor/deadtree/vinyl_frag）
      const fdef = defs[i % defs.length];
      const tier = i % 2 === 0 ? 0.34 : 0.52;      // 两档透明度（0.25~0.6 区间内）
      const color = palette[i % palette.length];
      const scale = (0.55 + rnd() * 0.85) * (fdef.w || 1);   // 0.55~1.4 单位 × 素材建议尺寸
      const mesh = new THREE.Mesh(floaterGeo, floaterMat(fdef, tier, color));
      const x = (rnd() * 2 - 1) * 14;              // ±14
      const y = 1 + rnd() * 8;                     // 1~9
      const z = -6 - rnd() * 18;                   // -6~-24
      mesh.position.set(x, y, z);
      mesh.scale.setScalar(scale);
      mesh.renderOrder = -80;
      mesh.frustumCulled = true;
      backdropGroup.add(mesh);

      // ---- 外发光垫片（task-26b，art 预烘的 <name>_glow.png）----
      // 四条硬规则（art + Lead 都强调过）：
      //   ① glow 是**第二层，垫在本体后面**；本体贴图不换；
      //   ② **本体材质绝不用 AdditiveBlending**（对近黑贴图是反效果，会更看不见）；只有 glow 层用；
      //   ③ glow 与本体 **同 scale**（不要放大）—— art 的 glow 贴图是做 `blur(dilate(A)) − A` 的，
      //      **本体区域本身全透明**、光晕半径已经烘进贴图里。按中心放大 6% 会把这个"透明洞"
      //      一起放大，于是本体外出现一圈"没有光晕的死带"，看起来像错位的影子。
      //      art 实测 vinyl_frag：scale 1.00 光晕峰值在距本体 3px；1.06 时峰值被推到 18px、
      //      2~10px 区间亮度从 150 掉到 9。想更宽的光晕要重烘贴图，不是撑 scale。
      //   ④ glow 的 alpha 极值不含 255（软光晕设计），别用"必须含 255"的断言去验它。
      let glowMesh = null;
      const glowFile = manifestFloaterGlowFile(sceneManifest, fdef.id);
      if (glowFile) {
        const gm = new THREE.MeshBasicMaterial({
          map: glowTexFor(glowFile),
          transparent: true,
          opacity: Math.min(0.6, tier * 1.15),   // 光晕比本体略实一点点
          blending: THREE.AdditiveBlending,      // 只有光晕层用加法
          depthWrite: false,
          fog: false,
          toneMapped: false,
          // 不设 side：默认 FrontSide。billboard 始终朝相机，DoubleSide 在加法混合下
          // 万一看到背面会**双倍加亮**，反而失真。
        });
        glowMesh = new THREE.Mesh(floaterGeo, gm);
        glowMesh.position.copy(mesh.position);
        glowMesh.scale.setScalar(scale);         // ★ 与本体同 scale（见上面 ③）
        glowMesh.renderOrder = -81;              // 比本体更早画 = 在本体后面
        glowMesh.frustumCulled = true;
        backdropGroup.add(glowMesh);
      }

      floaters.push({
        id: fdef.id,                          // 记真实素材 id（不靠下标反推）
        mesh,
        glow: glowMesh,                       // 外发光层（可为 null）
        baseY: y,
        amp: 0.10 + rnd() * 0.16,            // 浮动幅度 ≤0.26（4s 内，红线 ≤0.3）
        spd: 0.35 + rnd() * 0.5,             // 角速度
        phase: rnd() * Math.PI * 2,
        spin: (rnd() * 2 - 1) * 0.09,        // 极慢自转（rad/s）
      });
    }
  }

  /**
   * 把背景板/雾片按当前相机 FOV 缩放，保证任意宽高比都铺满视野。
   * 用相机参数推导而不是写死尺寸：窗口拉窄时 camera.fov 会变大（HFOV 固定），
   * 写死 40×24 在极端比例下会露边。
   */
  function fitBackdrop() {
    // 用背景板**当前实际 z** 而不是常量 BG_Z：诊断口可以把板子挪近来验证"距离/雾距"假说
    const d = Math.abs(camera.position.z - bgMesh.position.z);   // 相机到背景板的距离
    const vHalf = Math.tan(((camera.fov || 56) * Math.PI) / 360) * d;
    const hHalf = vHalf * Math.max(0.35, camera.aspect || 16 / 9);
    const needW = hHalf * 2 * 1.16;                      // 16% 余量，防翻转/裁切露边
    const needH = vHalf * 2 * 1.16;
    bgMesh.scale.set(needW, needH, 1);
    // 薄幕与背景板同覆盖（同宽同高、同中心高度），保证渐变按上屏纵向位置对齐
    veilMesh.scale.set(needW, needH, 1);
    veilMesh.position.y = BG_Y;
    // 雾片：宽度略宽于视野，高度只要盖住"地平线到地面远端"这一段
    if (hazeMeshes[0]) {
      hazeMeshes[0].scale.set(needW * 1.06, Math.max(6, needH * 0.22), 1);
      hazeMeshes[0].position.y = Math.max(1.6, needH * 0.03);
    }
  }

  /**
   * 应用一个背景预设：贴图、雾色、清屏色、雾的远近平面、漂浮物。
   * 未知 id 退回当前/默认预设，**不抛错**（任务契约）。
   */
  function applyBackdrop(id, opts2 = {}) {
    const preset = backdropById(id) || backdropById(currentBackdropId) || BACKDROPS[0];
    currentBackdrop = preset;
    currentBackdropId = preset.id;

    // ① 贴图策略（2026-11-18 修：切换时**不要**先降级成程序化渐变）
    //   旧实现在这里无条件 `bgMat.map = null; vertexColors = true`，然后异步加载真图。
    //   后果有两个，都是真问题：
    //     · 用户可见：切背景时有 ~1 秒"变暗再亮"的闪跳（程序化渐变整体比 art 图暗）；
    //     · 验收可见：V12 切完等 1100ms 就截图，量到的是程序化渐变（26.66），
    //       与"current"(已加载好的真图 35.78) 差 9 个亮度点 —— 会被判"背景太黑"。
    //   现在的规则：**有真素材就保持当前画面不动直到新图就绪**；只有确实没有真素材
    //   （manifest 没登记 / 加载失败）才退回程序化渐变。
    const realFile = manifestBackdropFile(sceneManifest, preset.id);
    if (!realFile) {
      // 没有真素材：用程序化顶点色渐变（这是设计好的兜底，不是错误）
      bgMat.map = null;
      bgMat.vertexColors = true;
      applySkyVertexColors(preset);
      bgMat.needsUpdate = true;
    } else {
      // 有真素材：命中缓存就同步换（无闪烁）；否则保持当前 map，等新图到了再换
      const cached = bgTexCache.get(realFile);
      if (cached) {
        bgMat.map = cached;
        bgMat.vertexColors = false;
        bgMat.needsUpdate = true;
      } else {
        if (!bgMat.map) {
          // 首次（还什么都没有）→ 先用程序化渐变占位，避免纯 clearColor 的黑场
          bgMat.vertexColors = true;
          applySkyVertexColors(preset);
          bgMat.needsUpdate = true;
        }
        try {
          new THREE.TextureLoader().load(realFile, (t) => {
            t.colorSpace = THREE.SRGBColorSpace;
            bgTexCache.set(realFile, t);
            // 防竞态：期间预设可能又被切走了；只接受"当前预设"的图
            if (currentBackdrop && currentBackdrop.id === preset.id) {
              bgMat.map = t;
              bgMat.vertexColors = false;
              bgMat.needsUpdate = true;
            }
          }, undefined, () => { /* 加载失败：保持当前画面（首次则是程序化），不报错 */ });
        } catch (e) { /* 忽略：保持当前画面 */ }
      }
    }

    // ③ 雾片贴图（随预设换色）
    for (let i = 0; i < hazeMats.length; i++) {
      const old = hazeMats[i].map;
      hazeMats[i].map = makeHazeTexture(preset, false);
      hazeMats[i].needsUpdate = true;
      if (old) { try { old.dispose(); } catch (e) { /* 忽略 */ } }
    }

    // ④ 雾与清屏联动（这是"背景预设"的核心语义）
    const far = Number.isFinite(preset.far) ? preset.far : 42;
    scene.fog.color.setHex(preset.fog);
    scene.fog.near = 6;
    scene.fog.far = far;
    renderer.setClearColor(preset.clear, 1);

    buildFloaters(preset);
    fitBackdrop();
    // 成功：只更新"最近成功时刻"，**不清空 lastError**（见上方注释的设计理由）
    lastSuccessAt = Date.now();
    backdropSuccessCount++;
    if (!opts2.silent) {
      // 诊断可见：便于 QA 断言"当前到底是哪套背景"
      console.log('[舞台背景] ' + preset.id + '（雾 far=' + far + ' / 清屏 #'
        + preset.clear.toString(16) + ' / ' + (realFile ? '贴图' : '程序化渐变') + '）');
    }
    return preset.id;
  }


  // ---------- 灯光 ----------
  scene.add(new THREE.AmbientLight(0x8899ff, 0.55));
  const key = new THREE.DirectionalLight(0xffffff, 1.1);
  key.position.set(2, 6, 4);
  scene.add(key);
  const rim = new THREE.PointLight(0x5b6cff, 12, 18);
  rim.position.set(0, 1.4, 1.2);
  scene.add(rim);

  // ---------- 舞台地面与轨道 ----------
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(16, 30),
    new THREE.MeshStandardMaterial({ color: 0x0d1024, roughness: 0.9, metalness: 0.1 })
  );
  floor.rotation.x = -Math.PI / 2;
  floor.position.set(0, -0.02, -4);
  scene.add(floor);

  const laneStripes = [];
  for (let i = 0; i < 4; i++) {
    const g = new THREE.PlaneGeometry(1.28, 24);
    const m = new THREE.MeshStandardMaterial({
      color: 0x121a3a, roughness: 0.6, metalness: 0.2,
      emissive: 0x1b2550, emissiveIntensity: 0.35,
      transparent: true, opacity: 0.92,
    });
    const strip = new THREE.Mesh(g, m);
    strip.rotation.x = -Math.PI / 2;
    strip.position.set(LANE_X[i], 0.005, -3.8);
    scene.add(strip);
    laneStripes.push({ mesh: strip, mat: m, flash: 0, highlight: false });
  }

  // 轨距分隔线
  for (let i = 0; i <= 4; i++) {
    const x = (i === 0 ? -3.2 : i === 4 ? 3.2 : (LANE_X[i - 1] + LANE_X[i]) / 2);
    const line = new THREE.Mesh(
      new THREE.BoxGeometry(0.02, 0.01, 24),
      new THREE.MeshBasicMaterial({ color: 0x3a4b8f, transparent: true, opacity: 0.55 })
    );
    line.position.set(x, 0.01, -3.8);
    scene.add(line);
  }

  // 判定面（贯穿 4 轨的亮条）
  const judgeBar = new THREE.Mesh(
    new THREE.BoxGeometry(6.9, 0.04, 0.16),
    new THREE.MeshBasicMaterial({ color: 0x8ea2ff })
  );
  judgeBar.position.set(0, 0.02, 0);
  scene.add(judgeBar);
  const judgeGlow = new THREE.Mesh(
    new THREE.PlaneGeometry(6.9, 1.0),
    new THREE.MeshBasicMaterial({ color: 0x5b6cff, transparent: true, opacity: 0.18 })
  );
  judgeGlow.rotation.x = -Math.PI / 2;
  judgeGlow.position.set(0, 0.008, 0);
  scene.add(judgeGlow);

  // ============================================================
  // 音符造型：四套可切换（gem/music/star/crystal）
  // ============================================================
  function starGeo(rOut = 0.34, rIn = 0.15, depth = 0.16) {
    const shape = new THREE.Shape();
    for (let i = 0; i < 10; i++) {
      const r = i % 2 === 0 ? rOut : rIn;
      const a = (i / 10) * Math.PI * 2 - Math.PI / 2;
      const x = Math.cos(a) * r, y = Math.sin(a) * r;
      if (i === 0) shape.moveTo(x, y); else shape.lineTo(x, y);
    }
    shape.closePath();
    const g = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: false });
    g.center();
    return g;
  }

  const stdMat = (color, extra = {}) => new THREE.MeshStandardMaterial({
    color, emissive: color, emissiveIntensity: 0.8, roughness: 0.25, metalness: 0.4, ...extra,
  });
  const haloMat = (color, opacity = 0.16) => new THREE.MeshBasicMaterial({ color, transparent: true, opacity });

  /** 立体音符 ♪：符头(椭球)+符杆(圆柱)+符尾(小旗) */
  function makeEighthNote(color) {
    const g = new THREE.Group();
    const headMat = stdMat(color);
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.2, 14, 10), headMat);
    head.scale.set(1.15, 0.85, 0.7);
    head.rotation.z = -0.35;
    const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.62, 8), headMat);
    stem.position.set(0.2, 0.3, 0);
    const flag = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.14, 0.045), headMat);
    flag.position.set(0.3, 0.56, 0);
    flag.rotation.z = -0.5;
    const halo = new THREE.Mesh(new THREE.SphereGeometry(0.46, 12, 10), haloMat(color));
    g.add(head, stem, flag, halo);
    return g;
  }

  function buildFactories(style) {
    switch (style) {
      case 'star':
        return {
          tap() {
            const g = new THREE.Group();
            const core = new THREE.Mesh(starGeo(), stdMat(NOTE_COLORS.tap));
            const halo = new THREE.Mesh(new THREE.SphereGeometry(0.44, 12, 10), haloMat(NOTE_COLORS.tap));
            g.add(core, halo);
            g.userData.core = core;
            return g;
          },
          hold() {
            const g = new THREE.Group();
            const core = new THREE.Mesh(starGeo(0.3, 0.13, 0.14), stdMat(NOTE_COLORS.hold, { emissiveIntensity: 0.7 }));
            const tail = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.12, 1), haloMat(NOTE_COLORS.hold, 0.5));
            tail.position.y = -0.2;
            g.add(core, tail);
            g.userData.tail = tail;
            return g;
          },
          slide: defaultSlide,
          flick: defaultFlick,
        };
      case 'crystal':
        return {
          tap() {
            const g = new THREE.Group();
            const core = new THREE.Mesh(new THREE.IcosahedronGeometry(0.34, 0), stdMat(NOTE_COLORS.tap, { metalness: 0.7, roughness: 0.15 }));
            const halo = new THREE.Mesh(new THREE.SphereGeometry(0.44, 12, 10), haloMat(NOTE_COLORS.tap));
            g.add(core, halo);
            return g;
          },
          hold() {
            const g = new THREE.Group();
            const core = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.24, 0.5, 6), stdMat(NOTE_COLORS.hold, { metalness: 0.7, roughness: 0.15 }));
            const tail = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.13, 1, 6), haloMat(NOTE_COLORS.hold, 0.5));
            tail.rotation.x = Math.PI / 2;
            g.add(core, tail);
            g.userData.tail = tail;
            return g;
          },
          slide: defaultSlide,
          flick: defaultFlick,
        };
      case 'music':
        return {
          tap: () => makeEighthNote(NOTE_COLORS.tap),
          hold() {
            const g = new THREE.Group();
            const note = makeEighthNote(NOTE_COLORS.hold);
            const tail = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.12, 1), haloMat(NOTE_COLORS.hold, 0.5));
            tail.position.y = -0.3;
            g.add(note, tail);
            g.userData.tail = tail;
            return g;
          },
          slide: defaultSlide,
          flick: defaultFlick,
        };
      case 'gem':
      default:
        return {
          tap() {
            const g = new THREE.Group();
            const core = new THREE.Mesh(new THREE.OctahedronGeometry(0.32, 0), stdMat(NOTE_COLORS.tap, { emissiveIntensity: 0.85 }));
            const halo = new THREE.Mesh(new THREE.SphereGeometry(0.44, 12, 10), haloMat(NOTE_COLORS.tap));
            g.add(core, halo);
            return g;
          },
          hold() {
            const g = new THREE.Group();
            const core = new THREE.Mesh(new THREE.BoxGeometry(0.52, 0.5, 0.22), stdMat(NOTE_COLORS.hold, { emissiveIntensity: 0.7, metalness: 0.2 }));
            const tail = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.12, 1), haloMat(NOTE_COLORS.hold, 0.5));
            tail.position.y = -0.2;
            g.add(core, tail);
            g.userData.tail = tail;
            return g;
          },
          slide: defaultSlide,
          flick: defaultFlick,
        };
    }
  }

  function defaultSlide() {
    const g = new THREE.Group();
    const core = new THREE.Mesh(
      new THREE.ConeGeometry(0.3, 0.62, 4),
      stdMat(NOTE_COLORS.slide, { metalness: 0.35 })
    );
    g.add(core);
    g.userData.core = core;
    return g;
  }

  /** Flick：四角星核心 + 一个指向方向的箭头翼，紫色，和粉色 Slide 明显区分 */
  function defaultFlick() {
    const g = new THREE.Group();
    const coreMesh = new THREE.Mesh(starGeo(0.3, 0.12, 0.14), stdMat(NOTE_COLORS.flick, { metalness: 0.5 }));
    const arrow = new THREE.Mesh(new THREE.ConeGeometry(0.16, 0.34, 3), stdMat(NOTE_COLORS.flick, { emissiveIntensity: 1.1 }));
    arrow.position.y = 0.34;   // 箭头在上方，配合外面 setChart 的 rotation.z 指向目标方向
    const halo = new THREE.Mesh(new THREE.SphereGeometry(0.46, 12, 10), haloMat(NOTE_COLORS.flick));
    g.add(coreMesh, arrow, halo);
    g.userData.core = coreMesh;
    return g;
  }

  // ---------- 音符对象池 ----------
  const noteGroup = new THREE.Group();
  scene.add(noteGroup);
  let factories = buildFactories(opts.noteStyle || (typeof localStorage !== 'undefined' && localStorage.getItem('bn_note_style')) || 'music');
  let noteStyle = opts.noteStyle || (typeof localStorage !== 'undefined' && localStorage.getItem('bn_note_style')) || 'music';
  const pools = { tap: [], hold: [], slide: [], flick: [] };
  let noteMeshes = [];
  let lastNotes = [];

  function acquire(kind) {
    const pool = pools[kind];
    const m = pool.pop() || factories[kind]();
    m.visible = true;
    noteGroup.add(m);
    return m;
  }
  function releaseAll() {
    noteMeshes.forEach(({ mesh, kind }) => {
      mesh.visible = false;
      noteGroup.remove(mesh);
      pools[kind].push(mesh);
    });
    noteMeshes = [];
  }

  /** 换谱：重建音符对象 */
  function setChart(notes) {
    lastNotes = notes;
    releaseAll();
    for (const n of notes) {
      const kind = n.type === 'hold' ? 'hold' : n.type === 'slide' ? 'slide' : n.type === 'flick' ? 'flick' : 'tap';
      const mesh = acquire(kind);
      mesh.userData.note = n;
      if (kind === 'slide' || kind === 'flick') {
        const dir = String(n.direction || 'any');
        // 方向 → 旋转（把"尖端/箭头"指向该方向）
        const rot = { up: 0, right: Math.PI / 2, down: Math.PI, left: -Math.PI / 2 }[dir] ?? 0;
        mesh.rotation.z = rot;
      }
      noteMeshes.push({ mesh, kind, note: n });
    }
  }

  /** 换音符造型：清池重建（保留谱面） */
  function setNoteStyle(style) {
    if (!buildFactories(style)) return;
    noteStyle = style;
    if (typeof localStorage !== 'undefined') localStorage.setItem('bn_note_style', style);
    releaseAll();
    pools.tap = []; pools.hold = []; pools.slide = []; pools.flick = [];
    factories = buildFactories(style);
    if (lastNotes.length) setChart(lastNotes);
  }

  // ---------- 命中环池 ----------
  const ringGeo = new THREE.RingGeometry(0.3, 0.4, 24);
  const rings = [];
  for (let i = 0; i < 20; i++) {
    const m = new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial({ color: 0xffd166, transparent: true, opacity: 0, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false }));
    m.rotation.x = -Math.PI / 2;
    m.position.y = 0.03;
    m.visible = false;
    scene.add(m);
    rings.push({ mesh: m, born: 0, lane: 0, color: 0xffd166 });
  }
  function spawnRing(lane, grade, now) {
    const r = rings.find((x) => !x.mesh.visible) || rings[0];
    const color = grade === 'Perfect' ? 0xffd166 : grade === 'Good' ? 0x06d6a0 : 0xef476f;
    r.mesh.material.color.setHex(color);
    r.mesh.position.x = LANE_X[lane] || 0;
    r.mesh.visible = true;
    r.born = now;
    r.lane = lane;
  }

  // ---------- 拍点线池 ----------
  const beatLines = [];
  for (let i = 0; i < 14; i++) {
    const m = new THREE.Mesh(
      new THREE.PlaneGeometry(6.6, 0.06),
      new THREE.MeshBasicMaterial({ color: 0x5b6cff, transparent: true, opacity: 0.25 })
    );
    m.rotation.x = -Math.PI / 2;
    m.position.y = 0.012;
    m.visible = false;
    scene.add(m);
    beatLines.push(m);
  }

  // ============================================================
  // 台上角色（chibi Q 版律析 / CC0 机器人，接口统一）
  // ============================================================
  const npcRoot = new THREE.Group();
  npcRoot.position.set(-3.35, 0, -2.6);   // 视野内左侧（横向视野已按 54° 锁定）
  scene.add(npcRoot);

  const charSkin = opts.charSkin || (typeof localStorage !== 'undefined' && localStorage.getItem('bn_char_skin')) || 'chibi';
  let charApi = null;       // 统一接口 { setEmotion, syncMood, setAction, trigger, react, update }
  let robotMixer = null;

  let chibiObj = null;      // Q 版根节点（换成外部模型时隐藏）
  let robotObj = null;      // 机器人根节点（同上）

  function attachChibi() {
    const c = createChibiGirl();
    chibiObj = c.root;
    npcRoot.add(c.root);
    charApi = c;
  }

  function attachRobot(gltf) {
    const obj = gltf.scene;
    robotObj = obj;
    const box = new THREE.Box3().setFromObject(obj);
    const size = box.getSize(new THREE.Vector3());
    const scale = 2.4 / Math.max(size.y || 1, 0.001);
    obj.scale.setScalar(scale);
    const box2 = new THREE.Box3().setFromObject(obj);
    obj.position.y -= box2.min.y;
    npcRoot.add(obj);

    robotMixer = new THREE.AnimationMixer(obj);
    const clips = {};
    for (const clip of gltf.animations) clips[clip.name] = robotMixer.clipAction(clip);
    let current = null;
    const play = (name, { loop = true, fade = 0.25 } = {}) => {
      const next = clips[name];
      if (!next) return null;
      if (current === next && loop) return next;
      next.reset();
      next.setLoop(loop ? THREE.LoopRepeat : THREE.LoopOnce, Infinity);
      next.clampWhenFinished = !loop;
      if (current && current !== next) current.crossFadeTo(next, fade, false);
      next.play();
      current = next;
      return next;
    };
    // 情绪/动作 → 动画剪辑映射（RobotExpressive 自带：Idle/Walk/Run/Dance/Death/Sitting/Standing/Jump/Yes/No/Wave/Punch/ThumbsUp）
    const EMO = { happy: 'Dance', sad: 'Sitting', angry: 'No', surprised: 'Jump', smug: 'Standing', neutral: 'Idle' };
    const ACT = { idle: 'Idle', bounce: 'Dance', sway: 'Walk', wave: 'Wave', tremble: 'No' };
    const SHOT = { spin: 'Jump', jump: 'Jump', nod: 'Yes' };
    let moodTimer = null;
    charApi = {
      setEmotion(name) {
        const clip = EMO[name];
        if (!clip) return;
        play(clip, { loop: clip === 'Dance' || clip === 'Sitting' });
        clearTimeout(moodTimer);
        moodTimer = setTimeout(() => play('Idle'), 2600);
      },
      syncMood() {},
      setAction(name) { play(ACT[name] || 'Idle'); },
      trigger(name) { play(SHOT[name] || 'Jump', { loop: false }); clearTimeout(moodTimer); moodTimer = setTimeout(() => play('Idle'), 1400); },
      react(event) {
        const M = {
          perfect_run: 'Dance', miss: 'No', praise: 'ThumbsUp', warn: 'No', tease: 'Punch',
          steal: 'Jump', shield: 'Wave', deny: 'No', clear: 'Dance', fail: 'Death',
          greet: 'Wave', tutorial: 'Wave',
        };
        play(M[event] || 'Wave', { loop: false });
        clearTimeout(moodTimer);
        moodTimer = setTimeout(() => play('Idle'), event === 'fail' ? 3600 : 1800);
      },
      update(t, dt) { robotMixer && robotMixer.update(dt); },
    };
    play('Idle');
  }

  if (charSkin === 'robot') {
    try {
      await new Promise((resolve) => {
        new GLTFLoader().load('./models/RobotExpressive.glb',
          (gltf) => { attachRobot(gltf); resolve(); },
          undefined,
          () => { attachChibi(); resolve(); });   // 加载失败回落 Q 版
      });
    } catch (e) { attachChibi(); }
  } else {
    attachChibi();
  }

  // ============================================================
  // 外部 GLB 角色（Aholo / Lux3D 生成的静态模型）
  // 这些模型没有骨骼与动画剪辑，因此用"程序化位移"驱动：
  // 呼吸浮动 + 反应倾斜（react 时给一个脉冲，随后衰减）。
  // 接口与 charApi 完全一致，所以 render() 里的调用无需改动。
  // ============================================================
  const modelRoot = new THREE.Group();
  modelRoot.visible = false;
  npcRoot.add(modelRoot);
  let modelApi = null;         // 外部模型的动作接口
  let prevCharApi = null;      // 换模型前的 charApi（可回退）
  let currentModelUrl = null;
  let charMixer = null;        // 外部模型的骨骼动画混合器（有 clips 时才有）
  let charClips = [];          // [{ name, action }]
  let hasSkeletalAnim = false;

  /**
   * 切换外部模型的骨骼动画（按 clip 名或索引）。
   * 用于探索模式里"待机/说话/行走/攀爬"的切换。
   * @param {string|number} which clip 名或索引
   * @param {boolean} fade 是否淡入（默认 true）
   */
  function playCharClip(which, fade = true) {
    if (!charMixer || !charClips.length) return false;
    let idx = -1;
    if (typeof which === 'number') idx = which;
    else idx = charClips.findIndex((c) => c.name === which);
    if (idx < 0 || idx >= charClips.length) idx = 0;
    const target = charClips[idx];
    for (const c of charClips) {
      if (c === target) {
        c.action.reset();
        c.action.setEffectiveWeight(1);
        c.action.play();
      } else if (fade) {
        c.action.fadeOut(0.25);
      } else {
        c.action.stop();
      }
    }
    return true;
  }

  /** 当前外部模型的动画信息（诊断用） */
  function getCharAnimInfo() {
    return {
      hasSkeletalAnim,
      clips: charClips.map((c) => c.name),
      playing: charClips.filter((c) => c.action.isRunning()).map((c) => c.name),
    };
  }

  function buildModelApi() {
    let tilt = 0, pulse = 0;
    return {
      setEmotion(name) {
        // 无骨骼：仅用一个轻微前倾表示"注意/情绪变化"
        pulse = name === 'angry' ? 0.34 : name === 'sad' ? -0.18 : 0.16;
      },
      syncMood() {},
      setAction() {},
      trigger() { pulse = 0.28; },
      react(event) {
        const M = {
          perfect_run: 0.30, clear: 0.36, greet: 0.22, praise: 0.26,
          tease: 0.18, steal: 0.24, shield: 0.20, tutorial: 0.22,
          miss: -0.16, warn: -0.12, deny: -0.14, fail: -0.30,
        };
        pulse = M[event] !== undefined ? M[event] : 0.20;
      },
      update(t) {
        // 呼吸：上下浮动 2cm；倾斜：脉冲驱动，指数衰减
        modelRoot.position.y = Math.sin(t * 1.5) * 0.022;
        modelRoot.rotation.x = Math.sin(t * 0.85) * 0.015 - pulse * 0.35;
        modelRoot.rotation.z = Math.sin(t * 1.1) * 0.012;
        pulse *= 0.93;
        if (Math.abs(pulse) < 0.002) pulse = 0;
      },
    };
  }

  /**
   * 加载任意 GLB 作为台上角色（失败返回 false，且保留原角色不报错）。
   * 若模型自带骨骼动画（Aholo auto-rig + retarget 的产物），会自动循环播放第一条。
   * @returns {Promise<boolean>}
   */
  async function setCharacterFromUrl(url) {
    if (!url || url === currentModelUrl) return !!url;
    let gltf;
    try {
      gltf = await new Promise((resolve, reject) => {
        new GLTFLoader().load(url, resolve, undefined, reject);
      });
    } catch (e) {
      console.warn('[3D] 角色模型加载失败，保留原角色：', url, e && e.message);
      return false;
    }
    try {
      const obj = gltf.scene;
      // 归一化：高度 2.4、水平居中、脚底贴 y=0、朝向 -Z（three.js 相机默认朝 -Z 看）
      const box = new THREE.Box3().setFromObject(obj);
      const size = box.getSize(new THREE.Vector3());
      const scale = 2.4 / Math.max(size.y || 1, 0.001);
      obj.scale.setScalar(scale);
      const box2 = new THREE.Box3().setFromObject(obj);
      obj.position.x -= (box2.min.x + box2.max.x) / 2;
      obj.position.z -= (box2.min.z + box2.max.z) / 2;
      obj.position.y -= box2.min.y;

      // 清掉旧模型
      while (modelRoot.children.length) modelRoot.remove(modelRoot.children[0]);
      modelRoot.add(obj);
      modelRoot.visible = true;

      // ---- 骨骼动画：模型自带 clips 就自动循环播放 ----
      // Aholo auto-rig + retarget 产出的 GLB 含 skins 与 1 条 clip（animation_1）。
      // 没有 clip 时保持原样（靠程序化呼吸/倾斜驱动，见 buildModelApi）。
      if (charMixer) {
        try { charMixer.stopAllAction(); } catch (e) { /* 忽略 */ }
        charMixer = null;
      }
      charClips = [];
      if (gltf.animations && gltf.animations.length) {
        charMixer = new THREE.AnimationMixer(obj);
        for (const clip of gltf.animations) {
          const action = charMixer.clipAction(clip);
          action.setLoop(THREE.LoopRepeat, Infinity);
          action.clampWhenFinished = false;
          charClips.push({ name: clip.name, action });
        }
        // 默认播第一条
        try { charClips[0].action.play(); } catch (e) { /* 忽略 */ }
        hasSkeletalAnim = true;
      } else {
        hasSkeletalAnim = false;
      }

      if (chibiObj) chibiObj.visible = false;
      if (robotObj) robotObj.visible = false;

      if (!modelApi) modelApi = buildModelApi();
      if (!prevCharApi) prevCharApi = charApi;
      charApi = modelApi;
      currentModelUrl = url;
      return true;
    } catch (e) {
      console.warn('[3D] 角色模型处理失败：', e && e.message);
      return false;
    }
  }

  /** 卸载外部模型，回到 Q 版 / 机器人 */
  function clearCharacterModel() {
    modelRoot.visible = false;
    while (modelRoot.children.length) modelRoot.remove(modelRoot.children[0]);
    if (chibiObj) chibiObj.visible = true;
    if (robotObj) robotObj.visible = true;
    if (prevCharApi) charApi = prevCharApi;
    currentModelUrl = null;
  }

  /** 对外：情绪随三维关系值变化（Q 版有效；机器人保持 Idle） */
  function syncMood(state) { charApi && charApi.syncMood && charApi.syncMood(state); }
  /** 对外：事件反应（perfect_run/miss/praise/...见 character.js REACTIONS） */
  function react(event) { charApi && charApi.react && charApi.react(event); }

  /** 教学高亮：让某一轨发光脉动，指引玩家按哪里 */
  function highlightLane(lane, on = true) {
    laneStripes.forEach((s, i) => { s.highlight = on && i === lane; });
  }

  // ---------- 干扰效果状态 ----------
  let dimLevel = 0;        // 0~1
  let exposure = 1;
  let lastNow = performance.now() / 1000;

  function resize(width, height) {
    const aspect = Math.max(0.35, width / height);
    const hfov = (HFOV_DEG * Math.PI) / 180;
    const vfov = 2 * Math.atan(Math.tan(hfov / 2) / aspect);
    camera.fov = Math.min(94, Math.max(28, (vfov * 180) / Math.PI));
    camera.aspect = aspect;
    camera.position.z = 8.5;
    camera.lookAt(0, 0.6, -1.5);
    camera.updateProjectionMatrix();
    renderer.setSize(width, height, false);
    // FOV/宽高比变了 → 背景板必须重新铺满（写死尺寸在极端比例下会露边）
    fitBackdrop();
  }

  /**
   * @param {object} f 帧状态
   *  { songTime, approachMod, paused, hitFlash, hitFlashColor, beatSec, dim, flip }
   */
  function render(f) {
    const now = performance.now() / 1000;
    const dtFrame = Math.min(0.1, now - lastNow);
    lastNow = now;
    const speed = 3.25 * (f.approachMod || 1);   // 单位/秒

    // 轨道 & 音符
    for (const item of noteMeshes) {
      const n = item.note;
      const dt = n.time - f.songTime;
      const z = -dt * speed;
      const x = LANE_X[n.lane] ?? 0;
      const visible = z < 1.2 && z > -Z_FAR - 1.6;
      item.mesh.visible = visible;
      if (!visible) continue;
      item.mesh.position.x = x;
      item.mesh.position.z = z;
      if (item.kind === 'hold') {
        const dur = n.duration || 0;
        const len = Math.max(0.25, dur * speed);
        item.mesh.userData.tail.scale.z = len;
        item.mesh.userData.tail.position.z = -len / 2;
        item.mesh.position.y = 0.45;
      } else {
        item.mesh.position.y = 0.45;
        item.mesh.rotation.y = now * 1.4;
      }
      // 邻近判定面时脉冲
      const near = Math.max(0, 1 - Math.abs(z) / 1.4);
      item.mesh.scale.setScalar(1 + near * 0.18);
    }

    // 拍点线
    const beatSec = f.beatSec || 0.375;
    const firstBeat = Math.round(f.songTime / beatSec) * beatSec;
    for (let i = 0; i < beatLines.length; i++) {
      const t = firstBeat + i * beatSec / 2;
      const z = -(t - f.songTime) * speed;
      const line = beatLines[i];
      if (z > 1 || z < -Z_FAR) { line.visible = false; continue; }
      line.visible = true;
      line.position.z = z;
      line.material.opacity = Math.max(0.04, 0.3 * (1 - Math.abs(z) / Z_FAR));
    }

    // 命中环
    rings.forEach((r) => {
      if (!r.mesh.visible) return;
      const age = now - r.born;
      if (age > 0.45) { r.mesh.visible = false; return; }
      const k = age / 0.45;
      r.mesh.scale.setScalar(1 + k * 2.4);
      r.mesh.material.opacity = (1 - k) * 0.9;
    });

    // 判定条闪色
    if (f.hitFlash > 0) {
      const c = f.hitFlashColor || 0x8ea2ff;
      judgeBar.material.color.setHex(c);
      judgeGlow.material.opacity = 0.18 + f.hitFlash * 0.5;
    } else {
      judgeBar.material.color.setHex(0x8ea2ff);
      judgeGlow.material.opacity = 0.18;
    }

    // 角色：情绪/动作更新（Q 版吃 beatPhase 对齐拍点；机器人吃帧间隔驱动 AnimationMixer）
    const beatPhase = beatSec > 0 ? (((f.songTime / beatSec) % 1) + 1) % 1 : 0;
    if (charApi) charApi.update(now, robotMixer ? dtFrame : beatPhase);

    // 外部模型的骨骼动画（Aholo auto-rig + retarget 产物）
    if (charMixer) {
      try { charMixer.update(dtFrame); } catch (e) { /* 忽略单帧异常 */ }
    }

    // 教学高亮轨：金色脉动；普通状态保持原亮度
    laneStripes.forEach((s, i) => {
      if (s.highlight) {
        s.mat.emissive.setHex(0x8a6a1a);
        s.mat.emissiveIntensity = 0.7 + Math.sin(now * 6) * 0.35;
      } else {
        s.mat.emissive.setHex(0x1b2550);
        s.mat.emissiveIntensity = 0.35 * exposure;
      }
    });

    // 干扰：调暗（压低整体亮度）
    dimLevel += ((f.dim ? 1 : 0) - dimLevel) * 0.08;
    const target = 1 - dimLevel * 0.72;
    if (Math.abs(target - exposure) > 0.01) {
      exposure = target;
      key.intensity = 1.1 * exposure;
      scene.children.forEach((o) => {
        if (o.isPointLight) o.intensity = 12 * exposure;
      });
    }

    // 干扰：镜像（相机绕 y 轴翻转，玩家左右键的"直觉"被打乱）
    const flip = !!f.flip;
    const targetX = flip ? -1 : 1;
    camera.scale.x += (targetX - camera.scale.x) * 0.12;
    camera.lookAt(0, 0.5, -1.8);

    // 雾色跟随当前背景预设（task-15）：暂停时按 55% 压暗，保留"时间停住"的观感。
    // 以前这里写死 0x05060c / 0x07080f，导致预设形同虚设。
    // ★ 空值保护：诊断口可以临时把 scene.fog 置 null 做亮度归因，这里不能因此每帧抛错。
    if (scene.fog) {
      const presetFog = currentBackdrop ? currentBackdrop.fog : 0x07080f;
      scene.fog.color.setHex(f.paused ? dimHex(presetFog, 0.55) : presetFog);
    }

    // 漂浮物：极慢浮动 + 极慢自转（幅度 ≤0.26 单位 / 4s，不抢音轨视线）
    for (const fl of floaters) {
      const m = fl.mesh;
      m.position.y = fl.baseY + Math.sin(now * fl.spd + fl.phase) * fl.amp;
      m.quaternion.copy(camera.quaternion);      // billboard：始终朝向相机
      m.rotateZ(fl.spin * now);                  // 极慢自转（每帧叠加在朝向之后）
      // 外发光层跟着本体走（位置/朝向/自转一致，只是略大一点垫在后面）
      if (fl.glow) {
        fl.glow.position.copy(m.position);
        fl.glow.quaternion.copy(m.quaternion);
      }
    }

    renderer.render(scene, camera);
  }

  /** 判定面在屏幕上的位置（用于把判定文字钉在正确位置） */
  function projectLane(lane) {
    const v = new THREE.Vector3(LANE_X[lane] ?? 0, 0.4, 0.15);
    v.project(camera);
    const rect = renderer.domElement.getBoundingClientRect();
    return {
      x: rect.left + (v.x * 0.5 + 0.5) * rect.width,
      y: rect.top + (-v.y * 0.5 + 0.5) * rect.height,
    };
  }

  // ---------- 背景层初始化（放在最后：相机/FOV/渲染器都已就绪） ----------
  // 有上下文（main.js 以后会给 bpm/hidden/tutorial）就按规则选片；
  // 没有上下文（当前 main.js 调 createScene3D(canvas) 不传 opts）就用设计默认的「乐台」，
  // 避免"没参数时随机到一张不合适的背景"。
  const hasCtx = !!(opts && (opts.bpm != null || opts.hidden || opts.tutorial
    || opts.girlId != null || opts.seed != null));
  try {
    applyBackdrop(hasCtx ? pickBackdrop(opts) : 'stage', { silent: true });
  } catch (e) {
    // 背景层任何异常都不得影响玩法：记录一行警告，舞台照常渲染（背景变纯色但不崩）
    // 注意：这条 warn 不是"无害"。背景层初始化失败 = 整块背景板/漂浮物都不会出现，
    // 而且不会让 e2e 变红（玩法不受影响）。排查时的第一反应应该是看这里有没有这行，
    // 或者直接读 diagnostics().backdrop().lastError —— 那里有阶段/id/消息，比扫日志快。
    backdropFailCount++;
    lastError = {
      at: Date.now(), phase: 'init', id: hasCtx ? null : 'stage',
      message: String((e && e.message) || e),
    };
    console.warn('[舞台背景] 初始化失败 → 背景层不会生效（玩法不受影响）:', e && e.message);
  }

  // manifest 异步读：素材到货就换真图，没到货就保持程序化。失败静默。
  loadSceneManifest().then((m) => {
    sceneManifest = m;
    if (m && m.ok) {
      // 真实背景图可用 → 对当前预设重新应用一次（会走 TextureLoader）
      try { applyBackdrop(currentBackdropId, { silent: true }); } catch (e) { /* 忽略 */ }
      console.log('[舞台背景] manifest 已加载：背景 ' + m.backdrops.length + ' 张 / 物件 ' + m.floaters.length + ' 张');
    }
  }).catch(() => { /* 静默：素材缺席是正常路径 */ });

  return {
    ok: true,
    render,
    setChart,
    resize,
    projectLane,
    spawnRing,
    setNoteStyle,
    getNoteStyle: () => noteStyle,
    react,
    syncMood,
    highlightLane,
    setCharacterFromUrl,
    playCharClip,             // 切换骨骼动画（待机/说话/行走/爬）
    getCharAnimInfo,          // 动画诊断信息
    clearCharacterModel,
    getCharacterUrl: () => currentModelUrl,
    hasModel: () => !!charApi,

    // ---- 背景层 API（task-15）----
    /**
     * 切换背景预设。未知 id → 保持不变并返回 false（**不抛错**）。
     * @param {string} id  BACKDROPS 里的 id
     * @returns {boolean} 是否真的切了
     */
    setBackdrop(id) {
      const target = backdropById(id);
      if (!target) {
        backdropFailCount++;
        lastError = {
          at: Date.now(), phase: 'unknown-id', id: String(id),
          message: '未知预设 id，可用：' + backdropIds().join('/'),
        };
        console.warn('[舞台背景] 未知预设 id=' + JSON.stringify(id) + '，已忽略（可用：' + backdropIds().join('/') + '）');
        return false;
      }
      try {
        applyBackdrop(target.id);
        return true;
      } catch (e) {
        // 同上：切换失败等于"这一局背景没换"，不是无害的
        backdropFailCount++;
        lastError = {
          at: Date.now(), phase: 'switch', id: target.id,
          message: String((e && e.message) || e),
        };
        console.warn('[舞台背景] 切换失败 → 这一局背景没换（玩法不受影响）:', e && e.message);
        return false;
      }
    },
    /** 当前背景 id */
    getBackdrop: () => currentBackdropId,
    /**
     * 诊断用：临时显示/隐藏整个背景层（QA 做"有背景 vs 无背景"的帧率 A/B，
     * 证明新增绘制调用的开销）。不影响玩法，默认可见。
     * @param {boolean} on
     * @returns {boolean} 现在的可见状态
     */
    setBackdropVisible(on) {
      backdropGroup.visible = on !== false;
      return backdropGroup.visible;
    },
    isBackdropVisible: () => !!backdropGroup.visible,
    /**
     * 诊断用：开关 §2.3 压暗薄幕（纯视觉，不影响判定/时序），默认开启。
     * @param {boolean} on
     * @returns {boolean} 现在的薄幕状态
     */
    setBackdropVeil(on) {
      veilEnabled = on !== false;
      veilMesh.visible = veilEnabled;
      return veilEnabled;
    },
    isBackdropVeil: () => veilEnabled,
    /**
     * **仅供诊断/亮度归因**（2026-11-18 V12 排查）：临时关雾 或 把背景板挪近。
     * 不是玩法 API，不改判定/时序；调用方测完应恢复默认（fogEnabled:true / bgZ: BG_Z）。
     * @param {{fogEnabled?:boolean, bgZ?:number, restore?:boolean, veilEnabled?:boolean, shadeEnabled?:boolean}} opt
     */
    debugBackdrop(opt = {}) {
      try {
        if (opt.fogEnabled === false) {
          if (scene.fog) { _savedFog = scene.fog; scene.fog = null; }
        } else if (opt.fogEnabled === true) {
          if (!scene.fog && _savedFog) scene.fog = _savedFog;
        }
        // 临时改雾的远/近平面（V12 亮度归因：远处地面淡入雾色的程度）
        if (scene.fog) {
          if (Number.isFinite(opt.fogFar)) scene.fog.far = opt.fogFar;
          if (Number.isFinite(opt.fogNear)) scene.fog.near = opt.fogNear;
        }
        if (Number.isFinite(opt.bgZ)) {
          bgMesh.position.z = opt.bgZ;
          fitBackdrop();                  // 按新距离重新铺满
        }
        // 压暗薄幕开关（§2.3 压暗层；纯视觉诊断，不改判定/时序）。
        // 别名 shadeEnabled 与 veilEnabled 等价；默认开启，关后只剩原始背景图。
        if (opt.veilEnabled === false || opt.shadeEnabled === false) {
          veilEnabled = false; veilMesh.visible = false;
        } else if (opt.veilEnabled === true || opt.shadeEnabled === true) {
          veilEnabled = true; veilMesh.visible = true;
        }
        if (opt.restore) {
          if (!scene.fog && _savedFog) scene.fog = _savedFog;
          bgMesh.position.z = BG_Z;
          veilEnabled = true; veilMesh.visible = true;
          if (scene.fog && currentBackdrop) { scene.fog.near = 6; scene.fog.far = currentBackdrop.far || 42; }
          fitBackdrop();
        }
        return {
          fogEnabled: !!scene.fog,
          fogFar: scene.fog ? scene.fog.far : null,
          bgZ: +bgMesh.position.z.toFixed(2),
          bgPlaneW: +bgMesh.scale.x.toFixed(2),
          bgPlaneH: +bgMesh.scale.y.toFixed(2),
          veilEnabled,
          veilAlphaMax: VEIL_ALPHA_MAX,
          veilFRange: [VEIL_F_TOP, VEIL_F_BOT],
        };
      } catch (e) {
        return { error: String((e && e.message) || e) };
      }
    },
    /** 全部可用背景 id */
    listBackdrops: () => backdropIds(),
    /** 当前场景里的漂浮物（id/位置/透明度/是否真图，诊断用） */
    listFloaters: () => floaters.map((f, i) => {
      const mat = f.mesh.material;
      return {
        id: f.id || ('floater_' + i),
        x: +f.mesh.position.x.toFixed(2),
        y: +f.mesh.position.y.toFixed(2),
        z: +f.mesh.position.z.toFixed(2),
        opacity: mat ? mat.opacity : null,
        scale: +f.mesh.scale.x.toFixed(2),
        // task-26 自证用：这个 billboard 用的是真素材还是程序化兜底
        texture: mat && !mat.userData.proceduralMap ? 'art' : 'procedural',
      };
    }),
    /** 诊断：背景层到底用的什么（区分"程序化渐变"与"真素材贴图"） */
    backdropInfo: () => ({
      id: currentBackdropId,
      hasTexture: !!(bgMat && bgMat.map),
      procedural: !!(bgMat && bgMat.vertexColors),   // true=程序化顶点色，false=用真贴图
      // ---- V12 亮度归因用（2026-11-18 加）----
      // 贴图到底加载成功了没有：TextureLoader 异步，image 未就绪时 .image 是 undefined
      textureLoaded: !!(bgMat && bgMat.map && bgMat.map.image
        && (bgMat.map.image.width || bgMat.map.image.naturalWidth)),
      textureSize: (bgMat && bgMat.map && bgMat.map.image)
        ? ((bgMat.map.image.width || bgMat.map.image.naturalWidth) + 'x'
           + (bgMat.map.image.height || bgMat.map.image.naturalHeight))
        : null,
      // 背景板实际铺开的尺寸与位置（判断有没有铺满画幅）
      bgPlane: {
        x: +bgMesh.position.x.toFixed(2),
        y: +bgMesh.position.y.toFixed(2),
        z: +bgMesh.position.z.toFixed(2),
        worldW: +(bgMesh.scale.x).toFixed(2),
        worldH: +(bgMesh.scale.y).toFixed(2),
      },
      // 已加载的背景贴图清单（Lead 要求的 naturalWidth，用来判断"这张图到底有没有到位"）
      bgTexLoaded: [...bgTexCache.entries()].map(([file, t]) => ({
        file: file.replace(/^.*\//, ''),
        w: (t.image && (t.image.width || t.image.naturalWidth)) || 0,
        h: (t.image && (t.image.height || t.image.naturalHeight)) || 0,
      })),
      bgTexCount: bgTexCache.size,
      camera: { fov: +camera.fov.toFixed(1), aspect: +camera.aspect.toFixed(3), z: camera.position.z },
      fogNear: scene.fog ? scene.fog.near : null,
      fogFar: scene.fog ? scene.fog.far : null,
      clear: currentBackdrop ? currentBackdrop.clear : null,
      // §2.3 压暗薄幕：状态 + 渐变参数（诊断读数用）
      veil: {
        enabled: veilEnabled,
        alphaMax: VEIL_ALPHA_MAX,
        fTop: VEIL_F_TOP,
        fBot: VEIL_F_BOT,
        rgb: VEIL_RGB.slice(),
      },
      floaters: floaters.length,
      // task-26 自证：多少个 billboard 用了 art 真图 / 多少个还在程序化兜底
      floaterArtTex: floaters.filter((f) => f.mesh.material && !f.mesh.material.userData.proceduralMap).length,
      // 单一字段回答"漂浮物到底接上了没有"：'manifest' = 用了 art 的 ui2_obj_*.png；
      // 'procedural' = 还在程序化兜底（manifest 缺失/该 id 没文件）。Lead 要求的口径。
      floaterSource: floaters.length && floaters.every((f) => f.mesh.material && !f.mesh.material.userData.proceduralMap)
        ? 'manifest' : 'procedural',
      floaterTexCache: floaterTexCache.size,
      // task-26b：带外发光垫片的漂浮物数量（目前最多 2：deadtree / vinyl_frag）
      floaterGlow: floaters.filter((f) => !!f.glow).length,
      glowTexCache: glowTexCache.size,
      manifestOk: !!(sceneManifest && sceneManifest.ok),
      // ---- 失败观测（静默失败不可见是本轮最大的教训）----
      lastError,                        // { at, phase, id, message } 或 null；成功不清空
      lastSuccessAt,                    // 最近一次成功时间戳（与 lastError.at 比先后即可判断"现在坏没坏"）
      successCount: backdropSuccessCount,
      failCount: backdropFailCount,
      drawCalls: (backdropGroup
        ? 1 + hazeMeshes.length + floaters.length + floaters.filter((f) => !!f.glow).length
        : 0),
    }),

    dispose() {
      // 背景层资源释放（贴图/材质/几何都是我们新建的）
      try {
        for (const m of floaterMats.values()) {
          if (m.map && m.userData.proceduralMap) m.map.dispose();
          m.dispose();
        }
        floaterMats.clear();
        for (const t of floaterTexCache.values()) { try { t.dispose(); } catch (e) { /* 忽略 */ } }
        floaterTexCache.clear();
        for (const t of glowTexCache.values()) { try { t.dispose(); } catch (e) { /* 忽略 */ } }
        glowTexCache.clear();
        for (const t of bgTexCache.values()) { try { t.dispose(); } catch (e) { /* 忽略 */ } }
        bgTexCache.clear();
        for (const m of hazeMats) { if (m.map) m.map.dispose(); m.dispose(); }
        if (bgMat.map) bgMat.map.dispose();
        bgMat.dispose();
        bgGeo.dispose();
        if (veilTex) veilTex.dispose();
        veilMat.dispose();
        veilGeo.dispose();
        hazeGeo.dispose();
        floaterGeo.dispose();
        scene.remove(backdropGroup);
      } catch (e) { /* 释放失败不影响退出 */ }
      renderer.dispose();
    },
  };
}
