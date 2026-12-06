/**
 * Озон-менеджер как аналитик карточек и цен (недельный разбор).
 *
 * Правила владельца (06.12.2026):
 *  - ЦЕНЫ и юнит-экономику бот только СМОТРИТ: минимальную цену для акций владелец ставит сам на Ozon,
 *    ниже неё не опускаемся. Методов смены цены здесь нет и боту они не даются.
 *  - КАРТОЧКИ (характеристики, описание, состав) бот может править сам — но только текстовые/числовые
 *    характеристики (не словарные), кроме бренда, названия, типа и модели. Всё, что поменял, пишется в
 *    OzonCardChange: «что было → что стало», чтобы откатить одной командой.
 *  - РЕКЛАМА — отдельно, только по кнопке владельца (Performance API, следующий этап).
 */
import ExcelJS from 'exceljs';
import { prisma } from '../db/prisma';
import { friendOzonClient, ozonClient, parseOzonKeyPair } from '../integrations/ozon.client';
import { logger } from '../utils/logger';

/** Эти характеристики бот не трогает никогда: от них зависит, тот ли это вообще товар. */
export const LOCKED_ATTRIBUTES = new Set<number>([
  85, // Бренд
  4180, // Название
  8229, // Тип
  9048, // Название модели
  4194, // Изображение (главное)
  4195, // Изображения
  4497, // Вес с упаковкой (логистика, штрафы)
  9454, // Количество в упаковке / кратность
]);

/** Какой магазин: own — наш, friend — «Озон друга» (ключ FRIEND_OZON_KEY в «Ключах сервисов»). */
export type OzonStoreKey = 'own' | 'friend';
export const friendStoreConfigured = () => !!parseOzonKeyPair(process.env.FRIEND_OZON_KEY);
export const clientFor = (store: OzonStoreKey = 'own') => (store === 'friend' ? friendOzonClient : ozonClient);
export const storeLabel = (store: OzonStoreKey = 'own') => (store === 'friend' ? (process.env.FRIEND_OZON_LABEL || 'Озон друга').slice(0, 40) : 'Мой Озон');

type AttrValue = { dictionary_value_id?: number; value?: string };
type ProductAttr = { id: number; complex_id?: number; values?: AttrValue[] };
type CategoryAttr = { id: number; name: string; description?: string; type?: string; is_required?: boolean; is_collection?: boolean; dictionary_id?: number; group_name?: string; attribute_complex_id?: number };

const valuesText = (a?: ProductAttr) => (a?.values ?? []).map((v) => String(v.value ?? '')).filter(Boolean);

