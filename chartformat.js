/**
 * ============================================================
 * 《Elexplorer（电子探索）》—— 标准谱面格式与导入导出（chartformat.js）
 * ============================================================
 * 借鉴：osu! 的 .osu（TimingPoints / HitObjects）
 *       BMS 文本事件格式（小节/拍定义音符）
 *
 * 提供：
 *   1. 标准谱面 JSON 结构（含 timing_points、difficulty、notes）
 *   2. normalizeChart：把"音符数组"标准化为带元数据的谱面对象
 *   3. toOsu / fromOsu：与 .osu 文本互转（子集）
 *   4. toBms：导出 BMS 子集文本（用于导入到其他工具）
 */

/**
 * 标准谱面对象结构：
 * {
 *   title, artist, difficulty, bpm, offset,
 *   timing_points: [{ time, bpm, beatsPerBar }],   // 可多段变速（参考 osu）
 *   notes: [{ id, type:'tap'|'hold'|'slide', time, duration?, direction?, lane }]
 * }
 */

/**
 * 把任意音符数组标准化成完整谱面对象。
 * @param {Array} notes 音符数组
 * @param {object} meta { title?, artist?, difficulty?, bpm?, offset? }
 * @returns {object} 标准谱面
 */
export function normalizeChart(notes, meta = {}) {
  return {
    title: meta.title || 'Untitled',
    artist: meta.artist || '',
    difficulty: meta.difficulty || 'Normal',
    bpm: meta.bpm || 160,
    offset: meta.offset || 0,
    timing_points: meta.timing_points || [
      { time: 0, bpm: meta.bpm || 160, beatsPerBar: meta.beatsPerBar || 4 },
    ],
    notes: notes.map((n, i) => ({
      id: i,
      type: n.type || 'tap',
      time: +(n.time || 0),
      duration: n.duration || undefined,
      direction: n.direction || undefined,
      lane: n.lane != null ? n.lane : 0,
    })).sort((a, b) => a.time - b.time),   // 判定指针强依赖时间有序，标准化时强制排序
  };
}

/** 归一化拍号（beatsPerBar） */
function beatsPerBarAt(chart, time) {
  const tp = chart.timing_points || [{ beatsPerBar: 4 }];
  let current = tp[0] || {};
  for (const p of tp) {
    if (time >= (p.time || 0)) current = p;
    else break;
  }
  return current.beatsPerBar || 4;
}

/** 滑动方向 → .osu 曲线点相对判定头的偏移（y 轴向下为正） */
const SLIDE_VECTOR = {
  left: [-64, 0], right: [64, 0], up: [0, -64], down: [0, 64], any: [0, -64],
};

/**
 * flick 方向 → x 坐标低位偏移（方案 A：用坐标低位携带方向，不污染 hitSample 字段）。
 * 前提：同一轨同一时刻不会出现两条 flick。
 * 注意：any 与 left 必须分开设索引，不能共用——main.js:838 的判定是
 * `nd === 'any' || nd === realDir`，把 any 压成 left 会让这条宽判定静默收紧成"必须左甩"。
 * 跨轨校验：lane3 的 baseX = 3*128+32 = 416，最大偏移 +4 = 420，
 * Math.floor(420/128) 仍为 3，四个轨加偏移都不会跨轨。
 */
const FLICK_DIR_INDEX = { left: 0, up: 1, down: 2, right: 3, any: 4 };
/** 索引 → 方向；4 = any */
const FLICK_INDEX_DIR = ['left', 'up', 'down', 'right', 'any'];

/**
 * 把标准谱面导出为 .osu 子集文本。
 * 借鉴 osu!：HitObjects 行 = "x,y,time,type,hitSound"。
 */
