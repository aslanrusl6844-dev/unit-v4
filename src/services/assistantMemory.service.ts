// Память Баурсака: повторный вопрос получает готовый ответ с сервера, без ИИ и без денег.
// Ответ живёт, пока не изменились товары, цены и наличие, на которых он построен.
import { createHash } from 'crypto';
import { prisma } from '../db/prisma';
import { logger } from '../utils/logger';
import { PERSONA, SHOP_KNOWLEDGE } from '../config/assistantKnowledge';
import { Lang3, READY, ReadyTopic } from '../config/assistantReady';
import { Catalog, CatalogItem, RemindOffer, extractSkus, rankProducts, remindOffer } from './assistant.service';
import { root, words } from './reminderMatch';
import type { ChatAsk } from './demand.service';

const DAY = 86_400_000;
const low = (s: string) => s.toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ').trim();

// ------------------------------------------------------------------ язык и ключ вопроса
const KK = /[әғқңөұүһі]|(?<!\p{L})(бар ма|керек|рахмет|салем|канша|кайда|калай|кашан|арзан|тауар)(?!\p{L})/u;
/** Язык ответа: казахские буквы и слова → kk, кириллица → ru, остальное — язык приложения. */
export function langOf(text: string, app?: string | null): string {
  const t = low(text);
  if (KK.test(t)) return 'kk';
  if (/[а-я]/.test(t)) return 'ru';
  return String(app ?? '').slice(0, 2).toLowerCase() || 'ru';
}
const l3 = (lang: string): Lang3 => (lang === 'kk' ? 'kk' : lang === 'ru' ? 'ru' : 'en');

const FILLER = new Set(('а и ну вот же ли бы у вас вам вы мне меня нам я ты тебя есть имеется можно хочу хотел хотела хотим надо нужен нужна нужно нужны ищу ищем найди найдите покажи покажите посоветуй посоветуйте порекомендуйте подскажи подскажите скажи скажите пожалуйста пожалуста привет здравствуйте добрый день вечер утро салам баурсак какой какая какое какие какую что нибудь купить куплю в наличии продаете продается '
  + 'сәлем сәлеметсіз бе ме ма ба бар сізде сіздерде маған керек қандай айтыңызшы көрсетіңізші do you have the a an i need want please hi hello show me is there any').split(' '));
/** Одинаковые вопросы, написанные по-разному, дают один ключ. null — отвечать из памяти нечего. */
export function questionKey(text: string, app?: string | null): string | null {
  const list = words(text).filter((w) => !FILLER.has(w)).map(root).filter(Boolean);
  if (!list.length || list.length > 14 || text.length > 200) return null;
  // Короткий вопрос не зависит от порядка слов, в длинном порядок меняет смысл.
  const uniq = [...new Set(list)];
  return `${langOf(text, app)}|${(uniq.length <= 4 ? uniq.sort() : list).join(' ')}`;
}

// Личное, заказы, жалобы и «сегодня» в память не идут и из памяти не отвечаются.
const PRIVATE = /\d[\d\s()+-]{8,}\d|@|https?:|(?<!\p{L})(заказ|посылк|курьер|оператор|менеджер|жалоб|обман|верни|брак|сломал|не приш|не приех|мой адрес|мо[йяе] (?:имя|номер)|меня зовут|сегодня|сейчас|завтра|вчера|тапсырыс|шағым|бүгін|қазір|ертең|кеше|менің атым|order|refund|today|my name)/u;
const FOLLOW = /(?<!\p{L})(это|этот|эта|эти|этого|этой|такой|такая|такое|такие|его|ее|их|он|она|они|тот|та|те|первый|первая|второй|вторая|третий|последний|другой|другая|другие|другое|еще|подешевле|дешевле|дороже|подороже|больше|меньше|да|нет|ок|давай|бұл|осы|мынау|сол|тағы|басқа|арзанырақ|иә|жоқ|this|that|it|them|another|cheaper|more|yes|no)(?!\p{L})/u;
const CONSTRAINT = /аллерг|беремен|кормл|чувствит|непереносим|болезн|бюджет|без |до \d|жүкті|allerg|pregnan/u;
export interface Asked { text: string; key: string | null; save: boolean }
/** Можно ли ответить из памяти (key) и можно ли запомнить новый ответ (save). */
export function readQuestion(users: string[], app?: string | null): Asked {
  const text = users[users.length - 1] ?? '', t = low(text), before = users.slice(0, -1);
  let key = PRIVATE.test(t) ? null : questionKey(text, app);
  if (key && before.length) {
    // В середине разговора: только вопрос, понятный сам по себе. Повторил тот же — прошлый ответ не помог, пусть думает ИИ.
    if (FOLLOW.test(t) || key.split('|')[1].split(' ').length < 2 || before.some((b) => CONSTRAINT.test(low(b)) || questionKey(b, app) === key)) key = null;
  }
  return { text, key, save: !!key && !before.length };
}

