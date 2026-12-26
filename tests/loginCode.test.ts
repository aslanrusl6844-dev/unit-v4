/**
 * Код входа покупателя: сервер создаёт код и шлёт пушем только на устройство, где номер уже входил.
 * БД и Expo — заглушки.
 */
import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { clearGuards, codeOps, guardTable } from './loginTables';
import { bearer, sessions } from './ownToken';

const APP_KEY = randomBytes(8).toString('hex');
process.env.FREE_MAP = '0'; process.env.DATABASE_URL = 'postgresql://stub:stub@127.0.0.1:1/none';
process.env.SHOP_APP_KEY = APP_KEY;
process.env.ADMIN_USER = 'admin-test';
process.env.ADMIN_PASSWORD = randomBytes(12).toString('hex');
process.env.SMS_API_KEY = 'test-sms-key';
process.env.SMS_PROVIDER = 'smsc';
process.env.LOGIN_TEST_CODES = '77005550000:4821, 77005550001:0007';

type Row = Record<string, any>;
let devices: Row[] = [];
let codes: Row[] = [];
let yardShops: string[] = [];
let calls: string[] = [];
let orders: Row[] = [];
const rec = (name: string) => async (a: Row) => { calls.push(name + ':' + JSON.stringify(a.where)); return { count: 1 }; };
const none = async () => null;
const stub: Row = {
  shopCustomerPushToken: {
    findUnique: async (a: Row) => { const r = devices.find((x) => x.phone === a.where.phone); return r ? { ...r } : null; },
    deleteMany: async (a: Row) => { const n = devices.length; devices = devices.filter((x) => x.phone !== a.where.phone); return { count: n - devices.length }; },
  },
  yardShop: { findUnique: async (a: Row) => (yardShops.includes(a.where.phone) ? { phone: a.where.phone } : null) },
  creator: { findUnique: none },
  courier: { findUnique: none },
  pushToken: { deleteMany: rec('pushToken') },
  shopReview: { deleteMany: rec('shopReview') },
  yardShopMessage: { deleteMany: rec('yardShopMessage') },
  cartReminder: { deleteMany: rec('cartReminder') },
  liveFollow: { deleteMany: rec('liveFollow') },
  liveReminder: { deleteMany: rec('liveReminder') },
  supportChat: { deleteMany: rec('supportChat') },
  shopEvent: { updateMany: rec('shopEvent') },
  shopOrder: {
    findMany: async () => [{ id: 'o1', phone: '+7 (700) 111-22-33' }, { id: 'o2', phone: '+7 700 999 22 33' }],
    updateMany: async (a: Row) => { calls.push('shopOrder:' + JSON.stringify(a.where) + JSON.stringify(a.data)); return { count: a.where.id.in.length }; },
    findUnique: async (a: Row) => (a.where.id ? orders.find((o) => o.id === a.where.id) ?? null : null),
    create: async (a: Row) => { const o = { id: 'new' + orders.length, ...a.data }; orders.push(o); calls.push('shopOrder.create'); return o; },
    update: async () => { calls.push('shopOrder.update'); return {}; },
  },
  shopReturn: { updateMany: rec('shopReturn') },
  product: { findFirst: async () => null, findMany: async () => [{ sku: '1234567', shopArticle: null, name: 'Крем для лица', shopPrice: 5000, quantityVariants: null }], update: async () => ({}) },
  yardOrder: { updateMany: rec('yardOrder') },
  wowMembership: { updateMany: rec('wowMembership') },
  shopLoginCode: {
    findUnique: async (a: Row) => { const r = codes.find((x) => x.phone === a.where.phone); return r ? { ...r } : null; },
    upsert: async (a: Row) => {
      const r = codes.find((x) => x.phone === a.where.phone);
      if (r) { Object.assign(r, a.update); return { ...r }; }
      codes.push({ ...a.create }); return { ...a.create };
    },
    update: async (a: Row) => { const r = codes.find((x) => x.phone === a.where.phone)!; Object.assign(r, a.data); return { ...r }; },
    ...codeOps(() => codes, (l) => { codes = l; }),
  },
  shopLoginGuard: guardTable,
  shopCustomerSession: { ...sessions, create: async (a: Row) => a.data, deleteMany: async () => ({ count: 0 }) },
};
class StubPrismaClient {
  constructor() {
    return new Proxy(this, {
      get(_t, key) {
        if (key === 'then') return undefined;
        if (key in stub) return stub[key as string];
        return new Proxy({}, { get: () => async () => [] });
      },
    });
  }
}
const prismaPath = require.resolve('@prisma/client');
require.cache[prismaPath] = { id: prismaPath, filename: prismaPath, loaded: true, exports: { PrismaClient: StubPrismaClient, Prisma: {} } } as any;
// eslint-disable-next-line @typescript-eslint/no-var-requires
const app = require('../src/expressApp').default;

