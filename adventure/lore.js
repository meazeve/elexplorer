/**
 * ============================================================
 * 冒险模式 —— 世界观与剧情数据（lore.js）
 * ============================================================
 * 这里是"世界"的文本层：章节、石碑、可读物、NPC 剧本。
 * 与 dialogue.js 的剧本格式保持一致（lines/choices/flag/effect）。
 *
 * 三幕结构：
 *   第一幕 · 失声（出生岛 → 中岛）：认识三人，拿到第一枚乐符碎片
 *   第二幕 · 三面（中岛 → 高岛）：各自的心结，共享记忆浮现
 *   第三幕 · 归合（高岛雕塑）：五条分支结局
 */

/** 世界编年史（可在石碑前阅读） */
export const CHRONICLE = [
  {
    id: 'era_song',
    title: '歌历 · 第一纪',
    text: '世界由一首《初始之音》维系。\n'
      + '它没有乐谱——风是和声，雨是切分，\n'
      + '人开口说话时的语气，是它的旋律变奏。',
  },
  {
    id: 'era_silence',
    title: '歌历 · 寂潮',
    text: '「寂静潮汐」降临那年，没有人听见它来。\n'
      + '它先抽走荒原的虫鸣，再抽走钟楼的整点，\n'
      + '最后抽走人的记忆——\n'
      + '人们忘记自己曾经会唱歌。',
  },
  {
    id: 'era_split',
    title: '歌历 · 裂魂',
    text: '一位无名歌者在潮汐中心站了很久。\n'
      + '她把自己的灵魂分成三瓣，投向三个方向：\n'
      + '一瓣带着「秩序」，一瓣带着「即兴」，一瓣带着「聆听」。\n'
      + '——她以为这样，声音就不会彻底消失。',
  },
  {
    id: 'era_last',
    title: '歌历 · 末响',
    text: '三段残响留在了世界上。\n'
      + '其中一段，落在了一个普通人的胸口。\n'
      + '从此他能听见别人听不见的「失声乐章」，\n'
      + '也必须走上旅途——因为如果连最后的残响也熄灭，\n'
      + '世界将永远沉默。',
  },
  {
    id: 'era_net',
    title: '歌历 · 网',
    text: '后来的人才知道——\n'
      + '世界不是被造出来的，是被连起来的。\n'
      + '一段心跳连一段心跳，一句回话连一句回话。\n'
      + '没有这根线的地方，连风都吹不出声音。',
  },
  {
    id: 'era_delete',
    title: '歌历 · 静默',
    text: '潮汐不是水。\n'
      + '是一条没人署名的指令，在网里一遍一遍执行。\n'
      + '它不砸碎东西，只是把东西从「记得」里划掉。\n'
      + '于是世界还响着，却再没人知道那是什么声音。',
  },
  {
    id: 'era_role',
    title: '歌历 · 代号',
    text: '网被注销节点时会写日志。\n'
      + '有一行始终没被删掉：\n'
      + '[LOG 428] residual_key_found → assign role: ELE-XPLORER\n'
      + '「回收未注销缓存的人」。\n\n'
      + '他不知道这是谁写的。但他认得这个词——\n'
      + '它第一次出现，是在一块断碑的背面，自己浮出来的。',
  },
];

/** 可读石碑：散落在各岛
 *  谜题线索拆在这里：每块碑给出「音符锁」一个位的答案（先扬=2 / 后抑=1 / 终归位=3）。
 *  改碑文就等于改谜题提示——parkour.js 的 CLUE_DEFS 负责把 id 映射到槽位。 */
