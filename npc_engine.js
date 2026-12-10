/**
 * ============================================================
 * 《Elexplorer（电子探索）》—— NPC 引擎（浏览器版）
 * 移植自 chart_adjustment.py 的 adjust_chart
 *       与 llm_dialogue.py 的 generate_local_line / generate_dialogue
 * ============================================================
 */

import { sayAs } from './dialogue_template.js';
import { judgeWindowFor } from './judge_windows.js';

/**
 * 动态谱面调整（移植 adjust_chart）。
 * @param {number} current_combo  当前连击
 * @param {number} miss_count     近10秒 miss 数
 * @param {number} perfect_rate   近期 Perfect 率（0~1）
 * @param {string} npc_personality "strict"|"gentle"|"rival"|"melancholy"|"cheerful"
 * @returns {{density_multiplier:number, extra_tracks:number, slow_motion_flag:boolean}}
 */
export function adjustChart(current_combo, miss_count, perfect_rate, npc_personality) {
  let density_multiplier = 1.0;
  let extra_tracks = 0;
  let slow_motion_flag = false;

  if (npc_personality === 'strict') {
    // combo>30 加密度 20%；miss>3 再加 10%（可叠加到 1.30）
    if (current_combo > 30) density_multiplier += 0.20;
    if (miss_count > 3) density_multiplier += 0.10;
  } else if (npc_personality === 'gentle') {
    // miss>3 降密度 30%；combo>50 加花式装饰轨道 + 慢动作
    if (miss_count > 3) density_multiplier -= 0.30;
    if (current_combo > 50) { extra_tracks += 1; slow_motion_flag = true; }
  } else if (npc_personality === 'rival') {
    // 密度随 perfect_rate 线性 0.8~1.4 贴身竞争
    density_multiplier = 0.8 + perfect_rate * 0.6;
    if (miss_count > 3) density_multiplier -= 0.10;
    if (current_combo > 40) slow_motion_flag = true;
  } else if (npc_personality === 'melancholy') {
    // 聆月（聆听之面）：居中。miss 时轻微降密度（宽容但克制），combo 高时慢动作（沉醉）
    if (miss_count > 3) density_multiplier -= 0.15;
    if (current_combo > 40) slow_motion_flag = true;
  } else if (npc_personality === 'cheerful') {
    // 阿琉（欢跃之面）：爱炫技。combo 高加密度（人来疯），miss 多降密度（照顾搭档），combo 爆表慢动作（全场高光）
    if (current_combo > 35) density_multiplier += 0.15;
    if (miss_count > 4) density_multiplier -= 0.20;
    if (current_combo > 45) slow_motion_flag = true;
  }

  return { density_multiplier, extra_tracks, slow_motion_flag };
}

// ------------------------------------------------------------
// 台词风格模板（按 personality）
// strict 对应律析的"傲娇毒舌图书管理员"语气：称玩家为"小读者"
// ------------------------------------------------------------
const STYLE_TEMPLATES = {
  strict:     { term: '小读者', slang: '啧' },
  gentle:     { term: '朋友', slang: '嗯' },
  rival:      { term: '老兄', slang: '啧' },
  cheerful:   { term: '搭档', slang: '耶' },
  sarcastic:  { term: '老兄', slang: '啧' },
  encouraging:{ term: '朋友', slang: '嗯' },
  melancholy: { term: '旅人', slang: '……' },
};

// ------------------------------------------------------------
// 三位少女（同一灵魂的三面）元数据：
// 同一 agent 依据 currentGirl 切换判定窗口/血量/难度/台词。
// judgeWindow = TIER_WINDOWS.normal.good × RATIO.npc[girl]（难度档由 main.js 查档位表叠加）。
// 世界观详见《世界观设定.md》。
// ------------------------------------------------------------
export const GIRLS = {
  luxi:   { name: '律析', personality: 'strict',     judgeWindow: judgeWindowFor('normal', 'luxi'),    missHealth: 0.08, perfectHealth: 0.02, bpmPref: [150, 175], color: '#5c7cfa' },
  aliu:   { name: '阿琉', personality: 'cheerful',   judgeWindow: judgeWindowFor('normal', 'aliu'),    missHealth: 0.06, perfectHealth: 0.03, bpmPref: [120, 160], color: '#ff922b' },
  lingyue:{ name: '聆月', personality: 'melancholy', judgeWindow: judgeWindowFor('normal', 'lingyue'), missHealth: 0.07, perfectHealth: 0.02, bpmPref: [70, 120],  color: '#94d2bd' },
};

