/**
 * Сотрудники My Market (/seller/): вход по коду из WhatsApp, токен, только товары My Market,
 * «на проверке» у владельца. БД и Graph API — заглушки.
 */
import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomBytes } from 'node:crypto';

process.env.DATABASE_URL = 'postgresql://stub:stub@127.0.0.1:1/none';
process.env.SHOP_APP_KEY = randomBytes(8).toString('hex');
process.env.ADMIN_USER = 'admin-test';
process.env.ADMIN_PASSWORD = randomBytes(12).toString('hex');
process.env.WHATSAPP_TOKEN = 'test-wa-token';

type Row = Record<string, any>;
let members: Row[] = [];
let codes: Row[] = [];
let sessions: Row[] = [];
let products: Row[] = [];
let sends: Row[] = [];
let seq = 0;
const id = () => `id${++seq}`;

function match(row: Row, where: Row | undefined): boolean {
  if (!where) return true;
  for (const [k, v] of Object.entries(where)) {
    if (k === 'OR') { if (!(v as Row[]).some((w) => match(row, w))) return false; continue; }
    if (k === 'AND') { if (!(v as Row[]).every((w) => match(row, w))) return false; continue; }
    const cur = row[k];
    if (v && typeof v === 'object' && !(v instanceof Date) && !Array.isArray(v)) {
      if ('gt' in v && !(cur > v.gt)) return false;
      if ('lt' in v && !((cur ?? 0) < v.lt)) return false;
      if ('gte' in v && !(cur >= v.gte)) return false;
      if ('not' in v && (v.not === null ? cur == null : cur === v.not)) return false;
      if ('contains' in v && !String(cur ?? '').toLowerCase().includes(String(v.contains).toLowerCase())) return false;
      continue;
    }
    if ((cur ?? null) !== v) return false;
  }
  return true;
}
function table(rows: () => Row[], set: (r: Row[]) => void, defaults: () => Row) {
  return {
    findUnique: async (a: Row) => { const r = rows().find((x) => match(x, a.where)); return r ? { ...r } : null; },
    findFirst: async (a: Row) => {
      const list = rows().filter((x) => match(x, a.where)).sort((p, q) => (q.createdAt?.getTime?.() ?? 0) - (p.createdAt?.getTime?.() ?? 0));
      return list[0] ? { ...list[0] } : null;
    },
    findMany: async (a: Row = {}) => rows().filter((x) => match(x, a.where)).map((x) => ({ ...x })),
    count: async (a: Row = {}) => rows().filter((x) => match(x, a.where)).length,
    create: async (a: Row) => {
      if (a.data.phone && rows().some((x) => x.phone === a.data.phone && 'canPublish' in x)) throw Object.assign(new Error('dup'), { code: 'P2002' });
      const r = { id: id(), createdAt: new Date(), updatedAt: new Date(), ...defaults(), ...a.data }; rows().push(r); return { ...r };
    },
    update: async (a: Row) => {
      const r = rows().find((x) => match(x, a.where));
      if (!r) throw Object.assign(new Error('nf'), { code: 'P2025' });
      for (const [k, v] of Object.entries(a.data)) r[k] = v && typeof v === 'object' && 'increment' in (v as Row) ? (r[k] ?? 0) + (v as Row).increment : v;
      r.updatedAt = new Date();
      return { ...r };
    },
    updateMany: async (a: Row) => { const l = rows().filter((x) => match(x, a.where)); for (const r of l) for (const [k, v] of Object.entries(a.data)) r[k] = v && typeof v === 'object' && 'increment' in (v as Row) ? (r[k] ?? 0) + (v as Row).increment : v; return { count: l.length }; },
    delete: async (a: Row) => { const r = rows().find((x) => match(x, a.where)); if (!r) throw Object.assign(new Error('nf'), { code: 'P2025' }); set(rows().filter((x) => x !== r)); return r; },
    deleteMany: async (a: Row) => { const before = rows().length; set(rows().filter((x) => !match(x, a.where))); return { count: before - rows().length }; },
  };
}
const stub: Row = {
  staffMember: table(() => members, (r) => { members = r; }, () => ({ role: 'products', canPublish: false, active: true, lastLoginAt: null })),
  staffLoginCode: table(() => codes, (r) => { codes = r; }, () => ({ attempts: 0, adminCode: null })),
  staffSession: table(() => sessions, (r) => { sessions = r; }, () => ({})),
  product: table(() => products, (r) => { products = r; }, () => ({
    sellerId: null, showcaseOnly: false, shopArchived: false, shopActive: false, staffReview: false, shopPrice: null, shopOldPrice: null,
    shopStock: 0, images: null, marketImages: null, videos: [], shopArticle: null, addedByStaffId: null, category: null, subcategory: null, type: null, brand: null, description: null,
    composition: null, sizes: [], quantityVariants: null, variantGroup: null, variantLabel: null, shopRemovedAt: null,
  })),
  shopWaOtpSend: {
    findMany: async () => [],
    count: async () => sends.length,
    create: async (a: Row) => { sends.push(a.data); return a.data; },
  },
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
// eslint-disable-next-line @typescript-eslint/no-var-requires
const otp = require('../src/services/whatsappOtp.service');

let messages: Row[] = [];
let sendOk = true;
const realFetch = globalThis.fetch;
globalThis.fetch = (async (url: any, init?: any) => {
  const u = String(url);
  if (u.endsWith('/messages')) {
    messages.push(JSON.parse(init.body));
    return sendOk ? new Response(JSON.stringify({ messages: [{ id: 'w1' }] }), { status: 200 }) : new Response('{}', { status: 400 });
  }
  return realFetch(url, init);
}) as typeof fetch;

interface Res { status: number; json: any }
let port = 0;
let server: http.Server;
const BASIC = 'Basic ' + Buffer.from(`${process.env.ADMIN_USER}:${process.env.ADMIN_PASSWORD}`).toString('base64');
function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Res> {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? '' : JSON.stringify(body);
    const r = http.request({ host: '127.0.0.1', port, method, path, headers: { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(payload)), ...headers } }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        let json: any = null;
        try { json = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* */ }
        resolve({ status: res.statusCode ?? 0, json });
      });
    });
    r.on('error', reject);
    if (payload) r.write(payload);
    r.end();
  });
}
const lastCode = () => messages[messages.length - 1].template.components[0].parameters[0].text as string;

