// Сервер карты. Слушает только этот компьютер: наружу его показывает основной сервер My Market (/map/…).
const http = require('http'); const fs = require('fs'); const path = require('path');
const { createCanvas } = require('@napi-rs/canvas');
const { open } = require('./data'); const { block, SIZE, BLOCK } = require('./render'); const { planner } = require('./route');

const DB = process.env.MAP_DB || '/opt/mymarket/map/data/map.db'; const ROADS = process.env.MAP_OSRM || '/opt/mymarket/map/data/kz.osrm';
const CACHE = process.env.MAP_CACHE || '/opt/mymarket/map/cache'; const PORT = Number(process.env.MAP_PORT || 4100);
const LIMIT = Number(process.env.MAP_CACHE_MB || 2500) * 1048576;
const map = open(DB); const ver = `${Math.floor(fs.statSync(DB).mtimeMs / 1000)}-1`; const root = path.join(CACHE, ver);
fs.mkdirSync(root, { recursive: true });
for (const d of fs.readdirSync(CACHE)) if (d !== ver) fs.rmSync(path.join(CACHE, d), { recursive: true, force: true });
let plan = null;
try { const OSRM = require('@project-osrm/osrm'); plan = planner(new (OSRM.default || OSRM)({ path: ROADS, algorithm: 'MLD', max_table_size: 120, max_locations_viaroute: 120 })); } catch (e) { console.error('маршруты не загрузились:', e.message); }

let used = 0; (function size(d) { for (const f of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, f.name); if (f.isDirectory()) size(p); else used += fs.statSync(p).size; } })(root);
// Казахстан с запасом — вне его рисовать нечего.
const inKz = (z, x, y) => { const n = 2 ** z; const lon = (v) => (v / n) * 360 - 180; const lat = (v) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * v) / n))) * 180) / Math.PI; return lon(x + 1) > 46 && lon(x) < 88 && lat(y) > 40 && lat(y + 1) < 56; };

function tile(style, z, x, y) {
  const file = path.join(root, style, String(z), String(x), `${y}.webp`);
  try { return fs.readFileSync(file); } catch { /* ещё не рисовали */ }
  const bx = Math.floor(x / BLOCK); const by = Math.floor(y / BLOCK); const big = block(map, z, bx, by, style); let out = null;
  if (used > LIMIT) { fs.rmSync(root, { recursive: true, force: true }); used = 0; }
  const cv = createCanvas(SIZE, SIZE); const g = cv.getContext('2d');
  for (let i = 0; i < BLOCK; i += 1) {
    const dir = path.join(root, style, String(z), String(bx * BLOCK + i)); fs.mkdirSync(dir, { recursive: true });
    for (let j = 0; j < BLOCK; j += 1) {
      g.drawImage(big, i * SIZE, j * SIZE, SIZE, SIZE, 0, 0, SIZE, SIZE); const b = cv.toBuffer('image/webp', 84); const yy = by * BLOCK + j;
      fs.writeFileSync(path.join(dir, `${yy}.webp`), b); used += b.length; if (bx * BLOCK + i === x && yy === y) out = b;
    }
  }
  return out;
}
const num = (v, a, b) => { const n = Number(v); return Number.isFinite(n) && n >= a && n <= b ? n : null; };
const json = (res, code, o) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(o)); };

http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  try {
    const m = /^\/t\/(d|n)\/(\d{1,2})\/(\d{1,7})\/(\d{1,7})(?:\.webp)?$/.exec(u.pathname);
    if (m) {
      const [z, x, y] = [Number(m[2]), Number(m[3]), Number(m[4])];
      if (z < 6 || z > 19 || x >= 2 ** z || y >= 2 ** z || !inKz(z, x, y)) { res.writeHead(404); return res.end(); }
      const b = tile(m[1], z, x, y); res.writeHead(200, { 'Content-Type': 'image/webp', 'Content-Length': b.length, 'Cache-Control': 'public, max-age=1209600' }); return res.end(b);
    }
    if (u.pathname === '/house') {
      const lat = num(u.searchParams.get('lat'), 40, 56); const lng = num(u.searchParams.get('lng'), 46, 88);
      if (lat == null || lng == null) return json(res, 400, { error: 'lat, lng' });
      return json(res, 200, { ...map.areas(lat, lng), house: map.house(lat, lng) });
    }
    if (u.pathname === '/route' && req.method === 'POST') {
      let body = ''; req.on('data', (c) => { body += c; if (body.length > 40000) req.destroy(); });
      req.on('end', async () => {
        try {
          const { start, stops } = JSON.parse(body); const ok = (p) => p && num(p.lat, 40, 56) != null && num(p.lng, 46, 88) != null;
          if (!plan) return json(res, 503, { error: 'нет дорог' });
          if (!ok(start) || !Array.isArray(stops) || !stops.length || stops.length > 100 || !stops.every(ok)) return json(res, 400, { error: 'точки' });
          return json(res, 200, await plan(start, stops));
        } catch (e) { return json(res, 500, { error: String(e.message).slice(0, 120) }); }
      });
      return undefined;
    }
    if (u.pathname === '/health') return json(res, 200, { ok: true, routes: !!plan, ver, cacheMb: Math.round(used / 1048576), ramMb: Math.round(process.memoryUsage().rss / 1048576) });
    res.writeHead(404); return res.end();
  } catch (e) { console.error(e); if (!res.headersSent) res.writeHead(500); return res.end(); }
}).listen(PORT, '127.0.0.1', () => console.log('карта', PORT, ver, plan ? 'с маршрутами' : 'без маршрутов'));
