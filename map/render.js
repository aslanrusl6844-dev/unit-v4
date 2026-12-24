// Рисует карту в стиле приложения, день и ночь. Сразу блок 4×4 тайла: подписи не режутся на стыках.
const path = require('path');
const { createCanvas, GlobalFonts } = require('@napi-rs/canvas');
const { W } = require('./data');
const FONTS = process.env.MAP_FONTS || path.join(__dirname, '..', 'src', 'assets', 'fonts');
for (const [f, n] of [['manrope-cyrillic-700-normal.woff', 'MR'], ['manrope-latin-700-normal.woff', 'ML'], ['DejaVuSans-Bold.ttf', 'DV']]) GlobalFonts.registerFromPath(path.join(FONTS, f), n);
const FONT = 'ML, MR, DV';
const SIZE = 512; const BLOCK = 4;

const SKIN = {
  d: { bg: '#eeebe4', land: '#ebe7de', gr: '#cfe3bd', pi: '#bcdcb0', wa: '#a9d3ea', sc: '#f3e6c8', pk: '#e3e2e4', ind: '#e6e2dd', b: '#d9d2c8', b2: '#e2ddd5', bl: '#b9b0a4', cs: '#d3ccc0', road: '#ffffff', main: '#ffe39a', mainc: '#e2bd62', foot: '#d2c1aa', rail: '#a7a29b', t: '#4c4740', h: '#ffffff', wt: '#3f7fa6', at: '#7a7268' },
  n: { bg: '#23252b', land: '#26282f', gr: '#2b3b2d', pi: '#31472f', wa: '#24465a', sc: '#3a3528', pk: '#2c2e34', ind: '#2a2b31', b: '#3a3d45', b2: '#31333a', bl: '#4d515b', cs: '#1a1b1f', road: '#474b55', main: '#7a6a3a', mainc: '#2a2618', foot: '#4b463f', rail: '#5b5e67', t: '#dcdce1', h: '#23252b', wt: '#8fc1de', at: '#a9abb5' },
};
// Ширина дороги в метрах.
const WID = { motorway: 20, trunk: 19, primary: 17, secondary: 13.5, tertiary: 10.5, unclassified: 7.5, residential: 7.5, living_street: 6, pedestrian: 5, road: 6, service: 4, track: 2.6, cycleway: 1.8, footway: 1.6, path: 1.4, steps: 1.6 };
const ORD = ['path', 'footway', 'steps', 'cycleway', 'track', 'service', 'pedestrian', 'living_street', 'road', 'residential', 'unclassified', 'tertiary', 'secondary', 'primary', 'trunk', 'motorway'];
const isMain = (c) => ORD.indexOf(c) >= 11;
const thin = (c) => ORD.indexOf(c) <= 4;
const minPx = (c, z) => (isMain(c) ? [1.2, 1.6, 2, 2.6, 3.4][Math.max(0, Math.min(4, z - 9))] * (c === 'tertiary' ? 0.55 : c === 'secondary' ? 0.75 : 1) : z >= 15 ? 1.6 : 0.9);

