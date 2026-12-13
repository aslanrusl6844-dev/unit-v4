/** Вопросы о товаре (ответ My Market Manager), лайки и жалобы на отзывы. БД — заглушка. */
import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomBytes } from 'node:crypto';

const APP_KEY = randomBytes(8).toString('hex');
process.env.DATABASE_URL = 'postgresql://stub:stub@127.0.0.1:1/none';
process.env.SHOP_APP_KEY = APP_KEY;
process.env.ADMIN_USER = 'admin-test';
process.env.ADMIN_PASSWORD = randomBytes(12).toString('hex');
delete process.env.ANTHROPIC_API_KEY;
delete process.env.TELEGRAM_BOT_TOKEN;

type Row = Record<string, any>;
let questions: Row[] = [];
let likes: Row[] = [];
let reviews: Row[] = [];
let recentCount = 0;
const stub: Row = {
  product: { findFirst: async () => ({ sku: 'MM-1', shopArticle: '4005000', name: 'Кроссовки', description: 'Лёгкие', shopStock: 3, shopPrice: 19900 }) },
  shopQuestion: {
    count: async () => recentCount,
    create: async (a: Row) => { const q = { id: 'q' + (questions.length + 1), createdAt: new Date(), answer: null, answeredAt: null, answeredBy: null, hidden: false, ...a.data }; questions.push(q); return q; },
    findUnique: async (a: Row) => questions.find((q) => q.id === a.where.id) ?? null,
    findMany: async () => questions.filter((q) => !q.hidden),
    updateMany: async () => ({ count: 0 }),
  },
  shopReview: {
    findMany: async () => reviews,
    findUnique: async (a: Row) => reviews.find((r) => r.id === a.where.id) ?? null,
    update: async (a: Row) => { const r = reviews.find((x) => x.id === a.where.id); if (!r) throw new Error('nf'); r.reports += 1; return r; },
  },
  shopReviewLike: {
    groupBy: async () => { const m = new Map<string, number>(); likes.forEach((l) => m.set(l.reviewId, (m.get(l.reviewId) ?? 0) + 1)); return [...m].map(([reviewId, n]) => ({ reviewId, _count: { reviewId: n } })); },
    findMany: async (a: Row) => likes.filter((l) => l.phone === a.where.phone),
    findUnique: async (a: Row) => likes.find((l) => l.reviewId === a.where.reviewId_phone.reviewId && l.phone === a.where.reviewId_phone.phone) ?? null,
    create: async (a: Row) => { const l = { id: 'l' + (likes.length + 1), ...a.data }; likes.push(l); return l; },
    delete: async (a: Row) => { likes = likes.filter((l) => l.id !== a.where.id); },
    count: async (a: Row) => likes.filter((l) => l.reviewId === a.where.reviewId).length,
  },
};
class StubPrismaClient {
  constructor() {
    return new Proxy(this, { get(_t, key) { if (key === 'then') return undefined; if (key in stub) return stub[key as string]; return new Proxy({}, { get: () => async () => [] }); } });
  }
}
const prismaPath = require.resolve('@prisma/client');
require.cache[prismaPath] = { id: prismaPath, filename: prismaPath, loaded: true, exports: { PrismaClient: StubPrismaClient, Prisma: {} } } as any;
// eslint-disable-next-line @typescript-eslint/no-var-requires
const app = require('../src/expressApp').default;
// eslint-disable-next-line @typescript-eslint/no-var-requires
const svc = require('../src/services/productQuestions.service');

let port = 0;
let server: http.Server;
function call(method: string, path: string, body?: unknown): Promise<{ status: number; json: any }> {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? '' : JSON.stringify(body);
    const r = http.request({ host: '127.0.0.1', port, method, path, headers: { 'x-app-key': APP_KEY, 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(payload)) } }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => { let json: any = null; try { json = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* */ } resolve({ status: res.statusCode ?? 0, json }); });
    });
    r.on('error', reject);
    if (payload) r.write(payload);
    r.end();
  });
}
before(async () => { server = http.createServer(app); await new Promise<void>((r) => server.listen(0, '127.0.0.1', r)); port = (server.address() as any).port; });
after(() => new Promise<void>((r) => server.close(() => r())));
beforeEach(() => {
  questions = []; likes = []; recentCount = 0;
  reviews = [{ id: 'r1', sku: 'MM-1', name: 'Жамиля Т.', rating: 5, text: 'Супер', date: new Date(), photos: null, video: null, authorPhone: '77011112233', reports: 0 }];
});