async function login(phone = '+7 777 123 45 67'): Promise<string> {
  const r = await call('POST', '/api/staff/auth/request-code', { phone });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const v = await call('POST', '/api/staff/auth/verify', { phone, code: lastCode() });
  assert.equal(v.status, 200, JSON.stringify(v.json));
  return v.json.token;
}

before(async () => {
  server = http.createServer(app);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  port = (server.address() as any).port;
});
after(() => new Promise<void>((r) => server.close(() => r())));
beforeEach(() => {
  members = [{ id: 'm1', name: 'Жена', phone: '77771234567', role: 'products', canPublish: false, active: true, createdAt: new Date() }];
  codes = []; sessions = []; products = []; sends = []; messages = []; sendOk = true;
  otp.resetWaOtpCache('APPROVED');
});

describe('Сотрудники: вход', () => {
  test('код уходит в WhatsApp, в ответе его нет; верный код → токен, /me работает', async () => {
    const r = await call('POST', '/api/staff/auth/request-code', { phone: '8 777 123 45 67' });
    assert.equal(r.status, 200);
    assert.equal(r.json.via, 'whatsapp');
    assert.equal(messages.length, 1);
    assert.equal(messages[0].to, '77771234567');
    const code = lastCode();
    assert.match(code, /^\d{6}$/);
    assert.ok(!JSON.stringify(r.json).includes(code));
    assert.equal(codes[0].adminCode, null, 'доставленный код открытым текстом не хранится');
    const v = await call('POST', '/api/staff/auth/verify', { phone: '77771234567', code });
    assert.equal(v.status, 200);
    assert.ok(v.json.token.length >= 40);
    assert.ok(!sessions[0].tokenHash.includes(v.json.token), 'в БД только хеш токена');
    const me = await call('GET', '/api/staff/me', undefined, { authorization: `Bearer ${v.json.token}` });
    assert.equal(me.status, 200);
    assert.equal(me.json.name, 'Жена');
    assert.equal(codes.length, 0, 'коды после входа удаляются');
  });

  test('номер не из списка: ответ такой же, но кода нет', async () => {
    const r = await call('POST', '/api/staff/auth/request-code', { phone: '77015550000' });
    assert.equal(r.status, 200);
    assert.equal(r.json.via, 'whatsapp');
    assert.equal(messages.length, 0);
    assert.equal(codes.length, 0);
  });

  test('WhatsApp не доставил → код виден владельцу в /api/staff-admin, не в ответе', async () => {
    sendOk = false;
    const r = await call('POST', '/api/staff/auth/request-code', { phone: '77771234567' });
    assert.equal(r.json.via, 'admin');
    assert.ok(!JSON.stringify(r.json).match(/\d{4}/));
    const adm = await call('GET', '/api/staff-admin', undefined, { authorization: BASIC });
    assert.equal(adm.status, 200);
    assert.match(adm.json.codes[0].code, /^\d{6}$/);
    const v = await call('POST', '/api/staff/auth/verify', { phone: '77771234567', code: adm.json.codes[0].code });
    assert.equal(v.status, 200);
  });

  test('неверный код считается попыткой; после 3 — блок', async () => {
    await call('POST', '/api/staff/auth/request-code', { phone: '77771234567' });
    const good = lastCode();
    const bad = good === '000000' ? '111111' : '000000';
    for (let i = 0; i < 3; i++) assert.equal((await call('POST', '/api/staff/auth/verify', { phone: '77771234567', code: bad })).status, 401);
    assert.equal((await call('POST', '/api/staff/auth/verify', { phone: '77771234567', code: good })).status, 429);
  });

  test('без токена и с чужим токеном — 401; выключенный сотрудник теряет доступ сразу', async () => {
    assert.equal((await call('GET', '/api/staff/products')).status, 401);
    assert.equal((await call('GET', '/api/staff/products', undefined, { authorization: 'Bearer ' + 'x'.repeat(43) })).status, 401);
    const token = await login();
    assert.equal((await call('GET', '/api/staff/products', undefined, { authorization: `Bearer ${token}` })).status, 200);
    const off = await call('PATCH', '/api/staff-admin/m1', { active: false }, { authorization: BASIC });
    assert.equal(off.status, 200);
    assert.equal((await call('GET', '/api/staff/products', undefined, { authorization: `Bearer ${token}` })).status, 401);
  });

  test('Basic-логин админки не открывает /api/staff/*, а /api/staff-admin без Basic закрыт', async () => {
    assert.equal((await call('GET', '/api/staff/products', undefined, { authorization: BASIC })).status, 401);
    assert.equal((await call('GET', '/api/staff-admin')).status, 401);
    const token = await login();
    assert.equal((await call('GET', '/api/staff-admin', undefined, { authorization: `Bearer ${token}` })).status, 401);
    assert.equal((await call('GET', '/api/products', undefined, { authorization: `Bearer ${token}` })).status, 401, 'токен сотрудника не открывает остальную админку');
  });
});

