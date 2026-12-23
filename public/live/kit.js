// Общие кирпичики 3D-заготовок: материалы, ткани, подушки, рисованные текстуры.
import * as T from 'three';
import { RoundedBoxGeometry as RB } from './lib/RoundedBoxGeometry.js';
import { mergeVertices } from './lib/BufferGeometryUtils.js';
export { T, RB };
let seed = 7;
export const reseed = (n) => { seed = n; };
export const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
export const clp = (v, a, b) => Math.max(a, Math.min(b, v));
export const V = (...a) => new T.Vector2(...a);
export const V3 = (...a) => new T.Vector3(...a);
export function tex(w, h, f, rep, data) {
  const c = document.createElement('canvas'); c.width = w; c.height = h; f(c.getContext('2d'), w, h);
  const t = new T.CanvasTexture(c); t.colorSpace = data ? T.NoColorSpace : T.SRGBColorSpace; t.anisotropy = 8;
  if (rep) { t.wrapS = t.wrapT = T.RepeatWrapping; t.repeat.set(...rep); }
  return t;
}
export const std = (color, roughness = 0.5, o = {}) => new T.MeshStandardMaterial({ color, roughness, ...o });
export const phys = (color, roughness = 0.5, o = {}) => new T.MeshPhysicalMaterial({ color, roughness, ...o });
/** Сгладить рваную геометрию. */
export const smooth = (g) => { g.deleteAttribute('uv'); g.deleteAttribute('normal'); const q = mergeVertices(g, 1e-5); q.computeVertexNormals(); return q; };
const cache = new Map();
/** Материал с памятью: одинаковые параметры — один объект. */
export const mm = (c, r = 0.5, o) => { const k = c + r + (o ? JSON.stringify(o) : ''); if (!cache.has(k)) cache.set(k, std(c, r, o)); return cache.get(k); };
export const mesh = (g, m, x = 0, y = 0, z = 0) => { const q = new T.Mesh(g, m); q.position.set(x, y, z); q.castShadow = q.receiveShadow = true; return q; };
export const box = (p, w, h, d, m, x, y, z, r = 0.004, seg = 2) => { const q = mesh(new RB(w, h, d, seg, Math.min(r, w / 2.01, h / 2.01, d / 2.01)), m, x, y, z); p.add(q); return q; };
export const cyl = (p, r1, r2, h, m, x, y, z, n = 32) => { const q = mesh(new T.CylinderGeometry(r1, r2, h, n), m, x, y, z); p.add(q); return q; };
export const lathe = (pts, m, n = 32) => mesh(new T.LatheGeometry(pts.map((a) => V(...a)), n), m);
export function rod(p, a, b, r1, r2, m, n = 14) { const A = V3(...a), B = V3(...b), d = B.clone().sub(A), q = mesh(new T.CylinderGeometry(r2, r1, d.length(), n), m); q.position.copy(A.add(B).multiplyScalar(0.5)); q.quaternion.setFromUnitVectors(V3(0, 1, 0), d.normalize()); p.add(q); return q; }