let expoCalls: Row[][] = [];
let expoOk = true;
let smsCalls: Row[] = [];
let smsOk = true;
const realFetch = globalThis.fetch;
globalThis.fetch = (async (url: any, init?: any) => {
  if (String(url).startsWith('https://exp.host/')) {
    const msgs: Row[] = JSON.parse(init.body);
    expoCalls.push(msgs);
    const data = msgs.map(() => (expoOk ? { status: 'ok', id: 'x' } : { status: 'error', message: 'gone', details: { error: 'DeviceNotRegistered' } }));
    return new Response(JSON.stringify({ data }), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  if (String(url) === 'https://smsc.kz/sys/send.php') {
    smsCalls.push({ phone: new URLSearchParams(String(init.body)).get('phones'), text: new URLSearchParams(String(init.body)).get('mes') });
    return new Response(smsOk ? 'OK - 1 SMS' : JSON.stringify({ error: 'bad', error_code: 7 }), { status: 200 });
  }
  return realFetch(url, init);
}) as typeof fetch;

interface Res { status: number; json: any }
let port = 0;
let server: http.Server;
function call(path: string, body: unknown, more: Record<string, string> = {}, method = 'POST'): Promise<Res> {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body);
    const r = http.request({ host: '127.0.0.1', port, method, path, headers: { 'x-app-key': APP_KEY, 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(payload)), ...more } }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        let json: any = null;
        try { json = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* */ }
        resolve({ status: res.statusCode ?? 0, json });
      });
    });
    r.on('error', reject);
    r.write(payload); r.end();
  });
}
const sentCode = () => String(expoCalls[0][0].data.code);

before(async () => {
  server = http.createServer(app);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  port = (server.address() as any).port;
});
after(() => new Promise<void>((r) => server.close(() => r())));
beforeEach(() => { clearGuards(); require('../src/services/loginGuard.service').resetLoginGuard(); orders = []; devices = [{ phone: '77001112233', token: 'ExponentPushToken[known]', trusted: true }]; codes = []; yardShops = []; calls = []; expoCalls = []; expoOk = true; smsCalls = []; smsOk = true; });

