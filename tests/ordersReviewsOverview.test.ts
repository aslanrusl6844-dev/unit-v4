import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.DATABASE_URL = 'postgresql://stub:stub@127.0.0.1:1/none';
type Row = Record<string, any>;
const NOW = new Date('2026-12-21T08:00:00Z'); // 13:00 Алматы
const orders: Row[] = [
  { status: 'paid', total: 5000, city: 'Алматы', createdAt: new Date('2026-12-20T05:00:00Z'), paidAt: new Date('2026-12-20T06:00:00Z'), courierId: null, comment: null },
  { status: 'paid', total: 7000, city: 'Астана', createdAt: new Date('2026-12-21T05:00:00Z'), paidAt: new Date('2026-12-21T06:00:00Z'), courierId: null, comment: null },
  { status: 'in_transit', total: 3000, city: 'Алматы', createdAt: new Date('2026-12-21T03:00:00Z'), courierId: 'k1', comment: null },
  { status: 'picked', total: 3000, city: 'Алматы', createdAt: new Date('2026-12-21T03:00:00Z'), courierId: 'k1', comment: null },
  { status: 'pending_payment', total: 1900, city: 'Алматы', createdAt: new Date('2026-12-21T04:00:00Z'), courierId: null, comment: null },
];
const reviews: Row[] = [
  { id: 'r1', sku: 'A', name: 'Жанар', rating: 5, text: 't', tags: 'стойкий аромат, быстрая доставка', photos: '["https://x/1.jpg"]', video: null, reports: 0, pinned: true, reply: 'Спасибо!', date: new Date('2026-12-20T00:00:00Z') },
  { id: 'r2', sku: 'A', name: 'Самат', rating: 4, text: 't', tags: 'стойкий аромат', photos: null, video: null, reports: 0, pinned: false, reply: null, date: new Date('2026-12-10T00:00:00Z') },
  { id: 'r3', sku: 'B', name: 'Ерлан', rating: 2, text: 't', tags: null, photos: null, video: null, reports: 1, pinned: false, reply: null, date: new Date('2026-10-01T00:00:00Z') },
];
const updates: Row[] = [];
const stub: Row = {
  shopOrder: {
    findMany: async (a: Row) => (a.where.status === 'delivered' ? [{ total: 4000 }] : orders.filter((o) => a.where.status.in.includes(o.status))),
    count: async () => 1,
  },
  yardOrder: { groupBy: async () => [{ status: 'paid', _count: { status: 2 } }, { status: 'accepted', _count: { status: 1 } }] },
  shopReview: {
    findMany: async () => reviews,
    findUnique: async (a: Row) => reviews.find((r) => r.id === a.where.id) ?? null,
    count: async (a: Row) => (a.where.sku === 'B' ? 3 : 1),
    update: async (a: Row) => { updates.push(a); return { ...reviews.find((r) => r.id === a.where.id), ...a.data }; },
  },
  shopQuestion: { findMany: async () => [
    { createdAt: new Date('2026-12-20T00:00:00Z'), answeredAt: new Date('2026-12-20T00:02:00Z'), answeredBy: 'ai' },
    { createdAt: new Date('2026-12-20T00:00:00Z'), answeredAt: new Date('2026-12-20T00:30:00Z'), answeredBy: 'admin' },
    { createdAt: new Date('2026-12-20T00:00:00Z'), answeredAt: null, answeredBy: null },
  ] },
  product: { findMany: async () => [{ sku: 'A', name: 'Мист', shopArticle: '111', images: '["https://x/p.jpg"]' }, { sku: 'B', name: 'Духи', shopArticle: null, images: null }] },
};
class StubPrismaClient { constructor() { return new Proxy(this, { get: (_t, k) => (k === 'then' ? undefined : k in stub ? stub[k as string] : new Proxy({}, { get: () => async () => [] })) }); } }
const prismaPath = require.resolve('@prisma/client');
require.cache[prismaPath] = { id: prismaPath, filename: prismaPath, loaded: true, exports: { PrismaClient: StubPrismaClient, Prisma: {} } } as any;
// eslint-disable-next-line @typescript-eslint/no-var-requires
const svc = require('../src/services/shopOverview.service');

test('заказы: собрать (Алматы/другие города), курьеры, выдано сегодня, Двор', async () => {
  const o = await svc.ordersOverview(NOW);
  assert.deepEqual(o.toAssemble, { count: 2, almaty: 1, other: 1, oldestHours: 26 });
  assert.deepEqual(o.waitingPayment, { count: 1, sum: 1900 });
  assert.equal(o.couriersBusy, 1);
  assert.equal(o.inTransit, 1);
  assert.deepEqual(o.deliveredToday, { count: 1, sum: 4000 });
  assert.deepEqual(o.yard, { waitingPayment: 0, toAccept: 2, inWork: 1 });
});

test('отзывы: средняя, распределение 5→1, о чём пишут, низкие товары, вопросы', async () => {
  const r = await svc.reviewsOverview(30, NOW);
  assert.equal(r.rating.avg, 3.7);
  assert.deepEqual(r.rating.dist, [1, 1, 0, 1, 0]);
  assert.equal(r.rating.recent, 2);
  assert.equal(r.rating.withPhotos, 1);
  assert.equal(r.rating.pinned, 1);
  assert.equal(r.rating.replied, 1);
  assert.deepEqual(r.tags[0], { tag: 'стойкий аромат', count: 2 });
  assert.deepEqual(r.lowProducts.map((p: any) => p.name), ['Духи']);
  assert.deepEqual(r.questions, { total: 3, unanswered: 1, byAi: 1, byAdmin: 1, medianMinutes: 30 });
  assert.equal(r.reviews[0].productName, 'Мист');
  assert.equal(r.reviews[0].productImage, 'https://x/p.jpg');
});

test('закрепление: не больше 3 на товар; ответ: пустой убирает', async () => {
  await assert.rejects(svc.pinReview('r3', true), /уже 3 закреплённых/);
  const p = await svc.pinReview('r2', true);
  assert.equal(p.pinned, true);
  assert.ok(p.pinnedAt instanceof Date);
  const a = await svc.replyReview('r2', '  Спасибо за отзыв  ');
  assert.equal(a.reply, 'Спасибо за отзыв');
  const b = await svc.replyReview('r2', '   ');
  assert.equal(b.reply, null);
  await assert.rejects(svc.replyReview('nope', 'x'), /не найден/);
});
