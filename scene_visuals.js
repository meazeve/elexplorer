/**
 * ============================================================
 * 《Elexplorer（电子探索）》—— 打歌舞台的"视觉预设"数据层（scene_visuals.js）
 * ============================================================
 * 这个文件**不碰 three.js**，只有三样东西：
 *   1) BACKDROPS  6 个背景预设（id / 贴图文件 / 雾色 / 清屏色 / 染色 / 曝光 + 程序化渐变的三个色标）
 *   2) FLOATERS   漂浮物素材清单（指向 assets/ui2/ui2_obj_*.png）
 *   3) pickBackdrop(ctx)  按 bpm / 隐藏曲 / 教程 / seed 选片（纯函数，同输入必同输出）
 *
 * ★ 素材缺席是**正常路径**，不是异常：
 *   art 的背景图（assets/ui2/ui2_bg_<id>_v1.png）与物件图（ui2_obj_*.png）由 `_scene_manifest.json`
 *   声明"到底有哪些"。没有 manifest / manifest 里没有该项 → 调用方（scene3d.js）用 preset 里的
 *   `sky` 色标画程序化渐变 + 程序化水晶兜底，**因此"背景不是全黑"这件事不依赖美术到货**。
 *   同理：这里绝不拼 URL 去试探加载（那会产生 404 控制台错误），一切以 manifest 为准。
 *
 * 为什么颜色写在这里而不是 tokens.css：
 *   这是 3D 场景的"灯光/大气"参数（three.js 的 Fog/clearColor 吃 0xRRGGBB 数值），
 *   不是 DOM 的 CSS 令牌；但色相全部取自 ui/tokens.css 的家族语义
 *   （琥珀=声 / 薄荷=律 / 紫水晶=忆 / 靛蓝墨底），不另造第 4 个强调色。
 */

/** 墨底家族（与 ui/tokens.css 的 --c-ink-* 同族，只是 3D 侧用数值表示） */
const INK = {
  900: 0x04050a,
  800: 0x070911,
  700: 0x0b0e19,
  600: 0x10131f,
  500: 0x161a2a,
  400: 0x1e2336,
  300: 0x2a3049,
};

/** 三个强调色（取 tokens 的实际色值，3D 侧需要数值） */
const AMBER = 0xffc46b;
const MINT = 0x58e6d9;
const VIOLET = 0xa98cff;

/**
 * 6 个背景预设。
 *
 * `fog` / `clear` / `tint` / `exposure` 是任务契约字段；
 * `sky: [top, mid, horizon]` 与 `far` 是**可选的兜底渲染参数**（美术图到货前用它们画渐变）。
 * `exposure` 只作用于**背景层亮度**（乘在渐变上），不碰 renderer.toneMappingExposure —— 
 * 后者会连带改变音轨/音符/角色的观感，属于"改玩法视觉"，禁止。
 */
