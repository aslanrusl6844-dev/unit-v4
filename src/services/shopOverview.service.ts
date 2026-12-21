import { prisma } from '../db/prisma';
import { creatorSales, almatyDay } from './creatorSales.service';

/**
 * Обзоры новой админки (в стиле Ozon Seller) для My Market:
 *  • financeOverview — деньги за период: оплачено заказов, ждут оплаты, подписка «Вау»,
 *    расходы на курьеров и креаторов, «остаётся вам», к выплате курьерам, история операций;
 *  • funnelOverview — воронка: поиск → просмотр карточки → корзина → заказ → оплата, к прошлому
 *    такому же периоду; график заказов по дням; «ищут в приложении, но не находят».
 * Даты — дни по Алматы (UTC+5), включительно.
 */

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const PAID = ['paid', 'picked', 'in_transit', 'delivered'];
const TEST_MARK = '🧪 ТЕСТ';

export function rangeOf(from: string, to: string) {
  if (!DAY.test(from) || !DAY.test(to) || from > to) throw Object.assign(new Error('Даты в формате ГГГГ-ММ-ДД, «с» не позже «по»'), { status: 400 });
  const since = new Date(from + 'T00:00:00+05:00');
  const till = new Date(to + 'T23:59:59.999+05:00');
  const len = till.getTime() + 1 - since.getTime();
  return { since, till, prevSince: new Date(since.getTime() - len), prevTill: new Date(since.getTime() - 1), days: Math.round(len / 86400_000) };
}

// Заказы проверяющих магазинов приложений не считаем (comment = null — обычный заказ: NOT LIKE на NULL дал бы NULL).
const notTest = { OR: [{ comment: null }, { NOT: { comment: { startsWith: TEST_MARK } } }] };
const sum = (rows: Array<{ total?: number | null; amount?: number | null; price?: number | null }>, k: 'total' | 'amount' | 'price') =>
  Math.round(rows.reduce((a, r) => a + Number((r as any)[k] ?? 0), 0));

export async function financeOverview(from: string, to: string) {
  const { since, till } = rangeOf(from, to);
  const [paid, waiting, couriers, courierPending, wow, creators, returns] = await Promise.all([
    prisma.shopOrder.findMany({ where: { status: { in: PAID }, paidAt: { gte: since, lte: till }, ...notTest }, select: { number: true, total: true, paidAt: true, customerName: true } }),
    prisma.shopOrder.findMany({ where: { status: 'pending_payment', createdAt: { gte: since, lte: till }, ...notTest }, select: { total: true } }),
    prisma.courierPayout.findMany({ where: { createdAt: { gte: since, lte: till } }, select: { amount: true, status: true, paidAt: true, createdAt: true, courier: { select: { name: true } } } }),
    prisma.courierPayout.aggregate({ where: { status: 'pending' }, _sum: { amount: true }, _count: { id: true } }),
    prisma.wowMembership.findMany({ where: { paidAt: { gte: since, lte: till }, status: { notIn: ['pending_payment', 'refunded'] } }, select: { price: true, paidAt: true, customerName: true } }),
    creatorSales(from, to),
    prisma.shopReturn.count({ where: { status: 'approved', reviewedAt: { gte: since, lte: till } } }),
  ]);
  const creatorIncome = creators.creators.reduce((a: number, c: any) => a + c.total.income, 0);
  const paidSum = sum(paid, 'total');
  const wowSum = sum(wow, 'price');
  const courierSum = sum(couriers, 'amount');

  const history = [
    ...paid.map((o) => ({ at: o.paidAt, op: `Оплата заказа № ${o.number}`, who: o.customerName, amount: Math.round(o.total) })),
    ...wow.map((w) => ({ at: w.paidAt, op: 'Подписка «Вау»', who: w.customerName ?? '', amount: Math.round(w.price) })),
    ...couriers.map((c) => ({ at: c.paidAt ?? c.createdAt, op: c.status === 'paid' ? 'Выплата курьеру' : 'Начислено курьеру', who: c.courier?.name ?? '', amount: -Math.round(c.amount) })),
  ].filter((h) => h.at).sort((a, b) => new Date(b.at as Date).getTime() - new Date(a.at as Date).getTime()).slice(0, 60);

  return {
    from, to,
    income: { orders: paid.length, ordersSum: paidSum, wow: wow.length, wowSum, total: paidSum + wowSum },
    waiting: { orders: waiting.length, sum: sum(waiting, 'total') },
    costs: { couriers: courierSum, creators: creatorIncome, total: courierSum + creatorIncome },
    net: paidSum + wowSum - courierSum - creatorIncome,
    payouts: { couriersPending: Math.round(courierPending._sum.amount ?? 0), couriersPendingCount: courierPending._count.id, creators: creatorIncome },
    returnsApproved: returns,
    history,
  };
}

