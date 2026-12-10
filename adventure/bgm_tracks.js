/**
 * ============================================================================
 * adventure/bgm_tracks.js —— 场景背景音乐（ElevenLabs Music 器乐循环）
 * ----------------------------------------------------------------------------
 * 曲目规格见 music/elevenlabs_music_specs.md；音频成品放入 music/audio/bgm/
 * （文件名见该目录 README.md）。这里只负责「按场景切歌 + 循环 + 淡入淡出」。
 *
 * 设计约定（与 adventure/rhythm_stage.js 的曲目播放保持一致）：
 *   · 用独立 HTMLAudioElement 播放，不占用主流程的 AudioContext；
 *   · 音频缺失/解码失败/浏览器拒绝播放时**静默降级**，不影响任何玩法；
 *   · 音量与静音复用 bn_bgm_vol / bn_bgm_mute（与 bgm.js 同一份用户设置）；
 *   · 打歌关开始时 duck() 压音量，避免与关卡歌曲打架；结算后 restore()。
 *
 * 用法：
 *   const bgm = createBgmTracks();
 *   bgm.play('island_a');   // 进岛
 *   bgm.duck(true);         // 打歌开始
 *   bgm.duck(false);        // 打歌结算
 *   bgm.stop();             // 离岛
 *   bgm.dispose();          // 运行时销毁
 * ============================================================================
 */

/** 场景 → 曲目。audioUrl 指向 music/audio/bgm/ 下的成品（缺失时静默不播）。 */
export const BGM_TRACKS = {
  island_a: {
    id: 'luxi', title: '规整的空白', file: 'music/audio/bgm/BT_LUXI_规整的空白.mp3',
    bpm: 160, mood: '精密 / 克制',
  },
  island_b: {
    id: 'aliu', title: '街角即兴', file: 'music/audio/bgm/BT_ALIU_街角即兴.mp3',
    bpm: 144, mood: '明亮 / 即兴',
  },
  island_c: {
    id: 'lingyue', title: '回声酒馆', file: 'music/audio/bgm/BT_LINGYUE_回声酒馆.mp3',
    bpm: 84, mood: '温柔 / 留白',
  },
  island_d: {
    id: 'finale', title: '初始乐台 · 灵魂归合', file: 'music/audio/bgm/BT_FINALE_初始乐台灵魂归合.mp3',
    bpm: 120, mood: '汇合 / 救赎',
  },
  menu: {
    id: 'theme', title: '初始残响', file: 'music/audio/bgm/BT_THEME_初始残响.mp3',
    bpm: 96, mood: '残响 / 悬念',
  },
};

/** 岛 key → 场景 key（island_scenes.js 的 key 是 a/b/c/d） */
export function sceneOfIsland(key) {
  const k = String(key || '').toLowerCase();
  return BGM_TRACKS['island_' + k] ? 'island_' + k : null;
}

function lsGet(k, d) {
  try {
    const v = localStorage.getItem(k);
    return v || d;
  } catch (e) {
    return d;
  }
}

const FADE_MS = 900;       // 切歌/停止淡入淡出
const DUCK_RATIO = 0.22;   // 打歌时背景音量压到 22%

