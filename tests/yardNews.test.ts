/** «Двор»: вход со своего номера, подписка, новости только подписчикам, тихие часы, привязка устройства к номеру. */
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { bearer, sessions } from './ownToken';

process.env.DATABASE_URL = 'postgresql://stub:stub@127.0.0.1:1/none';
process.env.SHOP_APP_KEY = 'k';
process.env.ADMIN_USER = 'a';
process.env.ADMIN_PASSWORD = 'bbbbbbbbbbbb';
process.env.R2_PUBLIC_URL = 'https://cdn.example.com';
type Row = Record<string, any>;
let shops: Row[] = [], follows: Row[] = [], news: Row[] = [], tokens: Row[] = [], fresh: string[] = [], pushes: Row[] = [], seq = 0;
const hit = (r: Row, w: Row = {}): boolean => Object.entries(w).every(([k, v]) => {
  if (k === 'OR') return (v as Row[]).some((x) => hit(r, x));
  if (v && typeof v === 'object' && !(v instanceof Date)) {
    if (v.in) return v.in.includes(r[k]);
    if (v.gte) return r[k] >= v.gte;
    if (v.lt) return r[k] && r[k] < v.lt;
    if (v.path) return r[k]?.[v.path[0]] === v.equals;
    if (k === 'shopId_phone') return r.shopId === v.shopId && r.phone === v.phone;
  }
  return (r[k] ?? null) === v;
});
const table = (get: () => Row[], set: (r: Row[]) => void) => ({
  findMany: async (a: Row = {}) => get().filter((r) => hit(r, a.where)).map((r) => ({ ...r })),
  findUnique: async (a: Row) => { const r = get().find((x) => hit(x, a.where)); return r ? { ...r } : null; },
  count: async (a: Row) => get().filter((r) => hit(r, a.where)).length,
  create: async (a: Row) => { const r = { id: `n${++seq}`, createdAt: new Date(), hidden: false, notified: 0, ...a.data }; get().push(r); return { ...r }; },
  update: async (a: Row) => { const r = get().find((x) => hit(x, a.where))!; Object.assign(r, a.data); return { ...r }; },
  updateMany: async (a: Row) => { const l = get().filter((x) => hit(x, a.where)); l.forEach((r) => Object.assign(r, a.data)); return { count: l.length }; },
  deleteMany: async (a: Row) => { const keep = get().filter((x) => !hit(x, a.where)); const n = get().length - keep.length; set(keep); return { count: n }; },
  upsert: async (a: Row) => { const r = get().find((x) => hit(x, a.where)); if (r) Object.assign(r, a.update); else get().push({ id: `n${++seq}`, ...a.create }); return {}; },
});
const stub: Row = {
  shopCustomerSession: { ...sessions, findFirst: async (a: Row) => (fresh.includes(a.where.phone) ? { id: '1' } : null) },
  yardShop: table(() => shops, (r) => { shops = r; }), yardFollow: table(() => follows, (r) => { follows = r; }), yardNews: table(() => news, (r) => { news = r; }),
  shopCustomerPushToken: table(() => tokens, (r) => { tokens = r; }),
};
class StubPrismaClient { constructor() { return new Proxy(this, { get: (_t, k) => (k === 'then' ? undefined : k in stub ? stub[k as string] : new Proxy({}, { get: (_m, m) => async () => (/^find(First|Unique)/.test(String(m)) ? null : []) })) }); } }
const prismaPath = require.resolve('@prisma/client');
require.cache[prismaPath] = { id: prismaPath, filename: prismaPath, loaded: true, exports: { PrismaClient: StubPrismaClient, Prisma: {} } } as any;
const realFetch = globalThis.fetch;
globalThis.fetch = (async (u: any, o: any) => {
  if (String(u).includes('exp.host')) { const m = JSON.parse(o.body); pushes.push(...m); return new Response(JSON.stringify({ data: m.map(() => ({ status: 'ok' })) }), { status: 200 }); }
  return new Response('{}', { status: 200 });
}) as any;
// eslint-disable-next-line @typescript-eslint/no-var-requires
const app = require('../src/expressApp').default;
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { publishNews, isQuietHour, yardOpenNow, canNotifyToday } = require('../src/services/yardNews.service');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { decideChanges, pendingList } = require('../src/services/ownCabinet.service');

