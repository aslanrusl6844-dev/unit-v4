/**
 * Озон-менеджер (отдельный Telegram-бот): сроки отгрузки FBS, закупка под заказы по закупочной цене,
 * доступ только владельцу, «мозг» Claude с инструментами (и без поиска, если он выключен у аккаунта),
 * фото товара для анализа конкурентов. Ozon, Telegram, Claude и БД — заглушки.
 */
import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

process.env.DATABASE_URL = 'postgresql://stub:stub@127.0.0.1:1/none';
process.env.OZON_BOT_TOKEN = 'tok';
process.env.OZON_BOT_OWNER_ID = '111';
process.env.ANTHROPIC_API_KEY = 'k';

type Row = Record<string, any>;
let botMessages: Row[] = [];
let pickLists: Record<string, Row> = {};
const products: Row[] = [
  { sku: 'A', ozonOfferId: 'A', costPrice: 1000, packagingCost: 50, name: 'Чайник', images: '["https://cdn/a.jpg"]', marketImages: null },
  { sku: 'B', ozonOfferId: 'B', costPrice: 0, packagingCost: 0, name: 'Кружка', images: null, marketImages: '[]' },
];
const stub: Record<string, any> = {
  product: { findMany: async () => products },
  ozonBotPickList: {
    findUnique: async (a: Row) => pickLists[a.where.chatId] ?? null,
    upsert: async (a: Row) => { pickLists[a.where.chatId] = { chatId: a.where.chatId, ...(pickLists[a.where.chatId] ? a.update : a.create) }; return pickLists[a.where.chatId]; },
    update: async (a: Row) => { Object.assign(pickLists[a.where.chatId], a.data); return pickLists[a.where.chatId]; },
  },
  ozonBotMessage: {
    findMany: async () => [...botMessages].reverse(),
    createMany: async (a: Row) => { botMessages.push(...a.data); return { count: a.data.length }; },
    deleteMany: async () => { const n = botMessages.length; botMessages = []; return { count: n }; },
  },
};
class StubPrismaClient {
  constructor() {
    return new Proxy(this, { get(_t, key) { if (key === 'then') return undefined; return stub[key as string] ?? new Proxy({}, { get: () => async () => [] }); } });
  }
}
const prismaPath = require.resolve('@prisma/client');
require.cache[prismaPath] = { id: prismaPath, filename: prismaPath, loaded: true, exports: { PrismaClient: StubPrismaClient, Prisma: {} } } as any;

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { ozonClient } = require('../src/integrations/ozon.client');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const om = require('../src/services/ozonManager.service');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const bot = require('../src/routes/ozonBot.routes');

const H = 3600_000;
let sent: { chat: string; text: string; kb?: any }[] = [];
let photos: Row[] = [];
let claudeCalls: any[] = [];
let claudeReplies: any[] = [];

beforeEach(() => {
  botMessages = []; pickLists = {}; sent = []; claudeCalls = []; claudeReplies = []; photos = [];
  const now = Date.now();
  ozonClient.fetchFbsPostings = async () => [
    { postingNumber: 'P-late', status: 'awaiting_packaging', scanit: 'ii50173001436', inProcessAt: null, shipmentDate: new Date(now - 2 * H).toISOString(), products: [{ offerId: 'A', name: 'Чайник', quantity: 2, price: 5000 }] },
    { postingNumber: 'P-later', status: 'awaiting_deliver', inProcessAt: null, shipmentDate: new Date(now + 72 * H).toISOString(), products: [{ offerId: 'A', name: 'Чайник', quantity: 1, price: 5000 }] },
    { postingNumber: 'P-b', status: 'awaiting_packaging', scanit: 'ii50173002383', inProcessAt: null, shipmentDate: new Date(now + 72 * H).toISOString(), products: [{ offerId: 'B', name: 'Кружка', quantity: 3, price: 900 }] },
    { postingNumber: 'P-done', status: 'delivering', inProcessAt: null, shipmentDate: new Date(now - 48 * H).toISOString(), products: [{ offerId: 'A', name: 'Чайник', quantity: 1, price: 5000 }] },
  ];
  bot.setOzonBotTelegramFetch((async (url: string, init: any) => {
    const body: Row = init?.body instanceof FormData
      ? { chat_id: init.body.get('chat_id'), caption: init.body.get('caption'), file: init.body.get('photo') }
      : init?.body ? JSON.parse(init.body) : {};
    if (url.endsWith('/sendMessage')) sent.push({ chat: String(body.chat_id), text: body.text, kb: body.reply_markup });
    if (url.endsWith('/sendPhoto')) photos.push(body);
    if (url.endsWith('/getFile')) return { ok: true, status: 200, json: async () => ({ ok: true, result: { file_path: 'photos/x.jpg' } }) };
    if (url.includes('/file/bot')) return { ok: true, status: 200, arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer };
    return { ok: true, status: 200, json: async () => ({ ok: true, result: {} }) };
  }) as any);
  bot.setOzonBotImageFetch((async (url: string) => ({
    ok: true, status: 200, headers: { get: () => 'image/jpeg' }, arrayBuffer: async () => new Uint8Array([9, 9, 9]).buffer, url,
  })) as any);
  om.setOzonBotFetch((async (_url: string, init: any) => {
    const body = JSON.parse(init.body);
    claudeCalls.push(body);
    const reply = claudeReplies.shift() ?? { status: 200, body: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'ok' }] } };
    return { ok: reply.status < 400, status: reply.status, json: async () => reply.body } as any;
  }) as any);
});

