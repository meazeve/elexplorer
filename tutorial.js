/**
 * ============================================================
 * 《Elexplorer（电子探索）》—— 第一关 · 光标指引新手教程（tutorial.js）
 * ============================================================
 * 设计借鉴（按你给的清单落地）：
 *   - gameprogrammingpatterns.com「状态机模式」：教程是显式状态机
 *     GUIDE（光标指引）→ AWAIT_HIT（等待命中）→ COMMENT（她点评）→ 下一步
 *   - yarnspinner.dev 的对话脚本思路：台词写成"节点脚本"（带标签、顺序执行），
 *     不散落在业务代码里。
 *   - 音游教学原则（exceed7 谱面课）：**一次只引入一种符号**，解锁顺序固定。
 *     本教程的顺序是 tap → hold → slide → flick → 连打，与 chartgen.js 的
 *     段落解锁（intro 只有 tap、verse 加 hold、build 加 slide、chorus 加 flick）一一对应；
 *     改这里时请同步 chartgen 的 SECTION_RULES，否则主线谱会教出没学过的符号。
 *
 * 铁律：教学关**不会失败**——血量锁 0.6 以上，Miss 只换来她一句吐槽。
 */

export const TUTORIAL_BPM = 100;
export const TUTORIAL_MOBILE_BPM = 80;

/**
 * 教学脚本（Yarn 风格节点）。
 * note 存在 → 这一步要玩家打一个音符；keyHint 画在光标旁。
 */
export const TUTORIAL_SCRIPT = [
  { id: 'welcome', text: '欢迎来到节拍图书馆。我是管理员律析——先学会借书的规矩。', npc: 'greet' },

  { id: 'tap_d', note: { type: 'tap', lane: 0 }, keyHint: 'D', lane: 0,
    text: '看到那条发亮的轨道了吗？音符落到白线时，按 D。', npc: 'tutorial' },
  { id: 'tap_f', note: { type: 'tap', lane: 1 }, keyHint: 'F', lane: 1,
    text: '第二轨，按 F。别抢拍，听节拍器。', npc: 'tutorial' },
  { id: 'tap_j', note: { type: 'tap', lane: 2 }, keyHint: 'J', lane: 2,
    text: '第三轨交给右手，按 J。', npc: 'tutorial' },
  { id: 'tap_k', note: { type: 'tap', lane: 3 }, keyHint: 'K', lane: 3,
    text: '最边上那轨，按 K。', npc: 'tutorial' },

  { id: 'hold', note: { type: 'hold', lane: 1, duration: 1.2 }, keyHint: 'F（按住）', lane: 1,
    text: '金色长条来了——按住 F 别松，等它走完再放。', npc: 'tutorial' },

  { id: 'slide_left', note: { type: 'slide', lane: 2, direction: 'left' }, keyHint: '←', lane: 2,
    text: '红色箭头是滑动音符。它指向左，就按 ←。', npc: 'tutorial' },
  { id: 'slide_up', note: { type: 'slide', lane: 3, direction: 'up' }, keyHint: '↑', lane: 3,
    text: '再来一个，这次朝上，按 ↑。', npc: 'tutorial' },

  // 第四种符号：弹击。旧版教程到这里就结束了，玩家第一次见到 Flick 是在副歌里——
  // 这是"教过的没用到、用到的没教过"，所以补两拍，方向一个左一个上。
  { id: 'flick_left', note: { type: 'flick', lane: 2, direction: 'left' }, keyHint: '←（甩）', lane: 2,
    text: '紫色四角星是弹击。它朝左——按 ← 时要干脆，别拖。', npc: 'tutorial' },
  { id: 'flick_up', note: { type: 'flick', lane: 3, direction: 'up' }, keyHint: '↑（甩）', lane: 3,
    text: '最后一个朝上，按 ↑ 甩出去。四种符号，到这儿就齐了。', npc: 'tutorial' },

  { id: 'combo_intro', text: '最后连打三个——D、F、J，跟上拍子。', npc: 'tutorial' },
  { id: 'combo_1', note: { type: 'tap', lane: 0 }, keyHint: 'D', lane: 0, gap: 0.6 },
  { id: 'combo_2', note: { type: 'tap', lane: 1 }, keyHint: 'F', lane: 1, gap: 0.6 },
  { id: 'combo_3', note: { type: 'tap', lane: 2 }, keyHint: 'J', lane: 2, gap: 0.6 },

  { id: 'finish', text: '规矩都学会了。去把谱面借出来吧——别给我弄丢。', npc: 'praise' },
];