export function toOsu(chart) {
  const lines = [];
  lines.push('[General]');
  lines.push('AudioFilename: ' + (chart.audioFile || 'audio.mp3'));
  lines.push('');
  lines.push('[Metadata]');
  lines.push('Title:' + chart.title);
  lines.push('Artist:' + (chart.artist || ''));
  lines.push('Version:' + chart.difficulty);
  lines.push('');
  lines.push('[TimingPoints]');
  // 只在 offset 处写一个红线(变速/offset)时间点（子集）
  lines.push(Math.round((chart.offset || 0) * 1000) + ',' + Math.round(60000 / chart.bpm) + ',4,2,0,70,1,0');
  lines.push('');
  lines.push('[HitObjects]');
  for (const n of chart.notes) {
    const ms = Math.round(n.time * 1000);
    const x = (n.lane || 0) * 128 + 32;       // 4 轨映射到 x 坐标
    if (n.type === 'hold') {
      const endMs = Math.round((n.time + (n.duration || 0.5)) * 1000);
      lines.push(`${x},192,${ms},128,0,${endMs}:0:0:0:0:`);
    } else if (n.type === 'slide') {
      // 必须写出曲线点，否则再导入时无法还原方向（此前丢成 any）
      const [dx, dy] = SLIDE_VECTOR[(n.direction || 'any')] || SLIDE_VECTOR.any;
      lines.push(`${x},192,${ms},2,0,L|${x + dx}:${192 + dy},1,100`);
    } else if (n.type === 'flick') {
      // 本项目扩展位：type = circle(1) | bit4(16) = 17。
      // osu! 标准位：bit0=circle(1)、bit1=slider(2)、bit2=new combo(4)、bit3=spinner(8)、
      // bit7=mania hold(128)；bit4(16)~bit6(64) 空闲，取 bit4(16) 做 flick 标记。
      // 标准 osu! 播放器遇到未知类型位会按普通对象忽略，不会崩。
      // 兼容性妥协（方案 A）：direction 不写进 p[5] hitSample（标准五段字段，
      // 塞私货会被 lazer/第三方转换器判为非法 normalSet），改用 x 坐标低位携带：
      // x = baseX + dirIndex，baseX = lane*128+32；dirIndex：left=0、up=1、down=2、right=3、any=4。
      // 视觉副作用为最多 4px 的 x 偏移，可忽略；p[5] 恢复标准 `0:0:0:0:`。
      const dirIndex = FLICK_DIR_INDEX[n.direction || 'any'] ?? FLICK_DIR_INDEX.any;
      lines.push(`${x + dirIndex},192,${ms},17,0,0:0:0:0:`);
    } else {
      lines.push(`${x},192,${ms},1,0,0:0:0:0:`);
    }
  }
  return lines.join('\n');
}

/**
 * 解析 .osu 子集：从 [HitObjects] 提取音符。
 * @param {string} text .osu 文本
 * @returns {object} 标准谱面对象
 */
export function fromOsu(text) {
  const chart = { title: '', artist: '', difficulty: 'Normal', bpm: 160, offset: 0, timing_points: [], notes: [] };
  const lines = text.split(/\r?\n/);
  let section = '';
  let notes = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (line[0] === '[' && line[line.length - 1] === ']') { section = line.slice(1, -1); continue; }
    if (section === 'Metadata') {
      if (line.startsWith('Title:')) chart.title = line.slice(6);
      if (line.startsWith('Artist:')) chart.artist = line.slice(7);
      if (line.startsWith('Version:')) chart.difficulty = line.slice(8);
    } else if (section === 'TimingPoints') {
      const p = line.split(',');
      const bpm = 60000 / (+p[1] || 160);
      chart.offset = (+p[0] || 0) / 1000;
      chart.bpm = bpm;
      // 导入侧保留多段红线（C4 半边）：合法正拍长才入表；负拍长（绿线/音量线）跳过。
      if (Number.isFinite(bpm) && bpm > 0) {
        chart.timing_points.push({ time: chart.offset, bpm, beatsPerBar: 4 });
      }
    } else if (section === 'HitObjects') {
      const p = line.split(',');
      const time = (+p[2] || 0) / 1000;
      const type = +p[3] || 1;
      const lane = Math.max(0, Math.min(3, Math.floor((+p[0] || 0) / 128)));
      if (type & 128) {
        // 长条：endTime 在 p[5] 冒号前
        const end = +((p[5] || '0').split(':')[0]) / 1000;
        notes.push({ type: 'hold', time, duration: Math.max(0.1, end - time), lane });
      } else if (type & 2) {
        // slider：方向 = 第一个曲线点相对判定头的位移。
        // 注意曲线点串首段是曲线类型字母（L/B/P/C），必须先剔掉，
        // 否则会把它当坐标点解析（真实 .osu 文件也会因此判错方向）。
        const headX = +p[0] || 0;
        const headY = +p[1] || 0;
        const pts = (p[5] || '').split('|').slice(1).filter((s) => s.includes(':'));
        let dir = 'any';
        if (pts.length >= 1) {
          const [cx, cy] = pts[0].split(':').map(Number);
          const dx = (cx || 0) - headX;
          const dy = (cy || 0) - headY;
          if (dx === 0 && dy === 0) dir = 'any';
          else if (Math.abs(dx) > Math.abs(dy)) dir = dx >= 0 ? 'right' : 'left';
          else dir = dy >= 0 ? 'down' : 'up';   // osu 的 y 轴向下为正
        }
        notes.push({ type: 'slide', time, direction: dir, lane });
      } else if (type & 16) {
        // 本项目扩展位 bit4(16)：flick（对应 toOsu 导出的 type=17）。
        // 方向由 x - baseX 解出（方案 A）：0→left、1→up、2→down、3→right、4→any；
        // any 必须与 left 区分（见 FLICK_DIR_INDEX 注释：main.js:838 宽判定不能被收紧）。
        // 解出的偏移越界（0..4 之外）时 direction 落 undefined 兜底；
        // 若连扩展位标记都没有，则落末支 tap 兜底（向后兼容）。
        const fx = +p[0] || 0;
        const baseX = lane * 128 + 32;
        const raw = Math.round(fx - baseX);
        const di = raw >= 0 && raw <= 4 ? raw : -1;
        notes.push({ type: 'flick', time, direction: di >= 0 ? FLICK_INDEX_DIR[di] : undefined, lane });
      } else {
        notes.push({ type: 'tap', time, lane });
      }
    }
  }
  chart.notes = notes.map((n, i) => ({ id: i, ...n }));
  return chart;
}