export const BACKDROPS = [
  {
    id: 'stage',
    // 乐台夜蓝：默认舞台，与《琉璃留声》的墨底 + 冷玻璃同族
    file: 'assets/ui2/ui2_bg_stage_v1.png',
    fog: 0x17203a,
    clear: 0x101830,
    tint: 0x8ea2ff,
    exposure: 1.0,
    sky: [0x273a68, 0x1b2749, 0x141d33],
    far: 42,
  },
  {
    id: 'street',
    // 暖街：琥珀路灯 + 低层楼影（"声"的暖）
    file: 'assets/ui2/ui2_bg_street_v1.png',
    fog: 0x2a1d22,
    clear: 0x1c1318,
    tint: AMBER,
    exposure: 1.05,
    sky: [0x3d2a2e, 0x2a1e22, 0x20171b],
    far: 42,
  },
  {
    id: 'skyscraper',
    // 高层楼群：冷蓝玻璃幕墙（城市 + 玻璃母题）
    file: 'assets/ui2/ui2_bg_skyscraper_v1.png',
    fog: 0x1b2a3d,
    clear: 0x121a26,
    tint: 0x8fd6ff,
    exposure: 1.0,
    sky: [0x263b55, 0x1b2a3e, 0x182436],
    far: 44,
  },
  {
    id: 'cybercity',
    // 频谱霓虹：紫粉（高 BPM 的"炸"）
    file: 'assets/ui2/ui2_bg_cybercity_v1.png',
    fog: 0x2a1544,
    clear: 0x180e28,
    tint: 0xff5ec8,
    exposure: 1.1,
    sky: [0x372553, 0x281831, 0x1f1233],
    far: 42,
  },
  {
    id: 'lakemirror',
    // 湖镜：青绿倒影（低 BPM 的"静"）
    file: 'assets/ui2/ui2_bg_lakemirror_v1.png',
    fog: 0x173037,
    clear: 0x0d1e24,
    tint: MINT,
    exposure: 1.05,
    sky: [0x1e3d45, 0x152d33, 0x142a30],
    far: 46,
  },
  {
    id: 'memory',
    // 记忆：紫水晶（隐藏曲《失声的指挥家》/ 回忆）
    file: 'assets/ui2/ui2_bg_memory_v1.png',
    fog: 0x241c42,
    clear: 0x150f28,
    tint: VIOLET,
    exposure: 1.1,
    sky: [0x302851, 0x221c3d, 0x1f183a],
    far: 44,
  },
  {
    id: 'library',
    // 失声图书馆：灰蓝（旧纸/尘埃/高窗），低饱和，与任何主题都不撞
    file: 'assets/ui2/ui2_bg_library_v1.png',
    fog: 0x26303f,
    clear: 0x171d28,
    tint: 0x8fa3c8,
    exposure: 1.0,
    sky: [0x3a4356, 0x2a3242, 0x232a38],
    far: 42,
  },
  {
    id: 'rooftop',
    // 天台：深蓝 + 一点暖（城市余晖打在栏杆上）
    file: 'assets/ui2/ui2_bg_rooftop_v1.png',
    fog: 0x1f2740,
    clear: 0x141a2c,
    tint: 0xd7a86b,
    exposure: 1.05,
    sky: [0x2b3552, 0x1f2740, 0x1b2238],
    far: 44,
  },
  {
    id: 'metro',
    // 废弃地下铁：冷绿（荧光灯/苔痕），暗但不清冷到发黑
    file: 'assets/ui2/ui2_bg_metro_v1.png',
    fog: 0x1b2c27,
    clear: 0x101a16,
    tint: 0x7fb3a8,
    exposure: 1.0,
    sky: [0x263a33, 0x1b2c27, 0x16241f],
    far: 42,
  },
  {
    id: 'ruins_hall',
    // 遗迹音乐厅：暖冷交界（石柱冷影 + 残留暖光）
    file: 'assets/ui2/ui2_bg_ruins_hall_v1.png',
    fog: 0x2b2f3d,
    clear: 0x1a1d27,
    tint: 0xc8a68f,
    exposure: 1.05,
    sky: [0x38404f, 0x2b2f3d, 0x262a36],
    far: 46,
  },
];

/**
 * 普通局的轮换池（task-19）：**全部 10 张**，每 3 局换一张，走完约 30 局一轮回。
 *
 * ★ 顺序**照抄 art 算出来的环形最优解**（`assets/ui2/_tune/rotation_order.json`，
 *   依据 `_tune/floater_visibility_report.md`）：目标是"相邻两张的色相差 + 3×亮度差"最大化，
 *   让每 3 局切换时相邻位置不撞色；末张→首张（metro→memory，Δ色相 74°）也已算进环里。
 *   不要凭感觉重排：那份顺序是 600 次重启 × 6000 步模拟退火解出来的。
 */
export const ROTATION_POOL = [
  'memory', 'street', 'lakemirror', 'cybercity', 'library',
  'ruins_hall', 'skyscraper', 'stage', 'rooftop', 'metro',
];

/** 每几局换一张背景 */
export const ROTATION_EVERY = 3;

/**
 * 漂浮物素材清单（billboard）。
 *
 * ★ task-26：art 已交付 6 张 `ui2_obj_*.png`（见 assets/ui2/_scene_manifest.json 的 floaters），
 *   这里改成**真实素材 id**，scene3d.js 会优先贴真图；缺图/无 manifest 时回退程序化水晶/音符。
 *   `kind` 只用于"程序化兜底形状"（crystal 六边形 / note 音符 / shard 细菱形 / ring 光环）。
 *   id 必须与 art manifest 的 floaters[].id 一致，否则 manifestFloaterFile() 查不到。
 */