/** Подушка: скруглённый объём с выпуклостью. puff — насколько вздута верхняя и нижняя сторона, м. */
export function cushion(w, h, d, r, puff, m, side = 0) {
  r = Math.min(r, w / 2.02, h / 2.02, d / 2.02);
  let g = new T.BoxGeometry(w, h, d, 22, 10, 22); g.deleteAttribute('normal');
  const p = g.attributes.position, uv = g.attributes.uv, n = V3(), q = V3();
  for (let i = 0; i < p.count; i++) {
    q.fromBufferAttribute(p, i); const u = 2 * q.x / w, v = 2 * q.z / d, s = 2 * q.y / h;
    n.set(clp(q.x, -w / 2 + r, w / 2 - r), clp(q.y, -h / 2 + r, h / 2 - r), clp(q.z, -d / 2 + r, d / 2 - r));
    const o = q.clone().sub(n), l = o.length(); if (l > 1e-6) q.copy(n).add(o.multiplyScalar(r / l));
    const c = (1 - u * u) * (1 - v * v); q.y += Math.sign(s) * puff * Math.max(0, c) * Math.abs(s);
    if (side) { q.z += Math.sign(v) * side * (1 - u * u) * (1 - s * s) * Math.abs(v); q.x += Math.sign(u) * side * (1 - v * v) * (1 - s * s) * Math.abs(u); }
    p.setXYZ(i, q.x, q.y, q.z);
    uv.setXY(i, (q.x + q.z * 0.35 + q.y * 0.5) * 2.2, (q.z + q.y) * 2.2);
  }
  const keep = uv.clone(); g.deleteAttribute('uv'); const g2 = mergeVertices(g, 1e-5); g2.computeVertexNormals();
  const p2 = g2.attributes.position, uv2 = new Float32Array(p2.count * 2); void keep;
  for (let i = 0; i < p2.count; i++) { uv2[i * 2] = (p2.getX(i) + p2.getZ(i) * 0.35) * 2.2; uv2[i * 2 + 1] = (p2.getY(i) + p2.getZ(i)) * 2.2; }
  g2.setAttribute('uv', new T.BufferAttribute(uv2, 2));
  return mesh(g2, m);
}
/** Кант по контуру подушки. */
export function piping(w, d, r, y, m, t = 0.004) {
  const pts = [], c = [[w / 2 - r, d / 2 - r, 0], [-w / 2 + r, d / 2 - r, 1], [-w / 2 + r, -d / 2 + r, 2], [w / 2 - r, -d / 2 + r, 3]];
  for (const [x, z, q] of c) for (let i = 0; i <= 6; i++) { const a = (q + i / 6) * Math.PI / 2; pts.push(V3(x + Math.cos(a) * r, y, z + Math.sin(a) * r)); }
  return mesh(new T.TubeGeometry(new T.CatmullRomCurve3(pts, true, 'catmullrom', 0.1), 120, t, 6, true), m);
}
let weaveT, leatherT, woodT;
const weave = () => weaveT ||= tex(256, 256, (g, w) => { g.fillStyle = '#808080'; g.fillRect(0, 0, w, w); for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) { const v = ((x + y) % 2 ? 165 : 85) + rnd() * 50 | 0; g.fillStyle = `rgb(${v},${v},${v})`; g.fillRect(x * 4, y * 4, 3.6, 3.6); } }, [7, 7], true);
const grain = () => leatherT ||= tex(256, 256, (g, w) => { g.fillStyle = '#909090'; g.fillRect(0, 0, w, w); for (let i = 0; i < 2600; i++) { const v = 90 + rnd() * 110 | 0; g.fillStyle = `rgba(${v},${v},${v},.5)`; g.beginPath(); g.ellipse(rnd() * w, rnd() * w, 2 + rnd() * 4, 1.5 + rnd() * 3, rnd() * 3, 0, 7); g.fill(); } }, [5, 5], true);
// Цвет чуть темнее заданного: свет комнаты осветляет ткань, на экране выходит ровно выбранный.
export const cloth = (raw, kind = 'fabric') => clothOf('#' + new T.Color(raw).multiplyScalar(0.86).getHexString(), kind);
const clothOf = (color, kind) => kind === 'leather' ? phys(color, 0.42, { bumpMap: grain(), bumpScale: 0.6, clearcoat: 0.18, clearcoatRoughness: 0.5 })
  : kind === 'velvet' ? phys(color, 0.75, { sheen: 0.55, sheenRoughness: 0.4, sheenColor: new T.Color(color).lerp(new T.Color('#fff'), 0.3) })
    : phys(color, 0.95, { bumpMap: weave(), bumpScale: 1.4, sheen: 0.2, sheenRoughness: 0.8, sheenColor: new T.Color(color) });
const grainWood = () => woodT ||= tex(512, 512, (g, w) => { g.fillStyle = '#d2d2d2'; g.fillRect(0, 0, w, w); for (let i = 0; i < 240; i++) { const y = rnd() * w, v = 120 + rnd() * 120 | 0; g.strokeStyle = `rgba(${v},${v},${v},${0.12 + rnd() * 0.3})`; g.lineWidth = 0.6 + rnd() * 3; g.beginPath(); g.moveTo(0, y); g.bezierCurveTo(w * 0.3, y + rnd() * 22 - 11, w * 0.65, y + rnd() * 22 - 11, w, y); g.stroke(); } });
/** Дерево нужного оттенка. */
export const wood = (color, r = 0.42) => { const t = grainWood().clone(); t.wrapS = t.wrapT = T.RepeatWrapping; t.needsUpdate = true; return phys(color, r, { map: t, clearcoat: 0.12, clearcoatRoughness: 0.4 }); };
let brushT; export const brushed = () => brushT ||= tex(256, 512, (g, w, h) => { g.fillStyle = '#999'; g.fillRect(0, 0, w, h); for (let i = 0; i < 2600; i++) { const v = 110 + rnd() * 90 | 0; g.fillStyle = `rgba(${v},${v},${v},.25)`; g.fillRect(rnd() * w, rnd() * h - 60, 1, 60 + rnd() * 160); } }, [2, 1], true);
/** Корпус техники: сталь или эмаль. */
export const shell = (color, metal) => metal ? phys(color, 0.6, { metalness: 1, roughnessMap: brushed(), envMapIntensity: 1.35 }) : phys(color, 0.28, { clearcoat: 0.5, clearcoatRoughness: 0.15 });
export const M = {
  chrome: std('#d5d8da', 0.22, { metalness: 1 }), dark: std('#17181a', 0.5), black: phys('#0c0d0f', 0.16, { clearcoat: 0.6, clearcoatRoughness: 0.1 }), iron: std('#1d1e20', 0.62, { metalness: 0.4 }),
  glass: phys('#cfe6e6', 0.06, { transparent: true, opacity: 0.3, depthWrite: false }), smoke: phys('#0b0c0e', 0.05, { transparent: true, opacity: 0.62, depthWrite: false }), white: std('#eef1f3', 0.42),
};
/** Табло: рисуется на холсте, draw(g) вызывать при изменении. */
export function display(w, h, pw, ph) { const c = document.createElement('canvas'); c.width = pw; c.height = ph; const g = c.getContext('2d'), t = new T.CanvasTexture(c); t.colorSpace = T.SRGBColorSpace; const m = new T.Mesh(new T.PlaneGeometry(w, h), new T.MeshBasicMaterial({ map: t, toneMapped: false })); return { m, draw(f) { g.fillStyle = '#08090b'; g.fillRect(0, 0, pw, ph); f(g, pw, ph); t.needsUpdate = true; } }; }
export const FONT = 'Inter,Roboto,sans-serif';
