/** Отзыв из приложения: до 5 фото и одно видео; 6 фото и не-https видео отклоняются. БД — заглушка. */
import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { bearer, sessions } from './ownToken';

const APP_KEY = randomBytes(8).toString('hex');
process.env.DATABASE_URL = 'postgresql://stub:stub@127.0.0.1:1/none';
process.env.SHOP_APP_KEY = APP_KEY;
process.env.ADMIN_USER = 'admin-test';
process.env.ADMIN_PASSWORD = randomBytes(12).toString('hex');

type Row = Record<string, any>;
let created: Row[] = [];
const stub: Row = {
  shopCustomerSession: sessions,
  product: { findFirst: async () => ({ sku: 'MM-1', shopArticle: '4005000' }) },
  shopOrder: { findUnique: async () => ({ id: 'o1', status: 'delivered', phone: '+77011112233', items: JSON.stringify([{ sku: '4005000' }]) }) },
  shopReview: {
    findFirst: async () => null,
    create: async (a: Row) => { const r = { id: 'r' + (created.length + 1), ...a.data }; created.push(r); return r; },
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

let port = 0;
let server: http.Server;
function post(path: string, body: unknown): Promise<{ status: number; json: any }> {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body);
    const r = http.request({ host: '127.0.0.1', port, method: 'POST', path, headers: { 'x-app-key': APP_KEY, authorization: bearer('77011112233'), 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(payload)) } }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => { let json: any = null; try { json = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* */ } resolve({ status: res.statusCode ?? 0, json }); });
    });
    r.on('error', reject);
    r.write(payload);
    r.end();
  });
}
before(async () => { server = http.createServer(app); await new Promise<void>((r) => server.listen(0, '127.0.0.1', r)); port = (server.address() as any).port; });
after(() => new Promise<void>((r) => server.close(() => r())));
beforeEach(() => { created = []; });

const base = { sku: '4005000', orderId: 'o1', rating: 5, comment: 'Супер', authorName: 'Жамиля Т.', authorPhone: '87011112233' };
const pics = (n: number) => Array.from({ length: n }, (_, i) => `https://blob.example.com/reviews/p${i}.jpg`);

describe('Отзыв: 5 фото и видео', () => {
  test('5 фото и видео сохраняются', async () => {
    const r = await post('/api/shop/reviews', { ...base, photos: pics(5), video: 'https://blob.example.com/reviews/video-1.mp4' });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    assert.equal(JSON.parse(created[0].photos).length, 5);
    assert.equal(created[0].video, 'https://blob.example.com/reviews/video-1.mp4');
  });
  test('6 фото — отказ', async () => {
    const r = await post('/api/shop/reviews', { ...base, photos: pics(6) });
    assert.equal(r.status, 400);
    assert.equal(created.length, 0);
  });
  test('видео не https — отказ; без видео — video null', async () => {
    assert.equal((await post('/api/shop/reviews', { ...base, video: 'http://evil.example/v.mp4' })).status, 400);
    const ok = await post('/api/shop/reviews', { ...base });
    assert.equal(ok.status, 201);
    assert.equal(created[0].video, null);
  });
});
