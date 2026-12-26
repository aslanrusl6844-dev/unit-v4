import { prisma } from '../db/prisma';
import { logger } from '../utils/logger';
import { SHOP_VISIBLE_IN_SHOWCASE_WHERE, ensureShopArticle } from '../routes/shop.routes';
import { sendBroadcast } from './pushBroadcast.service';
import { isQuietHour } from './yardNews.service';
import { yardDistanceMeters, yardShopIsLive, yardShopRadius } from './yard.service';
import { maskPersonal } from './demand.service';
import { ReadyOffer, ReadyWanted, Wanted, fits, memoryLabel, memoryOf, parseWanted, readyOffer, readyWanted, wantedKey } from './reminderMatch';

export const MAX_REMINDERS = 10;
export const REMINDER_SOURCES = ['search', 'product', 'chat', 'voice', 'photo'] as const;
export type ReminderSource = (typeof REMINDER_SOURCES)[number];
/** После уведомления следующее по той же просьбе ждёт 10 минут: загрузили много товаров — придёт одно «Появилось 12». */
const PAUSE_MS = 10 * 60_000;

interface Offered { ref: string; productId: string | null; sku: string | null; shopId: string | null; name: string; price: number; image: string | null; extra: string; about: string; lat?: number; lng?: number; radius?: number }

const firstImage = (raw: unknown): string | null => {
  try { const a = JSON.parse(String(raw ?? '[]')); return Array.isArray(a) ? a.find((x) => typeof x === 'string' && /^https:\/\/\S+$/.test(x)) ?? null : null; } catch { return null; }
};

/** Всё, что покупатель может купить прямо сейчас: каталог, витрины и полки «Двора». */
export async function onSaleNow(): Promise<Offered[]> {
  const rows: any[] = await prisma.product.findMany({
    where: { ...SHOP_VISIBLE_IN_SHOWCASE_WHERE, shopStock: { gt: 0 } },
    select: { id: true, sku: true, shopArticle: true, shopActive: true, shopPrice: true, name: true, images: true, category: true, subcategory: true, type: true, brand: true, variantLabel: true, characteristics: true, description: true, showcaseOnly: true },
  });
  const only = rows.filter((p) => p.showcaseOnly).map((p) => p.id);
  let shown = new Set<string>();
  if (only.length) {
    const open = new Set((await prisma.showcase.findMany({ where: { published: true }, select: { id: true } })).map((s: any) => s.id));
    shown = new Set((await prisma.showcaseProduct.findMany({ where: { productId: { in: only } } })).filter((l: any) => open.has(l.showcaseId)).map((l: any) => l.productId));
  }
  const out: Offered[] = [];
  for (const p of rows) {
    if (p.showcaseOnly && !shown.has(p.id)) continue;
    const art = p.shopArticle ? p : await ensureShopArticle(p);
    out.push({
      ref: `p:${p.id}`, productId: p.id, sku: String(art.shopArticle ?? p.sku), shopId: null, name: p.name, price: Number(p.shopPrice), image: firstImage(p.images),
      extra: [p.category, p.subcategory, p.type, p.brand, p.variantLabel].filter(Boolean).join(' '), about: `${p.characteristics ?? ''} ${p.description ?? ''}`,
    });
  }
  const shops: any[] = (await prisma.yardShop.findMany({ where: { active: true, archived: false } })).filter((s: any) => yardShopIsLive(s));
  if (shops.length) {
    const byId = new Map(shops.map((s) => [s.id, s]));
    const items: any[] = await prisma.yardItem.findMany({ where: { shopId: { in: [...byId.keys()] }, active: true, archived: false, stock: { gt: 0 } } });
    for (const i of items) {
      const s = byId.get(i.shopId);
      if (!s) continue;
      out.push({ ref: `y:${i.id}`, productId: null, sku: null, shopId: s.id, name: i.name, price: Number(i.price), image: i.photo ?? null, extra: [i.category, i.subcategory].filter(Boolean).join(' '), about: '', lat: s.lat, lng: s.lng, radius: yardShopRadius(s) });
    }
  }
  return out;
}