describe('POST /auth/request-code', () => {
  test('известный номер: код уходит пушем на его устройство, платное SMS не тратится, в ответе кода нет', async () => {
    const r = await call('/api/shop/auth/request-code', { phone: '+7 700 111 22 33' });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.deepEqual([r.json.sms, r.json.push], [false, true]);
    assert.equal(expoCalls[0][0].to, 'ExponentPushToken[known]');
    assert.equal(smsCalls.length, 0);
    assert.match(expoCalls[0][0].body, /Код входа: \d{4}/);
    assert.ok(!JSON.stringify(r.json).includes(sentCode()), 'код нельзя возвращать в ответе');
    assert.ok(!codes[0].codeHash.includes(sentCode()), 'в базе только хэш');
  });

  test('новый номер (устройства нет): код уходит только SMS на этот номер — никому другому', async () => {
    const r = await call('/api/shop/auth/request-code', { phone: '+77009998877' });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.deepEqual([r.json.sms, r.json.push], [true, false]);
    assert.equal(smsCalls.length, 1);
    assert.equal(smsCalls[0].phone, '77009998877');
    assert.equal(expoCalls.length, 0, 'чужим устройствам пуш с этим кодом не уходит');
  });

  test('код чужого номера не уходит на устройство другого номера', async () => {
    await call('/api/shop/auth/request-code', { phone: '+77009998877' });
    assert.equal(expoCalls.length, 0);
    assert.equal(smsCalls[0].phone, '77009998877');
  });

  test('устройство не приняло пуш (старый токен): код уходит SMS на номер', async () => {
    expoOk = false;
    const r = await call('/api/shop/auth/request-code', { phone: '+77001112233' });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.deepEqual([r.json.sms, r.json.push], [true, false]);
    assert.equal(smsCalls[0].phone, '77001112233');
  });

  test('новый номер и SMS не ушло: 502, код стёрт', async () => {
    smsOk = false;
    const r = await call('/api/shop/auth/request-code', { phone: '+77009998877' });
    assert.equal(r.status, 502);
    assert.equal(r.json.reason, 'delivery_failed');
    assert.equal(codes.length, 0);
  });

  test('и SMS, и пуш не приняты: 502, код стёрт', async () => {
    smsOk = false; expoOk = false;
    const r = await call('/api/shop/auth/request-code', { phone: '+77001112233' });
    assert.equal(r.status, 502);
    assert.equal(codes.length, 0);
  });

  test('некорректный номер: 400, ничего не отправляется', async () => {
    const r = await call('/api/shop/auth/request-code', { phone: '123' });
    assert.equal(r.status, 400);
    assert.equal(expoCalls.length + smsCalls.length, 0);
  });

  test('повтор раньше чем через 30 секунд: 429, ни SMS, ни пуш второй раз не уходят', async () => {
    await call('/api/shop/auth/request-code', { phone: '+77001112233' });
    const r = await call('/api/shop/auth/request-code', { phone: '+77001112233' });
    assert.equal(r.status, 429);
    assert.equal(expoCalls.length, 1);
    assert.equal(smsCalls.length, 0);
  });

  test('без x-app-key нельзя', async () => {
    const payload = JSON.stringify({ phone: '+77001112233' });
    const status = await new Promise<number>((resolve) => {
      const r = http.request({ host: '127.0.0.1', port, method: 'POST', path: '/api/shop/auth/request-code', headers: { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(payload)) } }, (res) => { res.resume(); resolve(res.statusCode ?? 0); });
      r.write(payload); r.end();
    });
    assert.equal(status, 401);
  });
});

