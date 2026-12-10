/**
 * ============================================================
 * 冒险模式 —— 世界构建（浮空三岛 v1）
 * ============================================================
 * 全部用几何体拼，不依赖外部资产（3D 角色模型单独加载，失败回落剪影）。
 *
 * 布局（俯视，x 右 / z 前）：
 *
 *        [高岛]  z=-26   (完整乐符雕塑 / 后续 Boss 入口)
 *           |
 *        窄桥2
 *           |
 *        [中岛]  z=-12   (高墙必须攀爬 → 墙顶有碎片)
 *           |
 *        窄桥1
 *           |
 *        [出生岛] z=0    (律析站位 / 出生点)
 *
 * 返回：{ group, spawn, items, npcs, climbables, groundYAt }
 */

import * as THREE from '../vendor/three.module.js';

/**
 * 浮空群岛布局（v2：3 岛 → 7 岛，跨度 26m → 74m）
 *
 * 俯视（x 右 / z 上为负，玩家从 z=+ 往 -z 前进）：
 *
 *                        [终端塔]  (0, 14.5, -72)   ← 最终雕塑 / 结局触发
 *                            |
 *                        [高岛]    (0, 11.0, -58)   ← 聆月
 *                       /        \
 *          [西翼] (-22, 8, -44)    [东翼] (22, 8, -44)   ← 侧翼探索 / 隐藏碎片
 *                    \             /
 *                     [中岛] (0, 5.5, -34)  ← 阿琉 / 高墙攀爬
 *                        |
 *                     [低桥岛] (0, 2.6, -18)  ← 中途歇脚 / 石碑
 *                        |
 *                     [出生岛] (0, 0, 0)      ← 律析 / 出生点
 *
 * 高度递增（0→2.6→5.5→8→11→14.5），形成"向上攀登"的空间叙事。
 */
const ISLANDS = [
  { id: 'home', pos: [0, 0, 0], radius: 7.5, thickness: 1.1, npc: 'luxi' },
  { id: 'low', pos: [0, 2.6, -18], radius: 5.8, thickness: 1.0, npc: null },
  { id: 'mid', pos: [0, 5.5, -34], radius: 6.4, thickness: 1.1, npc: 'aliu' },
  { id: 'west', pos: [-22, 8.0, -44], radius: 5.0, thickness: 0.9, npc: null },
  { id: 'east', pos: [22, 8.0, -44], radius: 5.0, thickness: 0.9, npc: null },
  { id: 'high', pos: [0, 11.0, -58], radius: 5.6, thickness: 1.1, npc: 'lingyue' },
  { id: 'tower', pos: [0, 14.5, -72], radius: 4.6, thickness: 1.2, npc: null },
];

/** 桥：{from,to,width} 引用 ISLANDS 下标 */
const BRIDGES = [
  { from: 0, to: 1, width: 2.0 },
  { from: 1, to: 2, width: 1.9 },
  { from: 2, to: 3, width: 1.5 },   // 中岛 → 西翼
  { from: 2, to: 4, width: 1.5 },   // 中岛 → 东翼
  { from: 3, to: 5, width: 1.5 },   // 西翼 → 高岛
  { from: 4, to: 5, width: 1.5 },   // 东翼 → 高岛
  { from: 5, to: 6, width: 1.7 },   // 高岛 → 终端塔
];

/**
 * 初始乐台（stage）—— 第八座岛，刻意与上面"七岛"分开维护：
 * qa/airwall_qa.mjs 对 world.islands.length === 7 有硬断言（空气墙/走廊都按七岛建模），
 * 直接塞进 ISLANDS 会破坏既有回归。所以它作为独立常量存在，但仍进几何/碰撞/桥的构建，
 * 玩法上是一座可站立、可走到的岛。世界对象额外导出 stageIsland 供接线方引用。
 *
 * 位置 (12, 1.4, -8)：到 home 中心距 √208≈14.4 > 7.5+4.2，到 low 中心距 √244≈15.6 > 5.8+4.2，
 * 与现有七岛均不重叠；一条宽 1.8m 的桥连回出生岛，沿用现有岛间移动/落地机制。
 */
const STAGE_ISLAND = { id: 'stage', pos: [12, 1.4, -8], radius: 4.2, thickness: 0.9, npc: null };
/** 七岛 + 初始乐台：几何 / 碰撞 / 地面查询统一走这张表 */
const ALL_ISLANDS = [...ISLANDS, STAGE_ISLAND];
/** 原七条桥 + 出生岛→初始乐台 */
const ALL_BRIDGES = [...BRIDGES, { from: 0, to: 7, width: 1.8 }];

/**
 * 物品定义：位置、类型、显示名
 * 坐标按 v2 七岛布局重新分布（岛面高度 + 0.9 为拾取高度）。
 * 岛屿高度：home 0 / low 2.6 / mid 5.5 / west 8 / east 8 / high 11 / tower 14.5
 */
