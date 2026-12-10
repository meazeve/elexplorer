/**
 * ============================================================
 * 《Elexplorer（电子探索）》—— 程序化背景音乐（bgm.js）
 * ============================================================
 * 不下载音频文件：用 WebAudio 实时合成一段可无缝循环的菜单 BGM。
 * 好处：零加载、零版权问题、音量可调、与游戏共用一个 AudioContext。
 *
 * 结构：A 小调 8 小节循环（90 BPM）
 *   - 低音垫（triangle，长音）
 *   - 分解和弦琶音（sine，八分音符）
 *   - 高音旋律点缀（square，弱音量）
 * 开局时淡出（不跟节拍器/歌曲打架），结算后淡回。
 */

// 存储读写容错：隐私模式/禁用 Cookie 时 localStorage 访问会抛 SecurityError。
// 读失败返回默认值、写失败静默吞掉；读出的值损坏（非数字）同样回落默认——
// BGM 是装饰性功能，不应因存储不可用或数据损坏中断初始化。
function lsGet(k, d) {
  try {
    const v = localStorage.getItem(k);
    return v || d;
  } catch (e) {
    return d;
  }
}
function lsSet(k, v) {
  try { localStorage.setItem(k, v); } catch (e) { /* 忽略：存储不可用不影响播放 */ }
}

