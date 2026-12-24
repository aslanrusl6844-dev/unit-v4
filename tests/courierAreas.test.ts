/** Районы заказов по 2ГИС: разбор ответа, проверка адреса, круги, порядок доставки, доступ к адресам только курьеру. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash, randomBytes } from 'node:crypto';

const APP_KEY = randomBytes(8).toString('hex');
process.env.FREE_MAP = '0'; process.env.DATABASE_URL = 'postgresql://stub:stub@127.0.0.1:1/none';
process.env.SHOP_APP_KEY = APP_KEY;
process.env.ADMIN_USER = 'admin-test';
process.env.ADMIN_PASSWORD = randomBytes(12).toString('hex');
process.env.DGIS_API_KEY = 'K1';

type Row = Record<string, any>;
const COURIER = '77005556677';
const TOKEN = randomBytes(32).toString('base64url');
const OTHER = randomBytes(32).toString('base64url');
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const mk = (n: number, x: Row): Row => ({
  id: `o${n}`, number: `MM-261223-000${n}`, status: 'picked', archived: false, city: 'Алматы', street: 'Абая', house: String(n), apartment: '5', entrance: '2',
  floor: null, intercom: null, lat: null, lng: null, geoLat: null, geoLng: null, geoStatus: null, district: null, area: null, items: '[{"sku":"1","name":"Духи","quantity":1}]',
  customerName: 'Тест', phone: '77001112233', pickupCode: null, courierId: 'c1', waybillDownloaded: false, createdAt: new Date(), ...x,
});
let orders: Row[] = [];
const areas = new Map<string, Row>();
const stub: Row = {
  courier: { findUnique: async (a: Row) => (a.where.phone === COURIER ? { id: 'c1', phone: COURIER, active: true } : null) },
  shopOrder: {
    findMany: async (a: Row) => orders.filter((o) => (!a.where.id || a.where.id.in.includes(o.id)) && (!a.where.status || o.status === a.where.status)).map((o) => ({ ...o })),
    findUnique: async (a: Row) => { const o = orders.find((x) => x.id === a.where.id); return o ? { ...o } : null; },
    update: async (a: Row) => { const o = orders.find((x) => x.id === a.where.id)!; Object.assign(o, a.data); return { ...o }; },
    updateMany: async (a: Row) => { orders.filter((o) => a.where.id.in.includes(o.id)).forEach((o) => Object.assign(o, a.data)); return { count: 1 }; },
  },
  shopGeoArea: { findUnique: async (a: Row) => areas.get(a.where.key) ?? null, upsert: async (a: Row) => { areas.set(a.where.key, a.create); return a.create; } },
  shopCustomerSession: {
    findUnique: async (a: Row) => [[TOKEN, COURIER], [OTHER, '77001112233']].filter(([t]) => sha(t) === a.where.tokenHash)
      .map(([t, phone]) => ({ id: 's', tokenHash: sha(t), phone, expiresAt: new Date(Date.now() + 1e6), lastUsedAt: new Date() }))[0] ?? null,
  },
};
class StubPrismaClient {
  constructor() {
    return new Proxy(this, { get(_t, key) { if (key === 'then') return undefined; if (key in stub) return stub[key as string]; return new Proxy({}, { get: () => async () => [] }); } });
  }
}
const prismaPath = require.resolve('@prisma/client');
require.cache[prismaPath] = { id: prismaPath, filename: prismaPath, loaded: true, exports: { PrismaClient: StubPrismaClient, Prisma: {} } } as any;

const adm = (...a: Array<[string, string]>) => a.map(([type, name]) => ({ type, name }));
const bld = (street: string, number: string, lat: number, lon: number, div: Array<[string, string]>, name = '') => ({
  type: 'building', name, address_name: `${street}, ${number}`, address: { components: [{ type: 'street_number', street, number }] }, adm_div: adm(['country', 'Казахстан'], ...div), point: { lat, lon },
});
let dgis: (u: URL) => any[] | 'down' = () => [];
let calls = 0;
const realFetch = globalThis.fetch;
globalThis.fetch = (async (url: any, init?: any) => {
  if (String(url).startsWith('https://catalog.api.2gis.com/')) {
    calls++;
    const r = dgis(new URL(String(url)));
    if (r === 'down') return new Response(JSON.stringify({ meta: { code: 403 } }), { status: 403 });
    return new Response(JSON.stringify({ meta: { code: r.length ? 200 : 404 }, result: { items: r } }), { status: 200 });
  }
  if (String(url).startsWith('https://routing.api.2gis.com/')) return new Response('{}', { status: 403 });
  return realFetch(url, init);
}) as typeof fetch;

// eslint-disable-next-line @typescript-eslint/no-var-requires
const a = require('../src/services/courierAreas.service');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const app = require('../src/expressApp').default;
let srv: http.Server; let base = '';
before(async () => { srv = http.createServer(app); await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r)); base = `http://127.0.0.1:${(srv.address() as any).port}`; });
after(() => { srv.close(); globalThis.fetch = realFetch; });
const mine = async (token?: string) => (await realFetch(`${base}/api/shop/courier/my-orders?phone=${COURIER}`, { headers: { 'x-app-key': APP_KEY, ...(token ? { authorization: `Bearer ${token}` } : {}) } })).json() as Promise<Row[]>;
const admin = (path: string, init: Row = {}) => realFetch(`${base}/api/shop-admin${path}`, { ...init, headers: { authorization: 'Basic ' + Buffer.from(`${process.env.ADMIN_USER}:${process.env.ADMIN_PASSWORD}`).toString('base64'), 'content-type': 'application/json' } });

const NAUR: Array<[string, string]> = [['city', 'Алматы'], ['district', 'Наурызбайский район']];

test('названия: м-н убирается, варианты Alma City сводятся к одному', () => {
  assert.equal(a.cleanAreaName('Орбита-3 м-н'), 'Орбита-3');
  assert.equal(a.cleanAreaName('микрорайон Шугыла'), 'Шугыла');
  for (const n of ['Alma City 4/2', 'Алма-сити 4, жилой комплекс', 'Alma city 4']) assert.equal(a.cleanAreaName(n), 'Alma City 4');
  assert.equal(a.cleanAreaName('Alma City, жилой комплекс'), 'Alma City');
});

test('район: микрорайон, иначе ЖК; за городом — посёлок; «администрация» не район', () => {
  assert.deepEqual(a.areaOfItem(bld('Абая', '1', 1, 1, [...NAUR, ['living_area', 'Шугыла м-н']])), { district: 'Наурызбайский район', area: 'Шугыла', city: 'Алматы' });
  assert.equal(a.areaOfItem(bld('Абая', '1', 1, 1, NAUR, 'Alma City 4, жилой комплекс')).area, 'Alma City 4');
  assert.deepEqual(a.areaOfItem(bld('Абая', '1', 1, 1, [['district_area', 'Карасайский район'], ['city', 'Каскелен']])), { district: 'Карасайский район', area: 'Каскелен', city: 'Каскелен' });
  assert.equal(a.areaOfItem(bld('Абая', '1', 1, 1, [['district_area', 'Шымкент городская администрация'], ['city', 'Шымкент']])).district, 'Шымкент');
});

test('адрес принимаем, только если совпали город, дом и улица', () => {
  const it = bld('улица Розыбакиева', '247/1', 43.2, 76.9, [['city', 'Алматы'], ['district', 'Бостандыкский район']]);
  assert.equal(a.sameAddress(it, { city: 'Алматы', street: 'ул. Розыбакиева', house: 'дом 247/1' }), true);
  assert.equal(a.sameAddress(it, { city: 'Алматы', street: 'ул. Розыбакиева', house: '247' }), true);
  assert.equal(a.sameAddress(it, { city: 'Алматы', street: 'ул. Розыбакиева', house: '24' }), false);
  const j = bld('улица Жунисова', '10 к16', 1, 1, [['city', 'Алматы']]);
  assert.equal(a.sameAddress(j, { city: 'Алматы', street: 'Жунисова', house: '10/16' }), true);
  assert.equal(a.sameAddress(j, { city: 'Алматы', street: 'Жунисова', house: '10/1' }), false);
  assert.equal(a.sameAddress(bld('микрорайон Орбита-4', '3', 1, 1, [['city', 'Алматы']]), { city: 'Алматы', street: 'мкр Орбита-3', house: '3' }), false);
  assert.deepEqual(a.splitStreet('жунисова10/16'), { street: 'жунисова', house: '10/16' });
  assert.equal(a.splitStreet('8 мкр'), null);
  assert.equal(a.cleanAreaName('8-й м-н'), '8-й мкр');
  assert.equal(a.sameAddress(it, { city: 'Астана', street: 'ул. Розыбакиева', house: '247/1' }), false);
  assert.equal(a.sameAddress(it, { city: 'Алматы', street: 'Тимирязева', house: '247/1' }), false);
  assert.equal(a.sameAddress(bld('микрорайон Аксай 2', '24', 1, 1, [['city', 'Алматы']]), { city: 'Алматы', street: 'мкр Аксай-2', house: '24' }), true);
});

test('порядок: район целиком, микрорайон целиком, внутри — ближайший дом; без точки — в конце', () => {
  const g = (id: string, district: string, area: string, lat: number, lng: number) => ({ id, city: 'Алматы', street: 's', house: '1', geoStatus: 'ok', district, area, geoLat: lat, geoLng: lng });
  const list = [g('b1', 'Б', '', 43.21, 76.90), g('a2', 'А', 'x', 43.252, 76.925), { id: 'z', city: 'Алматы', street: 's', house: '1', geoStatus: 'none' }, g('a3', 'А', 'y', 43.249, 76.92), g('a1', 'А', 'x', 43.2565, 76.928), g('b2', 'Б', '', 43.2, 76.89)];
  assert.deepEqual(a.routeOrder(list).map((o: Row) => o.id), ['a1', 'a2', 'a3', 'b1', 'b2', 'z']);
});

test('круг из границ 2ГИС', () => {
  const c = a.circleOfWkt(['POLYGON((76.78 43.22,76.79 43.22,76.79 43.23,76.78 43.23,76.78 43.22))']);
  assert.ok(Math.abs(c.lat - 43.225) < 1e-6 && c.radius > 400 && c.radius < 700);
  assert.equal(a.circleOfWkt(['']), null);
});

test('курьер: адрес, район и круг — только с токеном его номера; у выданных адреса нет', async () => {
  orders = [mk(1, {}), mk(2, { street: 'возле школы', house: 'синие ворота' }), mk(3, { status: 'delivered', deliveredAt: new Date(), geoLat: 43.2125, geoLng: 76.7949, geoStatus: 'ok', district: 'Наурызбайский район', area: 'Шугыла' })];
  dgis = (u) => (u.pathname.endsWith('/items')
    ? [{ type: 'adm_div', subtype: 'living_area', name: 'микрорайон Шугыла', geometry: { hover: 'POLYGON((76.79 43.21,76.80 43.21,76.80 43.22,76.79 43.22,76.79 43.21))' } }]
    : /Абая/.test(u.searchParams.get('q') ?? '') ? [bld('улица Абая', '1', 43.2126, 76.7948, [...NAUR, ['living_area', 'Шугыла м-н']])] : []);
  for (const t of [undefined, OTHER]) {
    const old = await mine(t);
    assert.equal(old.length, 3);
    assert.ok(old.every((o) => !('address' in o) && !('district' in o)));
  }
  const [o1, o2, o3] = await mine(TOKEN);
  assert.equal(o1.address, 'Абая, 1');
  assert.equal(o1.addressDetails, 'кв. 5, подъезд 2');
  assert.equal(o1.area, 'Шугыла');
  assert.equal(o1.lat, 43.2126);
  assert.ok(o1.areaRadius > 400);
  assert.match(o1.routeUrl, /2gis\.kz\/directions/);
  assert.equal(o2.district, '');
  assert.equal(o2.lat, null);
  assert.equal(orders[1].geoStatus, 'none');
  assert.equal(o3.area, 'Шугыла');
  assert.ok(!('address' in o3) && !('lat' in o3));
  assert.equal(o3.deliveredToday, true);
  assert.ok(o3.areaRadius > 400);
  const n = calls;
  await mine(TOKEN);
  assert.equal(calls, n, 'повторно в 2ГИС не ходим');
});

test('2ГИС недоступен — заказ остаётся неопределённым и попробуется позже', async () => {
  orders = [mk(1, {})];
  dgis = () => 'down';
  const [o] = await mine(TOKEN);
  assert.equal(o.address, 'Абая, 1');
  assert.equal(orders[0].geoStatus, null);
});

test('админка: список по районам, один PDF, отметка «скачан», исправление адреса', async () => {
  orders = [mk(1, { status: 'paid' }), mk(2, { status: 'paid', street: 'ворота', house: 'синие' }), mk(3, { status: 'delivered' })];
  dgis = (u) => (/Абая, 1$/.test(u.searchParams.get('q') ?? '') ? [bld('улица Абая', '1', 43.2126, 76.7948, NAUR)] : /Абая, 7$/.test(u.searchParams.get('q') ?? '') ? [bld('улица Абая', '7', 43.2127, 76.7949, NAUR)] : []);
  const l = (await (await admin('/orders/waybills-areas')).json()) as Row;
  assert.deepEqual(l.orders.map((o: Row) => [o.id, o.district, o.geoStatus]), [['o1', 'Наурызбайский район', 'ok'], ['o2', null, 'none']]);
  const pdf = await admin('/orders/waybills-areas-pdf', { method: 'POST', body: JSON.stringify({ ids: ['o1', 'o3'], title: 'Алматы' }) });
  assert.equal(pdf.status, 200);
  const buf = Buffer.from(await pdf.arrayBuffer());
  assert.equal(buf.subarray(0, 4).toString(), '%PDF');
  assert.equal(pdf.headers.get('x-waybills-included'), '1');
  assert.deepEqual(orders.map((o) => o.waybillDownloaded), [true, false, false]);
  const fix = (await (await admin('/orders/o2/address', { method: 'POST', body: JSON.stringify({ street: 'Абая', house: '7' }) })).json()) as Row;
  assert.equal(fix.found, true);
  assert.equal(orders[1].district, 'Наурызбайский район');
  assert.equal((await admin('/orders/o3/address', { method: 'POST', body: JSON.stringify({ street: 'Абая', house: '7' }) })).status, 409);
});

test('маршрут: только с токеном самого курьера, чужие и выданные заказы не попадают', async () => {
  const at = (i: number) => ({ geoStatus: 'ok', geoLat: 43.2 + i / 100, geoLng: 76.8 });
  orders = [mk(1, at(3)), mk(2, at(1)), mk(3, { ...at(2), status: 'delivered' }), mk(4, { geoStatus: 'none' })];
  const go = (token?: string, extra: Row = {}) => realFetch(`${base}/api/shop/courier/route`, { method: 'POST', headers: { 'x-app-key': APP_KEY, 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify({ courierPhone: COURIER, lat: 43.2, lng: 76.8, ...extra }) });
  assert.equal((await go()).status, 401); assert.equal((await go(OTHER)).status, 401);
  const r = await go(TOKEN); assert.equal(r.status, 200); const j = await r.json() as Row;
  assert.deepEqual(j.stops.map((x: Row) => x.number), ['MM-261223-0002', 'MM-261223-0001']); assert.deepEqual(j.skipped, ['MM-261223-0004']); assert.equal(j.source, 'near'); assert.equal(j.fromCourier, true);
  const one = await (await go(TOKEN, { orders: ['MM-261223-0001'], lat: null, lng: null })).json() as Row; assert.equal(one.stops.length, 1); assert.equal(one.fromCourier, false);
  assert.equal((await go(TOKEN, { orders: ['MM-261223-0004'] })).status, 409);
});