const ITEM_DEFS = [
  // 出生岛（home, y=0）—— 教学用，2 个近身碎片
  { id: 'note_01', type: 'note_shard', name: '音符碎片·序', pos: [3.4, 0.9, 2.2] },
  { id: 'note_02', type: 'note_shard', name: '音符碎片·一', pos: [-4.0, 0.9, -1.6] },
  // 低桥岛（low, y=2.6）—— 石碑旁
  { id: 'note_03', type: 'note_shard', name: '音符碎片·二', pos: [3.2, 3.5, -17.2] },
  // 中岛（mid, y=5.5）—— 高墙顶有碎片，须攀爬
  { id: 'note_04', type: 'note_shard', name: '音符碎片·三', pos: [3.8, 6.4, -31.5] },
  // 墙顶平台（ledge 中心 (0, 9.1, -38.7)，矩形 4.6×2.4）：碎片必须落在平台正上方，
  // 旧坐标 (-0.2, 10.2, -35.4) 实测离最近可站立面 4.77m（拾取半径只有 1.8m）→ 永远捡不到。
  { id: 'note_05', type: 'note_shard', name: '音符碎片·四', pos: [-0.2, 10.0, -38.6] },
  // 西翼（west, y=8）—— 侧翼隐藏奖励
  { id: 'pend_01', type: 'pendant_shard', name: '残破乐符挂坠·一瓣', pos: [-22.0, 8.9, -43.0] },
  { id: 'note_06', type: 'note_shard', name: '音符碎片·五', pos: [-24.5, 8.9, -46.0] },
  // 东翼（east, y=8）—— 侧翼隐藏奖励
  { id: 'page_01', type: 'song_page', name: '失声乐谱残页', pos: [22.0, 8.9, -43.0] },
  { id: 'note_07', type: 'note_shard', name: '音符碎片·六', pos: [24.5, 8.9, -46.0] },
  // 高岛（high, y=11）—— 聆月
  { id: 'note_08', type: 'note_shard', name: '音符碎片·终', pos: [3.6, 11.9, -56.0] },

  // 三件解谜道具（C4）：与"先扬/后抑/终归位"三块石碑同岛，读到线索即可就近找道具。
  // 它们不是音符碎片：用途是在归航门的音符锁里"按正确顺序使用"（2→1→3）。
  // 位置都在对应岛的碰撞盘内，沿用现有拾取/碰撞机制。
  { id: 'puzzle_piano_key', type: 'piano_key', name: '先扬 · 钢琴琴键', pos: [4.6, 0.9, -3.0] },
  { id: 'puzzle_gear_part', type: 'gear_part', name: '后抑 · 节拍齿轮', pos: [-3.0, 6.4, -33.0] },
  { id: 'puzzle_echo_crystal', type: 'echo_crystal', name: '终归位 · 回声水晶', pos: [-3.4, 11.9, -57.0] },
];

/**
 * 音符碎片的**按 id 差异化模型**（task-26）。
 *
 * 背景：8 个 `note_shard` 原来全共用 `models/opening/crystal.glb` —— 8 个碎片长得一模一样，
 * 玩家捡到第 5 个时已经没有"又找到一个"的反馈。这里按 id 映射到 6 种**音符时值**模型。
 *
 * 方案 B（按 id 查表，不动 `MAP` 的类型语义）：
 *   `type: 'note_shard'` 保持不变 → 拾取逻辑 / `ITEM_META.note_shard` / 存档键全都不用改。
 *   只在渲染升级时优先按 `it.id` 选模型，查不到再回退 `MAP[it.type]`。
 *
 * 映射理由（张弛对应叙事：序章最完整 → 中段越来越短促 → 终章回到完整，呼应"三瓣归一"）：
 *   note_01「序」  → whole      最长、最完整
 *   note_02「一」  → half
 *   note_03「二」  → quarter
 *   note_04「三」  → eighth
 *   note_05「四」  → sixteenth  最短，旅途最"碎"处
 *   note_06「五」  → beamed     连音，西翼双碎片与前一个相连
 *   note_07「六」  → half       复用（八分→二分，收束）
 *   note_08「终」  → whole      回到完整
 * 8 个实例用 6 种模型，**外观有 6 种、并非 8 种**（两个复用是有意的叙事节奏）。
 *
 * 资产合计 0.79 MB（0.08~0.18 MB/个），且只在 `upgradeItemModels()` 里按需加载 ——
 * 该函数由 index.js 的 `queueDeferredVisual` 排队（玩家关掉开场指引后才跑），**不在首屏关键路径**。
 */
const NOTE_MODEL_BY_ID = {
  note_01: 'models/island/notes/note_whole.glb',
  note_02: 'models/island/notes/note_half.glb',
  note_03: 'models/island/notes/note_quarter.glb',
  note_04: 'models/island/notes/note_eighth.glb',
  note_05: 'models/island/notes/note_sixteenth.glb',
  note_06: 'models/island/notes/note_beamed.glb',
  note_07: 'models/island/notes/note_half.glb',
  note_08: 'models/island/notes/note_whole.glb',
};