function block(map, z, bx, by, style) {
  const S = SKIN[style]; const px = SIZE * BLOCK; const cv = createCanvas(px, px); const g = cv.getContext('2d');
  const world = W / 2 ** z; const k = SIZE / world; const wx = bx * BLOCK * world; const wy = by * BLOCK * world; const span = world * BLOCK;
  const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (wy + span / 2)) / W))) * 180) / Math.PI;
  const m = k / ((40075016.7 * Math.cos((lat * Math.PI) / 180)) / W); // пикселей в метре
  const dz = z >= 14 ? 14 : 9; const ds = W / 2 ** dz; const pad = 40 / k;
  const cells = [];
  for (let cx = Math.floor((wx - pad) / ds); cx <= Math.floor((wx + span + pad) / ds); cx += 1) for (let cy = Math.floor((wy - pad) / ds); cy <= Math.floor((wy + span + pad) / ds); cy += 1) {
    if (cx < 0 || cy < 0 || cx >= 2 ** dz || cy >= 2 ** dz) continue;
    cells.push({ d: map.cell(dz, cx, cy), ox: (cx * ds - wx) * k, oy: (cy * ds - wy) * k });
  }
  g.fillStyle = S.bg; g.fillRect(0, 0, px, px); g.lineJoin = 'round'; g.lineCap = 'round';
  const seen = (p, c) => { let a = 1e9; let b = 1e9; let e = -1e9; let f = -1e9; for (let i = 0; i < p.length; i += 2) { const x = p[i] * k + c.ox; const y = p[i + 1] * k + c.oy; if (x < a) a = x; if (x > e) e = x; if (y < b) b = y; if (y > f) f = y; } return e > -40 && f > -40 && a < px + 40 && b < px + 40 ? [a, b, e, f] : null; };
  const trace = (p, c, close) => { g.moveTo(p[0] * k + c.ox, p[1] * k + c.oy); for (let i = 2; i < p.length; i += 2) g.lineTo(p[i] * k + c.ox, p[i + 1] * k + c.oy); if (close) g.closePath(); };
  const area = (c, rings, fill) => { if (!seen(rings[0], c)) return; g.beginPath(); for (const r of rings) trace(r, c, true); g.fillStyle = fill; g.fill('evenodd'); };

  for (const c of cells) for (const f of c.d.K ?? []) if (f[1] === 3) area(c, f[0], S.land);
  for (const c of cells) for (const f of c.d.K ?? []) if (f[1] !== 3) area(c, f[0], [S.sc, S.pk, S.ind][f[1]]);
  for (const c of cells) for (const f of c.d.G ?? []) if (!f[1]) area(c, f[0], S.gr);
  for (const c of cells) for (const f of c.d.G ?? []) if (f[1]) area(c, f[0], S.pi);
  for (const c of cells) for (const f of c.d.W ?? []) area(c, f[0], S.wa);
  g.strokeStyle = S.wa;
  for (const c of cells) for (const f of c.d.L ?? []) { if (!seen(f[0], c)) continue; g.lineWidth = Math.max(1.4, f[1] * m); g.beginPath(); trace(f[0], c); g.stroke(); }

  const roads = [];
  for (const c of cells) for (const f of c.d.R ?? []) { if (thin(f[1]) && z < 16) continue; if (f[1] === 'service' && z < 15) continue; const bb = seen(f[0], c); if (bb) roads.push({ c, p: f[0], cls: f[1], name: f[2], o: ORD.indexOf(f[1]) }); }
  roads.sort((a, b) => a.o - b.o);
  const wid = (r) => Math.max(minPx(r.cls, z), WID[r.cls] * m);
  for (const r of roads) if (!thin(r.cls) && wid(r) > 2.4) { g.strokeStyle = isMain(r.cls) && r.cls !== 'tertiary' ? S.mainc : S.cs; g.lineWidth = wid(r) + 2.4; g.beginPath(); trace(r.p, r.c); g.stroke(); }
  for (const c of cells) for (const f of c.d.T ?? []) { if (!seen(f[0], c)) continue; g.strokeStyle = S.rail; g.lineWidth = z >= 14 ? 2.4 : 1.2; g.beginPath(); trace(f[0], c); g.stroke(); }
  for (const r of roads) {
    const w = wid(r); g.strokeStyle = thin(r.cls) ? S.foot : isMain(r.cls) && r.cls !== 'tertiary' ? S.main : z < 14 ? S.cs : S.road;
    g.lineWidth = w; if (thin(r.cls)) g.setLineDash([Math.max(3, 3 * m), Math.max(4, 3 * m)]); g.beginPath(); trace(r.p, r.c); g.stroke(); if (thin(r.cls)) g.setLineDash([]);
  }
  const nums = [];
  if (z >= 14) for (const c of cells) for (const f of c.d.B ?? []) {
    const bb = seen(f[0][0], c); if (!bb) continue; const small = (bb[2] - bb[0]) * (bb[3] - bb[1]); if (small < 6) continue;
    g.beginPath(); for (const r of f[0]) trace(r, c, true); g.fillStyle = f[5] ? S.b2 : S.b; g.fill('evenodd');
    if (z >= 16) { g.strokeStyle = S.bl; g.lineWidth = 1; g.stroke(); }
    if (f[2] && z >= 16 && bb[2] - bb[0] > 16 && bb[3] - bb[1] > 14) nums.push([c, f, bb]);
  }

  g.textAlign = 'center'; g.textBaseline = 'middle';
  const put = (s, x, y, size, col, halo = S.h) => { g.font = `${size}px ${FONT}`; g.lineWidth = size / 3.4; g.strokeStyle = halo; g.strokeText(s, x, y); g.fillStyle = col; g.fillText(s, x, y); };
  const boxes = []; const free = (b) => b[0] > 3 && b[1] > 3 && b[2] < px - 3 && b[3] < px - 3 && !boxes.some((q) => b[0] < q[2] && b[2] > q[0] && b[1] < q[3] && b[3] > q[1]);
  // Города и микрорайоны
  const PL = z >= 14 ? { city: 0, town: 30, village: 28, suburb: z < 17 ? 25 : 0, quarter: z < 17 && z > 14 ? 23 : 0, neighbourhood: z < 17 && z > 14 ? 22 : 0, hamlet: 22 } : { city: 34, town: z >= 9 ? 26 : 0, village: z >= 11 ? 21 : 0 };
  const places = []; for (const c of cells) for (const f of c.d.P ?? []) if (PL[f[2]]) places.push([f, c]);
  places.sort((a, b) => PL[b[0][2]] - PL[a[0][2]]);
  for (const [f, c] of places) { const x = f[0] * k + c.ox; const y = f[1] * k + c.oy; const s = PL[f[2]]; g.font = `${s}px ${FONT}`; const w = g.measureText(f[3]).width / 2 + 8; const b = [x - w, y - s * 0.7, x + w, y + s * 0.7]; if (free(b)) { boxes.push(b); put(f[3], x, y, s, S.at); } }
  // Улицы: вдоль самого длинного прямого отрезка, одно имя не чаще чем через 520 px
  if (z >= 13) {
    const named = [];
    for (const r of roads) {
      if (!r.name || thin(r.cls) || (z < 15 && !isMain(r.cls)) || (z < 14 && r.o < 12)) continue;
      let L = 0; let at = null;
      for (let i = 0; i + 3 < r.p.length; i += 2) { const x0 = r.p[i] * k + r.c.ox; const y0 = r.p[i + 1] * k + r.c.oy; const x1 = r.p[i + 2] * k + r.c.ox; const y1 = r.p[i + 3] * k + r.c.oy; const l = Math.hypot(x1 - x0, y1 - y0); if (l > L) { L = l; at = [(x0 + x1) / 2, (y0 + y1) / 2, Math.atan2(y1 - y0, x1 - x0)]; } }
      if (at) named.push({ r, L, at });
    }
    named.sort((a, b) => b.r.o - a.r.o || b.L - a.L); const used = [];
    for (const { r, L, at } of named) {
      const s = isMain(r.cls) ? (z >= 16 ? 25 : 21) : z >= 17 ? 23 : 20; g.font = `${s}px ${FONT}`; const w = g.measureText(r.name).width;
      if (L < w * 0.8 || used.some((u) => u[2] === r.name && Math.hypot(u[0] - at[0], u[1] - at[1]) < 520)) continue;
      let a = at[2]; if (a > Math.PI / 2) a -= Math.PI; if (a < -Math.PI / 2) a += Math.PI;
      const hx = (Math.abs(Math.cos(a)) * w) / 2 + s * 0.6; const hy = (Math.abs(Math.sin(a)) * w) / 2 + s * 0.6; const b = [at[0] - hx, at[1] - hy, at[0] + hx, at[1] + hy];
      if (!free(b)) continue; boxes.push(b); used.push([at[0], at[1], r.name]); g.save(); g.translate(at[0], at[1]); g.rotate(a); put(r.name, 0, 0, s, S.t); g.restore();
    }
  }
  for (const [c, f, bb] of nums) {
    const p = f[0][0]; let x = 0; let y = 0; let a = 0;
    for (let i = 0; i + 3 < p.length; i += 2) { const q = p[i] * p[i + 3] - p[i + 2] * p[i + 1]; a += q; x += (p[i] + p[i + 2]) * q; y += (p[i + 1] + p[i + 3]) * q; }
    if (Math.abs(a) < 1) continue; x = (x / (3 * a)) * k + c.ox; y = (y / (3 * a)) * k + c.oy;
    const s = z >= 18 ? 27 : z === 17 ? 23 : 18; g.font = `${s}px ${FONT}`; const w = g.measureText(f[2]).width;
    if (w > (bb[2] - bb[0]) * 1.25 || s > (bb[3] - bb[1]) * 1.3) continue;
    put(f[2], x, y, s, S.t, f[5] ? S.b2 : S.b);
  }
  return cv;
}
module.exports = { block, SIZE, BLOCK };
