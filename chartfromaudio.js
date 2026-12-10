/**
 * ============================================================
 * 《Elexplorer（电子探索）》—— 从音频自动生成谱面（chartfromaudio.js）
 * ============================================================
 * 输入：一段音频文件（wav/mp3 等，浏览器可解码）
 * 输出：可玩的音符数组（卡在打击点 + 对齐拍点网格）
 *
 * —— 本轮重写了什么，为什么 ——
 * 旧版有三个硬伤，都会直接毁掉手感：
 *   1) 轨道与类型全用 Math.random()：同一首歌每次出谱都不同，没法复现、没法做 QA，
 *      也没法让玩家"练这首歌"——练习的前提是谱面稳定。
 *   2) snap 到整拍（snap=1）：160 BPM 下整拍是 375ms，而十六分音符每 94ms 一下。
 *      一段踩镲会被全部压到同一拍，叠成同刻多音符，节奏彻底丢失。
 *   3) 没有可读性约束：同轨连打、同刻同轨重复、长按尾巴不落在网格上。
 *
 * 现在的做法（对齐公开的谱面规范）：
 *   · osu! Ranking Criteria：音符必须吸附到音乐里真实存在的音；细分只允许 1/4、1/8、1/16
 *     这类整数分割 → 这里统一吸附到 beat/4（十六分网格），并把落进同一格的重击合并。
 *   · 拍长估计用"候选拍长 + 整数倍误差打分"，再做倍频修正到 80–200 BPM；
 *     相位用首段打击点的圆均值估计，而不是简单拿第一个点当 0 拍。
 *   · 可读性：同轨最小间隔半拍；长按期间该轨不落音；同刻最多 2 键且跨左右手。
 *   · 复现性：内部用 mulberry32(seed) 替代 Math.random，同一首歌 + 同一 seed 出同一张谱。
 *
 * 说明：这仍是"打击点自动谱"，不是乐理谱；要更讲究的段落起伏请走 generateChart（结构谱）。
 */

import { BeatGrid } from './timing.js';

const LANES = 4;
const SIDE = lane => (lane < 2 ? 'L' : 'R');

/** 方向符号按轨道固定映射，保证玩家能从位置推出该往哪划 */
const LANE_DIR = ['left', 'up', 'down', 'right'];