/** 由 BPM 推断当前应出场的少女（投入音乐时按曲风匹配） */
export function girlForBpm(bpm) {
  if (bpm >= 150) return 'luxi';
  if (bpm >= 120) return 'aliu';
  return 'lingyue';
}

// ------------------------------------------------------------
// 台词池（按 event_type + intensity 档位）：每档多句，轮转避免复读
// ------------------------------------------------------------
const LINE_POOLS = {
  combo: {
    low: [
      { text: '嗯，这几拍没掉页，{term}', tone: '平静' },
      { text: '手别抖，{term}', tone: '提醒' },
      { text: '嗯，这条线稳了', tone: '肯定' },
    ],
    mid: [
      { text: '手没停啊，{term}', tone: '肯定' },
      { text: '节拍被你咬住了', tone: '赞许' },
      { text: '这一段，像我的谱子了', tone: '满意' },
    ],
    high: [
      { text: '好快！{term}', tone: '兴奋' },
      { text: '（别过头）别、别得意', tone: '傲娇' },
      { text: '再这样，那本书真被你借走了', tone: '动摇' },
    ],
  },
  miss: {
    low: [
      { text: '掉了，{term}', tone: '平淡' },
      { text: '这一拍，你欠它一个道歉', tone: '冷' },
      { text: '杂音。我这儿不收杂音', tone: '嫌弃' },
    ],
    mid: [
      { text: '可惜了，{term}', tone: '惋惜' },
      { text: '啧……节奏摔地上了', tone: '嫌弃' },
      { text: '手别急，先听，再落', tone: '指导' },
    ],
    high: [
      { text: '又失误？{term}', tone: '打击' },
      { text: '第几个了，自己数', tone: '冷' },
      { text: '再这样，谱子我收回了', tone: '警告' },
    ],
  },
  health_low: {
    low: [
      { text: '血不多了，{term}', tone: '提醒' },
      { text: '气还在，就还能打', tone: '稳住' },
    ],
    mid: [
      { text: '稳住啊{term}', tone: '紧张' },
      { text: '别管分数，先活下来', tone: '提醒' },
    ],
    high: [
      { text: '快撑不住了！', tone: '警告' },
      { text: '别急着证明什么，先站住', tone: '关切' },
    ],
  },
  stage_clear: {
    low: [
      { text: '过了，还行', tone: '平淡' },
      { text: '勉强，及格线', tone: '评价' },
    ],
    mid: [
      { text: '通关了{term}', tone: '满意' },
      { text: '这次，算你借到了', tone: '让步' },
    ],
    high: [
      { text: '完美通关！{term}', tone: '喝彩' },
      { text: '（小声）我记下了', tone: '动心' },
    ],
  },
  stage_start: {
    low: [
      { text: '开始吧，{term}', tone: '平静' },
      { text: '节拍器我上弦了', tone: '仪式感' },
    ],
    mid: [
      { text: '来一次，{term}', tone: '期待' },
      { text: '这次别再让我皱眉', tone: '挑衅' },
    ],
    high: [
      { text: '全力以赴！{term}', tone: '激励' },
      { text: '让我听听你的节拍', tone: '期待' },
    ],
  },
  stage_fail: {
    low: [
      { text: '倒了，重来', tone: '平静' },
      { text: '……再来一次', tone: '克制' },
    ],
    mid: [
      { text: '可惜，差一点', tone: '遗憾' },
      { text: '站起来，{term}', tone: '严厉' },
    ],
    high: [
      { text: '输一次不算数', tone: '倔' },
      { text: '擦掉，这页我当没写', tone: '嘴硬' },
    ],
  },
};

