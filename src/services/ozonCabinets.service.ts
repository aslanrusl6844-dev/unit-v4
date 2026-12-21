import { prisma } from '../db/prisma';
import { cabinetPayouts } from './ozonCashflow.service';
import { ozonPoster, readCatalog, targetCreds, type OzCreds } from './ozonTransfer.service';

/**
 * Несколько кабинетов Ozon в новой админке («My Market ⌄» → кабинет шторкой).
 *
 * Полный учёт (синхронизация заказов, юнит-экономика) — по-прежнему для одного магазина из
 * «Настроек» (main). Остальные кабинеты, ключи которых уже есть на сервере (кабинеты из
 * «⇄ Перенос Ozon»), показываются «живыми» данными прямо из Ozon Seller API: товары, заказы
 * FBS/FBO за период, выплаты, отзывы. Ключи никогда не берутся из запроса — только с сервера,
 * а в ответах кабинет виден только по Client-Id.
 */

export type CabinetRef = { id: string; main: boolean; creds: OzCreds };

function keyPair(idName: string, keyName: string): OzCreds | null {
  const clientId = (process.env[idName] ?? '').trim();
  const apiKey = (process.env[keyName] ?? '').trim();
  return clientId && apiKey ? { clientId, apiKey } : null;
}

export async function cabinetRefs(): Promise<CabinetRef[]> {
  const out: CabinetRef[] = [];
  const add = (c: OzCreds | null, main: boolean) => {
    if (c && !out.some((x) => x.id === c.clientId)) out.push({ id: c.clientId, main, creds: c });
  };
  const row = await prisma.ozonStore.findFirst({ orderBy: { updatedAt: 'desc' } }).catch(() => null);
  if (row?.clientId && row?.apiKey) add({ clientId: row.clientId.trim(), apiKey: row.apiKey.trim() }, true);
  else add(keyPair('OZON_CLIENT_ID', 'OZON_API_KEY'), true);
  add(keyPair('OZON_TRANSFER_SOURCE_CLIENT_ID', 'OZON_TRANSFER_SOURCE_API_KEY'), false);
  add(targetCreds(), false);
  return out;
}

const names = new Map<string, { at: number; name: string | null }>();
async function cabinetName(c: OzCreds): Promise<string | null> {
  const hit = names.get(c.clientId);
  if (hit && Date.now() - hit.at < 3600_000) return hit.name;
  let name: string | null = null;
  try {
    const i = await ozonPoster(c)('/v1/seller/info', {});
    name = i?.company?.name || i?.company?.legal_name || null;
  } catch { /* имя не получили — покажем Client-Id */ }
  names.set(c.clientId, { at: Date.now(), name });
  return name;
}

export async function listOzonCabinets() {
  const refs = await cabinetRefs();
  return Promise.all(refs.map(async (r) => ({ id: r.id, main: r.main, name: await cabinetName(r.creds) })));
}

export async function findCabinet(id: string): Promise<CabinetRef | null> {
  return (await cabinetRefs()).find((r) => r.id === String(id ?? '').trim()) ?? null;
}

// ---------------------------------------------------------------------

const money = (v: unknown) => {
  const x: any = v && typeof v === 'object' ? (v as any).amount ?? (v as any).value ?? (v as any).price : v;
  const n = Number(x);
  return Number.isFinite(n) ? n : 0;
};

export const FBS_STATUS_RU: Record<string, string> = {
  awaiting_registration: 'Ждёт регистрации',
  acceptance_in_progress: 'Идёт приёмка',
  awaiting_approve: 'Ждёт подтверждения',
  awaiting_packaging: 'Ждёт сборки',
  awaiting_deliver: 'Ждёт отгрузки',
  arbitration: 'Арбитраж',
  client_arbitration: 'Спор с покупателем',
  delivering: 'Доставляется',
  driver_pickup: 'У водителя',
  delivered: 'Доставлен',
  cancelled: 'Отменён',
  not_accepted: 'Не принят',
  sent_by_seller: 'Отправлен продавцом',
};

export type PostingRow = { number: string; scheme: 'FBS' | 'FBO'; status: string; statusRu: string; date: string | null; items: { offerId: string; name: string; qty: number }[]; sum: number };

export function toPostingRow(p: any, scheme: 'FBS' | 'FBO'): PostingRow {
  const items = (p?.products ?? []).map((x: any) => ({ offerId: String(x?.offer_id ?? ''), name: String(x?.name ?? ''), qty: Number(x?.quantity ?? 0) }));
  const sum = (p?.products ?? []).reduce((a: number, x: any) => a + money(x?.price) * Number(x?.quantity ?? 0), 0);
  const status = String(p?.status ?? '');
  return {
    number: String(p?.posting_number ?? ''),
    scheme,
    status,
    statusRu: FBS_STATUS_RU[status] ?? status,
    date: p?.in_process_at || p?.created_at || null,
    items,
    sum: Math.round(sum),
  };
}

/** Сводка по статусам: { статус: { n, sum } }. */
export function countByStatus(rows: PostingRow[]) {
  const out: Record<string, { n: number; sum: number; label: string }> = {};
  for (const r of rows) {
    const k = `${r.scheme}:${r.status}`;
    out[k] = out[k] || { n: 0, sum: 0, label: `${r.scheme} · ${r.statusRu}` };
    out[k].n += 1;
    out[k].sum += r.sum;
  }
  return out;
}