export const FLOATERS = [
  { id: 'crystal', file: 'assets/ui2/ui2_obj_crystal_v1.png', kind: 'crystal', w: 1.0, h: 1.0 },
  { id: 'note', file: 'assets/ui2/ui2_obj_note_v1.png', kind: 'note', w: 0.9, h: 0.9 },
  { id: 'note_beam', file: 'assets/ui2/ui2_obj_note_beam_v1.png', kind: 'note', w: 1.2, h: 1.2 },
  { id: 'meteor', file: 'assets/ui2/ui2_obj_meteor_v1.png', kind: 'crystal', w: 1.1, h: 1.1 },
  { id: 'deadtree', file: 'assets/ui2/ui2_obj_deadtree_v1.png', kind: 'shard', w: 1.3, h: 1.3 },
  { id: 'vinyl_frag', file: 'assets/ui2/ui2_obj_vinyl_frag_v1.png', kind: 'ring', w: 1.1, h: 1.1 },
];

/** manifest 缺省值（404 / 解析失败都用它，保证调用方不用判空） */
export const EMPTY_MANIFEST = Object.freeze({
  backdrops: [],
  floaters: [],
  /** id → true，表示"这个素材真的存在" */
  available: Object.freeze({}),
  ok: false,
});

/** 稳定字符串哈希（FNV-1a 32bit）：同一局 seed 必然选到同一张，QA 可复现 */
export function hashString(str) {
  let h = 2166136261 >>> 0;
  const s = String(str == null ? '' : str);
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

/** 按 id 取预设；未知 id 返回 null（调用方自行兜底，不抛错） */
export function backdropById(id) {
  const k = String(id == null ? '' : id);
  for (const b of BACKDROPS) if (b.id === k) return b;
  return null;
}

export function backdropIds() {
  return BACKDROPS.map((b) => b.id);
}

/**
 * 把各种写法的"可用素材清单"归一成 Set（或 null = 未知/不过滤）。
 *
 * 为什么区分"数组"和"对象"：
 *   · 数组 = 调用方**显式给出的白名单**（空数组 = 明确"一张都没有"）
 *   · 对象 = `loadSceneManifest().available` 那种"已知存在"映射（空对象 = 我们还什么都不知道）
 * 这个区别决定了"池空回退 stage"到底是不是该触发（见 rotationPool）。
 */
function normalizeAvailable(available) {
  if (!available) return null;
  if (Array.isArray(available)) {
    // 显式白名单：空数组也照实返回空集（交给 rotationPool 判断"池空"）
    return new Set(available.map((x) => String(x)));
  }
  if (typeof available === 'object') {
    const ids = Object.keys(available).filter((k) => available[k]);
    // 空对象 = manifest 还没给出任何可用项 → 视为"未知"，不据此过滤
    return ids.length ? new Set(ids) : null;
  }
  return null;
}

/**
 * 普通局轮换池（task-19）。
 *
 * 缺图跳过策略（重要，且是刻意选择的语义）：
 *   本项目的**每一套预设都有程序化顶点色渐变兜底**（不依赖位图），所以"图不存在"并不会导致黑屏。
 *   因此"缺图跳过"只在**我们确实知道有哪些图**时收窄轮换范围：
 *     · available 是对象且非空（manifest 已列出真实素材）→ 只在这些 id 里轮换
 *     · available 是数组（显式白名单）→ 只在这些 id 里轮换；**空数组 = 池空 → 回退 ['stage']**
 *     · available 缺省/空对象（还不知道）→ 用全池（否则素材没到货前永远只有 stage，轮换等于没有）
 *   任何情况下都保证返回非空数组，最后一个兜底是 ['stage']。
 *
 * @param {object|string[]|null} [available]
 * @returns {string[]} 非空的 id 数组
 */
export function rotationPool(available) {
  const explicitEmpty = Array.isArray(available) && available.length === 0;
  if (explicitEmpty) return ['stage'];              // 明确"一张都没有" → 按契约回退 stage
  const known = normalizeAvailable(available);
  if (!known) return ROTATION_POOL.slice();          // 未知 → 全池
  const filtered = ROTATION_POOL.filter((id) => known.has(id));
  return filtered.length ? filtered : ['stage'];     // 过滤后为空 → 回退 stage
}

/**
 * 选片：纯函数，同 ctx 必得同 id。**无副作用、不抛错**。
 *
 * 优先级（严格按序，先命中先返回；task-19 规则表）：
 *   1. hidden（隐藏曲《失声的指挥家》）        → memory
 *   2. tutorial（教程局）                      → stage
 *   3. 谱面自带 BPM（导入音频/自定义谱）：
 *        bpm >= 175 → cybercity / bpm <= 130 → lakemirror / 中间值 → 落到第 6 条
 *      （普通局 BPM 恒 160，所以这里不会命中，会走轮换）
 *   4. tension >= 60                           → cybercity（她把强度拉满，世界变冷硬）
 *   5. trust   >= 70                           → stage（关系稳，回到正面舞台）
 *   6. 其余（普通局主路径）→ 在 rotationPool 里按局轮换：
 *        index = Math.floor(sessions / ROTATION_EVERY) % pool.length
 *        → **每 3 局换一张**，10 张走完约 30 局一轮回
 *
 * @param {{bpm?:number, hidden?:boolean, tutorial?:boolean, girlId?:string, seed?:string|number,
 *          sessions?:number, trust?:number, tension?:number, available?:object|string[]|null}} ctx
 * @returns {string} BACKDROPS 里的 id（保证非 undefined）
 */
export function pickBackdrop(ctx = {}) {
  const c = ctx || {};
  // 1 / 2：剧情锁定
  if (c.hidden) return 'memory';
  if (c.tutorial) return 'stage';

  // 3：谱面自带 BPM（普通局 160 不命中；导入音频按它自己的 BPM 走）
  const bpm = Number(c.bpm);
  if (Number.isFinite(bpm) && bpm >= 175) return 'cybercity';
  if (Number.isFinite(bpm) && bpm <= 130) return 'lakemirror';

  // 4：张力优先于信任（先命中先返回）
  const tension = Number(c.tension);
  if (Number.isFinite(tension) && tension >= 60) return 'cybercity';

  // 5：信任足够高 → 回到正面舞台
  const trust = Number(c.trust);
  if (Number.isFinite(trust) && trust >= 70) return 'stage';

  // 6：普通局轮换（每 ROTATION_EVERY 局换一张）
  const pool = rotationPool(c.available);
  const sessions = Math.max(0, Math.floor(Number(c.sessions) || 0));
  const idx = Math.floor(sessions / ROTATION_EVERY) % pool.length;
  return pool[idx] || 'stage';
}

/**
 * 读场景素材清单。**两个来源按顺序尝试**：
 *   1) `assets/ui2/_scene_manifest.json` —— 任务契约里的场景专用清单（art 尚未创建）
 *   2) `assets/ui2/_manifest_ui2.json`   —— art 的正式素材清单（**已存在**，含 items[]）
 * 任一来源里出现 `ui2_bg_*` / `ui2_obj_*` 就认定素材到货，scene3d 会改用真贴图。
 *
 * ★ 为什么不是单一来源：art 目前只维护 `_manifest_ui2.json`；等他们补上
 *   `_scene_manifest.json`，第 1 个来源命中就不会再请求第 2 个。
 * ★ 404 / 非 JSON / 网络异常 一律**静默**：用 fetch（不是 <img> 试探），
 *   fetch 的 404 不会产生 console.error / 未捕获异常（qa V1 的门禁只计这两类）。
 * ★ 结果按 sources 缓存（同一次页面生命周期内只发一次请求）：
 *   scene3d.js 与 main.js 都会调它，`_manifest_ui2.json` 有 200KB，
 *   不缓存就会每局重复下载。传不同 sources 时各缓存一份。
 *
 * @param {{sources?:string[], force?:boolean}} [opts]
 * @returns {Promise<{backdrops:Array,floaters:Array,available:Object,ok:boolean,source:string}>}
 */
const _manifestCache = new Map();

export async function loadSceneManifest(opts = {}) {
  const sources = Array.isArray(opts.sources) && opts.sources.length
    ? opts.sources
    : ['assets/ui2/_scene_manifest.json', 'assets/ui2/_manifest_ui2.json'];
  const cacheKey = sources.join('|');
  if (!opts.force && _manifestCache.has(cacheKey)) return _manifestCache.get(cacheKey);
  const result = await loadSceneManifestUncached(sources);
  _manifestCache.set(cacheKey, result);
  return result;
}

async function loadSceneManifestUncached(sources) {
  if (typeof fetch !== 'function') return { ...EMPTY_MANIFEST, available: {}, source: '' };

  for (const url of sources) {
    let json = null;
    try {
      const res = await fetch(url, { cache: 'no-store' });
      if (!res || !res.ok) continue;                    // 404 等 → 换下一个来源（静默）
      json = await res.json();
    } catch (e) {
      continue;                                         // 网络/解析异常 → 静默换下一个
    }
    if (!json || typeof json !== 'object') continue;

    const parsed = parseManifest(json);
    // 只有真的拿到背景/物件才算命中，否则继续找下一个来源
    if (parsed.backdrops.length || parsed.floaters.length) {
      return { ...parsed, ok: true, source: url };
    }
  }
  return { ...EMPTY_MANIFEST, available: {}, source: '' };
}

/** 把两种 manifest 形状宽松地解析成 {backdrops, floaters, available} */
function parseManifest(json) {
  const backdrops = [];
  const floaters = [];
  const available = {};

  const record = (arr, id, file, glowFile) => {
    if (!id || !file) return;
    if (arr.some((x) => x.id === id)) return;
    // glowFile：art 预烘的外发光垫片（可选）。**null = 明确"这个素材不需要发光"**，
    // 不是"还没给"，所以调用方不用猜、也不用等。
    arr.push({ id, file, glowFile: glowFile || null });
    available[id] = true;
  };

  /** 按 id 前缀归类：ui2_bg_* → 背景；ui2_obj_* → 漂浮物 */
  const classifyAndRecord = (id, file) => {
    if (!id || !file) return;
    if (/^ui2_bg_/.test(id)) {
      // ui2_bg_stage_v1 → stage（与 BACKDROPS 的 id 对齐）
      const m = String(id).match(/^ui2_bg_(.+?)(?:_v\d+)?$/);
      record(backdrops, m ? m[1] : id, file);
    } else if (/^ui2_obj_/.test(id)) {
      const m = String(id).match(/^ui2_obj_(.+?)(?:_v\d+)?$/);
      record(floaters, m ? m[1] : id, file);
    }
  };

  // --- 形状 A：场景专用清单 {backdrops:[{id,file}]} 或 {backgrounds:[...]} ---
  // 两种键都收：任务书里写的是 backgrounds，我最初实现用的是 backdrops，art 两种都可能写。
  const bgList = Array.isArray(json.backdrops) ? json.backdrops
    : (Array.isArray(json.backgrounds) ? json.backgrounds : []);
  for (const it of bgList) {
    if (!it) continue;
    if (it.variants && typeof it.variants === 'object') {
      const first = Object.values(it.variants).find((v) => v && (v.file || v.path));
      if (first) record(backdrops, String(it.id || ''), String(first.file || first.path));
    } else {
      record(backdrops, String(it.id || ''), String(it.file || it.path || ''));
    }
  }
  if (Array.isArray(json.floaters)) {
    for (const it of json.floaters || []) {
      if (!it) continue;
      record(floaters, String(it.id || ''), String(it.file || it.path || ''),
        it.glowFile || null);       // task-26b：外发光垫片（art 预烘）
    }
  }

  // --- 形状 B：art 的正式清单 {items:[{id, file}]} ---
  if (Array.isArray(json.items)) {
    for (const it of json.items) {
      if (!it) continue;
      const file = it.file || it.path || '';
      classifyAndRecord(String(it.id || ''), String(file));
    }
  }

  // --- 形状 C：扁平 {assets:{id:{file}}} ---
  if (json.assets && typeof json.assets === 'object' && !Array.isArray(json.assets)) {
    for (const [id, v] of Object.entries(json.assets)) {
      const file = v && (v.file || v.path);
      if (file) classifyAndRecord(id, String(file));
    }
  }

  return { backdrops, floaters, available };
}

/** 从 manifest 里取某个背景 id 的真实文件（没有就 null） */
export function manifestBackdropFile(manifest, id) {
  if (!manifest || !Array.isArray(manifest.backdrops)) return null;
  const hit = manifest.backdrops.find((b) => b.id === id);
  return hit ? hit.file : null;
}

/** 从 manifest 里取某个漂浮物 id 的真实文件（没有就 null） */
export function manifestFloaterFile(manifest, id) {
  if (!manifest || !Array.isArray(manifest.floaters)) return null;
  const hit = manifest.floaters.find((f) => f.id === id);
  return hit ? hit.file : null;
}

/**
 * 从 manifest 里取某个漂浮物的**外发光垫片**（art 预烘，可选）。
 *
 * 只有真正需要发光的素材才有（目前 deadtree / vinyl_frag）；其余是 null =
 * **明确不需要**，不是"还没给"。拿不到就返回 null，调用方跳过 glow 层即可（不报错）。
 *
 * 为什么需要它（art 的实测）：vinyl_frag 本体亮度 40/255 接近黑胶，叠在 stage 的
 * 漂移带（49.1）上 ΔL 只有 9.1 → 看着像没画出来。加 glow 后 ΔL 64.1。
 * @returns {string|null}
 */
export function manifestFloaterGlowFile(manifest, id) {
  if (!manifest || !Array.isArray(manifest.floaters)) return null;
  const hit = manifest.floaters.find((f) => f.id === id);
  return (hit && hit.glowFile) ? hit.glowFile : null;
}