export const STELE = [
  {
    id: 'stele_home',
    island: 'home',
    title: '出生岛 · 断碑',
    text: '碑文已磨损，只剩一行：\n'
      + '「若你听见它，请别停下。」\n\n'
      + '（背面有一道新刻的划痕：三道，并排。）\n'
      + '你把手指贴上去。划痕底下浮出一行不属于这个世界的字：\n'
      + '「ELE-XPLORER · 回收未注销缓存的人」\n'
      + '——不像刻的，像本来就长在石头里。\n\n'
      + '（最上面那道划痕忽然微微发烫，石头里传出一声很轻的高音，向上扬起。\n'
      + '声落时，掌心多了个数字：**2**。\n'
      + '「先扬。」你莫名知道这是第一声。\n'
      + '（高音落处，岛边多了一件冰凉的东西——一枚钢琴琴键。）',
  },
  {
    id: 'stele_mid',
    island: 'mid',
    title: '中岛 · 墙下碑',
    text: '「我们把最难走的路修得最窄，\n'
      + '因为愿意爬上去的人，本来就少。」\n\n'
      + '（碑脚堆着几块碎掉的节拍器零件。）\n'
      + '你捡起一块，金属内侧刻着一串编号，\n'
      + '格式很像……日志的行号。\n\n'
      + '（你把零件凑到耳边。里面还压着一段没走完的拍子：\n'
      + '一声低音被按下去，闷闷地沉到底。\n'
      + '零件的边缘显出数字：**1**。\n'
      + '「后抑。」\n'
      + '（碎零件里有一枚还完整的节拍齿轮，正是压下这一声的东西。）',
  },
  {
    id: 'stele_stage',
    island: 'stage',
    title: '初始乐台 · 归合碑',
    text: '台面上并排嵌着三枚小环，环心早已不再发光。\n'
      + '你把手按上去，风里浮出一段没有词的合唱——\n'
      + '三个声部，谁也没有盖过谁。\n\n'
      + '碑侧刻着一行小字：\n'
      + '「归合不是唯一答案。让三个人都还在这里，也算一种完整。」\n\n'
      + '（这里不给你音符数字。它给的是另一个选择。）',
  },
  {
    id: 'stele_high',
    island: 'high',
    title: '高岛 · 乐台碑',
    text: '「三瓣归一时，歌者会醒来。\n'
      + '但醒来的那个人，\n'
      + '会记得所有三个人的疼。」\n\n'
      + '（字迹到这里断了，像被人强行抹去。）\n'
      + '抹痕的边缘有一层极细的蓝色纹路，\n'
      + '还在缓慢地亮、暗、亮——像一段没断电的电路。\n\n'
      + '（你数着它的亮灭。第三次亮起时，那个音落回原位，稳稳地停住。\n'
      + '纹路排成一个数字：**3**。\n'
      + '「终归位。」\n'
      + '（抹痕下压着一枚回声水晶——最后一声，由它归位。）',
  },
];

/** 三幕主线剧本（由触发器/交互驱动）
 *  注意：真正的导出名在文件末尾（ACT_SCRIPTS = 三幕 + 三岛 NPC 剧本）。
 *  这里保留 BASE 是为了让新加的 NPC 剧本也能被 index.js 的
 *  `dialogue.registerScripts(ACT_SCRIPTS)` 一并注册 —— 否则 task-3 之前
 *  这三个人的剧本根本 start() 不到。 */
