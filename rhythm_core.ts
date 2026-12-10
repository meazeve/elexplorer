/**
 * ============================================================
 * 音游《节拍叙事者》—— 核心判定逻辑
 * TypeScript + Web Audio API
 * ============================================================
 * 功能：
 *   - 音符类型：单点(Tap)、长按(Hold)、滑动(Slide)
 *   - 判定区间：Perfect(±25ms)、Good(±50ms)、Miss(>50ms)
 *   - 输入：音符时间戳、玩家点击时间戳
 *   - 输出：判定结果 + 更新 combo / score / health
 *   - 兼容音频锁时（AudioContext.currentTime）
 */

/** 音符类型枚举 */
export enum NoteType {
  /** 单点音符：点击一次即可 */
  Tap = 'tap',
  /** 长按音符：按住一段持续时间 */
  Hold = 'hold',
  /** 滑动音符：向指定方向滑动输入 */
  Slide = 'slide',
}

/** 判定结果等级 */
export type JudgeGrade = 'Perfect' | 'Good' | 'Miss';

/**
 * 音符接口
 * @param id 音符唯一标识
 * @param type 音符类型
 * @param time 音符起始时间戳（秒，基于 AudioContext.currentTime 的时间轴）
 * @param duration 长按音符的持续时长（秒），仅 Hold 使用
 * @param direction 滑动方向，仅 Slide 使用，如 'left' | 'right' | 'up' | 'down'
 * @param lane 轨道编号（可选，用于区分多轨道）
 */
export interface Note {
  id: number;
  type: NoteType;
  /** 以秒为单位的时间戳（基于音频上下文时间轴） */
  time: number;
  /** 长按持续时长（秒），默认 0 */
  duration?: number;
  /** 滑动方向 */
  direction?: string;
  /** 轨道编号 */
  lane?: number;
}

/** 判定输入接口（玩家操作的原始输入） */
export interface PlayerInput {
  /** 玩家按下时刻的时间戳（秒，基于 AudioContext.currentTime） */
  pressTime: number;
  /** 玩家松开时刻的时间戳（秒），用于长按提前松开判断 */
  releaseTime?: number;
  /** 滑动方向 */
  direction?: string;
  /** 轨道编号 */
  lane?: number;
}

/** 判定结果接口 */
export interface JudgeResult {
  /** 判定等级 */
  grade: JudgeGrade;
  /** 时间差（毫秒），正数为点晚，负数为点早 */
  deltaMs: number;
  /** 该音符带来的分数增量 */
  scoreGain: number;
  /** 该音符对 combo 的影响（Perfect/Good +1，Miss 清零） */
  comboChange: number;
  /** 该音符对血量的影响（正值回血，负值扣血） */
  healthChange: number;
  /** 判定说明文本 */
  message: string;
}

/** 判定配置 */
const JUDGE_WINDOW_MS = {
  perfect: 25, // Perfect 区间 ±25ms
  good: 50,    // Good 区间 ±50ms
} as const;

/** 单次判定得分常量 */
const SCORE = {
  perfect: 1000,
  good: 500,
  miss: 0,
} as const;

/** 血量变化常量（health 范围 0~1） */
const HEALTH_CHANGE = {
  perfect: 0.02,   // 满血回复
  good: 0.01,      // 少量回血
  miss: -0.08,     // 扣血
} as const;

/** 长按早放容差（毫秒）：在长按结束前多少毫秒内松开视为有效 */
const HOLD_EARLY_RELEASE_MS = 80;

/**
 * ============================================================
 * judgeNote —— 单次音符判定主函数
 * ============================================================
 * 判定逻辑：
 *   1. 计算时间差 delta = player.pressTime - note.time（毫秒）
 *   2. 根据 |delta| 落入 Perfect/Good 区间，超出 Good 即 Miss
 *   3. 对 Hold 音符额外校验"按住时长"与"提前松开"
 *   4. 对 Slide 音符额外校验"滑动方向"是否匹配
 */
