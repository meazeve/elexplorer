/**
 * ============================================================================
 * adventure/island_scripts.js —— 四岛剧本正文（11 篇）
 * ----------------------------------------------------------------------------
 * 作者：art2d（task-8 配套）· 设计依据：docs/island_gameplay_design.md §3.1/§4.1/§5.1/§6.1
 * 接线依据：models/scenes/layout/anchor_wiring.json（哪个锚点调哪个剧本 id）
 * 合并文档：docs/island_scripts_merge.md
 *
 * 【为什么是独立文件、不改 dialogue.js】
 *   dialogue.js 的 createDialogue() 已导出 `registerScripts(map)`
 *   （dialogue.js:1551-1554 → `Object.assign(externalScripts, map)`），
 *   而 `start(scriptId)` 的查找顺序是 `SCRIPTS[scriptId] || externalScripts[scriptId]`
 *   （dialogue.js:1388）。所以本文件只需 export 一个普通对象，
 *   调用方一行 `dialogue.registerScripts(ISLAND_SCRIPTS)` 即可全部生效，
 *   **完全不需要改 dialogue.js**。
 *
 * 【Schema：严格照既有 SCRIPTS / ISLAND_NPC_SCRIPTS，不自创字段】
 *   script = { id, npc, lines: Line[] }
 *   Line   = {
 *     text: string,                         // 必填；旁白用【】开头（沿用 yanchi_first 的写法）
 *     choices?: [{ text, next, flag? }],    // next = lines 的下标；flag = 选中即写入
 *     end?: true,                           // 读到即结束对话
 *     flag?: string,                        // 读到这一行就写 flag（dialogue.js:1312）
 *     effect?: { trust?, favor?, combo? },  // 读到这一行就加数值（dialogue.js:1313）
 *     next?: number,                        // 非选项行也可直接跳（yanchi_first 用过）
 *   }
 *   字段来源：dialogue.js:849-878（paintLine 只读 text）、:886-983（choices/flag/effect）、
 *            :1310-1314（settleLine 写 line.flag + line.effect）、:1326-1329（advanceTo 校验 next 越界即结束）
 *
 * 【npc 只用既有 id：luxi / aliu / lingyue】
 *   dialogue.js:851-857 的显示名只从 npc_engine.js:71-75 的 GIRLS 取；
 *   未注册的 npc 会把名字原样显示成 id、头像退回「首字+角色色」。
 *   D 岛的「无名歌者 · 残影」因此由聆月代言（她本来就是"只会听"的那一个，
 *   结局也是三人合回歌者），正文里用「残影」标明是谁在说话。
 *   若将来要独立名牌，只需在 GIRLS 加一行（见 docs/island_scripts_merge.md §4），不必改本文件。
 *
 * 【旗标分工（与 anchor_wiring.json 的 flags 列一致）】
 *   · 事件类旗标由剧本产出（line.flag）：scene_c_bar_talked / scene_b_wall_seen / scene_c_wall_seen
 *   · 进度类旗标由玩法产出（islands.js 的答题/打歌结算）：scene_a_metronome_done / scene_a_open /
 *     scene_b_warmup_done / scene_b_clear / scene_c_clue / scene_c_order_213 / scene_d_gate_open / scene_d_boss_clear
 *     —— 剧本**不重复写**这些，避免又一次"双生产者"（A 岛 `scene_a_open` 就是这么修掉的）。
 *
 * 【语气锚（照设计文档）】
 *   律析：冷静精确、短句、用节拍/误差打比方，情绪藏在"校对"里
 *   阿琉：大声热情、"搭档"挂嘴边，情绪高点后会突然安静
 *   聆月：轻、绕、只说感觉不说数字
 * ============================================================================
 */