// ------------------------------------------------------------------ готовые ответы
const readyWords = new Map(READY.map((t) => [t.id, new Set(t.words.replace(/ё/g, 'е').split(/\s+/))]));
/** Тема готового ответа. Срабатывает, только если лишних слов в сообщении нет. */
export function readyTopic(text: string): ReadyTopic | null {
  const t = low(text).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  if (!t || t.length > 120) return null;
  const list = t.split(' ');
  return READY.find((x) => x.need.test(t) && list.every((w) => readyWords.get(x.id)!.has(w))) ?? null;
}
let own: { at: number; map: Map<string, string> } | null = null;
export const resetMemory = () => { own = null; pending.clear(); };
async function readyText(t: ReadyTopic, lang: string): Promise<string> {
  if (!own || Date.now() - own.at > 60_000) {
    const rows = await prisma.assistantAnswer.findMany({ where: { kind: 'ready' }, select: { key: true, answer: true } }).catch(() => []);
    own = { at: Date.now(), map: new Map(rows.map((r) => [r.key, r.answer])) };
  }
  return own.map.get(`ready:${t.id}:${l3(lang)}`) ?? t.text[l3(lang)];
}

// ------------------------------------------------------------------ отпечаток товаров
const BASE = createHash('sha1').update(PERSONA + SHOP_KNOWLEDGE).digest('hex').slice(0, 8);
const ranked = new WeakMap<object, Map<string, CatalogItem[]>>();
function near(catalog: Catalog, text: string): CatalogItem[] {
  let m = ranked.get(catalog.items);
  if (!m) { m = new Map(); ranked.set(catalog.items, m); }
  const k = low(text);
  let r = m.get(k);
  if (!r) { r = rankProducts(catalog.items, text, 14); if (m.size < 5000) m.set(k, r); }
  return r;
}
/** Показанные карточки и подборка «Смотреть все товары». */
const skusOf = (answer: string) => new Set([...extractSkus(answer), ...[...answer.matchAll(/\{\{\s*все:([^}]*)\}\}/g)].flatMap((m) => m[1].split(',').map((s) => s.trim()))]);
/** Товары, на которых стоит ответ: похожие на вопрос и показанные. Изменилась цена, наличие или появился новый — отпечаток другой. */
export function printOf(catalog: Catalog, question: string, answer: string): string {
  const skus = skusOf(answer);
  const list = [...new Set([...near(catalog, question), ...catalog.items.filter((p) => skus.has(p.sku))])];
  const line = list.map((p) => `${p.sku}:${p.name}:${p.price}:${p.stock == null || p.stock > 0 ? 1 : 0}`).sort().join('|');
  return `${BASE}:${createHash('sha1').update(line + '#' + catalog.showcases.map((s) => s.title).sort().join('|')).digest('hex').slice(0, 20)}`;
}

/** Каждая цена в тексте должна быть ценой показанного товара или числом из вопроса: выдуманную не запоминаем. */
export function pricesHold(answer: string, question: string, catalog: Catalog): boolean {
  const skus = skusOf(answer);
  const ok = new Set(catalog.items.filter((p) => skus.has(p.sku)).map((p) => String(Math.round(p.price ?? 0))));
  for (const m of question.replace(/(\d)\s+(?=\d{3}(?!\d))/g, '$1').matchAll(/\d+/g)) { ok.add(m[0]); ok.add(`${m[0]}000`); }
  // Кнопки «До 15 000 ₸» — это выбор бюджета, а не цена товара.
  return [...answer.replace(/\[\[[^\]]*\]\]/g, '').matchAll(/(\d[\d\s\u00a0\u202f.,]*)\s*(₸|тг|тенге|теңге|kzt)/giu)].every((m) => ok.has(m[1].replace(/\D/g, '')));
}

