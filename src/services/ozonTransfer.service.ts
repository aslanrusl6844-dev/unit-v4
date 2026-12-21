import { prisma } from '../db/prisma';
import { logger } from '../utils/logger';
import { maskKey, saveServiceKey } from './serviceKeys';

/**
 * Перенос товаров между двумя кабинетами Ozon через Seller API.
 *
 * Откуда — магазин, подключённый в «Настройках» (OzonStore), куда — ключи из
 * «Ключей сервисов» (OZON_TRANSFER_TARGET_CLIENT_ID / OZON_TRANSFER_TARGET_API_KEY).
 * Карточку создаём заново в кабинете-получателе (/v3/product/import) с теми же
 * артикулом, категорией, характеристиками, фото, видео, габаритами и ценой.
 * Штрихкоды OZN… принадлежат старому кабинету — их не переносим, Ozon выдаст новые.
 * Остатки FBS и минимальная цена — отдельным шагом, когда карточка уже создана.
 */

const BASE = 'https://api-seller.ozon.ru';

export type OzCreds = { clientId: string; apiKey: string };
type Post = (path: string, body: unknown) => Promise<any>;

export function ozonPoster(creds: OzCreds, fetchImpl: typeof fetch = fetch): Post {
  return async (path, body) => {
    for (let attempt = 0; ; attempt++) {
      const res = await fetchImpl(BASE + path, {
        method: 'POST',
        headers: { 'Client-Id': creds.clientId, 'Api-Key': creds.apiKey, 'Content-Type': 'application/json' },
        body: JSON.stringify(body ?? {}),
      });
      if (res.status === 429 && attempt < 5) { await sleep(1200 * (attempt + 1)); continue; }
      const text = await res.text();
      let json: any = null;
      try { json = text ? JSON.parse(text) : null; } catch { /* не JSON */ }
      if (!res.ok) {
        const msg = json?.message || json?.error?.message || text.slice(0, 200) || `HTTP ${res.status}`;
        const err: any = new Error(`Ozon ${path}: ${msg}`);
        err.status = res.status;
        throw err;
      }
      return json;
    }
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const chunk = <T,>(a: T[], n: number) => { const out: T[][] = []; for (let i = 0; i < a.length; i += n) out.push(a.slice(i, i + n)); return out; };

// ---------- ключи ----------

/** Откуда: ключи, вписанные на странице переноса, иначе магазин из «Настроек». */
export async function sourceCreds(): Promise<OzCreds | null> {
  const own = keyPair('OZON_TRANSFER_SOURCE_CLIENT_ID', 'OZON_TRANSFER_SOURCE_API_KEY');
  return own ?? connectedStore();
}

async function connectedStore(): Promise<OzCreds | null> {
  const row = await prisma.ozonStore.findFirst({ orderBy: { updatedAt: 'desc' } }).catch(() => null);
  if (row?.clientId && row?.apiKey) return { clientId: row.clientId.trim(), apiKey: row.apiKey.trim() };
  if (process.env.OZON_CLIENT_ID && process.env.OZON_API_KEY) return { clientId: process.env.OZON_CLIENT_ID.trim(), apiKey: process.env.OZON_API_KEY.trim() };
  return null;
}

function keyPair(idName: string, keyName: string): OzCreds | null {
  const clientId = (process.env[idName] ?? '').trim();
  const apiKey = (process.env[keyName] ?? '').trim();
  return clientId && apiKey ? { clientId, apiKey } : null;
}

export function targetCreds(): OzCreds | null {
  return keyPair('OZON_TRANSFER_TARGET_CLIENT_ID', 'OZON_TRANSFER_TARGET_API_KEY');
}

const bad = (msg: string) => Object.assign(new Error(msg), { status: 400 });

/** Сохранить кабинет «откуда» или «куда». Пустой Api-Key — оставить прежний. reset — «откуда» снова из «Настроек». */
export async function saveShop(side: 'source' | 'target', clientIdRaw: unknown, apiKeyRaw: unknown, reset = false) {
  const pre = side === 'source' ? 'OZON_TRANSFER_SOURCE' : 'OZON_TRANSFER_TARGET';
  if (reset) {
    await saveServiceKey(`${pre}_CLIENT_ID` as any, '');
    await saveServiceKey(`${pre}_API_KEY` as any, '');
    return;
  }
  const clientId = String(clientIdRaw ?? '').trim();
  const apiKey = String(apiKeyRaw ?? '').trim();
  if (!/^\d+$/.test(clientId)) throw bad('Client-Id — только цифры (Seller ID кабинета)');
  const other = side === 'source' ? targetCreds() : await sourceCreds();
  if (other && other.clientId === clientId) throw bad(side === 'source' ? 'Это тот же кабинет, что и «Куда». Укажите другой Client-Id' : 'Это тот же кабинет, откуда переносим. Укажите другой Client-Id');
  const prevId = (process.env[`${pre}_CLIENT_ID`] ?? '').trim();
  if (!apiKey && prevId !== clientId) throw bad('Вставьте Api-Key этого кабинета (Настройки → Seller API)');
  await saveServiceKey(`${pre}_CLIENT_ID` as any, clientId);
  if (apiKey) await saveServiceKey(`${pre}_API_KEY` as any, apiKey);
}

/** Для старого вызова. */
export const saveTarget = (clientId: unknown, apiKey: unknown) => saveShop('target', clientId, apiKey);

// ---------- информация о кабинетах ----------

async function shopInfo(creds: OzCreds | null) {
  if (!creds) return { configured: false as const };
  const post = ozonPoster(creds);
  const out: any = { configured: true, clientId: creds.clientId, apiKeyMasked: maskKey(creds.apiKey) };
  try {
    const info = await post('/v1/seller/info', {});
    out.name = info?.company?.name || info?.company?.legal_name || null;
  } catch (e: any) { out.error = String(e?.message ?? e); }
  try {
    const l = await post('/v3/product/list', { filter: { visibility: 'ALL' }, last_id: '', limit: 1 });
    out.total = l?.result?.total ?? 0;
    out.ok = !out.error;
  } catch (e: any) { out.ok = false; out.error = out.error || String(e?.message ?? e); }
  try {
    const w = await post('/v2/warehouse/list', {});
    out.warehouses = (w?.warehouses ?? w?.result ?? []).map((x: any) => ({ id: String(x.warehouse_id), name: x.name, address: x?.address_info?.address ?? '' }));
  } catch { out.warehouses = []; }
  return out;
}

export async function transferState() {
  const [source, target] = await Promise.all([sourceCreds().then(shopInfo), Promise.resolve(targetCreds()).then(shopInfo)]);
  (source as any).custom = Boolean(keyPair('OZON_TRANSFER_SOURCE_CLIENT_ID', 'OZON_TRANSFER_SOURCE_API_KEY'));
  return { source, target, job: publicJob() };
}

// ---------- чтение каталога ----------

type SrcProduct = {
  offerId: string; productId: number; sku: number | null; name: string; status: string; archived: boolean;
  price: number; oldPrice: number; minPrice: number; currency: string;
  fbs: number; fbo: number; errors: string[]; attrs: any | null;
};

async function listAll(post: Post) {
  const items: { offer_id: string; product_id: number; archived?: boolean }[] = [];
  let lastId = '';
  for (let guard = 0; guard < 100; guard++) {
    const r = await post('/v3/product/list', { filter: { visibility: 'ALL' }, last_id: lastId, limit: 1000 });
    const got = r?.result?.items ?? [];
    items.push(...got);
    lastId = r?.result?.last_id ?? '';
    if (!lastId || got.length === 0) break;
  }
  return items;
}

export async function readCatalog(creds: OzCreds, withAttrs: boolean): Promise<SrcProduct[]> {
  const post = ozonPoster(creds);
  const list = await listAll(post);
  const byOffer = new Map<string, SrcProduct>();
  for (const part of chunk(list.map((x) => x.offer_id), 100)) {
    const r = await post('/v3/product/info/list', { offer_id: part });
    for (const it of r?.items ?? []) {
      const stocks: any[] = it?.stocks?.stocks ?? [];
      const sum = (src: string) => stocks.filter((s) => s.source === src).reduce((a, s) => a + Math.max(0, Number(s.present ?? 0) - Number(s.reserved ?? 0)), 0);
      byOffer.set(String(it.offer_id), {
        offerId: String(it.offer_id), productId: Number(it.id), sku: it.sku ? Number(it.sku) : null, name: it.name ?? '',
        status: it?.statuses?.status_name ?? '', archived: Boolean(it.is_archived || it.is_autoarchived),
        price: num(it.price), oldPrice: num(it.old_price), minPrice: num(it.min_price), currency: it.currency_code || 'KZT',
        fbs: sum('fbs'), fbo: sum('fbo'),
        errors: (it.errors ?? []).map((e: any) => e?.texts?.description || e?.texts?.short_description || e?.code || 'ошибка').slice(0, 3),
        attrs: null,
      });
    }
  }
  if (withAttrs) {
    for (const part of chunk([...byOffer.keys()], 100)) {
      const r = await post('/v4/product/info/attributes', { filter: { offer_id: part, visibility: 'ALL' }, limit: 100 });
      for (const a of r?.result ?? []) { const p = byOffer.get(String(a.offer_id)); if (p) p.attrs = a; }
    }
  }
  return [...byOffer.values()];
}

/** «Продаётся» / «Готов к продаже» — но НЕ «Не продаётся». */
export const isOnSale = (status: string) => /^(продаётся|готов к продаже)$/i.test(String(status ?? '').trim());
const isSelling = (status: string) => /^продаётся$/i.test(String(status ?? '').trim());
const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const priceStr = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(2));

/** Карточка из /v4/product/info/attributes → элемент для /v3/product/import кабинета-получателя. */
export function buildImportItem(p: Pick<SrcProduct, 'offerId' | 'name' | 'price' | 'oldPrice' | 'currency'> & { vat?: string }, a: any) {
  const groups = new Map<number, any[]>();
  for (const c of a?.complex_attributes ?? []) {
    const k = Number(c.complex_id);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push({ id: c.id, complex_id: c.complex_id, values: (c.values ?? []).map(cleanValue) });
  }
  const barcode = (a?.barcodes ?? [a?.barcode]).find((b: unknown) => typeof b === 'string' && b && !/^OZN/i.test(b));
  const item: any = {
    offer_id: p.offerId,
    name: a?.name || p.name,
    description_category_id: a?.description_category_id,
    type_id: a?.type_id,
    currency_code: p.currency || 'KZT',
    price: priceStr(p.price),
    old_price: p.oldPrice > p.price ? priceStr(p.oldPrice) : '0',
    vat: normVat(p.vat),
    height: a?.height, depth: a?.depth, width: a?.width, dimension_unit: a?.dimension_unit || 'mm',
    weight: a?.weight, weight_unit: a?.weight_unit || 'g',
    images: (a?.images ?? []).slice(0, 30),
    primary_image: a?.primary_image || '',
    attributes: (a?.attributes ?? []).map((x: any) => ({ id: x.id, complex_id: x.complex_id ?? 0, values: (x.values ?? []).map(cleanValue) })),
    complex_attributes: [...groups.values()].map((attributes) => ({ attributes })),
  };
  if (a?.color_image) item.color_image = a.color_image;
  if (Array.isArray(a?.pdf_list) && a.pdf_list.length) item.pdf_list = a.pdf_list.map((x: any) => ({ name: x.name, src_url: x.src_url ?? x.file_name })).filter((x: any) => x.src_url);
  if (barcode) item.barcode = barcode;
  return item;
}

const cleanValue = (v: any) => (v?.dictionary_value_id ? { dictionary_value_id: v.dictionary_value_id, value: v.value } : { value: v?.value ?? '' });
function normVat(v: unknown) { const n = Number(v); return Number.isFinite(n) && n > 0 ? String(n) : '0'; }

// ---------- предпросмотр ----------

export type PreviewRow = { offerId: string; name: string; status: string; price: number; fbs: number; fbo: number; result: 'create' | 'exists' | 'skip' | 'error'; note: string };

export function classify(p: Pick<SrcProduct, 'archived' | 'status' | 'fbo' | 'errors'> & { hasAttrs: boolean }, inTarget: boolean, onlyActive: boolean): { result: PreviewRow['result']; note: string } {
  if (inTarget) return { result: 'exists', note: 'Такой артикул уже есть в кабинете-получателе — не трогаем' };
  if (p.archived) return { result: 'skip', note: 'В архиве' };
  if (onlyActive && !isOnSale(p.status)) return { result: 'skip', note: `Статус «${p.status}» — пропускаем (включено «только в продаже»)` };
  if (!p.hasAttrs) return { result: 'error', note: 'Не удалось прочитать характеристики карточки' };
  if (p.fbo > 0) return { result: 'create', note: `Создадим. ${p.fbo} шт на складе Ozon останутся в старом кабинете — их распродать там` };
  return { result: 'create', note: p.errors.length ? `Создадим, но в старом кабинете есть замечание: ${p.errors[0]}` : 'Создадим' };
}

export async function preview(onlyActive: boolean) {
  const src = await sourceCreds();
  const dst = targetCreds();
  if (!src) throw Object.assign(new Error('Укажите Client-Id и Api-Key кабинета «Откуда»'), { status: 400 });
  if (!dst) throw Object.assign(new Error('Укажите Client-Id и Api-Key кабинета-получателя'), { status: 400 });
  const [products, targetList] = await Promise.all([readCatalog(src, true), listAll(ozonPoster(dst))]);
  const have = new Set(targetList.map((x) => String(x.offer_id)));
  const rows: PreviewRow[] = products.map((p) => {
    const c = classify({ ...p, hasAttrs: Boolean(p.attrs) }, have.has(p.offerId), onlyActive);
    return { offerId: p.offerId, name: p.name, status: p.status, price: p.price, fbs: p.fbs, fbo: p.fbo, ...c };
  });
  const count = (r: PreviewRow['result']) => rows.filter((x) => x.result === r).length;
  return { rows, summary: { total: rows.length, create: count('create'), exists: count('exists'), skip: count('skip'), error: count('error'), fbo: rows.filter((r) => r.result === 'create' && r.fbo > 0).length } };
}

// ---------- перенос ----------

type ItemResult = { offerId: string; name: string; state: 'pending' | 'imported' | 'failed'; message: string };
type Job = { id: string; startedAt: string; finishedAt: string | null; running: boolean; total: number; done: number; items: ItemResult[]; error: string | null };
let job: Job | null = null;

function publicJob() {
  if (!job) return null;
  const c = (s: ItemResult['state']) => job!.items.filter((i) => i.state === s).length;
  return { ...job, imported: c('imported'), failed: c('failed'), pending: c('pending') };
}
export const getJob = publicJob;

export async function startTransfer(onlyActive: boolean) {
  if (job?.running) throw Object.assign(new Error('Перенос уже идёт — дождитесь окончания'), { status: 409 });
  const src = await sourceCreds();
  const dst = targetCreds();
  if (!src || !dst) throw Object.assign(new Error('Не заданы оба кабинета'), { status: 400 });
  job = { id: String(Date.now()), startedAt: new Date().toISOString(), finishedAt: null, running: true, total: 0, done: 0, items: [], error: null };
  const current = job;
  runTransfer(current, src, dst, onlyActive).catch((e) => {
    current.error = String(e?.message ?? e);
    logger.error({ err: current.error }, '[OzonTransfer] перенос упал');
  }).finally(() => { current.running = false; current.finishedAt = new Date().toISOString(); });
  return publicJob();
}

async function runTransfer(j: Job, src: OzCreds, dst: OzCreds, onlyActive: boolean) {
  const products = await readCatalog(src, true);
  const dstPost = ozonPoster(dst);
  const have = new Set((await listAll(dstPost)).map((x) => String(x.offer_id)));
  const vatByOffer = await readVat(src, products.map((p) => p.offerId));
  const todo = products.filter((p) => classify({ ...p, hasAttrs: Boolean(p.attrs) }, have.has(p.offerId), onlyActive).result === 'create');
  j.total = todo.length;
  j.items = todo.map((p) => ({ offerId: p.offerId, name: p.name, state: 'pending', message: 'Ждёт отправки' }));
  const byOffer = new Map(j.items.map((i) => [i.offerId, i]));

  for (const part of chunk(todo, 100)) {
    const items = part.map((p) => buildImportItem({ ...p, vat: vatByOffer.get(p.offerId) }, p.attrs));
    let taskId: number | null = null;
    try {
      const r = await dstPost('/v3/product/import', { items });
      taskId = r?.result?.task_id ?? null;
    } catch (e: any) {
      for (const p of part) Object.assign(byOffer.get(p.offerId)!, { state: 'failed', message: String(e?.message ?? e) });
      j.done += part.length;
      continue;
    }
    for (const p of part) byOffer.get(p.offerId)!.message = 'Отправлено, Ozon обрабатывает';
    // ждём результат задачи импорта (обычно 10–60 секунд)
    for (let t = 0; t < 60 && taskId; t++) {
      await sleep(5000);
      const info = await dstPost('/v1/product/import/info', { task_id: taskId }).catch(() => null);
      const res: any[] = info?.result?.items ?? [];
      let pending = 0;
      for (const it of res) {
        const row = byOffer.get(String(it.offer_id));
        if (!row) continue;
        const errs = (it.errors ?? []).map((e: any) => [e.attribute_name, e.description || e.message || e.code].filter(Boolean).join(': '));
        if (it.status === 'imported') Object.assign(row, { state: 'imported', message: errs.length ? `Создан, замечания: ${errs.slice(0, 2).join('; ')}` : 'Создан, на проверке Ozon' });
        else if (it.status === 'failed') Object.assign(row, { state: 'failed', message: errs.slice(0, 3).join('; ') || 'Ozon отклонил' });
        else pending++;
      }
      if (res.length && pending === 0) break;
    }
    j.done += part.length;
  }
}

async function readVat(creds: OzCreds, offers: string[]) {
  const post = ozonPoster(creds);
  const m = new Map<string, string>();
  for (const part of chunk(offers, 100)) {
    const r = await post('/v3/product/info/list', { offer_id: part }).catch(() => null);
    for (const it of r?.items ?? []) m.set(String(it.offer_id), String(it.vat ?? '0'));
  }
  return m;
}

// ---------- статусы, цены и остатки ----------

export async function compareStatuses() {
  const src = await sourceCreds();
  const dst = targetCreds();
  if (!src || !dst) throw Object.assign(new Error('Не заданы оба кабинета'), { status: 400 });
  const [a, b] = await Promise.all([readCatalog(src, false), readCatalog(dst, false)]);
  const inDst = new Map(b.map((p) => [p.offerId, p]));
  const rows = a.map((p) => {
    const d = inDst.get(p.offerId);
    return { offerId: p.offerId, name: p.name, sourceStatus: p.status, sourceFbs: p.fbs, sourceFbo: p.fbo, targetStatus: d ? d.status || 'создаётся' : null, targetFbs: d ? d.fbs : null, price: p.price };
  });
  return { rows, summary: { source: a.length, inTarget: rows.filter((r) => r.targetStatus).length, onSaleTarget: rows.filter((r) => isSelling(r.targetStatus ?? '')).length } };
}

/** Цены (с минимальной) и остатки FBS из старого кабинета → в новый. */
export async function copyPricesAndStocks(warehouseIdRaw: unknown) {
  const warehouseId = String(warehouseIdRaw ?? '').trim();
  if (!/^\d+$/.test(warehouseId)) throw Object.assign(new Error('Выберите склад FBS кабинета-получателя'), { status: 400 });
  const src = await sourceCreds();
  const dst = targetCreds();
  if (!src || !dst) throw Object.assign(new Error('Не заданы оба кабинета'), { status: 400 });
  const [a, b] = await Promise.all([readCatalog(src, false), readCatalog(dst, false)]);
  const srcBy = new Map(a.map((p) => [p.offerId, p]));
  const ready = b.filter((p) => srcBy.has(p.offerId) && p.productId);
  const post = ozonPoster(dst);
  let prices = 0, stocks = 0;
  const errors: string[] = [];
  for (const part of chunk(ready, 100)) {
    const body = part.map((p) => { const s = srcBy.get(p.offerId)!; return { offer_id: p.offerId, price: priceStr(s.price), old_price: s.oldPrice > s.price ? priceStr(s.oldPrice) : '0', min_price: s.minPrice > 0 ? priceStr(s.minPrice) : undefined, currency_code: s.currency }; });
    try {
      const r = await post('/v1/product/import/prices', { prices: body });
      for (const x of r?.result ?? []) { if (x.updated) prices++; else if (x.errors?.length) errors.push(`${x.offer_id}: ${x.errors[0]?.message ?? x.errors[0]?.code}`); }
    } catch (e: any) { errors.push(String(e?.message ?? e)); }
    const st = part.map((p) => ({ offer_id: p.offerId, stock: srcBy.get(p.offerId)!.fbs, warehouse_id: Number(warehouseId) }));
    try {
      const r = await post('/v2/products/stocks', { stocks: st });
      for (const x of r?.result ?? []) { if (x.updated) stocks++; else if (x.errors?.length) errors.push(`${x.offer_id}: ${x.errors[0]?.message ?? x.errors[0]?.code}`); }
    } catch (e: any) { errors.push(String(e?.message ?? e)); }
  }
  return { products: ready.length, prices, stocks, errors: errors.slice(0, 30), errorsTotal: errors.length };
}

/** Обнулить остатки FBS в старом кабинете — только у товаров, которые уже есть в новом. */
export async function zeroSourceStocks() {
  const src = await sourceCreds();
  const dst = targetCreds();
  if (!src || !dst) throw Object.assign(new Error('Не заданы оба кабинета'), { status: 400 });
  const b = await readCatalog(dst, false);
  const inDst = new Set(b.filter((p) => isSelling(p.status)).map((p) => p.offerId));
  const a = (await readCatalog(src, false)).filter((p) => inDst.has(p.offerId) && p.fbs > 0);
  const post = ozonPoster(src);
  const w = await post('/v2/warehouse/list', {});
  const whs: string[] = (w?.warehouses ?? []).map((x: any) => String(x.warehouse_id));
  let zeroed = 0;
  const errors: string[] = [];
  for (const part of chunk(a.flatMap((p) => whs.map((wid) => ({ offer_id: p.offerId, stock: 0, warehouse_id: Number(wid) }))), 100)) {
    try {
      const r = await post('/v2/products/stocks', { stocks: part });
      for (const x of r?.result ?? []) { if (x.updated) zeroed++; else if (x.errors?.length && !/not.?found|не найден/i.test(String(x.errors[0]?.message ?? ''))) errors.push(`${x.offer_id}: ${x.errors[0]?.message ?? x.errors[0]?.code}`); }
    } catch (e: any) { errors.push(String(e?.message ?? e)); }
  }
  return { products: a.length, warehouses: whs.length, zeroed, errors: errors.slice(0, 30) };
}
