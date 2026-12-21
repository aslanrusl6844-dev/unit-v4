import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.DATABASE_URL = 'postgresql://stub:stub@127.0.0.1:1/none';
type Row = Record<string, any>;
const inRange = (d: Date, w: Row) => (!w.gte || d >= w.gte) && (!w.lte || d <= w.lte);
const orders: Row[] = [
  { number: '1', total: 10000, status: 'delivered', createdAt: new Date('2026-12-10T05:00:00Z'), paidAt: new Date('2026-12-10T06:00:00Z'), creatorId: 'c1', comment: null, customerName: 'А' },
  { number: '2', total: 5000, status: 'pending_payment', createdAt: new Date('2026-12-11T05:00:00Z'), paidAt: null, creatorId: null, comment: null },
  { number: '3', total: 99999, status: 'paid', createdAt: new Date('2026-12-11T05:00:00Z'), paidAt: new Date('2026-12-11T06:00:00Z'), creatorId: null, comment: '🧪 ТЕСТ — проверка' },
  { number: '4', total: 3000, status: 'paid', createdAt: new Date('2026-12-03T05:00:00Z'), paidAt: new Date('2026-12-03T06:00:00Z'), creatorId: null, comment: null }, // прошлый период
];
const isTest = (o: Row) => typeof o.comment === 'string' && o.comment.startsWith('🧪 ТЕСТ');
const stub: Row = {
  shopOrder: {
    findMany: async (a: Row) => orders.filter((o) => {
      const w = a.where;
      if (w.status?.in && !w.status.in.includes(o.status)) return false;
      if (typeof w.status === 'string' && o.status !== w.status) return false;
      if (w.status?.not && o.status === w.status.not) return false;
      if (w.paidAt && (!o.paidAt || !inRange(o.paidAt, w.paidAt))) return false;
      if (w.createdAt && !inRange(o.createdAt, w.createdAt)) return false;
      if (w.OR && isTest(o)) return false;
      return true;
    }),
  },
  courierPayout: {
    findMany: async () => [{ amount: 1500, status: 'paid', paidAt: new Date('2026-12-10T10:00:00Z'), createdAt: new Date('2026-12-10T09:00:00Z'), courier: { name: 'Данияр' } }],
    aggregate: async () => ({ _sum: { amount: 3000 }, _count: { id: 2 } }),
  },
  wowMembership: { findMany: async () => [{ price: 1990, paidAt: new Date('2026-12-12T10:00:00Z'), customerName: 'Б' }] },
  shopReturn: { count: async () => 1 },
  shopEvent: {
    count: async (a: Row) => ({ search: 100, view: 50, cart: 10 } as Row)[a.where.type] / (a.where.createdAt.gte < new Date('2026-12-01T00:00:00Z') ? 2 : 1),
    findMany: async () => [{ query: 'Крем Nivea ', phone: '1' }, { query: 'крем nivea', phone: '2' }, { query: 'зарядка', phone: null }],
  },
  product: { count: async (a: Row) => (a.where.shopStock ? 3 : 40) },
  liveStream: { findMany: async () => [] },
  creator: { findMany: async () => [{ id: 'c1', name: 'Айгерим', percent: 10, active: true }] },
};
class StubPrismaClient { constructor() { return new Proxy(this, { get: (_t, k) => (k === 'then' ? undefined : k in stub ? stub[k as string] : new Proxy({}, { get: () => async () => [] })) }); } }
const prismaPath = require.resolve('@prisma/client');
require.cache[prismaPath] = { id: prismaPath, filename: prismaPath, loaded: true, exports: { PrismaClient: StubPrismaClient, Prisma: {} } } as any;
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { financeOverview, funnelOverview, rangeOf } = require('../src/services/shopOverview.service');

test('период по Алматы и такой же прошлый период', () => {
  const r = rangeOf('2026-12-07', '2026-12-13');
  assert.equal(r.since.toISOString(), '2026-12-06T19:00:00.000Z');
  assert.equal(r.days, 7);
  assert.equal(r.prevSince.toISOString(), '2026-11-29T19:00:00.000Z');
  assert.throws(() => rangeOf('2026-12-13', '2026-12-07'));
});

test('финансы: оплаченные без тестовых, «Вау», курьеры, креаторы, остаётся', async () => {
  const f = await financeOverview('2026-12-07', '2026-12-13');
  assert.deepEqual(f.income, { orders: 1, ordersSum: 10000, wow: 1, wowSum: 1990, total: 11990 });
  assert.deepEqual(f.waiting, { orders: 1, sum: 5000 });
  assert.equal(f.costs.couriers, 1500);
  assert.equal(f.net, 11990 - 1500 - f.costs.creators);
  assert.equal(f.payouts.couriersPending, 3000);
  assert.equal(f.history[0].op, 'Подписка «Вау»', 'новые сверху');
  assert.ok(!f.history.some((h: any) => h.amount === 99999), 'тестовый заказ не попал');
});

test('воронка: к прошлому периоду, график по дням, «ищут, но не находят» без регистра', async () => {
  const v = await funnelOverview('2026-12-07', '2026-12-13');
  assert.equal(v.current.search, 100);
  assert.equal(v.previous.search, 50);
  assert.equal(v.current.orders, 2, 'отменённые и тестовые не считаются');
  assert.equal(v.current.revenue, 15000);
  assert.equal(v.current.paid, 1);
  assert.equal(v.current.fromCreators, 1);
  assert.equal(v.previous.orders, 1);
  assert.equal(v.chart.labels.length, 7);
  assert.equal(v.chart.labels[0], '2026-12-07');
  assert.equal(v.chart.current[3], 10000, '10.12 — четвёртый день');
  assert.deepEqual(v.missing[0], { query: 'крем nivea', count: 2, people: 2 });
  assert.deepEqual(v.stock, { active: 40, noStock: 3 });
});