export const ISLAND_SCRIPTS = {
  // ==========================================================================
  // A 岛 · 学者岛 / 失声图书馆 —— 律析
  // ==========================================================================

  /** 落地（锚点 anc_a_arrive，triggers 触发，一次） */
  a_arrive_intro: {
    id: 'a_arrive_intro',
    npc: 'luxi',
    lines: [
      {
        text: '【失声图书馆】风停在一排排书架之间，像被谁按了暂停。'
          + '只有一样东西还在走——节拍器，一下，一下，一下。',
      },
      {
        text: '「别踩线。」她没抬头，笔尖在谱面上顿了顿，「……算了。你踩了我也听得见。」',
      },
      {
        text: '「这里不欢迎散步的人。说，你来做什么？」',
        choices: [
          { text: '我来找谱。', next: 3, flag: 'scene_a_honest' },
          { text: '我只是听见了节拍器。', next: 4, flag: 'scene_a_heard' },
        ],
      },
      {
        text: '她终于抬眼。「诚实得让人火大。」停顿半拍，'
          + '「谱不在书里。它在你准不准里——去，对给我看。」',
        end: true,
        effect: { trust: 5 },
      },
      {
        text: '「听见它的人，一年不超过三个。」她把谱子合上，'
          + '「那就别停在听见。对上三拍，我再跟你说话。」',
        end: true,
        effect: { trust: 3 },
      },
    ],
  },

  /** 节拍器首次交互（锚点 anc_a_metronome，首次按 E） */
  a_luxi_first_meet: {
    id: 'a_luxi_first_meet',
    npc: 'luxi',
    lines: [
      {
        text: '「你要动它？」她的视线跟过来，「它比我久，也比我准。'
          + '你按下去的每一下，它都会记着。」',
      },
      {
        text: '「摆锤走到中间的时候按。早了叫抢，晚了叫拖——两种都算错。」',
        choices: [
          { text: '给我三拍。', next: 2, flag: 'scene_a_confident' },
          { text: '错一次会怎样？', next: 3, flag: 'scene_a_asked' },
        ],
      },
      {
        text: '「三拍。」她把眼镜推上去，「错了我不会提醒你。'
          + '——不过我也不会拦你。」',
        end: true,
        effect: { trust: 4 },
      },
      {
        text: '「不会怎样。」她想了一下，「它只是会更快一点，'
          + '让你更清楚地知道自己错在哪。」',
        end: true,
        effect: { trust: 2 },
      },
    ],
  },

  /** 听写关通过（锚点 anc_a_desk，打歌 passAcc≥0.55 后） */
  a_desk_pass: {
    id: 'a_desk_pass',
    npc: 'luxi',
    lines: [
      {
        text: '【读者书桌】最后一拍落下时，她没有马上说话，'
          + '只是把笔帽一格一格按回去。',
      },
      {
        text: '「……误差可以接受。」她终于开口，'
          + '「第三页不在书里，它得你自己写出来。你刚才写的那些，就是。」',
        flag: 'scene_a_desk_written',
        effect: { trust: 8 },
      },
      {
        text: '「谱你带走。」她别过头，「别弄湿，别看反。'
          + '还有——路上听见不对的拍子，回来告诉我。」',
        end: true,
        effect: { trust: 4, favor: 2 },
      },
    ],
  },

  // ==========================================================================
  // B 岛 · 市井岛 / 街角舞台 —— 阿琉
  // ==========================================================================

  /** 落地（锚点 anc_b_arrive） */
  b_arrive_intro: {
    id: 'b_arrive_intro',
    npc: 'aliu',
    lines: [
      {
        text: '【街角舞台】灯泡串一盏接一盏亮起来。有人从墙上翻身跳下，'
          + '落地时把地上的灰踢出一小团。',
      },
      {
        text: '「嘿！搭档！」她拍掉手上的灰，「你也听见了吧？'
          + '这地方的风是能打拍的！你信不信？」',
      },
      {
        text: '「别急着上台。上台丢人是会被人记住的。」',
        choices: [
          { text: '那我先跟你学。', next: 3, flag: 'scene_b_humble' },
          { text: '我不用学，直接上。', next: 4, flag: 'scene_b_bold' },
        ],
      },
      {
        text: '「聪明！」她把鼓棒塞进你手里，'
          + '「先去打四下，别抢拍。抢拍的人脸上都写着自己抢拍了。」',
        end: true,
        effect: { favor: 6 },
      },
      {
        text: '「有种。」她笑得眼睛弯起来，然后又慢慢收住，'
          + '「……那我劝你还是去打四下。台上那面鼓，会替所有人记住你」',
        end: true,
        effect: { favor: 3, trust: 2 },
      },
    ],
  },

  /** 鼓前预热（锚点 anc_b_drum，首次按 E） */
  b_aliu_first_meet: {
    id: 'b_aliu_first_meet',
    npc: 'aliu',
    lines: [
      {
        text: '「四下。」她竖起四根手指，「不多不少。'
          + '一拍一下，我数到四就停。」',
      },
      {
        text: '「这条街以前有个鼓手，比我厉害。」她说话时还在笑，'
          + '「后来他走了。鼓留在台上，一直是热的。」',
        choices: [
          { text: '他为什么走？', next: 2, flag: 'scene_b_asked_drummer' },
          { text: '那这四下，我替他打。', next: 3, flag: 'scene_b_for_him' },
        ],
      },
      {
        text: '她愣了一下，笑意还在，声音低了下去。'
          + '「……没人知道。走吧，先打四下。」',
        end: true,
        effect: { favor: 4, trust: 3 },
      },
      {
        text: '「替？」她抬头看你，忽然安静了两秒，「……行啊，搭档。'
          + '那这四下，得打准点。」',
        end: true,
        effect: { favor: 7, trust: 4 },
      },
    ],
  },

  /** 打碟台难度选择（锚点 anc_b_dj）—— 选项即档位，flag 交给 integration 读 */
  b_dj_panel: {
    id: 'b_dj_panel',
    npc: 'aliu',
    lines: [
      {
        text: '【互动打碟台】推子滑到位时会发出一声很轻的"咔"，'
          + '像有人在很远的地方点头。',
      },
      {
        text: '「速度你自己挑。」阿琉把耳机挂在脖子上，'
          + '「快了好看但是容易散，慢了稳但是容易睡着。挑一个。」',
        choices: [
          { text: '慢一点，我想打准。', next: 2, flag: 'rhythm_slow' },
          { text: '原速。就这条街的拍。', next: 3, flag: 'rhythm_normal' },
        ],
      },
      {
        text: '「懂。」她把推子压下去一档，「准比快难。'
          + '能承认这一点的人不多。」',
        end: true,
        effect: { trust: 3 },
      },
      {
        text: '「原速。」她笑了，「原速最难藏拙——不过你要是打下来，'
          + '整条街今晚都归你。」',
        end: true,
        effect: { favor: 3 },
      },
    ],
  },

  /** 涂鸦墙（锚点 anc_b_wall，世界观碎片） */
  b_wall_lore: {
    id: 'b_wall_lore',
    npc: 'aliu',
    lines: [
      {
        text: '【涂鸦音符砖墙】砖缝里嵌着颜料，一层压着一层，'
          + '像有人在这里改了又改，改了十几年。',
      },
      {
        text: '「这墙上的音符，不是我画的。」阿琉抬手拍了拍砖，'
          + '「我搬来的时候就在了。有的画得比我好。」',
      },
      {
        text: '「世界的声音断掉以后，很多地方就哑了。」她难得说完整一句话，'
          + '「这面墙一直没哑。所以我留在这儿——总得有个地方还记得怎么唱。」',
        end: true,
        flag: 'scene_b_wall_seen',
        effect: { favor: 4, trust: 5 },
      },
    ],
  },

  // ==========================================================================
  // C 岛 · 休整岛 / 回声酒馆 —— 聆月
  // ==========================================================================

  /** 落地（锚点 anc_c_arrive） */
  c_arrive_intro: {
    id: 'c_arrive_intro',
    npc: 'lingyue',
    lines: [
      {
        text: '【回声酒馆】炉火在烧，风铃在响，可这里没有一点音乐——'
          + '唱片机停着，唱针悬在半空。',
      },
      {
        text: '「……你来了。」她没有起身，' 
          + '「这里最安静。所以最适合听。」',
      },
      {
        text: '「坐一下吧。你身上现在有三段声音，都还乱着。」',
        end: true,
        effect: { trust: 3 },
      },
    ],
  },

  /** 吧台线索（锚点 anc_c_bar）—— 只说感觉，不说数字 */
  c_lingyue_clue: {
    id: 'c_lingyue_clue',
    npc: 'lingyue',
    lines: [
      {
        text: '她擦杯子的动作停了。「你走到这里，是为了找它，还是为了找她？」',
      },
      {
        text: '「我做过一个梦。」她看着炉火，「梦见一段旋律，'
          + '先往上扬，扬到很高的地方；然后塌下去，塌得很深；最后……回到原处。」',
      },
      {
        text: '「顺序不是数字。」她轻轻摇头，「是你听的时候，心里那一下起伏。记住那个起伏就够了。」',
        choices: [
          { text: '那台唱片机，能放出它吗？', next: 3, flag: 'scene_c_ask_player' },
          { text: '为什么是我来记？', next: 4, flag: 'scene_c_ask_why' },
        ],
      },
      {
        text: '「能。它认得这个顺序。」她把唱针抬起来，「摆对了，它会自己唱下去。」',
        end: true,
        flag: 'scene_c_bar_talked',
        effect: { trust: 4 },
      },
      {
        text: '她沉默了很久。「因为你会听。会听的人不多。」'
          + '「……去吧，把它摆对。」',
        end: true,
        flag: 'scene_c_bar_talked',
        effect: { trust: 6, favor: 2 },
      },
    ],
  },

  /** 唱片墙兜底提示（锚点 anc_c_wall，连错 3 次后） */
  c_wall_hint: {
    id: 'c_wall_hint',
    npc: 'lingyue',
    lines: [
      {
        text: '【黑胶唱片墙】墙上几十张唱片，只有三张的边角磨得发亮。',
      },
      {
        text: '「那三张常被拿起来。」她没有直接说顺序，'
          + '「一张很亮，一张很低，还有一张——总被放回原来的位置。」',
      },
      {
        text: '「你听得出来的。」她把手收进袖子里，「先别急着按。」',
        end: true,
        flag: 'scene_c_wall_seen',
        effect: { trust: 2 },
      },
    ],
  },

  // ==========================================================================
  // D 岛 · 终局岛 / 遗迹乐台 —— 无名歌者「残影」（聆月代言）
  // ==========================================================================

  /** 落地（锚点 anc_d_arrive，无回程） */
  d_arrive_intro: {
    id: 'd_arrive_intro',
    npc: 'lingyue',
    lines: [
      {
        text: '【遗迹乐台】环形石阶一层层沉进地下，风从竖琴拱门那侧过来，'
          + '带着像弦被拨了一下的余音。',
      },
      {
        text: '「……你也走到这里了。」声音很轻，像是从石阶底下传上来的——'
          + '「我是残影。她听不见你，我替你听。」',
      },
      {
        text: '「这里以前站满了人。现在只剩台阶。」'
          + '「门不认钥匙，只认顺序——你带回来的是顺序，不是答案。」',
        end: true,
        effect: { trust: 3 },
      },
    ],
  },
};

/** 供接线方一次性取全部 id（QA/GREP 用） */
export const ISLAND_SCRIPT_IDS = Object.keys(ISLAND_SCRIPTS);

export default ISLAND_SCRIPTS;
