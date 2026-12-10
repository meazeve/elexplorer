/**
 * ============================================================
 * 《Elexplorer（电子探索）》—— 拍点网格（timing.js）
 * ============================================================
 * 时间轴的唯一真相是 judge.js 的 corrected() 口径 + main.js 的 judgmentOffsetMs；
 * 本模块不再提供独立时钟/偏移校准（Clock / applyOffset / AUDIO_OFFSET_MS 已移除），
 * 避免出现双时钟。此处仅保留 BeatGrid：给定 BPM/offset/拍号，把任意时间对齐到最近的拍。
 *
 * BeatGrid 消费方：chartfromaudio.js、main.js、main.legacy.js（三处只 import BeatGrid）。
 */

/**
 * BeatGrid：拍点网格。根据 BPM / 首拍偏移 / 每拍小节，计算拍位与对齐。
 * 借鉴 osu! TimingPoints + snap-divisor。
 */
export class BeatGrid {
  /**
   * @param {number} bpm 每分钟拍数
   * @param {number} offset 第一个重拍/第0拍相对音频起点的偏移（秒）
   * @param {number} beatsPerBar 每小节拍数（拍号，默认 4/4 则=4）
   */
  constructor(bpm, offset = 0, beatsPerBar = 4) {
    this.bpm = bpm;
    this.offset = offset;
    this.beatsPerBar = beatsPerBar;
    this.beatSec = 60 / bpm;
    this.barSec = this.beatSec * beatsPerBar;
  }

  /** 由拍序号得到时间（秒） */
  beatToTime(beat) {
    return this.offset + beat * this.beatSec;
  }

  /** 由时间得到拍序号（可能为小数） */
  timeToBeat(time) {
    return (time - this.offset) / this.beatSec;
  }

  /**
   * 把时间吸附到最近的"拍位"，snap 为每拍分割数（1=整拍,2=半拍,4=四分,8=八分）。
   * @param {number} time 秒
   * @param {number} snap 1|2|4|8...
   * @returns {number} 吸附后的时间（秒）
   */
  snap(time, snap = 1) {
    const beat = this.timeToBeat(time);
    const snappedBeat = Math.round(beat * snap) / snap;
    return this.beatToTime(snappedBeat);
  }

  /** 时间落在第几小节、第几拍（用于调试/显示） */
  locate(time) {
    const beat = this.timeToBeat(time);
    const bar = Math.floor(beat / this.beatsPerBar);
    const inBar = beat - bar * this.beatsPerBar;
    return { bar, beatInBar: inBar, beat };
  }
}