// ------------------------------------------------------------
// 三少女专属台词池：
// 阿琉（cheerful，街头乐手）：口语 + 拟声词 + 感叹号，称"搭档"
// 聆月（melancholy，回声歌者）：诗化短句 + 风/回声比喻，称"旅人"
// 律析沿用上方 LINE_POOLS（strict）
// ------------------------------------------------------------
const GIRL_POOLS = {
  cheerful: {
    combo: {
      low:  [{ text: '哒哒哒——对味了搭档！', tone: '欢快' }, { text: '这拍子跟心跳似的，稳！', tone: '兴奋' }],
      mid:  [{ text: '燥起来燥起来！这感觉太对了！', tone: '狂热' }, { text: '搭档你手速开挂了吧！', tone: '惊叹' }],
      high: [{ text: '停不下来！都别拦我！', tone: '狂热' }, { text: '（忽然安静）……像我妈唱过的摇篮曲', tone: '动情' }],
    },
    miss: {
      low:  [{ text: '没事搭档！这拍我帮你记着！', tone: '打气' }, { text: '嘣——哎呀，下把找它算账！', tone: '乐观' }],
      mid:  [{ text: '别灰心！我当年跑调跑了半条街呢！', tone: '鼓励' }, { text: '手别僵，搭档，跟着我呼吸！', tone: '加油' }],
      high: [{ text: '再来再来！这次我陪你一起按！', tone: '倔强' }, { text: '（安静下来）嘘……先听听，它没怪你', tone: '温柔' }],
    },
    health_low: {
      low:  [{ text: '搭档，血槽要空了！快醒醒！', tone: '紧张' }, { text: '哎哎哎，别倒在这啊！', tone: '焦急' }],
      mid:  [{ text: '撑住！我弹个和弦给你回血！', tone: '打气' }, { text: '搭档，深呼吸——三、二、一！', tone: '鼓励' }],
      high: [{ text: '不、不许失败！我还没跟你唱完呢！', tone: '哭腔' }, { text: '你答应我的，要一起燥到最后！', tone: '恳求' }],
    },
    stage_clear: {
      low:  [{ text: '哦耶！过了过了！击掌！', tone: '欢快' }, { text: '搭档！走走走，庆祝去！', tone: '兴奋' }],
      mid:  [{ text: '太爽了！这歌天生该跟你一起打！', tone: '畅快' }, { text: '（大笑）听见没，台下都在喊再来一首！', tone: '得意' }],
      high: [{ text: '完美！完美！你是我的神！', tone: '狂热' }, { text: '（安静下来）……真想让我妈听听这一场', tone: '动情' }],
    },
    stage_start: {
      low:  [{ text: '好嘞搭档！手放键上，走起！', tone: '欢快' }, { text: '我数三下——三、二、一！', tone: '兴奋' }],
      mid:  [{ text: '今天手感超好，搞一波大的！', tone: '期待' }, { text: '搭档，我们就是全场最炸的组合！', tone: '自信' }],
      high: [{ text: '把麦递我！我喊，你打！', tone: '狂热' }, { text: '来吧，让全世界听我们的节拍！', tone: '激昂' }],
    },
    stage_fail: {
      low:  [{ text: '哎——没事！再来一把！', tone: '乐观' }, { text: '这把我背锅，下把一定行！', tone: '自责' }],
      mid:  [{ text: '别走别走！就差了最后几下！', tone: '不甘' }, { text: '搭档，我们重新攒一波气！', tone: '打气' }],
      high: [{ text: '（沉默片刻）……我不想输给寂静', tone: '坚定' }, { text: '再来！直到我们赢为止！', tone: '倔强' }],
    },
  },
  melancholy: {
    combo: {
      low:  [{ text: '……嗯，你在呼吸着拍子', tone: '轻柔' }, { text: '风，跟着你走了一拍', tone: '低语' }],
      mid:  [{ text: '你让潮汐，停在了这里', tone: '诗意' }, { text: '旅人，你的手在发光', tone: '感叹' }],
      high: [{ text: '（唱）在那回声尽头……是你啊', tone: '颤音' }, { text: '这一刻，我好像听见了很久以前的声音', tone: '恍惚' }],
    },
    miss: {
      low:  [{ text: '……没关系，潮汐也会退', tone: '安抚' }, { text: '旅人，声音也会累的', tone: '谅解' }],
      mid:  [{ text: '别急着抓住它，先让它飘一会儿', tone: '温柔' }, { text: '那一声，我替你接住了', tone: '守护' }],
      high: [{ text: '（轻叹）你听，它其实还在等你', tone: '哀而不伤' }, { text: '……我不是在怪你，我是在心疼你', tone: '心疼' }],
    },
    health_low: {
      low:  [{ text: '旅人，你的心跳，乱了', tone: '担忧' }, { text: '……血快干了，可你还在', tone: '轻声' }],
      mid:  [{ text: '把我的手给你，撑住', tone: '坚定' }, { text: '旅人，别让最后的余音熄灭', tone: '恳切' }],
      high: [{ text: '（唱）若你倒下，回声便再无归处', tone: '哀伤' }, { text: '求你……再坚持一拍，就一拍', tone: '乞求' }],
    },
    stage_clear: {
      low:  [{ text: '……过了，风也替你松一口气', tone: '浅笑' }, { text: '旅人，辛苦了', tone: '温柔' }],
      mid:  [{ text: '你让一首歌，完整地走完了它的路', tone: '感动' }, { text: '（微笑）刚才那一段，很好听', tone: '欣慰' }],
      high: [{ text: '（唱）世界若还有光，定是你打的拍', tone: '颤音' }, { text: '旅人，若哪天你听见一首没有名字的歌——那是我在等你', tone: '道别' }],
    },
    stage_start: {
      low:  [{ text: '……开始吧，旅人', tone: '平静' }, { text: '风停了，轮到你了', tone: '低语' }],
      mid:  [{ text: '我为你留了一盏灯，和一首曲子', tone: '温柔' }, { text: '旅人，这次想听什么故事', tone: '期待' }],
      high: [{ text: '（调音）愿这首歌，找到它想找的人', tone: '虔诚' }, { text: '让我们合奏一曲——哪怕世界失聪', tone: '坚定' }],
    },
    stage_fail: {
      low:  [{ text: '……不怪你，是我的歌太难了', tone: '自责' }, { text: '旅人，明天潮汐会再来的', tone: '安抚' }],
      mid:  [{ text: '（沉默）我听见你在尽力了', tone: '心疼' }, { text: '别把失败收进心里，它不属于你', tone: '温柔' }],
      high: [{ text: '……那首歌，还在等你把它听完', tone: '哀伤' }, { text: '旅人，我哪儿也不去，等你再来', tone: '承诺' }],
    },
  },
};

