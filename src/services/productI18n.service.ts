/**
 * Автоперевод витрины My Market на языки приложения: название и описание товара,
 * названия разделов/подкатегорий/типов каталога. Перевод делает ИИ (тот же ключ Anthropic,
 * что у Баурсака), результат хранится в базе — приложение само показывает нужный язык.
 * Ручная правка из админки помечается и автоматом не перезаписывается.
 */
import { createHash } from 'node:crypto';
import { prisma } from '../db/prisma';
import { logger } from '../utils/logger';
import { DEFAULT_MODEL } from './assistant.service';

export const I18N_LANGS = ['kk', 'en', 'zh', 'ko', 'uz', 'ky', 'tr'] as const;
export type I18nLang = (typeof I18N_LANGS)[number];
const LANG_NAMES: Record<I18nLang, string> = {
  kk: 'казахский (кириллица)', en: 'английский', zh: 'китайский (упрощённый)', ko: 'корейский',
  uz: 'узбекский (латиница)', ky: 'кыргызский', tr: 'турецкий',
};

export interface ProductText { name?: string; description?: string }
export type ProductI18n = Partial<Record<I18nLang, ProductText>>;

const CJK = /[\u3400-\u9fff\uf900-\ufaff]/;
const HANGUL = /[\u1100-\u11ff\u3130-\u318f\uac00-\ud7af]/;
const CYR = /[\u0400-\u04ff]/;
const LAT = /[A-Za-z\u00c0-\u024f]/;

/**
 * Перевод написан «своим» письмом языка? ИИ на больших пачках иногда путает языки
 * («Ұзын袖 кофталар», «Tolstovkalar ve худи») — такие переводы не сохраняем.
 */
export function scriptOk(lang: I18nLang, source: string, text: string): boolean {
  const srcCyr = CYR.test(source);
  const srcLat = LAT.test(source);
  switch (lang) {
    case 'kk': case 'ky':
      return !CJK.test(text) && !HANGUL.test(text) && (srcLat || !LAT.test(text));
    case 'en': case 'uz': case 'tr':
      return !CJK.test(text) && !HANGUL.test(text) && !CYR.test(text);
    case 'zh':
      return !HANGUL.test(text) && !CYR.test(text) && (!srcCyr || CJK.test(text));
    case 'ko':
      return !CJK.test(text) && !CYR.test(text) && (!srcCyr || HANGUL.test(text));
  }
}

/** Есть ли в сохранённом переводе строки «чужим» письмом. */
export function hasBadScript(source: Record<string, string>, i18n: any): boolean {
  if (!i18n || typeof i18n !== 'object') return false;
  for (const lang of I18N_LANGS) {
    const v = i18n[lang];
    if (!v) continue;
    if (typeof v === 'string') { if (!scriptOk(lang, source.text ?? '', v)) return true; continue; }
    for (const k of Object.keys(source)) if (typeof v[k] === 'string' && !scriptOk(lang, source[k], v[k])) return true;
  }
  return false;
}

/** Отпечаток русского текста: изменился — переводим заново. */
export function sourceHash(name: string, description?: string | null): string {
  return createHash('sha1').update(`${name}\u0000${description ?? ''}`).digest('hex').slice(0, 16);
}

function systemPrompt(): string {
  return [
    'Ты переводчик интернет-магазина My Market (Казахстан). Переводи тексты товаров с русского на языки:',
    I18N_LANGS.map((l) => `${l} — ${LANG_NAMES[l]}`).join('; ') + '.',
    'Правила: бренды, модели, артикулы, размеры, числа и единицы не переводи и не меняй. Пиши естественно, как в магазине.',
    'Сохраняй переносы строк описания. Ничего не добавляй от себя.',
    'Каждый язык пиши только своим письмом и не смешивай языки: kk и ky — только кириллица (без латиницы и иероглифов),',
    'uz — только латиница, en и tr — латиница, zh — иероглифы, ko — хангыль. Русские слова в переводе не оставляй.',
    'Ответ — только JSON без пояснений: {"<код языка>": {"<ключ>": "<перевод>"}} с теми же ключами, что во входе.',
  ].join('\n');
}

