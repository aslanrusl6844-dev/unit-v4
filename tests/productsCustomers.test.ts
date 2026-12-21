import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.DATABASE_URL = 'postgresql://stub:stub@127.0.0.1:1/none';
type Row = Record<string, any>;
const NOW = new Date('2026-12-21T08:00:00Z');
const orders: Row[] = [
  { phone: '77011112233', customerName: 'Жанар', city: 'Алматы', total: 10000, status: 'delivered', createdAt: new Date('2026-12-10T05:00:00Z'), number: '1001', items: JSON.stringify([{ sku: 'A', quantity: 2 }, { sku: 'B', quantity: 1 }]), comment: null },
  { phone: '77011112233', customerName: 'Жанар', city: 'Алматы', total: 5000, status: 'paid', createdAt: new Date('2026-12-20T05:00:00Z'), number: '1002', items: JSON.stringify([{ sku: 'A', quantity: 1 }]), comment: null },
  { phone: '77019998877', customerName: 'Самат', city: 'Астана', total: 3000, status: 'cancelled', createdAt: new Date('2026-12-19T05:00:00Z'), number: '1003', items: '[]', comment: null },
  { phone: '77020000000', customerName: 'Ерлан', city: 'Алматы', total: 7000, status: 'delivered', createdAt: new Date('2026-09-01T05:00:00Z'), number: '0900', items: JSON.stringify([{ sku: 'C', quantity: 1 }]), comment: null },
];
const stub: Row = {
  shopReview: { groupBy: async () => [{ sku: 'A', _count: { sku: 3 }, _avg: { rating: 4.666 } }] },
  shopOrder: {
    findMany: async (a: Row) => orders.filter((o) => (!a.where.status || a.where.status.in.includes(o.status)) && (!a.where.createdAt || o.createdAt >= a.where.createdAt.gte))
      .sort((x, y) => +y.createdAt - +x.createdAt),
  },
  wowMembership: { findMany: async () => [{ phone: '77011112233', endsAt: new Date('2027-01-10T00:00:00Z') }] },
};
class StubPrismaClient { constructor() { return new Proxy(this, { get: (_t, k) => (k === 'then' ? undefined : k in stub ? stub[k as string] : new Proxy({}, { get: () => async () => [] })) }); } }
const prismaPath = require.resolve('@prisma/client');
require.cache[prismaPath] = { id: prismaPath, filename: prismaPath, loaded: true, exports: { PrismaClient: StubPrismaClient, Prisma: {} } } as any;
// eslint-disable-next-line @typescript-eslint/no-var-requires
const svc = require('../src/services/shopOverview.service');

test('товары: отзывы по sku и продано за 30 дней', async () => {
  const p = await svc.productsOverview(NOW);
  assert.deepEqual(p.reviews.A, { count: 3, avg: 4.7 });
  assert.deepEqual(p.sold30, { A: 3, B: 1 });
});

test('покупатели: заказы, сумма оплаченных, повторные, новые, «Вау»', async () => {
  const c = await svc.customersOverview(NOW);
  assert.deepEqual(c.totals, { customers: 3, buyers: 2, repeat: 1, newIn30: 2, wow: 1, avgSum: 11000 });
  const zh = c.customers[0];
  assert.equal(zh.name, 'Жанар');
  assert.equal(zh.orders, 2);
  assert.equal(zh.sum, 15000);
  assert.equal(zh.lastNumber, '1002');
  assert.ok(zh.wowUntil);
  const sa = c.customers.find((x: Row) => x.phone === '77019998877');
  assert.equal(sa.sum, 0);
  assert.equal(sa.cancelled, 1);
});
