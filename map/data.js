// Доступ к map.db: кусочки карты с памятью, дом под точкой, район и микрорайон.
const Database = require('better-sqlite3');
const zlib = require('zlib');
const W = 2 ** 27; const DZ = 14; const DS = W / 2 ** DZ;

const toWorld = (lat, lng) => { const s = Math.sin((lat * Math.PI) / 180); return [((lng + 180) / 360) * W, (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * W]; };
const toGeo = (x, y) => [(Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / W))) * 180) / Math.PI, (x / W) * 360 - 180];
/** Сколько метров в одной единице карты на этой широте. */
const unit = (lat) => (40075016.7 * Math.cos((lat * Math.PI) / 180)) / W;

function inRings(rings, x, y) {
  let c = false;
  for (const p of rings) for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
    if ((p[i + 1] > y) !== (p[j + 1] > y) && x < ((p[j] - p[i]) * (y - p[i + 1])) / (p[j + 1] - p[i + 1]) + p[i]) c = !c;
  }
  return c;
}
function toLine(p, x, y) {
  let m = Infinity;
  for (let i = 0; i + 3 < p.length; i += 2) {
    const dx = p[i + 2] - p[i]; const dy = p[i + 3] - p[i + 1];
    const t = Math.max(0, Math.min(1, ((x - p[i]) * dx + (y - p[i + 1]) * dy) / (dx * dx + dy * dy || 1)));
    m = Math.min(m, Math.hypot(p[i] + dx * t - x, p[i + 1] + dy * t - y));
  }
  return m;
}

function open(file) {
  const db = new Database(file, { readonly: true, fileMustExist: true });
  const one = db.prepare('SELECT data FROM cell WHERE z=? AND x=? AND y=?');
  const near = db.prepare('SELECT id,kind,ru,kk,x0,y0,size,geom FROM area WHERE x0<=@x AND x1>=@x AND y0<=@y AND y1>=@y');
  const mem = new Map(); const geoms = new Map();

  function cell(z, x, y) {
    const k = `${z}/${x}/${y}`; let c = mem.get(k);
    if (c) { mem.delete(k); mem.set(k, c); return c; }
    const r = one.get(z, x, y); c = r ? JSON.parse(zlib.inflateSync(r.data)) : {};
    mem.set(k, c); if (mem.size > 90) mem.delete(mem.keys().next().value);
    return c;
  }

  /** Город, район и микрорайон точки. */
  function areas(lat, lng) {
    const [x, y] = toWorld(lat, lng); const hit = [];
    for (const a of near.all({ x, y })) {
      let g = geoms.get(a.id);
      if (!g) { g = JSON.parse(zlib.inflateSync(a.geom)); geoms.set(a.id, g); if (geoms.size > 600) geoms.delete(geoms.keys().next().value); }
      if (g.g.some((rings) => inRings(rings, x - a.x0, y - a.y0))) hit.push({ kind: a.kind, ru: a.ru, kk: a.kk, size: a.size, rank: g.r });
    }
    const small = (k) => hit.filter((a) => a.kind === k).sort((a, b) => a.size - b.size)[0];
    // Большой город важнее посёлка, который остался внутри его границ.
    const city = hit.filter((a) => a.kind === 'city').sort((a, b) => ({ city: 0, town: 1 }[a.rank] ?? 2) - ({ city: 0, town: 1 }[b.rank] ?? 2) || a.size - b.size)[0];
    return { city: city?.ru ?? '', district: small('district')?.ru ?? '', area: small('micro')?.ru ?? '' };
  }

  /** Дом под меткой; промахнулся не больше чем на 18 м — ближайший дом с номером. */
  function house(lat, lng) {
    const [x, y] = toWorld(lat, lng); const u = unit(lat); const far = 18 / u; let best = null; let bd = far; let under = null;
    const c0 = Math.floor(x / DS); const r0 = Math.floor(y / DS);
    for (const cx of new Set([Math.floor((x - far) / DS), c0, Math.floor((x + far) / DS)])) for (const cy of new Set([Math.floor((y - far) / DS), r0, Math.floor((y + far) / DS)])) {
      const lx = x - cx * DS; const ly = y - cy * DS;
      for (const b of cell(DZ, cx, cy).B ?? []) {
        const p = b[0][0]; let near2 = false;
        for (let i = 0; i < p.length; i += 2) if (Math.abs(p[i] - lx) < 900 && Math.abs(p[i + 1] - ly) < 900) { near2 = true; break; }
        if (!near2) continue;
        const inside = inRings(b[0], lx, ly); const d = inside ? 0 : toLine(p, lx, ly);
        if (inside && !b[5]) { if (!under || (b[2] && !under.b[2])) under = { b, cx, cy }; } else if (b[2] && d < bd) { bd = d; best = { b, cx, cy }; }
      }
    }
    // Стоим на доме без номера, а рядом вплотную дом с номером — всё равно показываем тот, на котором стоим.
    const f = under ?? best;
    if (!f) return null;
    const p = f.b[0][0]; const poly = [];
    for (let i = 0; i < p.length; i += 2) poly.push(toGeo(p[i] + f.cx * DS, p[i + 1] + f.cy * DS).map((v) => Math.round(v * 1e6) / 1e6));
    return { street: f.b[1], house: f.b[2], name: f.b[3], inside: !!under, poly };
  }
  return { cell, areas, house, close: () => db.close() };
}
module.exports = { open, toWorld, toGeo, unit, W, DZ, DS };
