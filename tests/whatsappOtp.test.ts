/**
 * Код входа В WhatsApp: сервер сам шлёт шаблон authentication (после одобрения шаблона Meta).
 * БД и Graph API — заглушки.
 */
import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { clearGuards, codeOps, guardTable } from './loginTables';

const APP_KEY = randomBytes(8).toString('hex');
process.env.DATABASE_URL = 'postgresql://stub:stub@127.0.0.1:1/none';
process.env.SHOP_APP_KEY = APP_KEY;
process.env.ADMIN_USER = 'admin-test';
process.env.ADMIN_PASSWORD = randomBytes(12).toString('hex');
process.env.WHATSAPP_TOKEN = 'test-wa-token';
process.env.WHATSAPP_LOGIN_NUMBER = '77053561035';
process.env.WHATSAPP_APP_SECRET = 'x'.repeat(32);

type Row = Record<string, any>;
let codes: Row[] = [];
let sends: Row[] = [];
const stub: Row = {
  shopLoginGuard: guardTable,
  shopCustomerPushToken: { findUnique: async () => null },
  shopLoginCode: {
    findUnique: async (a: Row) => { const r = codes.find((x) => x.phone === a.where.phone); return r ? { ...r } : null; },
    upsert: async (a: Row) => {
      const r = codes.find((x) => x.phone === a.where.phone);
      if (r) { Object.assign(r, a.update); return { ...r }; }
      codes.push({ phone: a.where.phone, ...a.create }); return { ...a.create };
    },
    update: async (a: Row) => { const r = codes.find((x) => x.phone === a.where.phone)!; Object.assign(r, a.data); return { ...r }; },
    ...codeOps(() => codes, (l) => { codes = l; }),
    delete: async (a: Row) => { codes = codes.filter((x) => x.phone !== a.where.phone); return {}; },
  },
  shopWaOtpSend: {
    findMany: async (a: Row) => sends.filter((x) => x.phone === a.where.phone && x.createdAt >= a.where.createdAt.gte).sort((p, q) => p.createdAt - q.createdAt),
    count: async (a: Row) => sends.filter((x) => x.createdAt >= a.where.createdAt.gte).length,
    create: async (a: Row) => { const r = { id: `s${sends.length + 1}`, status: null, ...a.data, createdAt: new Date() }; sends.push(r); return r; },
    findUnique: async (a: Row) => sends.find((x) => x.id === a.where.id) ?? null,
    updateMany: async (a: Row) => { const m = sends.filter((x) => x.messageId === a.where.messageId); m.forEach((x) => Object.assign(x, a.data)); return { count: m.length }; },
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

let templateStatus: string | null = 'APPROVED';
let created: Row[] = [];
let messages: Row[] = [];
let sendOk = true;
const realFetch = globalThis.fetch;
globalThis.fetch = (async (url: any, init?: any) => {
  const u = String(url);
  if (u.startsWith('https://graph.facebook.com/')) {
    assert.equal(init?.headers?.Authorization, 'Bearer test-wa-token');
    if (u.includes('/message_templates?')) {
      const data = templateStatus ? [{ name: 'mymarket_login_code', language: 'ru', status: templateStatus }] : [];
      return new Response(JSON.stringify({ data }), { status: 200 });
    }
    if (u.endsWith('/message_templates')) {
      created.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ id: 't1', status: 'PENDING' }), { status: 200 });
    }
    if (u.endsWith('/messages')) {
      messages.push({ url: u, body: JSON.parse(init.body) });
      return sendOk
        ? new Response(JSON.stringify({ messages: [{ id: 'wamid.1' }] }), { status: 200 })
        : new Response(JSON.stringify({ error: { message: 'not a WhatsApp user', code: 131026 } }), { status: 400 });
    }
  }
  if (u === 'https://smsc.kz/sys/send.php') throw new Error('SMS не должно уходить');
  return realFetch(url, init);
}) as typeof fetch;