// ------------------------------------------------------------------ чтение и запись
export interface Remembered { kind: 'memory' | 'ready'; text: string; offer: RemindOffer | null; asks: ChatAsk[] }
const json = <T>(s: string | null | undefined, d: T): T => { try { return s ? JSON.parse(s) : d; } catch { return d; } };
const FRESH = 30 * DAY, FRESH_EMPTY = 3 * DAY;

// Одинаковые вопросы, пришедшие разом, читают базу один раз.
const readingRow = new Map<string, Promise<any>>();
function rowOf(key: string): Promise<any> {
  let p = readingRow.get(key);
  if (!p) { p = prisma.assistantAnswer.findUnique({ where: { key } }).finally(() => { readingRow.delete(key); }); readingRow.set(key, p); }
  return p;
}
// «Пригодился N раз» пишем пачкой.
const used = new Map<string, number>();
let writing: NodeJS.Timeout | null = null;
function touch(id: string): void {
  used.set(id, (used.get(id) ?? 0) + 1);
  if (writing) return;
  writing = setTimeout(async () => {
    writing = null;
    const list = [...used]; used.clear();
    // updatedAt — возраст самого ответа, поэтому счётчик его не трогает.
    for (const [k, n] of list) await prisma.$executeRaw`UPDATE "AssistantAnswer" SET "hits" = "hits" + ${n}, "lastUsedAt" = NOW() WHERE "id" = ${k}`.catch(() => undefined);
  }, 2000);
  writing.unref();
}

/** Ответ без ИИ. remind=false — старое приложение без кнопки «Напомнить». */
export async function recall(q: Asked, catalog: Catalog, o: { lang?: string | null; remind: boolean }): Promise<Remembered | null> {
  try {
    if (q.key) {
      const row = await rowOf(q.key);
      if (row && row.kind !== 'ready') {
        const auto = row.kind === 'auto', offer = json<RemindOffer | null>(row.offer, null);
        const age = Date.now() - row.updatedAt.getTime();
        const alive = !auto || (row.print === printOf(catalog, row.question, row.answer) && age < (extractSkus(row.answer).length ? FRESH : FRESH_EMPTY) && (!offer || o.remind));
        if (alive) {
          touch(row.id);
          const known = new Set(catalog.items.map((p) => p.sku));
          const text = row.answer.replace(/\{\{\s*([^}:]+?)\s*\}\}/g, (m: string, s: string) => (known.has(s) ? m : '')).trim();
          const now = offer && o.remind ? remindOffer(catalog, { product: offer.query, memory: offer.memory, maxPrice: offer.maxPrice }) : null;
          return { kind: 'memory', text, offer: now, asks: json<ChatAsk[]>(row.asks, []) };
        }
      }
    }
  } catch (err) { logger.warn({ err }, '[Баурсак] память не открылась'); }
  const t = readyTopic(q.text);
  return t ? { kind: 'ready', text: await readyText(t, langOf(q.text, o.lang)), offer: null, asks: [] } : null;
}

