import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomBytes } from 'node:crypto';

process.env.DATABASE_URL = 'postgresql://stub:stub@127.0.0.1:1/none';
process.env.SHOP_APP_KEY = randomBytes(8).toString('hex');
type Row = Record<string, any>;
let sessions: Row[] = [];
const profiles = new Map<string, Row>();
let seq = 0;
const stub: Row = {
  shopCustomerSession: {
    create: async ({ data }: Row) => { const r = { id: `s${++seq}`, createdAt: new Date(), lastUsedAt: null, ...data }; sessions.push(r); return r; },
    findUnique: async ({ where }: Row) => sessions.find((s) => s.tokenHash === where.tokenHash) ?? null,
    update: async ({ where, data }: Row) => Object.assign(sessions.find((s) => s.id === where.id)!, data),
    deleteMany: async ({ where }: Row) => { const n = sessions.length; sessions = sessions.filter((s) => s.phone !== where.phone); return { count: n - sessions.length }; },
  },
  shopCustomerProfile: {
    findUnique: async ({ where }: Row) => profiles.get(where.phone) ?? null,
    upsert: async ({ where, create, update }: Row) => { const cur = profiles.get(where.phone); const r = cur ? { ...cur, ...update, updatedAt: new Date() } : { ...create, updatedAt: new Date() }; profiles.set(where.phone, r); return r; },
    deleteMany: async ({ where }: Row) => ({ count: profiles.delete(where.phone) ? 1 : 0 }),
  },
};
class StubPrismaClient { constructor() { return new Proxy(this, { get: (_t, k) => (k === 'then' ? undefined : k in stub ? stub[k as string] : new Proxy({}, { get: () => async () => [] })) }); } }
const prismaPath = require.resolve('@prisma/client');
require.cache[prismaPath] = { id: prismaPath, filename: prismaPath, loaded: true, exports: { PrismaClient: StubPrismaClient, Prisma: {} } } as any;
// eslint-disable-next-line @typescript-eslint/no-var-requires
const svc = require('../src/services/customerProfile.service');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const app = require('../src/expressApp').default;

function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; json: any }> {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      const payload = body === undefined ? '' : JSON.stringify(body);
      const r = http.request({ host: '127.0.0.1', port, method, path, headers: { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(payload)), 'x-app-key': String(process.env.SHOP_APP_KEY), ...headers } }, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => { server.close(); let json: any = null; try { json = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* */ } resolve({ status: res.statusCode ?? 0, json }); });
      });
      r.on('error', (e) => { server.close(); reject(e); });
      if (payload) r.write(payload);
      r.end();
    });
  });
}

test('токен: выдаётся, в базе только хэш, по нему — телефон; чужой/кривой — null', async () => {
  const t = await svc.issueCustomerToken('77011112233');
  assert.ok(t.length >= 40);
  assert.ok(!sessions.some((s) => s.tokenHash === t), 'открытый токен не хранится');
  assert.equal(await svc.customerFromToken(`Bearer ${t}`), '77011112233');
  assert.equal(await svc.customerFromToken('Bearer ' + 'x'.repeat(43)), null);
  assert.equal(await svc.customerFromToken(undefined), null);
  sessions[0].expiresAt = new Date(Date.now() - 1000);
  assert.equal(await svc.customerFromToken(`Bearer ${t}`), null, 'истёкший');
});

test('профиль: частичное сохранение, проверка email и даты, пол UNSET → пусто', async () => {
  const p1 = await svc.putProfile('77011112233', { firstName: ' Аслан ', email: 'aslan@gmail.com' });
  assert.equal(p1.firstName, 'Аслан');
  const p2 = await svc.putProfile('77011112233', { lastName: 'Тушкеев', birthDate: '01.02.1990', gender: 'MALE' });
  assert.equal(p2.firstName, 'Аслан', 'не присланное поле не стирается');
  assert.equal(p2.email, 'aslan@gmail.com');
  assert.equal(p2.gender, 'MALE');
  await assert.rejects(svc.putProfile('77011112233', { email: 'не-почта' }), /email/);
  await assert.rejects(svc.putProfile('77011112233', { birthDate: '1990-02-01' }), /ДД\.ММ\.ГГГГ/);
  const p3 = await svc.putProfile('77011112233', { gender: 'UNSET', email: '' });
  assert.equal(p3.gender, 'UNSET');
  assert.equal(p3.email, '');
  await assert.rejects(svc.putAvatar('77011112233', 'image/gif', 'AAAA'), /JPEG/);
  await assert.rejects(svc.putAvatar('77011112233', 'image/jpeg', Buffer.alloc(3 * 1024 * 1024).toString('base64')), /2 МБ/);
});

test('маршруты /api/shop/me/*: без токена — 401; с токеном — свой профиль', async () => {
  const anon = await call('GET', '/api/shop/me/profile');
  assert.equal(anon.status, 401);
  const t = await svc.issueCustomerToken('77019998877');
  const put = await call('PUT', '/api/shop/me/profile', { firstName: 'Самат', phone: '77011112233' }, { authorization: `Bearer ${t}` });
  assert.equal(put.status, 200, JSON.stringify(put.json));
  assert.equal(profiles.get('77019998877').firstName, 'Самат', 'телефон из токена, а не из тела');
  assert.equal(profiles.get('77011112233').firstName, 'Аслан');
  const get = await call('GET', '/api/shop/me/profile', undefined, { authorization: `Bearer ${t}` });
  assert.equal(get.json.firstName, 'Самат');
  const bad = await call('PUT', '/api/shop/me/profile', { email: 'x' }, { authorization: `Bearer ${t}` });
  assert.equal(bad.status, 400);
});

test('адреса в аккаунте: сохраняются, не задевают имя, пустой список ≠ «не сохраняли», мусор — 400', async () => {
  const t = await svc.issueCustomerToken('77015556677');
  const h = { authorization: `Bearer ${t}` };
  await call('PUT', '/api/shop/me/profile', { firstName: 'Аслан' }, h);
  assert.equal((await call('GET', '/api/shop/me/profile', undefined, h)).json.addresses, null);
  const home = { id: 'adr-1', label: 'Дом', city: 'Алматы', street: 'Абая', house: '150', flat: '12', lat: 43.2, lng: 76.9, comment: 'лишнее поле' };
  const saved = await call('PUT', '/api/shop/me/profile', { addresses: [home], selectedAddressId: 'adr-1' }, h);
  assert.equal(saved.status, 200);
  assert.equal(saved.json.firstName, 'Аслан');
  assert.equal(saved.json.addresses[0].street, 'Абая');
  assert.equal(saved.json.addresses[0].corpus, '');
  assert.equal('comment' in saved.json.addresses[0], false);
  assert.equal(saved.json.selectedAddressId, 'adr-1');
  // старое приложение шлёт только имя — адреса остаются
  assert.equal((await call('PUT', '/api/shop/me/profile', { firstName: 'А' }, h)).json.addresses.length, 1);
  assert.equal((await call('PUT', '/api/shop/me/profile', { addresses: [{ ...home, house: '' }] }, h)).status, 400);
  assert.deepEqual((await call('PUT', '/api/shop/me/profile', { addresses: [], selectedAddressId: '' }, h)).json.addresses, []);
  assert.equal((await call('PUT', '/api/shop/me/profile', { addresses: [home] })).status, 401);
});
