// 音游主页面首屏资源瀑布实测（CDP）。
//
// 目的（Lead / task-21 收尾）：
//   1) 确认首屏**确实不存在封面请求**（cover_a/b 不是首屏资源）
//   2) 列出 index.html + main.js 真正加载的资源，按 transferSize 降序，给真实传输量与耗时
//   3) 给出封面占首屏总传输的百分比（预期 0%）
//
// 为什么用 qa/cdp.mjs：它内部用 **9500 起的高位端口**。
//   （我之前探 9222/9223/9333 得到"CDP 不可用"的结论是**端口选错了**：
//    代码注释写明 9321~9420 被 Windows 系统保留，默认端口因此改到 9500。）
//   本脚本只 import、不修改 qa/ 下任何文件。
//
// 用法：node tools/firstscreen_probe.mjs [url]
// 输出：tools/_firstscreen_report.json

import { launch } from '../qa/cdp.mjs';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, '_firstscreen_report.json');
const URL_ = process.argv[2] || 'http://127.0.0.1:8000/index.html';

const SNIP = `(() => {
  const nav = performance.getEntriesByType('navigation').map(e => ({
    name: e.name, type: e.type,
    transferSize: e.transferSize, encodedBodySize: e.encodedBodySize,
    decodedBodySize: e.decodedBodySize,
    duration: +e.duration.toFixed(1),
    domContentLoaded: +e.domContentLoadedEventEnd.toFixed(1),
    loadEventEnd: +e.loadEventEnd.toFixed(1),
  }));
  const res = performance.getEntriesByType('resource').map(e => ({
    name: e.name,
    initiatorType: e.initiatorType,
    transferSize: e.transferSize,
    encodedBodySize: e.encodedBodySize,
    decodedBodySize: e.decodedBodySize,
    duration: +e.duration.toFixed(1),
    startTime: +e.startTime.toFixed(1),
    responseEnd: +e.responseEnd.toFixed(1),
  }));
  return { nav, res, readyState: document.readyState,
           resourceCount: res.length,
           imgs: Array.from(document.images).map(i => i.currentSrc || i.src) };
})()`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function shortName(u) {
  try { return decodeURIComponent(new URL(u).pathname); } catch { return u; }
}

