/**
 * Вход через WhatsApp: приложение берёт код → покупатель шлёт его нам в WhatsApp → вебхук Meta (с подписью)
 * подтверждает вход → приложение по requestId получает ok. БД и Graph API — заглушки.
 */
import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHmac, randomBytes } from 'node:crypto';

const APP_KEY = randomBytes(8).toString('hex');
const APP_SECRET = randomBytes(16).toString('hex');
process.env.DATABASE_URL = 'postgresql://stub:stub@127.0.0.1:1/none';
process.env.SHOP_APP_KEY = APP_KEY;
process.env.ADMIN_USER = 'admin-test';
process.env.ADMIN_PASSWORD = randomBytes(12).toString('hex');
process.env.WHATSAPP_VERIFY_TOKEN = 'verify-me-123';

type Row = Record<string, any>;
let logins: Row[] = [];
const match = (r: Row, w: Row) => Object.entries(w).every(([k, v]) => {
  if (v && typeof v === 'object' && !(v instanceof Date)) {
    if ('gt' in v) return r[k] > v.gt;
    if ('gte' in v) return r[k] >= v.gte;
  }
  return r[k] === v;
});
const stub: Row = {
  shopWaLogin: {
    count: async (a: Row) => logins.filter((r) => match(r, a.where)).length,
    findFirst: async (a: Row) => { const l = logins.filter((r) => match(r, a.where)); return l.length ? { ...l[l.length - 1] } : null; },
    findUnique: async (a: Row) => { const r = logins.find((x) => x.id === a.where.id); return r ? { ...r } : null; },
    create: async (a: Row) => { const r = { createdAt: new Date(), confirmedAt: null, ...a.data }; logins.push(r); return { ...r }; },
    update: async (a: Row) => { const r = logins.find((x) => x.id === a.where.id)!; Object.assign(r, a.data); return { ...r }; },
    delete: async (a: Row) => { logins = logins.filter((x) => x.id !== a.where.id); return {}; },
  },
};
class StubPrismaClient {
  constructor() {
    return new Proxy(this, { get(_t, key) { if (key === 'then') return undefined; if (key in stub) return stub[key as string]; return new Proxy({}, { get: () => async () => [] }); } });
  }
}
const prismaPath = require.resolve('@prisma/client');
require.cache[prismaPath] = { id: prismaPath, filename: prismaPath, loaded: true, exports: { PrismaClient: StubPrismaClient, Prisma: {} } } as any;
// eslint-disable-next-line @typescript-eslint/no-var-requires
const app = require('../src/expressApp').default;

let replies: Row[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (async (url: any, init?: any) => {
  if (String(url).startsWith('https://graph.facebook.com/')) { replies.push({ url: String(url), body: JSON.parse(init.body) }); return new Response('{}', { status: 200 }); }
  return realFetch(url, init);
}) as typeof fetch;

let port = 0;
let server: http.Server;
function req(method: string, path: string, body?: unknown, headers: Row = {}): Promise<{ status: number; text: string; json: any }> {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? '' : JSON.stringify(body);
    const r = http.request({ host: '127.0.0.1', port, method, path, headers: { 'x-app-key': APP_KEY, 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(payload)), ...headers } }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => { const text = Buffer.concat(chunks).toString('utf8'); let json: any = null; try { json = JSON.parse(text); } catch { /* */ } resolve({ status: res.statusCode ?? 0, text, json }); });
    });
    r.on('error', reject);
    if (payload) r.write(payload);
    r.end();
  });
}
const metaMessage = (from: string, text: string) => ({ object: 'whatsapp_business_account', entry: [{ changes: [{ value: { metadata: { phone_number_id: 'PNID' }, messages: [{ from, type: 'text', text: { body: text } }] } }] }] });
const signed = (body: unknown, secret = APP_SECRET) => {
  const raw = JSON.stringify(body);
  return { 'x-hub-signature-256': 'sha256=' + createHmac('sha256', secret).update(raw).digest('hex') };
};

