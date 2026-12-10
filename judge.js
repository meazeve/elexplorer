/**
 * ============================================================
 * 《Elexplorer（电子探索）》—— 核心判定逻辑（浏览器版，脱 TS 类型）
 * 移植自 rhythm_core.ts + bemuse 计分灵感（阶梯连击加成）
 * 判定区间：Perfect = Good×0.5 / Good = 调用方 judgeWindowMs（缺省 50ms）
 *           Flick 专属：Perfect = Good×0.7、Good = 调用方窗×1.6（缺省 35 / 80ms）
 * ============================================================
 */

import { BASE_WINDOWS } from './judge_windows.js';

export const NoteType = { Tap: 'tap', Hold: 'hold', Slide: 'slide', Flick: 'flick' };

/**
 * 判定窗口说明（毫秒）：
 *   外层 Good/Miss 边界由调用方传入的 judgeWindowMs 决定（与 main.js 的音符匹配窗一致，消除死区）。
 *   Perfect = Good × 0.5（1:2 比例，主流音游惯例）。
 *   Flick 甩动手势物理抖动大，整体放宽到 1.6 倍（Perfect 用 0.7 倍，保持两档梯度）。
 *   仅当调用方未传 judgeWindowMs 时，回退到下方固定默认值。
 */
// 基准窗来自 judge_windows.js 唯一真相源（默认仍为 perfect 25 / good 50ms，行为零变化）
const JUDGE_WINDOW_MS = BASE_WINDOWS;

/** 得分常量 */
const SCORE = { perfect: 1000, good: 500, miss: 0 };

/** 血量变化（health 0~1） */
// 实测：原来 miss −0.08 / perfect +0.02 时，4 个 Perfect 才抵 1 个 Miss，
// 无输入 2.6 秒即死。调整后 2 个 Perfect 抵 1 个 Miss，容错翻倍。
const HEALTH_CHANGE = { perfect: 0.03, good: 0.015, miss: -0.055 };

/** 长按提前松开容差（毫秒）：档位窗全面放宽后，提前松开容差同步放宽到 120ms */
const HOLD_EARLY_RELEASE_MS = 120;

/**
 * 连击阶梯倍率（参考 bemuse _calculateRawComboScore）：
 * combo 越高，单个音符的连击加成越高。返回 1~5 的倍率。
 */
function comboMultiplier(combo) {
  if (combo < 23) return 1;
  if (combo < 51) return 2;
  if (combo < 92) return 3;
  if (combo < 161) return 4;
  return 5;
}

/**
 * 单次音符判定主函数。
 * @param {object} note  音符 {id, type, time, duration?, direction?, lane?}
 * @param {object} input 输入 {pressTime, releaseTime?, direction?, lane?}
 * @returns {object} {grade, deltaMs, scoreGain, comboChange, healthChange, message}
 */