// 音符 → 频率
function freq(n) {
  const SEMI = { c: 0, 'c#': 1, d: 2, 'd#': 3, e: 4, f: 5, 'f#': 6, g: 7, 'g#': 8, a: 9, 'a#': 10, b: 11 };
  const m = /^([a-g]#?)(\d)$/.exec(n);
  if (!m) return 440;
  const midi = 12 * (parseInt(m[2], 10) + 1) + SEMI[m[1]];
  return 440 * Math.pow(2, (midi - 69) / 12);
}

// A 小调进行：Am – F – C – G ×2（每和弦 1 小节）
const PROG = [
  { pad: ['a2', 'e3', 'a3'], arp: ['a3', 'c4', 'e4', 'a4', 'e4', 'c4'] },
  { pad: ['f2', 'c3', 'f3'], arp: ['f3', 'a3', 'c4', 'f4', 'c4', 'a3'] },
  { pad: ['c3', 'g3', 'c4'], arp: ['c4', 'e4', 'g4', 'e4', 'g4', 'c5'] },
  { pad: ['g2', 'd3', 'g3'], arp: ['g3', 'b3', 'd4', 'g4', 'd4', 'b3'] },
];
const MELODY = [
  // [第几拍, 音符, 时值(拍)]，只在第 2 轮循环出现，避免太满
  [0, 'e5', 0.5], [1, 'c5', 0.5], [2, 'd5', 1],
  [4, 'c5', 0.5], [5, 'a4', 0.5], [6, 'b4', 1],
  [8, 'c5', 0.5], [9, 'd5', 0.5], [10, 'e5', 1],
  [12, 'g4', 2],
];

export function createBgm(audioCtx) {
  const bpm = 90;
  const beatSec = 60 / bpm;
  const barSec = beatSec * 4;
  const loopBars = 8;

  const master = audioCtx.createGain();
  master.gain.value = 0;
  master.connect(audioCtx.destination);

  let volume = parseFloat(lsGet('bn_bgm_vol', '0.35'));
  if (!Number.isFinite(volume)) volume = 0.35;   // 存储值损坏（非数字）时回落默认，不用 NaN 进增益
  volume = Math.max(0, Math.min(1, volume));
  let running = false;
  let timer = null;
  let barIndex = 0;
  let nextBarTime = 0;
  let muted = lsGet('bn_bgm_mute', '0') === '1';
  let pendingResume = false;   // resume() 进行中，防止重入
  let stopSeq = 0;             // stop 代际令牌，防止旧延迟回调掐断新的 start

  function osc(type, f, t0, dur, vol, dest) {
    const o = audioCtx.createOscillator();
    const g = audioCtx.createGain();
    o.type = type;
    o.frequency.value = f;
    g.gain.setValueAtTime(0, t0);
    g.gain.linearRampToValueAtTime(vol, t0 + 0.02);
    g.gain.setTargetAtTime(0, t0 + dur * 0.7, 0.06);
    o.connect(g).connect(dest);
    o.start(t0);
    o.stop(t0 + dur + 0.4);
  }

  function scheduleBar(bar, t0) {
    const chord = PROG[bar % 4];
    const round = Math.floor(bar / 4) % 2;   // 0/1 两轮
    // 低音垫
    for (const n of chord.pad) osc('triangle', freq(n), t0, barSec, 0.05, master);
    // 琶音：八分音符分解
    chord.arp.forEach((n, i) => {
      const t = t0 + (i * barSec) / 6;
      osc('sine', freq(n), t, barSec / 6, 0.055, master);
    });
    // 旋律（第 2 轮）
    if (round === 1) {
      for (const [beat, n, dur] of MELODY) {
        if (Math.floor(beat / 4) !== bar % 4) continue;
        osc('square', freq(n), t0 + (beat % 4) * beatSec, dur * beatSec, 0.018, master);
      }
    }
  }

  function pump() {
    if (!running) return;
    const ahead = audioCtx.currentTime + 0.35;
    while (nextBarTime < ahead) {
      scheduleBar(barIndex, nextBarTime);
      barIndex = (barIndex + 1) % loopBars;
      nextBarTime += barSec;
    }
    timer = setTimeout(pump, 120);
  }

  function start(fade = 1.2) {
    stopSeq++;   // 作废此前所有待执行的 stop 延迟回调（防止 stop→start 被旧回调掐断）
    if (!audioCtx) { console.warn('[bgm] start 被忽略：audioCtx 不存在'); return; }
    if (audioCtx.state !== 'running') {
      // 不可恢复状态：closed 的 AudioContext 无法 resume，留痕后放弃，不静默消失
      if (audioCtx.state === 'closed') {
        console.warn('[bgm] start 被忽略：AudioContext 已 closed，无法 resume');
        return;
      }
      // 自动播放策略：suspended 时先 resume，resolve 后再重入 start（fade 参数透传）。
      // 口径选择：采用「resume() 后重试一次」；失败路径只 console.warn 留痕，
      // 不改返回签名、不把原因回传给调用方（避免两条路径各做一半）。
      if (audioCtx.state === 'suspended' && !pendingResume) {
        pendingResume = true;
        let p;
        try { p = audioCtx.resume(); } catch (e) {
          pendingResume = false;
          console.warn('[bgm] resume() 抛错，放弃本次 start：' + ((e && e.message) || e));
          return;
        }
        if (p && typeof p.then === 'function') {
          p.then(() => { pendingResume = false; start(fade); })
            .catch((e) => { pendingResume = false; console.warn('[bgm] resume() 被拒，放弃本次 start：' + ((e && e.message) || e)); });
        } else {
          pendingResume = false;   // 老环境 resume() 无 promise：无法等待
          console.warn('[bgm] resume() 未返回 Promise，老环境无法等待，放弃本次 start');
        }
      }
      return;
    }
    if (!running) {
      running = true;
      barIndex = 0;
      nextBarTime = audioCtx.currentTime + 0.08;
    } else if (!timer) {
      // stop() 已 clearTimeout 停掉 pump；此时 start 必须重新拉起，
      // 否则 gain 被拉起却没有音符调度（静音）。重置下次拍点避免补发积压小节。
      nextBarTime = audioCtx.currentTime + 0.08;
    }
    if (!timer) pump();
    master.gain.cancelScheduledValues(audioCtx.currentTime);
    master.gain.setTargetAtTime(muted ? 0 : volume, audioCtx.currentTime, fade / 3);
  }
  function stop(fade = 0.8) {
    master.gain.cancelScheduledValues(audioCtx.currentTime);
    master.gain.setTargetAtTime(0, audioCtx.currentTime, fade / 3);
    clearTimeout(timer);
    timer = null;   // timer 专用于 pump 调度；stop 的延迟回调用令牌作废，不占用 timer
    const seq = ++stopSeq;
    setTimeout(() => {
      if (seq !== stopSeq) return;   // 已被新的 start() 作废，不掐断新播放
      running = false;
    }, fade * 1000 + 300);
  }
  function setVolume(v) {
    volume = Math.max(0, Math.min(1, v));
    lsSet('bn_bgm_vol', String(volume));
    if (!muted && running) master.gain.setTargetAtTime(volume, audioCtx.currentTime, 0.1);
  }
  function setMuted(m) {
    muted = !!m;
    lsSet('bn_bgm_mute', muted ? '1' : '0');
    master.gain.setTargetAtTime(muted ? 0 : volume, audioCtx.currentTime, 0.08);
  }

  return {
    start, stop, setVolume, setMuted,
    get volume() { return volume; },
    get muted() { return muted; },
  };
}
