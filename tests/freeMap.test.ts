/** Бесплатная карта: район по метке, маршрут, тайлы и возврат к 2ГИС, когда служба молчит. */
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
process.env.DATABASE_URL ||= 'postgresql://stub:stub@127.0.0.1:1/none';
delete process.env.DGIS_API_KEY; delete process.env.FREE_MAP; delete process.env.VERCEL;
const map = () => import('../src/services/freeMap.service');
const json = (v: any, ok = true) => ({ ok, status: ok ? 200 : 500, json: async () => v }) as any;
const calls: string[] = [];
const net = (h: (u: string, b: any) => any) => (async (u: string, i: any) => { calls.push(String(u)); return h(String(u), i?.body ? JSON.parse(i.body) : null); }) as any;
const place = { city: 'Алматы', district: 'Ауэзовский район', area: 'микрорайон Аксай-4', house: { street: 'мкр. Аксай-4', house: '25', name: '', inside: true, poly: [] } };
const order = { city: 'Алматы', street: 'мкр. Аксай-4', house: '25' };
beforeEach(async () => { calls.length = 0; delete process.env.DGIS_API_KEY; delete process.env.FREE_MAP; (await map()).resetFreeMap(); });

test('метка есть — район берём с нашей карты, 2ГИС не трогаем', async () => {
  process.env.DGIS_API_KEY = 'K';
  const { findOrderGeo } = await import('../src/services/courierAreas.service');
  assert.deepEqual(await findOrderGeo({ ...order, lat: 43.2293, lng: 76.8357 }, net(() => json(place))), { district: 'Ауэзовский район', area: 'Аксай-4', lat: 43.2293, lng: 76.8357 });
  assert.equal(calls.length, 1); assert.match(calls[0], /4100\/house/);
});
test('без ключа 2ГИС: метки нет — «не найден», служба молчит — попробуем позже', async () => {
  const { findOrderGeo } = await import('../src/services/courierAreas.service');
  assert.equal(await findOrderGeo(order, net(() => json(place))), 'none');
  assert.equal(await findOrderGeo({ ...order, lat: 43.2, lng: 76.8 }, net(() => { throw new Error('нет'); })), null);
});
test('посёлок без района города — показываем посёлок', async () => {
  const { findOrderGeo } = await import('../src/services/courierAreas.service');
  assert.equal((await findOrderGeo({ ...order, lat: 43.2, lng: 76.7 }, net(() => json({ city: 'Иргели', district: '', area: '', house: null }))) as any).district, 'Иргели');
});
test('маршрут считает наша карта; два заказа в один дом — одна остановка', async () => {
  const { planRoute } = await import('../src/services/courierRoute.service');
  const S = [{ number: 'A', lat: 43.21, lng: 76.8 }, { number: 'B', lat: 43.22, lng: 76.8 }, { number: 'A2', lat: 43.21001, lng: 76.8 }];
  const f = net((_u, b) => { assert.equal(b.stops.length, 2); return json({ legs: [{ i: 1, distance: 900, duration: 120, line: [[43.2, 76.8], [43.22, 76.8]] }, { i: 0, distance: 300, duration: 60, line: [[43.22, 76.8], [43.21, 76.8]] }] }); });
  const p = await planRoute({ lat: 43.2, lng: 76.8 }, S, { fetchImpl: f });
  assert.deepEqual(p.stops.map((s) => s.number), ['B', 'A', 'A2']); assert.equal(p.distance, 1200); assert.equal(p.duration, 180); assert.equal(p.source, '2gis'); assert.equal(p.stops[2].distance, 0);
});
test('служба потеряла адрес — ответу не верим, порядок от ближнего', async () => {
  const { planRoute } = await import('../src/services/courierRoute.service');
  const p = await planRoute({ lat: 43.2, lng: 76.8 }, [{ number: 'B', lat: 43.22, lng: 76.8 }, { number: 'A', lat: 43.21, lng: 76.8 }], { fetchImpl: net(() => json({ legs: [{ i: 0, distance: 1, duration: 1, line: [] }] })) });
  assert.equal(p.source, 'near'); assert.deepEqual(p.stops.map((s) => s.number), ['A', 'B']);
});
test('FREE_MAP=0 — бесплатная карта выключена целиком', async () => {
  process.env.FREE_MAP = '0'; const m = await map(); const f = net(() => json({ ok: true, routes: true }));
  assert.equal(await m.freeMapReady(f), false); assert.equal(await m.freePlace(43, 76, f), null); assert.equal(await m.freeTile('d', '15', '1', '1', f), null); assert.equal(calls.length, 0);
});
test('порядок адресов: перебор на 6 точках совпадает с подбором', async () => {
  const { order } = require('../map/route.js'); let bad = 0;
  for (let s = 1; s <= 25; s += 1) {
    let r = s * 7919; const rnd = () => (r = (r * 1103515245 + 12345) % 2147483648) / 2147483648;
    const P = Array.from({ length: 7 }, () => [rnd() * 100, rnd() * 100]); const m = P.map((a) => P.map((b) => Math.hypot(a[0] - b[0], a[1] - b[1]) * 10));
    const cost = (p: number[]) => p.reduce((q, x, i) => q + m[i ? p[i - 1] : 0][x], 0); let best = Infinity;
    const go = (p: number[], left: number[]) => { if (!left.length) best = Math.min(best, cost(p)); left.forEach((x) => go([...p, x], left.filter((y) => y !== x))); }; go([], [1, 2, 3, 4, 5, 6]);
    if (cost(order(m)) > best * 1.03) bad += 1;
  }
  assert.ok(bad <= 1, `хуже лучшего в ${bad} случаях из 25`);
});
test('дом под меткой → адрес приложения; без номера или улицы — null', async () => {
  const { freeGeoPlace } = await map(); const at = { lat: 43.2, lon: 76.8 };
  assert.deepEqual(freeGeoPlace({ ...place, area: 'Аксай-4' } as any, at), { title: 'мкр. Аксай-4, 25', subtitle: 'Алматы, Ауэзовский район', city: 'Алматы', street: 'мкр. Аксай-4', house: '25', district: 'Ауэзовский район', complex: '', postcode: '', lat: 43.2, lon: 76.8 });
  assert.equal(freeGeoPlace({ ...place, house: { ...place.house, house: '' } } as any, at), null); assert.equal(freeGeoPlace({ ...place, house: null } as any, at), null);
  assert.equal(freeGeoPlace({ ...place, area: 'Шугыла', house: { ...place.house, street: '' } } as any, at)?.street, 'мкр. Шугыла');
});