describe('Озон-менеджер', () => {
  test('отгрузки FBS: просроченные отдельно, отгруженные не считаются', async () => {
    const s = await om.fbsToShip();
    assert.equal(s.total, 3);
    assert.equal(s.overdue, 1);
    assert.equal(s.postings[0].postingNumber, 'P-late');
    assert.equal(s.postings.find((p: Row) => p.postingNumber === 'P-later').needPacking, false);
  });

  test('закупка: только несобранные, по закупочной цене + упаковка; без цены — помечено', async () => {
    const b = await om.purchaseNeeds();
    assert.equal(b.totalPurchase, 2 * 1050); // 2 чайника (третий уже собран), кружки без цены
    assert.deepEqual(b.missingCost, ['B']);
    assert.equal(b.items.find((i: Row) => i.offerId === 'A').qty, 2);
    assert.deepEqual(b.items.find((i: Row) => i.offerId === 'A').stickers, ['1436']); // 4 цифры со стикера Ozon
    assert.equal(om.stickerCode('ii50173002383'), '2383');
    assert.equal(om.stickerCode(''), '');
  });

  test('чужим бот не отвечает; /buy владельцу — сумма закупки', async () => {
    await bot.handleOzonBotUpdate({ message: { chat: { id: 999 }, text: '/buy' } });
    assert.equal(sent.length, 0);
    await bot.handleOzonBotUpdate({ message: { chat: { id: 111 }, text: '/buy' } });
    assert.match(sent[0].text, /Закупка под заказы/);
    assert.match(sent[0].text, /2[\s ]?100 ₸/);
  });

  test('мозг: Claude зовёт инструмент, получает данные и отвечает; диалог запоминается', async () => {
    claudeReplies = [
      { status: 200, body: { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't1', name: 'purchase_needs', input: {} }] } },
      { status: 200, body: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'На закупку нужно 2 100 ₸' }] } },
    ];
    await bot.handleOzonBotUpdate({ message: { chat: { id: 111 }, text: 'сколько денег на закупку?' } });
    assert.equal(claudeCalls.length, 2);
    assert.ok(claudeCalls[0].tools.some((t: Row) => t.name === 'web_search'));
    const result = claudeCalls[1].messages.at(-1).content[0];
    assert.equal(result.type, 'tool_result');
    assert.match(result.content, /"totalPurchase":2100/);
    assert.equal(sent.at(-1)!.text, 'На закупку нужно 2 100 ₸');
    assert.equal(botMessages.length, 2);
  });

  test('поиск не включён у аккаунта Anthropic — повтор без него', async () => {
    claudeReplies = [
      { status: 400, body: { error: { message: 'web search is not enabled for this organization' } } },
      { status: 200, body: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Без поиска' }] } },
    ];
    const a = await om.askOzonManager([], 'конкуренты?');
    assert.equal(a, 'Без поиска');
    assert.ok(!claudeCalls[1].tools.some((t: Row) => t.name === 'web_search'));
  });

  test('модель недоступна аккаунту — бот берёт следующую', async () => {
    claudeReplies = [
      { status: 404, body: { error: { type: 'not_found_error', message: 'model: claude-sonnet-4-5-20250929' } } },
      { status: 200, body: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Работаю' }] } },
    ];
    const a = await om.askOzonManager([], 'привет');
    assert.equal(a, 'Работаю');
    assert.notEqual(claudeCalls[0].model, claudeCalls[1].model);
  });

  test('фото товара уходит в Claude картинкой вместе с подписью', async () => {
    await bot.handleOzonBotUpdate({ message: { chat: { id: 111 }, caption: 'Чайник, закупка 3000', photo: [{ file_id: 's' }, { file_id: 'big' }] } });
    const content = claudeCalls[0].messages.at(-1).content;
    assert.equal(content[0].type, 'image');
    assert.equal(content[0].source.media_type, 'image/jpeg');
    assert.equal(content[1].text, 'Чайник, закупка 3000');
    assert.match(sent[0].text, /ищу конкурентов/);
  });

  test('семейная группа: отвечает в группе из списка, отчёты — первому в списке', async () => {
    const prev = process.env.OZON_BOT_OWNER_ID;
    process.env.OZON_BOT_OWNER_ID = '-100500, 111';
    await bot.handleOzonBotUpdate({ message: { chat: { id: -100500, type: 'supergroup' }, from: { first_name: 'Айгерим' }, text: '/ship@MyOzonBot' } });
    await bot.handleOzonBotUpdate({ message: { chat: { id: -100500, type: 'supergroup' }, from: { first_name: 'Айгерим' }, text: 'как дела?' } });
    process.env.OZON_BOT_OWNER_ID = prev;
    assert.match(sent[0].text, /Отгрузка FBS/);
    assert.equal(sent[0].chat, '-100500');
    assert.equal(claudeCalls[0].messages.at(-1).content, '[Айгерим] как дела?');
  });

  test('/collect: столбиком — по картинке на товар, подпись с номером в списке; одинаковые сложены; цен нет', async () => {
    await bot.handleOzonBotUpdate({ message: { chat: { id: 111 }, text: '/collect' } });
    assert.equal(photos.length, 2); // Кружка ×3, Чайник ×2
    assert.ok(photos.every((p, i) => p.file instanceof Blob && p.file.size > 1000 && String(p.caption).startsWith(`<b>${i + 1}.</b>`)));
    assert.match(sent[0].text, /2 товаров, 5 шт/);
    assert.doesNotMatch(sent.map((x) => x.text).join(' '), /₸/);
  });

  test('«покажи с фото, что собрать» — Claude зовёт show_photos, фото уходят в этот чат', async () => {
    claudeReplies = [
      { status: 200, body: { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't1', name: 'show_photos', input: { kind: 'collect' } }] } },
      { status: 200, body: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Отправил фото: 2 товара, 5 шт' }] } },
    ];
    await bot.handleOzonBotUpdate({ message: { chat: { id: 111 }, text: 'покажи фотками что собрать у оптовиков' } });
    assert.equal(photos.length, 2);
    assert.equal(String(photos[0].chat_id), '111');
    assert.match(claudeCalls[1].messages.at(-1).content[0].content, /"sent":true/);
  });

  test('/ship_photo: всё к отгрузке — фото, количество и номера заказов под фото', async () => {
    await bot.handleOzonBotUpdate({ message: { chat: { id: 111 }, text: '/ship_photo' } });
    assert.ok(photos.length >= 1);
    assert.ok(photos.some((p) => /№ /.test(String(p.caption ?? ''))), JSON.stringify(photos.map((p) => p.caption)));
    assert.match(sent[0].text, /Готовы к отгрузке FBS: 1 заказов/);
  });

  test('список сборки: фото с номерами, «1» вычёркивает, «верни 1» возвращает, всё собрано', async () => {
    await bot.handleOzonBotUpdate({ message: { chat: { id: 111 }, text: '/collect' } });
    assert.match(String(photos[0].caption), /^<b>1\.<\/b>/);
    assert.match(String(photos[1].caption), /^<b>2\.<\/b>/);
    sent = [];
    await bot.handleOzonBotUpdate({ message: { chat: { id: 111 }, text: '1' } });
    assert.match(sent[0].text, /Собрано: 1/);
    assert.match(sent[0].text, /Осталось собрать: 1 из 2/);
    assert.doesNotMatch(sent[0].text, /<b>1\.<\/b>/);
    sent = [];
    await bot.handleOzonBotUpdate({ message: { chat: { id: 111 }, text: 'верни 1' } });
    assert.match(sent[0].text, /Осталось собрать: 2 из 2/);
    sent = [];
    await bot.handleOzonBotUpdate({ message: { chat: { id: 111 }, text: 'собрал 1 и 2' } });
    assert.match(sent[0].text, /Всё собрано/);
    assert.equal(claudeCalls.length, 0, 'номера обрабатываются без ИИ');
  });

  test('/left_photo: фото только несобранных, с прежними номерами', async () => {
    await bot.handleOzonBotUpdate({ message: { chat: { id: 111 }, text: '/collect' } });
    await bot.handleOzonBotUpdate({ message: { chat: { id: 111 }, text: '1' } });
    photos = []; sent = [];
    await bot.handleOzonBotUpdate({ message: { chat: { id: 111 }, text: 'Теперь отправь мне фото товаров тех которые я ещё не собрал' } });
    assert.equal(photos.length, 1);
    assert.match(String(photos[0].caption), /^<b>2\.<\/b>/);
    assert.match(sent.at(-1)!.text, /1 из 2/);
  });

  test('старый список без фото: фото находятся по номерам заказов', async () => {
    pickLists['111'] = { chatId: '111', title: '🚚 Готовы к отгрузке FBS: 1 заказов', items: JSON.stringify([{ n: 1, name: 'Чайник', qty: 1, postings: ['P-later'], done: false }]) };
    await bot.handleOzonBotUpdate({ message: { chat: { id: 111 }, text: '/left_photo' } });
    assert.equal(photos.length, 1);
    assert.match(JSON.parse(pickLists['111'].items)[0].photo, /cdn\/a\.jpg/);
  });

  test('один system на все шаги разговора (иначе Claude отвергает thinking)', async () => {
    claudeReplies = [
      { status: 200, body: { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't1', name: 'fbs_to_ship', input: {} }] } },
      { status: 200, body: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'готово' }] } },
    ];
    await bot.handleOzonBotUpdate({ message: { chat: { id: 111 }, text: 'какие заказы на завтра?' } });
    assert.equal(claudeCalls.length, 2);
    assert.equal(claudeCalls[0].system, claudeCalls[1].system);
  });

  test('номера без списка сборки уходят в ИИ как обычный вопрос', async () => {
    await bot.handleOzonBotUpdate({ message: { chat: { id: 111 }, text: '5' } });
    assert.equal(claudeCalls.length, 1);
  });

  test('/sold: что продалось сегодня — прямо из Ozon, отмены не считаются', async () => {
    ozonClient.fetchFboPostings = async () => [{ postingNumber: 'F1', status: 'delivered', createdAt: null, offerId: 'A', name: 'Чайник', quantity: 1, price: 5000 }];
    const r = await om.photoCards('sold');
    const a = r.cards.find((c: Row) => c.offerId === 'A');
    assert.equal(a.qty, 5); // FBS: 2 + 1 + 1 (delivering) + FBO 1
    assert.equal(a.photo, 'https://cdn/a.jpg');
  });

  test('фото не скачалось — картинка всё равно уходит (с названием вместо фото)', async () => {
    bot.setOzonBotImageFetch((async () => ({ ok: false, status: 403 })) as any);
    await bot.sendPhotoCards('111', 'Тест', [{ offerId: 'A', name: 'Чайник', qty: 2, photo: 'https://cdn/a.jpg' }]);
    assert.equal(photos.length, 1);
    assert.ok(photos[0].file.size > 1000);
  });

  test('без владельца бот присылает chat id для настройки', async () => {
    const prev = process.env.OZON_BOT_OWNER_ID;
    delete process.env.OZON_BOT_OWNER_ID;
    await bot.handleOzonBotUpdate({ message: { chat: { id: 555 }, text: '/start' } });
    process.env.OZON_BOT_OWNER_ID = prev;
    assert.match(sent[0].text, /555/);
  });

  test('кнопка «📦 Отгрузка сегодня»: сегодня + просроченное, фото с номерами, затем «1» — всё собрано; без ИИ', async () => {
    await bot.handleOzonBotUpdate({ message: { chat: { id: 111 }, text: '📦 Отгрузка сегодня' } });
    assert.match(sent[0].text, /Отгрузка сегодня: 1 заказов \(просрочено 1\)/);
    assert.equal(photos.length, 1);
    assert.match(String(photos[0].caption), /^<b>1\.<\/b> <b>2 шт<\/b>.*\n№ P-late/s);
    assert.ok(sent.some((m) => m.kb?.keyboard), 'кнопки под полем ввода');
    sent = [];
    await bot.handleOzonBotUpdate({ message: { chat: { id: 111 }, text: '1' } });
    assert.match(sent[0].text, /Всё собрано/);
    assert.equal(claudeCalls.length, 0);
  });

  test('вопрос словами «какие товары сегодня отгрузить, фото и количество» — сразу список, без ИИ', async () => {
    assert.equal(bot.ozonBotIntent('Какие товары я должен сегодня отгрузить и сколько количество покажи фотографии'), '/today_ship');
    assert.equal(bot.ozonBotIntent('сколько заработали вчера с отгрузки'), null);
    assert.equal(bot.ozonBotIntent('⏳ Что осталось'), '/left');
    await bot.handleOzonBotUpdate({ message: { chat: { id: 111 }, text: 'Какие товары я должен сегодня сделать отгрузку покажи фотографии' } });
    assert.equal(claudeCalls.length, 0);
    assert.match(sent[0].text, /Отгрузка сегодня/);
  });

  test('/start — помощь с кнопками', async () => {
    await bot.handleOzonBotUpdate({ message: { chat: { id: 111 }, text: '/start' } });
    assert.deepEqual(sent[0].kb.keyboard[0].map((b: any) => b.text), ['📦 Отгрузка сегодня', '⏳ Что осталось']);
  });
});

