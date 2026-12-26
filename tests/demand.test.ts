import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.DATABASE_URL = 'postgresql://stub:stub@127.0.0.1:1/none';
type Row = Record<string, any>;
const now = new Date('2026-12-26T06:00:00Z');
let asks: Row[] = [];
const events: Row[] = [
  { query: 'айфон 17 про', city: 'Алматы', resultsCount: 0, createdAt: now }, { query: 'iPhone 17 Pro', city: 'нур-султан', resultsCount: 0, createdAt: now },
  { query: 'photo', city: null, resultsCount: null, createdAt: now }, { query: '+7 701 123 45 67', city: null, resultsCount: 0, createdAt: now },
  { query: 'чайник', city: null, resultsCount: 1, createdAt: now }, { query: 'крем', city: 'Талдыкорган', resultsCount: 2, createdAt: now },
];
const product = (id: string, name: string, stock: number): Row => ({ id, sku: id, kaspiSku: id, name, shopStock: stock, shopPrice: 100, shopImages: [], shopActive: true });
/** Как groupBy у Prisma: одинаковые строки — одна, с числом и последней датой. */
const grouped = (list: Row[], by: string[]) => [...list.reduce((m, x) => { const k = JSON.stringify(by.map((f) => x[f] ?? null)); const o = m.get(k) ?? { ...Object.fromEntries(by.map((f) => [f, x[f] ?? null])), _count: { _all: 0 }, _max: { createdAt: x.createdAt } }; o._count._all++; return m.set(k, o); }, new Map<string, Row>()).values()];
const stub: Row = {
  shopEvent: { groupBy: async () => grouped(events, ['query', 'city', 'resultsCount']) },
  demandAsk: {
    groupBy: async () => grouped(asks, ['source', 'product', 'city', 'found']),
    findMany: async (a: Row) => asks.filter((x) => (!a.where.client || x.client === a.where.client) && x.createdAt >= a.where.createdAt.gte),
    findFirst: async () => asks[0] ?? null,
    create: async (a: Row) => { asks.push({ createdAt: new Date(), ...a.data }); return a.data; },
  },
  product: { findMany: async () => [product('1', 'Чайник стеклянный', 0), product('2', 'Крем для рук', 5)] },
};
class StubPrismaClient { constructor() { return new Proxy(this, { get: (_t, k) => (k === 'then' ? undefined : k in stub ? stub[k as string] : new Proxy({}, { get: () => async () => [] })) }); } }
const prismaPath = require.resolve('@prisma/client');
require.cache[prismaPath] = { id: prismaPath, filename: prismaPath, loaded: true, exports: { PrismaClient: StubPrismaClient, Prisma: {} } } as any;
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { maskPersonal, cityFrom, demandKey, saveAsk, readChatAsk, saveChatAsk, demandReport, catalogStatus } = require('../src/services/demand.service');

const model = (json: unknown, seen?: (b: any) => void) => (async (_u: string, o: any) => { seen?.(JSON.parse(o.body)); return new Response(JSON.stringify({ content: [{ type: 'text', text: JSON.stringify(json) }] }), { status: 200 }); }) as unknown as typeof fetch;

test('личные данные вырезаются, модели и объёмы остаются', () => {
  assert.equal(maskPersonal('позвоните +7 (701) 123-45-67 или a@b.kz'), 'позвоните … или …');
  assert.equal(maskPersonal('iPhone 17 Pro 256 ГБ'), 'iPhone 17 Pro 256 ГБ');
});

test('город: из заголовка, с алиасом, мусор отброшен', () => {
  assert.equal(cityFrom(encodeURIComponent('Нур-Султан')), 'Астана');
  assert.equal(cityFrom(encodeURIComponent('Талдыкорган')), 'Талдыкорган');
  assert.equal(cityFrom('%'), null);
  assert.equal(cityFrom(encodeURIComponent('ул. Абая 12')), null);
  assert.equal(cityFrom(undefined), null);
});

test('одна просьба разными словами — один ключ', () => {
  assert.equal(demandKey('айфон 17 про'), demandKey('iPhone 17 Pro'));
  assert.equal(demandKey('чайник стеклянный'), demandKey('Стеклянный чайник'));
  assert.equal(demandKey('самсунг s22'), demandKey('Samsung S22'));
  assert.equal(demandKey('iPhone 17 Pro 256GB'), demandKey('айфон 17 про 128 гб'));
  assert.ok(demandKey('256 гб'));
  assert.notEqual(demandKey('iPhone 17 Pro'), demandKey('iPhone 16 Pro'));
  assert.ok(demandKey('қазан'));
});

test('повтор от того же человека за полчаса не считается, хранится только хеш', async () => {
  asks = [];
  const a = { source: 'chat', product: 'iPhone 17 Pro', phrase: 'есть айфон?', found: 'no', city: 'Алматы', client: 'd:phone-1' };
  assert.equal(await saveAsk(a), true);
  assert.equal(await saveAsk({ ...a, product: 'айфон 17 про' }), false);
  assert.equal(await saveAsk({ ...a, client: 'd:phone-2' }), true);
  assert.ok(!JSON.stringify(asks).includes('phone-1'));
});