describe('Сотрудники: товары', () => {
  const full = { name: 'Мист Pure Seduction 250 мл', category: 'Красота и здоровье', type: 'Парфюмерия', price: 4795, stock: 12, images: ['https://cdn.example.com/a.jpg'] };

  test('черновик сохраняется без проверок; товары Ozon/Kaspi без цены витрины в список не попадают', async () => {
    products.push({ id: 'k1', name: 'Kaspi-товар', sku: 'K1', sellerId: null, showcaseOnly: false, shopArchived: false, shopActive: false, staffReview: false, shopPrice: null, addedByStaffId: null, images: null, videos: [], updatedAt: new Date() });
    const token = await login();
    const auth = { authorization: `Bearer ${token}` };
    const c = await call('POST', '/api/staff/products', { name: 'Новый крем', show: false }, auth);
    assert.equal(c.status, 201, JSON.stringify(c.json));
    assert.equal(c.json.status, 'draft');
    assert.equal(products.find((p) => p.id === c.json.id).addedByStaffId, 'm1');
    const list = await call('GET', '/api/staff/products', undefined, auth);
    assert.deepEqual(list.json.products.map((p: Row) => p.name), ['Новый крем']);
    assert.equal(list.json.counts.draft, 1);
  });

  test('«Показать» без цены/фото — понятная ошибка; без права публикации → «на проверке», владелец одобряет', async () => {
    const token = await login();
    const auth = { authorization: `Bearer ${token}` };
    const bad = await call('POST', '/api/staff/products', { name: 'Крем', show: true }, auth);
    assert.equal(bad.status, 400);
    assert.match(bad.json.error, /категория.*цена.*фото/);
    const c = await call('POST', '/api/staff/products', { ...full, show: true }, auth);
    assert.equal(c.status, 201, JSON.stringify(c.json));
    assert.equal(c.json.status, 'review');
    const row = products.find((p) => p.id === c.json.id);
    assert.equal(row.shopActive, false, 'без права публикации в приложении не показывается');
    assert.match(row.shopArticle, /^\d{7}$/);
    const adm = await call('GET', '/api/staff-admin', undefined, { authorization: BASIC });
    assert.equal(adm.json.review.length, 1);
    assert.equal(adm.json.review[0].addedBy, 'Жена');
    const ok = await call('POST', `/api/staff-admin/review/${c.json.id}`, { action: 'approve' }, { authorization: BASIC });
    assert.equal(ok.status, 200);
    assert.equal(row.shopActive, true);
    assert.equal(row.staffReview, false);
  });

  test('с правом публикации — сразу в приложении; сотрудник не может трогать товар продавца или витрины', async () => {
    members[0].canPublish = true;
    products.push({ id: 's1', name: 'Товар продавца', sellerId: 'seller-1', showcaseOnly: false, shopArchived: false, shopActive: true, staffReview: false, images: null, videos: [] });
    const token = await login();
    const auth = { authorization: `Bearer ${token}` };
    const c = await call('POST', '/api/staff/products', { ...full, show: true }, auth);
    assert.equal(c.json.status, 'shown');
    assert.equal(products.find((p) => p.id === c.json.id).shopActive, true);
    const other = await call('PUT', '/api/staff/products/s1', { name: 'Взлом', show: false }, auth);
    assert.equal(other.status, 404);
    assert.equal(products.find((p) => p.id === 's1').name, 'Товар продавца');
  });

  test('фото и видео — только https-ссылки; лишние поля (себестоимость, Kaspi) игнорируются', async () => {
    const token = await login();
    const auth = { authorization: `Bearer ${token}` };
    const bad = await call('POST', '/api/staff/products', { name: 'Крем', images: ['javascript:alert(1)'], show: false }, auth);
    assert.equal(bad.status, 400);
    const c = await call('POST', '/api/staff/products', { name: 'Крем', costPrice: 1, kaspiSku: 'x', sellerId: 'y', show: false }, auth);
    assert.equal(c.status, 201);
    const row = products.find((p) => p.id === c.json.id);
    assert.equal(row.costPrice, 0);
    assert.equal(row.kaspiSku, undefined);
    assert.equal(row.sellerId, null);
  });

  test('детали: состав, размеры, варианты количества; вариант (цвет/объём) — отдельный товар в общей группе', async () => {
    const token = await login();
    const auth = { authorization: `Bearer ${token}` };
    const c = await call('POST', '/api/staff/products', { ...full, name: 'Платье миди', composition: 'Хлопок 95%', sizes: ['S', 'M', 'M', 'L'], quantityVariants: [{ quantity: 1, unit: 'шт', price: 4795 }, { quantity: 2, unit: 'шт', price: 9000 }], show: false }, auth);
    assert.equal(c.status, 201, JSON.stringify(c.json));
    assert.equal(c.json.composition, 'Хлопок 95%');
    assert.deepEqual(c.json.sizes, ['S', 'M', 'L']);
    assert.equal(c.json.quantityVariants.length, 2);
    const dupQty = await call('PUT', `/api/staff/products/${c.json.id}`, { name: 'Платье миди', quantityVariants: [{ quantity: 1, unit: 'шт', price: 1 }, { quantity: 1, unit: 'шт', price: 2 }] }, auth);
    assert.equal(dupQty.status, 400);

    const noLabel = await call('POST', `/api/staff/products/${c.json.id}/variants`, { label: 'Синее' }, auth);
    assert.equal(noLabel.status, 400, 'сначала подписать текущий вариант');
    const v = await call('POST', `/api/staff/products/${c.json.id}/variants`, { label: 'Синее', currentLabel: 'Красное' }, auth);
    assert.equal(v.status, 201, JSON.stringify(v.json));
    assert.equal(v.json.name, 'Платье миди');
    assert.equal(v.json.variantLabel, 'Синее');
    assert.equal(v.json.stock, 0);
    assert.deepEqual(v.json.images, [], 'фото у варианта свои');
    assert.equal(v.json.status, 'draft');
    const orig = products.find((p) => p.id === c.json.id);
    assert.equal(orig.variantLabel, 'Красное');
    assert.equal(orig.variantGroup, v.json.variantGroup);
    const again = await call('POST', `/api/staff/products/${c.json.id}/variants`, { label: 'Синее' }, auth);
    assert.equal(again.status, 409);
    const list = await call('GET', `/api/staff/products/${c.json.id}/variants`, undefined, auth);
    assert.deepEqual(list.json.variants.map((x: Row) => x.variantLabel).sort(), ['Красное', 'Синее']);
  });

  test('фото напрямую в хранилище: неверный тип — 400, без R2 — 501 (телефон грузит через сервер)', async () => {
    const token = await login();
    const auth = { authorization: `Bearer ${token}` };
    const bad = await call('POST', '/api/staff/media/image-url', { filename: 'a.gif', contentType: 'image/gif', size: 1000 }, auth);
    assert.equal(bad.status, 400);
    const big = await call('POST', '/api/staff/media/image-url', { filename: 'a.jpg', contentType: 'image/jpeg', size: 50 * 1024 * 1024 }, auth);
    assert.equal(big.status, 413);
    const off = await call('POST', '/api/staff/media/image-url', { filename: 'a.jpg', contentType: 'image/jpeg', size: 300000 }, auth);
    assert.equal(off.status, 501);
    const anon = await call('POST', '/api/staff/media/image-url', { filename: 'a.jpg', contentType: 'image/jpeg', size: 300000 });
    assert.equal(anon.status, 401);
  });

  test('переключатель «В продаже»: выключить → черновик; включить без фото — ошибка; с правом публикации → в продаже, без права → на проверку', async () => {
    const token = await login();
    const auth = { authorization: `Bearer ${token}` };
    const c = await call('POST', '/api/staff/products', { ...full, name: 'Крем SPF', show: false }, auth);
    assert.equal(c.json.status, 'draft');
    const noPhoto = await call('POST', '/api/staff/products', { name: 'Без фото', category: full.category, type: full.type, price: 100, show: false }, auth);
    const bad = await call('POST', `/api/staff/products/${noPhoto.json.id}/active`, { active: true }, auth);
    assert.equal(bad.status, 400);
    assert.match(bad.json.error, /фото/);
    const on = await call('POST', `/api/staff/products/${c.json.id}/active`, { active: true }, auth);
    assert.equal(on.status, 200, JSON.stringify(on.json));
    const me = members.find((m) => m.phone === '77771234567');
    assert.equal(on.json.status, me.canPublish ? 'shown' : 'review');
    me.canPublish = true;
    const on2 = await call('POST', `/api/staff/products/${c.json.id}/active`, { active: true }, auth);
    assert.equal(on2.json.status, 'shown');
    const off = await call('POST', `/api/staff/products/${c.json.id}/active`, { active: false }, auth);
    assert.equal(off.json.status, 'removed', 'снятый с продажи — не черновик, а «Снято с продажи»');
    assert.equal(products.find((p) => p.id === c.json.id).shopActive, false);
    const removedList = await call('GET', '/api/staff/products?status=removed', undefined, auth);
    assert.deepEqual(removedList.json.products.map((p: Row) => p.id), [c.json.id]);
    assert.equal(removedList.json.counts.removed, 1);
    const drafts = await call('GET', '/api/staff/products?status=draft', undefined, auth);
    assert.ok(!drafts.json.products.some((p: Row) => p.id === c.json.id));
    const back = await call('POST', `/api/staff/products/${c.json.id}/active`, { active: true }, auth);
    assert.equal(back.json.status, 'shown', 'обратно в продажу');
    assert.equal(products.find((p) => p.id === c.json.id).shopRemovedAt, null);
    const none = await call('POST', '/api/staff/products/nope/active', { active: false }, auth);
    assert.equal(none.status, 404);
  });

  test('владелец добавляет сотрудника: номер приводится к 7XXXXXXXXXX, дубль — 409, в списке номер скрыт', async () => {
    const r = await call('POST', '/api/staff-admin', { name: 'Айгерим', phone: '8 (701) 555-12-34' }, { authorization: BASIC });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    assert.equal(members[1].phone, '77015551234');
    assert.equal(r.json.phone, '+7 701 *** 12 34');
    const dup = await call('POST', '/api/staff-admin', { name: 'Ещё', phone: '+77015551234' }, { authorization: BASIC });
    assert.equal(dup.status, 409);
  });
});
