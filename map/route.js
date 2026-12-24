// Бесплатный маршрут курьера: OSRM считает дороги, порядок адресов подбираем сами (старт задан, конец любой).
/** m[i][j] — секунды от точки i до j; 0 — курьер. Возвращает порядок адресов 1..n-1. */
function order(m) {
  const n = m.length; const d = (a, b) => m[a][b] ?? 1e7;
  const cost = (p) => { let s = 0; let c = 0; for (const x of p) { s += d(c, x); c = x; } return s; };
  const improve = (p) => {
    let best = cost(p);
    for (let again = true, k = 0; again && k < 60; k += 1) {
      again = false;
      // развернуть кусок
      for (let i = 0; i < p.length - 1; i += 1) for (let j = i + 1; j < p.length; j += 1) { const q = [...p.slice(0, i), ...p.slice(i, j + 1).reverse(), ...p.slice(j + 1)]; const c = cost(q); if (c < best - 0.5) { p = q; best = c; again = true; } }
      // переставить 1–3 адреса подряд в другое место
      for (let L = 1; L <= 3; L += 1) for (let i = 0; i + L <= p.length; i += 1) { const part = p.slice(i, i + L); const rest = [...p.slice(0, i), ...p.slice(i + L)]; for (let j = 0; j <= rest.length; j += 1) { if (j === i) continue; const q = [...rest.slice(0, j), ...part, ...rest.slice(j)]; const c = cost(q); if (c < best - 0.5) { p = q; best = c; again = true; break; } } if (again) break; }
    }
    return [best, p];
  };
  // Несколько стартов: первый адрес — каждый из пяти ближайших, дальше от ближнего к ближнему.
  const first = Array.from({ length: n - 1 }, (_, i) => i + 1).sort((a, b) => d(0, a) - d(0, b)).slice(0, 5);
  let top = [Infinity, []];
  for (const f of first) {
    const p = [f]; const left = new Set(Array.from({ length: n - 1 }, (_, i) => i + 1).filter((x) => x !== f)); let c = f;
    while (left.size) { let b = -1; for (const x of left) if (b < 0 || d(c, x) < d(c, b)) b = x; left.delete(b); p.push(b); c = b; }
    const r = improve(p); if (r[0] < top[0]) top = r;
  }
  return top[1];
}

// OSRM считает пустые дороги. Запас подобран по 2ГИС: 24.12 на 12 адресах днём 2ГИС дал 1880 с, OSRM — 1231 с.
const CITY = Number(process.env.MAP_TIME_FACTOR || 1.5);

function planner(osrm) {
  const ask = (m, o) => new Promise((ok, no) => osrm[m](o, (e, r) => (e ? no(e) : ok(r))));
  return async (start, stops) => {
    const pts = [start, ...stops]; const co = pts.map((p) => [p.lng, p.lat]);
    let seq = stops.map((_, i) => i + 1);
    if (seq.length > 1) { const t = await ask('table', { coordinates: co, annotations: ['duration'] }); seq = order(t.durations); }
    const r = await ask('route', { coordinates: [co[0], ...seq.map((i) => co[i])], steps: true, geometries: 'geojson', overview: 'false', continue_straight: false });
    const legs = r.routes[0].legs.map((l, k) => {
      const line = [];
      for (const s of l.steps) for (const [x, y] of s.geometry.coordinates) { const e = line[line.length - 1]; if (!e || e[0] !== y || e[1] !== x) line.push([y, x]); }
      return { i: seq[k] - 1, distance: Math.round(l.distance), duration: Math.round(l.duration * CITY), line };
    });
    return { distance: legs.reduce((s, l) => s + l.distance, 0), duration: legs.reduce((s, l) => s + l.duration, 0), legs };
  };
}
module.exports = { order, planner };