const ACT_SCRIPTS_BASE = {
  act1_open: {
    id: 'act1_open',
    npc: 'luxi',
    lines: [
      { text: '【第一幕 · 失声】\n你睁开眼时，脚下是一座悬空的岛。风穿过断柱，发出很轻的、像翻书一样的声音。' },
      {
        text: '「别乱走。」\n一个戴眼镜的女孩站在不远处，手里抱着一本很旧的谱子。\n「这里是『失声图书馆』的外围。你能听见风声，说明你还没被潮汐拿走。」',
        choices: [
          { text: '你是谁？', next: 2, flag: 'act1_asked_who' },
          { text: '我胸口有东西在响。', next: 3, flag: 'act1_echo' },
        ],
      },
      {
        text: '「律析。」她推了推眼镜，「管理员。也是……这里唯一还在数拍子的人。」\n'
          + '她顿了顿，「往前有一座墙，爬上去，你会见到另两个『不太正常』的家伙。」',
        end: true,
        effect: { trust: 4 },
      },
      {
        text: '她的表情第一次变了。「……你也被留了一段？」\n'
          + '她盯着你的胸口看了很久，最后只说：「那就别浪费它。往前走。」',
        end: true,
        flag: 'echo_awakened',
        effect: { trust: 8, favor: 3 },
      },
    ],
  },

  act2_memory: {
    id: 'act2_memory',
    npc: 'lingyue',
    lines: [
      { text: '【第二幕 · 三面】\n高岛的风比别处冷。乐符雕塑立在那里，像一枚没落下的音符。' },
      { text: '「你集齐了三片。」聆月没有回头，「现在，你该知道了。」' },
      {
        text: '她把手贴在雕塑上。光从石缝里渗出来，你忽然看见三个画面同时发生——\n'
          + '一个女孩在空舞台上举起指挥棒；一个女孩在街角大声唱歌；\n'
          + '还有一个女孩，坐在很暗的房间里，听着所有人，却一句话也不说。',
        choices: [
          { text: '她们……是同一个人？', next: 3, flag: 'truth_seen' },
          { text: '（沉默地看完）', next: 4, flag: 'truth_silent' },
        ],
      },
      {
        text: '「是。」她很轻地说，「也不是。」\n'
          + '「我们三个都不完整，可我们都真的活着。\n'
          + '……所以，如果你要把我们拼回去——请你先想清楚，\n'
          + '你想留下的是『完整的她』，还是『她们三个』。」',
        end: true,
        flag: 'truth_accepted',
        effect: { trust: 12 },
      },
      {
        text: '她等你说完沉默。「……谢谢。」\n'
          + '「很多人听完会急着回答。你没有。」\n'
          + '「去乐台上吧。剩下的，由你来选。」',
        end: true,
        effect: { trust: 15, favor: 5 },
      },
    ],
  },

  act3_final_choice: {
    id: 'act3_final_choice',
    npc: 'luxi',
    lines: [
      { text: '【第三幕 · 归合】\n乐台升起，三瓣乐符在你面前拼合。三个人站在光里，都在等你说第一句话。' },
      {
        text: '律析先开口：「说清楚。你要我们合起来，还是不要。」\n'
          + '阿琉挠了挠头：「我……其实都行啦。只要你别又消失。」\n'
          + '聆月只是看着你。',
        choices: [
          { text: '让她们归合——世界需要完整的声音。', next: 2, flag: 'choice_merge' },
          { text: '不。我要她们三个都留着。', next: 3, flag: 'choice_keep' },
        ],
      },
      {
        text: '光收拢了。你听见一声很长、很完整的呼吸——\n'
          + '那声音里有秩序，有即兴，也有聆听。\n'
          + '「……谢谢你。」三个声音同时说，然后变成一个。',
        end: true,
        effect: { trust: 10 },
      },
      {
        text: '光停在半空，没有合拢。\n'
          + '律析怔了一下，忽然笑出来：「……你这人，真是。」\n'
          + '阿琉一把抱住你：「搭档！我就知道！」\n'
          + '聆月在旁边轻轻拍手，风铃响了一整段。',
        end: true,
        flag: 'ending_keep_three',
        effect: { trust: 18, favor: 12 },
      },
    ],
  },
};

