/**
 * ============================================================
 * 冒险模式 —— 3DGS 草模点云参考层
 * ============================================================
 * Aholo World 生成的是高斯泼溅（PLY/SPZ），需要专用 splat 渲染器才能完美还原。
 * 这里用轻量近似：把高斯中心点渲染成 THREE.Points（带颜色与不透明度），
 * 足以做「概念草模 / 快速试探」的空间构图对照。
 *
 * 数据由 tools/ply_to_points.py 预转换：
 *   models/blockout/3dgs/scene.points.json  { positions:[], colors:[], count }
 */

import * as THREE from '../vendor/three.module.js';

export async function loadBlockoutPoints(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error('点云加载失败 ' + res.status);
  const data = await res.json();
  const pos = data.positions || [];
  const col = data.colors || [];
  const n = Math.floor(pos.length / 3);
  if (!n) throw new Error('点云为空');

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  if (col.length >= n * 3) {
    geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  }

  const mat = new THREE.PointsMaterial({
    size: 0.045,
    sizeAttenuation: true,
    vertexColors: col.length >= n * 3,
    color: 0xffffff,
    transparent: true,
    opacity: 0.85,
    depthWrite: false,
    blending: THREE.NormalBlending,
  });

  const points = new THREE.Points(geo, mat);
  points.name = 'blockout-points';
  points.frustumCulled = false;

  return {
    object: points,
    count: n,
    setVisible(v) { points.visible = !!v; },
    setOpacity(o) { mat.opacity = o; },
    dispose() {
      geo.dispose();
      mat.dispose();
    },
  };
}
