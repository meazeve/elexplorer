/**
 * ============================================================
 * 首屏接线审计（只读实测）—— 判断"资产瘦身版到底有没有真的被用上"
 * ============================================================
 * 背景：资产产出 `_opt/_lod` 版 ≠ 生效。必须从**外部**确认三件事：
 *   ① 请求的是瘦身版还是原始版
 *   ② 这条请求在不在**关键路径**上（决定它算不算"首屏负担"）
 *   ③ 如果还在关键路径，是谁发起的（找唯一/多个预取入口）
 *
 * ------------------------------------------------------------
 * 三条判据（照这个做，不要重新发明）
 * ------------------------------------------------------------
 * 【判据 1】"在资源列表里" ≠ "在关键路径上"。**必须用 startTime 对比 loadEventEnd**：
 *     const nav = performance.getEntriesByType('navigation')[0];
 *     const r   = performance.getEntriesByType('resource').find(x => /\.glb/.test(x.name));
 *     r.startTime - nav.loadEventEnd      // > 0 → 在 load 之后发起，不阻塞首屏
 *   实测示例（本轮 dance）：loadEventEnd=128.3ms，dance startTime=4224.0ms
 *     → 晚 +4095.7ms，**不在关键路径**；但它在资源清单里，只看清单会误判成"首屏 11.24MB"。
 *   注意：requestIdleCallback 的 `{timeout: N}` 会让"延迟加载"落在 1~4 秒之后，
 *   这类请求**一定**出现在瀑布尾部 —— 别把它当成关键路径。
 *
 * 【判据 2】"只有一个预取入口吗" → 看 **initiator 调用栈**（CDP Network.requestWillBeSent
 *   的 `p.initiator.stack.callFrames`，含 parent 栈）。逐帧打印到"业务函数"为止：
 *     load @ three.module.js → gltf @ scene3d.js → setCharacterFromUrl @ scene3d.js
 *     → applyGirlModel @ main.js:260 → timeout @ main.js:1210   ← 真正的入口
 *   栈里**只有一个**落到业务代码的入口 ⇒ 无第二预取点；出现两个不同入口 ⇒ 有重复预取。
 *   静态扫描（grep `GLTFLoader|\.glb|fetch(`）只能作为**交叉验证**，不能替代栈。
 *
 * 【判据 3】静态接线核对：**grep 后缀 + 磁盘存在性**，两件事都要做。
 *     a) grep 引用点：`_opt.glb` / `_lod.glb` 在代码里出现几次、指向哪些文件
 *     b) 磁盘存在性：被引用的文件是否真的存在（拼错/漏产 = 404，且只在真机才暴露）
 *     c) 反向核对：磁盘上产出的 `_opt/_lod` 有没有**没人引用**（白占部署体积）
 *   ⚠️ 易混点（本轮踩过）：`graft_lingyue_outfit_lod.glb` 是**换装 LOD**，不是聆月动画 LOD。
 *      只 grep `_lod` 会把它当成"聆月已接线"，必须核对**完整路径前缀**。
 *
 * ------------------------------------------------------------
 * 用法
 * ------------------------------------------------------------
 *   node tools/audit_firstscreen_wiring.mjs
 *   输出：关键时间点 / 所有 GLB 请求（MB, start, end, vs load, initiator, url）/
 *         版本核对（_opt·_lod vs 原始，按 models/{opening,dance,rigged} 分组）/
 *         dance 请求的 initiator 调用栈 / 控制台错误 / 静态接线核对
 *
 * 纪律
 * ------------------------------------------------------------
 *   - **只读**：不改任何业务文件（main.js / index.js / dance_lib.js）
 *   - 浏览器锁：`[cdp-lock]` 出现就等，不要抢；9500 被占时 cdp.mjs 自动退 9501/9502
 *   - 跑完必须 `api.close()` 释放
 *   - 等待窗口建议 ≥9s：要覆盖 requestIdleCallback 的 1200ms 兜底 + 4000ms timeout
 */
import { launch } from '../qa/cdp.mjs';

const log = (...a) => console.log(...a);
const URL_PAGE = 'http://127.0.0.1:8000/index.html';

let api = null;
for (let i = 1; i <= 3 && !api; i++) {
  try { api = await launch(URL_PAGE); }
  catch (e) { log('CDP 连接失败(第' + i + '次): ' + e.message); if (i < 3) await new Promise(r => setTimeout(r, 30000)); }
}
if (!api) { console.log('SKIP: CDP 端口占用'); process.exit(0); }