/** Один запрос к ИИ: перевести набор строк {ключ: русский текст} на все языки. null — ИИ недоступен. */
export async function translateTexts(texts: Record<string, string>, fetchImpl: typeof fetch = fetch): Promise<Partial<Record<I18nLang, Record<string, string>>> | null> {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey || !Object.keys(texts).length) return null;
  try {
    const res = await fetchImpl('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({
        model: process.env.TRANSLATE_MODEL || process.env.ASSISTANT_MODEL || DEFAULT_MODEL,
        max_tokens: 8000,
        system: systemPrompt(),
        messages: [{ role: 'user', content: JSON.stringify(texts) }],
      }),
      signal: AbortSignal.timeout(90_000),
    } as any);
    if (!res.ok) {
      logger.warn({ status: res.status }, '[i18n] ИИ не ответил');
      return null;
    }
    const data: any = await res.json();
    const raw = (data?.content ?? []).filter((c: any) => c?.type === 'text').map((c: any) => c.text).join('');
    const start = raw.indexOf('{');
    const end = raw.lastIndexOf('}');
    if (start < 0 || end <= start) return null;
    const parsed = JSON.parse(raw.slice(start, end + 1));
    const out: Partial<Record<I18nLang, Record<string, string>>> = {};
    for (const lang of I18N_LANGS) {
      const block = parsed?.[lang];
      if (!block || typeof block !== 'object') continue;
      const clean: Record<string, string> = {};
      for (const k of Object.keys(texts)) {
        const v = block[k];
        if (typeof v === 'string' && v.trim() && scriptOk(lang, texts[k], v)) clean[k] = v.trim().slice(0, 6000);
      }
      out[lang] = clean;
    }
    return out;
  } catch (err: any) {
    logger.warn({ err: String(err?.message ?? err) }, '[i18n] ошибка перевода');
    return null;
  }
}

/** Склеить автоперевод с ручными правками: языки из manual не трогаем. */
export function mergeProductI18n(prev: ProductI18n | null | undefined, auto: Partial<Record<I18nLang, Record<string, string>>>, manual: string[]): ProductI18n {
  const next: ProductI18n = { ...(prev ?? {}) };
  for (const lang of I18N_LANGS) {
    if (manual.includes(lang)) continue;
    const t = auto[lang];
    if (!t) continue;
    if (!t.name && !t.description) { delete next[lang]; continue; }
    next[lang] = { ...(t.name ? { name: t.name } : {}), ...(t.description ? { description: t.description } : {}) };
  }
  return next;
}

let running = false;

/**
 * Перевести товары витрины, у которых перевода нет или русский текст изменился.
 * За раз — не больше limit товаров (по одному запросу к ИИ на товар).
 */
export async function translatePendingProducts(where: any, limit = 15): Promise<{ done: number; left: number }> {
  if (!process.env.ANTHROPIC_API_KEY) return { done: 0, left: 0 };
  const rows: any[] = await prisma.product.findMany({ where, select: { id: true, name: true, description: true, i18n: true, i18nHash: true, i18nManual: true } });
  const pending = rows.filter((p) => p.i18nHash !== sourceHash(p.name, p.description)
    || hasBadScript({ name: p.name, ...(p.description ? { description: String(p.description).slice(0, 3000) } : {}) }, p.i18n));
  let done = 0;
  for (const p of pending.slice(0, limit)) {
    const texts: Record<string, string> = { name: p.name };
    if (p.description) texts.description = String(p.description).slice(0, 3000);
    const auto = await translateTexts(texts);
    if (!auto) break; // ИИ недоступен — попробуем в следующий раз
    const manual: string[] = Array.isArray(p.i18nManual) ? p.i18nManual : [];
    await prisma.product.update({ where: { id: p.id }, data: { i18n: mergeProductI18n(p.i18n, auto, manual) as any, i18nHash: sourceHash(p.name, p.description) } });
    done++;
  }
  return { done, left: Math.max(0, pending.length - done) };
}

