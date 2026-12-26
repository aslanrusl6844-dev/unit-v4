/** «Напомнить, когда появится»: кому подходит товар, кому и сколько раз пишем, кнопка у Баурсака, аналитика. */
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { bearer, sessions } from './ownToken';

process.env.DATABASE_URL = 'postgresql://stub:stub@127.0.0.1:1/none';
process.env.SHOP_APP_KEY = 'k';
process.env.ADMIN_USER = 'a';
process.env.ADMIN_PASSWORD = 'bbbbbbbbbbbb';
type Row = Record<string, any>;
let seq = 0, down = false;
const db: Record<string, Row[]> = {};
const hit = (r: Row, w: Row = {}): boolean => Object.entries(w).every(([k, v]) => {
  if (k === 'OR') return (v as Row[]).some((x) => hit(r, x));
  if (k === 'phone_key') return r.phone === v.phone && r.key === v.key;
  if (v && typeof v === 'object' && !(v instanceof Date)) {
    if ('in' in v) return v.in.includes(r[k]);
    if ('notIn' in v) return !v.notIn.includes(r[k]);
    if ('not' in v) return (r[k] ?? null) !== v.not;
    if ('gt' in v) return r[k] > v.gt;
    if ('gte' in v) return +r[k] >= +v.gte && (!v.lte || +r[k] <= +v.lte);
  }
  return (r[k] ?? null) === (v ?? null);
});
const table = (n: string, join?: (r: Row, inc: Row) => Row) => {
  db[n] = [];
  const out = (r: Row, a: Row) => ({ ...r, ...(a.include && join ? join(r, a.include) : {}) });
  return {
    findMany: async (a: Row = {}) => { let l = db[n].filter((r) => hit(r, a.where)); if (a.cursor) l = l.slice(l.findIndex((r) => r.id === a.cursor.id) + 1); return l.slice(0, a.take ?? l.length).map((r) => out(r, a)); },
    findFirst: async (a: Row = {}) => { const r = db[n].find((x) => hit(x, a.where)); return r ? out(r, a) : null; },
    findUnique: async (a: Row) => { const r = db[n].find((x) => hit(x, a.where)); return r ? out(r, a) : null; },
    count: async (a: Row) => db[n].filter((r) => hit(r, a.where)).length,
    create: async (a: Row) => { const r = { id: `${n}${++seq}`, createdAt: new Date(), ...a.data }; db[n].push(r); return { ...r }; },
    createMany: async (a: Row) => { let count = 0; for (const d of a.data) { if (db[n].some((r) => r.reminderId === d.reminderId && r.ref === d.ref)) continue; db[n].push({ id: `${n}${++seq}`, createdAt: new Date(), baseline: false, pushed: false, ...d }); count++; } return { count }; },
    update: async (a: Row) => { const r = db[n].find((x) => hit(x, a.where))!; Object.assign(r, a.data); return { ...r }; },
    updateMany: async (a: Row) => { const l = db[n].filter((x) => hit(x, a.where)); l.forEach((r) => Object.assign(r, a.data)); return { count: l.length }; },
    deleteMany: async (a: Row) => { const l = db[n].length; db[n] = db[n].filter((x) => !hit(x, a.where)); return { count: l - db[n].length }; },
    upsert: async (a: Row) => { let r = db[n].find((x) => hit(x, a.where)); if (r) Object.assign(r, a.update); else { r = { id: `${n}${++seq}`, createdAt: new Date(), removedAt: null, ...a.create }; db[n].push(r!); } return { ...r }; },
  };
};
const stub: Row = {
  shopCustomerSession: sessions, product: table('product'), yardShop: table('yardShop'), yardItem: table('yardItem'), shopCustomerPushToken: table('token'), shopOrder: table('order'),
  showcase: table('showcase'), showcaseProduct: table('link'), productReminderHit: table('hit'),
  productReminder: table('rem', (r, inc) => ({ hits: db.hit.filter((h) => h.reminderId === r.id && hit(h, inc.hits?.where)) })),
};
class StubPrismaClient { constructor() { return new Proxy(this, { get: (_t, k) => (k === 'then' ? undefined : k in stub ? stub[k as string] : new Proxy({}, { get: (_m, m) => async () => (/^find(First|Unique)/.test(String(m)) ? null : []) })) }); } }
const prismaPath = require.resolve('@prisma/client');
require.cache[prismaPath] = { id: prismaPath, filename: prismaPath, loaded: true, exports: { PrismaClient: StubPrismaClient, Prisma: {} } } as any;
const realFetch = globalThis.fetch;
let pushes: Row[] = [];
globalThis.fetch = (async (u: any, o: any) => {
  if (String(u).includes('exp.host')) { if (down) throw new Error('нет связи'); const m = JSON.parse(o.body); pushes.push(...m); return new Response(JSON.stringify({ data: m.map(() => ({ status: 'ok' })) }), { status: 200 }); }
  return new Response('{}', { status: 200 });
}) as any;
/* eslint-disable @typescript-eslint/no-var-requires */
const app = require('../src/expressApp').default;
const R = require('../src/services/productReminder.service');
const { matches, parseWanted, wantedKey } = require('../src/services/reminderMatch');
const { remindOffer } = require('../src/services/assistant.service');
const { offeredBefore } = require('../src/routes/assistant.routes');

