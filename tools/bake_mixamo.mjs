// 批量烘焙：13 个 Mixamo FBX → 套到项目骨架 → 导出 GLB
// 用法：node tools/bake_mixamo.mjs [基准角色 luxi|aliu|lingyue] [输出前缀]
import { launch } from '../qa/cdp.mjs';
import { readdirSync, mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { join, basename } from 'node:path';

const PROJ = 'D:/Users/pyz86/Desktop/AI产品/无事发生';
const SRC = join(PROJ, 'assets/mixamo舞蹈');
const OUT = join(PROJ, 'models/dance');
mkdirSync(OUT, { recursive: true });

const GIRL = process.argv[2] || 'luxi';
const BASE = {
  luxi: 'models/rigged/luxi_idle_animation.glb',
  aliu: 'models/rigged/aliu_idle_animation.glb',
  lingyue: 'models/rigged/lingyue_idle_animation.glb',
}[GIRL];
if (!BASE) { console.error('未知角色:', GIRL); process.exit(2); }

const fbxFiles = readdirSync(SRC).filter((f) => f.toLowerCase().endsWith('.fbx'));
console.log(`角色=${GIRL}  基准=${BASE}`);
console.log(`待烘焙 ${fbxFiles.length} 个 FBX:`);
fbxFiles.forEach((f) => console.log('  - ' + f));

const api = await launch('http://127.0.0.1:8000/tools/mixamo_bake.html');
await api.wait(3500);

// 验证依赖就绪
const ready = await api.eval(`(async()=>{
  try {
    const { FBXLoader } = await import('../vendor/FBXLoader.js');
    const { GLTFExporter } = await import('../vendor/GLTFExporter.js');
    return typeof FBXLoader==='function' && typeof GLTFExporter==='function';
  } catch(e){ return String(e&&e.message||e); }
})()`);
if (ready !== true) { console.error('❌ 依赖未就绪:', ready); await api.close(); process.exit(1); }
console.log('\n依赖就绪，开始烘焙…\n');

const results = [];
for (const fbx of fbxFiles) {
  const url = `/assets/mixamo舞蹈/${encodeURIComponent(fbx)}`;
  process.stdout.write(`烘焙 ${fbx} … `);
  const r = await api.eval(`(async()=>{
    const THREE = await import('../vendor/three.module.js');
    const { GLTFLoader } = await import('../vendor/GLTFLoader.js');
    const { FBXLoader } = await import('../vendor/FBXLoader.js');
    const { GLTFExporter } = await import('../vendor/GLTFExporter.js');
    const load = (u)=>new Promise((res,rej)=>new GLTFLoader().load(u,res,undefined,rej));

    try {
      const base = await load('../${BASE}');
      let skinned=null; base.scene.traverse(o=>{ if(!skinned && o.isSkinnedMesh) skinned=o; });
      if(!skinned) return { err:'基准无 SkinnedMesh' };
      const boneNames = new Set(skinned.skeleton.bones.map(b=>b.name));

      // 加载 FBX
      const fbx = await new Promise((res,rej)=>{
        new FBXLoader().load('${url}', res, undefined, rej);
      });
      const anims = fbx.animations || [];
      if(!anims.length) return { err:'FBX 无动画' };
      const clip = anims[0];

      // 骨骼匹配检查
      const trackBones = [...new Set(clip.tracks.map(t=>t.name.split('.')[0]))];
      const matched = trackBones.filter(n=>boneNames.has(n)).length;

      // 剔除根位移（Hips 的 position 轨道），避免角色走开
      let removedPos = 0;
      clip.tracks = clip.tracks.filter(t=>{
        if (/Hips\.position$/.test(t.name)) { removedPos++; return false; }
        return true;
      });

      // 导出
      const exporter = new GLTFExporter();
      const buf = await new Promise((res,rej)=>{
        exporter.parse(base.scene, res, rej, { binary:true, animations:[clip], onlyVisible:false });
      });
      // 转 base64 传回（无头环境不能直接存文件）
      const bytes = new Uint8Array(buf);
      let bin=''; const CH=0x8000;
      for(let i=0;i<bytes.length;i+=CH) bin += String.fromCharCode.apply(null, bytes.subarray(i,i+CH));
      return { ok:true, b64: btoa(bin), size: bytes.length,
               clipName: clip.name, dur:+clip.duration.toFixed(2), tracks: clip.tracks.length,
               boneMatch: matched+'/'+trackBones.length, removedPos };
    } catch(e){ return { err: String(e&&e.message||e).slice(0,200) }; }
  })()`);

  if (!r || !r.ok) { console.log('❌ ' + (r && r.err || '未知')); results.push({ fbx, ok:false, err: r&&r.err }); continue; }

  const safe = basename(fbx, '.fbx').replace(/[^\w\u4e00-\u9fa5-]+/g, '_');
  const outName = `${GIRL}_dance_${safe}.glb`;
  writeFileSync(join(OUT, outName), Buffer.from(r.b64, 'base64'));
  const mb = (r.size / 1024 / 1024).toFixed(2);
  console.log(`✅ ${outName}  ${mb}MB  时长${r.dur}s  轨道${r.tracks}  骨骼匹配${r.boneMatch}  剔根位移${r.removedPos}`);
  results.push({ fbx, ok:true, out: outName, mb:+mb, dur:r.dur, tracks:r.tracks, boneMatch:r.boneMatch });
}

console.log('\n=== 汇总 ===');
const ok = results.filter(r=>r.ok);
console.log(`成功 ${ok.length}/${results.length}`);
ok.forEach(r=>console.log(`  ${r.out}  ${r.mb}MB  ${r.dur}s  骨骼 ${r.boneMatch}`));
writeFileSync(join(OUT, `_manifest_${GIRL}.json`), JSON.stringify(results, null, 2), 'utf-8');
console.log(`\n清单: models/dance/_manifest_${GIRL}.json`);

await api.close();
process.exit(0);