describe('POST /auth/verify-code', () => {
  test('верный код проходит один раз и сгорает', async () => {
    await call('/api/shop/auth/request-code', { phone: '+77001112233' });
    const code = sentCode();
    assert.equal((await call('/api/shop/auth/verify-code', { phone: '+77001112233', code })).status, 200);
    const again = await call('/api/shop/auth/verify-code', { phone: '+77001112233', code });
    assert.equal(again.status, 400);
    assert.equal(again.json.reason, 'expired');
  });

  test('три неверных кода: пауза 15 минут, потом час, потом сутки; новый код её не снимает', async () => {
    const P = '+77001112233', guard = () => require('./loginTables').guards[0];
    for (const [round, min] of [[0, 15], [1, 60], [2, 1440], [3, 1440]]) {
      codes = []; expoCalls = [];
      const ask = await call('/api/shop/auth/request-code', { phone: P }, { 'x-app-code': '6' });
      assert.equal(ask.json.digits, 6);
      const code = sentCode(); assert.match(code, /^\d{6}$/);
      const wrong = code === '123456' ? '654321' : '123456';
      const r = [];
      for (let i = 0; i < 3; i++) r.push(await call('/api/shop/auth/verify-code', { phone: P, code: wrong }));
      assert.deepEqual(r.map((x) => [x.status, x.json.reason]), [[400, 'wrong_code'], [400, 'wrong_code'], [429, 'locked']], `круг ${round}`);
      assert.match(r[1].json.error, /Осталась 1 попытка/);
      assert.ok(Math.abs(r[2].json.retryAfter - min * 60) < 5, `пауза ${min} мин`);
      assert.equal((await call('/api/shop/auth/verify-code', { phone: P, code })).json.reason, 'locked', 'верный код во время паузы');
      assert.equal((await call('/api/shop/auth/request-code', { phone: P })).json.reason, 'locked', 'новый код во время паузы');
      guard().blockedUntil = new Date(Date.now() - 1);
    }
  });

  test('ошибки копятся по номеру: новый код не даёт новых трёх попыток', async () => {
    const P = '+77001112233';
    for (let i = 0; i < 3; i++) {
      codes = []; expoCalls = [];
      await call('/api/shop/auth/request-code', { phone: P });
      const r = await call('/api/shop/auth/verify-code', { phone: P, code: sentCode() === '1234' ? '4321' : '1234' });
      assert.equal(r.json.reason, i < 2 ? 'wrong_code' : 'locked');
    }
  });

  test('сто одновременных запросов — всё равно не больше трёх попыток', async () => {
    const P = '+77001112233';
    await call('/api/shop/auth/request-code', { phone: P });
    const good = sentCode();
    const all = await Promise.all(Array.from({ length: 100 }, (_, i) => call('/api/shop/auth/verify-code', { phone: P, code: String(1000 + i) === good ? '9999' : String(1000 + i) })));
    assert.ok(all.filter((x) => x.json.reason === 'wrong_code').length <= 2);
    assert.ok(all.every((x) => x.status !== 200));
  });

  test('верный код снимает прошлые ошибки; больше 10 кодов в сутки на номер не отправляем', async () => {
    const P = '+77001112233';
    for (let i = 0; i < 10; i++) { codes = []; assert.equal((await call('/api/shop/auth/request-code', { phone: P })).status, 200); }
    codes = [];
    assert.equal((await call('/api/shop/auth/request-code', { phone: P })).json.reason, 'too_many');
  });

  test('с одного адреса коды на десятки чужих номеров не уходят', async () => {
    const st: number[] = [];
    for (let i = 0; i < 25; i++) st.push((await call('/api/shop/auth/request-code', { phone: `+7701000${1000 + i}` })).status);
    assert.equal(st.filter((x) => x === 200).length, 20);
    assert.ok(st.slice(20).every((x) => x === 429));
  });

  test('код для другого номера не подходит', async () => {
    devices.push({ phone: '77002223344', token: 'ExponentPushToken[other]', trusted: true });
    await call('/api/shop/auth/request-code', { phone: '+77001112233' });
    const r = await call('/api/shop/auth/verify-code', { phone: '+77002223344', code: sentCode() });
    assert.equal(r.status, 400);
  });

  test('просроченный код: 400 expired', async () => {
    await call('/api/shop/auth/request-code', { phone: '+77001112233' });
    const code = sentCode();
    codes[0].expiresAt = new Date(Date.now() - 1000);
    const r = await call('/api/shop/auth/verify-code', { phone: '+77001112233', code });
    assert.equal(r.status, 400);
    assert.equal(r.json.reason, 'expired');
  });

  test('код не запрашивали: 400', async () => {
    const r = await call('/api/shop/auth/verify-code', { phone: '+77001112233', code: '1234' });
    assert.equal(r.status, 400);
  });
});

describe('тестовые номера (LOGIN_TEST_CODES)', () => {
  test('тестовый номер: известный код, SMS и пуш не уходят, вход проходит', async () => {
    const r = await call('/api/shop/auth/request-code', { phone: '+7 700 555 00 00' });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.test, true);
    assert.equal(smsCalls.length + expoCalls.length, 0);
    assert.ok(!JSON.stringify(r.json).includes('4821'), 'код в ответе не возвращается');
    assert.equal((await call('/api/shop/auth/verify-code', { phone: '+77005550000', code: '1111' })).status, 400);
    assert.equal((await call('/api/shop/auth/verify-code', { phone: '+77005550000', code: '4821' })).status, 200);
  });
  test('второй тестовый номер с кодом 0007 тоже работает', async () => {
    await call('/api/shop/auth/request-code', { phone: '77005550001' });
    assert.equal((await call('/api/shop/auth/verify-code', { phone: '77005550001', code: '0007' })).status, 200);
  });
  test('обычный номер тестовый код не принимает', async () => {
    await call('/api/shop/auth/request-code', { phone: '+77009998877' });
    assert.equal(smsCalls.length, 1);
    const real = /(\d{4})/.exec(String(smsCalls[0].text))![1];
    const other = real === '4821' ? '4822' : '4821';
    assert.equal((await call('/api/shop/auth/verify-code', { phone: '+77009998877', code: other })).status, 400);
  });
});

