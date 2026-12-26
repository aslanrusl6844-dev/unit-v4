import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

process.env.DATABASE_URL = 'postgresql://stub:stub@127.0.0.1:1/none';
process.env.SHOP_APP_KEY = 'k'; process.env.ANTHROPIC_API_KEY = 'x';
type Row = Record<string, any>;
let answers: Row[] = [], usage: Row[] = [], settings: Row | null = null, goods: Row[] = [];
const product = (id: string, name: string, price: number, stock = 5): Row => ({ id, sku: id, kaspiSku: id, name, shopStock: stock, shopPrice: price, shopImages: [], shopActive: true });
const grow = (row: Row, d: Row) => { for (const [k, v] of Object.entries(d)) row[k] = v?.increment !== undefined ? (row[k] ?? 0) + v.increment : v; };
const stub: Row = {
  product: { findMany: async () => goods },
  $executeRaw: async (_s: any, id: string) => { const r = answers.find((x) => x.id === id); if (r) r.hits++; return 1; },
  assistantAnswer: {
    findUnique: async (a: Row) => { const r = answers.find((x) => x.key === a.where.key); return r ? { ...r } : null; },
    findUniqueOrThrow: async (a: Row) => ({ ...answers.find((x) => x.id === a.where.id)! }),
    findMany: async (a: Row) => answers.filter((x) => (typeof a.where.kind === 'string' ? x.kind === a.where.kind : a.where.kind.in.includes(x.kind))),
    count: async () => answers.filter((x) => x.kind !== 'ready').length,
    upsert: async (a: Row) => { const r = answers.find((x) => x.key === a.where.key); if (r) grow(r, { ...a.update, updatedAt: new Date() }); else answers.push({ id: `a${answers.length + 1}`, hits: 0, updatedAt: new Date(), print: null, asks: null, offer: null, ...a.create }); },
    update: async (a: Row) => { grow(answers.find((x) => x.id === a.where.id)!, { ...a.data, updatedAt: new Date() }); },
    deleteMany: async (a: Row) => { answers = answers.filter((x) => (a.where.id ? x.id !== a.where.id : a.where.key ? x.key !== a.where.key : true)); },
  },
  assistantUsage: {
    findMany: async () => usage,
    upsert: async (a: Row) => { const w = a.where.day_what; const r = usage.find((x) => x.day === w.day && x.what === w.what); if (r) grow(r, a.update); else usage.push({ ...a.create }); },
  },
  assistantSettings: { findUnique: async () => settings, upsert: async (a: Row) => { settings = { ...(settings ?? { monthlyUsd: 50, ...a.create }), ...a.update }; } },
  demandAsk: { findMany: async () => [], create: async () => ({}) },
};
class StubPrismaClient { constructor() { return new Proxy(this, { get: (_t, k) => (k === 'then' ? undefined : k in stub ? stub[k as string] : new Proxy({}, { get: () => async () => [] })) }); } }
const prismaPath = require.resolve('@prisma/client');
require.cache[prismaPath] = { id: prismaPath, filename: prismaPath, loaded: true, exports: { PrismaClient: StubPrismaClient, Prisma: {} } } as any;
/* eslint-disable @typescript-eslint/no-var-requires */
const ai = require('../src/services/assistantAi.service');
const mem = require('../src/services/assistantMemory.service');
const routes = require('../src/routes/assistant.routes');
const express = require('express');

const item = (sku: string, name: string, price: number, stock = 5) => ({ sku, name, price, stock, category: null, subcategory: null, type: null, image: null });
const cat = (...items: any[]) => ({ items, showcases: [] });
beforeEach(() => { answers = []; usage = []; settings = null; ai.resetAi(); mem.resetMemory(); ai.LIMITS.pause = 1; });