export async function funnelOverview(from: string, to: string) {
  const { since, till, prevSince, prevTill, days } = rangeOf(from, to);
  const evCount = (type: string, a: Date, b: Date) => prisma.shopEvent.count({ where: { type: type as any, createdAt: { gte: a, lte: b } } });
  const orderRows = (a: Date, b: Date) => prisma.shopOrder.findMany({ where: { createdAt: { gte: a, lte: b }, status: { not: 'cancelled' }, ...notTest }, select: { total: true, status: true, createdAt: true, creatorId: true } });
  const [cur, prev, zero, noStock, active] = await Promise.all([
    Promise.all([evCount('search', since, till), evCount('view', since, till), evCount('cart', since, till), orderRows(since, till)]),
    Promise.all([evCount('search', prevSince, prevTill), evCount('view', prevSince, prevTill), evCount('cart', prevSince, prevTill), orderRows(prevSince, prevTill)]),
    prisma.shopEvent.findMany({ where: { type: 'search', resultsCount: 0, createdAt: { gte: since, lte: till } }, select: { query: true, phone: true } }),
    prisma.product.count({ where: { shopActive: true, shopArchived: false, sellerId: null, shopStock: { lte: 0 } } }),
    prisma.product.count({ where: { shopActive: true, shopArchived: false, sellerId: null } }),
  ]);
  const pack = ([search, view, cart, orders]: [number, number, number, Array<{ total: number; status: string; createdAt: Date; creatorId: string | null }>]) => {
    const paid = orders.filter((o) => PAID.includes(o.status));
    const revenue = Math.round(orders.reduce((a, o) => a + o.total, 0));
    return {
      search, view, cart,
      orders: orders.length, revenue,
      paid: paid.length, paidSum: Math.round(paid.reduce((a, o) => a + o.total, 0)),
      avgCheck: orders.length ? Math.round(revenue / orders.length) : 0,
      fromCreators: orders.filter((o) => o.creatorId).length,
    };
  };
  const c = pack(cur as any);
  const p = pack(prev as any);

  // График: выручка заказов по дням, текущий и прошлый период (по позиции дня).
  const series = (rows: Array<{ total: number; createdAt: Date }>, start: Date) => {
    const out = Array.from({ length: days }, () => 0);
    for (const r of rows) {
      const i = Math.floor((r.createdAt.getTime() - start.getTime()) / 86400_000);
      if (i >= 0 && i < days) out[i] += Math.round(r.total);
    }
    return out;
  };
  const labels = Array.from({ length: days }, (_, i) => almatyDay(new Date(since.getTime() + i * 86400_000 + 3600_000)));

  const zeroMap = new Map<string, { query: string; count: number; people: Set<string> }>();
  for (const z of zero) {
    const q = String(z.query ?? '').trim().toLowerCase();
    if (!q) continue;
    const e = zeroMap.get(q) ?? { query: q, count: 0, people: new Set<string>() };
    e.count += 1;
    if (z.phone) e.people.add(z.phone);
    zeroMap.set(q, e);
  }
  const missing = [...zeroMap.values()].sort((a, b) => b.count - a.count).slice(0, 15).map((m) => ({ query: m.query, count: m.count, people: m.people.size }));

  return {
    from, to, days,
    current: c, previous: p,
    chart: { labels, current: series((cur as any)[3], since), previous: series((prev as any)[3], prevSince) },
    missing,
    stock: { active, noStock },
  };
}