const BUTTON = /кнопк|түйме|батырма|button/iu;
export async function remember(q: Asked, a: { text: string; offer: RemindOffer | null; asks: ChatAsk[] }, catalog: Catalog): Promise<boolean> {
  if (!q.save || !q.key || a.text.trim().length < 15 || a.text.length > 4000) return false;
  // Обещал кнопку, которой нет, или назвал цену, которой нет в карточках, — такой ответ повторять нельзя.
  if (!a.offer && BUTTON.test(a.text.replace(/\[\[[^\]]*\]\]/g, '')) && !/\[\[[^\]]*(оператор|operator)/iu.test(a.text)) return false;
  if (!pricesHold(a.text, q.text, catalog)) return false;
  const data = { lang: q.key.split('|')[0], kind: 'auto', question: q.text.trim().slice(0, 200), answer: a.text.trim(), print: printOf(catalog, q.text.trim(), a.text), asks: a.asks.length ? JSON.stringify(a.asks) : null, offer: a.offer ? JSON.stringify(a.offer) : null };
  try {
    const old = await prisma.assistantAnswer.findUnique({ where: { key: q.key }, select: { kind: true } });
    if (old && old.kind !== 'auto') return false; // написанное владельцем не перетираем
    await prisma.assistantAnswer.upsert({ where: { key: q.key }, create: { key: q.key, ...data }, update: data });
    if (Math.random() < 0.005) await prisma.assistantAnswer.deleteMany({ where: { kind: 'auto', updatedAt: { lt: new Date(Date.now() - 60 * DAY) } } });
    return true;
  } catch (err) { logger.warn({ err }, '[Баурсак] ответ не запомнен'); return false; }
}

// Сто человек спросили одно и то же разом: думает один, остальные ждут его ответ.
const pending = new Map<string, Promise<void>>();
export function lead(key: string): (() => void) | null {
  if (pending.has(key)) return null;
  let done!: () => void;
  pending.set(key, new Promise<void>((r) => { done = r; }));
  return () => { pending.delete(key); done(); };
}
export async function waitLeader(key: string, ms = 20_000): Promise<void> {
  const p = pending.get(key);
  if (!p) return;
  let t: NodeJS.Timeout | undefined;
  await Promise.race([p, new Promise<void>((r) => { t = setTimeout(r, ms); })]);
  clearTimeout(t);
}

// ------------------------------------------------------------------ ответ без ИИ, когда он недоступен
const PLAIN: Record<Lang3, { found: string; none: string; remind: string; photo: string; cut: string }> = {
  ru: { found: 'Вот что нашлось у нас по вашему вопросу:', none: 'По этим словам ничего не нашлось. Напишите название товара короче, например «крем для лица».', remind: 'Такого товара сейчас нет. Нажмите кнопку ниже, и я напомню, когда появится.', photo: 'Сейчас не могу посмотреть фото. Напишите словами, какой товар ищете, и я поищу.', cut: 'Связь прервалась. Спросите, пожалуйста, ещё раз.' },
  kk: { found: 'Сұрағыңыз бойынша бізде мыналар бар:', none: 'Бұл сөздер бойынша ештеңе табылмады. Тауар атауын қысқаша жазып көріңіз, мысалы «бет кремі».', remind: 'Мұндай тауар қазір жоқ. Төмендегі түймені басыңыз, пайда болғанда еске саламын.', photo: 'Қазір фотоны көре алмай тұрмын. Қандай тауар іздеп жүргеніңізді жазыңыз, іздеп беремін.', cut: 'Байланыс үзілді. Қайта сұраңызшы.' },
  en: { found: 'Here is what we have for your question:', none: 'Nothing matched these words. Try a shorter product name, for example “face cream”.', remind: 'We do not have this product right now. Tap the button below and I will remind you when it arrives.', photo: 'I cannot look at photos right now. Tell me in words what you are looking for and I will search.', cut: 'The connection was interrupted. Please ask again.' },
};
export const plainPhrase = (k: 'photo' | 'cut', lang: string) => PLAIN[l3(lang)][k];
export function plainAnswer(catalog: Catalog, text: string, o: { lang?: string | null; remind: boolean }): { kind: 'search' | 'plain'; text: string; offer: RemindOffer | null } {
  const say = PLAIN[l3(langOf(text, o.lang))];
  const ask = low(text).split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 1 && !FILLER.has(w) && !['для', 'на', 'от', 'до', 'из', 'по', 'за', 'со', 'или', 'сколько', 'стоит', 'цена', 'где', 'как', 'почему', 'когда', 'үшін', 'қанша'].includes(w));
  const offer = o.remind && ask.length && ask.length <= 5 && !PRIVATE.test(low(text)) ? remindOffer(catalog, { product: ask.join(' ') }) : null;
  const list = rankProducts(catalog.items.filter((p) => p.stock == null || p.stock > 0), ask.join(' '), 4);
  if (list.length) return { kind: 'search', text: `${say.found}\n${list.map((p) => `{{${p.sku}}}`).join(' ')}`, offer: null };
  return offer ? { kind: 'search', text: say.remind, offer } : { kind: 'plain', text: say.none, offer: null };
}