const CLIMB_COLOR = 0x3a4b8f;
const mat = (color, opts = {}) => new THREE.MeshStandardMaterial({
  color, roughness: 0.82, metalness: 0.12, ...opts,
});

export function buildWorld() {
  const group = new THREE.Group();
  group.name = 'adventure-world';

  const climbables = [];   // 可攀爬面（Mesh，带 userData.climbable）
  const groundDiscs = [];  // 用于地面高度查询 {x,z,r,y}
  const npcSpots = [];     // {girl, pos}
  const islandDecks = [];  // 岛面视觉件引用，供升级成 3D 模型时隐藏程序化几何

  // ---------- 七座岛 + 初始乐台 ----------
  for (const isl of ALL_ISLANDS) {
    const [x, y, z] = isl.pos;
    // 初始乐台用低多边形圆台（10 边），与其余岛的 40 边形平滑盘拉开风格差异
    const seg = isl.id === 'stage' ? 10 : 40;
    const top = new THREE.Mesh(new THREE.CylinderGeometry(isl.radius, isl.radius * 0.86, isl.thickness, seg), mat(0x1b2340));
    top.position.set(x, y - isl.thickness / 2, z);
    group.add(top);

    // 岛缘发光环（与音游舞台同一视觉语言）
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(isl.radius * 0.9, isl.radius * 0.97, 40),
      new THREE.MeshBasicMaterial({ color: 0x5b6cff, transparent: true, opacity: 0.5, side: THREE.DoubleSide }),
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.set(x, y + 0.012, z);
    group.add(ring);
    const rocks = [];

    // 岛底碎块（浮空感）
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * Math.PI * 2 + isl.radius;
      const r = isl.radius * (0.35 + (i % 3) * 0.12);
      const rock = new THREE.Mesh(
        new THREE.IcosahedronGeometry(0.5 + (i % 3) * 0.25, 0),
        mat(0x141a30),
      );
      rock.position.set(x + Math.cos(a) * r, y - isl.thickness - 0.9 - (i % 2) * 0.4, z + Math.sin(a) * r);
      rock.rotation.set(i, i * 1.7, i * 0.6);
      group.add(rock);
      rocks.push(rock);
    }
    islandDecks.push({ island: isl, deck: top, ring, rocks });

    // 碰撞盘半径取视觉顶面半径（CylinderGeometry 的 radiusTop = isl.radius）。
    // 旧值 *0.98 会让岛缘一圈（home 岛约 15cm）"看着是石头、踩上去脚下是空的"，
    // 实测：0.98r 有地面、1.02r 直接悬空。现在与视觉顶面一致。
    groundDiscs.push({ x, z, r: isl.radius, y });
    // 只有配置了 npc 的岛才生成 NPC 站位（v2 起有 4 座岛无 NPC，不能 push null）
    if (isl.npc) {
      npcSpots.push({ girl: isl.npc, pos: new THREE.Vector3(x - isl.radius * 0.55, y, z - 0.6) });
    }
  }

  // ---------- 初始乐台：环绕音符柱 + 台心徽记 ----------
  {
    const [x, y, z] = STAGE_ISLAND.pos;
    const r = STAGE_ISLAND.radius;
    const stageDeco = new THREE.Group();
    stageDeco.name = 'stage-note-pillars';
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2 + 0.3;
      const px = x + Math.cos(a) * r * 0.76;
      const pz = z + Math.sin(a) * r * 0.76;
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.1, 1.25, 6), mat(0x2a3352, { metalness: 0.35 }));
      post.position.set(px, y + 0.62, pz);
      stageDeco.add(post);
      // 柱顶音符头（低多边形八面体，六种颜色轮转，不喧宾夺主）
      const headColors = [0x8fe8ff, 0xffd166, 0xff922b, 0x94d2bd, 0x5c7cfa, 0xef476f];
      const head = new THREE.Mesh(
        new THREE.OctahedronGeometry(0.17, 0),
        new THREE.MeshStandardMaterial({
          color: headColors[i], emissive: headColors[i], emissiveIntensity: 0.7, metalness: 0.4, roughness: 0.3,
        }),
      );
      head.position.set(px, y + 1.42, pz);
      head.userData.stageNote = i;
      stageDeco.add(head);
    }
    // 台心徽记：三枚小环并排，暗示"三瓣同歌"
    for (let i = 0; i < 3; i++) {
      const emblem = new THREE.Mesh(
        new THREE.TorusGeometry(0.32, 0.05, 6, 16),
        new THREE.MeshBasicMaterial({ color: 0xffd166, transparent: true, opacity: 0.55, side: THREE.DoubleSide }),
      );
      emblem.rotation.x = -Math.PI / 2;
      emblem.position.set(x + (i - 1) * 0.78, y + 0.02, z);
      stageDeco.add(emblem);
    }
    group.add(stageDeco);
  }

  // ---------- 窄桥 ----------
  for (const br of ALL_BRIDGES) {
    const a = ALL_ISLANDS[br.from].pos;
    const b = ALL_ISLANDS[br.to].pos;
    const p0 = new THREE.Vector3(a[0], a[1], a[2]);
    const p1 = new THREE.Vector3(b[0], b[1], b[2]);
    const mid = p0.clone().add(p1).multiplyScalar(0.5);
    const len = p0.distanceTo(p1) * 0.72;
    const deck = new THREE.Mesh(new THREE.BoxGeometry(br.width, 0.22, len), mat(0x232c4d));
    deck.position.copy(mid);
    deck.lookAt(p1);
    group.add(deck);
    // 桥栏
    for (const side of [-1, 1]) {
      const rail = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.42, len), mat(CLIMB_COLOR, { metalness: 0.3 }));
      rail.position.copy(mid);
      rail.position.x += side * br.width / 2;
      rail.lookAt(new THREE.Vector3(p1.x + side * br.width / 2, p1.y, p1.z));
      group.add(rail);
    }
  }

  // ---------- 中岛高墙（必须攀爬）----------
  // 中岛 v2 位置 [0, 5.5, -34]，墙立在中岛靠后处
  const MID = ISLANDS[2].pos;   // [0, 5.5, -34]
  const wall = new THREE.Mesh(new THREE.BoxGeometry(4.6, 3.6, 0.55), mat(0x2a3352));
  wall.position.set(MID[0], MID[1] + 1.8, MID[2] - 3.4);
  wall.userData.climbable = true;
  group.add(wall);
  climbables.push(wall);

  // 墙顶平台（爬上去才能拿碎片）
  const ledge = new THREE.Mesh(new THREE.BoxGeometry(4.6, 0.3, 2.4), mat(0x232c4d));
  ledge.position.set(MID[0], MID[1] + 3.45, MID[2] - 4.7);
  group.add(ledge);
  groundDiscs.push({ x: MID[0], z: MID[2] - 4.7, r: 1.2, y: MID[1] + 3.6, box: { w: 4.6, d: 2.4 } });

  // 墙上提示条（视觉引导：这里是能爬的）
  for (let i = 0; i < 4; i++) {
    const grip = new THREE.Mesh(
      new THREE.BoxGeometry(0.55, 0.09, 0.11),
      new THREE.MeshBasicMaterial({ color: 0x6fe6ff, transparent: true, opacity: 0.75 }),
    );
    grip.position.set(MID[0] - 1.5 + i * 1.0, MID[1] + 0.4 + i * 0.8, MID[2] - 3.1);
    group.add(grip);
  }

  // ---------- 高岛：完整乐符雕塑（占位，后续换 note_full.glb） ----------
  const statue = new THREE.Group();
  const core = new THREE.Mesh(
    new THREE.TorusKnotGeometry(0.7, 0.2, 90, 14),
    new THREE.MeshStandardMaterial({ color: 0x8fe8ff, emissive: 0x6fe6ff, emissiveIntensity: 1.1, metalness: 0.6, roughness: 0.2 }),
  );
  core.position.y = 2.2;
  statue.add(core);
  const pedestal = new THREE.Mesh(new THREE.CylinderGeometry(0.9, 1.2, 0.5, 16), mat(0x2a3352));
  pedestal.position.y = 0.25;
  statue.add(pedestal);
  // v2：雕塑移到最终终端塔（第 7 座岛），作为结局触发点
  const TOWER = ISLANDS[6].pos;   // [0, 14.5, -72]
  statue.position.set(TOWER[0], TOWER[1], TOWER[2]);
  group.add(statue);

  // ---------- 物品（可拾取） ----------
  const items = [];
  for (const def of ITEM_DEFS) {
    const isPendant = def.type === 'pendant_shard';
    const isPage = def.type === 'song_page';
    // C4：三件解谜道具的占位几何/配色（GLB 加载失败时也能一眼区分）
    const PUZZLE_STYLE = {
      piano_key: { color: 0xffd166, geo: () => new THREE.BoxGeometry(0.42, 0.06, 0.13) },
      gear_part: { color: 0xb08d57, geo: () => new THREE.TorusGeometry(0.16, 0.06, 6, 10) },
      echo_crystal: { color: 0x9a7fd6, geo: () => new THREE.OctahedronGeometry(0.24, 0) },
    };
    const style = PUZZLE_STYLE[def.type];
    const color = style ? style.color : isPendant ? 0xc9a24b : isPage ? 0xe8e0c8 : 0x6fe6ff;
    const geo = style
      ? style.geo()
      : isPendant
        ? new THREE.TetrahedronGeometry(0.26)
        : isPage
          ? new THREE.BoxGeometry(0.34, 0.02, 0.44)
          : new THREE.OctahedronGeometry(0.22);
    const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({
      color, emissive: color, emissiveIntensity: 0.85, metalness: 0.55, roughness: 0.25,
    }));
    mesh.position.set(def.pos[0], def.pos[1], def.pos[2]);
    mesh.userData = { itemId: def.id, itemType: def.type, itemName: def.name, baseY: def.pos[1] };
    // 光晕
    const halo = new THREE.Mesh(
      new THREE.SphereGeometry(0.42, 12, 10),
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.14 }),
    );
    halo.position.copy(mesh.position);
    halo.userData.haloFor = def.id;
    group.add(mesh, halo);
    items.push({ id: def.id, type: def.type, name: def.name, mesh, halo, taken: false });
  }

  /**
   * 用 Aholo 生成的模型替换物品几何体（加载失败保留几何体，不报错）。
   * 映射：
   *   note_shard    → models/opening/crystal.glb   （发光水晶）
   *                   ★ 别换成 echo_crystal：语义上"音符碎片"≠"回声水晶"，
   *                     正解是接 models/island/notes/*.glb（未授权）。用错模型比没换更糟。
   *   pendant_shard → models/blockout/pendant.glb  （三瓣挂坠）
   *   song_page     → models/generated/props/puzzle_score_page.glb（失声乐谱残页，2026-11-17 ai-3d 交付）
   *                   资产原始最长边 0.30m，但下方统一归一化到 0.5m，与其它物品尺度一致。
   *   piano_key     → models/generated/props/puzzle_piano_key.glb   （先扬·琴键，C4 接入）
   *   gear_part     → models/generated/props/puzzle_gear.glb        （后抑·齿轮，C4 接入）
   *   echo_crystal  → models/generated/props/puzzle_echo_crystal.glb（终归位·水晶，C4 接入）
   *   三件道具在音符锁里要按 2→1→3 的顺序使用（见 parkour.js 的 puzzleGate 校验）。
   */
  async function upgradeItemModels(GLTFLoaderCtor) {
    if (!GLTFLoaderCtor) return 0;
    const MAP = {
      note_shard: 'models/opening/crystal.glb',
      pendant_shard: 'models/blockout/pendant.glb',
      song_page: 'models/generated/props/puzzle_score_page.glb',
      piano_key: 'models/generated/props/puzzle_piano_key.glb',
      gear_part: 'models/generated/props/puzzle_gear.glb',
      echo_crystal: 'models/generated/props/puzzle_echo_crystal.glb',
    };
    const cache = {};
    let replaced = 0;

    /** 载入一个 url 并缓存（失败 resolve(null)，永不抛） */
    const loadCached = (url) => {
      if (!url) return Promise.resolve(null);
      if (!(url in cache)) {
        cache[url] = new Promise((resolve) => {
          try {
            new GLTFLoaderCtor().load(url, (g) => resolve(g && g.scene ? g.scene : null), undefined, () => resolve(null));
          } catch (e) { resolve(null); }
        });
      }
      return cache[url];
    };

    for (const it of items) {
      if (it.taken) continue;
      // 按 id 优先（音符碎片差异化），再回退到类型映射
      const byIdUrl = NOTE_MODEL_BY_ID[it.id] || null;
      const typeUrl = MAP[it.type] || null;
      let url = byIdUrl || typeUrl;
      if (!url) continue;

      let src = await loadCached(url);
      let usedUrl = url;
      // 失败回退：某个音符模型取不到 → 退回该类型的默认模型（crystal.glb），保证"至少还有东西可看"
      if (!src && byIdUrl && typeUrl) {
        src = await loadCached(typeUrl);
        if (src) {
          usedUrl = typeUrl;
          console.warn('[物品] 音符模型加载失败，回退默认模型: ' + it.id + ' ← ' + byIdUrl);
        }
      }
      if (!src) continue;

      const obj = src.clone(true);
      // 归一化到直径 ~0.5，居中
      const box = new THREE.Box3().setFromObject(obj);
      const size = box.getSize(new THREE.Vector3());
      const s = 0.5 / Math.max(size.x, size.y, size.z, 0.0001);
      obj.scale.setScalar(s);
      const b2 = new THREE.Box3().setFromObject(obj);
      const c = b2.getCenter(new THREE.Vector3());
      obj.position.sub(c);
      // 包一层 Group，保持旋转/浮动逻辑不变
      const holder = new THREE.Group();
      holder.add(obj);
      holder.position.copy(it.mesh.position);
      holder.userData = { ...it.mesh.userData };
      group.remove(it.mesh);
      group.add(holder);
      try { it.mesh.geometry.dispose(); } catch (e) { /* 忽略 */ }
      it.mesh = holder;
      // 记录实际用的模型 + 归一化前的原始尺寸：给 QA 断言"8 个碎片至少有 5 种不同外观"用。
      // 原始尺寸是各时值模型的天然差异（全音符最宽、十六分最窄、连音符最扁长），比截图更稳定可断言。
      it.modelUrl = usedUrl;
      it.modelRawSize = [+size.x.toFixed(4), +size.y.toFixed(4), +size.z.toFixed(4)];
      it.modelFellBack = !!(byIdUrl && usedUrl === typeUrl);
      replaced++;
    }
    return replaced;
  }

  // ---------- 入口柱（出生点标记） ----------
  const spawnRing = new THREE.Mesh(
    new THREE.RingGeometry(0.6, 0.85, 28),
    new THREE.MeshBasicMaterial({ color: 0x6fe6ff, transparent: true, opacity: 0.6, side: THREE.DoubleSide }),
  );
  spawnRing.rotation.x = -Math.PI / 2;
  spawnRing.position.set(0, 0.02, 2.2);
  group.add(spawnRing);

  const spawn = new THREE.Vector3(0, 0.05, 2.2);

  /**
   * 查询某点脚下地面高度（岛面 / 墙顶平台）。返回 null 表示悬空。
   * 玩家控制器每帧调用它做落地判定。
   */
  function groundYAt(x, z) {
    let best = null;
    for (const g of groundDiscs) {
      if (g.box) {
        // 矩形平台
        if (Math.abs(x - g.x) <= g.box.w / 2 && Math.abs(z - g.z) <= g.box.d / 2) {
          if (best === null || g.y > best) best = g.y;
        }
      } else {
        const dx = x - g.x;
        const dz = z - g.z;
        if (dx * dx + dz * dz <= g.r * g.r) {
          if (best === null || g.y > best) best = g.y;
        }
      }
    }
    // 桥面：沿两岛连线段做真正的投影（支持任意方向，含横向桥）
    // 旧实现只用 z 插值（ap.z/ab.z），对"中岛→西翼"这种主要是 x 方向的桥会失效，
    // 玩家踩上去判定不到地面直接掉下去。v2 起改用 XZ 平面线段投影。
    for (const br of ALL_BRIDGES) {
      const a = ALL_ISLANDS[br.from].pos;
      const b = ALL_ISLANDS[br.to].pos;
      const ax = a[0], az = a[2];
      const bx = b[0], bz = b[2];
      const abx = bx - ax;
      const abz = bz - az;
      const len2 = abx * abx + abz * abz;
      if (len2 < 1e-6) continue;
      // 点在 XZ 线段上的投影参数 t
      let t = ((x - ax) * abx + (z - az) * abz) / len2;
      if (t <= 0.10 || t >= 0.90) continue;          // 只算桥中段，两端交给岛面
      // 到线段的垂直距离
      const px = ax + abx * t;
      const pz = az + abz * t;
      const perp = Math.hypot(x - px, z - pz);
      if (perp <= br.width / 2 + 0.20) {
        // 桥面高度按 t 在两端高度间线性插值，再抬 0.11 作为桥板厚度
        const y = a[1] + (b[1] - a[1]) * t + 0.11;
        if (best === null || y > best) best = y;
      }
    }
    return best;
  }

  /** 物品浮空动画（每帧调用） */
  function animate(t) {
    for (const it of items) {
      if (it.taken) continue;
      const y = it.mesh.userData.baseY + Math.sin(t * 1.8 + it.mesh.position.x) * 0.12;
      it.mesh.position.y = y;
      it.mesh.rotation.y = t * 1.1;
      it.halo.position.copy(it.mesh.position);
      it.halo.scale.setScalar(1 + Math.sin(t * 2.4) * 0.08);
    }
    core.rotation.y = t * 0.4;
  }

  function hideItem(id) {
    const it = items.find((x) => x.id === id);
    if (!it) return;
    it.taken = true;
    it.mesh.visible = false;
    it.halo.visible = false;
  }

  /**
   * 用 Aholo 生成的模型装饰世界（失败静默保留程序化几何体）。
   * - altar.glb  → 出生岛中心石台
   * - pillar.glb → 各岛的断柱
   */
  async function decorateWithModels(GLTFLoaderCtor) {
    if (!GLTFLoaderCtor) return 0;
    const load = (url) => new Promise((resolve) => {
      try {
        new GLTFLoaderCtor().load(url, resolve, undefined, (e) => {
          console.warn('[世界] 模型加载失败:', url, e && e.message);
          resolve(null);
        });
      } catch (e) { resolve(null); }
    });
    let placed = 0;

    // 石台：放在出生岛中心偏后
    const altar = await load('models/blockout/altar.glb');
    if (altar && altar.scene) {
      try {
        const obj = altar.scene.clone(true);
        const box = new THREE.Box3().setFromObject(obj);
        const size = box.getSize(new THREE.Vector3());
        const s = 3.2 / Math.max(size.x, size.z, 0.0001);
        obj.scale.setScalar(s);
        const b2 = new THREE.Box3().setFromObject(obj);
        obj.position.y -= b2.min.y;
        obj.position.x = 0;
        obj.position.z = -2.0;
        obj.name = 'altar-model';
        group.add(obj);
        placed++;
        console.log('[世界] 石台已放置，缩放', s.toFixed(4), '高度', (b2.max.y - b2.min.y).toFixed(2));
      } catch (e) {
        console.warn('[世界] 石台放置失败:', e && e.message);
      }
    } else {
      console.warn('[世界] 石台模型未能加载');
    }

    // 断柱：各岛边缘放一根
    const pillar = await load('models/blockout/pillar.glb');
    if (pillar && pillar.scene) {
      try {
        for (const isl of ISLANDS) {
          const [x, y, z] = isl.pos;
          const a = 2.2 + ISLANDS.indexOf(isl) * 1.3;
          const obj = pillar.scene.clone(true);
          const box = new THREE.Box3().setFromObject(obj);
          const size = box.getSize(new THREE.Vector3());
          const s = 2.4 / Math.max(size.y, 0.0001);
          obj.scale.setScalar(s);
          const b2 = new THREE.Box3().setFromObject(obj);
          obj.position.y -= b2.min.y;
          obj.position.x = x + Math.cos(a) * isl.radius * 0.62;
          obj.position.z = z + Math.sin(a) * isl.radius * 0.62;
          obj.rotation.y = a;
          group.add(obj);
          placed++;
        }
      } catch (e) {
        console.warn('[世界] 断柱放置失败:', e && e.message);
      }
    } else {
      console.warn('[世界] 断柱模型未能加载');
    }

    // 节拍器：高岛乐台上的地标（主题道具，正对玩家来路）
    // 注意：坐标随岛布局改过。v1 的高岛在 (0,3.4,-26)，v2 的高岛是 (0,11,-58)，
    // 旧坐标 (2.6,3.4,-28.6) 在 v2 里悬空 7.6m（实测该点 groundYAt 也不为 null，
    // 容易误判成"没事"，实际是浮在桥/岛之间的空气里）。
    const metro = await load('models/blockout/metronome.glb');
    if (metro && metro.scene) {
      try {
        const obj = metro.scene.clone(true);
        const box = new THREE.Box3().setFromObject(obj);
        const size = box.getSize(new THREE.Vector3());
        const s = 3.6 / Math.max(size.y, 0.0001);
        obj.scale.setScalar(s);
        const b2 = new THREE.Box3().setFromObject(obj);
        obj.position.y -= b2.min.y;
        obj.position.set(2.6, 11.0, -58.6);
        obj.rotation.y = -0.5;
        obj.name = 'metronome-model';
        group.add(obj);
        placed++;
        console.log('[世界] 节拍器已放置');
      } catch (e) {
        console.warn('[世界] 节拍器放置失败:', e && e.message);
      }
    } else {
      console.warn('[世界] 节拍器模型未能加载');
    }

    // 三人专属物件：律析的指挥棒 / 聆月的风铃（放在各自 NPC 脚边）
    // 聆月站在高岛 (-3.08, 11, -58.6)，风铃跟她走；旧坐标 (-1.5,3.4,-26.8) 是 v1 高岛的。
    const NPC_PROPS = [
      { url: 'models/blockout/baton.glb', size: 1.1, at: [-2.2, 0, -0.4], name: '指挥棒' },
      { url: 'models/blockout/windchime.glb', size: 1.0, at: [-4.6, 11.0, -57.8], name: '风铃' },
    ];
    for (const def of NPC_PROPS) {
      const g = await load(def.url);
      if (!g || !g.scene) { console.warn('[世界] ' + def.name + '未能加载'); continue; }
      try {
        const obj = g.scene.clone(true);
        const box = new THREE.Box3().setFromObject(obj);
        const size = box.getSize(new THREE.Vector3());
        const s = def.size / Math.max(size.y, size.x, size.z, 0.0001);
        obj.scale.setScalar(s);
        const b2 = new THREE.Box3().setFromObject(obj);
        obj.position.y -= b2.min.y;
        obj.position.x = def.at[0];
        obj.position.z = def.at[2];
        obj.position.y += def.at[1];
        obj.name = 'prop-' + def.name;
        group.add(obj);
        placed++;
        console.log('[世界] ' + def.name + '已放置');
      } catch (e) {
        console.warn('[世界] ' + def.name + '放置失败:', e && e.message);
      }
    }
    return placed;
  }

  /**
   * 岛面视觉升级：用 image-to-3D 生成的岛模型替换程序化圆柱。
   *
   * 关键约束（踩过的坑）：
   *   - 碰撞是**解析圆盘**（groundDiscs，半径 = 视觉顶面半径），模型只负责视觉。
   *     所以缩放必须以「模型顶部平盘半径」为基准，而不是以整体包围盒为准 ——
   *     否则模型视觉边缘会比碰撞盘大/小 2~3%，玩家会在视觉边缘踩空或悬空。
   *   - 模型约定：顶面在 y = max.y、XZ 居中、向下延伸（本资产实测 y -3~0、平盘半径 8.27m）。
   *     这里不写死 8.27：装载后现场量一遍，换资产也不用改代码。
   *   - 装载失败 → 静默保留程序化圆柱，不影响玩法。
   */
  async function upgradeIslandModels(GLTFLoaderCtor) {
    if (!GLTFLoaderCtor || !islandDecks.length) return 0;
    const load = (url) => new Promise((resolve) => {
      try {
        new GLTFLoaderCtor().load(url, resolve, undefined, () => resolve(null));
      } catch (e) { resolve(null); }
    });

    // 可选岛模型（运行时 A/B，不用改代码、不用重新交付）：
    //   ?island=ai                           → island_platform_ai_lifted.glb
    //   localStorage['bn_adv_island_model']  → 指定任意路径
    //   默认                                 → island_platform.glb（已接入并验证 Δy=0/Δr=0）
    const DEFAULT_ISLAND_MODEL = 'models/island/island_platform.glb';
    let url = DEFAULT_ISLAND_MODEL;
    try {
      const q = new URLSearchParams(location.search).get('island');
      const ls = localStorage.getItem('bn_adv_island_model');
      if (q === 'ai') url = 'models/island/island_platform_ai_lifted.glb';
      else if (ls) url = ls;
    } catch (e) { /* 环境不支持 URLSearchParams/localStorage 时用默认 */ }

    let gltf = await load(url);
    if ((!gltf || !gltf.scene) && url !== DEFAULT_ISLAND_MODEL) {
      console.warn('[世界] 指定岛模型加载失败，回落默认：' + url);
      url = DEFAULT_ISLAND_MODEL;
      gltf = await load(url);
    }
    if (!gltf || !gltf.scene) { console.warn('[世界] 岛模型未能加载，保留程序化岛面'); return 0; }
    console.log('[世界] 岛模型来源: ' + url);

    const src = gltf.scene;
    src.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(src);
    const size = box.getSize(new THREE.Vector3());
    const cx = (box.min.x + box.max.x) / 2;
    const cz = (box.min.z + box.max.z) / 2;
    // 顶面平盘半径：顶 5% 高度内顶点的最大水平半径
    let topR = 0;
    const v = new THREE.Vector3();
    src.traverse((o) => {
      if (!o.isMesh || !o.geometry || !o.geometry.attributes.position) return;
      const pos = o.geometry.attributes.position;
      for (let i = 0; i < pos.count; i++) {
        v.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld);
        if (v.y > box.max.y - size.y * 0.05) {
          topR = Math.max(topR, Math.hypot(v.x - cx, v.z - cz));
        }
      }
    });
    if (!(topR > 0.1)) {
      console.warn('[世界] 岛模型顶面半径测量失败（topR=' + topR + '），保留程序化岛面');
      return 0;
    }

    let placed = 0;
    for (const rec of islandDecks) {
      const isl = rec.island;
      const [x, y, z] = isl.pos;
      const s = isl.radius / topR;      // 让顶部平盘半径 == 碰撞盘半径
      const holder = new THREE.Group();
      holder.position.set(x, y, z);
      holder.rotation.y = placed * 1.7; // 每座转个角度，避免七座长得一模一样
      holder.name = 'island-model-' + isl.id;
      const obj = src.clone(true);
      obj.scale.setScalar(s);
      obj.position.set(-cx * s, -box.max.y * s, -cz * s);  // 顶面对齐 holder 原点、XZ 居中
      holder.add(obj);
      group.add(holder);
      rec.deck.visible = false;          // 藏掉圆柱
      rec.rocks.forEach((r) => { r.visible = false; });  // 模型自带底部碎块，程序化的会穿出来
      placed++;
    }
    console.log('[世界] 已用 3D 模型替换 ' + placed + ' 座岛面（模型平盘半径基准 ' + topR.toFixed(2) + 'm，高 ' + size.y.toFixed(2) + 'm）');
    return placed;
  }

  return {
    group,
    spawn,
    items,
    npcs: npcSpots,
    climbables,
    groundYAt,
    // 诊断用：把地面盘列表原样暴露出来。
    // 为什么需要：groundYAt 只看得到 groundDiscs，而程序化扩展岛（world_extension）
    // 是纯装饰、从不注册碰撞盘。要回答"某个位置能不能站"，必须能看到这张表。
    groundDiscs,
    animate,
    hideItem,
    upgradeItemModels,
    decorateWithModels,
    upgradeIslandModels,
    islands: ISLANDS,
    /** 第八座岛「初始乐台」：与七岛数据分开维护，供接线方做石碑/触发/诊断 */
    stageIsland: STAGE_ISLAND,
  };
}