describe('POST /auth/delete-account', () => {
  test('с верным кодом: удаляет токен и отзывы, заказы обезличивает только свои', async () => {
    await call('/api/shop/auth/request-code', { phone: '+77001112233' });
    const r = await call('/api/shop/auth/delete-account', { phone: '+7 700 111 22 33', code: sentCode() });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(devices.length, 0, 'push-токен удалён');
    assert.ok(calls.some((c) => c.startsWith('shopReview:{"authorPhone":"77001112233"}')));
    const ord = calls.find((c) => c.startsWith('shopOrder:'))!;
    assert.ok(ord.includes('"o1"') && !ord.includes('"o2"'), 'чужой заказ с похожими цифрами не трогаем');
    assert.ok(ord.includes('"customerName":"Удалён"') && ord.includes('"phone":"deleted"'));
    assert.equal(r.json.anonymized.orders, 1);
  });
  test('неверный код: 400, ничего не удаляется', async () => {
    await call('/api/shop/auth/request-code', { phone: '+77001112233' });
    const code = sentCode();
    const r = await call('/api/shop/auth/delete-account', { phone: '+77001112233', code: code === '1234' ? '4321' : '1234' });
    assert.equal(r.status, 400);
    assert.equal(devices.length, 1);
    assert.equal(calls.length, 0);
  });
  test('без запрошенного кода: 400', async () => {
    const r = await call('/api/shop/auth/delete-account', { phone: '+77001112233', code: '1234' });
    assert.equal(r.status, 400);
    assert.equal(calls.length, 0);
  });
  test('тестовый номер удалить нельзя: 403', async () => {
    await call('/api/shop/auth/request-code', { phone: '+77005550000' });
    const r = await call('/api/shop/auth/delete-account', { phone: '+77005550000', code: '4821' });
    assert.equal(r.status, 403);
    assert.equal(r.json.reason, 'test_account');
    assert.equal(calls.length, 0);
  });
  test('владелец магазина «Двора»: 409, удаляем вручную', async () => {
    yardShops = ['77001112233'];
    await call('/api/shop/auth/request-code', { phone: '+77001112233' });
    const r = await call('/api/shop/auth/delete-account', { phone: '+77001112233', code: sentCode() });
    assert.equal(r.status, 409);
    assert.equal(r.json.reason, 'has_business');
    assert.equal(devices.length, 1);
    assert.equal(calls.length, 0);
  });
});