test('одинаковые вопросы разными словами дают один ключ, разные не путаются', () => {
  const k = (s: string) => mem.questionKey(s);
  assert.equal(k('Есть ли у вас крем для лица?'), k('подскажите пожалуйста, крем для лица'));
  assert.equal(k('крем для лица'), k('для лица кремы'));
  assert.notEqual(k('крем до 5000'), k('крем от 5000'));
  assert.notEqual(k('крем со спиртом'), k('крем без спирта'));
  assert.notEqual(k('айфон 17'), k('айфон 16'));
  assert.notEqual(k('красное платье и синие туфли на каблуке для девочки'), k('синее платье и красные туфли на каблуке для девочки'));
  assert.equal(k('бет кремі бар ма')!.split('|')[0], 'kk');
  assert.equal(k('есть у вас?'), null);
});

test('личное, заказы и продолжение разговора из памяти не отвечаются', () => {
  const key = (...u: string[]) => mem.readQuestion(u).key;
  for (const t of ['позвоните мне +7 701 123 45 67', 'где курьер с кремом', 'мой адрес Абая 12 крем', 'крем привезут сегодня']) assert.equal(key(t), null, t);
  assert.equal(key('крем для лица', 'а подешевле крем'), null);
  assert.equal(key('у меня аллергия на мёд', 'крем для лица'), null);
  assert.equal(key('крем для лица', 'крем для лица'), null);
  assert.ok(key('привет', 'крем для лица'));
  assert.deepEqual([mem.readQuestion(['крем для лица']).save, mem.readQuestion(['привет', 'крем для лица']).save], [true, false]);
});

test('готовый ответ только на вопрос целиком из слов темы', () => {
  const id = (s: string) => mem.readyTopic(s)?.id ?? null;
  assert.deepEqual(['Привет!', 'Сәлеметсіз бе', 'Кто ты?', 'Почему тебя зовут Баурсак?', 'Сколько идёт доставка в Астану?', 'как вернуть товар', 'Как оплатить?', 'Где мой заказ?', 'рахмет', 'Қалай қайтарамын?', 'Жеткізу қанша күн?'].map(id),
    ['hello', 'hello', 'who', 'who', 'delivery', 'return', 'payment', 'order', 'thanks', 'return', 'delivery']);
  assert.deepEqual(['доставка холодильника на пятый этаж', 'привет, нужен крем', 'оплата не прошла', 'заказ пришёл сломанный', 'верните деньги за крем', 'доставка бесплатная?'].map(id), [null, null, null, null, null, null]);
});

test('ответ живёт до изменения цены, наличия или нового похожего товара', async () => {
  const q = mem.readQuestion(['крем для лица']), c = cat(item('1', 'Крем для лица Cell', 15900), item('2', 'Чайник', 7000));
  assert.equal(await mem.remember(q, { text: 'Есть хороший крем за 15 900 ₸ {{1}} [[До 10 000 ₸ | Дороже]]', offer: null, asks: [] }, c), true);
  const get = (x: any) => mem.recall(q, x, { remind: true });
  assert.equal((await get(c)).kind, 'memory');
  assert.equal(await get(cat(item('1', 'Крем для лица Cell', 14900), item('2', 'Чайник', 7000))), null);
  assert.equal(await get(cat(item('1', 'Крем для лица Cell', 15900, 0), item('2', 'Чайник', 7000))), null);
  assert.equal(await get(cat(...c.items, item('3', 'Крем для лица Uazan', 9000))), null);
  assert.equal((await get(cat(...c.items, item('3', 'Телевизор', 9000)))).kind, 'memory');
});

test('выдуманная цена и обещанная зря кнопка не запоминаются', async () => {
  const q = mem.readQuestion(['крем для лица']), c = cat(item('1', 'Крем для лица Cell', 15900));
  assert.equal(await mem.remember(q, { text: 'Есть хороший крем за 7 900 ₸ {{1}}', offer: null, asks: [] }, c), false);
  assert.equal(await mem.remember(q, { text: 'Такого нет. Нажмите кнопку ниже, и я напомню.', offer: null, asks: [] }, c), false);
  assert.equal(answers.length, 0);
});