/** Разбор одной карточки: рейтинг контента Ozon, что не выполнено, какие характеристики пустые и что бот может заполнить. */
export async function cardAudit(offerId: string, store: OzonStoreKey = 'own') {
  const c = clientFor(store);
  const [item] = await c.fetchProductAttributes([offerId]).catch(() => [] as any[]);
  if (!item) return { error: `артикул ${offerId} в магазине «${storeLabel(store)}» не найден — найди товар через find_product (по названию, SKU или ссылке)` };
  const [catAttrs, description, skuMap] = await Promise.all([
    c.fetchCategoryAttributes(Number(item.description_category_id), Number(item.type_id)).catch(() => [] as CategoryAttr[]),
    c.fetchProductDescription(offerId).catch(() => ''),
    c.fetchSkusByOffer([offerId]).catch(() => new Map<string, string>()),
  ]);
  const sku = skuMap.get(offerId);
  const [rating] = sku ? await c.fetchContentRating([sku]).catch(() => []) : [];
  const have = new Map<number, ProductAttr>((item.attributes ?? []).map((a: ProductAttr) => [Number(a.id), a]));
  const filled: Array<{ id: number; name: string; value: string }> = [];
  const empty: Array<{ id: number; name: string; required: boolean; botCanFill: boolean; hint?: string }> = [];
  for (const c of catAttrs as CategoryAttr[]) {
    const vals = valuesText(have.get(Number(c.id)));
    if (vals.length) filled.push({ id: c.id, name: c.name, value: vals.join('; ').slice(0, 200) });
    else empty.push({ id: c.id, name: c.name, required: !!c.is_required, botCanFill: !(c.dictionary_id && c.dictionary_id > 0) && !LOCKED_ATTRIBUTES.has(Number(c.id)), hint: c.description?.slice(0, 160) });
  }
  return {
    store: storeLabel(store), offerId, sku: sku ?? null, name: item.name,
    contentRating: rating ? {
      total: rating.rating,
      groups: (rating.groups ?? []).map((g: any) => ({
        name: g.name, rating: g.rating,
        notDone: (g.conditions ?? []).filter((x: any) => !x.fulfilled).map((x: any) => x.description),
        improve: (g.improve_attributes ?? []).map((x: any) => x.name),
      })),
    } : null,
    images: (item.images ?? []).length,
    description: description.slice(0, 2500),
    filled,
    empty: empty.sort((a, b) => Number(b.required) - Number(a.required)).slice(0, 60),
    rules: 'Сам можно заполнять/исправлять только характеристики с botCanFill (текст и числа). Словарные (botCanFill=false) — посоветовать владельцу, какое значение выбрать в кабинете Ozon.',
  };
}

/**
 * Правка карточки ботом, с журналом для отката. Наш магазин — сразу (так решил владелец).
 * Магазин друга — только после кнопки «✅ Заполнить»: сохраняем как pending, применяет applyPendingChange.
 */
export async function cardUpdate(offerId: string, changes: Array<{ attribute_id: number; value: string }>, reason?: string, store: OzonStoreKey = 'own') {
  const list = (changes ?? []).filter((c) => c && Number.isFinite(Number(c.attribute_id)) && String(c.value ?? '').trim());
  if (!list.length) return { error: 'нет изменений' };
  const client = clientFor(store);
  const [item] = await client.fetchProductAttributes([offerId]).catch(() => [] as any[]);
  if (!item) return { error: `артикул ${offerId} в магазине «${storeLabel(store)}» не найден` };
  const catAttrs: CategoryAttr[] = await client.fetchCategoryAttributes(Number(item.description_category_id), Number(item.type_id));
  const byId = new Map(catAttrs.map((c) => [Number(c.id), c]));
  const have = new Map<number, ProductAttr>((item.attributes ?? []).map((a: ProductAttr) => [Number(a.id), a]));
  const refused: Array<{ attribute_id: number; why: string }> = [];
  const apply: Array<{ id: number; name: string; before: string[]; after: string[]; complexId: number }> = [];
  for (const c of list) {
    const id = Number(c.attribute_id);
    const meta = byId.get(id);
    if (!meta) { refused.push({ attribute_id: id, why: 'такой характеристики нет в категории' }); continue; }
    if (LOCKED_ATTRIBUTES.has(id)) { refused.push({ attribute_id: id, why: `«${meta.name}» бот не меняет` }); continue; }
    if (meta.dictionary_id && meta.dictionary_id > 0) { refused.push({ attribute_id: id, why: `«${meta.name}» — значение из списка Ozon, выбрать в кабинете` }); continue; }
    const value = String(c.value).trim().slice(0, id === 4191 ? 6000 : 1000);
    apply.push({ id, name: meta.name, before: valuesText(have.get(id)), after: [value], complexId: Number(meta.attribute_complex_id ?? 0) });
  }
  if (!apply.length) return { applied: [], refused };
  const planned = apply.map((a) => ({ name: a.name, before: a.before.join('; ').slice(0, 200) || '—', after: a.after.join('; ').slice(0, 200) }));
  if (store === 'friend') {
    const pending = await prisma.ozonCardChange.create({
      data: { offerId, store, status: 'pending', changes: JSON.stringify(apply), reason: reason?.slice(0, 500) ?? null },
    });
    return {
      needsApproval: true, changeId: pending.id, planned, refused,
      note: 'Это магазин друга: ничего ещё НЕ изменено. Под ответом кнопка «✅ Заполнить» — правка уйдёт в Ozon только после нажатия. Напиши владельцу, что было → что станет.',
    };
  }
  const taskId = await client.updateProductAttributes([{
    offer_id: offerId,
    attributes: apply.map((a) => ({ id: a.id, complex_id: a.complexId, values: a.after.map((v) => ({ value: v })) })),
  }]);
  const log = await prisma.ozonCardChange.create({
    data: { offerId, store, status: 'applied', changes: JSON.stringify(apply), reason: reason?.slice(0, 500) ?? null, taskId },
  });
  logger.info({ offerId, ids: apply.map((a) => a.id), taskId }, '[OzonBot] карточка изменена ботом');
  return {
    changeId: log.id, taskId,
    applied: planned,
    refused,
    note: 'Ozon проверит карточку модерацией (обычно до суток). Откатить: card_revert с changeId.',
  };
}