function pickLevel(intensity) {
  if (intensity <= 3) return 'low';
  if (intensity <= 7) return 'mid';
  return 'high';
}

// 复读抑制：记住每个"事件+档位"上次用过的句子，下次换一句
const lastPick = new Map();
function pickLine(pool, key) {
  if (!pool || !pool.length) return { text: '……', tone: '沉默' };
  if (pool.length === 1) return pool[0];
  const prev = lastPick.get(key);
  let idx = Math.floor(Math.random() * pool.length);
  if (idx === prev) idx = (idx + 1) % pool.length;
  lastPick.set(key, idx);
  return pool[idx];
}

/**
 * 本地模板生成台词（离线兜底）。
 * 三少女对话风格：
 *   strict      → LINE_POOLS（律析，毒舌傲娇）
 *   cheerful    → GIRL_POOLS.cheerful（阿琉，街头乐手）
 *   melancholy  → GIRL_POOLS.melancholy（聆月，回声歌者）
 * 记忆共享：relationship ≥70 时，有 25% 概率插入另一少女风格的一句台词
 * （同一灵魂三面的"陌生感"伏笔）。
 * @returns {{text:string, tone:string}}
 */
export function generateLocalLine(event_type, intensity, personality, relationship) {
  const style = STYLE_TEMPLATES[personality] || STYLE_TEMPLATES.encouraging;
  const level = pickLevel(intensity);

  // 按少女性格选台词池
  let pool;
  if (personality === 'cheerful' || personality === 'melancholy') {
    pool = ((GIRL_POOLS[personality] || {})[event_type] || GIRL_POOLS[personality].combo)[level];
  } else {
    pool = (LINE_POOLS[event_type] || LINE_POOLS.combo)[level];
  }
  let line = pickLine(pool, event_type + ':' + level);

  // 记忆共享（同一灵魂三面）：高好感时 25% 插入另一少女风格台词
  if (relationship >= 70 && Math.random() < 0.25) {
    const others = ['strict', 'cheerful', 'melancholy'].filter((p) => p !== personality);
    const otherP = others[Math.floor(Math.random() * others.length)];
    const otherPool = (otherP === 'strict' ? LINE_POOLS : GIRL_POOLS[otherP]);
    const otherLine = pickLine(
      (otherPool[event_type] || otherPool.combo)[level],
      'shared:' + otherP + ':' + event_type + ':' + level
    );
    line = { text: otherLine.text + '（咦，这话不像我……）', tone: '恍惚' };
  }

  let text = line.text;
  let tone = line.tone;
  if (relationship >= 60) {
    // 熟了就不再用疏远的称呼，语气也软化
    text = text.replace('{term}', '你');
    if (['打击', '警告', '嫌弃', '冷'].includes(tone)) tone = '关切';
  } else if (relationship < 30) {
    text = text.replace('{term}', '你');
    if (tone === '傲娇' || tone === '动摇') tone = '不屑';
  } else {
    text = text.replace('{term}', style.term);
  }
  if (text.length > 40) text = text.slice(0, 40);   // 气泡防溢出（原 20 会把整句腰斩）
  return { text, tone };
}