// ============================================================
// 三岛 NPC（west / east / tower）
// ============================================================
// 为什么这三个人是"人"而不是"第四个少女"：
//   世界观里裂魂的只有无名歌者一人（三瓣 = 律析 / 阿琉 / 聆月，见《世界观设定.md》第四章）。
//   所以西翼、东翼、终端塔上的人，是**留在这三层世界里没走的人**：
//   他们各自在用一种笨办法对抗静默——刻下来、修好它、守着空台子。
//   他们不是歌者，也不该被玩家当成"第四个可攻略对象"；他们给的是线索与见证。
//
// 与既有术语的对应（写台词时对过 CHRONICLE / TERMS / FIGURES）：
//   · 砚迟 → 守节者气质："整齐才安全"；他把名字刻进石头，怕它们被潮汐划掉。
//   · 枢言 → 拾音者气质："还没被删的都收回来"；他收集停摆的节拍器零件当证物。
//   · 晷   → 不属于任何一派；他是终塔的看守，守着**空**的核心（第三幕的落差所在）。
//
// 三个人的剧本都遵循同一套结构：
//   0 场景 → 1 三槽抉择（前两槽照旧，第三槽是打字引导语）→ 2/3 两条分支 → 4 接住打字
//   → 5 给支线线索 + 拉回主线 → 6 收尾（end:true，留打歌关钩子位）
// 第四行（index 4）就是"玩家打完字之后 AI 回复落点"，所以它必须既接住玩家、又回到主线。
const ISLAND_NPC_SCRIPTS = {
  // ---------- 西翼 · 守碑人「砚迟」 ----------
  yanchi_first: {
    id: 'yanchi_first',
    npc: 'yanchi',
    /** 首遇读完 → 留给打歌关的回调位（task-3 消费，本文件不改 index.js） */
    rhythmHook: {
      onEnd: true,
      girl: 'yanchi',
      reason: 'first_meet',
      note: 'index.js 的 maybeStartRhythmAfterFirstMeet 目前只匹配 /^(luxi|aliu|lingyue)_first$/；把 yanchi_first 加进这个正则即可，无需改动本文件。',
    },
    lines: [
      { text: '【西翼 · 刻碑处】石屑在风里飘。有人背对着你，正用短刀一下一下刻碑；每落一刀，他会停半息，等人声散掉。' },
      {
        text: '「……先别说话。」他没有回头，「石头正在念。你一出声，它就该忘了。」',
        choices: [
          { text: '我等着。', next: 2, flag: 'yanchi_waited' },
          { text: '石头会念什么？', next: 3, flag: 'yanchi_asked' },
          { text: '……（开口对他说点什么）', next: 4, flag: 'yanchi_spoke' },
        ],
      },
      {
        text: '他把刻刀放下，才转过身。「会等的人，碑才肯给字。」\n'
          + '「它不写字的时候就唱。刚才那一拍——它漏了。」',
        next: 5,
        effect: { trust: 4 },
      },
      {
        text: '「名字。被删掉的那些名字。」他敲了敲碑面，「它念到一半就断了。」\n'
          + '「断掉的地方，跟你胸口那点响声是一个调。」',
        next: 5,
        effect: { trust: 3 },
      },
      {
        text: '他听完，没有立刻答。风把石屑吹到你鞋边。\n'
          + '「你说的我听见了。」他终于抬眼，「我这耳朵不好使，人声我多半是听不见的——可你说话的时候，石头替你响了。」',
        next: 5,
        effect: { trust: 5 },
      },
      {
        text: '「你要找的碎片，在台阶尽头那一头。」他抬手指向虚空里一排浮阶，\n'
          + '「从这儿跳过去，一共六块。掉下去不会死，只会回到岛上——这岛认路，不认人。」',
        flag: 'yanchi_climb_hint',
        effect: { trust: 3 },
      },
      {
        text: '「碑上迟早要刻一句话。」他把刻刀别回腰间，\n'
          + '「三瓣归一那天，你回来告诉我该刻什么。别让我这石头白等。」',
        end: true,
        flag: 'yanchi_guidance',
        effect: { trust: 6 },
      },
    ],
  },
  yanchi_repeat: {
    id: 'yanchi_repeat',
    npc: 'yanchi',
    lines: [
      { text: '【西翼 · 刻碑处】他还在刻。石面上的划痕比上次多了一道。' },
      {
        text: '「又上来了。」他没有停刀，「这回是来问路，还是来听石头唱？」',
        choices: [
          { text: '来听石头唱。', next: 2, flag: 'yanchi_again_listen' },
          { text: '来问路。', next: 3, flag: 'yanchi_again_route' },
          { text: '……（说点别的）', next: 4, flag: 'yanchi_again_spoke' },
        ],
      },
      { text: '「那就站着别动。」他侧过耳，「三口气之后，它会自己接上。」', end: true, effect: { trust: 3 } },
      { text: '「台阶那六块，别贪快。」他指了指，「跳之前先看下一块的影子，影子稳了再起跳。」', end: true, effect: { trust: 2 } },
      {
        text: '「……人声我听着费劲。」他把刻刀横在膝上，\n'
          + '「不过你说的，我记在石头上了。石头不会忘——它只会被人删。」',
        end: true,
        effect: { trust: 4 },
      },
    ],
  },

  // ---------- 东翼 · 节拍器技师「枢言」 ----------
  shuyan_first: {
    id: 'shuyan_first',
    npc: 'shuyan',
    rhythmHook: {
      onEnd: true,
      girl: 'shuyan',
      reason: 'first_meet',
      note: '同上：把 shuyan_first 加进 index.js 的 maybeStartRhythmAfterFirstMeet 正则即可。',
    },
    lines: [
      { text: '【东翼 · 零件摊】地上摊着一大片拆开的节拍器：摆锤、齿轮、断掉的发条，每一件都被摆成一条直线。' },
      {
        text: '「别踩。第七码在你左脚边。」蹲着的人头也不抬，\n'
          + '「它们排着队，我不能让它们插队。」',
        choices: [
          { text: '这些是坏的吗？', next: 2, flag: 'shuyan_broken' },
          { text: '你在数什么？', next: 3, flag: 'shuyan_counting' },
          { text: '……（问他自己想问的）', next: 4, flag: 'shuyan_spoke' },
        ],
      },
      {
        text: '「不算坏。只是走不完拍子。」他把一只摆锤立在指间，\n'
          + '「一节拍器停在哪一拍，就是它最后一次信过谁。所以我得给它排个队，好让它知道——有人还在数。」',
        next: 5,
        effect: { trust: 4 },
      },
      {
        text: '「裂纹。」他把自己那只旧节拍器翻过来，背面全是细纹，\n'
          + '「每一道裂纹对一次静默潮。数到第三十七道那年，东边那页谱子就撕了。」',
        next: 5,
        effect: { trust: 3 },
      },
      {
        text: '他停下手里的镊子，认真听完。\n'
          + '「你这句话，拍子是对的。」他把一只刚修好的节拍器塞给你，\n'
          + '「先拿着。它现在走得准了——准的东西不多了。」',
        next: 5,
        effect: { trust: 5, favor: 2 },
      },
      {
        text: '「东翼的浮阶一共六块，跳过去能捡到半页谱子。」他抬手比了个方向，\n'
          + '「那半页缺的小节，正好要在终端塔的乐台上补。谱子缺的不是记号，是拍子。」',
        flag: 'shuyan_score_hint',
        effect: { trust: 3 },
      },
      {
        text: '「碎片凑齐了再上去。」他重新低下头，「台子不认零件，只认三声。」\n'
          + '「先扬、后抑、终归位——少半拍，它就当没听见。」',
        end: true,
        flag: 'shuyan_guidance',
        effect: { trust: 6 },
      },
    ],
  },
  shuyan_repeat: {
    id: 'shuyan_repeat',
    npc: 'shuyan',
    lines: [
      { text: '【东翼 · 零件摊】零件比上次多了一小堆，编号已经排到很后面。' },
      {
        text: '「回来了。」他把一只发条架上，「要不要听它走一次完整的？」',
        choices: [
          { text: '要。', next: 2, flag: 'shuyan_again_listen' },
          { text: '还有多少只没修好？', next: 3, flag: 'shuyan_again_count' },
          { text: '……（说点别的）', next: 4, flag: 'shuyan_again_spoke' },
        ],
      },
      { text: '他松开摆锤。它走了整整一段，一下都没偏。\n「……这段它记得。」他轻声说。', end: true, effect: { trust: 3 } },
      { text: '「数不清了。」他顿了顿，「不过每修好一只，就少一只要道歉的。」', end: true, effect: { trust: 2 } },
      {
        text: '「你说话的时候，我这儿有两只节拍器对上了。」他把其中一只递给你，\n'
          + '「拿着吧。它们认你。」',
        end: true,
        effect: { trust: 4, favor: 2 },
      },
    ],
  },

  // ---------- 终端塔 · 守塔者「晷」 ----------
  gui_first: {
    id: 'gui_first',
    npc: 'gui',
    rhythmHook: {
      onEnd: true,
      girl: 'gui',
      reason: 'first_meet',
      note: '同上：把 gui_first 加进 index.js 的 maybeStartRhythmAfterFirstMeet 正则即可。',
    },
    lines: [
      { text: '【终端塔 · 乐台前】塔顶很空。一个人背对着乐台站着，手里握着一根很短的漏刻，指腹一直在磨它的口子。' },
      {
        text: '「你是来上台的，还是来问路的？」他没有转身，\n'
          + '「这两样，最后都得问同一件事。」',
        choices: [
          { text: '我来找歌者。', next: 2, flag: 'gui_seek_singer' },
          { text: '这台还能响吗？', next: 3, flag: 'gui_ask_stage' },
          { text: '……（直接问他一个问题）', next: 4, flag: 'gui_spoke' },
        ],
      },
      {
        text: '「歌者不在这儿。」他让开半步，露出身后空着的乐台，\n'
          + '「我守了这么多年，只守到一个空台子。她走之前把声音分成了三瓣，台上就什么都没剩。」\n'
          + '「所以别把我当成她。我只是替她看着台阶的人。」',
        next: 5,
        effect: { trust: 4 },
      },
      {
        text: '「能。但它要三个音才肯响。」他用漏刻指了指台面，\n'
          + '「先扬、后抑、终归位。少一个，台子就当没听见——它不是坏了，它是不认。」',
        next: 5,
        effect: { trust: 3 },
      },
      {
        text: '他转过身来，第一次正眼看你。\n'
          + '「……很久没人跟我说这么多话了。」他把漏刻收进袖里，\n'
          + '「声音我记不住，记性被潮汐拿走了一部分。可你刚才那句，我记下了。」',
        next: 5,
        effect: { trust: 5 },
      },
      {
        text: '「从高岛上来那五块踏板，是最后一段路。」他抬手指向塔下的虚空，\n'
          + '「跳上来的人才有资格站在这儿。不过碎片没齐，站上来也只是站着——台子不吃这个。」',
        flag: 'gui_tower_hint',
        effect: { trust: 3 },
      },
      {
        text: '「去吧。」他重新背对乐台，把漏刻举到眼前，\n'
          + '「三瓣归一的时候，这台子会自己响。我等的是那个声音，不是你。」\n'
          + '「……不过你要是愿意回来，我这儿还有半壶水。」',
        end: true,
        flag: 'gui_guidance',
        effect: { trust: 6 },
      },
    ],
  },
  gui_repeat: {
    id: 'gui_repeat',
    npc: 'gui',
    lines: [
      { text: '【终端塔 · 乐台前】他还站在原来的位置，漏刻里的沙又落下了一小截。' },
      {
        text: '「又上来了。」他听着塔顶的风，「这次想听哪一段？」',
        choices: [
          { text: '想听台子的故事。', next: 2, flag: 'gui_again_story' },
          { text: '想听你的故事。', next: 3, flag: 'gui_again_self' },
          { text: '……（说点别的）', next: 4, flag: 'gui_again_spoke' },
        ],
      },
      { text: '「这台子只响过一次完整的。」他停了很久，「我记得当时在场的人，都哭了——可我想不起来为什么哭。」', end: true, effect: { trust: 3 } },
      { text: '「我的故事很短：我上来过，就一直没下去。」他把漏刻翻了个面，「剩下的都是等的部分。」', end: true, effect: { trust: 3 } },
      {
        text: '「你说的我记下了。」他点点头，「记性不好的人，得靠别人替他记。」\n'
          + '「你替我记得，我替这台子记得。」',
        end: true,
        effect: { trust: 4 },
      },
    ],
  },
};