before(async () => { server = http.createServer(app); await new Promise<void>((r) => server.listen(0, '127.0.0.1', r)); port = (server.address() as any).port; });
after(() => new Promise<void>((r) => server.close(() => r())));
beforeEach(() => {
  logins = []; replies = [];
  process.env.WHATSAPP_LOGIN_NUMBER = '77071234567';
  process.env.WHATSAPP_APP_SECRET = APP_SECRET;
  process.env.WHATSAPP_TOKEN = 'tok';
});

describe('Вход через WhatsApp', () => {
  test('выключено, пока нет номера/секрета — кнопки нет, start 503', async () => {
    delete process.env.WHATSAPP_APP_SECRET;
    const c = await req('GET', '/api/shop/auth/wa/config');
    assert.equal(c.json.enabled, false);
    const s = await req('POST', '/api/shop/auth/wa/start', { phone: '+7 701 111 22 33' });
    assert.equal(s.status, 503);
  });

  test('Meta проверяет адрес вебхука verify token-ом', async () => {
    const ok = await req('GET', '/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=verify-me-123&hub.challenge=777');
    assert.equal(ok.status, 200);
    assert.equal(ok.text, '777');
    const bad = await req('GET', '/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=nope&hub.challenge=777');
    assert.equal(bad.status, 403);
  });

  test('полный вход: start → сообщение с того же номера → check ok (один раз)', async () => {
    const s = await req('POST', '/api/shop/auth/wa/start', { phone: '8 701 111 22 33' });
    assert.equal(s.status, 200, s.text);
    assert.match(s.json.link, /^https:\/\/wa\.me\/77071234567\?text=/);
    assert.match(decodeURIComponent(s.json.link), new RegExp(s.json.code));
    const pending = await req('POST', '/api/shop/auth/wa/check', { requestId: s.json.requestId });
    assert.equal(pending.json.status, 'pending');
    const msg = metaMessage('77011112233', `Мой код входа в My Market: ${s.json.code}`);
    const w = await req('POST', '/api/whatsapp/webhook', msg, signed(msg));
    assert.equal(w.status, 200);
    assert.match(replies[0].body.text.body, /Номер подтверждён/);
    assert.match(replies[0].url, /PNID\/messages$/);
    const done = await req('POST', '/api/shop/auth/wa/check', { requestId: s.json.requestId });
    assert.deepEqual([done.json.ok, done.json.phone], [true, '77011112233']);
    const again = await req('POST', '/api/shop/auth/wa/check', { requestId: s.json.requestId });
    assert.equal(again.json.ok, false, 'подтверждение срабатывает один раз');
  });

  test('код с ЧУЖОГО номера не подтверждает вход', async () => {
    const s = await req('POST', '/api/shop/auth/wa/start', { phone: '77011112233' });
    const msg = metaMessage('77019999999', `Мой код входа в My Market: ${s.json.code}`);
    await req('POST', '/api/whatsapp/webhook', msg, signed(msg));
    assert.match(replies[0].body.text.body, /другого номера/);
    const c = await req('POST', '/api/shop/auth/wa/check', { requestId: s.json.requestId });
    assert.equal(c.json.status, 'pending');
  });

  test('без верной подписи Meta вебхук отклоняется и ничего не подтверждает', async () => {
    const s = await req('POST', '/api/shop/auth/wa/start', { phone: '77011112233' });
    const msg = metaMessage('77011112233', `код ${s.json.code}`);
    const w = await req('POST', '/api/whatsapp/webhook', msg, signed(msg, 'wrong-secret'));
    assert.equal(w.status, 401);
    const w2 = await req('POST', '/api/whatsapp/webhook', msg);
    assert.equal(w2.status, 401);
    const c = await req('POST', '/api/shop/auth/wa/check', { requestId: s.json.requestId });
    assert.equal(c.json.status, 'pending');
  });

  test('не чаще 5 попыток за 10 минут на номер', async () => {
    for (let i = 0; i < 5; i++) assert.equal((await req('POST', '/api/shop/auth/wa/start', { phone: '77011112233' })).status, 200);
    assert.equal((await req('POST', '/api/shop/auth/wa/start', { phone: '77011112233' })).status, 429);
  });
});
