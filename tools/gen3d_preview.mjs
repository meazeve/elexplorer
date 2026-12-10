// GLB 预览截图 + 程序化量测（用项目自带 vendor/GLTFLoader.js 真加载，证明浏览器可用）
//
// 用法：
//   node tools/gen3d_preview.mjs --jobs jobs.json [--out models/generated] [--port 8177]
// jobs.json: [{ "name":"stele", "model":"models/blockout/stele.glb",
//               "shots":[ {"tag":"front","az":180,"el":12,"dist":2.0,"bg":"dark"} ] }]
//
// 产物：
//   models/generated/preview_<name>_<tag>.png
//   models/generated/preview_report.json（含 bbox / 三角面 / 贴图尺寸 / 平顶扫描 / 控制台错误）
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch } from '../qa/cdp.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PROJ = path.resolve(HERE, '..');

const arg = (name, def = null) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : def;
};

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.bin': 'application/octet-stream',
  '.css': 'text/css; charset=utf-8',
};

function serve(root, port) {
  const server = http.createServer((req, res) => {
    const url = decodeURIComponent((req.url || '/').split('?')[0]);
    const file = path.join(root, url);
    if (!file.startsWith(root)) { res.writeHead(403); res.end('forbidden'); return; }
    fs.readFile(file, (err, data) => {
      if (err) { res.writeHead(404); res.end('not found: ' + url); return; }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream' });
      res.end(data);
    });
  });
  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(port, '127.0.0.1', () => resolve(server));
  });
}

const jobsFile = arg('--jobs');
if (!jobsFile) { console.error('缺少 --jobs'); process.exit(2); }
const outDir = path.resolve(arg('--out', path.join(PROJ, 'models', 'generated')));
fs.mkdirSync(outDir, { recursive: true });
const jobs = JSON.parse(fs.readFileSync(path.resolve(jobsFile), 'utf8').replace(/^\uFEFF/, ''));
const port = +(arg('--port', 8177));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const server = await serve(PROJ, port);
console.log(`[serve] http://127.0.0.1:${port}  root=${PROJ}`);

const report = [];
for (const job of jobs) {
  const shots = job.shots && job.shots.length ? job.shots : [{ tag: 'view', az: 135, el: 20, dist: 2.1 }];
  const first = shots[0];
  const pageUrl = `http://127.0.0.1:${port}/models/generated/viewer.html`
    + `?model=${encodeURIComponent('/' + job.model)}&bg=${first.bg || 'dark'}`
    + `&az=${first.az ?? 135}&el=${first.el ?? 20}&dist=${first.dist ?? 2.1}`;
  console.log(`\n=== ${job.name} ===\n${pageUrl}`);
  let api = null;
  const entry = { name: job.name, model: job.model, pageUrl, status: null, shots: [], errors: [], consoleErrors: [] };
  try {
    // 注意：Windows 保留了 9321~9420 这段 TCP 端口（chrome 起得来但调试端口绑不上），
    // 所以固定用 9500 起（qa/cdp.mjs 内部还会再 +1/+2 重试）。
    api = await launch(pageUrl, 9500);
    const ready = await api.waitFor(`window.__status && window.__status.state === 'ready'`, 90000);
    const st = await api.eval(`JSON.stringify(window.__status)`);
    entry.status = JSON.parse(st);
    if (!ready) {
      entry.consoleErrors = api.c.logs.filter((l) => l.kind.includes('error'));
      report.push(entry);
      console.log('❌ 未就绪: ' + st);
      await api.close();
      continue;
    }
    // HUD 必须关掉：否则文字框会被像素统计误算成"主体"（coverage 虚高约 9%）
    await api.eval('window.__hud && window.__hud(false); true');
    entry.measure = await api.eval(`JSON.stringify(window.__measure())`).then(JSON.parse);
    entry.ground = await api.eval(`JSON.stringify(window.__groundCheck())`).then(JSON.parse);
    entry.flat = await api.eval(`JSON.stringify(window.__flatScan(0.03, 0.9))`).then(JSON.parse);
    console.log('measure: ' + JSON.stringify(entry.measure));
    console.log('ground : ' + JSON.stringify(entry.ground));
    console.log('flat   : ' + JSON.stringify(entry.flat));

    for (const s of shots) {
      if (s.yaw !== undefined && s.yaw !== null) {
        await api.eval(`window.__setYaw(${+s.yaw}); true`);
      }
      await api.eval(`window.__setNeutral(${s.neutral ? 'true' : 'false'}); true`);
      await api.eval(`window.__setGrid(${s.grid === false ? 'false' : 'true'}); window.__setBg(${JSON.stringify(s.bg || 'dark')}); window.__setCam(${+s.az},${+s.el},${+(s.dist ?? 2.1)}); true`);
      await api.wait(s.settleMs ?? 550);
      const p = path.join(outDir, `preview_${job.name}_${s.tag}.png`);
      await api.screenshot(p);
      entry.shots.push({
        tag: s.tag, file: path.relative(PROJ, p), az: s.az, el: s.el,
        dist: s.dist ?? 2.1, bg: s.bg || 'dark',
        yaw: s.yaw === undefined ? null : s.yaw,
      });
      console.log('  shot ' + p);
    }
    entry.consoleErrors = api.c.logs
      .filter((l) => l.kind.includes('error'))
      .map((l) => l.text)
      .filter((t) => t && !t.includes('/llm/') && !t.includes('/health'));
    console.log('console errors: ' + (entry.consoleErrors.length ? JSON.stringify(entry.consoleErrors.slice(0, 4)) : '无'));
  } catch (e) {
    entry.errors.push(String(e && e.stack ? e.stack : e));
    console.log('❌ ' + entry.errors[entry.errors.length - 1]);
  } finally {
    if (api) { try { await api.close(); } catch {} }
    report.push(entry);
  }
}

const rp = path.join(outDir, 'preview_report.json');
fs.writeFileSync(rp, JSON.stringify(report, null, 2), 'utf8');
console.log(`\n[report] ${rp}`);
server.close();
await sleep(200);
process.exit(0);