/** Перевести подписи каталога (разделы, подкатегории, типы), которых ещё нет в словаре. */
export async function translateCatalogLabels(labels: string[]): Promise<number> {
  if (!process.env.ANTHROPIC_API_KEY) return 0;
  const uniq = Array.from(new Set(labels.map((l) => String(l ?? '').trim()).filter(Boolean)));
  if (!uniq.length) return 0;
  const have: any[] = await prisma.catalogText.findMany({ where: { source: { in: uniq } }, select: { source: true, i18n: true, manual: true } });
  const known = new Map(have.map((h) => [h.source, h]));
  // Новых нет в словаре; старые переводим заново, если там смешались языки (кроме ручных правок).
  const missing = uniq.filter((l) => {
    const h = known.get(l);
    return !h || (!h.manual && hasBadScript({ text: l }, h.i18n));
  });
  const save = async (label: string, per: Record<string, string>) => {
    await prisma.catalogText.upsert({ where: { source: label }, create: { source: label, i18n: per }, update: { i18n: per } });
  };
  let saved = 0;
  const retry: string[] = [];
  // Небольшими пачками: на больших ИИ путает языки.
  for (let i = 0; i < missing.length; i += 12) {
    const chunk = missing.slice(i, i + 12);
    const texts: Record<string, string> = {};
    chunk.forEach((l, idx) => { texts[`t${idx}`] = l; });
    const auto = await translateTexts(texts);
    if (!auto) return saved;
    for (let idx = 0; idx < chunk.length; idx++) {
      const per: Record<string, string> = {};
      for (const lang of I18N_LANGS) { const v = auto[lang]?.[`t${idx}`]; if (v) per[lang] = v; }
      if (Object.keys(per).length === I18N_LANGS.length) { await save(chunk[idx], per); saved++; } else retry.push(chunk[idx]);
    }
  }
  // Что не получилось целиком — по одной подписи; сохраняем все годные языки.
  for (const label of retry) {
    const auto = await translateTexts({ t0: label });
    if (!auto) break;
    const per: Record<string, string> = {};
    for (const lang of I18N_LANGS) { const v = auto[lang]?.t0; if (v) per[lang] = v; }
    if (!Object.keys(per).length) continue;
    await save(label, per);
    saved++;
  }
  return saved;
}

/** Один проход фоновой задачи: подписи каталога + порция товаров. Параллельно не запускается. */
export async function runI18nPass(visibleWhere: any, categories: string[]): Promise<{ products: number; left: number; labels: number }> {
  if (running) return { products: 0, left: -1, labels: 0 };
  running = true;
  try {
    // Ключ Claude может лежать в базе (Настройки → Ключи сервисов), а не в app.env.
    await import('./serviceKeys').then((m) => m.refreshServiceKeys()).catch(() => undefined);
    const rows: any[] = await prisma.product.findMany({ where: visibleWhere, select: { category: true, subcategory: true, type: true } });
    const types: any[] = await prisma.catalogType.findMany({ where: { active: true }, select: { type: true, category: true } }).catch(() => []);
    // Витрины (названия на главной) и их подборки.
    const showcases: any[] = await prisma.showcase.findMany({ where: { published: true }, select: { title: true, collections: { select: { title: true } } } }).catch(() => []);
    const { APP_CATALOG_LABELS } = await import('../config/appCatalogLabels');
    const labels = [
      ...categories, ...APP_CATALOG_LABELS,
      ...rows.flatMap((r) => [r.category, r.subcategory, r.type]), ...types.flatMap((t) => [t.type, t.category]),
      ...showcases.flatMap((s) => [s.title, ...(s.collections ?? []).map((c: any) => c.title)]),
    ];
    const labelCount = await translateCatalogLabels(labels);
    const { done, left } = await translatePendingProducts(visibleWhere);
    if (done || labelCount) logger.info({ products: done, left, labels: labelCount }, '[i18n] переведено');
    return { products: done, left, labels: labelCount };
  } finally {
    running = false;
  }
}

/** Словарь каталога для приложения: { "Женская одежда": { kk: "…", en: "…" } }. */
export async function catalogDictionary(): Promise<Record<string, Record<string, string>>> {
  const rows: any[] = await prisma.catalogText.findMany({ select: { source: true, i18n: true } });
  const out: Record<string, Record<string, string>> = {};
  for (const r of rows) out[r.source] = r.i18n ?? {};
  return out;
}