export function createBgmTracks() {
  let audio = null;          // 当前 <audio>
  let currentKey = null;     // 当前场景 key
  let baseVolume = clamp01(parseFloat(lsGet('bn_bgm_vol', '0.35')), 0.35);
  let muted = lsGet('bn_bgm_mute', '0') === '1';
  let ducked = false;
  let failed = new Set();    // 播放失败的场景：本次会话内不再重试，避免反复报错
  let fadeTimer = null;
  let disposed = false;
  let lastError = null;

  function clamp01(v, d) {
    return Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : d;
  }

  /** 目标音量：用户音量 × 静音 × duck 比例 */
  function targetVolume() {
    if (muted || disposed) return 0;
    return baseVolume * (ducked ? DUCK_RATIO : 1);
  }

  function clearFade() {
    if (fadeTimer) { clearInterval(fadeTimer); fadeTimer = null; }
  }

  /** 线性淡到目标音量（HTMLAudioElement.volume 不支持曲线） */
  function fadeTo(target, ms = FADE_MS, onDone = null) {
    clearFade();
    if (!audio) { if (onDone) onDone(); return; }
    const el = audio;
    const from = el.volume;
    const to = clamp01(target, 0);
    const steps = Math.max(1, Math.round(ms / 40));
    let i = 0;
    fadeTimer = setInterval(() => {
      i++;
      if (audio !== el) { clearFade(); return; }
      const v = from + (to - from) * (i / steps);
      try { el.volume = clamp01(v, 0); } catch (e) { /* 忽略 */ }
      if (i >= steps) {
        clearFade();
        if (onDone) onDone();
      }
    }, 40);
  }

  /** 销毁当前音频元素（不触发 error 回调的噪音） */
  function destroyAudio() {
    if (!audio) return;
    const el = audio;
    audio = null;
    try {
      el.pause();
      el.removeAttribute('src');
      el.load();
    } catch (e) { /* 忽略 */ }
  }

  /** 播放某个场景的循环 BGM；同曲不重播 */
  function play(sceneKey, opts = {}) {
    if (disposed) return { ok: false, reason: 'disposed' };
    const key = sceneKey;
    const track = BGM_TRACKS[key];
    if (!track) return { ok: false, reason: 'unknown_scene' };
    if (currentKey === key && audio && !audio.paused) return { ok: true, key, reused: true };
    if (failed.has(key)) return { ok: false, reason: 'unavailable' };

    // 读一次用户设置：设置页改音量后下一次切歌即生效
    baseVolume = clamp01(parseFloat(lsGet('bn_bgm_vol', String(baseVolume))), baseVolume);
    muted = lsGet('bn_bgm_mute', '0') === '1';

    destroyAudio();
    currentKey = key;
    try {
      const el = new Audio(track.file);
      el.loop = true;
      el.preload = 'auto';
      el.volume = 0;
      el.addEventListener('error', () => {
        failed.add(key);
        lastError = 'load_failed:' + key;
        console.warn('[bgm] 曲目不可用，静默跳过：' + track.file);
        if (audio === el) { currentKey = null; destroyAudio(); }
      }, { once: true });
      audio = el;
      const p = el.play();
      if (p && typeof p.catch === 'function') {
        p.then(() => {
          if (audio === el) fadeTo(targetVolume(), opts.fadeMs || FADE_MS);
        }).catch((e) => {
          failed.add(key);
          lastError = 'play_failed:' + key;
          console.warn('[bgm] 播放被拒/失败，静默跳过：' + ((e && e.message) || e));
          if (audio === el) { currentKey = null; destroyAudio(); }
        });
      } else {
        fadeTo(targetVolume(), opts.fadeMs || FADE_MS);
      }
      return { ok: true, key, file: track.file };
    } catch (e) {
      failed.add(key);
      lastError = 'exception:' + key;
      currentKey = null;
      destroyAudio();
      console.warn('[bgm] 初始化失败，静默跳过：' + ((e && e.message) || e));
      return { ok: false, reason: 'exception' };
    }
  }

  /** 停止并淡出（离岛/退出） */
  function stop(ms = 600) {
    if (!audio) { currentKey = null; return { ok: true }; }
    const el = audio;
    fadeTo(0, ms, () => {
      if (audio === el) destroyAudio();
    });
    currentKey = null;
    return { ok: true };
  }

  /** 打歌期间压低音量；false 恢复 */
  function duck(on) {
    ducked = !!on;
    if (audio) fadeTo(targetVolume(), 500);
    return ducked;
  }

  function setVolume(v) {
    baseVolume = clamp01(Number(v), baseVolume);
    try { localStorage.setItem('bn_bgm_vol', String(baseVolume)); } catch (e) { /* 忽略 */ }
    if (audio) fadeTo(targetVolume(), 200);
    return baseVolume;
  }

  function setMuted(m) {
    muted = !!m;
    try { localStorage.setItem('bn_bgm_mute', muted ? '1' : '0'); } catch (e) { /* 忽略 */ }
    if (audio) fadeTo(targetVolume(), 200);
    return muted;
  }

  function dispose() {
    disposed = true;
    clearFade();
    destroyAudio();
    currentKey = null;
  }

  function state() {
    return {
      key: currentKey,
      title: currentKey && BGM_TRACKS[currentKey] ? BGM_TRACKS[currentKey].title : null,
      playing: !!(audio && !audio.paused),
      volume: baseVolume,
      muted,
      ducked,
      failed: Array.from(failed),
      lastError,
      disposed,
    };
  }

  return { play, stop, duck, setVolume, setMuted, dispose, state };
}