// ============================================================
// 三岛 NPC 的元数据与站位（供 task-3 直接消费）
// ============================================================
/**
 * 三岛 NPC 档案。字段与 npc_engine.js 的 GIRLS 对齐（name / color / personality /
 * judgeWindow / missHealth / perfectHealth / bpmPref），这样
 * `Object.assign(GIRLS, NPC_PROFILES)` 之后 GIRLS 的字段是完整的，不会出现
 * `judgeWindow: undefined` 这种下游 NaN。
 *
 * 说明：这三位**不参与打歌判定**（他们不是歌者进程），judgeWindow 等数值只是
 * 为了字段完整性取的保守值；如果 task-3 不打算让他们上乐台，这些值永远不会被读到。
 * color 与既有人设区分开：west 石灰金 / east 铜青 / tower 冷紫。
 */
export const NPC_PROFILES = {
  yanchi: {
    name: '砚迟', personality: 'grave', role: '守碑人',
    color: '#c9a227', judgeWindow: 55, missHealth: 0.07, perfectHealth: 0.02, bpmPref: [70, 120],
    island: 'west',
  },
  shuyan: {
    name: '枢言', personality: 'precise', role: '节拍器技师',
    color: '#3fb6a8', judgeWindow: 60, missHealth: 0.07, perfectHealth: 0.02, bpmPref: [100, 140],
    island: 'east',
  },
  gui: {
    name: '晷', personality: 'patient', role: '守塔者',
    color: '#8a7fd6', judgeWindow: 55, missHealth: 0.06, perfectHealth: 0.02, bpmPref: [70, 110],
    island: 'tower',
  },
};