type Row = Wanted & { id: string; productId?: string | null; lat?: number | null; lng?: number | null };
/** Всё, что продаётся, с указателем «слово → товары»: просьба смотрит только на товары со своим словом. */
export class OnSale {
  private byWord = new Map<string, number[]>();
  private byId = new Map<string, Offered>();
  private ready: ReadyOffer[];
  private wanted = new Map<string, ReadyWanted>();
  constructor(readonly all: Offered[]) {
    this.ready = all.map(readyOffer);
    this.ready.forEach((o, i) => o.have.forEach((t) => { const l = this.byWord.get(t); if (l) l.push(i); else this.byWord.set(t, [i]); }));
    all.forEach((o) => { if (o.productId) this.byId.set(o.productId, o); });
  }
  product(id: string): Offered[] { const o = this.byId.get(id); return o ? [o] : []; }
  find(r: Row): Offered[] {
    const key = `${r.query}\n${r.memory ?? ''}\n${r.without ?? ''}`;
    let w = this.wanted.get(key);
    if (!w) { w = readyWanted(r); if (this.wanted.size < 50_000) this.wanted.set(key, w); }
    let short: number[] | undefined;
    for (const t of w.tokens) { const l = this.byWord.get(t); if (!l) return []; if (!short || l.length < short.length) short = l; }
    const ready = w;
    return (short ?? []).filter((i) => fits(ready, r.maxPrice, this.ready[i])).map((i) => this.all[i]);
  }
}
export function suitable(r: Row, sale: OnSale): Offered[] {
  return (r.productId ? sale.product(r.productId) : sale.find(r)).filter((o) => {
    if (r.productId) return !(r.maxPrice && o.price > r.maxPrice);
    // Товар «Двора» продаётся только рядом с магазином: без точки покупателя не зовём.
    if (o.shopId && (r.lat == null || r.lng == null || yardDistanceMeters(r.lat, r.lng, o.lat!, o.lng!) > o.radius!)) return false;
    return true;
  });
}

const cardOf = (o: { ref: string; sku: string | null; shopId: string | null; name: string; price: number; image: string | null }) => ({ sku: o.sku ?? '', shopId: o.shopId ?? '', name: o.name, price: o.price, image: o.image ?? '' });
const view = (r: any) => ({
  id: r.id, query: r.query, memory: r.memory ?? '', memoryLabel: r.memory ? memoryLabel(r.memory) : '', maxPrice: r.maxPrice ?? 0, without: r.without ?? '', exact: !!r.productId, createdAt: r.createdAt,
  found: ((r.hits ?? []) as any[]).filter((h) => !h.baseline).sort((a, b) => +b.createdAt - +a.createdAt).slice(0, 20).map(cardOf),
});

export async function listReminders(phone: string) {
  const rows = await prisma.productReminder.findMany({ where: { phone, removedAt: null }, orderBy: { createdAt: 'desc' }, include: { hits: true } });
  return rows.map(view);
}

/** Запомнить то, что уже продаётся: о нём не сообщаем, только о новом. */
async function setBaseline(r: Row, all: Offered[]): Promise<Offered[]> {
  const now = suitable(r, new OnSale(all));
  await prisma.productReminderHit.deleteMany({ where: { reminderId: r.id, baseline: true } });
  if (now.length) await prisma.productReminderHit.createMany({ data: now.map((o) => ({ reminderId: r.id, ref: o.ref, sku: o.sku, shopId: o.shopId, name: o.name, price: o.price, image: o.image, baseline: true })), skipDuplicates: true });
  return now;
}

export interface NewReminder { query: string; memory?: string | null; maxPrice?: number | null; without?: string | null; productSku?: string | null; source: ReminderSource; lang?: string | null; city?: string | null; lat?: number | null; lng?: number | null }
const cleanText = (v: string | null | undefined, n: number) => maskPersonal(String(v ?? '')).slice(0, n).trim();

export async function addReminder(phone: string, a: NewReminder) {
  let productId: string | null = null, name = cleanText(a.query, 80);
  if (a.productSku) {
    const p: any = await prisma.product.findFirst({ where: { OR: [{ shopArticle: a.productSku }, { sku: a.productSku }] }, select: { id: true, name: true } });
    if (!p) return { error: 'Товар не найден', status: 404 };
    productId = p.id; name = String(p.name).slice(0, 120);
  }
  const parsed = parseWanted(name, a.memory);
  if (!productId && (!parsed.tokens.length || parsed.query.length < 2)) return { error: 'Напишите, какой товар ждёте', status: 400 };
  const data = {
    query: productId ? name : parsed.query, memory: productId ? null : parsed.memory, maxPrice: a.maxPrice && a.maxPrice > 0 ? a.maxPrice : null, without: cleanText(a.without, 80) || null,
    productId, source: a.source, lang: a.lang ?? null, city: a.city ?? null, lat: a.lat ?? null, lng: a.lng ?? null,
  };
  const key = wantedKey(data.query, data.memory, productId);
  const old = await prisma.productReminder.findUnique({ where: { phone_key: { phone, key } } });
  if (old && !old.removedAt) return { reminder: view({ ...old, hits: [] }), already: true, available: suitable(old, new OnSale(await onSaleNow())).slice(0, 6).map(cardOf) };
  if (await prisma.productReminder.count({ where: { phone, removedAt: null } }) >= MAX_REMINDERS) return { error: `Можно ждать не больше ${MAX_REMINDERS} товаров. Уберите ненужное в профиле`, reason: 'limit', status: 409 };
  if (old) await prisma.productReminderHit.deleteMany({ where: { reminderId: old.id } });
  const row = await prisma.productReminder.upsert({ where: { phone_key: { phone, key } }, create: { phone, key, ...data }, update: { ...data, removedAt: null, createdAt: new Date(), lastPushAt: null } });
  const now = await setBaseline(row, await onSaleNow());
  return { reminder: view({ ...row, hits: [] }), already: false, available: now.slice(0, 6).map(cardOf) };
}