/** Вернуть карточку как было до правки бота. */
export async function cardRevert(changeId?: string, offerId?: string) {
  const row = changeId
    ? await prisma.ozonCardChange.findUnique({ where: { id: changeId } })
    : offerId ? await prisma.ozonCardChange.findFirst({ where: { offerId, revertedAt: null, status: 'applied' }, orderBy: { createdAt: 'desc' } }) : null;
  if (!row) return { error: 'правка не найдена' };
  if (row.status !== 'applied') return { error: row.status === 'pending' ? 'эта правка ещё не применена (ждёт кнопки)' : 'эта правка была отменена' };
  if (row.revertedAt) return { error: 'эта правка уже откачена' };
  const changes = JSON.parse(row.changes) as Array<{ id: number; name: string; before: string[]; complexId?: number }>;
  const taskId = await clientFor(row.store as OzonStoreKey).updateProductAttributes([{
    offer_id: row.offerId,
    attributes: changes.map((c) => ({ id: c.id, complex_id: Number(c.complexId ?? 0), values: (c.before.length ? c.before : ['']).map((v) => ({ value: v })) })),
  }]);
  await prisma.ozonCardChange.update({ where: { id: row.id }, data: { revertedAt: new Date() } });
  return { reverted: changes.map((c) => c.name), offerId: row.offerId, store: storeLabel(row.store as OzonStoreKey), taskId };
}

/** Кнопка «✅ Заполнить» под предложением правки карточки друга. */
export async function applyPendingChange(changeId: string): Promise<{ ok: boolean; text: string }> {
  const row = await prisma.ozonCardChange.findUnique({ where: { id: changeId } });
  if (!row) return { ok: false, text: 'Правка не найдена.' };
  if (row.status === 'applied') return { ok: false, text: 'Эта правка уже применена.' };
  if (row.status !== 'pending') return { ok: false, text: 'Эта правка отменена.' };
  const changes = JSON.parse(row.changes) as Array<{ id: number; name: string; before: string[]; after: string[]; complexId?: number }>;
  const taskId = await clientFor(row.store as OzonStoreKey).updateProductAttributes([{
    offer_id: row.offerId,
    attributes: changes.map((c) => ({ id: c.id, complex_id: Number(c.complexId ?? 0), values: c.after.map((v) => ({ value: v })) })),
  }]);
  await prisma.ozonCardChange.update({ where: { id: row.id }, data: { status: 'applied', taskId } });
  logger.info({ offerId: row.offerId, store: row.store, taskId }, '[OzonBot] правка карточки применена по кнопке');
  return { ok: true, text: `✅ Отправил в Ozon (${storeLabel(row.store as OzonStoreKey)}, ${row.offerId}): ${changes.map((c) => c.name).join(', ')}.\nOzon проверит до суток. Откатить: «верни как было ${row.offerId}».` };
}