/**
 * 对外统一入口。
 *
 * 优先走「模板 + ReLU 语气门控」（dialogue_template.js）：
 *   信息骨架固定，语气按当前三维情绪的门控结果附加；
 *   情绪没达到阈值 → 对应语气**完全不激活**（不是降权，是不出现）。
 *
 * 失败则回落旧的 generateLocalLine（本地词库兜底）。
 *
 * @param {string} event_type perfect_run | miss | praise | ...
 * @param {number} intensity 0~1
 * @param {string} personality strict | cheerful | melancholy
 * @param {object} relationship { trust, favor, tension } 或 { trust, favor, combo }
 */
export function generateDialogue(event_type, intensity, personality, relationship) {
  // relationship 兼容两种调用：旧版传 favor 数字，新版传 {trust,favor,tension} 对象。
  // 此前数字被当对象读 → trust/favor 全 0、tension 恒 100，ReLU 门控永远走冷面（已修）。
  const isNum = typeof relationship === 'number';
  const rel = isNum ? { trust: relationship, favor: relationship } : (relationship || {});
  const relNum = isNum ? relationship : (Number(rel.favor) || 0);
  try {
    // 兼容旧三维（combo）→ 新三维（tension）：
    // 张力 ≈ 100 - 关系值的压力映射；连击越高越放松，越接近平静
    const tension = rel.tension !== undefined
      ? rel.tension
      : Math.max(0, Math.min(100, 100 - (Number(rel.favor) || 0) * 0.6 - (Number(rel.combo) || 0) * 1.2));

    const state = {
      trust: Number(rel.trust) || 0,
      favor: Number(rel.favor) || 0,
      tension,
    };

    // 事件 → 模板 id
    const TPL = {
      perfect_run: 'praise',
      praise: 'praise',
      miss: 'console',
      failed: 'console',
      request: 'request',
      greet: 'greet',
    };
    const tplId = TPL[event_type];
    if (tplId) {
      // 人格 → 角色 id（模板按角色做情绪偏置）
      const charId = personality === 'strict' ? 'luxi'
        : personality === 'cheerful' ? 'aliu' : 'lingyue';
      const r = sayAs(charId, tplId, state);
      if (r && r.text) {
        return { text: r.text, tone: Object.keys(r.tones).join('+') || 'neutral', source: 'template' };
      }
    }
  } catch (e) {
    // 模板异常时静默回落，绝不影响游戏
  }
  return generateLocalLine(event_type, intensity, personality, relNum);
}