export async function editReminder(phone: string, id: string, a: { memory?: string | null; maxPrice?: number | null; without?: string | null }) {
  const row = await prisma.productReminder.findFirst({ where: { id, phone, removedAt: null } });
  if (!row) return { error: 'Напоминание не найдено', status: 404 };
  const memory = a.memory === undefined || row.productId ? row.memory : memoryOf(a.memory);
  const key = wantedKey(row.query, memory, row.productId);
  if (key !== row.key) {
    const twin = await prisma.productReminder.findUnique({ where: { phone_key: { phone, key } } });
    if (twin && !twin.removedAt) return { error: 'Такое напоминание уже есть', status: 409 };
    if (twin) await prisma.productReminder.update({ where: { id: twin.id }, data: { key: `${key}#${twin.id}` } }); // старая убранная строка нужна только аналитике
  }
  const next = await prisma.productReminder.update({
    where: { id }, data: { key, memory, ...(a.maxPrice === undefined ? {} : { maxPrice: a.maxPrice && a.maxPrice > 0 ? a.maxPrice : null }), ...(a.without === undefined ? {} : { without: cleanText(a.without, 80) || null }) },
  });
  const now = await setBaseline(next, await onSaleNow());
  const hits = await prisma.productReminderHit.findMany({ where: { reminderId: id } });
  return { reminder: view({ ...next, hits }), available: now.slice(0, 6).map(cardOf) };
}

export async function removeReminder(phone: string, id: string): Promise<boolean> {
  return (await prisma.productReminder.updateMany({ where: { id, phone, removedAt: null }, data: { removedAt: new Date() } })).count > 0;
}

// ------------------------------------------------------------------ уведомления
const TEXT: Record<string, [string, (n: number) => string, string]> = {
  ru: ['Появился товар, который вы ждали', (n) => `Появилось ${n} товаров, которые вы ждали`, 'Вы ждали'],
  kk: ['Сіз күткен тауар келді', (n) => `Сіз күткен ${n} тауар келді`, 'Сіз күттіңіз'],
  en: ['The item you wanted is here', (n) => `${n} items you wanted are here`, 'You were waiting for'],
  zh: ['您等待的商品到货了', (n) => `您等待的 ${n} 件商品到货了`, '您在等'],
  ko: ['기다리던 상품이 나왔어요', (n) => `기다리던 상품 ${n}개가 나왔어요`, '기다리던 상품'],
  uz: ['Siz kutgan mahsulot keldi', (n) => `Siz kutgan ${n} ta mahsulot keldi`, 'Siz kutgansiz'],
  ky: ['Сиз күткөн товар келди', (n) => `Сиз күткөн ${n} товар келди`, 'Сиз күткөнсүз'],
  tr: ['Beklediğiniz ürün geldi', (n) => `Beklediğiniz ${n} ürün geldi`, 'Beklediğiniz'],
};
const plural = (n: number) => { const a = n % 10, b = n % 100; return b >= 11 && b <= 14 ? 'товаров' : a === 1 ? 'товар' : a >= 2 && a <= 4 ? 'товара' : 'товаров'; };
export function reminderPush(lang: string | null | undefined, query: string, found: Array<{ name: string; price: number }>): { title: string; body: string } {
  const l = TEXT[lang ?? ''] ? lang! : 'ru', t = TEXT[l];
  if (found.length === 1) return { title: t[0], body: `${found[0].name} — ${Math.round(found[0].price).toLocaleString('ru-RU').replace(/\s/g, ' ')} ₸` };
  const title = l === 'ru' ? `${found.length % 10 === 1 && found.length % 100 !== 11 ? 'Появился' : 'Появилось'} ${found.length} ${plural(found.length)}, ${found.length % 10 === 1 && found.length % 100 !== 11 ? 'который' : 'которые'} вы ждали` : t[1](found.length);
  return { title, body: `${t[2]}: ${query}` };
}