/** Кнопка «✖ Не надо». */
export async function cancelPendingChange(changeId: string): Promise<string> {
  const row = await prisma.ozonCardChange.findUnique({ where: { id: changeId } });
  if (!row || row.status !== 'pending') return 'Нечего отменять.';
  await prisma.ozonCardChange.update({ where: { id: row.id }, data: { status: 'cancelled' } });
  return 'Ок, карточку не меняю.';
}

/** Последние правки карточек ботом (для отчёта и отката). */
export async function cardChanges(limit = 10, store: OzonStoreKey = 'own') {
  const rows = await prisma.ozonCardChange.findMany({ where: { store }, orderBy: { createdAt: 'desc' }, take: Math.min(Math.max(limit, 1), 30) });
  return rows.map((r) => ({ changeId: r.id, offerId: r.offerId, at: r.createdAt, status: r.status, reverted: !!r.revertedAt, reason: r.reason, changes: (JSON.parse(r.changes) as any[]).map((c) => c.name) }));
}

const num = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);

/**
 * Цена, минимальная цена владельца, индекс цены Ozon и маржа по юнит-экономике — ТОЛЬКО ЧТЕНИЕ.
 * Маржа — оценка: цена − себестоимость − комиссия Ozon − логистика − эквайринг − налог 4%.
 */
export async function priceCheck(offerIds: string[], store: OzonStoreKey = 'own') {
  const ids = [...new Set((offerIds ?? []).map(String).filter(Boolean))].slice(0, 50);
  if (!ids.length) return { error: 'нет артикулов' };
  // Себестоимость знаем только своих товаров (база админки); у друга — своя админка.
  const [items, costs] = await Promise.all([
    clientFor(store).fetchPriceInfo(ids),
    store === 'own'
      ? prisma.product.findMany({ where: { OR: [{ ozonOfferId: { in: ids } }, { sku: { in: ids } }] }, select: { sku: true, ozonOfferId: true, costPrice: true, packagingCost: true, name: true } })
      : Promise.resolve([] as any[]),
  ]);
  const costOf = new Map<string, { cost: number; name: string }>();
  for (const c of costs as any[]) {
    const v = { cost: num(c.costPrice) + num(c.packagingCost), name: c.name };
    if (c.ozonOfferId) costOf.set(c.ozonOfferId, v);
    if (!costOf.has(c.sku)) costOf.set(c.sku, v);
  }
  const color = (c?: string) => ({ GREEN: 'выгодный 🟢', YELLOW: 'умеренный 🟡', RED: 'невыгодный 🔴', SUPER: 'супервыгодный 🟢', WITHOUT_INDEX: 'нет индекса' } as Record<string, string>)[String(c)] ?? String(c ?? '—');
  return items.map((it: any) => {
    const p = it.price ?? {};
    const sell = num(p.marketing_seller_price) || num(p.price);
    const cm = it.commissions ?? {};
    const cost = costOf.get(String(it.offer_id));
    const est = (pct: number, logistics: number) => {
      if (!cost || !cost.cost || !sell) return null;
      const profit = sell - cost.cost - (sell * pct) / 100 - logistics - num(it.acquiring) - sell * 0.04;
      return { profit: Math.round(profit), marginPct: Math.round((profit / sell) * 1000) / 10 };
    };
    const pi = it.price_indexes ?? {};
    return {
      offerId: it.offer_id, name: cost?.name ?? null,
      price: num(p.price), oldPrice: num(p.old_price), sellingNow: sell, minPriceByOwner: num(p.min_price) || null,
      costPrice: cost?.cost ?? null,
      fbs: est(num(cm.sales_percent_fbs), num(cm.fbs_direct_flow_trans_max_amount)),
      fbo: est(num(cm.sales_percent_fbo), num(cm.fbo_direct_flow_trans_max_amount)),
      priceIndex: color(pi.color_index),
      minCompetitorOnOzon: num(pi.ozon_index_data?.min_price) || null,
      minCompetitorOutside: num(pi.external_index_data?.min_price) || null,
      actions: (it.marketing_actions?.actions ?? []).map((a: any) => a.title).slice(0, 5),
      rule: store === 'own'
        ? 'Только для совета. Цену и минимальную цену меняет владелец сам; ниже minPriceByOwner не советовать.'
        : 'Магазин друга: себестоимости нет — прибыль и маржу не считать. Цены только для совета.',
    };
  });
}

