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

// ---------------------------------------------------------------- Заказы
const almatyDayStart = (now = new Date()) => {
  const t = new Date(now.getTime() + 5 * 3600_000);
  return new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate()) - 5 * 3600_000);
};
const isAlmaty = (city: string | null | undefined) => /алмат|almaty/i.test(String(city ?? ''));

/** Сводка для вкладки «Заказы»: что собрать, кто везёт, что сегодня выдано, что ждёт в Дворе. */
export async function ordersOverview(now = new Date()) {
  const day = almatyDayStart(now);
  const [active, deliveredToday, cancelledToday, yard] = await Promise.all([
    prisma.shopOrder.findMany({ where: { archived: false, status: { in: ['pending_payment', 'paid', 'picked', 'in_transit'] }, ...notTest }, select: { status: true, total: true, city: true, createdAt: true, paidAt: true, courierId: true } }),
    prisma.shopOrder.findMany({ where: { status: 'delivered', deliveredAt: { gte: day }, ...notTest }, select: { total: true } }),
    prisma.shopOrder.count({ where: { status: 'cancelled', updatedAt: { gte: day }, ...notTest } }),
    prisma.yardOrder.groupBy({ by: ['status'], where: { archived: false, status: { in: ['waiting_payment', 'paid', 'accepted', 'at_door'] } }, _count: { status: true } }),
  ]);
  const by = (s: string) => active.filter((o) => o.status === s);
  const paid = by('paid');
  const oldestPaid = paid.reduce<Date | null>((m, o) => { const t = o.paidAt ?? o.createdAt; return !m || t < m ? t : m; }, null);
  const yardCount = (s: string) => (yard as Array<{ status: string; _count: { status: number } }>).find((g) => g.status === s)?._count.status ?? 0;
  return {
    waitingPayment: { count: by('pending_payment').length, sum: Math.round(by('pending_payment').reduce((a, o) => a + o.total, 0)) },
    toAssemble: { count: paid.length, almaty: paid.filter((o) => isAlmaty(o.city)).length, other: paid.filter((o) => !isAlmaty(o.city)).length, oldestHours: oldestPaid ? Math.floor((now.getTime() - oldestPaid.getTime()) / 3600_000) : null },
    picked: by('picked').length,
    inTransit: by('in_transit').length,
    couriersBusy: new Set(active.filter((o) => (o.status === 'picked' || o.status === 'in_transit') && o.courierId).map((o) => o.courierId)).size,
    deliveredToday: { count: deliveredToday.length, sum: Math.round(deliveredToday.reduce((a, o) => a + o.total, 0)) },
    cancelledToday,
    yard: { waitingPayment: yardCount('waiting_payment'), toAccept: yardCount('paid'), inWork: yardCount('accepted') + yardCount('at_door') },
  };
}

// ---------------------------------------------------------------- Отзывы и вопросы
const parsePhotos = (s: string | null) => { try { const a = s ? JSON.parse(s) : []; return Array.isArray(a) ? a : []; } catch { return []; } };