// ------------------------------------------------------------------ админка
const markers = (s: string) => (s.match(/\{\{[^}]*\}\}|\[\[[^\]]*\]\]/g) ?? []);
const bare = (s: string) => s.replace(/\{\{[^}]*\}\}|\[\[[^\]]*\]\]/g, '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
export async function memoryList(o: { q?: string; kind?: string; take?: number }, catalog: Catalog) {
  const q = String(o.q ?? '').trim().slice(0, 80);
  const where: any = { kind: o.kind === 'manual' ? 'manual' : { in: ['auto', 'manual'] } };
  if (q) where.OR = [{ question: { contains: q, mode: 'insensitive' } }, { answer: { contains: q, mode: 'insensitive' } }];
  const [rows, total, over] = await Promise.all([
    prisma.assistantAnswer.findMany({ where, orderBy: [{ hits: 'desc' }, { updatedAt: 'desc' }], take: Math.min(200, o.take ?? 30) }),
    prisma.assistantAnswer.count({ where }),
    prisma.assistantAnswer.findMany({ where: { kind: 'ready' } }),
  ]);
  const names = new Map(catalog.items.map((p) => [p.sku, p.name]));
  const mine = new Map(over.map((r) => [r.key, r.answer]));
  return {
    total,
    rows: rows.map((r) => ({ id: r.id, kind: r.kind, lang: r.lang, question: r.question, text: bare(r.answer), cards: extractSkus(r.answer).map((s) => names.get(s) ?? '').filter(Boolean), hits: r.hits, stale: r.kind === 'auto' && r.print !== printOf(catalog, r.question, r.answer), remind: !!r.offer })),
    ready: READY.map((t) => ({ id: t.id, title: t.title, own: (['ru', 'kk'] as const).some((l) => mine.has(`ready:${t.id}:${l}`)), ru: bare(mine.get(`ready:${t.id}:ru`) ?? t.text.ru), kk: bare(mine.get(`ready:${t.id}:kk`) ?? t.text.kk) })),
  };
}
/** Правка ответа: дальше он «ваш», сам не меняется. Карточки товаров и кнопки остаются на месте. */
export async function memoryEdit(id: string, text: string): Promise<void> {
  const row = await prisma.assistantAnswer.findUniqueOrThrow({ where: { id } });
  const keep = markers(row.answer);
  await prisma.assistantAnswer.update({ where: { id }, data: { kind: 'manual', print: null, answer: [bare(text), keep.join(' ')].filter(Boolean).join('\n') } });
}
export async function memoryAdd(question: string, text: string): Promise<'ok' | 'bad'> {
  const key = questionKey(question);
  if (!key || !bare(text)) return 'bad';
  const data = { lang: key.split('|')[0], kind: 'manual', question: question.trim().slice(0, 200), answer: bare(text), print: null, asks: null, offer: null };
  await prisma.assistantAnswer.upsert({ where: { key }, create: { key, ...data }, update: data });
  return 'ok';
}
export async function memoryDelete(id: string): Promise<void> { await prisma.assistantAnswer.deleteMany({ where: { id, kind: { not: 'ready' } } }); }
/** Пустой текст возвращает заводской ответ. */
export async function readyEdit(id: string, lang: 'ru' | 'kk', text: string): Promise<boolean> {
  const t = READY.find((x) => x.id === id);
  if (!t) return false;
  const key = `ready:${id}:${lang}`, clean = bare(text);
  if (!clean || clean === bare(t.text[lang])) await prisma.assistantAnswer.deleteMany({ where: { key } });
  else {
    const data = { lang, kind: 'ready', question: t.title, answer: [clean, markers(t.text[lang]).join(' ')].filter(Boolean).join('\n') };
    await prisma.assistantAnswer.upsert({ where: { key }, create: { key, ...data }, update: data });
  }
  own = null;
  return true;
}