describe('Озон-аналитик: карточки и цены', () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const an = require('../src/services/ozonAnalyst.service');
  const changes: Row[] = [];
  let updates: any[] = [];
  beforeEach(() => {
    changes.length = 0; updates = [];
    stub.ozonCardChange = {
      create: async (a: Row) => { const r = { id: 'c' + (changes.length + 1), ...a.data, revertedAt: null, createdAt: new Date() }; changes.push(r); return r; },
      findUnique: async (a: Row) => changes.find((c) => c.id === a.where.id) ?? null,
      findFirst: async () => changes[changes.length - 1] ?? null,
      update: async (a: Row) => { const r = changes.find((c) => c.id === a.where.id)!; Object.assign(r, a.data); return r; },
      findMany: async () => changes,
    };
    ozonClient.fetchProductAttributes = async () => [{ name: 'Чайник', description_category_id: 1, type_id: 2, images: ['a'], attributes: [
      { id: 85, values: [{ value: 'Kitfort' }] }, { id: 4191, values: [{ value: 'Старое описание' }] }, { id: 8050, values: [{ dictionary_value_id: 5, value: 'Белый' }] },
    ] }];
    ozonClient.fetchCategoryAttributes = async () => [
      { id: 85, name: 'Бренд', dictionary_id: 28732849, is_required: true },
      { id: 4191, name: 'Аннотация', dictionary_id: 0 },
      { id: 8050, name: 'Цвет', dictionary_id: 999 },
      { id: 9999, name: 'Объём, л', dictionary_id: 0, is_required: true },
    ];
    ozonClient.fetchProductDescription = async () => 'Старое описание';
    ozonClient.fetchSkusByOffer = async () => new Map([['A', '111']]);
    ozonClient.fetchContentRating = async () => [{ rating: 70, groups: [{ name: 'Атрибуты', rating: 50, conditions: [{ description: 'Заполнены все обязательные', fulfilled: false }], improve_attributes: [{ name: 'Объём, л' }] }] }];
    ozonClient.updateProductAttributes = async (items: any[]) => { updates.push(items); return 'T1'; };
  });

  test('card_audit: пустые характеристики, botCanFill только у текстовых', async () => {
    const r = await an.cardAudit('A');
    assert.equal(r.contentRating.total, 70);
    const vol = r.empty.find((e: Row) => e.id === 9999);
    assert.equal(vol.botCanFill, true);
    assert.equal(vol.required, true);
    assert.ok(r.filled.some((f: Row) => f.name === 'Бренд'));
  });

  test('card_update: меняет текст, не трогает бренд и словарные, пишет журнал; откат возвращает как было', async () => {
    const r = await an.cardUpdate('A', [
      { attribute_id: 4191, value: 'Новое описание: электрический чайник 1,7 л' },
      { attribute_id: 9999, value: '1.7' },
      { attribute_id: 85, value: 'Другой бренд' },
      { attribute_id: 8050, value: 'Чёрный' },
    ], 'запросы «чайник 1.7»');
    assert.equal(r.applied.length, 2);
    assert.deepEqual(r.refused.map((x: Row) => x.attribute_id).sort((a: number, b: number) => a - b), [85, 8050]);
    assert.equal(updates.length, 1);
    const sentIds = updates[0][0].attributes.map((a: Row) => a.id).sort((a: number, b: number) => a - b);
    assert.deepEqual(sentIds, [4191, 9999]);
    assert.equal(changes.length, 1);
    const back = await an.cardRevert(r.changeId);
    assert.deepEqual(back.reverted.sort(), ['Аннотация', 'Объём, л']);
    const desc = updates[1][0].attributes.find((a: Row) => a.id === 4191);
    assert.equal(desc.values[0].value, 'Старое описание');
    assert.ok(changes[0].revertedAt);
  });

  test('price_check: только просмотр — индекс, минимальная цена владельца, маржа', async () => {
    ozonClient.fetchPriceInfo = async () => [{ offer_id: 'A', acquiring: 0, price: { price: 10000, old_price: 12000, marketing_seller_price: 9000, min_price: 8000 }, commissions: { sales_percent_fbs: 10, fbs_direct_flow_trans_max_amount: 500, sales_percent_fbo: 8, fbo_direct_flow_trans_max_amount: 300 }, price_indexes: { color_index: 'RED', ozon_index_data: { min_price: 8500 } } }];
    const [p] = await an.priceCheck(['A']);
    assert.equal(p.minPriceByOwner, 8000);
    assert.equal(p.priceIndex, 'невыгодный 🔴');
    assert.equal(p.minCompetitorOnOzon, 8500);
    // 9000 − 1050 − 900 − 500 − 360 = 6190
    assert.equal(p.fbs.profit, 6190);
    assert.equal(typeof an.priceCheck, 'function');
    assert.equal(an.updatePrice, undefined, 'менять цену аналитик не умеет');
  });

  test('отчёт CSV превращается в таблицу для разбора', async () => {
    const r = await an.reportFileToText(Buffer.from('﻿Запрос;Частота;Позиция\nчайник;8400;47\n'), 'запросы.csv');
    assert.equal(r.rows, 2);
    assert.ok(r.text.includes('чайник\t8400\t47'));
  });

  test('бот не получил инструмента смены цены', () => {
    const names = om.OZON_TOOLS.map((t: Row) => t.name);
    assert.ok(names.includes('card_update') && names.includes('price_check'));
    assert.ok(!names.some((n: string) => /price_update|set_price|update_price/.test(n)));
  });
});