test('вопрос Баурсаку: пишем товар; болтовню не пишем; сбой модели не роняет', async () => {
  asks = [];
  let sent: any;
  const recordChatAsk = async (o: any) => saveChatAsk(await readChatAsk(o), o);
  const base = { apiKey: 'k', questions: ['мой номер 87011234567, есть самокат?'], reply: 'Пока нет', shown: [], city: 'Астана', client: 'd:x' };
  assert.equal(await recordChatAsk({ ...base, fetchImpl: model({ items: [{ product: 'Самокат детский', phrase: 'есть самокат? 87011234567', found: 'no' }] }, (b) => { sent = b; }) }), 1);
  assert.ok(!JSON.stringify(sent).includes('87011234567'));
  assert.equal(asks[0].phrase, 'есть самокат? …');
  assert.equal(asks[0].city, 'Астана');
  assert.equal(await recordChatAsk({ ...base, fetchImpl: model({ items: [] }) }), 0);
  assert.equal(await recordChatAsk({ ...base, fetchImpl: (async () => new Response('x', { status: 500 })) as any }), 0);
  assert.equal(asks.length, 1);
});

test('отчёт: источники и города вместе, статус по каталогу', async () => {
  asks = [
    { source: 'chat', product: 'iPhone 17 Pro', phrase: 'есть айфон?', found: 'no', city: 'Алматы', createdAt: now, client: 'a' },
    { source: 'photo', product: 'Кроссовки белые', phrase: null, found: 'similar', city: null, createdAt: now, client: 'b' },
  ];
  const r = await demandReport('2026-12-20', '2026-12-26');
  const by = (n: string) => r.rows.find((x: Row) => x.name === n);
  const ip = by('iPhone 17 Pro');
  assert.equal(ip.total, 3);
  assert.equal(ip.status, 'no');
  assert.deepEqual(ip.phrases, ['есть айфон?']);
  assert.equal(ip.cells.find((c: Row) => c.city === 'Астана' && c.source === 'search').count, 1);
  assert.equal(ip.cells.find((c: Row) => c.city === 'Алматы' && c.source === 'chat').count, 1);
  assert.equal(by('Чайник').status, 'out');
  assert.equal(by('Крем').status, 'yes');
  assert.equal(by('Крем').cells[0].city, 'Талдыкорган');
  assert.equal(by('Кроссовки белые').status, 'similar');
  assert.equal(r.rows.length, 4); // «photo» и телефон в список не попали
  assert.equal(catalogStatus([], 'что угодно'), null);
});

test('популярное фото не теряется за сотнями запросов из поиска, большие запросы впереди', async () => {
  const was = events.length;
  for (let i = 0; i < 400; i++) for (let k = 0; k < 3; k++) events.push({ query: `товар${i} модель${i}`, city: null, resultsCount: 0, createdAt: now });
  asks = [1, 2].map((n) => ({ source: 'photo', product: 'Лосьон UAZAN', phrase: null, found: 'no', city: null, client: `c${n}`, createdAt: now }));
  const { rows } = await demandReport('2026-12-20', '2026-12-26');
  events.length = was;
  assert.ok(rows.some((r: Row) => r.name === 'Лосьон UAZAN'));
  assert.ok(rows.every((r: Row, i: number) => !i || rows[i - 1].total >= r.total));
});

test('велик и велосипед — одна строка с общим числом, обычное слово в заголовке; разные товары не склеены', async () => {
  for (const [a, b] of [['велик', 'Велосипед'], ['велики детские', 'детский велосипед'], ['телик', 'телевизоры'], ['телефон', 'смартфон'], ['стиралка', 'Стиральная машина'], ['СВЧ', 'микроволновая печь'], ['рюкзак', 'рюкзаки'], ['Велосипед', 'велосипеды'], ['крем для лица', 'кремы для лица']]) assert.equal(demandKey(a), demandKey(b), a);
  for (const [a, b] of [['самокат', 'велосипед'], ['планшет', 'телефон'], ['великий пост', 'велосипед'], ['компот', 'компьютер'], ['тверь', 'телевизор'], ['чехол для телефона', 'телефон']]) assert.notEqual(demandKey(a), demandKey(b), a);
  const was = events.length; asks = [];
  for (const q of ['велик', 'велик', 'Велик', 'велосипед', 'мист', 'мист', 'мист']) events.push({ query: q, city: 'Алматы', resultsCount: 0, createdAt: now });
  const { rows } = await demandReport('2026-12-20', '2026-12-26');
  events.length = was;
  assert.deepEqual([rows[0].name, rows[0].total, rows[1].name, rows[1].total], ['Велосипед', 4, 'Мист', 3]);
});