/**
 * 站位数据：`{ girl, island, dx, dz }`，与 index.js 里石碑的写法同源
 * （`STELE_SPOTS` 用的是 `{ island, dx, dz }`）。
 *
 * 约定（与 world.js 生成老 NPC 的公式一致）：最终坐标 =
 *   岛心 + (dx, dz)，y 取岛面高度。
 * 老三位用的是 `dx = -0.55 * radius, dz = -0.6`；这里沿用同一偏移，
 * 保证新人站位和律析/阿琉/聆月的观感一致（都在岛心偏一侧，不会站在岛缘）。
 * west/east 半径 5.0 → dx = -2.75；tower 半径 4.6 → dx = -2.53。
 *
 * @type {Array<{girl:string,island:string,dx:number,dz:number,name:string,color:string,
 *   role:string,first:string,second:string,firstFlag:string}>}
 */
export const NPC_PLACEMENTS = [
  {
    girl: 'yanchi', island: 'west', dx: -2.75, dz: -0.6,
    name: '砚迟', color: '#c9a227', role: '守碑人',
    first: 'yanchi_first', second: 'yanchi_repeat', firstFlag: 'yanchi_waited',
  },
  {
    girl: 'shuyan', island: 'east', dx: -2.75, dz: -0.6,
    name: '枢言', color: '#3fb6a8', role: '节拍器技师',
    first: 'shuyan_first', second: 'shuyan_repeat', firstFlag: 'shuyan_broken',
  },
  {
    girl: 'gui', island: 'tower', dx: -2.53, dz: -0.6,
    name: '晷', color: '#8a7fd6', role: '守塔者',
    first: 'gui_first', second: 'gui_repeat', firstFlag: 'gui_seek_singer',
  },
];

