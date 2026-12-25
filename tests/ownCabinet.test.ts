/**
 * Кабинеты курьера и креатора: действовать можно только со своего номера, реквизиты и документы ждут «Одобрить»,
 * карта и ИИН наружу скрыты. БД и отправка — заглушки.
 */
import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { bearer, sessions } from './ownToken';

const APP_KEY = randomBytes(8).toString('hex'), ADMIN_PASSWORD = randomBytes(12).toString('hex');
Object.assign(process.env, { DATABASE_URL: 'postgresql://stub:stub@127.0.0.1:1/none', SHOP_APP_KEY: APP_KEY, ADMIN_USER: 'admin-test', ADMIN_PASSWORD, TELEGRAM_BOT_TOKEN: 'T', TELEGRAM_CHAT_IDS: '1' });
type Row = Record<string, any>;
const ME = '77010000001', OTHER = '77010000002', CARD1 = '4111111111111111', CARD2 = '5555555555554444';
const PIC = 'https://demo.public.blob.vercel-storage.com/courier/id/', JSON_NULL = { dbnull: true };
let couriers: Row[], creators: Row[], apps: Row[], capps: Row[], sent: string[];
const clean = (d: Row) => Object.fromEntries(Object.entries(d).map(([k, v]) => [k, v === JSON_NULL ? null : v]));
const table = (rows: () => Row[]) => ({
  findUnique: async (a: Row) => { const r = rows().find((x) => (a.where.id ? x.id === a.where.id : x.phone === a.where.phone)); return r ? { ...r } : null; },
  findMany: async () => rows().map((r) => ({ ...r })),
  update: async (a: Row) => { const r = rows().find((x) => (a.where.id ? x.id === a.where.id : x.phone === a.where.phone))!; Object.assign(r, clean(a.data)); return { ...r }; },
  updateMany: async (a: Row) => { const r = rows().find((x) => x.id === a.where.id && x.pendingChanges?.at === a.where.pendingChanges.equals); if (r) Object.assign(r, clean(a.data)); return { count: r ? 1 : 0 }; },
  upsert: async (a: Row) => { const r = rows().find((x) => x.phone === a.where.phone); if (r) return Object.assign(r, a.update); const n = { id: 'new', active: true, ...a.create }; rows().push(n); return n; },
});
const stub: Row = {
  shopCustomerSession: sessions, courier: table(() => couriers), creator: table(() => creators),
  creatorApplication: table(() => apps), shopCourierApplication: table(() => capps),
  shopCustomerPushToken: { findUnique: async () => null },
};
class StubPrismaClient { constructor() { return new Proxy(this, { get(_t, k) { if (k === 'then') return undefined; return k in stub ? stub[k as string] : new Proxy({}, { get: () => async () => [] }); } }); } }
const prismaPath = require.resolve('@prisma/client');
require.cache[prismaPath] = { id: prismaPath, filename: prismaPath, loaded: true, exports: { PrismaClient: StubPrismaClient, Prisma: { DbNull: JSON_NULL } } } as any;
// eslint-disable-next-line @typescript-eslint/no-var-requires
const app = require('../src/expressApp').default;
globalThis.fetch = (async (_u: any, i?: any) => { sent.push(String(i?.body ?? '')); return new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } }); }) as any;

let port = 0, server: http.Server;
function call(method: string, path: string, body?: unknown, as: string | null | 'admin' = ME): Promise<{ status: number; json: any }> {
  return new Promise((ok, no) => {
    const data = body === undefined ? '' : JSON.stringify(body);
    const h: Row = { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(data)) };
    if (as === 'admin') { h.authorization = `Basic ${Buffer.from(`admin-test:${ADMIN_PASSWORD}`).toString('base64')}`; h.origin = `http://127.0.0.1:${port}`; } else { h['x-app-key'] = APP_KEY; if (as) h.authorization = bearer(as); }
    const r = http.request({ host: '127.0.0.1', port, method, path, headers: h }, (res) => { const c: Buffer[] = []; res.on('data', (x) => c.push(x)); res.on('end', () => { let json: any = null; try { json = JSON.parse(Buffer.concat(c).toString()); } catch { /* */ } ok({ status: res.statusCode ?? 0, json }); }); });
    r.on('error', no); if (data) r.write(data); r.end();
  });
}
before(async () => { server = http.createServer(app); await new Promise<void>((r) => server.listen(0, '127.0.0.1', r)); port = (server.address() as any).port; });
after(() => new Promise<void>((r) => server.close(() => r())));
beforeEach(() => {
  sent = [];
  couriers = [{ id: 'c1', phone: ME, name: 'Иван Иванов', active: true, iin: '000000001234', requisitesType: 'card', requisitesValue: CARD1, address: 'Прописка: А. Живёт: Б', vehicle: 'Пешком', idPhotoUrl: `${PIC}1`, facePhotoUrl: `${PIC}2`, agreeContractAt: new Date(), pendingChanges: null }];
  creators = [{ id: 'k1', phone: ME, name: 'Аня', code: 'MM-AAAAA', percent: 7, active: true, requisitesType: null, requisitesValue: null, pendingChanges: null }];
  apps = [{ id: 'a1', phone: ME, name: 'Аня', city: 'Алматы', status: 'approved', answers: JSON.stringify({ language: 'русский', kids: 'личное' }) }];
  capps = [{ id: 'p1', phone: ME, status: 'approved', iin: '000000001234' }, { id: 'p2', phone: OTHER, status: 'approved', iin: '000000009999' }];
});