let port = 0; const srv = http.createServer(app);
before(() => new Promise<void>((r) => srv.listen(0, () => { port = (srv.address() as any).port; r(); })));
after(() => { srv.close(); globalThis.fetch = realFetch; });
const A = '77010000002', B = '77010000003';
const good = (id: string, name: string, x: Row = {}) => { const p = { id, sku: `in-${id}`, shopArticle: `10000${id}`, name, shopPrice: 500_000, shopStock: 3, shopActive: true, shopArchived: false, category: 'Электроника', type: 'Смартфоны', showcaseOnly: false, images: '["https://cdn.example.com/a.jpg"]', ...x }; db.product.push(p); return p; };
beforeEach(() => { for (const k of Object.keys(db)) db[k] = []; pushes = []; down = false; db.token = [A, B].map((phone) => ({ phone, token: `ExponentPushToken[${phone}]` })); });
async function call(method: string, path: string, body?: unknown, phone?: string) {
  const r = await realFetch(`http://127.0.0.1:${port}/api/shop/reminders${path}`, { method, headers: { 'x-app-key': 'k', 'x-app-lang': 'ru', 'content-type': 'application/json', ...(phone ? { authorization: bearer(phone) } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: await r.json().catch(() => null) as any };
}
const noon = new Date('2026-12-26T07:00:00Z'), night = new Date('2026-12-26T17:00:00Z');
const fits = (query: string, name: string, x: Row = {}, o: Row = {}) => matches({ query, ...x }, { name, price: 100, ...o });

test('модель должна совпасть точно', () => {
  assert.ok(fits('айфон 17 про', 'Смартфон Apple iPhone 17 Pro 256 ГБ'));
  assert.ok(!fits('iPhone 17', 'Apple iPhone 17 Pro'));
  assert.ok(!fits('iphone 17 pro', 'iPhone 17 Pro Max'));
  assert.ok(!fits('s22', 'Samsung Galaxy S22 Ultra'));
  assert.ok(fits('самсунг s22+', 'Samsung Galaxy S22 Plus'));
  assert.ok(!fits('iphone 11', 'iPhone 1'));
  assert.ok(fits('айфон', 'iPhone 16 Pro Max'));
});
test('память, цена и лишние слова', () => {
  assert.ok(fits('iphone 17 pro 256', 'iPhone 17 Pro 8/256'));
  assert.ok(!fits('iphone 17 pro', 'iPhone 17 Pro 512GB', { memory: '256' }));
  assert.ok(fits('iphone 17 pro', 'iPhone 17 Pro', { memory: '1 ТБ' }, { about: 'Память: 1024 ГБ' }));
  assert.ok(!fits('чайник', 'Чайник', { maxPrice: 99 }));
  assert.ok(!fits('диван', 'Диван угловой', { without: 'угловой' }));
});
test('чехол не телефон, но чайник бывает стеклянным', () => {
  assert.ok(!fits('айфон 17', 'Чехол для iPhone 17'));
  assert.ok(!fits('айфон 17', 'Защитное стекло iPhone 17'));
  assert.ok(fits('чехол айфон 17', 'Чехол для iPhone 17'));
  assert.ok(!fits('самокат', 'Шлем для самоката'));
  assert.ok(fits('чайник', 'Чайник стеклянный'));
  assert.ok(fits('крем', 'Крем для рук'));
  assert.ok(!fits('крем', 'Кремовый свитер'));
  assert.ok(!fits('платье', 'Туфли на платформе'));
  assert.ok(fits('детских кроссовок', 'Кроссовки детские'));
  assert.ok(fits('қазан', 'Қазан 5 л'));
  assert.ok(fits('Солнцезащитный лосьон UAZAN SPF 50', 'Лосьон солнцезащитный Uazan SPF50+ 60 мл'));
  assert.ok(!fits('Солнцезащитный лосьон UAZAN SPF 50', 'Лосьон солнцезащитный Uazan SPF30'));
});
test('одна просьба разными словами — один ключ', () => {
  assert.equal(wantedKey('айфон 17 про 256', null), wantedKey('iPhone 17 Pro', '256 ГБ'));
  assert.notEqual(wantedKey('iPhone 17 Pro', '256'), wantedKey('iPhone 17 Pro', '512'));
  assert.deepEqual(parseWanted('купить', null).tokens, []);
});

test('без входа нельзя, чужое не видно и не убрать', async () => {
  assert.equal((await call('GET', '')).status, 401);
  const r = await call('POST', '', { query: 'айфон 17 про 256', source: 'search' }, A);
  assert.equal(r.status, 200);
  assert.equal(r.json.reminder.memoryLabel, '256 ГБ');
  assert.equal((await call('GET', '', undefined, B)).json.reminders.length, 0);
  assert.equal((await call('POST', `/${r.json.reminder.id}/remove`, {}, B)).status, 404);
  assert.equal((await call('POST', '', { query: 'iPhone 17 Pro 256 ГБ' }, A)).json.already, true);
  assert.equal(db.rem.length, 1);
  assert.equal((await call('POST', `/${r.json.reminder.id}/remove`, {}, A)).status, 200);
  assert.equal((await call('GET', '', undefined, A)).json.reminders.length, 0);
  assert.equal((await call('POST', '', { query: 'для' }, A)).status, 400);
});
test('не больше десяти', async () => {
  for (const w of ['чайник', 'диван', 'крем', 'самокат', 'лампа', 'ковёр', 'зонт', 'мяч', 'стул', 'шкаф']) assert.equal((await call('POST', '', { query: w }, A)).status, 200);
  const r = await call('POST', '', { query: 'пылесос' }, A);
  assert.deepEqual([r.status, r.json.reason], [409, 'limit']);
});

test('сообщаем только о новом, один раз и со своим звуком', async () => {
  good('1', 'iPhone 17 Pro 256 ГБ');
  const r = await call('POST', '', { query: 'айфон 17 про' }, A);
  assert.equal(r.json.available.length, 1); // уже продаётся — говорим сразу
  await R.checkReminders(noon); assert.equal(pushes.length, 0);
  good('2', 'iPhone 17 Pro 512 ГБ', { shopPrice: 650_000 });
  await R.checkReminders(noon); await R.checkReminders(new Date(+noon + 3600_000));
  assert.equal(pushes.length, 1);
  assert.equal(pushes[0].to, `ExponentPushToken[${A}]`);
  assert.equal(pushes[0].body, 'iPhone 17 Pro 512 ГБ — 650 000 ₸');
  assert.deepEqual([pushes[0].data.type, pushes[0].data.sku, pushes[0].data.quiet], ['product_reminder', '100002', undefined]);
  assert.equal((await call('GET', '', undefined, A)).json.reminders[0].found[0].name, 'iPhone 17 Pro 512 ГБ');
});
test('закончившийся товар: ждём именно его; ночью — без звука', async () => {
  const p = good('1', 'Чайник стеклянный', { shopStock: 0, type: 'Чайники' });
  assert.equal((await call('POST', '', { productSku: '100001', source: 'product' }, A)).json.reminder.exact, true);
  good('2', 'Чайник стеклянный', { type: 'Чайники' });
  await R.checkReminders(night); assert.equal(pushes.length, 0);
  p.shopStock = 5;
  await R.checkReminders(night);
  assert.deepEqual([pushes.length, pushes[0].data.sku, pushes[0].data.quiet, pushes[0].sound], [1, '100001', '1', null]);
});
test('цена снизилась до желаемой — сообщаем', async () => {
  const p = good('1', 'iPhone 17 Pro');
  await call('POST', '', { query: 'iphone 17 pro', maxPrice: 450_000 }, A);
  await R.checkReminders(noon); assert.equal(pushes.length, 0);
  p.shopPrice = 440_000;
  await R.checkReminders(noon); assert.equal(pushes.length, 1);
});
test('много товаров сразу — одно уведомление, второе не раньше чем через 10 минут', async () => {
  await call('POST', '', { query: 'айфон' }, A); await call('POST', '', { query: 'айфон 17' }, A);
  good('1', 'iPhone 16'); good('2', 'iPhone 17'); good('3', 'iPhone 15');
  await R.checkReminders(noon);
  assert.equal(pushes.length, 1); // iPhone 17 подошёл под обе просьбы, второй раз о нём не пишем
  assert.equal(pushes[0].title, 'Появилось 3 товара, которые вы ждали');
  good('4', 'iPhone 14');
  await R.checkReminders(new Date(+noon + 60_000)); assert.equal(pushes.length, 1);
  await R.checkReminders(new Date(+noon + 11 * 60_000)); assert.equal(pushes.length, 2);
});
test('связь пропала — повторим, скрытый товар и товар закрытой витрины не считаются', async () => {
  await call('POST', '', { query: 'диван' }, A);
  good('1', 'Диван', { shopArchived: true }); good('2', 'Диван', { showcaseOnly: true });
  await R.checkReminders(noon); assert.equal(pushes.length, 0);
  db.showcase.push({ id: 'v', published: true }); db.link.push({ showcaseId: 'v', productId: '2' });
  down = true; await R.checkReminders(noon); assert.equal(pushes.length, 0);
  down = false; await R.checkReminders(new Date(+noon + 11 * 60_000)); assert.equal(pushes.length, 1);
});
test('тысячи просьб: доходят до всех, каждому по одному уведомлению', async () => {
  for (let i = 0; i < 2300; i++) { const phone = `7702${String(i).padStart(7, '0')}`; db.token.push({ phone, token: `ExponentPushToken[${phone}]` }); db.rem.push({ id: `r${String(i).padStart(6, '0')}`, phone, query: i % 2 ? 'айфон 17' : 'чайник', key: 'k', removedAt: null, createdAt: new Date() }); }
  good('1', 'iPhone 17');
  const r = await R.checkReminders(noon);
  assert.deepEqual([r.reminders, r.pushed, pushes.length, new Set(pushes.map((p) => p.to)).size], [2300, 1150, 1150, 1150]);
  await R.checkReminders(new Date(+noon + 3600_000)); assert.equal(pushes.length, 1150);
});
test('«Двор»: только рядом с покупателем', async () => {
  await call('POST', '', { query: 'хлеб', lat: 43.2327, lng: 76.833 }, A);
  await call('POST', '', { query: 'хлеб', lat: 43.3, lng: 76.9 }, B);
  db.yardShop.push({ id: 's', active: true, archived: false, paidUntil: new Date(Date.now() + 1e9), lat: 43.233, lng: 76.833, radiusMeters: 500 });
  db.yardItem.push({ id: 'i', shopId: 's', name: 'Хлеб домашний', price: 250, stock: 4, active: true, archived: false });
  await R.checkReminders(noon);
  assert.deepEqual([pushes.length, pushes[0].to, pushes[0].data.shopId], [1, `ExponentPushToken[${A}]`, 's']);
});
test('правка просьбы: новая цена, без повторов о том, что уже есть', async () => {
  good('1', 'iPhone 17 Pro 256 ГБ');
  const id = (await call('POST', '', { query: 'iphone 17 pro', maxPrice: 100 }, A)).json.reminder.id;
  const r = await call('POST', `/${id}`, { maxPrice: 600_000, memory: '256' }, A);
  assert.deepEqual([r.json.available.length, r.json.reminder.memoryLabel, r.json.reminder.maxPrice], [1, '256 ГБ', 600_000]);
  await R.checkReminders(noon); assert.equal(pushes.length, 0);
});

const catalog = { showcases: [], items: [{ sku: '1', name: 'iPhone 17', category: 'Электроника', subcategory: null, type: null, price: 400_000, image: null, stock: 2 }, { sku: '2', name: 'Самокат детский', category: 'Дети', subcategory: null, type: null, price: 30_000, image: null, stock: 0 }] };
test('Баурсак: кнопка только если товара правда нет', () => {
  assert.deepEqual(remindOffer(catalog, { product: 'iPhone 17 Pro 256 ГБ' }), { query: 'iPhone 17 Pro', memory: '256', maxPrice: 0 });
  assert.equal(remindOffer(catalog, { product: 'айфон 17' }), null);
  assert.ok(remindOffer(catalog, { product: 'самокат детский' })); // закончился
  assert.equal(remindOffer(catalog, { product: 'айфон 17', maxPrice: 300_000 }).maxPrice, 300_000);
  assert.equal(remindOffer(catalog, { product: '' }), null);
  assert.ok(offeredBefore([{ content: 'Нет {{напомнить:iPhone 17 Pro|256|0}}' }]).has(wantedKey('айфон 17 про 256', null)));
});
test('Баурсак: сервер сам ставит кнопку под ответом — только новому приложению, один раз и не на размытый вопрос', async () => {
  process.env.ANTHROPIC_API_KEY = 'k';
  const was = globalThis.fetch;
  let item: Row = {}; let system = '';
  globalThis.fetch = (async (_u: any, o: any) => {
    const b = JSON.parse(o.body);
    if (!b.stream) return new Response(JSON.stringify({ content: [{ type: 'text', text: JSON.stringify({ items: [item] }) }] }), { status: 200 });
    system = b.system;
    return new Response('data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Сейчас нет."}}\n', { status: 200 });
  }) as any;
  let ip = 0;
  const ask = async (content: string, on = true, before: Row[] = []) => (await realFetch(`http://127.0.0.1:${port}/api/shop/assistant`, { method: 'POST', headers: { 'x-app-key': 'k', 'content-type': 'application/json', 'x-forwarded-for': `10.0.0.${++ip}`, ...(on ? { 'x-app-remind': '1' } : {}) }, body: JSON.stringify({ messages: [...before, { role: 'user', content }] }) })).text();
  try {
    item = { product: 'iPhone 17 Pro 256 ГБ', found: 'no', exact: true, max_price: 600000 };
    const t = await ask('есть айфон 17 про 256 до 600 тысяч?');
    assert.match(t, /event: remind\ndata: {"query":"iPhone 17 Pro","memory":"256","maxPrice":600000}/);
    assert.ok(t.indexOf('Сейчас нет') < t.indexOf('event: remind') && t.indexOf('event: remind') < t.indexOf('event: done'));
    assert.match(system, /НАПОМИНАНИЕ/);
    assert.ok(!(await ask('а сейчас?', true, [{ role: 'user', content: 'есть айфон?' }, { role: 'assistant', content: 'Нет {{напомнить:iPhone 17 Pro|256|0}}' }])).includes('event: remind'));
    assert.ok(!(await ask('есть айфон 17 про?', false)).includes('event: remind'));
    assert.ok(!system.includes('НАПОМИНАНИЕ'));
    item = { product: 'Подарок маме', found: 'similar', exact: false };
    assert.ok(!(await ask('подарок маме')).includes('event: remind'));
  } finally { globalThis.fetch = was; }
});
test('аналитика: товар, память, города, сообщили и купили — без телефонов', async () => {
  await R.addReminder(A, { query: 'айфон 17 про 256', source: 'chat', city: 'Алматы', maxPrice: 600_000 });
  await R.addReminder(B, { query: 'iPhone 17 Pro 256', source: 'search', city: 'Астана' });
  good('1', 'iPhone 17 Pro 256 ГБ'); await R.checkReminders(noon);
  db.order.push({ phone: '+7 701 000 00 02', status: 'paid', items: '[{"sku":"100001"}]', createdAt: new Date(Date.now() + 1000) });
  const [r] = await R.reminderReport(new Date(0), new Date(Date.now() + 1e6), (c: any) => c ?? '—');
  assert.deepEqual([r.memory, r.people, r.waiting, r.notified, r.bought, r.maxPrice.max], ['256 ГБ', 2, 0, 2, 1, 600_000]);
  assert.equal(r.cities.length, 2);
  assert.ok(!JSON.stringify(r).includes('7701'));
});