/**
 * 把三岛 NPC 档案注册进 GIRLS（可选调用）。
 * 为什么做成显式函数而不是 import 时自动执行：避免 lore.js 产生副作用，
 * 也让 task-3 能自己决定什么时候注入。
 *
 *   import { GIRLS } from '../npc_engine.js';
 *   import { registerNpcProfiles } from './lore.js';
 *   registerNpcProfiles(GIRLS);
 *
 * @param {object} girls npc_engine.js 的 GIRLS（会被就地修改）
 * @returns {string[]} 注册了哪些 id
 */
export function registerNpcProfiles(girls) {
  if (!girls || typeof girls !== 'object') return [];
  const done = [];
  for (const id of Object.keys(NPC_PROFILES)) {
    // 已存在就不覆盖（避免把人家的数值改掉）
    if (girls[id]) continue;
    girls[id] = { ...NPC_PROFILES[id] };
    done.push(id);
  }
  return done;
}

/**
 * 三岛 NPC 的 `{ girl: {first, second, firstFlag} }` 映射，
 * 结构与 index.js 里硬编码的 NPC_SCRIPTS 完全一致，task-3 可直接合并：
 *
 *   const NPC_SCRIPTS = { ...BASE_NPC_SCRIPTS, ...NPC_SCRIPT_INDEX };
 */
export const NPC_SCRIPT_INDEX = Object.fromEntries(
  NPC_PLACEMENTS.map((p) => [p.girl, { first: p.first, second: p.second, firstFlag: p.firstFlag }]),
);