/** 确定性随机（同一 seed 复现同一张谱） */
function mulberry32(a) {
  let s = a | 0;
  return function () {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * 打击点检测：基于 RMS 能量的上升沿。
 * 改进：多声道取峰值（立体声常把鼓放在单边声道）、要求局部极大、minGap 内保留更强的那个。
 */
export function detectOnsets(audioBuffer, { hopMs = 20, ratio = 1.6, minGapMs = 70 } = {}) {
  const ch = audioBuffer.numberOfChannels;
  const sr = audioBuffer.sampleRate;
  const hop = Math.max(1, Math.floor((hopMs / 1000) * sr));
  // 声道数组只取一次：逐帧调 getChannelData 在长音频上会明显拖慢
  const channels = [];
  let len = 0;
  for (let c = 0; c < ch; c++) {
    const d = audioBuffer.getChannelData(c);
    channels.push(d);
    len = Math.max(len, d.length);
  }
  const rms = [];
  for (let i = 0; i < len; i += hop) {
    let sum = 0, n = 0;
    for (const d of channels) {
      for (let j = i; j < i + hop && j < d.length; j++) {
        sum += d[j] * d[j];
        n++;
      }
    }
    rms.push(Math.sqrt(sum / (n || 1)));
  }
  // 平滑
  const smooth = rms.map((v, i) => {
    const a = rms[i - 1] || v, b = rms[i + 1] || v;
    return (a + v + b) / 3;
  });
  const minGap = minGapMs / 1000;
  const onsets = [];
  const strength = [];
  for (let i = 1; i < smooth.length - 1; i++) {
    const localMean = (smooth[i - 1] + smooth[i - 2]) / 2;
    const isPeak = smooth[i] >= smooth[i - 1] && smooth[i] >= smooth[i + 1];
    if (!isPeak) continue;
    if (!(smooth[i] > localMean * ratio && smooth[i] > 0.02)) continue;
    const t = (i * hop) / sr;
    if (t - (onsets[onsets.length - 1] ?? -Infinity) < minGap) {
      // 窗口内更响的那个取代前一个，避免一个鼓被切成两个点
      if (smooth[i] > strength[strength.length - 1]) {
        onsets[onsets.length - 1] = t;
        strength[strength.length - 1] = smooth[i];
      }
      continue;
    }
    onsets.push(t);
    strength.push(smooth[i]);
  }
  return { onsets, rms: smooth, hopSeconds: hop / sr };
}

/**
 * 估算 BPM：候选拍长 + 整数倍误差打分 + 倍频修正。
 * 旧版用 20ms 直方图取众数，遇到三连音/切分就选出 240 或 80 这种倍频。
 */
export function estimateBpm(onsets) {
  const FALLBACK = { bpm: 160, beatSec: 60 / 160, confidence: 0 };
  if (!onsets || onsets.length < 4) return FALLBACK;

  const gaps = [];
  for (let i = 1; i < onsets.length && gaps.length < 400; i++) {
    const g = onsets[i] - onsets[i - 1];
    if (g > 0.08 && g < 2.5) gaps.push(g);
  }
  if (gaps.length < 3) return FALLBACK;

  // 一个间隔可能是"1/4 拍"也可能是"3 拍"，所以候选拍长要双向展开：beat = g*m 与 g/m
  const cand = new Set();
  for (const g of gaps) {
    for (const m of [1, 2, 3, 4]) {
      for (const beat of [g * m, g / m]) {
        if (beat >= 0.2 && beat <= 1.5) cand.add(Math.round(beat * 1000) / 1000);
      }
    }
  }

  // 允许的间隔/拍长比值 + 先验权重：十六分/八分最常见，三连音更少见，
  // 否则 120 BPM 的十六分流会被同样"自洽"的 160 BPM 三连音解释抢走。
  const MULT = [
    [0.25, 1.0], [1 / 3, 0.8], [0.5, 1.0], [2 / 3, 0.8],
    [1, 1.05], [1.5, 0.9], [2, 1.0], [3, 0.95], [4, 0.9],
  ];

  let bestBeat = FALLBACK.beatSec, bestScore = 0;
  for (const beat of cand) {
    let score = 0;
    for (const g of gaps) {
      const ratio = g / beat;
      let best = Infinity, weight = 1;
      for (const [a, w] of MULT) {
        const err = Math.abs(ratio - a) / a;
        if (err < best) { best = err; weight = w; }
      }
      if (best < 0.12) score += (1 - best / 0.12) * weight;
    }
    const bpm = 60 / beat;
    // 音游常见区间加权，压制倍频候选
    if (bpm >= 110 && bpm <= 190) score *= 1.25;
    else if (bpm < 70 || bpm > 210) score *= 0.7;
    if (score > bestScore) { bestScore = score; bestBeat = beat; }
  }

  const confidence = Math.min(1, bestScore / gaps.length);
  // 倍频修正到 80–200 BPM
  let beatSec = bestBeat;
  while (60 / beatSec > 200) beatSec *= 2;
  while (60 / beatSec < 80) beatSec /= 2;
  return { bpm: Math.round(60 / beatSec), beatSec, confidence: +confidence.toFixed(3) };
}

/**
 * 用前若干个打击点估计网格相位（圆均值），比"拿第一个点当 0 拍"稳。
 */
export function estimateOffset(onsets, beatSec, maxN = 40) {
  if (!onsets.length) return 0;
  let sx = 0, sy = 0;
  for (let i = 0; i < Math.min(onsets.length, maxN); i++) {
    const ph = (onsets[i] / beatSec) * Math.PI * 2;
    sx += Math.cos(ph);
    sy += Math.sin(ph);
  }
  if (Math.abs(sx) + Math.abs(sy) < 1e-6) return onsets[0];
  const ang = Math.atan2(sy, sx);
  // t/beat 的小数部分就是 offset/beat，所以相位要"正着"加回去（写成负数会让网格整体偏 1/3 拍）
  let off = (ang / (Math.PI * 2)) * beatSec;
  off = ((off % beatSec) + beatSec) % beatSec;
  return +off.toFixed(4);
}

/**
 * 由打击点生成谱面音符。
 * @param {Array} onsets  打击点时间（秒）
 * @param {Array} rms     逐帧响度（用于密度/类型）
 * @param {number} hopSeconds 每帧秒数
 * @param {{bpm?:number, seed?:number, subdivision?:number}} opts
 * @returns {Array} 音符数组
 */
export function onsetsToNotes(onsets, rms, hopSeconds, opts = {}) {
  const beatSec = opts.beatSec || (60 / (opts.bpm || 160));
  const seed = opts.seed ?? 0;
  const subdivision = opts.subdivision || 4; // beat/4 = 十六分网格
  const rand = mulberry32(seed);
  const rmsMax = Math.max.apply(null, rms) || 1;
  const offset = estimateOffset(onsets, beatSec);
  const grid = new BeatGrid(60 / beatSec, offset, 4);
  const step = beatSec / subdivision;
  const halfBeat = beatSec / 2;

  const energyAt = t => {
    const frame = Math.floor(t / (hopSeconds || 1));
    return Math.min(1, (rms[frame] || 0) / rmsMax);
  };

  // —— 第一步：吸附到 beat/4，同一格只保留最响的那一下 ——
  const slotMap = new Map();
  for (const t of onsets) {
    const st = +grid.snap(t, subdivision).toFixed(3);
    if (st < 0.05) continue;
    const e = energyAt(t);
    const prev = slotMap.get(st);
    if (!prev || e > prev.energy) slotMap.set(st, { time: st, energy: e });
  }
  const slots = [...slotMap.values()].sort((a, b) => a.time - b.time);
  if (!slots.length) return [];

  // —— 第二步：逐格定类型、定轨道 ——
  const lastByLane = [-Infinity, -Infinity, -Infinity, -Infinity];
  const busyUntil = [-Infinity, -Infinity, -Infinity, -Infinity];
  const notes = [];
  let prevLane = -1;
  let prevTime = -Infinity;
  let id = 0;

  const push = (n) => {
    notes.push({ id: id++, ...n, time: +n.time.toFixed(3) });
    lastByLane[n.lane] = n.time;
    if (n.type === 'hold') busyUntil[n.lane] = n.time + n.duration;
    prevLane = n.lane;
    prevTime = n.time;
  };

  for (let i = 0; i < slots.length; i++) {
    const s = slots[i];
    const next = slots[i + 1];
    const gapSlots = next ? Math.round((next.time - s.time) / step) : 4;
    // 与前一点的距离：用来判断"这句是不是新起头"（休止之后适合起和弦）
    const gapPrev = prevTime === -Infinity ? 99 : Math.round((s.time - prevTime) / step);

    // 太近的两个格子（超快曲）只留一个，避免超出人类可打范围
    if (s.time - prevTime < 0.05) continue;

    // 类型：能量高 + 间隔长 → 长按；能量低 → 滑动；能量尖峰 + 短间隔 → 弹击；其余单点
    let type = 'tap';
    let duration = 0;
    if (next && gapSlots >= 6 && s.energy >= 0.45) {
      type = 'hold';
      duration = Math.min(beatSec * 2, Math.max(beatSec / 4, next.time - s.time));
      duration = Math.max(0.12, +duration.toFixed(3));
    } else if (s.energy <= 0.32) {
      type = 'slide';
    } else if (s.energy >= 0.85 && gapSlots >= 2 && gapSlots <= 3 && rand() < 0.12) {
      // 弹击要划，稀疏处才放（连打里每下都划会让玩家手忙不过来）
      type = 'flick';
    }

    // 轨道：同轨 ≥ 半拍、长按期间该轨不可用；优先换手
    const cands = [];
    for (let l = 0; l < LANES; l++) {
      if (s.time - lastByLane[l] < halfBeat) continue;
      if (s.time < busyUntil[l]) continue;
      cands.push(l);
    }
    if (!cands.length) continue; // 四个轨都被占，这一格放弃（宁可漏音也不要叠音）
    let lane;
    const opposite = cands.filter(l => prevLane >= 0 && SIDE(l) !== SIDE(prevLane));
    if (opposite.length && rand() < 0.7) {
      lane = opposite[Math.floor(rand() * opposite.length)];
    } else {
      lane = cands[Math.floor(rand() * cands.length)];
    }

    const n = { type, lane, time: s.time };
    if (type === 'hold') n.duration = duration;
    if (type === 'slide' || type === 'flick') n.direction = LANE_DIR[lane];
    push(n);

    // 小节重拍（或长休止后的新句头）+ 高能量 → 补一个跨手和弦（最多 2 键）
    // 必须先确认这一格正好落在拍上：落在拍中间时 round() 会把半拍当整拍，和弦会翻倍
    const beatPos = (s.time - offset) / beatSec;
    const onBeat = Math.abs(beatPos - Math.round(beatPos)) < 0.02;
    const isDownbeat = onBeat && (((Math.round(beatPos) % 4) + 4) % 4 === 0);
    const phraseStart = gapPrev >= 8;
    const mate = lane < 2 ? lane + 2 : lane - 2;
    if (
      (isDownbeat || phraseStart) && type === 'tap' && s.energy >= 0.55 &&
      cands.includes(mate) && s.time - lastByLane[mate] >= halfBeat && s.time >= busyUntil[mate]
    ) {
      push({ type: 'tap', lane: mate, time: s.time, chord: true });
    }
  }

  return notes;
}

/**
 * 一键接口：把音频文件转成谱面。
 * 同一音频 + 同一 seed 必得同一张谱（可复现、可 QA、可让玩家练同一首）。
 */
export async function audioFileToChart(arrayBuffer, audioCtx, opts = {}) {
  // decodeAudioData 会 detach 传入的 ArrayBuffer（之后切片/再解码都会抛
  // "Cannot perform ArrayBuffer.prototype.slice on a detached ArrayBuffer"）。
  // 这里先拷贝一份再解码，保证调用方的 buffer 仍可用（main.js 还要二次解码出 audioBuffer）。
  const audioBuffer = await audioCtx.decodeAudioData(arrayBuffer.slice(0));
  const { onsets, rms, hopSeconds } = detectOnsets(audioBuffer);
  const est = estimateBpm(onsets);
  const notes = onsetsToNotes(onsets, rms, hopSeconds, {
    bpm: est.bpm,
    beatSec: est.beatSec,
    seed: opts.seed ?? 0,
  });
  return {
    notes,
    duration: audioBuffer.duration,
    bpm: Math.round(est.bpm),
    bpmConfidence: est.confidence,
    onsetCount: onsets.length,
  };
}