export function judgeNote(note: Note, input: PlayerInput): JudgeResult {
  // ---- 时间差（毫秒）----
  const deltaMs = (input.pressTime - note.time) * 1000;

  // ---- 先按时间差判定基础等级 ----
  let grade: JudgeGrade;
  const absDelta = Math.abs(deltaMs);
  if (absDelta <= JUDGE_WINDOW_MS.perfect) {
    grade = 'Perfect';
  } else if (absDelta <= JUDGE_WINDOW_MS.good) {
    grade = 'Good';
  } else {
    grade = 'Miss';
  }

  // ---- 对 Hold 长按的额外处理 ----
  if (grade !== 'Miss' && note.type === NoteType.Hold) {
    const durationMs = (note.duration ?? 0) * 1000;
    // 若音符有持续时间，但玩家松开过早（超过容差），则判定不完整
    if (durationMs > 0 && input.releaseTime != null) {
      const heldMs = (input.releaseTime - input.pressTime) * 1000;
      const earlyReleaseMs = durationMs - heldMs; // 提前松开的毫秒数
      if (earlyReleaseMs > HOLD_EARLY_RELEASE_MS) {
        // 提前松开过多 → 判定 Miss（长按不完整）
        grade = 'Miss';
      } else if (earlyReleaseMs > 0) {
        // 轻微提前松开 → 降级为 Good
        grade = grade === 'Perfect' ? 'Good' : grade;
      }
    }
  }

  // ---- 对 Slide 滑动的额外处理：方向必须匹配 ----
  if (grade !== 'Miss' && note.type === NoteType.Slide) {
    const expectDir = (note.direction ?? '').trim().toLowerCase();
    const inputDir = (input.direction ?? '').trim().toLowerCase();
    // 方向不匹配（或未提供滑动方向）→ 判定 Miss
    if (expectDir !== inputDir || inputDir === '') {
      grade = 'Miss';
    }
  }

  // ---- 根据等级计算分数 / combo / 血量增量 ----
  let scoreGain: number;
  let comboChange: number;
  let healthChange: number;
  let message: string;

  switch (grade) {
    case 'Perfect':
      scoreGain = SCORE.perfect;
      comboChange = 1;
      healthChange = HEALTH_CHANGE.perfect;
      message = `完美判定 (${deltaMs.toFixed(0)}ms)`;
      break;
    case 'Good':
      scoreGain = SCORE.good;
      comboChange = 1;
      healthChange = HEALTH_CHANGE.good;
      message = `不错判定 (${deltaMs.toFixed(0)}ms)`;
      break;
    case 'Miss':
    default:
      scoreGain = SCORE.miss;
      comboChange = -Infinity; // 哨兵值，见 GameState，用于清零 combo
      healthChange = HEALTH_CHANGE.miss;
      message = `失误 (>${JUDGE_WINDOW_MS.good}ms)`;
      break;
  }

  return {
    grade,
    deltaMs,
    scoreGain,
    comboChange,
    healthChange,
    message,
  };
}

/**
 * ============================================================
 * GameState —— 游戏状态管理（combo / score / health）
 * ============================================================
 * 职责：
 *   - 累计/清零 combo
 *   - 累计 score
 *   - 维护 health（0~1），并按事件回调通知外部
 */
export class GameState {
  /** 当前连击数 */
  public combo: number = 0;
  /** 当前最高连击数 */
  public maxCombo: number = 0;
  /** 当前总分 */
  public score: number = 0;
  /** 当前血量（0~1，初始为 1，满血） */
  public health: number = 1;
  /** 各判定等级统计 */
  public stat: Record<JudgeGrade, number> = {
    Perfect: 0,
    Good: 0,
    Miss: 0,
  };

  /** 回调：判定结束后触发（可用于更新 UI / 触发 LLM 事件） */
  public onJudge?: (result: JudgeResult, state: Readonly<GameState>) => void;
  /** 回调：血量达到 0 时触发（关卡失败） */
  public onFail?: () => void;

  /**
   * 应用一次判定结果到状态中。
   * @param note 对应音符
   * @param input 玩家输入
   * @returns 合并后的判定结果
   */
  applyJudge(note: Note, input: PlayerInput): JudgeResult {
    const result = judgeNote(note, input);

    // ---- 更新判定统计 ----
    this.stat[result.grade] += 1;

    // ---- 更新 combo ----
    if (result.comboChange === -Infinity) {
      // Miss：combo 清零
      this.combo = 0;
    } else {
      this.combo += result.comboChange;
      if (this.combo > this.maxCombo) this.maxCombo = this.combo;
    }

    // ---- 更新 score（Miss 不加分）----
    if (result.grade !== 'Miss') {
      this.score += result.scoreGain;
    }

    // ---- 更新 health（0~1 裁剪）----
    this.health = Math.max(0, Math.min(1, this.health + result.healthChange));

    // ---- 触发回调 ----
    if (this.onJudge) this.onJudge(result, this);
    if (this.health <= 0 && this.onFail) this.onFail();

    return result;
  }

  /**
   * 重置所有状态（用于重新开始关卡）。
   */
  reset(): void {
    this.combo = 0;
    this.maxCombo = 0;
    this.score = 0;
    this.health = 1;
    this.stat = { Perfect: 0, Good: 0, Miss: 0 };
  }

  /**
   * 计算当前准确率（%）。
   */
  getAccuracy(): number {
    const total = this.stat.Perfect + this.stat.Good + this.stat.Miss;
    if (total === 0) return 100;
    return ((this.stat.Perfect + this.stat.Good * 0.5) / total) * 100;
  }
}

/**
 * ============================================================
 * 使用示例（Web Audio API 场景）
 * ============================================================
 */
/*
// 1. 创建 AudioContext（处理音频锁时）
const audioCtx = new AudioContext();

// 2. 创建游戏状态
const game = new GameState();
game.onFail = () => console.log('关卡失败');
game.onJudge = (result, state) => {
  console.log(`${result.grade}：${result.message}`);
  console.log(`combo=${state.combo} score=${state.score} hp=${state.health}`);
  // 触发 LLM 对话生成（见部分二）
};

// 3. 播放一个音符并模拟判定
function simulateTap(note: Note) {
  const pressTime = audioCtx.currentTime; // 玩家按下时刻（受音频锁时）
  const input: PlayerInput = { pressTime };
  game.applyJudge(note, input);
}

// 长按示例
const holdNote: Note = { id: 1, type: NoteType.Hold, time: 10.0, duration: 0.8 };
game.applyJudge(holdNote, { pressTime: 10.02, releaseTime: 10.75 });
*/