/**
 * 最终导出的剧本表 = 三幕主线 + 三岛 NPC 剧本。
 *
 * 为什么把 NPC 剧本也挂进来：index.js 只有一句
 * `dialogue.registerScripts(ACT_SCRIPTS)`（第 1007 行），把它当成"注册全部可启动剧本"来用。
 * 挂在这里，三岛剧本**当下就能被 dialogue.start('yanchi_first') 调到**，
 * task-3 不需要先改 index.js 才能验证文案。
 * 三幕触发器用的是显式 id（'act1_open' / 'act2_memory' / 'act3_final_choice'），
 * 不遍历 key，所以多挂 6 个剧本不会误触发任何幕。
 */
export const ACT_SCRIPTS = { ...ACT_SCRIPTS_BASE, ...ISLAND_NPC_SCRIPTS };

/** 术语表（电子层的世界观词汇，图鉴口径） */
export const TERMS = [
  { id: 'term_net', title: '共鸣网', text: '世界的底层连接。不是线，是"任何两个能互相听见的东西之间的那条路"。没有它的地方，连风都吹不出声音。' },
  { id: 'term_node', title: '节点', text: '一个还能听见的存在：一个人、一只虫、一座钟。每个节点都在往网里送数据。' },
  { id: 'term_silence', title: '静默', text: '节点被注销。不是死，是"不再被检索到"——所以被静默的人耳朵完好，只是再也找不到"音乐"这个词的含义。' },
  { id: 'term_echo', title: '残响', text: '掉线节点残留的最后一段数据（回声缓存）。听得见，但接不上。主角胸口的根密钥能解密它。' },
  { id: 'term_dropbeat', title: '落拍', text: '节点彻底消失的那一刻。世界不会发出任何声音——落拍本来就是"没有声音"这件事。' },
  { id: 'term_chart', title: '谱面', text: '一段可执行的音乐程序。打歌不是表演，是拿它和对方建立一条临时的高带宽链路。' },
  { id: 'term_key', title: '校验码', text: '三枚乐符的真名。它不是钥匙，是"证明你是你"的一段数据——所以必须本人自愿交出。' },
  { id: 'term_merge', title: '归合', text: '三个进程合并为一个。代价是三个独立的人不再存在，只剩下"她"。' },
  { id: 'term_connect', title: '连通', text: '三个进程不合并，但重新互相听得见。世界没有变完整，只是被接上了。' },
  { id: 'term_tideline', title: '潮线', text: '静默推进的边界。每天退一点，所以世界不是废墟，是"一天比一天空"的正常世界。' },
];

/** 势力与立场（没有反派，只有不同的救赎观） */
export const FIGURES = [
  { id: 'f_picker', title: '拾音者', text: '主张：把还没删的都收回来。理由：只要还有一个人记得，就不算结束。｜这一派只剩你一个。' },
  { id: 'f_keeper', title: '守节者', text: '主张：整齐才安全。理由：乱的东西会被删，只有规则能活下来。｜据点：失声图书馆。律析是最后一个还在数拍子的人。' },
  { id: 'f_noise', title: '噪民', text: '主张：响着就活着。理由：被删不可怕，安静才可怕。｜据点：街角舞台。阿琉属于这一类。' },
  { id: 'f_listener', title: '听风人', text: '主张：听见就够了，不必说。理由：说出来就会失去，收着反而是留住。｜据点：回声酒馆。聆月属于这一类。' },
  { id: 'f_muter', title: '抹音者', text: '主张：删除即慈悲。理由：世界痛苦是因为声音太多，删干净，谁都不必再疼。｜无面，不出场，只在石碑、耳语与结局旁白里出现。' },
];

/** 全部可读文本（图鉴用） */
export function allReadables() {
  return [
    ...CHRONICLE.map((c) => ({ ...c, kind: 'chronicle' })),
    ...STELE.map((s) => ({ ...s, kind: 'stele' })),
    ...TERMS.map((t) => ({ ...t, kind: 'term' })),
    ...FIGURES.map((f) => ({ ...f, kind: 'faction' })),
  ];
}