/**
 * 导出为 BMS 文本（4K 子集）。
 * BMS 数据行格式：`#MMMCC:objects`
 *   MMM = 小节号（001 起），CC = 通道号，
 *   objects = 两字符一个格子（base36 对象号，00 表示空），格子数 = 该小节的细分度。
 *
 * 通道约定（BMS 标准）：
 *   11~14 = 4 键可见轨；51~54 = 4 键长按（LN）头/尾
 * 音符类型映射：tap → 可见轨对象 01；slide → 可见轨对象 03（BMS 无滑动概念，降级为单点）；
 *   flick → 可见轨对象 04（本项目扩展号，与 slide 的 03 区分）；
 *   hold → 51~54 通道的头尾一对对象 02
 */
export function toBms(chart) {
  const bpm = chart.bpm || 160;
  const bpb = 4;                        // 4/4
  const beatSec = 60 / bpm;
  const barSec = beatSec * bpb;
  const DIV = 192;                      // 每小节 192 分格（BMS 常用细分，保证半拍/三连都能落格）
  const notes = chart.notes || [];
  const CH_VISIBLE = [11, 12, 13, 14];
  const CH_LONG = [51, 52, 53, 54];

  const maxTime = notes.length ? Math.max(...notes.map((n) => n.time + (n.duration || 0))) : 30;
  const bars = Math.max(1, Math.ceil(maxTime / barSec) + 1);

  /** 网格：`${bar}:${channel}` -> 长度 DIV 的数组 */
  const grid = new Map();
  const put = (time, channel, objId) => {
    let bar = Math.floor(time / barSec);
    let slot = Math.round(((time - bar * barSec) / barSec) * DIV);
    if (slot >= DIV) { bar += 1; slot -= DIV; }   // 取整落到下一小节开头
    if (slot < 0) { bar -= 1; slot += DIV; }
    if (bar < 0) return;
    const key = bar + ':' + channel;
    if (!grid.has(key)) grid.set(key, new Array(DIV).fill('00'));
    const row = grid.get(key);
    if (row[slot] === '00') row[slot] = objId;    // 同格冲突保留先到者
  };

  for (const n of notes) {
    const lane = Math.min(3, Math.max(0, n.lane | 0));
    if (n.type === 'hold' && (n.duration || 0) > 0) {
      put(n.time, CH_LONG[lane], '02');                       // LN 头
      put(n.time + n.duration, CH_LONG[lane], '02');          // LN 尾
    } else {
      put(n.time, CH_VISIBLE[lane], n.type === 'slide' ? '03' : n.type === 'flick' ? '04' : '01');
    }
  }

  const out = [];
  out.push('*---------------------- HEADER FIELD');
  out.push('#PLAYER 1');
  out.push('#GENRE ' + (chart.genre || 'Elexplorer'));
  out.push('#TITLE ' + (chart.title || 'Untitled'));
  out.push('#ARTIST ' + (chart.artist || ''));
  out.push('#BPM ' + bpm);
  out.push('#PLAYLEVEL ' + (chart.playlevel || 5));
  out.push('#RANK 2');
  out.push('#TOTAL 300');
  out.push('#LNTYPE 1');
  out.push('#WAV01 tap.wav');
  out.push('#WAV02 hold.wav');
  out.push('#WAV03 slide.wav');
  out.push('#WAV04 flick.wav');
  out.push('#COMMENT ' + (chart.comment || 'Generated by Elexplorer'));
  out.push('*---------------------- MAIN DATA FIELD');
  out.push('');

  const channels = [...CH_VISIBLE, ...CH_LONG];
  for (let bar = 0; bar < bars; bar++) {
    for (const ch of channels) {
      const row = grid.get(bar + ':' + ch);
      if (!row || row.every((c) => c === '00')) continue;   // 空行不输出
      out.push('#' + String(bar + 1).padStart(3, '0') + String(ch).padStart(2, '0') + ':' + row.join(''));
    }
  }
  return out.join('\n');
}