async function postings(c: OzCreds, from: string, to: string): Promise<PostingRow[]> {
  const post = ozonPoster(c);
  const since = new Date(from + 'T00:00:00+05:00').toISOString();
  const till = new Date(to + 'T23:59:59+05:00').toISOString();
  const rows: PostingRow[] = [];
  let cursor = '';
  for (let i = 0; i < 30; i++) {
    const r = await post('/v4/posting/fbs/list', { cursor, filter: { since, to: till }, limit: 100, sort_dir: 'DESC' });
    const body = r?.result && !Array.isArray(r?.postings) ? r.result : r;
    const got: any[] = body?.postings ?? [];
    rows.push(...got.map((p) => toPostingRow(p, 'FBS')));
    const next = typeof body?.cursor === 'string' ? body.cursor : '';
    if (!body?.has_next || !next || got.length === 0) break;
    cursor = next;
  }
  for (let page = 0; page < 20; page++) {
    const r = await post('/v3/posting/fbo/list', { dir: 'DESC', filter: { since, to: till }, limit: 100, offset: page * 100 });
    const got: any[] = Array.isArray(r?.result) ? r.result : r?.postings ?? r?.result?.postings ?? [];
    rows.push(...got.map((p) => toPostingRow(p, 'FBO')));
    if (got.length < 100) break;
  }
  return rows.sort((a, b) => String(b.date).localeCompare(String(a.date)));
}

async function productTotals(c: OzCreds) {
  const post = ozonPoster(c);
  const total = async (visibility: string) => {
    try { const r = await post('/v3/product/list', { filter: { visibility }, last_id: '', limit: 1 }); return Number(r?.result?.total ?? 0); } catch { return null; }
  };
  const [all, inSale, emptyStock] = await Promise.all([total('ALL'), total('IN_SALE'), total('EMPTY_STOCK')]);
  return { all, inSale, emptyStock };
}

async function reviewCounts(c: OzCreds) {
  try {
    const r = await ozonPoster(c)('/v1/review/count', {});
    const n = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : null);
    return { total: n(r?.total), unprocessed: n(r?.unprocessed ?? r?.unanswered), processed: n(r?.processed) };
  } catch (e: any) {
    return { total: null, unprocessed: null, processed: null, error: String(e?.message ?? e).slice(0, 160) };
  }
}

const cache = new Map<string, { at: number; data: unknown }>();
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export async function cabinetSummary(id: string, from: string, to: string) {
  if (!DAY.test(from) || !DAY.test(to)) throw Object.assign(new Error('Даты в формате ГГГГ-ММ-ДД'), { status: 400 });
  const ref = await findCabinet(id);
  if (!ref) throw Object.assign(new Error('Кабинет не найден'), { status: 404 });
  const key = `${ref.id}|${from}|${to}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < 5 * 60_000) return hit.data;

  const errors: string[] = [];
  const keep = <T,>(p: Promise<T>, fallback: T) => p.catch((e: any) => { errors.push(String(e?.message ?? e).slice(0, 200)); return fallback; });
  const [name, products, rows, payouts, reviews] = await Promise.all([
    cabinetName(ref.creds),
    productTotals(ref.creds),
    keep(postings(ref.creds, from, to), [] as PostingRow[]),
    cabinetPayouts(ref.creds, from, to),
    reviewCounts(ref.creds),
  ]);
  if (payouts.error) errors.push(payouts.error);
  const delivered = rows.filter((r) => r.status === 'delivered');
  const cancelled = rows.filter((r) => r.status === 'cancelled');
  const inWork = rows.filter((r) => r.status !== 'delivered' && r.status !== 'cancelled');
  const data = {
    id: ref.id,
    main: ref.main,
    name,
    from,
    to,
    products,
    orders: {
      total: rows.length,
      sum: rows.filter((r) => r.status !== 'cancelled').reduce((a, r) => a + r.sum, 0),
      delivered: delivered.length,
      deliveredSum: delivered.reduce((a, r) => a + r.sum, 0),
      inWork: inWork.length,
      inWorkSum: inWork.reduce((a, r) => a + r.sum, 0),
      awaitingPackaging: rows.filter((r) => r.status === 'awaiting_packaging').length,
      cancelled: cancelled.length,
      byStatus: countByStatus(rows),
      list: rows.slice(0, 300),
    },
    payouts: { paid: payouts.paid, owed: payouts.owed, openingBalance: payouts.openingBalance, payouts: payouts.payouts, periods: payouts.periods },
    reviews,
    errors,
  };
  cache.set(key, { at: Date.now(), data });
  return data;
}

export async function cabinetProducts(id: string) {
  const ref = await findCabinet(id);
  if (!ref) throw Object.assign(new Error('Кабинет не найден'), { status: 404 });
  const key = `${ref.id}|products`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < 5 * 60_000) return hit.data;
  const list = await readCatalog(ref.creds, false);
  const data = {
    products: list
      .filter((p) => !p.archived)
      .map((p) => ({ offerId: p.offerId, sku: p.sku, name: p.name, status: p.status, price: p.price, oldPrice: p.oldPrice, fbs: p.fbs, fbo: p.fbo, errors: p.errors }))
      .sort((a, b) => a.name.localeCompare(b.name, 'ru')),
  };
  cache.set(key, { at: Date.now(), data });
  return data;
}

/** Для тестов. */
export function clearCabinetCache() { cache.clear(); names.clear(); }