let port = 0; const srv = http.createServer(app);
before(() => new Promise<void>((r) => srv.listen(0, () => { port = (srv.address() as any).port; r(); })));
after(() => { srv.close(); globalThis.fetch = realFetch; });
const OWNER = '77010000001', A = '77010000002', B = '77010000003', C = '77010000004';
beforeEach(() => {
  pushes = []; follows = []; news = []; fresh = [];
  shops = [{ id: 's', phone: OWNER, name: 'Нан', active: true, paidUntil: new Date(Date.now() + 1e9), lat: 43, lng: 76, kaspi: '77770000001' }];
  tokens = [A, B, C].map((phone) => ({ phone, token: `ExponentPushToken[${phone}]`, trusted: true }));
});
async function call(method: string, path: string, body?: unknown, phone?: string) {
  const r = await realFetch(`http://127.0.0.1:${port}/api/shop${path}`, { method, headers: { 'x-app-key': 'k', 'content-type': 'application/json', ...(phone ? { authorization: bearer(phone) } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: await r.json().catch(() => null) as any };
}
const noon = new Date('2026-12-26T07:00:00Z'), night = new Date('2026-12-26T16:30:00Z'); // 12:00 и 21:30 в Алматы

test('тихие часы 21:00–8:00 и часы работы по Алматы', () => {
  assert.equal(isQuietHour(new Date('2026-12-26T15:59:00Z')), false); // 20:59
  assert.equal(isQuietHour(new Date('2026-12-26T16:00:00Z')), true); // 21:00
  assert.equal(isQuietHour(new Date('2026-12-26T02:59:00Z')), true); // 07:59
  assert.equal(isQuietHour(new Date('2026-12-26T03:00:00Z')), false); // 08:00
  assert.equal(yardOpenNow({}, noon), true);
  assert.equal(yardOpenNow({ closedNow: true }, noon), false);
  assert.equal(yardOpenNow({ hoursFrom: '08:00', hoursTo: '21:00' }, noon), true);
  assert.equal(yardOpenNow({ hoursFrom: '08:00', hoursTo: '21:00' }, night), false);
  assert.equal(yardOpenNow({ hoursFrom: '20:00', hoursTo: '02:00' }, night), true);
  assert.equal(canNotifyToday({ newsPushAt: new Date('2026-12-25T18:59:00Z') }, noon), true); // вчера 23:59
  assert.equal(canNotifyToday({ newsPushAt: new Date('2026-12-25T19:01:00Z') }, noon), false); // сегодня 00:01
});

test('подписка: нужен вход; громкость меняется; отписка; свой магазин нельзя; видно на странице', async () => {
  assert.equal((await call('POST', '/yard/shop/s/follow', { level: 'all' })).status, 401);
  assert.deepEqual((await call('POST', '/yard/shop/s/follow', { level: 'all' }, A)).json, { follow: 'all', followers: 1 });
  assert.deepEqual((await call('POST', '/yard/shop/s/follow', { level: 'quiet' }, A)).json, { follow: 'quiet', followers: 1 });
  assert.equal((await call('POST', '/yard/shop/s/follow', { level: 'loud' }, A)).status, 400);
  assert.equal((await call('POST', '/yard/shop/s/follow', { level: 'all' }, OWNER)).status, 409);
  const page = (await call('GET', '/yard/shop/s?lat=43&lng=76', undefined, A)).json;
  assert.equal(page.follow, 'quiet'); assert.equal(page.followers, 1); assert.equal(page.open, true);
  assert.equal((await call('GET', '/yard/shop/s?lat=43&lng=76')).json.follow, null);
  assert.ok(!JSON.stringify(page).includes(OWNER));
  assert.deepEqual((await call('POST', '/yard/shop/s/follow', { level: null }, A)).json, { follow: null, followers: 0 });
});

test('новость: уведомление только подписчикам, по их громкости, один раз в день', async () => {
  follows = [{ shopId: 's', phone: A, level: 'all' }, { shopId: 's', phone: B, level: 'off' }, { shopId: 'other', phone: C, level: 'all' }];
  const r = await publishNews(shops[0], { title: 'Горячий хлеб', notify: true }, noon);
  assert.equal(r.notified, true); assert.equal(r.sent, 1); assert.equal(r.canNotify, false);
  assert.deepEqual(pushes.map((p) => p.to), [`ExponentPushToken[${A}]`]);
  assert.equal(pushes[0].sound, 'default'); assert.equal(pushes[0].data.type, 'yard_news');
  const again = await publishNews(shops[0], { title: 'Ещё', notify: true }, noon);
  assert.equal(again.notified, false); assert.equal(pushes.length, 1); assert.equal(news.length, 2);
});

test('после 21:00 и у «тихих» подписчиков — без звука; без галочки не уходит ничего', async () => {
  follows = [{ shopId: 's', phone: A, level: 'all' }, { shopId: 's', phone: B, level: 'quiet' }];
  const r = await publishNews(shops[0], { title: 'Хлеб', notify: true }, night);
  assert.equal(r.quiet, true); assert.equal(pushes.length, 2);
  assert.ok(pushes.every((p) => p.sound === null && p.data.quiet === '1'));
  pushes = []; shops[0].newsPushAt = null;
  await publishNews(shops[0], { title: 'Хлеб', notify: true }, noon);
  assert.deepEqual(pushes.map((p) => [p.to.includes(A), p.sound]), [[true, 'default'], [false, null]]);
  pushes = []; shops[0].newsPushAt = null;
  await publishNews(shops[0], { title: 'Тихо', notify: false }, noon);
  assert.equal(pushes.length, 0); assert.equal(shops[0].newsPushAt, null);
});

test('новость пишет только владелец; чужая картинка не проходит; убрать можно только свою', async () => {
  assert.equal((await call('POST', '/yard/mine/news', { title: 'Привет', notify: false })).status, 401);
  assert.equal((await call('POST', '/yard/mine/news', { title: 'Привет', notify: false }, A)).status, 404);
  assert.equal((await call('POST', '/yard/mine/news', { title: 'Привет', notify: false, photo: 'https://evil.kz/x.jpg' }, OWNER)).status, 400);
  const ok = await call('POST', '/yard/mine/news', { title: 'Привет', notify: false }, OWNER);
  assert.equal(ok.status, 201);
  const list = (await call('GET', '/yard/shop/s/news')).json;
  assert.equal(list.length, 1); assert.equal('notified' in list[0], false);
  assert.equal((await call('POST', `/yard/mine/news/${list[0].id}/hide`, {}, A)).status, 404);
  assert.equal((await call('POST', `/yard/mine/news/${list[0].id}/hide`, {}, OWNER)).status, 200);
  assert.equal((await call('GET', '/yard/shop/s/news')).json.length, 0);
});

test('чужой номер в запросе не проходит нигде, отладочных адресов больше нет', async () => {
  for (const [m, p, b] of [
    ['GET', `/yard/mine?phone=${OWNER}`], ['GET', `/yard/invite?phone=${OWNER}`], ['GET', `/yard/orders?phone=${OWNER}`], ['POST', '/yard/mine/settings', { phone: OWNER, closedNow: true }],
    ['POST', '/yard/mine/items', { phone: OWNER, name: 'x', price: 1, stock: 1 }], ['POST', '/yard/orders/1/paid', { phone: OWNER }], ['POST', '/yard/shops/s/messages', { shopId: 's', phone: OWNER, buyerPhone: B, text: 'x' }],
    ['POST', '/yard/orders', { shopId: 's', lat: 43, lng: 76, buyerPhone: OWNER, items: [{ itemId: 'i', qty: 1 }] }],
  ] as Array<[string, string, Row?]>) {
    assert.equal((await call(m, p, b)).status, 401, `${p} без входа`);
    assert.equal((await call(m, p, b, A)).status, 403, `${p} чужой`);
  }
  for (const p of ['push-tokens', 'push-test?phone=1', 'push-debug']) assert.equal((await call('GET', `/yard/${p}`)).status, 404, p);
});

test('закрытый магазин заказ не принимает; часы и «закрыто» сохраняются', async () => {
  assert.equal((await call('POST', '/yard/mine/settings', { phone: OWNER, closedNow: true, hoursFrom: '08:00', hoursTo: '21:00' }, OWNER)).json.open, false);
  assert.equal((await call('POST', '/yard/mine/settings', { phone: OWNER, hoursFrom: '8' }, OWNER)).status, 400);
  const r = await call('POST', '/yard/orders', { shopId: 's', lat: 43, lng: 76, buyerPhone: A, items: [{ itemId: 'i', qty: 1 }] }, A);
  assert.equal(r.status, 409); assert.match(r.json.error, /закрыт/);
});

test('Kaspi магазина: в кабинете скрыт в запросе, в админке целиком, «Одобрить» включает новый', async () => {
  await call('POST', '/yard/shop-kaspi', { shopId: 's', kaspi: '+7 777 123 45 67' }, OWNER);
  const q = (await pendingList())[0];
  assert.equal(q.kind, 'yard'); assert.equal(q.items[0].to, '77771234567'); assert.equal(q.items[0].from, '77770000001');
  const mine = (await call('GET', `/yard/mine?phone=${OWNER}`, undefined, OWNER)).json;
  assert.deepEqual(mine.pending.fields, ['Kaspi для оплаты']); assert.equal('pendingChanges' in mine.shop, false);
  await decideChanges('yard', 's', q.at, true);
  assert.equal(shops[0].kaspi, '77771234567');
});

test('код входа не увести: чужое устройство без входа не привязывается, новое помечено неподтверждённым', async () => {
  const evil = 'ExponentPushToken[evil]', of = (p: string) => tokens.find((t) => t.phone === p);
  for (const path of ['/profile/push-token', '/yard/push-token']) {
    await call('POST', path, { phone: A, token: evil });
    assert.notEqual(of(A)!.token, evil, path);
    assert.equal((await call('POST', path, { phone: A, token: evil }, B)).status, 403);
  }
  await call('POST', '/profile/push-token', { phone: '77019999999', token: evil });
  assert.equal(of('77019999999')!.trusted, false);
  fresh = [A]; // старая версия приложения сразу после настоящего входа
  await call('POST', '/profile/push-token', { phone: A, token: 'ExponentPushToken[new]' });
  assert.equal(of(A)!.token, 'ExponentPushToken[new]'); assert.equal(of(A)!.trusted, true);
  await call('POST', '/profile/push-token', { phone: B, token: 'ExponentPushToken[b2]' }, B);
  assert.equal(of(B)!.token, 'ExponentPushToken[b2]');
});
