/**
 * ============================================================
 * 《Elexplorer》—— 舞蹈库与歌曲匹配（dance_lib.js）
 * ============================================================
 * 13 个 Mixamo 舞蹈全部烘焙到项目骨架（52/52 骨骼匹配，根位移已剔除）。
 * 按 BPM 与曲风匹配：慢歌配 Rumba、快歌配 Hip Hop/Breakdance。
 *
 * 匹配原则（与世界观对齐）：
 *   律析（秩序/155-175 BPM）→ 节奏清晰、力度强的 Hip Hop / Jazz
 *   阿琉（即兴/120-160 BPM）→ 活泼的 Samba / Salsa / Twerk
 *   聆月（聆听/70-120 BPM） → 柔软缓慢的 Rumba
 */

/** 全部已烘焙的舞蹈（luxi 骨架版，三少女骨架一致可复用） */
export const DANCES = [
  { id: 'hiphop',      file: 'luxi_dance_Hip_Hop_Dancing.glb',            bpm: [130, 175], dur: 13.63, tags: ['hip-hop', 'energetic'] },
  { id: 'hiphop2',     file: 'luxi_dance_Hip_Hop_Dancing_1_.glb',         bpm: [130, 175], dur: 13.03, tags: ['hip-hop', 'energetic'] },
  { id: 'snake',       file: 'luxi_dance_Snake_Hip_Hop_Dance.glb',        bpm: [120, 165], dur: 15.27, tags: ['hip-hop', 'flowy'] },
  { id: 'arms',        file: 'luxi_dance_Arms_Hip_Hop_Dance.glb',         bpm: [125, 170], dur: 21.97, tags: ['hip-hop', 'arms'] },
  { id: 'samba',       file: 'luxi_dance_Samba_Dancing.glb',              bpm: [110, 150], dur: 27.87, tags: ['latin', 'lively'] },
  { id: 'samba2',      file: 'luxi_dance_Samba_Dancing_1_.glb',           bpm: [110, 150], dur: 21.80, tags: ['latin', 'lively'] },
  { id: 'salsa',       file: 'luxi_dance_Salsa_Dancing.glb',              bpm: [100, 140], dur: 4.50,  tags: ['latin', 'partner'] },
  { id: 'rumba',       file: 'luxi_dance_Rumba_Dancing.glb',              bpm: [70, 110],  dur: 2.37,  tags: ['latin', 'soft'] },
  { id: 'jazz',        file: 'luxi_dance_Jazz_Dancing.glb',               bpm: [100, 145], dur: 2.33,  tags: ['jazz', 'sharp'] },
  { id: 'belly',       file: 'luxi_dance_Bellydancing.glb',               bpm: [85, 125],  dur: 25.37, tags: ['oriental', 'flowy'] },
  { id: 'uprock1',     file: 'luxi_dance_Breakdance_Uprock_Var_1.glb',    bpm: [140, 190], dur: 2.10,  tags: ['break', 'fast'] },
  { id: 'uprock2',     file: 'luxi_dance_Breakdance_Uprock_Var_2.glb',    bpm: [140, 190], dur: 5.33,  tags: ['break', 'fast'] },
  { id: 'uprock',      file: 'luxi_dance_Breakdance_Uprock.glb',          bpm: [140, 190], dur: 3.60,  tags: ['break', 'fast'] },
  { id: 'twerk',       file: 'luxi_dance_Dancing_Twerk.glb',              bpm: [120, 170], dur: 15.20, tags: ['club', 'rhythm'] },
];

const DIR = 'models/dance/';

// 14 支舞的 *_opt.glb 均已产出（贴图 2048²→1024²，几何/动画逐字节未改）
// 若日后新增 dance 源文件但没跑 _opt，这里会 404 → 新增文件请一并产出 _opt
const optUrl = (file) => DIR + String(file).replace(/\.glb$/, '_opt.glb');

/**
 * 按 BPM + 角色人格挑一支舞。
 * @param {number} bpm 当前曲目 BPM
 * @param {string} personality strict|cheerful|melancholy
 * @returns {object} 舞蹈条目（含 url）
 */