test('правка владельца не стирается и не устаревает, карточки остаются', async () => {
  const q = mem.readQuestion(['крем для лица']), c = cat(item('1', 'Крем для лица Cell', 15900));
  await mem.remember(q, { text: 'Есть хороший крем {{1}}', offer: null, asks: [] }, c);
  await mem.memoryEdit('a1', 'Берите этот крем');
  assert.equal(await mem.remember(q, { text: 'Другой длинный ответ {{1}}', offer: null, asks: [] }, c), false);
  assert.equal((await mem.recall(q, cat(item('1', 'Крем для лица Cell', 100)), { remind: true })).text, 'Берите этот крем\n{{1}}');
  assert.equal(await mem.memoryAdd('Есть рассрочка?', 'Пока нет.'), 'ok');
  assert.equal((await mem.recall(mem.readQuestion(['рассрочка есть у вас']), c, { remind: false })).text, 'Пока нет.');
  await mem.readyEdit('order', 'ru', 'Смотрите в «Заказах».');
  assert.match((await mem.recall(mem.readQuestion(['где мой заказ']), c, { remind: false })).text, /Смотрите в «Заказах»\.\n\[\[Соединить с оператором\]\]/);
});

test('дневная доля: месяц не сгорает за день, к концу месяца доступен остаток', () => {
  assert.equal(Math.round(ai.dayLimit(50, 0, '2026-12-01') * 100) / 100, 4.84);
  assert.equal(ai.dayLimit(50, 30, '2026-12-31'), 20);
  assert.equal(ai.dayLimit(50, 60, '2026-12-10'), 0);
  assert.equal(ai.costOf('claude-haiku-5-5', 1_000_000, 1_000_000), 0.6);
});

test('сбой ИИ: повтор, запасная модель, ошибка в запросе не повторяется', async () => {
  const run = async (codes: number[], stream = false) => {
    const models: string[] = [];
    const f = ai.aiFetch((async (_u: any, o: any) => { models.push(JSON.parse(o.body).model); const c = codes[models.length - 1] ?? 200; return new Response(c === 200 ? JSON.stringify({ usage: { input_tokens: 10, output_tokens: 5 } }) : 'x', { status: c }); }) as any);
    const err = await f('u', { body: JSON.stringify({ model: ai.CHAT_MODEL, stream }) }).then(() => null, (e: any) => e);
    return { models, err };
  };
  assert.equal((await run([529])).models.length, 2);
  const third = await run([500, 500]);
  assert.notEqual(third.models[2], ai.CHAT_MODEL); assert.equal(third.err, null);
  assert.equal((await run([404])).models.length, 2);
  const bad = await run([400]);
  assert.equal(bad.models.length, 1); assert.ok(bad.err); assert.equal(ai.aiResting(), false);
  for (let i = 0; i < 5; i++) await run([500, 500, 500]);
  assert.equal(ai.aiResting(), true);
});

test('кнопка «Напомнить» из быстрых ответов вырезается, даже если пришла кусками', () => {
  let out = '';
  const f = routes.quickFilter((t: string) => { out += t; });
  for (const t of ['Нет такого [', '[Напом', 'нить | Другой цвет]', '] и [скобка']) f.push(t);
  f.end();
  assert.equal(out, 'Нет такого  и [скобка\n[[Другой цвет]]');
  out = '';
  const h = routes.quickFilter((t: string) => { out += t; });
  for (const t of ['Крем {', '{12', '}} и {{al', 'l:1,2}}', ' {{витрина:abc}}']) h.push(t);
  h.end();
  assert.equal(out, 'Крем {{12}} и {{все:1,2}} {{витрина:abc}}');
  out = '';
  const g = routes.quickFilter((t: string) => { out += t; });
  g.push('Вот [[Напомнить, когда появится]][[Соединить с оператором]] [[Алматы]]'); g.end();
  assert.equal(out, 'Вот  \n[[Соединить с оператором | Алматы]]');
});