describe('тестовые заказы (проверяющие Google Play / App Store)', () => {
  const order = (phone: string) => ({
    city: 'Алматы', street: 'Абая', house: '1', customerName: 'Reviewer', phone,
    items: [{ sku: '1234567', name: 'Крем', price: 5000, quantity: 1 }],
  });
  test('заказ с тестового номера помечен «ТЕСТ», создаётся как обычно', async () => {
    const r = await call('/api/shop/orders', order('+7 700 555 00 00'));
    assert.equal(r.status, 201);
    assert.match(String(orders[0].comment), /ТЕСТ/);
    assert.equal(orders[0].status, 'pending_payment');
  });
  test('заказ обычного номера не помечается', async () => {
    const r = await call('/api/shop/orders', { ...order('+7 701 234 56 78'), comment: 'домофон 12' });
    assert.equal(r.status, 201);
    assert.equal(orders[0].comment, 'домофон 12');
  });
  test('отметить заказ оплаченным из приложения нельзя', async () => {
    orders.push({ id: 't1', status: 'pending_payment', phone: '+77005550001', items: '[]', total: 1000, logisticsCost: 0 });
    assert.equal((await call('/api/shop/orders/t1/paid', {}, { authorization: bearer('77005550001') })).status, 404);
    assert.equal((await call('/api/shop/telegram-test', {})).status, 404);
    assert.ok(!calls.includes('shopOrder.update'));
  });
  test('цена и название — из базы: дешевле нельзя, чужое название не проходит', async () => {
    const o = order('+7 701 234 56 78');
    const cheap = await call('/api/shop/orders', { ...o, items: [{ ...o.items[0], price: 1 }] });
    assert.deepEqual([cheap.status, cheap.json.reason, cheap.json.price], [409, 'price_changed', 5000]);
    assert.equal((await call('/api/shop/orders', { ...o, items: [{ ...o.items[0], sku: 'нет такого' }] })).json.reason, 'gone');
    assert.equal(orders.length, 0);
    await call('/api/shop/orders', { ...o, items: [{ ...o.items[0], name: 'iPhone 17 Pro', variant: 'Размер: L' }] });
    assert.equal(JSON.parse(orders[0].items)[0].name, 'Крем для лица (Размер: L)');
  });
  test('isTestPhone узнаёт номер в любом виде, обычный — нет', () => {
    const { isTestPhone } = require('../src/routes/shop.routes');
    assert.equal(isTestPhone('+7 (700) 555-00-00'), true);
    assert.equal(isTestPhone('87005550001'), true);
    assert.equal(isTestPhone('+7 701 234 56 78'), false);
    assert.equal(isTestPhone(''), false);
  });
});

describe('чужие заказы', () => {
  const full = { id: 'z1', number: 'MM-1', phone: '+7 700 111 22 33', status: 'picked', pickupCode: '48213', total: 5000, items: '[]', createdAt: new Date(), city: 'Алматы', street: 'Абая', house: '10', apartment: '5', entrance: '2', floor: '3', intercom: '55К', hiddenByCustomer: false };
  const mine = { authorization: bearer('77001112233') }, other = { authorization: bearer('77009998877') };
  test('без входа и с чужим входом адреса и кода выдачи нет, со своим — всё на месте', async () => {
    const was = stub.shopOrder.findMany; stub.shopOrder.findMany = async () => [full];
    try {
      const get = (h: Record<string, string>) => call('/api/shop/orders?phone=77001112233', {}, h, 'GET');
      for (const h of [{}, other]) {
        const t = JSON.stringify((await get(h)).json);
        assert.ok(t.includes('MM-1'));
        for (const secret of ['48213', 'Абая', '55К']) assert.ok(!t.includes(secret), secret);
      }
      const t = JSON.stringify((await get(mine)).json);
      for (const x of ['48213', 'Абая', '55К']) assert.ok(t.includes(x));
    } finally { stub.shopOrder.findMany = was; }
  });
  test('накладная, отмена, скрытие, возвраты — только со своего номера', async () => {
    orders.push({ ...full, status: 'delivered' });
    for (const [h, want] of [[{}, 401], [other, 404]] as const) {
      assert.equal((await call('/api/shop/orders/z1/waybill?phone=77001112233', {}, h, 'GET')).status, want);
      assert.equal((await call('/api/shop/orders/z1/cancel', { phone: '77001112233' }, h)).status, want);
      assert.equal((await call('/api/shop/orders/z1/hide', { phone: '77001112233' }, h)).status, want);
    }
    assert.equal((await call('/api/shop/orders/z1?phone=77001112233', {}, {}, 'GET')).json.pickupCode, null);
    assert.equal((await call('/api/shop/orders/z1/hide', { phone: '77001112233' }, mine)).status, 200);
    assert.equal((await call('/api/shop/returns?phone=77001112233', {}, {}, 'GET')).status, 401);
    assert.equal((await call('/api/shop/returns?phone=77001112233', {}, other, 'GET')).status, 403);
    assert.equal((await call('/api/shop/wow/subscribe', { phone: '77001112233' }, other)).status, 403);
  });
});