interface Res { status: number; json: any }
let port = 0;
let server: http.Server;
function call(method: string, path: string, body?: unknown): Promise<Res> {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? '' : JSON.stringify(body);
    const r = http.request({ host: '127.0.0.1', port, method, path, headers: { 'x-app-key': APP_KEY, 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(payload)) } }, (res) => {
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

before(async () => {
  server = http.createServer(app);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  port = (server.address() as any).port;
});
after(() => new Promise<void>((r) => server.close(() => r())));
beforeEach(() => {
  clearGuards(); codes = []; sends = []; created = []; messages = []; sendOk = true; templateStatus = 'APPROVED';
  delete process.env.WHATSAPP_OTP_DAILY_LIMIT;
  otp.resetWaOtpCache();
});

describe('Код входа в WhatsApp', () => {
  test('шаблон одобрен: config.otp = true; код уходит шаблоном на введённый номер и проходит verify-code', async () => {
    const cfg = await call('GET', '/api/shop/auth/wa/config');
    assert.equal(cfg.json.otp, true);
    const r = await call('POST', '/api/shop/auth/request-code', { phone: '+7 777 123 45 67', channel: 'whatsapp' });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.whatsapp, true);
    assert.equal(messages.length, 1);
    const m = messages[0].body;
    assert.equal(m.to, '77771234567');
    assert.equal(m.template.name, 'mymarket_login_code');
    assert.equal(m.template.language.code, 'ru');
    const code = m.template.components[0].parameters[0].text;
    assert.match(code, /^\d{4}$/);
    assert.equal(m.template.components[1].parameters[0].text, code, 'кнопка «Скопировать код» с тем же кодом');
    assert.ok(messages[0].url.includes('/1398249610048581/messages'));
    assert.ok(!JSON.stringify(r.json).includes(code), 'код нельзя возвращать в ответе');
    const v = await call('POST', '/api/shop/auth/verify-code', { phone: '77771234567', code });
    assert.equal(v.status, 200, JSON.stringify(v.json));
  });

  test('тестовый номер (LOGIN_TEST_CODES): по кнопке WhatsApp код всё равно уходит в WhatsApp', async () => {
    process.env.LOGIN_TEST_CODES = '77779998877:1234';
    try {
      const r = await call('POST', '/api/shop/auth/request-code', { phone: '+7 777 999 88 77', channel: 'whatsapp' });
      assert.equal(r.status, 200, JSON.stringify(r.json));
      assert.equal(r.json.whatsapp, true);
      assert.equal(r.json.test, undefined);
      assert.equal(messages.length, 1);
    } finally {
      delete process.env.LOGIN_TEST_CODES;
    }
  });

  test('шаблона нет: сервер сам создаёт его (AUTHENTICATION, ru, кнопка копирования), коды пока не шлёт', async () => {
    templateStatus = null;
    const cfg = await call('GET', '/api/shop/auth/wa/config');
    assert.equal(cfg.json.otp, false);
    assert.equal(created.length, 1);
    assert.equal(created[0].category, 'AUTHENTICATION');
    assert.equal(created[0].language, 'ru');
    assert.equal(created[0].components[2].buttons[0].otp_type, 'COPY_CODE');
    const r = await call('POST', '/api/shop/auth/request-code', { phone: '77771234567', channel: 'whatsapp' });
    assert.equal(r.status, 503);
    assert.equal(r.json.reason, 'wa_disabled');
    assert.equal(messages.length, 0);
  });

  test('не больше 3 кодов на номер в час', async () => {
    const now = Date.now();
    sends = [0, 1, 2].map((i) => ({ phone: '77771234567', createdAt: new Date(now - (50 - i) * 60_000) }));
    const r = await call('POST', '/api/shop/auth/request-code', { phone: '77771234567', channel: 'whatsapp' });
    assert.equal(r.status, 429);
    assert.equal(r.json.reason, 'too_many');
    assert.ok(r.json.retryAfter > 0 && r.json.retryAfter <= 600);
    assert.equal(messages.length, 0);
  });

  test('номер из WA_OTP_NO_LIMIT: лимит «3 в час» не действует, другие номера — как раньше', async () => {
    const now = Date.now();
    process.env.WA_OTP_NO_LIMIT = '8 777 123 45 67, 77009998877';
    try {
      sends = [0, 1, 2].map((i) => ({ phone: '77771234567', createdAt: new Date(now - (50 - i) * 60_000) }));
      const ok = await call('POST', '/api/shop/auth/request-code', { phone: '77771234567', channel: 'whatsapp' });
      assert.equal(ok.status, 200);
      assert.equal(ok.json.whatsapp, true);
      assert.equal(messages.length, 1);
      sends = [0, 1, 2].map((i) => ({ phone: '77015550000', createdAt: new Date(now - (50 - i) * 60_000) }));
      const other = await call('POST', '/api/shop/auth/request-code', { phone: '77015550000', channel: 'whatsapp' });
      assert.equal(other.status, 429);
    } finally {
      delete process.env.WA_OTP_NO_LIMIT;
    }
  });

  test('суточный лимит на всех: при достижении коды в WhatsApp не уходят', async () => {
    process.env.WHATSAPP_OTP_DAILY_LIMIT = '2';
    sends = [{ phone: '77000000001', createdAt: new Date() }, { phone: '77000000002', createdAt: new Date() }];
    const r = await call('POST', '/api/shop/auth/request-code', { phone: '77771234567', channel: 'whatsapp' });
    assert.equal(r.status, 503);
    assert.equal(r.json.reason, 'wa_daily_limit');
    assert.equal(messages.length, 0);
  });

  test('статус доставки: ждём → Meta отказала → failed; чужой id и чужое сообщение ничего не меняют', async () => {
    const { handleWaWebhook } = require('../src/services/whatsappLogin.service');
    const hook = (id: string, status: string) => handleWaWebhook({ entry: [{ changes: [{ value: { statuses: [{ id, status, recipient_id: '77771234567' }] } }] }] });
    const r = await call('POST', '/api/shop/auth/request-code', { phone: '77771234567', channel: 'whatsapp' });
    const id = r.json.deliveryId;
    assert.ok(id);
    const st = async (deliveryId: unknown) => (await call('POST', '/api/shop/auth/code-status', { deliveryId })).json.status;
    assert.equal(await st(id), 'pending');
    await hook('wamid.1', 'sent');
    await hook('wamid.other', 'failed');
    assert.equal(await st(id), 'pending');
    await hook('wamid.1', 'failed');
    assert.equal(await st(id), 'failed');
    assert.equal(await st('unknown'), 'pending');
    assert.equal((await call('POST', '/api/shop/auth/code-status', {})).status, 400);
    await hook('wamid.1', 'read');
    assert.equal(await st(id), 'delivered');
  });

  test('Meta не приняла (нет WhatsApp на номере): 502, код удалён, в лимит не засчитан', async () => {
    sendOk = false;
    const r = await call('POST', '/api/shop/auth/request-code', { phone: '77771234567', channel: 'whatsapp' });
    assert.equal(r.status, 502);
    assert.equal(r.json.reason, 'wa_failed');
    assert.equal(codes.length, 0);
    assert.equal(sends.length, 0);
  });
});
