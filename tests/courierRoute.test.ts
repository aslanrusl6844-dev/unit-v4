/** Маршрут курьера: порядок от 2ГИС, дорога по отрезкам, запасной порядок, экономия запросов. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
process.env.DATABASE_URL ||= 'postgresql://stub:stub@127.0.0.1:1/none';
process.env.DGIS_API_KEY = 'K1'; process.env.FREE_MAP = '0';
const load = () => import('../src/services/courierRoute.service');

const start = { lat: 43.0, lng: 76.0 };
// Вдоль одной дороги на север: C дальше всех, A ближе.
const C = { number: 'C', lat: 43.03, lng: 76 }, A = { number: 'A', lat: 43.01, lng: 76 }, B = { number: 'B', lat: 43.02, lng: 76 };
const json = (v: any, ok = true) => ({ ok, status: ok ? 200 : 500, json: async () => v }) as any;
const wkt = (a: number, b: number) => `LINESTRING(${Array.from({ length: 11 }, (_, i) => `76 ${(a + ((b - a) * i) / 10).toFixed(4)} 8000`).join(', ')})`;
function dgis(over: { tsp?: any; road?: any } = {}) {
  const log: string[] = [];
  const f = (async (url: string, init: any) => {
    const u = String(url); log.push(u.replace(/^https:\/\/[^/]+|\?.*$/g, ''));
    const b = init?.body ? JSON.parse(init.body) : null;
    if (u.includes('/create')) return json(over.tsp === null ? {} : { task_id: 't' }, over.tsp !== null);
    if (u.includes('/status')) return json(over.tsp ?? { status: { status: 'Done' }, result: { routes: [{ route: [{ node: { type: 'depot', value: {} } }, ...[1, 2, 0].map((i, k) => ({ node: { type: 'waypoint', value: { waypoint_id: `s${i}` } }, transit_distance_m: 1100 + k, transit_duration_s: 200 }))] }] } });
    if (over.road === null) return json({}, false);
    const p = b.points; return json({ result: [{ total_distance: 3336, total_duration: 600, maneuvers: [{ outcoming_path: { geometry: [{ selection: wkt(p[0].lat, p[p.length - 1].lat) }] } }] }] });
  }) as any;
  return { f, log };
}
const deps = (f: any, iso = '2026-12-24T04:00:00Z') => ({ fetchImpl: f, now: () => new Date(iso), sleep: async () => undefined });

test('порядок и дорога от 2ГИС, линия разрезана по адресам', async () => {
  const { planRoute } = await load(); const { f, log } = dgis();
  const p = await planRoute(start, [C, A, B], deps(f));
  assert.equal(p.source, '2gis'); assert.deepEqual(p.stops.map((s) => s.number), ['A', 'B', 'C']);
  assert.equal(p.distance, 1100 + 1101 + 1102); assert.equal(p.duration, 600);
  const ends = p.stops.map((s) => s.line[s.line.length - 1][0]);
  ends.forEach((lat, i) => assert.ok(Math.abs(lat - p.stops[i].lat) < 0.002, `${lat}`));
  assert.deepEqual(p.stops[1].line[0], p.stops[0].line[p.stops[0].line.length - 1]);
  assert.equal(log.filter((x) => x.includes('/routing/')).length, 1);
});
test('2ГИС молчит — от ближнего к ближнему, прямые линии', async () => {
  const { planRoute } = await load(); const { f } = dgis({ tsp: null, road: null });
  const p = await planRoute(start, [C, A, B], deps(f));
  assert.equal(p.source, 'near'); assert.deepEqual(p.stops.map((s) => s.number), ['A', 'B', 'C']); assert.ok(p.stops.every((s) => s.line.length === 2 && s.distance > 0));
});
test('2ГИС потерял адрес — его ответу не верим', async () => {
  const { planRoute } = await load(); const { f } = dgis({ tsp: { status: { status: 'Partial' }, result: { routes: [{ route: [{ node: { type: 'waypoint', value: { waypoint_id: 's0' } } }] }] } } });
  const p = await planRoute(start, [C, A, B], deps(f));
  assert.equal(p.stops.length, 3); assert.equal(p.distance, 3336); assert.equal(p.duration, 600);
});
test('много адресов — дорога кусками до 10 точек, ничего не потеряно; один дом — одна остановка', async () => {
  const { planRoute } = await load(); const { f, log } = dgis({ tsp: null });
  const many = Array.from({ length: 20 }, (_, i) => ({ number: `N${i}`, lat: 43 + (i + 1) / 100, lng: 76 }));
  const p = await planRoute(start, [...many, { number: 'DUP', lat: many[4].lat, lng: 76 }], deps(f));
  assert.equal(new Set(p.stops.map((s) => s.number)).size, 21); assert.equal(log.filter((x) => x.includes('/routing/')).length, 3);
  const i = p.stops.findIndex((s) => s.number === 'DUP'); assert.equal(p.stops[i - 1].number, 'N4'); assert.equal(p.stops[i].distance, 0);
});
test('повтор с того же места не тратит запросы, частые — ограничены', async () => {
  const { planForCourier, HOUR_LIMIT } = await load(); const { f, log } = dgis();
  await planForCourier('c1', start, [C, A, B], deps(f)); const n = log.length;
  await planForCourier('c1', { lat: 43.0001, lng: 76 }, [B, A, C], deps(f)); assert.equal(log.length, n);
  for (let i = 1; i < HOUR_LIMIT; i += 1) assert.notEqual(await planForCourier('c1', { lat: 43 + i / 100, lng: 77 }, [A], deps(f)), 'limit');
  assert.equal(await planForCourier('c1', { lat: 40, lng: 77 }, [A], deps(f)), 'limit');
});
test('вечером окно времени переносится на завтра', async () => {
  const { planRoute } = await load(); let body: any; const { f } = dgis();
  const g = (async (u: string, i: any) => { if (u.includes('/create')) body = JSON.parse(i.body); return f(u, i); }) as any;
  await planRoute(start, [C, A, B], deps(g, '2026-12-24T17:30:00Z'));
  assert.equal(body.options.date, '2026-12-25'); assert.equal(body.depots[0].time_window.time_window, '10:00-23:59');
});