describe('Озон-бот: длинное число — не номера сборки', () => {
  test('артикул/SKU из 4+ цифр не вычёркивает позиции', () => {
    assert.equal(bot.looksLikePickNumbers('6492495812'), false);
    assert.equal(bot.looksLikePickNumbers('есть 1834467291'), false);
    assert.equal(bot.looksLikePickNumbers('2 5 7'), true);
    assert.equal(bot.looksLikePickNumbers('3-6'), true);
    assert.equal(bot.looksLikePickNumbers('есть 12 и 105'), true);
  });
});

describe('Озон-бот: поиск товара и магазин друга', () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const an = require('../src/services/ozonAnalyst.service');
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const oc = require('../src/integrations/ozon.client');
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const mgr = require('../src/services/ozonManager.service');
  const changes: Row[] = [];
  beforeEach(() => {
    changes.length = 0;
    an.resetCatalogCache();
    stub.ozonCardChange = {
      create: async (a: Row) => { const r = { id: 'f' + (changes.length + 1), revertedAt: null, createdAt: new Date(), ...a.data }; changes.push(r); return r; },
      findUnique: async (a: Row) => changes.find((c) => c.id === a.where.id) ?? null,
      update: async (a: Row) => { const r = changes.find((c) => c.id === a.where.id)!; Object.assign(r, a.data); return r; },
      findMany: async () => changes,
    };
  });

  test('ключ «Client-Id:Api-Key» разбирается, мусор — нет', () => {
    assert.deepEqual(oc.parseOzonKeyPair(' 123456 : abcd-ef12-3456 '), { clientId: '123456', apiKey: 'abcd-ef12-3456' });
    assert.equal(oc.parseOzonKeyPair('abc'), null);
  });

  test('SKU из ссылки ozon.kz', () => {
    assert.equal(an.skuFromOzonLink('https://ozon.kz/product/chaynik-elektricheskiy-1834467291/?at=xyz'), '1834467291');
    assert.equal(an.skuFromOzonLink('просто текст 123'), null);
  });

  test('find_product: длинное число — сначала артикул, потом SKU', async () => {
    ozonClient.fetchProductAttributes = async () => { throw new Error('404'); };
    ozonClient.fetchProductsBySku = async (skus: string[]) => (skus[0] === '6492495812' ? [{ offerId: 'VS-FC-250', name: 'Мист Fruit Crush', sku: '6492495812' }] : []);
    const r = await an.findProduct('6492495812');
    assert.equal(r.how, 'SKU Ozon');
    assert.equal(r.matches[0].offerId, 'VS-FC-250');
  });

  test('find_product: по части названия, несколько вариантов → кнопки', async () => {
    ozonClient.fetchProductAttributes = async () => [];
    ozonClient.fetchCatalog = async () => [
      { offerId: 'VS-1', name: 'Мист Victoria\'s Secret Fruit Crush 250 мл', active: true, images: [] },
      { offerId: 'VS-2', name: 'Мист Victoria\'s Secret Bombshell 250 мл', active: true, images: [] },
      { offerId: 'K-1', name: 'Чайник электрический', active: true, images: [] },
    ];
    const one = await an.findProduct('fruit crush');
    assert.deepEqual(one.matches.map((m: Row) => m.offerId), ['VS-1']);
    const buttons: any[] = [];
    const many: any = await mgr.runTool('find_product', { query: 'мист victoria' }, { chatId: '1', buttons });
    assert.equal(many.matches.length, 2);
    assert.equal(buttons.length, 2);
    assert.equal(buttons[0][0].callback_data, 'pk:VS-1');
  });

  test('магазин друга: правка карточки ждёт кнопки, продажи недоступны', async () => {
    process.env.FRIEND_OZON_KEY = '777:friend-api-key-123';
    const friend = oc.friendOzonClient;
    const sent: any[] = [];
    friend.fetchProductAttributes = async () => [{ name: 'Свеча', description_category_id: 1, type_id: 2, attributes: [] }];
    friend.fetchCategoryAttributes = async () => [{ id: 4191, name: 'Аннотация', dictionary_id: 0 }];
    friend.updateProductAttributes = async (items: any[]) => { sent.push(items); return 'TF'; };
    const buttons: any[] = [];
    const r: any = await mgr.runTool('card_update', { offer_id: 'F-1', changes: [{ attribute_id: 4191, value: 'Новое описание' }] }, { chatId: '1', store: 'friend', buttons });
    assert.equal(r.needsApproval, true);
    assert.equal(sent.length, 0, 'до кнопки в Ozon ничего не уходит');
    assert.equal(buttons[0][0].callback_data, `ok:${r.changeId}`);
    const ok = await an.applyPendingChange(r.changeId);
    assert.equal(ok.ok, true);
    assert.equal(sent.length, 1);
    assert.equal(changes[0].status, 'applied');
    const again = await an.applyPendingChange(r.changeId);
    assert.equal(again.ok, false, 'второе нажатие не применяет повторно');
    const sales: any = await mgr.runTool('day_sales', {}, { store: 'friend' });
    assert.match(String(sales.error), /только по своему магазину/);
    delete process.env.FRIEND_OZON_KEY;
  });
});