// 打开 Network 域，拿 initiator 栈
const client = api.c;
await client.send('Network.enable');
const glbReqs = new Map();     // requestId -> {url, initiator, startTs}
client.on('Network.requestWillBeSent', (p) => {
  const u = p.request && p.request.url ? p.request.url : '';
  if (!/\.glb(\?|$)/.test(u)) return;
  glbReqs.set(p.requestId, {
    url: u.replace(/^https?:\/\/[^/]+\//, '/'),
    type: p.type,
    initiatorType: p.initiator && p.initiator.type,
    frames: (p.initiator && p.initiator.stack && p.initiator.stack.callFrames || [])
      .slice(0, 6)
      .map((f) => (f.functionName || '(anon)') + ' @ ' + (f.url || '').replace(/^https?:\/\/[^/]+\//, '/') + ':' + (f.lineNumber + 1)),
    stackParent: p.initiator && p.initiator.stack && p.initiator.stack.parent
      ? { desc: p.initiator.stack.parent.description, frames: (p.initiator.stack.parent.callFrames || []).slice(0, 4).map((f) => (f.functionName || '(anon)') + ' @ ' + (f.url || '').replace(/^https?:\/\/[^/]+\//, '/') + ':' + (f.lineNumber + 1)) }
      : null,
  });
});

// 等页面加载完 + 空闲一段时间（覆盖 requestIdleCallback 的 1200ms 兜底与 4000ms timeout）
await api.wait(9000);

// 1) 资源瀑布（只看 GLB）
const res = await api.eval(`(()=>{
  const nav = performance.getEntriesByType('navigation')[0] || {};
  const glb = performance.getEntriesByType('resource')
    .filter(r => /\\.glb(\\?|$)/.test(r.name))
    .map(r => ({
      url: r.name.replace(location.origin + '/', ''),
      start: +r.startTime.toFixed(1),
      end: +r.responseEnd.toFixed(1),
      dur: +r.duration.toFixed(1),
      transfer: r.transferSize,
      encoded: r.encodedBodySize,
      initiator: r.initiatorType,
      // 与关键时间点的关系
    }))
    .sort((a,b)=>a.start-b.start);
  return JSON.stringify({
    domContentLoaded: +(nav.domContentLoadedEventEnd||0).toFixed(1),
    domInteractive: +(nav.domInteractive||0).toFixed(1),
    loadEventEnd: +(nav.loadEventEnd||0).toFixed(1),
    firstPaint: (()=>{ const p=performance.getEntriesByType('paint').find(x=>x.name==='first-paint'); return p?+p.startTime.toFixed(1):null; })(),
    glb,
  });
})()`);
const w = JSON.parse(res);

log('\n=== 关键时间点 ===');
log('  domInteractive   : ' + w.domInteractive + ' ms');
log('  DCL              : ' + w.domContentLoaded + ' ms');
log('  loadEventEnd     : ' + w.loadEventEnd + ' ms');
log('  firstPaint       : ' + w.firstPaint + ' ms');

log('\n=== 所有 GLB 请求（按 startTime 排序）===');
log('  ' + 'MB'.padStart(6) + '  ' + 'start'.padStart(8) + '  ' + 'end'.padStart(8) + '  ' + 'vs load'.padStart(9) + '  initiator  url');
let totalGLB = 0;
for (const g of w.glb) {
  totalGLB += g.encoded || 0;
  const rel = g.start - w.loadEventEnd;
  const flag = rel <= 0 ? 'BEFORE load' : 'after load';
  log('  ' + ((g.encoded || 0) / 1048576).toFixed(2).padStart(6) + '  '
    + g.start.toFixed(1).padStart(8) + '  ' + g.end.toFixed(1).padStart(8) + '  '
    + (rel >= 0 ? '+' : '') + rel.toFixed(1).padStart(8) + '  '
    + (g.initiator || '?').padEnd(9) + '  ' + g.url);
}
log('  GLB 合计编码体积: ' + (totalGLB / 1048576).toFixed(2) + ' MB / ' + w.glb.length + ' 个');

// 2) 哪些是 _opt/_lod，哪些还是原始版
log('\n=== 版本核对（_opt / _lod vs 原始）===');
const isOpt = (u) => /_opt\.glb|_lod\.glb/.test(u);
const pathOf = (u) => (u || '').replace(/^https?:\/\/[^/]+\//, '').replace(/^\//, '');
const danceOrig = w.glb.filter(g => pathOf(g.url).startsWith('models/dance/') && !isOpt(g.url));
const danceOpt = w.glb.filter(g => pathOf(g.url).startsWith('models/dance/') && isOpt(g.url));
const openOrig = w.glb.filter(g => pathOf(g.url).startsWith('models/opening/') && !isOpt(g.url));
const openOpt = w.glb.filter(g => pathOf(g.url).startsWith('models/opening/') && isOpt(g.url));
const rigOrig = w.glb.filter(g => pathOf(g.url).startsWith('models/rigged/') && !isOpt(g.url));
const rigOpt = w.glb.filter(g => pathOf(g.url).startsWith('models/rigged/') && isOpt(g.url));
log('  opening  _opt: ' + openOpt.length + ' 个  原始: ' + openOrig.length + ' 个' + (openOrig.length ? '  ← ' + openOrig.map(x => x.url).join(', ') : ''));
log('  dance    _opt: ' + danceOpt.length + ' 个  原始: ' + danceOrig.length + ' 个' + (danceOrig.length ? '  ← ' + danceOrig.map(x => x.url + ' (' + ((x.encoded||0)/1048576).toFixed(2) + 'MB, start=' + x.start + 'ms)').join(', ') : ''));
log('  rigged   _lod: ' + rigOpt.length + ' 个  原始: ' + rigOrig.length + ' 个' + (rigOrig.length ? '  ← ' + rigOrig.map(x => x.url).join(', ') : ''));

// 3) dance 请求的 initiator 调用栈（找第二预取点）
log('\n=== dance 请求的 initiator 调用栈（找"谁发起的"）===');
for (const [id, r] of glbReqs) {
  if (!/(^|\/)models\/dance\//.test(r.url)) continue;
  log('  ' + r.url + '  [initiator.type=' + (r.initiatorType || r.type) + ']');
  for (const f of (r.frames || [])) log('      ' + f);
  if (r.stackParent) {
    log('    ↑ parent (' + (r.stackParent.desc || '') + '):');
    for (const f of r.stackParent.frames) log('      ' + f);
  }
}

// 4) 控制台错误
const errs = api.c.logs.filter(l => l.kind === 'exception' || l.kind === 'log.error');
log('\n=== 控制台错误 ===');
log('  ' + (errs.length ? JSON.stringify(errs).slice(0, 600) : '0 个'));

// 5) 静态接线核对：index.js 里聆月 4 条动画 URL 是否都指向 _lod
const wiring = await api.eval(`(async()=>{
  try {
    const txt = await (await fetch('adventure/index.js?t=' + Date.now())).text();
    const grab = (key) => {
      // 抓 NPC_ANIM_MODELS 里 lingyue 的 4 条
      const re = new RegExp("lingyue\\\\s*:\\\\s*\\\\{([\\\\s\\\\S]*?)\\\\}", "m");
      const m = txt.match(re);
      if (!m) return null;
      const out = {};
      for (const k of ['idle','talking','walk','pickup']) {
        const r2 = new RegExp(k + "\\\\s*:\\\\s*'([^']+)'");
        const m2 = m[1].match(r2);
        out[k] = m2 ? m2[1] : null;
      }
      return out;
    };
    const anim = grab();
    // NPC_MODELS（opening）
    const nm = txt.match(/const NPC_MODELS = \\{([\\s\\S]*?)\\};/);
    const npcModels = {};
    if (nm) for (const k of ['luxi','aliu','lingyue']) {
      const r2 = new RegExp(k + "\\\\s*:\\\\s*'([^']+)'");
      const m2 = nm[1].match(r2);
      npcModels[k] = m2 ? m2[1] : null;
    }
    // 是否还有指向原始（非 _opt/_lod）的引用
    const rawRefs = [...txt.matchAll(/'(models\\/(?:opening|dance|rigged)\\/[^']+\\.glb)'/g)].map(m=>m[1]);
    return JSON.stringify({ anim, npcModels, rawRefs: [...new Set(rawRefs)] });
  } catch (e) { return JSON.stringify({ error: String(e) }); }
})()`);
const wj = JSON.parse(wiring);
log('\n=== 静态接线核对：adventure/index.js ===');
if (wj.error) log('  读取失败: ' + wj.error);
else {
  const a = wj.anim || {};
  const lodCount = ['idle','talking','walk','pickup'].filter(k => a[k] && /_lod\.glb$/.test(a[k])).length;
  log('  NPC_ANIM_MODELS.lingyue：');
  for (const k of ['idle','talking','walk','pickup']) log('    ' + k.padEnd(8) + ' = ' + (a[k] || '(未找到)') + (a[k] && /_lod\.glb$/.test(a[k]) ? '  ✅ _lod' : '  ❌ 仍是原始'));
  log('  → 已接 _lod 的条数: ' + lodCount + '/4');
  log('  NPC_MODELS（opening 静态模型）：');
  for (const k of ['luxi','aliu','lingyue']) log('    ' + k.padEnd(8) + ' = ' + (wj.npcModels && wj.npcModels[k] || '(未找到)') + (wj.npcModels && wj.npcModels[k] && /_opt\.glb$/.test(wj.npcModels[k]) ? '  ✅ _opt' : '  ❌ 仍是原始'));
  log('  该文件里所有 models/{opening,dance,rigged}/*.glb 字面量（' + wj.rawRefs.length + ' 条）：');
  for (const r of wj.rawRefs) log('    ' + (/_opt\.glb$|_lod\.glb$/.test(r) ? '✅ ' : '❌原始 ') + r);
}

// 6) 判据 3c：磁盘存在性 —— 被引用的文件是否真的存在（404 只在真机暴露）
log('\n=== 磁盘存在性核对（代码引用的 models/*.glb 是否都在盘上）===');
{
  const { existsSync } = await import('node:fs');
  const refs = (wj.rawRefs || []);
  let missing = 0;
  for (const r of refs) {
    const ok = existsSync(r);
    if (!ok) missing++;
    log('  ' + (ok ? '✅ 存在' : '❌ 缺失') + '  ' + r);
  }
  log('  → 缺失 ' + missing + ' / ' + refs.length);
}

// 7) 判据 3c 反向：磁盘上产出的 _opt/_lod 有没有没人引用（白占部署体积）
log('\n=== 反向核对：磁盘产出的 _opt/_lod 是否都有代码引用 ===');
{
  // ⚠️ 必须扫**所有**业务 js，不能只看 adventure/index.js：
  //    opening.js 有自己的 ASSETS 表，dance_lib.js 用 optUrl() 拼后缀（字面量里查不到）。
  const { readdirSync, readFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const scanSrc = (dir, out = []) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.name === 'vendor' || e.name === 'node_modules' || e.name.startsWith('.')) continue;
      const p = join(dir, e.name);
      if (e.isDirectory()) scanSrc(p, out);
      else if (/\.(m?js)$/.test(e.name)) out.push(p);
    }
    return out;
  };
  const files = scanSrc('.');
  let srcAll = '';
  for (const f of files) {
    try { srcAll += readFileSync(f, 'utf8'); } catch (_) { /* 忽略 */ }
  }
  // dance_lib.js 用 optUrl() 运行时拼后缀 → 磁盘上的 *_opt.glb 字面量自然查不到，
  // 这里识别"同目录同名前缀的原始文件被引用"也算接线有效。
  const scanDir = (dir) => {
    try {
      return readdirSync(dir).filter((f) => /_opt\.glb$|_lod\.glb$/.test(f)).map((f) => dir + '/' + f);
    } catch (_) { return []; }
  };
  const all = [...scanDir('models/opening'), ...scanDir('models/dance'),
               ...scanDir('models/rigged'), ...scanDir('models/generated')];
  let used = 0;
  const orphan = [];
  for (const f of all) {
    const base = f.replace(/_opt\.glb$/, '.glb').replace(/_lod\.glb$/, '.glb');
    const bareBase = base.split('/').pop();          // dance_lib.js 的 DANCES 表只写裸文件名
    const direct = srcAll.includes(f);
    const viaBase = srcAll.includes(base) || srcAll.includes(bareBase);
    // 运行时拼后缀的场景：源文件名在源码出现 + 源码里存在 optUrl/replace 之类的拼接
    const viaRuntime = viaBase && /optUrl\s*\(|replace\(\s*\/\\\.glb/.test(srcAll);
    const ok = direct || viaRuntime;
    if (ok) used++;
    else orphan.push(f);
    log('  ' + (ok ? '✅ 被引用' : '⚠️  无人引用') + '  ' + f
      + (direct ? '  [字面量]' : viaRuntime ? '  [运行时拼后缀，源=' + base + ']' : ''));
  }
  log('  → 产出 ' + all.length + ' 个，被引用 ' + used + '，无人引用 ' + orphan.length
    + (orphan.length ? '（部署前应确认：接线未完成 or 可裁撤）' : ''));
  if (orphan.length) for (const f of orphan) log('      无人引用: ' + f);
}

await api.close();
process.exit(0);