describe('Вопросы о товаре', () => {
  test('без телефона — просят войти', async () => {
    const r = await call('POST', '/api/shop/products/4005000/questions', { text: 'Есть 43 размер?' });
    assert.equal(r.status, 400);
    assert.match(r.json.error, /Войдите/);
  });
  test('вопрос сохраняется, телефон наружу не уходит, имя без фамилии', async () => {
    const r = await call('POST', '/api/shop/products/4005000/questions', { text: 'Есть 43 размер?', phone: '87011112233', name: 'Аслан Тушкеев' });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    assert.equal(questions[0].sku, 'MM-1');
    assert.equal(questions[0].authorPhone, '77011112233');
    assert.equal(r.json.authorName, 'Аслан');
    assert.equal(r.json.authorPhone, undefined);
    const list = await call('GET', '/api/shop/products/4005000/questions');
    assert.equal(list.json.count, 1);
    assert.equal(list.json.managerName, 'My Market Manager');
    assert.equal(list.json.items[0].authorPhone, undefined);
  });
  test('больше 5 вопросов в час — 429', async () => {
    recentCount = 5;
    const r = await call('POST', '/api/shop/products/4005000/questions', { text: 'Ещё вопрос?', phone: '87011112233' });
    assert.equal(r.status, 429);
  });
  test('слишком короткий вопрос — 400', async () => {
    assert.equal((await call('POST', '/api/shop/products/4005000/questions', { text: 'а', phone: '87011112233' })).status, 400);
  });
  test('«печатает ответ» только пока ждём ИИ', () => {
    const q = { id: 'x', sku: 's', authorName: null, authorPhone: '7', text: 't', createdAt: new Date(), answer: null, answeredAt: null, answeredBy: null, hidden: false };
    assert.equal(svc.questionToDto(q, Date.now(), true).pending, true);
    assert.equal(svc.questionToDto(q, Date.now() + 200_000, true).pending, false);
    assert.equal(svc.questionToDto(q, Date.now(), false).pending, false);
    assert.equal(svc.questionToDto(q).authorName, 'Имя скрыто');
    assert.equal(svc.questionToDto({ ...q, answer: 'Да' }).answeredBy, 'My Market Manager');
  });
  test('ИИ получает данные товара и отдаёт текст', async () => {
    process.env.ANTHROPIC_API_KEY = 'test-key';
    let sent: any = null;
    const fake = (async (_u: string, init: any) => { sent = JSON.parse(init.body); return { ok: true, json: async () => ({ content: [{ type: 'text', text: 'Здравствуйте! Да, есть.' }] }) }; }) as any;
    const a = await svc.generateAnswer({ name: 'Кроссовки', description: 'Лёгкие', shopStock: 3, shopPrice: 19900 }, 'Есть 43?', fake);
    delete process.env.ANTHROPIC_API_KEY;
    assert.equal(a, 'Здравствуйте! Да, есть.');
    assert.match(sent.system, /Кроссовки/);
    assert.match(sent.system, /В наличии: 3/);
    assert.equal(sent.messages[0].content, 'Есть 43?');
    assert.match(sent.system, /на русском языке/);
    assert.match(svc.buildAnswerPrompt({ name: 'x' }, 'kk'), /на казахском языке/);
    assert.match(svc.buildAnswerPrompt({ name: 'x' }, 'xx'), /на русском языке/);
  });
  test('без ключа ИИ — null', async () => {
    assert.equal(await svc.generateAnswer({ name: 'x' }, 'y'), null);
  });
});

describe('Лайки и жалобы на отзывы', () => {
  test('лайк ставится и снимается, число и liked в списке', async () => {
    const a = await call('POST', '/api/shop/reviews/r1/like', { phone: '87011112233' });
    assert.deepEqual(a.json, { likes: 1, liked: true });
    const list = await call('GET', '/api/shop/products/4005000/reviews?phone=87011112233');
    assert.equal(list.json[0].likes, 1);
    assert.equal(list.json[0].liked, true);
    assert.equal(list.json[0].authorPhone, undefined);
    const b = await call('POST', '/api/shop/reviews/r1/like', { phone: '87011112233' });
    assert.deepEqual(b.json, { likes: 0, liked: false });
  });
  test('лайк без телефона — 400; жалоба считается', async () => {
    assert.equal((await call('POST', '/api/shop/reviews/r1/like', {})).status, 400);
    const r = await call('POST', '/api/shop/reviews/r1/report', { phone: '87011112233', reason: 'спам' });
    assert.equal(r.status, 200);
    assert.equal(reviews[0].reports, 1);
  });
});

describe('Контакты магазина', () => {
  test('/contact отдаёт телефон и WhatsApp (по умолчанию тот же)', async () => {
    process.env.SHOP_CONTACT_PHONE = '+7 777 276-18-13';
    delete process.env.SHOP_CONTACT_WHATSAPP;
    const r = await call('GET', '/api/shop/contact');
    assert.deepEqual(r.json, { phone: '77772761813', whatsapp: '77772761813' });
    delete process.env.SHOP_CONTACT_PHONE;
    const empty = await call('GET', '/api/shop/contact');
    assert.deepEqual(empty.json, { phone: null, whatsapp: null });
  });
});