test('лимит по телефону, а не по адресу оператора', () => {
  const now = Date.now();
  for (let i = 0; i < 200; i++) assert.equal(routes.tooOften(`d:phone-${i}`, '1.1.1.1', now), false);
  let stopped = 0;
  for (let i = 0; i < 20; i++) if (routes.tooOften('d:phone-x', '2.2.2.2', now)) stopped++;
  assert.equal(stopped, 5);
});

/** Поддельный ИИ: отвечает потоком, считает обращения. */
function fakeAi(o: { fail?: () => boolean; delay?: number } = {}) {
  const real = globalThis.fetch, seen = { chat: 0, ask: 0, now: 0, top: 0 };
  globalThis.fetch = (async (u: any, init: any) => {
    if (!String(u).includes('anthropic')) return String(u).startsWith('http://127') ? real(u, init) : new Response('{}');
    const b = JSON.parse(init.body);
    if (b.stream) seen.chat++; else seen.ask++;
    seen.top = Math.max(seen.top, ++seen.now);
    await new Promise((r) => setTimeout(r, o.delay ?? 5));
    seen.now--;
    if (o.fail?.()) return new Response('overloaded', { status: 529 });
    if (!b.stream) return new Response(JSON.stringify({ content: [{ type: 'text', text: '{"items":[]}' }], usage: { input_tokens: 500, output_tokens: 20 } }));
    const ev = [{ type: 'message_start', message: { usage: { input_tokens: 9000 } } }, { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Вот что подойдёт вам лучше всего {{1}}' } }, { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 200 } }];
    return new Response(ev.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(''));
  }) as any;
  return { seen, off: () => { globalThis.fetch = real; } };
}
async function shop() {
  const app = express(); app.use(express.json()); app.use('/a', routes.assistantRouter);
  const srv: any = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  let n = 0;
  const ask = async (text: string) => (await fetch(`http://127.0.0.1:${srv.address().port}/a`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-app-key': 'k', 'x-app-remind': '1', 'x-device-id': `phone-${Date.now()}-${n++}` , 'x-forwarded-for': `10.0.${n % 250}.${n % 99}` }, body: JSON.stringify({ messages: [{ role: 'user', content: text }] }) })).text();
  return { ask, close: () => { srv.closeAllConnections?.(); srv.close(); } };
}

test('толпа с одним вопросом: ИИ спрошен один раз, ответ получили все', async () => {
  goods = [product('1', 'Крем для лица', 15900)];
  const f = fakeAi({ delay: 40 }), s = await shop();
  try {
    const all = await Promise.all(Array.from({ length: 150 }, (_, i) => s.ask(i % 2 ? 'крем для лица' : 'Есть у вас крем для лица?')));
    assert.ok(all.every((t) => t.includes('Вот что подойдёт') && t.includes('event: done')));
    assert.equal(f.seen.chat, 1);
    assert.match(await s.ask('Кто ты?'), /румяных пончиков/);
    assert.equal(f.seen.chat, 1);
  } finally { f.off(); s.close(); }
});

test('ИИ лежит или деньги кончились: покупатель всё равно получает ответ с товаром', async () => {
  goods = [product('1', 'Крем для лица', 15900)];
  let down = true;
  const f = fakeAi({ fail: () => down }), s = await shop();
  try {
    const t = await s.ask('крем для лица');
    assert.match(t, /нашлось у нас/); assert.match(t, /\{\{1\}\}/); assert.match(t, /event: done/);
    assert.equal(answers.length, 0);
    down = false; ai.resetAi(); settings = { id: 'main', monthlyUsd: 0, told: null };
    const before = f.seen.chat;
    assert.match(await s.ask('крем для лица'), /нашлось у нас/);
    assert.match(await s.ask('скутер красный'), /event: remind/);
    assert.equal(f.seen.chat, before);
  } finally { f.off(); s.close(); }
});
