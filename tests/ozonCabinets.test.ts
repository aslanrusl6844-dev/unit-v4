/**
 * Кабинеты Ozon в «My Market ⌄»: список с сервера, кабинет только из своих ключей,
 * заказы FBS/FBO и сводка. БД и Ozon API — заглушки.
 */
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

process.env.DATABASE_URL = 'postgresql://stub:stub@127.0.0.1:1/none';
type Row = Record<string, any>;
let store: Row | null = { clientId: '3633837', apiKey: 'key-abc' };
const stub: Row = { ozonStore: { findFirst: async () => store } };
class StubPrismaClient {
  constructor() {
    return new Proxy(this, { get(_t, k) { if (k === 'then') return undefined; if (k in stub) return stub[k as string]; return new Proxy({}, { get: () => async () => [] }); } });
  }
}
const prismaPath = require.resolve('@prisma/client');
require.cache[prismaPath] = { id: prismaPath, filename: prismaPath, loaded: true, exports: { PrismaClient: StubPrismaClient, Prisma: {} } } as any;
// eslint-disable-next-line @typescript-eslint/no-var-requires
const svc = require('../src/services/ozonCabinets.service');

const calls: Row[] = [];
globalThis.fetch = (async (url: any, init?: any) => {
  const path = String(url).replace('https://api-seller.ozon.ru', '');
  const client = init?.headers?.['Client-Id'];
  calls.push({ path, client });
  const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
  if (path === '/v1/seller/info') return json({ company: { name: client === '6351066' ? 'AQ JOL' : 'ABC Market' } });
  if (path === '/v3/product/list') { const v = JSON.parse(init.body).filter.visibility; return json({ result: { items: [], total: v === 'ALL' ? 161 : v === 'IN_SALE' ? 144 : 12 } }); }
  if (path === '/v4/posting/fbs/list') return json({ postings: [
    { posting_number: 'A-1', status: 'delivered', in_process_at: '2026-12-10T10:00:00Z', products: [{ offer_id: 'x1', name: 'Мист', quantity: 2, price: '4500.00' }] },
    { posting_number: 'A-2', status: 'awaiting_packaging', in_process_at: '2026-12-20T10:00:00Z', products: [{ offer_id: 'x2', name: 'Крем', quantity: 1, price: { amount: 3900 } }] },
    { posting_number: 'A-3', status: 'cancelled', in_process_at: '2026-12-15T10:00:00Z', products: [{ offer_id: 'x2', name: 'Крем', quantity: 1, price: '3900' }] },
  ], has_next: false, cursor: '' });
  if (path === '/v3/posting/fbo/list') return json({ result: [{ posting_number: 'F-1', status: 'delivering', created_at: '2026-12-18T10:00:00Z', products: [{ offer_id: 'x1', name: 'Мист', quantity: 1, price: '4500' }] }] });
  if (path === '/v1/finance/cash-flow-statement/list') return json({ result: { details: [{ period: { begin: '2026-12-08T00:00:00Z', end: '2026-12-14T00:00:00Z' }, begin_balance_amount: 100, payments: [{ payment: -100 }], end_balance_amount: 1750 }], page_count: 1 } });
  if (path === '/v1/review/count') return json({ total: 3, unprocessed: 1, processed: 2 });
  return new Response('{}', { status: 404 });
}) as typeof fetch;

beforeEach(() => {
  calls.length = 0;
  store = { clientId: '3633837', apiKey: 'key-abc' };
  process.env.OZON_TRANSFER_TARGET_CLIENT_ID = '6351066';
  process.env.OZON_TRANSFER_TARGET_API_KEY = 'key-aq';
  delete process.env.OZON_TRANSFER_SOURCE_CLIENT_ID;
  delete process.env.OZON_TRANSFER_SOURCE_API_KEY;
  svc.clearCabinetCache();
});

test('список: магазин из «Настроек» — main, кабинет переноса — живые данные; без ключей в ответе', async () => {
  const list = await svc.listOzonCabinets();
  assert.deepEqual(list, [{ id: '3633837', main: true, name: 'ABC Market' }, { id: '6351066', main: false, name: 'AQ JOL' }]);
  assert.ok(!JSON.stringify(list).includes('key-'));
});

test('один и тот же Client-Id не дублируется', async () => {
  process.env.OZON_TRANSFER_TARGET_CLIENT_ID = '3633837';
  assert.equal((await svc.listOzonCabinets()).length, 1);
});

test('чужой Client-Id — 404, запросов в Ozon нет', async () => {
  await assert.rejects(() => svc.cabinetSummary('999', '2026-12-01', '2026-12-21'), (e: any) => e.status === 404);
  assert.equal(calls.filter((c) => c.path !== '/v1/seller/info').length, 0);
});

test('сводка: заказы FBS+FBO, суммы без отменённых, выплаты, отзывы, товары — ключами нужного кабинета', async () => {
  const s: any = await svc.cabinetSummary('6351066', '2026-12-01', '2026-12-21');
  assert.ok(calls.every((c) => c.client === '6351066'), 'все запросы — с ключами AQ JOL');
  assert.equal(s.name, 'AQ JOL');
  assert.equal(s.orders.total, 4);
  assert.equal(s.orders.sum, 9000 + 3900 + 4500);
  assert.equal(s.orders.delivered, 1);
  assert.equal(s.orders.awaitingPackaging, 1);
  assert.equal(s.orders.cancelled, 1);
  assert.equal(s.orders.inWork, 2);
  assert.equal(s.orders.list[0].number, 'A-2', 'новые сверху');
  assert.equal(s.orders.byStatus['FBO:delivering'].label, 'FBO · Доставляется');
  assert.deepEqual(s.products, { all: 161, inSale: 144, emptyStock: 12 });
  assert.equal(s.payouts.owed, 1750);
  assert.equal(s.payouts.paid, 100);
  assert.equal(s.reviews.unprocessed, 1);
  assert.deepEqual(s.errors, []);
});

test('даты проверяются', async () => {
  await assert.rejects(() => svc.cabinetSummary('6351066', '01.12.2026', '2026-12-21'), (e: any) => e.status === 400);
});