export interface CheckResult { reminders: number; found: number; pushed: number }
/** Сверить все просьбы с тем, что продаётся. Об одном товаре говорим один раз. */
export async function checkReminders(now = new Date()): Promise<CheckResult> {
  const res: CheckResult = { reminders: 0, found: 0, pushed: 0 };
  const quiet = isQuietHour(now);
  // Человек ждёт «айфон» и «iPhone 17»: один товар подошёл под обе просьбы — уведомление одно.
  const told = new Set<string>();
  let sale: OnSale | null = null;
  // Порциями и с передышкой: даже 50 000 просьб не задерживают покупателей.
  for (let cursor = ''; ;) {
    const page: any[] = await prisma.productReminder.findMany({ where: { removedAt: null }, orderBy: { id: 'asc' }, take: PAGE, ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}) });
    if (!page.length) break;
    res.reminders += page.length;
    cursor = page[page.length - 1].id;
    sale ??= new OnSale(await onSaleNow());
    const found = new Map<string, Offered[]>();
    for (const r of page) {
      if (r.lastPushAt && +now - +r.lastPushAt < PAUSE_MS) continue;
      const s = suitable(r, sale);
      if (s.length) found.set(r.id, s);
    }
    const seen = new Set<string>();
    if (found.size) for (const h of await prisma.productReminderHit.findMany({ where: { reminderId: { in: [...found.keys()] } }, select: { reminderId: true, ref: true } })) seen.add(`${h.reminderId} ${h.ref}`);
    // Уведомления — по 20 разом; просьбы одного человека по очереди, чтобы не написать об одном товаре дважды.
    const people = new Map<string, Array<() => Promise<void>>>();
    for (const r of page) {
      const fresh = (found.get(r.id) ?? []).filter((o) => !seen.has(`${r.id} ${o.ref}`));
      if (fresh.length) people.set(r.phone, [...(people.get(r.phone) ?? []), () => tell(r, fresh, now, quiet, told, res)]);
    }
    const queue = [...people.values()];
    await Promise.all(Array.from({ length: Math.min(20, queue.length) }, async () => { for (let q = queue.shift(); q; q = queue.shift()) for (const send of q) await send(); }));
    if (page.length < PAGE) break;
    await new Promise((r) => setImmediate(r));
  }
  if (res.found) logger.info(res, '[Напоминания] проверка');
  return res;
}
const PAGE = 1000;

async function tell(r: any, fresh: Offered[], now: Date, quiet: boolean, told: Set<string>, res: CheckResult): Promise<void> {
    try {
      // Сначала занимаем, потом шлём: две проверки разом не отправят два уведомления.
      const mine: Offered[] = [];
      for (const o of fresh) {
        const c = await prisma.productReminderHit.createMany({ data: [{ reminderId: r.id, ref: o.ref, sku: o.sku, shopId: o.shopId, name: o.name, price: o.price, image: o.image }], skipDuplicates: true });
        if (c.count) mine.push(o);
      }
      res.found += mine.length;
      const say = mine.filter((o) => !told.has(`${r.phone} ${o.ref}`));
      if (!say.length) return;
      const device = await prisma.shopCustomerPushToken.findUnique({ where: { phone: r.phone } });
      if (!device?.token) return;
      const one = say.length === 1 ? say[0] : null;
      const push = reminderPush(r.lang, r.query, say);
      const sent = await sendBroadcast({
        ...push, imageUrl: (one ?? say.find((o) => o.image))?.image ?? null, tokens: [device.token], fullText: true,
        data: { type: 'product_reminder', reminderId: r.id, ...(one?.sku ? { sku: one.sku } : {}), ...(one?.shopId ? { shopId: one.shopId } : {}), ...(quiet ? { quiet: '1' } : {}) },
      });
      const refs = mine.map((o) => o.ref);
      if (sent.sent) {
        say.forEach((o) => told.add(`${r.phone} ${o.ref}`));
        res.pushed++;
        await prisma.productReminder.update({ where: { id: r.id }, data: { lastPushAt: now } });
        await prisma.productReminderHit.updateMany({ where: { reminderId: r.id, ref: { in: refs } }, data: { pushed: true } });
      } else if (!sent.notRegistered) {
        // Не телефон отказал, а связь: отпускаем, следующая проверка повторит.
        await prisma.productReminderHit.deleteMany({ where: { reminderId: r.id, ref: { in: refs } } });
        await prisma.productReminder.update({ where: { id: r.id }, data: { lastPushAt: now } });
      }
    } catch (err) {
      logger.error({ err, reminder: r.id }, '[Напоминания] не отправлено');
    }
}