export function pickDance(bpm, personality = 'strict') {
  const b = Number(bpm) || 150;

  // 人格优先标签：秩序要"力度/清晰"，即兴要"活泼/节奏"，聆听要"柔软"
  const prefer = {
    strict: ['hip-hop', 'break', 'jazz'],
    cheerful: ['latin', 'club', 'energetic'],
    melancholy: ['soft', 'flowy', 'oriental'],
  }[personality] || ['hip-hop'];

  // 1) BPM 落在区间内 + 命中偏好标签
  const inRange = DANCES.filter((d) => b >= d.bpm[0] && b <= d.bpm[1]);
  const best = inRange.filter((d) => d.tags.some((t) => prefer.includes(t)));
  const pool = best.length ? best : (inRange.length ? inRange : DANCES);

  // 2) 在同池里，优先时长 ≥6s 的（太短的循环起来很跳），再按 BPM 区间中点就近
  const solid = pool.filter((d) => d.dur >= 6);
  const finalPool = solid.length ? solid : pool;
  finalPool.sort((a, b2) => {
    const mid = (x) => (x.bpm[0] + x.bpm[1]) / 2;
    return Math.abs(mid(a) - b) - Math.abs(mid(b2) - b);
  });

  const chosen = finalPool[0];
  return { ...chosen, url: optUrl(chosen.file) };
}

/** 按 id 取（调试/指定用） */
export function getDance(id) {
  const d = DANCES.find((x) => x.id === id);
  return d ? { ...d, url: optUrl(d.file) } : null;
}

/** 列出全部（调试用） */
export function listDances() {
  return DANCES.map((d) => ({ ...d, url: optUrl(d.file) }));
}

// ============================================================
// 舞蹈踩点同步（D4 · 纯逻辑，便于单测）
// ============================================================
// 每支舞在 DANCES 里标注了适配 BPM 区间 [min,max]（区间中点 = 编排时的标称 BPM）。
// 返回值作为 AnimationMixer / AnimationAction 的 timeScale 建议值：
//   timeScale = 目标BPM / 舞蹈标称BPM（标称 = 标注区间中点），clamp 到 [0.75, 1.35]。
//   目标 BPM 落在标注区间内时该比值通常接近 1（属微调），无需特判；
//   超出区间则明显加速/减速，clamp 防止动作快进变形或慢到拖拍。
// clamp 上限 1.35：再快就像快进；下限 0.75：再慢会拖拍、失去力度。
//
// 集成接线片段（team-lead 在 adventure/index.js 的 playPlayerDance / switchMixerClip 附近）：
//   import { syncDanceToBPM } from '../dance_lib.js';
//   const rate = syncDanceToBPM(danceInfo, songBpm);   // danceInfo 来自 pickDance/getDance
//   const act = rec.mixer.clipAction(clip);            // 用 action 级 timeScale，避免影响 idle
//   act.setEffectiveTimeScale(rate);
//   // 切回 idle 时：act.stop() 或把新 action 的 timeScale 恢复为 1
// 不传 danceInfo / BPM 非法时一律返回 1，保持既有播放行为（向后兼容）。
export function syncDanceToBPM(clipInfo, bpm) {
  const target = Number(bpm);
  if (!Number.isFinite(target) || target <= 0) return 1;
  const raw = clipInfo && clipInfo.bpm;
  let lo; let hi;
  if (Array.isArray(raw) && raw.length >= 2) {
    lo = Number(raw[0]); hi = Number(raw[1]);
  } else if (typeof raw === 'number') {
    lo = hi = raw;
  } else {
    return 1;
  }
  if (!Number.isFinite(lo) || !Number.isFinite(hi) || lo <= 0 || hi <= 0) return 1;
  if (lo > hi) { const t = lo; lo = hi; hi = t; }
  const nominal = (lo + hi) / 2;
  return +Math.max(0.75, Math.min(1.35, target / nominal)).toFixed(3);
}

/** 别名（向后兼容不同叫法；两者完全等价） */
export const dancePlaybackRate = syncDanceToBPM;
