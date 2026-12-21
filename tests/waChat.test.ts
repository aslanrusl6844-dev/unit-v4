import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.DATABASE_URL = 'postgresql://stub:stub@127.0.0.1:1/none';
type Row = Record<string, any>;
const db: Row[] = [];
let seq = 0;
const match = (m: Row, w: Row = {}) => Object.entries(w).every(([k, v]) => {
  if (v && typeof v === 'object' && !(v instanceof Date)) {
    if ('in' in v) return (v as any).in.includes(m[k]);
    return true;
  }
  return m[k] === v;
});
const stub: Row = {
  waMessage: {
    create: async ({ data }: Row) => {
      if (data.waId && db.some((m) => m.waId === data.waId)) throw Object.assign(new Error('dup'), { code: 'P2002' });
      const row = { id: `m${++seq}`, kind: 'text', system: false, readAt: null, status: null, error: null, sentBy: null, name: null, mediaId: null, mimeType: null, createdAt: new Date(), ...data };
      db.push(row); return row;
    },
    findUnique: async ({ where }: Row) => db.find((m) => m.waId === where.waId) ?? null,
    update: async ({ where, data }: Row) => Object.assign(db.find((m) => m.id === where.id)!, data),
    updateMany: async ({ where, data }: Row) => { const r = db.filter((m) => match(m, where)); r.forEach((m) => Object.assign(m, data)); return { count: r.length }; },
    findMany: async ({ where }: Row) => db.filter((m) => match(m, where)).sort((a, b) => b.createdAt - a.createdAt),
    findFirst: async ({ where }: Row) => db.filter((m) => match(m, where)).sort((a, b) => b.createdAt - a.createdAt)[0] ?? null,
    count: async ({ where }: Row) => db.filter((m) => match(m, where)).length,
  },
  shopOrder: {
    groupBy: async () => [{ phone: '77011112233', _count: { phone: 2 } }],
    findMany: async () => [{ id: 'o1', number: '1051', status: 'paid', total: 15990, createdAt: new Date(), city: 'Алматы' }],
  },
  courier: { findMany: async ({ where }: Row) => (where.phone.in.includes('77019998877') ? [{ phone: '77019998877', name: 'Нурлан' }] : []) },
  creator: { findMany: async () => [] },
  yardShop: { findMany: async () => [] },
};
class StubPrismaClient { constructor() { return new Proxy(this, { get: (_t, k) => (k === 'then' ? undefined : k in stub ? stub[k as string] : new Proxy({}, { get: () => async () => [] })) }); } }
const prismaPath = require.resolve('@prisma/client');
require.cache[prismaPath] = { id: prismaPath, filename: prismaPath, loaded: true, exports: { PrismaClient: StubPrismaClient, Prisma: {} } } as any;
// eslint-disable-next-line @typescript-eslint/no-var-requires
const svc = require('../src/services/waChat.service');

const NOW = new Date('2026-12-21T08:00:00Z');
const hook = (messages: Row[], contacts: Row[] = [], statuses: Row[] = []) => ({ entry: [{ changes: [{ value: { metadata: { phone_number_id: '1' }, contacts, messages, statuses } }] }] });
const ts = (d: string) => String(Math.floor(new Date(d).getTime() / 1000));

test('вебхук: текст, фото, код входа (служебный), повтор не дублируется', async () => {
  const body = hook([
    { id: 'wamid.1', from: '77011112233', timestamp: ts('2026-12-21T07:00:00Z'), type: 'text', text: { body: 'Когда привезут?' } },
    { id: 'wamid.2', from: '77011112233', timestamp: ts('2026-12-21T07:01:00Z'), type: 'image', image: { id: 'MEDIA1', mime_type: 'image/jpeg', caption: 'чек' } },
    { id: 'wamid.3', from: '77019998877', timestamp: ts('2026-12-19T07:00:00Z'), type: 'text', text: { body: 'Мой код входа в My Market: 4821' } },
    { id: 'wamid.4', from: '77019998877', timestamp: ts('2026-12-19T07:05:00Z'), type: 'text', text: { body: 'Техпаспорт отправлю завтра' } },
  ], [{ wa_id: '77011112233', profile: { name: 'Жанар' } }]);
  assert.deepEqual(await svc.recordWaWebhook(body), { saved: 4, statuses: 0 });
  assert.deepEqual(await svc.recordWaWebhook(body), { saved: 0, statuses: 0 });
  assert.equal(db.find((m) => m.waId === 'wamid.3').system, true);
  assert.equal(db.find((m) => m.waId === 'wamid.2').mediaId, 'MEDIA1');
});

test('список диалогов: имя, непрочитанные, окно 24 ч, кто это; служебные скрыты', async () => {
  const t = await svc.waThreads('', NOW);
  assert.equal(t.length, 2);
  const zh = t.find((x: Row) => x.phone === '77011112233');
  assert.equal(zh.name, 'Жанар');
  assert.equal(zh.unread, 2);
  assert.equal(zh.windowOpen, true);
  assert.equal(zh.orders, 2);
  assert.equal(zh.last.text, '📷 чек');
  const nu = t.find((x: Row) => x.phone === '77019998877');
  assert.equal(nu.windowOpen, false);
  assert.deepEqual(nu.roles, ['курьер Нурлан']);
  assert.equal(nu.last.text, 'Техпаспорт отправлю завтра');
  assert.equal((await svc.waThreads('жан', NOW)).length, 1);
});

test('переписка отмечает прочитанным; ответ: в окне — уходит, вне окна — 409; статусы только вперёд', async () => {
  process.env.WHATSAPP_TOKEN = 'test-token';
  const th = await svc.waThread('77011112233', NOW);
  assert.equal(th.messages.length, 2);
  assert.equal(th.windowOpen, true);
  assert.equal((await svc.waThreads('', NOW)).find((x: Row) => x.phone === '77011112233').unread, 0);

  let sent: Row | null = null;
  const fakeFetch = async (url: string, init: Row) => { sent = { url, body: JSON.parse(init.body) }; return { ok: true, status: 200, json: async () => ({ messages: [{ id: 'wamid.out1' }] }) }; };
  const m = await svc.sendWaText('77011112233', 'Курьер уже в пути 🚗', 'admin', fakeFetch, NOW);
  assert.equal(m.waId, 'wamid.out1');
  assert.equal((sent as any).body.to, '77011112233');
  assert.equal((sent as any).body.text.body, 'Курьер уже в пути 🚗');
  await assert.rejects(svc.sendWaText('77019998877', 'Привет', 'admin', fakeFetch, NOW), /24 часов/);

  await svc.recordWaWebhook(hook([], [], [{ id: 'wamid.out1', status: 'read' }]));
  await svc.recordWaWebhook(hook([], [], [{ id: 'wamid.out1', status: 'delivered' }]));
  assert.equal(db.find((x) => x.waId === 'wamid.out1').status, 'read');

  const bad = async () => ({ ok: false, status: 400, json: async () => ({ error: { message: 'Recipient not in allowed list' } }) });
  await assert.rejects(svc.sendWaText('77011112233', 'x', 'admin', bad, NOW), /не принял сообщение: Recipient/);
});

test('разбор типов сообщений', () => {
  assert.deepEqual(svc.parseWaMessage({ type: 'location', location: { latitude: 43.2, longitude: 76.9, name: 'Дом' } }).text, '📍 Дом · 43.2,76.9');
  assert.equal(svc.parseWaMessage({ type: 'audio', audio: { id: 'A1', mime_type: 'audio/ogg' } }).mediaId, 'A1');
  assert.equal(svc.parseWaMessage({ type: 'unsupported' }).kind, 'other');
});