describe('только свой номер', () => {
  const acts: Array<[string, string, Row?]> = [
    ['GET', `/api/shop/courier/invite?phone=${ME}`], ['GET', '/api/shop/courier/returns'], ['POST', '/api/shop/courier/returns/x/collect'], ['GET', '/api/shop/courier/profile'],
    ['POST', '/api/shop/courier/register', { courierPhone: ME }], ['POST', '/api/shop/courier/profile', { requisites: CARD2 }], ['POST', '/api/shop/courier/upload-photo'], ['POST', '/api/shop/courier/scan', { courierPhone: ME, barcode: '1' }],
    ['POST', '/api/shop/courier/deliver', { courierPhone: ME, orderNumber: '1', code: '1' }], ['GET', '/api/shop/creator/profile'], ['POST', '/api/shop/creator/profile', { requisites: CARD2 }],
    ['POST', '/api/shop/live/creator/streams/start', { phone: ME, title: 'x', skus: ['1'] }], ['DELETE', `/api/shop/live/creator/videos/1?phone=${ME}`], ['POST', `/api/shop/live/creator/avatar?phone=${ME}`], ['GET', `/api/shop/live/creator/mine?phone=${ME}`],
  ];
  test('без входа — 401 и просьба войти', async () => { for (const [m, p, b] of acts) { const r = await call(m, p, b, null); assert.equal(r.status, 401, p); assert.equal(r.json.reason, 'relogin', p); } });
  test('чужой, зная номер, — отказ', async () => { for (const [m, p, b] of acts.filter((a) => /phone=|hone:/.test(a[1] + JSON.stringify(a[2] ?? {}).replace(/"/g, '')))) assert.equal((await call(m, p, b, OTHER)).status, 403, p); assert.equal(couriers[0].requisitesValue, CARD1); });
  test('возвраты с адресами — только курьеру', async () => { assert.equal((await call('GET', '/api/shop/courier/returns', undefined, OTHER)).status, 403); assert.equal((await call('GET', '/api/shop/courier/returns')).status, 200); });
  test('чужую заявку креатора не переписать', async () => {
    apps[0].status = 'pending'; const body = { phone: ME, name: 'Чужой', city: 'Астана', consentPersonalData: true, consentRules: true, adult: true };
    await call('POST', '/api/shop/creator/apply', body, null); assert.equal(apps[0].name, 'Аня'); await call('POST', '/api/shop/creator/apply', { ...body, name: 'Аня К' }); assert.equal(apps[0].name, 'Аня К');
  });
});

describe('курьер', () => {
  test('данные отдаются со скрытыми картой и ИИН', async () => {
    const r = await call('GET', '/api/shop/courier/profile'), s = JSON.stringify(r.json);
    assert.equal(r.json.requisites, 'Карта •••• 1111'); assert.equal(r.json.iin, '•••• 1234'); assert.ok(!s.includes(CARD1) && !s.includes('000000001234')); assert.deepEqual([r.json.regAddress, r.json.actualAddress, r.json.hasIdPhoto], ['А', 'Б', true]); assert.ok(!s.includes(`${PIC}1`));
  });
  test('адрес и авто — сразу, карта и фото ждут', async () => {
    const r = await call('POST', '/api/shop/courier/profile', { firstName: 'Иван', lastName: 'Иванов', regAddress: 'А', actualAddress: 'В', transport: 'car', carNumber: '777AAA02', requisites: '5555 5555 5555 4444', idPhotoUrl: `${PIC}9` });
    assert.equal(r.json.sent, true); assert.equal(couriers[0].address, 'Прописка: А. Живёт: В'); assert.equal(couriers[0].vehicle, 'Авто 777AAA02'); assert.equal(couriers[0].requisitesValue, CARD1); assert.equal(couriers[0].idPhotoUrl, `${PIC}1`);
    assert.deepEqual(r.json.profile.pending.fields, ['Реквизиты', 'Фото удостоверения']);
    const tg = sent.join(' '); assert.ok(tg.includes('4444') && !tg.includes(CARD2) && !tg.includes(CARD1));
  });
  test('одобрить: применяется; отклонить: остаётся прежнее', async () => {
    await call('POST', '/api/shop/courier/profile', { requisites: CARD2, regAddress: 'Н' });
    let [q] = (await call('GET', '/api/shop-admin/profile-changes', undefined, 'admin')).json; assert.equal(q.kind, 'courier');
    assert.equal((await call('POST', '/api/shop-admin/profile-changes/courier/c1', { at: q.at, approve: false }, 'admin')).status, 200); assert.equal(couriers[0].requisitesValue, CARD1); assert.equal(couriers[0].pendingChanges, null);
    await call('POST', '/api/shop/courier/profile', { requisites: CARD2, regAddress: 'Н' }); [q] = (await call('GET', '/api/shop-admin/profile-changes', undefined, 'admin')).json;
    await call('POST', '/api/shop-admin/profile-changes/courier/c1', { at: q.at, approve: true }, 'admin'); assert.deepEqual([couriers[0].requisitesType, couriers[0].requisitesValue, couriers[0].address], ['card', CARD2, 'Прописка: Н. Живёт: Б']);
    assert.equal((await call('POST', '/api/shop-admin/profile-changes/courier/c1', { at: q.at, approve: true }, 'admin')).status, 409);
  });
  test('запрос изменили, пока вы смотрели, — старый не одобрить', async () => {
    await call('POST', '/api/shop/courier/profile', { requisites: CARD2 }); const [q] = (await call('GET', '/api/shop-admin/profile-changes', undefined, 'admin')).json;
    await new Promise((r) => setTimeout(r, 5)); await call('POST', '/api/shop/courier/profile', { firstName: 'Пётр', lastName: 'Петров' });
    assert.equal((await call('POST', '/api/shop-admin/profile-changes/courier/c1', { at: q.at, approve: true }, 'admin')).status, 409); assert.equal(couriers[0].requisitesValue, CARD1); assert.deepEqual(Object.keys(couriers[0].pendingChanges.set).sort(), ['name', 'requisitesType', 'requisitesValue']);
  });
  test('решение без пароля админки не принять', async () => { assert.equal((await call('GET', '/api/shop-admin/profile-changes', undefined, null)).status, 401); });
  test('опечатка в карте и чужая ссылка на фото — отказ', async () => {
    assert.equal((await call('POST', '/api/shop/courier/profile', { requisites: '4111111111111112' })).status, 400); assert.equal((await call('POST', '/api/shop/courier/profile', { idPhotoUrl: 'https://evil.example/x.jpg' })).status, 400); assert.equal(couriers[0].pendingChanges, null);
  });
  test('первая анкета: ИИН из вакансии; второй раз — через шестерёнку', async () => {
    const f = { courierPhone: OTHER, name: 'Ася', surname: 'К', paymentDetails: '+7 701 000 00 02', iin: '111111111111', regAddress: 'А', actualAddress: 'А', transport: 'walk', carNumber: '', idPhotoUrl: `${PIC}5`, facePhotoUrl: `${PIC}6` };
    const r = await call('POST', '/api/shop/courier/register', f, OTHER); assert.equal(r.status, 201); const c = couriers.find((x) => x.phone === OTHER)!; assert.equal(c.iin, '000000009999'); assert.deepEqual([c.requisitesType, c.requisitesValue], ['kaspi', OTHER]);
    assert.equal((await call('POST', '/api/shop/courier/register', { ...f, paymentDetails: CARD2 }, OTHER)).status, 409); assert.equal(c.requisitesValue, OTHER);
  });
});

describe('креатор', () => {
  test('город сразу, карта и имя ждут; прочие ответы анкеты целы', async () => {
    const r = await call('POST', '/api/shop/creator/profile', { name: 'Аня К', city: 'Астана', interests: ['красота'], requisites: CARD2 });
    assert.equal(r.json.sent, true); assert.equal(apps[0].city, 'Астана'); assert.equal(JSON.parse(apps[0].answers).kids, 'личное'); assert.equal(creators[0].name, 'Аня'); assert.equal(creators[0].requisitesValue, null);
    const [q] = (await call('GET', '/api/shop-admin/profile-changes', undefined, 'admin')).json; await call('POST', '/api/shop-admin/profile-changes/creator/k1', { at: q.at, approve: true }, 'admin');
    assert.deepEqual([creators[0].name, creators[0].requisitesValue, creators[0].percent], ['Аня К', CARD2, 7]); assert.equal((await call('GET', '/api/shop/creator/profile')).json.requisites, 'Карта •••• 4444');
  });
});