async function main() {
  console.log('[probe] 启动 headless Chromium（qa/cdp.mjs，端口 9500 起）…');
  const api = await launch(URL_);
  console.log('[probe] 已连接，端口', api.port);
  const report = {
    url: URL_,
    cdpPort: api.port,
    measuredAt: new Date().toISOString(),
    phases: {},
    consoleErrors: [],
  };
  try {
    // —— 阶段 1：load 事件刚结束时的资源快照
    const atLoad = await api.eval(SNIP);
    report.phases.atLoad = atLoad;
    console.log(`[probe] load 后：readyState=${atLoad.readyState} 资源=${atLoad.resourceCount} 个`);

    // —— 阶段 2：等资源条目稳定（GLB 可能异步加载），并在稳定后再等 2s
    let prev = -1, stable = 0, snap = atLoad;
    const t0 = Date.now();
    while (Date.now() - t0 < 60000) {
      await sleep(1000);
      snap = await api.eval(SNIP);
      if (snap.resourceCount === prev) {
        stable += 1;
        if (stable >= 2) break;
      } else {
        stable = 0;
        prev = snap.resourceCount;
      }
    }
    await sleep(2000);
    const settled = await api.eval(SNIP);
    report.phases.settled = settled;
    report.phase1_to_settled_ms = Date.now() - t0;
    console.log(`[probe] 稳定后：资源=${settled.resourceCount} 个（等 ${report.phase1_to_settled_ms} ms）`);

    // —— 汇总：首屏总传输
    const nav = settled.nav[0] || {};
    const docBytes = nav.transferSize || nav.encodedBodySize || 0;
    const resBytes = settled.res.reduce((s, e) => s + (e.transferSize || 0), 0);
    const total = docBytes + resBytes;
    const cover = settled.res.filter((e) => /cover_[ab]/i.test(e.name));
    const glbs = settled.res
      .filter((e) => /\.glb(\?|$)/i.test(e.name))
      .sort((a, b) => (b.transferSize || 0) - (a.transferSize || 0));
    const pngs = settled.res.filter((e) => /\.(png|jpg|jpeg|webp)(\?|$)/i.test(e.name));

    report.summary = {
      htmlDoc: { name: nav.name, transferSize: docBytes, duration: nav.duration,
                 domContentLoaded: nav.domContentLoaded, loadEventEnd: nav.loadEventEnd },
      totalTransferBytes: total,
      totalTransferMB: +(total / 1048576).toFixed(2),
      resourceCount: settled.res.length,
      coverRequests: cover.map((e) => ({ name: shortName(e.name), bytes: e.transferSize })),
      coverBytes: cover.reduce((s, e) => s + (e.transferSize || 0), 0),
      coverSharePct: total ? +((100 * cover.reduce((s, e) => s + (e.transferSize || 0), 0)) / total).toFixed(3) : 0,
      imageRequests: pngs.map((e) => ({ name: shortName(e.name), bytes: e.transferSize, ms: e.duration })),
      glbCount: glbs.length,
      glbBytes: glbs.reduce((s, e) => s + (e.transferSize || 0), 0),
      glbSharePct: total ? +((100 * glbs.reduce((s, e) => s + (e.transferSize || 0), 0)) / total).toFixed(2) : 0,
      glbs: glbs.map((e) => ({
        name: shortName(e.name), bytes: e.transferSize,
        MB: +((e.transferSize || 0) / 1048576).toFixed(2),
        startMs: e.startTime, endMs: e.responseEnd, durationMs: e.duration,
      })),
      others: settled.res
        .filter((e) => !/\.glb(\?|$)/i.test(e.name) && !/\.(png|jpg|jpeg|webp)(\?|$)/i.test(e.name))
        .sort((a, b) => (b.transferSize || 0) - (a.transferSize || 0))
        .slice(0, 15)
        .map((e) => ({ name: shortName(e.name), initiator: e.initiatorType, bytes: e.transferSize, ms: e.duration })),
    };

    // console / 网络错误（Log.entryAdded 里 level=error 的会被 cdp.mjs 收进 logs）
    report.consoleErrors = (api.c.logs || [])
      .filter((l) => /error|exception/i.test(l.kind))
      .map((l) => ({ kind: l.kind, text: String(l.text).slice(0, 300) }));

    console.log('\n================ 首屏资源瀑布 ================');
    console.log(`HTML 文档      ${(docBytes / 1024).toFixed(0)} KB  loadEventEnd=${nav.loadEventEnd} ms`);
    console.log(`资源总数       ${settled.res.length} 个，合计传输 ${report.summary.totalTransferMB} MB`);
    console.log(`其中 GLB       ${glbs.length} 个，合计 ${(report.summary.glbBytes / 1048576).toFixed(2)} MB（占 ${report.summary.glbSharePct}%）`);
    console.log(`图片请求       ${pngs.length} 个`);
    console.log(`封面请求       ${cover.length} 个（占 ${report.summary.coverSharePct}%）`);
    if (glbs.length) {
      console.log('\nGLB 逐个（按体积降序）：');
      for (const g of report.summary.glbs) {
        console.log(`  ${String(g.MB).padStart(6)} MB  ${String(g.durationMs).padStart(7)} ms  ${g.name}`);
      }
    }
    if (pngs.length) {
      console.log('\n图片请求明细：');
      for (const p of report.summary.imageRequests) console.log(`  ${p.bytes} B  ${p.name}`);
    }
    if (cover.length) {
      console.log('\n⚠ 发现封面请求：');
      for (const c of report.summary.coverRequests) console.log('  ', c);
    } else {
      console.log('\n✅ 首屏没有任何 cover_a/cover_b 请求');
    }
    if (report.consoleErrors.length) {
      console.log('\nconsole/网络错误：');
      for (const e of report.consoleErrors.slice(0, 10)) console.log(`  [${e.kind}] ${e.text}`);
    } else {
      console.log('\n✅ console 无 error/exception');
    }
  } finally {
    try { await api.close(); } catch { /* ignore */ }
  }
  writeFileSync(OUT, JSON.stringify(report, null, 1), 'utf8');
  console.log('\n报告 →', OUT);
}

main().catch((e) => { console.error('[probe] 失败：', e && e.stack || e); process.exit(1); });