export const TUTORIAL_MOBILE_SCRIPT = [
  { id: 'welcome', text: '欢迎来到节拍图书馆。我是管理员律析——跟着亮起的轨道，用手指就能学会。', npc: 'greet' },
  { id: 'tap_0', note: { type: 'tap', lane: 0 }, mobileHint: '点按', lane: 0,
    text: '音符到白线时，轻点亮起的轨道。一次只点一条。', npc: 'tutorial' },
  { id: 'tap_1', note: { type: 'tap', lane: 1 }, mobileHint: '点按', lane: 1,
    text: '很好，第二轨也轻点一下。', npc: 'tutorial' },
  { id: 'tap_2', note: { type: 'tap', lane: 2 }, mobileHint: '点按', lane: 2,
    text: '第三轨，跟着节拍轻点。', npc: 'tutorial' },
  { id: 'tap_3', note: { type: 'tap', lane: 3 }, mobileHint: '点按', lane: 3,
    text: '最后一轨也轻点一下，慢慢来。', npc: 'tutorial' },
  { id: 'hold', note: { type: 'hold', lane: 1, duration: 1.2 }, mobileHint: '按住 → 松开', lane: 1,
    text: '金色长音：在白线处按住，等长条走完再松开。', npc: 'tutorial' },
  { id: 'slide_left', note: { type: 'slide', lane: 2, direction: 'left' }, mobileHint: '向左滑', lane: 2,
    text: '箭头音符：从亮起的轨道开始，顺箭头滑动，在白线附近抬起手指。', npc: 'tutorial' },
  { id: 'slide_up', note: { type: 'slide', lane: 3, direction: 'up' }, mobileHint: '向上滑', lane: 3,
    text: '再试一次，沿箭头方向滑动，并在白线附近抬起。', npc: 'tutorial' },
  { id: 'flick_left', note: { type: 'flick', lane: 2, direction: 'left' }, mobileHint: '向左快滑', lane: 2,
    text: '紫色弹击音符要滑得干脆些：从指定轨道起手，朝箭头方向滑，在白线附近抬起。', npc: 'tutorial' },
  { id: 'flick_up', note: { type: 'flick', lane: 3, direction: 'up' }, mobileHint: '向上快滑', lane: 3,
    text: '最后一个也沿箭头快滑并抬起。节奏放松，跟上提示就好。', npc: 'tutorial' },
  { id: 'finish', text: '四种手势都学会了。一次做一个动作，跟着节拍继续探索吧。', npc: 'praise' },
];

export function mobileTarget(note) {
  const direction = { left: '左', right: '右', up: '上', down: '下' }[note.direction || 'up'];
  if (note.type === 'hold') return { lane: note.lane, gesture: '按住 → 松开', isHold: true, isSwipe: false };
  if (note.type === 'slide') return { lane: note.lane, gesture: `向${direction}滑`, isHold: false, isSwipe: true };
  if (note.type === 'flick') return { lane: note.lane, gesture: `向${direction}快滑`, isHold: false, isSwipe: true };
  return { lane: note.lane, gesture: '点按', isHold: false, isSwipe: false };
}

export const TUTORIAL_MOBILE_MISS_LINES = [
  '没关系，下一拍再试。', '手指放松，跟着亮起的轨道来。', '差一点点，我们再来一次。',
];
export const TUTORIAL_MOBILE_HIT_LINES = ['做得好，节奏正合适。', '很好，继续跟着提示。', '稳稳命中了！'];

export const TUTORIAL_MISS_LINES = [
  '……刚才那下，当没听见。',
  '手别抖，小读者。',
  '拍子在那边，不在你手心里。',
  '呵，再来。',
];
export const TUTORIAL_HIT_LINES = ['嗯，这下像话。', '手感不错。', '继续保持。'];

/**
 * 把脚本编译成可玩谱面。
 * 返回 { notes, stepOfNote, duration }：
 *   notes[i]          第 i 个音符（带 time/lane/type/...）
 *   stepOfNote[i]     该音符在 TUTORIAL_SCRIPT 里的下标（指引/台词锚点）
 *
 * 所有音符时间都**向上取到 TUTORIAL_BPM 的整拍**：台词说"听节拍器"，
 * 旧版却按 2.2s / 0.7s 这类非拍点间隔排，音符根本不在咔哒声上——等于用错误的
 * 手感教新手。现在按拍取整，玩家打中的瞬间和节拍器是同一下。
 */
export function compileTutorialChart(leadIn = 2.0, script = TUTORIAL_SCRIPT, bpm = TUTORIAL_BPM) {
  const beatSec = 60 / bpm;
  const notes = [];
  const stepOfNote = [];
  let t = Math.ceil(Math.max(leadIn, 0) / beatSec - 1e-9) * beatSec;
  for (let i = 0; i < script.length; i++) {
    const step = script[i];
    if (!step.note) continue;
    const gap = step.gap != null ? step.gap : beatSec * 4; // 默认留 4 拍读台词
    t = Math.ceil((t + gap) / beatSec - 1e-9) * beatSec;
    notes.push({ ...step.note, time: +t.toFixed(3), judged: false, holding: false });
    stepOfNote.push(i);
  }
  const last = notes[notes.length - 1];
  const duration = last.time + (last.duration || 0) + 2.5;
  return { notes, stepOfNote, duration };
}

/** 光标目标解析：给一个音符，算出该指哪、显示什么键 */
export function pointerTarget(note) {
  const ARROW = { left: '←', right: '→', up: '↑', down: '↓' };
  // slide 与 flick 都靠方向键/滑动识别（main.js handleSlide 对两者做同一套方向匹配），
  // 旧版只判了 slide，flick 会退化成一个字母键提示——玩家照着按只会打出 Miss。
  const isSwipe = note.type === 'slide' || note.type === 'flick';
  const arrow = ARROW[note.direction || 'up'] || '↑';
  return {
    lane: note.lane,
    keyHint: isSwipe
      ? arrow + (note.type === 'flick' ? '（甩）' : '')
      : ['D', 'F', 'J', 'K'][note.lane] + (note.type === 'hold' ? '（按住）' : ''),
    isHold: note.type === 'hold',
    isSwipe,
  };
}