/** Сводка «Отзывы и вопросы»: оценки, распределение, о чём пишут, товары с низкой оценкой, лента отзывов, вопросы. */
export async function reviewsOverview(days = 30, now = new Date()) {
  const since = new Date(now.getTime() - days * 86400_000);
  const [reviews, questions] = await Promise.all([
    prisma.shopReview.findMany({ orderBy: [{ pinned: 'desc' }, { date: 'desc' }], take: 2000 }),
    prisma.shopQuestion.findMany({ where: { hidden: false }, select: { createdAt: true, answeredAt: true, answeredBy: true } }),
  ]);
  const skus = Array.from(new Set(reviews.map((r) => r.sku)));
  const products = skus.length ? await prisma.product.findMany({ where: { OR: [{ sku: { in: skus } }, { shopArticle: { in: skus } }] }, select: { sku: true, name: true, shopArticle: true, images: true } }) : [];
  const nameOf = new Map<string, { name: string; image: string | null }>();
  for (const p of products) {
    let img: string | null = null;
    try { const a = p.images ? JSON.parse(p.images) : []; img = Array.isArray(a) && a.length ? String(a[0]) : null; } catch { img = null; }
    const v = { name: p.name, image: img };
    nameOf.set(p.sku, v); if (p.shopArticle) nameOf.set(p.shopArticle, v);
  }

  const dist = [0, 0, 0, 0, 0];
  for (const r of reviews) if (r.rating >= 1 && r.rating <= 5) dist[r.rating - 1] += 1;
  const avg = reviews.length ? Math.round((reviews.reduce((a, r) => a + r.rating, 0) / reviews.length) * 10) / 10 : null;
  const recent = reviews.filter((r) => r.date >= since);

  const tagCount = new Map<string, number>();
  for (const r of reviews) for (const t of String(r.tags ?? '').split(',').map((x) => x.trim()).filter(Boolean)) tagCount.set(t, (tagCount.get(t) ?? 0) + 1);
  const tags = [...tagCount.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([tag, count]) => ({ tag, count }));

  const perProduct = new Map<string, { sku: string; sum: number; n: number }>();
  for (const r of reviews) {
    const key = nameOf.get(r.sku)?.name ?? r.sku;
    const e = perProduct.get(key) ?? { sku: r.sku, sum: 0, n: 0 };
    e.sum += r.rating; e.n += 1; perProduct.set(key, e);
  }
  const lowProducts = [...perProduct.entries()].map(([name, e]) => ({ name, sku: e.sku, avg: Math.round((e.sum / e.n) * 10) / 10, count: e.n }))
    .filter((p) => p.avg < 4).sort((a, b) => a.avg - b.avg || b.count - a.count).slice(0, 8);

  const answered = questions.filter((q) => q.answeredAt);
  const mins = answered.map((q) => (q.answeredAt!.getTime() - q.createdAt.getTime()) / 60000).filter((m) => m >= 0).sort((a, b) => a - b);
  const median = mins.length ? Math.round(mins[Math.floor(mins.length / 2)]) : null;

  return {
    days,
    rating: { avg, count: reviews.length, dist: dist.reverse(), recent: recent.length, withPhotos: reviews.filter((r) => parsePhotos(r.photos).length || r.video).length, reported: reviews.filter((r) => r.reports > 0).length, replied: reviews.filter((r) => r.reply).length, pinned: reviews.filter((r) => r.pinned).length },
    tags,
    lowProducts,
    questions: { total: questions.length, unanswered: questions.length - answered.length, byAi: answered.filter((q) => q.answeredBy === 'ai').length, byAdmin: answered.filter((q) => q.answeredBy !== 'ai').length, medianMinutes: median },
    reviews: reviews.slice(0, 200).map((r) => ({
      id: r.id, sku: r.sku, productName: nameOf.get(r.sku)?.name ?? r.sku, productImage: nameOf.get(r.sku)?.image ?? null,
      name: r.name, rating: r.rating, text: r.text, textPros: r.textPros, textCons: r.textCons, date: r.date,
      photos: parsePhotos(r.photos), video: r.video, reports: r.reports, pinned: r.pinned, reply: r.reply, replyAt: r.replyAt,
    })),
  };
}

/** Закрепить / открепить отзыв. На одном товаре — не больше 3 закреплённых (как в Ozon: лучшие сверху). */
export async function pinReview(id: string, pinned: boolean) {
  const r = await prisma.shopReview.findUnique({ where: { id } });
  if (!r) throw Object.assign(new Error('Отзыв не найден'), { status: 404 });
  if (pinned && !r.pinned) {
    const already = await prisma.shopReview.count({ where: { sku: r.sku, pinned: true } });
    if (already >= 3) throw Object.assign(new Error('На этом товаре уже 3 закреплённых отзыва — сначала открепите один'), { status: 409 });
  }
  return prisma.shopReview.update({ where: { id }, data: { pinned, pinnedAt: pinned ? new Date() : null } });
}

