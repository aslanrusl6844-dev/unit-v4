import { prisma } from '../db/prisma';

/**
 * Продажи креаторов (эфиры и видео My Market Live).
 *
 * Приложение помечает строку заказа эфиром (liveId) и/или креатором (creatorId), если товар
 * положили в корзину из эфира или видео. Сервер пометке не верит на слово: эфир должен
 * существовать (креатор берётся из него), креатор — быть включён. В строку заказа записываются
 * проверенные creatorId / liveId и процент креатора на момент покупки (creatorPct), у заказа —
 * creatorId (первый креатор в заказе) для быстрого отбора. Доход креатора = цена × кол-во × % —
 * по цене позиции в заказе (после скидки «Вау»), без доставки.
 */

export type AttrItem = { sku: string; name: string; price: number; quantity: number; liveId?: string | null; creatorId?: string | null; [k: string]: unknown };

export async function attributeItems<T extends AttrItem>(items: T[]): Promise<{ items: T[]; creatorId: string | null }> {
  const liveIds = [...new Set(items.map((i) => String(i.liveId ?? '').trim()).filter(Boolean))];
  const askedCreators = items.map((i) => String(i.creatorId ?? '').trim()).filter(Boolean);
  if (!liveIds.length && !askedCreators.length) return { items: items.map(stripSource), creatorId: null };

  const streams: Array<{ id: string; creatorId: string }> = liveIds.length
    ? await prisma.liveStream.findMany({ where: { id: { in: liveIds } }, select: { id: true, creatorId: true } })
    : [];
  const streamCreator = new Map(streams.map((s) => [s.id, s.creatorId]));
  const creatorIds = [...new Set([...askedCreators, ...streams.map((s) => s.creatorId)])];
  const creators: Array<{ id: string; percent: number; active: boolean }> = creatorIds.length
    ? await prisma.creator.findMany({ where: { id: { in: creatorIds } }, select: { id: true, percent: true, active: true } })
    : [];
  const byId = new Map(creators.filter((c) => c.active).map((c) => [c.id, c]));

  let first: string | null = null;
  const out = items.map((raw) => {
    const i = stripSource(raw);
    const live = String(raw.liveId ?? '').trim();
    const fromLive = live ? streamCreator.get(live) : undefined;
    const cid = fromLive ?? (String(raw.creatorId ?? '').trim() || undefined);
    const c = cid ? byId.get(cid) : undefined;
    if (!c) return i;
    first = first ?? c.id;
    return { ...i, creatorId: c.id, creatorPct: c.percent, ...(fromLive ? { liveId: live } : {}) } as T;
  });
  return { items: out, creatorId: first };
}

function stripSource<T extends AttrItem>(i: T): T {
  const { liveId: _l, creatorId: _c, ...rest } = i;
  return rest as T;
}

// ---------------------------------------------------------------------

const PAID = ['paid', 'picked', 'in_transit', 'delivered'];
const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** Дата по Алматы (UTC+5) — YYYY-MM-DD. */
export const almatyDay = (d: Date) => new Date(d.getTime() + 5 * 3600_000).toISOString().slice(0, 10);

export type DayStat = { orders: number; revenue: number; income: number; items: Array<{ name: string; qty: number; sum: number }>; lives: Array<{ id: string; title: string; startedAt: string | null; peakViewers: number }> };

export function summarizeCreatorSales(
  orders: Array<{ createdAt: Date; items: string }>,
  lives: Array<{ id: string; creatorId: string; title: string; startedAt: Date | null; peakViewers: number }>,
) {
  const creators = new Map<string, { days: Record<string, DayStat>; total: { orders: number; revenue: number; income: number; lives: number } }>();
  const get = (id: string) => {
    if (!creators.has(id)) creators.set(id, { days: {}, total: { orders: 0, revenue: 0, income: 0, lives: 0 } });
    return creators.get(id)!;
  };
  const dayOf = (c: { days: Record<string, DayStat> }, day: string) => (c.days[day] = c.days[day] || { orders: 0, revenue: 0, income: 0, items: [], lives: [] });

  for (const o of orders) {
    let items: any[] = [];
    try { items = JSON.parse(o.items); } catch { continue; }
    const day = almatyDay(o.createdAt);
    const seen = new Set<string>();
    for (const it of items) {
      if (!it?.creatorId) continue;
      const c = get(String(it.creatorId));
      const d = dayOf(c, day);
      const sum = Math.round(Number(it.price ?? 0) * Number(it.quantity ?? 0));
      const income = Math.round(sum * Number(it.creatorPct ?? 0) / 100);
      d.revenue += sum; d.income += income;
      c.total.revenue += sum; c.total.income += income;
      const ex = d.items.find((x) => x.name === it.name);
      if (ex) { ex.qty += Number(it.quantity ?? 0); ex.sum += sum; } else d.items.push({ name: String(it.name ?? ''), qty: Number(it.quantity ?? 0), sum });
      if (!seen.has(String(it.creatorId))) { seen.add(String(it.creatorId)); d.orders += 1; c.total.orders += 1; }
    }
  }
  for (const l of lives) {
    if (!l.startedAt) continue;
    const c = get(l.creatorId);
    dayOf(c, almatyDay(l.startedAt)).lives.push({ id: l.id, title: l.title, startedAt: l.startedAt.toISOString(), peakViewers: l.peakViewers });
    c.total.lives += 1;
  }
  return creators;
}

export async function creatorSales(from: string, to: string) {
  if (!DAY.test(from) || !DAY.test(to)) throw Object.assign(new Error('Даты в формате ГГГГ-ММ-ДД'), { status: 400 });
  const since = new Date(from + 'T00:00:00+05:00');
  const till = new Date(to + 'T23:59:59.999+05:00');
  const [orders, lives, list] = await Promise.all([
    prisma.shopOrder.findMany({ where: { creatorId: { not: null }, status: { in: PAID }, createdAt: { gte: since, lte: till } }, select: { createdAt: true, items: true } }),
    prisma.liveStream.findMany({ where: { startedAt: { gte: since, lte: till } }, select: { id: true, creatorId: true, title: true, startedAt: true, peakViewers: true } }),
    prisma.creator.findMany({ orderBy: { createdAt: 'asc' }, select: { id: true, name: true, percent: true, active: true, avatarUrl: true, kind: true } }),
  ]);
  const stats = summarizeCreatorSales(orders, lives);
  return {
    from, to,
    creators: list.map((c: any) => ({ ...c, ...(stats.get(c.id) ?? { days: {}, total: { orders: 0, revenue: 0, income: 0, lives: 0 } }) })),
  };
}
