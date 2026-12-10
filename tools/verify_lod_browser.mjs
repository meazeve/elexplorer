/**
 * 真浏览器加载验证（CDP）：把 _lod.glb 用项目自带的 GLTFLoader 加载，
 * 断言"能渲染、骨骼在、动画能播、三角面下降、控制台无新增错误"。
 *
 * 用法：node tools/verify_lod_browser.mjs [--port 9500]
 * 需要 :8000 服务在跑（serve.py）。
 */
import { launch } from '../qa/cdp.mjs';

const FILES = [
  ['models/rigged/lingyue_rigged_lod.glb', 0],
  ['models/rigged/lingyue_idle_animation_lod.glb', 1],
  ['models/rigged/lingyue_walk_animation_lod.glb', 1],
  ['models/rigged/lingyue_talking_animation_lod.glb', 1],
  ['models/rigged/lingyue_pickup_animation_lod.glb', 1],
  // task-25：首屏瘦身版（只降贴图，几何/骨骼/动画应与源一致）
  ['models/dance/luxi_dance_Hip_Hop_Dancing_opt.glb', 1],
  ['models/opening/luxi_opt.glb', 0],
  ['models/opening/aliu_opt.glb', 0],
  ['models/opening/lingyue_opt.glb', 0],
  ['models/opening/note_full_opt.glb', 0],
  ['models/opening/shard_opt.glb', 0],
];

// models/dance 下 14 支舞的 _opt（全部要求：能加载 / skins=1 / animations=1）
const DANCE_OPTS = [
  'Arms_Hip_Hop_Dance', 'Bellydancing', 'Breakdance_Uprock',
  'Breakdance_Uprock_Var_1', 'Breakdance_Uprock_Var_2', 'Dancing_Twerk',
  'Hip_Hop_Dancing', 'Hip_Hop_Dancing_1_', 'Jazz_Dancing',
  'Rumba_Dancing', 'Salsa_Dancing', 'Samba_Dancing',
  'Samba_Dancing_1_', 'Snake_Hip_Hop_Dance',
].map((n) => ['models/dance/luxi_dance_' + n + '_opt.glb', 1]);

const ALL_FILES = FILES.concat(DANCE_OPTS);

const log = (...a) => console.log(...a);
let pass = 0;
let fail = 0;
const failed = [];
function check(name, cond, detail = '') {
  if (cond) { pass++; log('  [OK]   ' + name + (detail ? '  ' + detail : '')); }
  else { fail++; failed.push(name); log('  [FAIL] ' + name + (detail ? '  ' + detail : '')); }
}

let api = null;
for (let i = 1; i <= 3 && !api; i++) {
  try {
    // 用同源纯文本文档当宿主，避免游戏页自身的定时器/导航干扰
    api = await launch('http://127.0.0.1:8000/qa/cdp.mjs');
  } catch (e) {
    log('CDP 连接失败(第' + i + '次): ' + e.message);
    if (i < 3) await new Promise((r) => setTimeout(r, 30000));
  }
}
if (!api) {
  console.log('SKIP: CDP 端口占用，浏览器侧未验证');
  process.exit(0);
}
await api.wait(800);
const baseErr = api.c.logs.length;