/** Ответ продавца под отзывом; пустой текст — убрать ответ. */
export async function replyReview(id: string, text: string) {
  const t = String(text ?? '').trim();
  if (t.length > 1000) throw Object.assign(new Error('Ответ длиннее 1000 символов'), { status: 400 });
  const r = await prisma.shopReview.findUnique({ where: { id } });
  if (!r) throw Object.assign(new Error('Отзыв не найден'), { status: 404 });
  return prisma.shopReview.update({ where: { id }, data: { reply: t || null, replyAt: t ? new Date() : null } });
}

// ---------------------------------------------------------------- Товары
type OrderItem = { sku?: string; name?: string; quantity?: number; price?: number };
const parseItems = (s: string): OrderItem[] => { try { const a = JSON.parse(s); return Array.isArray(a) ? a : []; } catch { return []; } };

/** Для списка товаров: отзывы (число, средняя) и продано штук за 30 дней — по sku и артикулу витрины. */
export async function productsOverview(now = new Date()) {
  const since = new Date(now.getTime() - 30 * 86400_000);
  const [reviews, orders] = await Promise.all([
    prisma.shopReview.groupBy({ by: ['sku'], _count: { sku: true }, _avg: { rating: true } }),
    prisma.shopOrder.findMany({ where: { status: { in: PAID }, createdAt: { gte: since }, ...notTest }, select: { items: true } }),
  ]);
  const rev: Record<string, { count: number; avg: number | null }> = {};
  for (const r of reviews as Array<{ sku: string; _count: { sku: number }; _avg: { rating: number | null } }>) {
    rev[r.sku] = { count: r._count.sku, avg: r._avg.rating != null ? Math.round(r._avg.rating * 10) / 10 : null };
  }
  const sold: Record<string, number> = {};
  for (const o of orders) for (const it of parseItems(o.items)) if (it.sku) sold[it.sku] = (sold[it.sku] ?? 0) + Number(it.quantity ?? 1);
  return { reviews: rev, sold30: sold };
}

// ---------------------------------------------------------------- Покупатели
/** Покупатели My Market: по телефону — заказы, сумма, последний заказ, город, подписка «Вау». */
export async function customersOverview(now = new Date()) {
  const [orders, wow] = await Promise.all([
    prisma.shopOrder.findMany({ where: { ...notTest }, select: { phone: true, customerName: true, city: true, total: true, status: true, createdAt: true, number: true }, orderBy: { createdAt: 'desc' } }),
    prisma.wowMembership.findMany({ where: { status: 'active', endsAt: { gt: now } }, select: { phone: true, endsAt: true } }),
  ]);
  const wowBy = new Map(wow.map((w) => [w.phone, w.endsAt]));
  const by = new Map<string, any>();
  for (const o of orders) {
    let c = by.get(o.phone);
    if (!c) { c = { phone: o.phone, name: o.customerName, city: o.city, orders: 0, paidOrders: 0, cancelled: 0, sum: 0, lastAt: o.createdAt, lastNumber: o.number, firstAt: o.createdAt }; by.set(o.phone, c); }
    c.orders += 1;
    if (PAID.includes(o.status)) { c.paidOrders += 1; c.sum += o.total; }
    if (o.status === 'cancelled') c.cancelled += 1;
    if (o.createdAt < c.firstAt) c.firstAt = o.createdAt;
  }
  const d30 = new Date(now.getTime() - 30 * 86400_000);
  const list = [...by.values()].map((c) => ({ ...c, sum: Math.round(c.sum), wowUntil: wowBy.get(c.phone) ?? null, isNew: c.firstAt >= d30 }))
    .sort((a, b) => b.sum - a.sum || +b.lastAt - +a.lastAt);
  const buyers = list.filter((c) => c.paidOrders > 0);
  const totalSum = buyers.reduce((a, c) => a + c.sum, 0);
  return {
    totals: {
      customers: list.length,
      buyers: buyers.length,
      repeat: buyers.filter((c) => c.paidOrders >= 2).length,
      newIn30: list.filter((c) => c.isNew).length,
      wow: wowBy.size,
      avgSum: buyers.length ? Math.round(totalSum / buyers.length) : 0,
    },
    customers: list.slice(0, 1000),
  };
}