let timer: NodeJS.Timeout | null = null, running = false, again = false;
/** Проверить сейчас: через 3 секунды после последнего изменения, чтобы пачка правок дала одну проверку. */
export function checkSoon(delay = 3000): void {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => { timer = null; void runCheck(); }, delay);
  timer.unref?.();
}
export async function runCheck(): Promise<void> {
  if (running) { again = true; return; }
  running = true;
  try { await checkReminders(); } catch (err) { logger.error({ err }, '[Напоминания] проверка упала'); } finally { running = false; }
  if (again) { again = false; checkSoon(); }
}

/** Подстраховка раз в 5 минут: остаток мог измениться без админки (заказ отменён, синхронизация). Боевой сервер cron внутри процесса не запускает. */
export function startReminderSweep(): void {
  if (process.env.VERCEL || process.env.NODE_TEST_CONTEXT) return;
  setInterval(() => { void runCheck(); }, 5 * 60_000).unref();
}

// ------------------------------------------------------------------ аналитика
export interface ReminderRow { product: string; memory: string; maxPrice: { min: number; max: number } | null; people: number; waiting: number; cities: Array<{ city: string; count: number }>; sources: Array<{ source: string; count: number }>; since: string; notified: number; bought: number }
/** Чего ждут: товар, память, цена, сколько людей и откуда. Имён и телефонов нет. */
export async function reminderReport(from: Date, to: Date, cityName: (c: string | null) => string): Promise<ReminderRow[]> {
  const rows: any[] = await prisma.productReminder.findMany({ where: { createdAt: { gte: from, lte: to } }, include: { hits: { where: { pushed: true } } }, orderBy: { createdAt: 'asc' }, take: 20_000 });
  if (!rows.length) return [];
  const told = rows.filter((r) => r.hits.length);
  const bought = new Set<string>();
  if (told.length) {
    const first = new Date(Math.min(...told.flatMap((r) => r.hits.map((h: any) => +h.createdAt))));
    const orders: any[] = await prisma.shopOrder.findMany({ where: { createdAt: { gte: first }, status: { notIn: ['pending_payment', 'cancelled'] } }, select: { phone: true, items: true, createdAt: true } });
    const byPhone = new Map<string, any[]>();
    for (const o of orders) { const p = String(o.phone).replace(/\D/g, '').slice(-10); byPhone.set(p, [...(byPhone.get(p) ?? []), o]); }
    for (const r of told) for (const o of byPhone.get(r.phone.slice(-10)) ?? []) {
      let skus: string[] = [];
      try { skus = JSON.parse(o.items).map((i: any) => String(i.sku)); } catch { /* старый заказ */ }
      if (r.hits.some((h: any) => h.sku && skus.includes(h.sku) && +o.createdAt >= +h.createdAt)) bought.add(r.id);
    }
  }
  const groups = new Map<string, any[]>();
  for (const r of rows) { const k = r.key.split('#')[0]; groups.set(k, [...(groups.get(k) ?? []), r]); }
  const count = (list: string[]) => [...list.reduce((m, x) => m.set(x, (m.get(x) ?? 0) + 1), new Map<string, number>())].sort((a, b) => b[1] - a[1]);
  return [...groups.values()].map((g): ReminderRow => {
    const prices = g.map((r) => r.maxPrice).filter(Boolean) as number[];
    return {
      product: count(g.map((r) => r.query))[0][0], memory: g[0].memory ? memoryLabel(g[0].memory) : '', maxPrice: prices.length ? { min: Math.min(...prices), max: Math.max(...prices) } : null,
      people: new Set(g.map((r) => r.phone)).size, waiting: new Set(g.filter((r) => !r.removedAt && !r.hits.length).map((r) => r.phone)).size,
      cities: count(g.map((r) => cityName(r.city))).map(([city, n]) => ({ city, count: n })), sources: count(g.map((r) => r.source)).map(([source, n]) => ({ source, count: n })),
      since: g[0].createdAt.toISOString(), notified: g.filter((r) => r.hits.length).length, bought: g.filter((r) => bought.has(r.id)).length,
    };
  }).sort((a, b) => b.people - a.people || +new Date(b.since) - +new Date(a.since)).slice(0, 300);
}
