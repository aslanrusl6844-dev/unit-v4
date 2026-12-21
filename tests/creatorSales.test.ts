import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.DATABASE_URL = 'postgresql://stub:stub@127.0.0.1:1/none';
type Row = Record<string, any>;
const streams = [{ id: 's1', creatorId: 'c1' }, { id: 's9', creatorId: 'cOff' }];
const creators = [{ id: 'c1', percent: 10, active: true }, { id: 'c2', percent: 12, active: true }, { id: 'cOff', percent: 8, active: false }];
const stub: Row = {
  liveStream: { findMany: async (a: Row) => streams.filter((s) => a.where.id.in.includes(s.id)) },
  creator: { findMany: async (a: Row) => creators.filter((c) => a.where.id.in.includes(c.id)) },
};
class StubPrismaClient { constructor() { return new Proxy(this, { get: (_t, k) => (k === 'then' ? undefined : k in stub ? stub[k as string] : new Proxy({}, { get: () => async () => [] })) }); } }
const prismaPath = require.resolve('@prisma/client');
require.cache[prismaPath] = { id: prismaPath, filename: prismaPath, loaded: true, exports: { PrismaClient: StubPrismaClient, Prisma: {} } } as any;
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { attributeItems, summarizeCreatorSales, almatyDay } = require('../src/services/creatorSales.service');

const it = (sku: string, extra: Row = {}) => ({ sku, name: 'Товар ' + sku, price: 1000, quantity: 2, ...extra });

test('пометка из эфира: креатор берётся из эфира, а не из присланного creatorId', async () => {
  const r = await attributeItems([it('A', { liveId: 's1', creatorId: 'c2' })]);
  assert.equal(r.creatorId, 'c1');
  assert.deepEqual(r.items[0], { sku: 'A', name: 'Товар A', price: 1000, quantity: 2, creatorId: 'c1', creatorPct: 10, liveId: 's1' });
});

test('видео креатора: проверенный creatorId; выключенный креатор и неизвестный эфир — без пометки', async () => {
  const r = await attributeItems([it('A', { creatorId: 'c2' }), it('B', { liveId: 's9' }), it('C', { liveId: 'nope', creatorId: 'ghost' }), it('D')]);
  assert.equal(r.creatorId, 'c2');
  assert.equal(r.items[0].creatorPct, 12);
  for (const x of r.items.slice(1)) { assert.equal(x.creatorId, undefined); assert.equal(x.liveId, undefined); }
});

test('без пометок — БД не нужна, поля убираются', async () => {
  const r = await attributeItems([it('A', { liveId: '', creatorId: null })]);
  assert.equal(r.creatorId, null);
  assert.deepEqual(Object.keys(r.items[0]).sort(), ['name', 'price', 'quantity', 'sku']);
});

test('сводка по дням Алматы: выручка, доход по проценту на момент покупки, эфиры', () => {
  const orders = [
    { createdAt: new Date('2026-12-11T18:30:00Z'), items: JSON.stringify([{ name: 'Мист', price: 4795, quantity: 2, creatorId: 'c1', creatorPct: 10 }, { name: 'Крем', price: 3900, quantity: 1 }]) }, // 23:30 Алматы 11.12
    { createdAt: new Date('2026-12-11T19:30:00Z'), items: JSON.stringify([{ name: 'Мист', price: 4795, quantity: 1, creatorId: 'c1', creatorPct: 10 }]) }, // 00:30 Алматы 12.12
    { createdAt: new Date('2026-12-12T08:00:00Z'), items: 'битый json' },
  ];
  const lives = [{ id: 's1', creatorId: 'c1', title: 'Мисты', startedAt: new Date('2026-12-11T15:00:00Z'), peakViewers: 340 }];
  const m = summarizeCreatorSales(orders, lives);
  const c = m.get('c1');
  assert.deepEqual(c.days['2026-12-11'].items, [{ name: 'Мист', qty: 2, sum: 9590 }]);
  assert.equal(c.days['2026-12-11'].income, 959);
  assert.equal(c.days['2026-12-11'].lives[0].peakViewers, 340);
  assert.equal(c.days['2026-12-12'].revenue, 4795);
  assert.deepEqual(c.total, { orders: 2, revenue: 14385, income: 1439, lives: 1 });
  assert.equal(almatyDay(new Date('2026-12-11T19:30:00Z')), '2026-12-12');
});