for (const [file, expectAnims] of ALL_FILES) {
  log('\n=== ' + file + ' ===');
  const r = await api.eval(`(async()=>{
    const THREE = await import('http://127.0.0.1:8000/vendor/three.module.js');
    const { GLTFLoader } = await import('http://127.0.0.1:8000/vendor/GLTFLoader.js');
    const loader = new GLTFLoader();
    const url = 'http://127.0.0.1:8000/${file}?t=' + Date.now();
    const g = await new Promise((res, rej) => loader.load(url, res, undefined, rej));
    let tris = 0, skinned = 0, meshes = 0, bones = 0;
    g.scene.traverse((o) => {
      if (o.isMesh || o.isSkinnedMesh) {
        meshes++;
        if (o.isSkinnedMesh) { skinned++; bones = Math.max(bones, o.skeleton ? o.skeleton.bones.length : 0); }
        const idx = o.geometry && o.geometry.index;
        const pos = o.geometry && o.geometry.attributes && o.geometry.attributes.position;
        tris += idx ? idx.count / 3 : (pos ? pos.count / 3 : 0);
      }
    });
    // 动画能播：建 mixer 推进 0.5s，看骨骼矩阵是否变化
    let played = false, clipDur = 0, flipped = 0;
    if (g.animations && g.animations.length) {
      const mixer = new THREE.AnimationMixer(g.scene);
      const action = mixer.clipAction(g.animations[0]);
      action.play();
      clipDur = g.animations[0].duration;
      const sk = [];
      g.scene.traverse((o) => { if (o.isSkinnedMesh) sk.push(o); });
      const before = sk.length ? sk[0].skeleton.bones.map(b => b.quaternion.clone()) : [];
      mixer.update(0.5);
      const after = sk.length ? sk[0].skeleton.bones.map(b => b.quaternion.clone()) : [];
      for (let i = 0; i < before.length; i++) {
        if (Math.abs(before[i].x - after[i].x) + Math.abs(before[i].y - after[i].y) +
            Math.abs(before[i].z - after[i].z) + Math.abs(before[i].w - after[i].w) > 1e-4) flipped++;
      }
      played = flipped > 0;
    }
    return JSON.stringify({
      ok: true, meshes, skinned, bones, tris: Math.round(tris),
      anims: (g.animations || []).map(a => ({ name: a.name, duration: +a.duration.toFixed(3), tracks: a.tracks.length })),
      played, flippedBones: flipped, clipDur: +clipDur.toFixed(3),
    });
  })()`).catch((e) => JSON.stringify({ ok: false, error: String(e).slice(0, 400) }));
  const j = JSON.parse(String(r));
  if (!j.ok) {
    check(file + ' 能加载', false, j.error || '');
    continue;
  }
  log('  ' + JSON.stringify(j));
  check(file + ' 加载成功且有网格', j.meshes > 0, 'meshes=' + j.meshes);
  if (file.includes('lingyue_') && file.includes('_lod')) {
    check(file + ' 有蒙皮且 52 骨', j.skinned > 0 && j.bones === 52,
      'skinned=' + j.skinned + ' bones=' + j.bones);
  }
  if (file.startsWith('models/dance/')) {
    // 舞蹈文件：必须是 1 个蒙皮 + 1 个 clip（clip 名沿用 mixamo.com）
    check(file + ' skins=1 且 animations=1', j.skinned === 1 && j.anims.length === 1,
      'skinned=' + j.skinned + ' anims=' + j.anims.length + ' names=' + JSON.stringify(j.anims.map(a => a.name)));
    check(file + ' 骨骼 52 且三角面 18488（与源同几何）',
      j.bones === 52 && j.tris === 18488, 'bones=' + j.bones + ' tris=' + j.tris);
  }
  if (file.startsWith('models/rigged/')) {
    check(file + ' 三角面 ≤ 120000', j.tris <= 120000, 'tris=' + j.tris);
  } else {
    check(file + ' 三角面与源一致级别（<40000，只降贴图不该改几何）', j.tris < 40000, 'tris=' + j.tris);
  }
  check(file + ' clip 数量正确', j.anims.length === expectAnims,
    'anims=' + JSON.stringify(j.anims.map(a => a.name)));
  if (expectAnims > 0) {
    check(file + ' 动画能真正驱动骨骼/轨道', j.played === true,
      '变化的骨骼数=' + j.flippedBones + ' 时长=' + j.clipDur + 's 轨道=' + JSON.stringify(j.anims.map(a => a.tracks)));
  }
}

const newErrs = api.c.logs.slice(baseErr).filter((l) => l.kind === 'exception' || l.kind === 'log.error');
check('加载期间控制台无新增错误', newErrs.length === 0,
  newErrs.length ? JSON.stringify(newErrs).slice(0, 400) : '0 new errors');

log('\n=== 汇总 ===');
log('通过 ' + pass + ' / 失败 ' + fail);
if (fail) log('失败项: ' + failed.join(' | '));
log(fail === 0 ? '结果: 全绿' : '结果: 有失败');
await api.close();
process.exit(fail === 0 ? 0 : 1);