export function judgeNote(note, input) {
  const deltaMs = (input.pressTime - note.time) * 1000;

  // 1) 先按时间差定基础等级。
  //    外层 Good/Miss 边界由调用方传入的 judgeWindowMs 决定（与 main.js 的音符匹配窗一致，消除死区）；
  //    Perfect 固定为 Good 的一半（1:2 比例，主流音游惯例）。
  //    Flick 甩动手势物理抖动大，整体放宽到 1.6 倍。
  let grade;
  const absDelta = Math.abs(deltaMs);
  const baseGood = input && input.judgeWindowMs ? input.judgeWindowMs : JUDGE_WINDOW_MS.good;
  const isFlick = note.type === NoteType.Flick;
  const goodWindow = isFlick ? baseGood * 1.6 : baseGood;
  const perfectWindow = isFlick ? baseGood * 0.7 : baseGood * 0.5;
  if (absDelta <= perfectWindow) grade = 'Perfect';
  else if (absDelta <= goodWindow) grade = 'Good';
  else grade = 'Miss';

  // 2) Hold 长按：校验按住时长与提前松开
  if (grade !== 'Miss' && note.type === NoteType.Hold) {
    const durationMs = (note.duration || 0) * 1000;
    if (durationMs > 0 && input.releaseTime != null) {
      const heldMs = (input.releaseTime - input.pressTime) * 1000;
      const earlyReleaseMs = durationMs - heldMs;
      if (earlyReleaseMs > HOLD_EARLY_RELEASE_MS) {
        grade = 'Miss';
      } else if (earlyReleaseMs > 0) {
        grade = grade === 'Perfect' ? 'Good' : grade;
      }
    }
  }

  // 3) Slide 滑动：方向必须匹配（direction 为 'any' 时空放——任意方向键均可）
  if (grade !== 'Miss' && note.type === NoteType.Slide) {
    const expectDir = (note.direction || '').trim().toLowerCase();
    const inputDir = (input.direction || '').trim().toLowerCase();
    if (expectDir !== 'any' && (expectDir !== inputDir || inputDir === '')) grade = 'Miss';
  }

  // 3b) Flick 弹击：方向必须匹配（独立于 Slide，便于专属谱面/造型；direction='any' 放行）
  if (grade !== 'Miss' && note.type === NoteType.Flick) {
    const expectDir = (note.direction || '').trim().toLowerCase();
    const inputDir = (input.direction || '').trim().toLowerCase();
    if (expectDir !== 'any' && (expectDir !== inputDir || inputDir === '')) grade = 'Miss';
  }

  // 4) 计算分数 / combo / 血量
  let scoreGain, comboChange, healthChange, message;
  switch (grade) {
    case 'Perfect':
      scoreGain = SCORE.perfect; comboChange = 1;
      healthChange = HEALTH_CHANGE.perfect;
      message = '完美 ' + deltaMs.toFixed(0) + 'ms';
      break;
    case 'Good':
      scoreGain = SCORE.good; comboChange = 1;
      healthChange = HEALTH_CHANGE.good;
      message = '不错 ' + deltaMs.toFixed(0) + 'ms';
      break;
    default:
      scoreGain = SCORE.miss; comboChange = -Infinity;
      healthChange = HEALTH_CHANGE.miss;
      message = '失误 >' + goodWindow + 'ms';
      break;
  }

  return { grade, deltaMs, scoreGain, comboChange, healthChange, message };
}

/**
 * 游戏状态管理：combo / score / health / 统计
 */
export class GameState {
  constructor() {
    this.reset();
    this.onJudge = null;
    this.onFail = null;
  }

  reset() {
    this.combo = 0;
    this.maxCombo = 0;
    this.score = 0;
    this.health = 1;
    this.stat = { Perfect: 0, Good: 0, Miss: 0 };
    this.maxPossibleScore = 0;   // 理论最大得分（全程 Perfect）
    this._totalNotes = 0;
    this._log = [];              // 评级 log（借鉴 bemuse "5A3B2C" 风格）
  }

  applyJudge(note, input) {
    const result = judgeNote(note, input);
    this.stat[result.grade] += 1;

    if (result.comboChange === -Infinity) {
      this.combo = 0;
      this._log = [];               // Miss 清空连击记录
    } else {
      // 连击加成（参考 bemuse 阶梯倍率）：当前 combo 越高，本音符额外得分越高
      const mult = comboMultiplier(this.combo);
      const comboAdd = (mult - 1) * 100;
      this.score += result.scoreGain + comboAdd;
      this._recordLog(result.grade);
      this.combo += result.comboChange;
      if (this.combo > this.maxCombo) this.maxCombo = this.combo;
    }

    this.health = Math.max(0, Math.min(1, this.health + result.healthChange));

    if (this.onJudge) this.onJudge(result, this);
    if (this.health <= 0 && this.onFail) this.onFail();
    return result;
  }

  _recordLog(grade) {
    const char = grade === 'Perfect' ? 'A' : 'B';
    if (this._log.length && this._log[this._log.length - 1].character === char) {
      this._log[this._log.length - 1].count += 1;
    } else {
      this._log.push({ character: char, count: 1 });
    }
  }

  get log() {
    return this._log.map(({ character, count }) => `${count > 1 ? count : ''}${character}`).join('');
  }

  /** 每局初始设置音符总数，用于计算理论最大分 */
  setTotalNotes(n) {
    this._totalNotes = n;
    // 理论最大分 = 每音符满分（含最佳连击加成）× 音符数
    let max = 0, combo = 0;
    for (let i = 0; i < n; i++) {
      combo += 1;
      max += SCORE.perfect + (comboMultiplier(combo) - 1) * 100;
    }
    this.maxPossibleScore = max;
  }

  getAccuracy() {
    const t = this.stat.Perfect + this.stat.Good + this.stat.Miss;
    if (t === 0) return 100;
    return ((this.stat.Perfect + this.stat.Good * 0.5) / t) * 100;
  }
}