// ---------------------------------------------------------------- поиск товара: артикул, SKU, ссылка, название

const catalogCache = new Map<OzonStoreKey, { at: number; items: Array<{ offerId: string; name: string }> }>();
const norm = (v: string) => String(v ?? '').toLowerCase().replace(/ё/g, 'е').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

async function catalogOf(store: OzonStoreKey) {
  const hit = catalogCache.get(store);
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit.items;
  const items = (await clientFor(store).fetchCatalog()).map((x) => ({ offerId: x.offerId, name: x.name }));
  catalogCache.set(store, { at: Date.now(), items });
  return items;
}
export function resetCatalogCache() { catalogCache.clear(); }

/** SKU из ссылки ozon.kz/ozon.ru: …/product/nazvanie-1834467291/ → 1834467291. */
export function skuFromOzonLink(text: string): string | null {
  const m = String(text ?? '').match(/ozon\.[a-z]{2,3}\/(?:[\w-]+\/)*product\/[^\s?#]*?(\d{5,})\/?(?=[?#\s]|$)/i);
  return m ? m[1] : null;
}

/** Найти товар по тому, как его назвал владелец: артикул продавца, SKU Ozon, ссылка или часть названия. */
export async function findProduct(query: string, store: OzonStoreKey = 'own') {
  const q = String(query ?? '').trim().slice(0, 300);
  if (!q) return { error: 'пустой запрос' };
  const c = clientFor(store);
  const label = storeLabel(store);
  const linkSku = skuFromOzonLink(q);
  if (linkSku) {
    const found = await c.fetchProductsBySku([linkSku]).catch(() => []);
    return found.length
      ? { store: label, how: 'ссылка → SKU', matches: found }
      : { store: label, matches: [], note: `SKU ${linkSku} из ссылки не найден в магазине «${label}» — возможно, это товар другого продавца.` };
  }
  if (/^ozon\.[a-z]+\/t\//i.test(q.replace(/^https?:\/\//, ''))) {
    return { store: label, matches: [], note: 'Это короткая ссылка — откройте её и пришлите полную ссылку (с /product/) или название товара.' };
  }
  const token = q.replace(/^артикул\s*/i, '').trim();
  if (!/\s/.test(token)) {
    const [exact] = await c.fetchProductAttributes([token]).catch(() => [] as any[]);
    if (exact) return { store: label, how: 'артикул', matches: [{ offerId: token, name: String(exact.name ?? '') }] };
    if (/^\d{4,}$/.test(token)) {
      const bySku = await c.fetchProductsBySku([token]).catch(() => []);
      if (bySku.length) return { store: label, how: 'SKU Ozon', matches: bySku };
    }
  }
  const words = norm(q).split(' ').filter((w) => w.length >= 2 && !['проверь', 'карточку', 'карточка', 'товар', 'разбери', 'цены', 'цена', 'на'].includes(w));
  if (!words.length) return { store: label, matches: [], note: 'Не понял, какой товар. Напишите часть названия, артикул, SKU или ссылку.' };
  const catalog = await catalogOf(store);
  const scored = catalog.map((p) => {
    const hay = norm(`${p.name} ${p.offerId}`);
    return { ...p, score: words.filter((w) => hay.includes(w)).length };
  }).filter((p) => p.score > 0);
  const best = Math.max(0, ...scored.map((p) => p.score));
  const need = words.length <= 2 ? words.length : Math.ceil(words.length * 0.6);
  const matches = scored.filter((p) => p.score === best && best >= need).slice(0, 8).map(({ offerId, name }) => ({ offerId, name }));
  return matches.length
    ? { store: label, how: 'название', matches, more: scored.filter((p) => p.score === best).length > 8 }
    : { store: label, matches: [], note: `По словам «${q}» в магазине «${label}» ничего не нашёл (в каталоге ${catalog.length} товаров на продаже).` };
}

/** Excel/CSV из Ozon (например «Поисковые запросы») → компактная таблица текстом для Claude. */
export async function reportFileToText(buf: Buffer, fileName: string, maxChars = 45000): Promise<{ text: string; rows: number; sheets: string[] }> {
  const lower = fileName.toLowerCase();
  const lines: string[] = [];
  const sheets: string[] = [];
  let rows = 0;
  if (lower.endsWith('.csv')) {
    const body = buf.toString('utf8').replace(/^﻿/, '');
    for (const l of body.split(/\r?\n/)) { if (l.trim()) { lines.push(l.replace(/;/g, '\t')); rows++; } }
    sheets.push('csv');
  } else {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf as any);
    wb.eachSheet((ws) => {
      sheets.push(ws.name);
      lines.push(`### Лист: ${ws.name}`);
      ws.eachRow({ includeEmpty: false }, (row) => {
        const cells = (row.values as any[]).slice(1).map((v) => {
          if (v == null) return '';
          if (typeof v === 'object') return String(v.result ?? v.text ?? (v.richText ? v.richText.map((t: any) => t.text).join('') : '') ?? '');
          return String(v);
        });
        if (cells.some((c) => c.trim())) { lines.push(cells.join('\t')); rows++; }
      });
    });
  }
  let text = lines.join('\n');
  if (text.length > maxChars) text = text.slice(0, maxChars) + `\n… (обрезано, всего строк ${rows})`;
  return { text, rows, sheets };
}

/** Задание Claude на недельный разбор по присланному отчёту. */
export function weeklyReviewPrompt(fileName: string, table: string, userNote?: string) {
  return [
    `Владелец прислал отчёт Ozon «${fileName}». Сделай НЕДЕЛЬНЫЙ РАЗБОР как топовый менеджер Ozon.`,
    userNote ? `Комментарий владельца: ${userNote}` : '',
    '1) По отчёту: какие запросы и товары тянут вверх (частота, показы, переходы, конверсия высокие), какие упускаем (показы есть — переходов/заказов мало), какие тянут вниз (мало показов, низкая позиция, нулевые запросы).',
    '2) По 3–5 самым проблемным товарам вызови card_audit и price_check. Если в карточке пустые или слабые характеристики с botCanFill, а в отчёте видно, что покупатели ищут эти слова — ЗАПОЛНИ их сам через card_update (коротко, по делу, без выдумок, только то, что точно верно для товара; описание — дополни ключевыми словами из частых запросов, сохранив смысл). Словарные характеристики — скажи, что выбрать в кабинете.',
    '3) Цены НЕ меняй (у тебя и нет такого инструмента): по price_check скажи индекс цены, маржу FBS/FBO и минимальную цену владельца. Если до выгодного индекса можно опуститься только ниже минимальной цены — так и скажи и предложи другие рычаги (FBO, фото, отзывы, характеристики, реклама).',
    '4) Итог: 🟢 тянут вверх, 🟡 упускаем, 🔴 тянут вниз — по каждому товару одна строка «почему → что сделать». Внизу — что ты изменил в карточках (с changeId для отката).',
    '',
    'Таблица отчёта (табуляция между столбцами):',
    table,
  ].filter(Boolean).join('\n');
}
