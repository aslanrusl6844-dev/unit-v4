/**
 * Тесты подбаннерных витрин (src/routes/showcases.routes.ts — публичная часть,
 * src/routes/showcasesAdmin.routes.ts — управление) на настоящем Express-приложении.
 *
 * База данных НЕ используется: @prisma/client подменяется ЗАПОМИНАЮЩЕЙ заглушкой в
 * памяти (таблицы Product, Showcase*, уникальные индексы и каскадное удаление
 * воспроизведены так же, как в миграции). Внешние сервисы не вызываются.
 * Заглушка проверяет логику роутов, а не SQL: сами SQL-ограничения (уникальность,
 * каскад) отдельно проверялись на локальном PostgreSQL при подготовке миграции.
 */
import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomBytes } from 'node:crypto';

const ADMIN_USER = 'admin-test';
const ADMIN_PASSWORD = randomBytes(12).toString('hex'); // генерируется на лету, не печатается
const APP_KEY = randomBytes(8).toString('hex');

process.env.DATABASE_URL = 'postgresql://stub:stub@127.0.0.1:1/none';
process.env.SHOP_APP_KEY = APP_KEY;
process.env.ADMIN_USER = ADMIN_USER;
process.env.ADMIN_PASSWORD = ADMIN_PASSWORD;

// ---------------------------------------------------------------------------
// Запоминающая заглушка Prisma
// ---------------------------------------------------------------------------
type Row = Record<string, any>;
let seq = 0;
const newId = () => `id${++seq}`;
const tables: Record<string, Row[]> = {};
const reset = () => {
  for (const t of ['product', 'showcase', 'showcaseCollection', 'showcaseProduct', 'showcaseCollectionItem']) tables[t] = [];
};
reset();

function opMatch(val: any, cond: any): boolean {
  if (cond === null || typeof cond !== 'object' || cond instanceof Date) return val === cond;
  if ('in' in cond && !cond.in.includes(val)) return false;
  if ('not' in cond) {
    if (cond.not === null ? val === null || val === undefined : val === cond.not) return false;
  }
  if ('contains' in cond) {
    const a = String(val ?? '');
    const b = String(cond.contains);
    if (cond.mode === 'insensitive' ? !a.toLowerCase().includes(b.toLowerCase()) : !a.includes(b)) return false;
  }
  if ('equals' in cond && val !== cond.equals) return false;
  return true;
}
function matches(row: Row, where?: Row): boolean {
  if (!where) return true;
  return Object.entries(where).every(([k, cond]) => {
    if (cond === undefined) return true;
    if (k === 'AND') return (Array.isArray(cond) ? cond : [cond]).every((w: Row) => matches(row, w));
    if (k === 'OR') return (cond as Row[]).some((w) => matches(row, w));
    return opMatch(row[k], cond);
  });
}
function sorted(rows: Row[], orderBy: any): Row[] {
  const list = orderBy ? (Array.isArray(orderBy) ? orderBy : [orderBy]) : [];
  return [...rows].sort((a, b) => {
    for (const o of list) {
      const [f, dir] = Object.entries(o)[0] as [string, string];
      const x = a[f];
      const y = b[f];
      if (x === y) continue;
      const r = x > y ? 1 : -1;
      return dir === 'desc' ? -r : r;
    }
    return 0;
  });
}

const UNIQUE: Record<string, string[][]> = {
  product: [['sku']],
  showcaseProduct: [['showcaseId', 'productId']],
  showcaseCollectionItem: [['collectionId', 'productId']],
};
const CASCADE: Record<string, Array<{ child: string; fk: string }>> = {
  showcase: [
    { child: 'showcaseCollection', fk: 'showcaseId' },
    { child: 'showcaseProduct', fk: 'showcaseId' },
  ],
  showcaseCollection: [{ child: 'showcaseCollectionItem', fk: 'collectionId' }],
};

function model(name: string) {
  const t = () => tables[name];
  const withInclude = (row: Row | null, include?: Row) => {
    if (!row || !include) return row;
    const out: Row = { ...row };
    if (include.items) out.items = sorted(tables.showcaseCollectionItem.filter((i) => i.collectionId === row.id), include.items.orderBy);
    if (include._count) {
      out._count = {
        products: tables.showcaseProduct.filter((i) => i.showcaseId === row.id).length,
        collections: tables.showcaseCollection.filter((i) => i.showcaseId === row.id).length,
      };
    }
    return out;
  };
  const m = {
    findMany: async (a: Row = {}) => {
      let rows = sorted(t().filter((r) => matches(r, a.where)), a.orderBy);
      if (a.take) rows = rows.slice(0, a.take);
      return rows.map((r) => withInclude(r, a.include));
    },
    findFirst: async (a: Row = {}) => withInclude(sorted(t().filter((r) => matches(r, a.where)), a.orderBy)[0] ?? null, a.include),
    findUnique: async (a: Row) => withInclude(t().find((r) => matches(r, a.where)) ?? null, a.include),
    create: async (a: Row) => {
      const row: Row = { id: newId(), createdAt: new Date(++seq), updatedAt: new Date(seq), ...a.data };
      for (const cols of UNIQUE[name] ?? []) {
        if (t().some((r) => cols.every((c) => r[c] === row[c]))) {
          throw Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });
        }
      }
      t().push(row);
      return row;
    },
    update: async (a: Row) => {
      const row = t().find((r) => matches(r, a.where));
      if (!row) throw Object.assign(new Error('Record not found'), { code: 'P2025' });
      Object.assign(row, a.data, { updatedAt: new Date(++seq) });
      return row;
    },
    delete: async (a: Row) => {
      const i = t().findIndex((r) => matches(r, a.where));
      if (i < 0) throw Object.assign(new Error('Record not found'), { code: 'P2025' });
      const [row] = t().splice(i, 1);
      for (const c of CASCADE[name] ?? []) {
        const doomed = tables[c.child].filter((r) => r[c.fk] === row.id);
        for (const d of doomed) await (stub as any)[c.child].delete({ where: { id: d.id } });
      }
      return row;
    },
    count: async (a: Row = {}) => t().filter((r) => matches(r, a.where)).length,
    groupBy: async () => [],
  };
  return m;
}
const stub: Record<string, any> = {};
for (const n of Object.keys(tables)) stub[n] = model(n);
stub.shopReview = { groupBy: async () => [], findMany: async () => [] };
stub.$transaction = async (ops: Promise<any>[]) => Promise.all(ops);

class StubPrismaClient {
  constructor() {
    return new Proxy(this, {
      get: (_t, key) => {
        if (key === 'then') return undefined;
        if (key in stub) return stub[key as string];
        // Любая другая таблица ведёт себя как пустая (приложение трогает их только при старте).
        return new Proxy({}, { get: (_m, method) => async () => (/^find(First|Unique)/.test(String(method)) ? null : String(method) === 'count' ? 0 : []) });
      },
    });
  }
}
const prismaPath = require.resolve('@prisma/client');
require.cache[prismaPath] = { id: prismaPath, filename: prismaPath, loaded: true, exports: { PrismaClient: StubPrismaClient, Prisma: {} } } as any;

// eslint-disable-next-line @typescript-eslint/no-var-requires
const app = require('../src/expressApp').default;

// ---------------------------------------------------------------------------
// Утилиты
// ---------------------------------------------------------------------------
interface Res { status: number; json: any; text: string }
let port = 0;
let server: http.Server;

function call(method: string, path: string, headers: Record<string, string>, body?: unknown): Promise<Res> {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const h: Record<string, string> = { ...headers };
    if (payload !== undefined) { h['content-type'] = 'application/json'; h['content-length'] = String(Buffer.byteLength(payload)); }
    const r = http.request({ host: '127.0.0.1', port, method, path, headers: h }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json: any = null;
        try { json = JSON.parse(text); } catch { /* не JSON */ }
        resolve({ status: res.statusCode ?? 0, json, text });
      });
    });
    r.on('error', reject);
    if (payload !== undefined) r.write(payload);
    r.end();
  });
}
const AUTH = { authorization: 'Basic ' + Buffer.from(`${ADMIN_USER}:${ADMIN_PASSWORD}`).toString('base64') };
const KEY = { 'x-app-key': APP_KEY };
const adm = (m: string, p: string, b?: unknown) => call(m, `/api/shop-admin/showcases${p}`, AUTH, b);
const pub = (p: string) => call('GET', `/api/shop/showcases${p}`, KEY);

function seedProduct(over: Row = {}): Row {
  const id = over.id ?? newId();
  const row: Row = {
    id, sku: `sku-${id}`, name: `Товар ${id}`, category: 'Обувь', subcategory: null, type: 'Кроссовки',
    shopActive: true, shopArchived: false, showcaseOnly: false, shopPrice: 1000, shopOldPrice: null, shopStock: 5, shopArticle: `A${id}`,
    images: JSON.stringify([`https://img.example/${id}.jpg`]), description: null, descriptionSource: null,
    composition: null, characteristics: null, ozonType: null, variantGroup: null, variantLabel: null,
    shopVideo: null, videoUrl: null, shopDelivery: null, banner: null, bannerTitle: null, bannerSubtitle: null,
    createdAt: new Date(++seq), updatedAt: new Date(seq), ...over,
  };
  tables.product.push(row);
  return row;
}
const names = (r: Res) => (r.json as any[]).map((p) => p.name);

before(async () => {
  server = http.createServer(app);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  port = (server.address() as any).port;
});
after(() => new Promise<void>((r) => server.close(() => r())));
beforeEach(() => reset());

async function newShowcase(over: Row = {}): Promise<Row> {
  const r = await adm('POST', '', { type: 'brand', title: 'Nike', ...over });
  assert.equal(r.status, 201, r.text);
  return r.json;
}

// ---------------------------------------------------------------------------
describe('создание и редактирование витрины', () => {
  test('создание: поля сохраняются, новая витрина по умолчанию скрыта, порядок растёт', async () => {
    const a = await newShowcase({ title: 'Nike', description: 'Спорт', bannerText: 'Скидки', bannerTitle: 'Лето' });
    const b = await newShowcase({ type: 'shop', title: 'Dyson Store' });
    assert.equal(a.published, false);
    assert.equal(a.type, 'brand');
    assert.equal(a.description, 'Спорт');
    assert.equal(a.bannerTitle, 'Лето');
    assert.equal(b.type, 'shop');
    assert.ok(b.sortOrder > a.sortOrder);
    assert.ok(a.id && a.id !== b.id, 'у каждой витрины свой уникальный id');
  });

  test('проверка входных данных: пустое название, неверный тип, не-http ссылка на картинку → 400', async () => {
    assert.equal((await adm('POST', '', { type: 'brand', title: '   ' })).status, 400);
    assert.equal((await adm('POST', '', { type: 'other', title: 'X' })).status, 400);
    assert.equal((await adm('POST', '', { type: 'brand', title: 'X', logoUrl: 'javascript:alert(1)' })).status, 400);
    assert.equal((await adm('POST', '', { type: 'brand', title: 'X', bannerUrl: 'file:///etc/passwd' })).status, 400);
    assert.equal(tables.showcase.length, 0, 'ничего не создано');
  });

  test('редактирование: название, описание, тип; пустая строка очищает необязательное поле', async () => {
    const s = await newShowcase({ description: 'старое' });
    const r = await adm('PATCH', `/${s.id}`, { title: 'Nike Official', description: '', type: 'shop' });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.title, 'Nike Official');
    assert.equal(r.json.description, null);
    assert.equal(r.json.type, 'shop');
    assert.equal((await adm('PATCH', '/nope', { title: 'x' })).status, 404);
    assert.equal((await adm('PATCH', `/${s.id}`, { title: '' })).status, 400);
  });

  test('поиск по названию (без учёта регистра)', async () => {
    await newShowcase({ title: 'Nike' });
    await newShowcase({ title: 'Adidas' });
    await newShowcase({ title: 'Dyson' });
    const r = await adm('GET', '?q=nIK');
    assert.deepEqual(r.json.map((s: Row) => s.title), ['Nike']);
    assert.equal((await adm('GET', '')).json.length, 3);
  });
});

// ---------------------------------------------------------------------------
describe('изображение и порядок', () => {
  test('логотип и баннер заменяются и очищаются', async () => {
    const s = await newShowcase();
    let r = await adm('PATCH', `/${s.id}`, { logoUrl: 'https://blob.example/logo1.png', bannerUrl: 'https://blob.example/b1.jpg' });
    assert.equal(r.json.logoUrl, 'https://blob.example/logo1.png');
    r = await adm('PATCH', `/${s.id}`, { logoUrl: 'https://blob.example/logo2.png' });
    assert.equal(r.json.logoUrl, 'https://blob.example/logo2.png');
    assert.equal(r.json.bannerUrl, 'https://blob.example/b1.jpg', 'не тронутое поле не меняется');
    r = await adm('PATCH', `/${s.id}`, { bannerUrl: null });
    assert.equal(r.json.bannerUrl, null);
  });

  test('порядок витрин меняется, приложение видит новый порядок', async () => {
    const a = await newShowcase({ title: 'A', published: true });
    const b = await newShowcase({ title: 'B', published: true });
    const c = await newShowcase({ title: 'C', published: true });
    assert.deepEqual((await pub('')).json.map((s: Row) => s.title), ['A', 'B', 'C']);
    assert.equal((await adm('PUT', '/order', { ids: [c.id, a.id, b.id] })).status, 200);
    assert.deepEqual((await pub('')).json.map((s: Row) => s.title), ['C', 'A', 'B']);
    assert.deepEqual((await adm('GET', '')).json.map((s: Row) => s.title), ['C', 'A', 'B']);
  });

  test('порядок: повторы и неизвестные id отклоняются (400), неполный список — 409, порядок не меняется', async () => {
    const a = await newShowcase({ title: 'A' });
    const b = await newShowcase({ title: 'B' });
    assert.equal((await adm('PUT', '/order', { ids: [a.id, a.id] })).status, 400);
    assert.equal((await adm('PUT', '/order', { ids: [a.id, 'nope'] })).status, 400);
    const stale = await adm('PUT', '/order', { ids: [b.id] });
    assert.equal(stale.status, 409);
    assert.equal(stale.json.code, 'STALE_ORDER');
    assert.deepEqual((await adm('GET', '')).json.map((s: Row) => s.title), ['A', 'B']);
  });
});

// ---------------------------------------------------------------------------
describe('публикация и скрытие', () => {
  test('скрытая витрина не видна приложению (список, страница, товары); после публикации видна', async () => {
    const p = seedProduct({ name: 'Кроссовки Air' });
    const s = await newShowcase({ title: 'Nike' });
    await adm('POST', `/${s.id}/products`, { productId: p.id });
    assert.deepEqual((await pub('')).json, []);
    assert.equal((await pub(`/${s.id}`)).status, 404);
    assert.equal((await pub(`/${s.id}/products`)).status, 404);

    await adm('PATCH', `/${s.id}`, { published: true });
    assert.equal((await pub('')).json.length, 1);
    assert.equal((await pub(`/${s.id}`)).status, 200);
    assert.deepEqual(names(await pub(`/${s.id}/products`)), ['Кроссовки Air']);

    await adm('PATCH', `/${s.id}`, { published: false });
    assert.deepEqual((await pub('')).json, []);
    assert.equal((await pub(`/${s.id}`)).status, 404);
    assert.equal(tables.showcaseProduct.length, 1, 'привязки сохранились при скрытии');
  });

  test('плитка «Магазин у дома» (type market) видна только новым приложениям (?v=2)', async () => {
    const m = await newShowcase({ title: 'Магазин у дома', type: 'market' });
    const b = await newShowcase({ title: 'Nike' });
    await adm('PATCH', `/${m.id}`, { published: true });
    await adm('PATCH', `/${b.id}`, { published: true });
    assert.deepEqual((await pub('')).json.map((x: any) => x.title), ['Nike']);
    const v2 = (await pub('?v=2')).json;
    assert.deepEqual(v2.map((x: any) => x.title), ['Магазин у дома', 'Nike']);
    assert.equal(v2[0].type, 'market');
  });

  test('плитка «Магазин одежды» (type clothes) видна только с ?v=3', async () => {
    const c = await newShowcase({ title: 'Магазин одежды', type: 'clothes' });
    const m = await newShowcase({ title: 'Магазин у дома', type: 'market' });
    await adm('PATCH', `/${c.id}`, { published: true });
    await adm('PATCH', `/${m.id}`, { published: true });
    assert.deepEqual((await pub('')).json.map((x: any) => x.title), []);
    assert.deepEqual((await pub('?v=2')).json.map((x: any) => x.title), ['Магазин у дома']);
    assert.deepEqual((await pub('?v=3')).json.map((x: any) => x.title).sort(), ['Магазин одежды', 'Магазин у дома']);
  });
});

// ---------------------------------------------------------------------------
describe('товары витрины', () => {
  test('добавление, поиск по названию и ID, удаление; товар остаётся в каталоге', async () => {
    const p1 = seedProduct({ name: 'Кроссовки Air Max' });
    const p2 = seedProduct({ name: 'Футболка' });
    const s = await newShowcase();
    assert.equal((await adm('POST', `/${s.id}/products`, { productId: p1.id })).status, 201);
    assert.equal((await adm('POST', `/${s.id}/products`, { productId: p2.id })).status, 201);

    const byName = await adm('GET', '/product-search?q=air');
    assert.deepEqual(byName.json.map((p: Row) => p.id), [p1.id]);
    const byId = await adm('GET', `/product-search?q=${p2.id}`);
    assert.deepEqual(byId.json.map((p: Row) => p.id), [p2.id]);

    const full = await adm('GET', `/${s.id}`);
    assert.deepEqual(full.json.products.map((p: Row) => p.id), [p1.id, p2.id]);

    assert.equal((await adm('DELETE', `/${s.id}/products/${p1.id}`)).status, 200);
    assert.deepEqual((await adm('GET', `/${s.id}`)).json.products.map((p: Row) => p.id), [p2.id]);
    assert.ok(tables.product.some((p) => p.id === p1.id), 'товар не удалён из каталога');
    assert.equal((await adm('DELETE', `/${s.id}/products/${p1.id}`)).status, 404, 'повторное удаление привязки');
  });

  test('дубли внутри витрины запрещены (409), в базе одна связь', async () => {
    const p = seedProduct();
    const s = await newShowcase();
    assert.equal((await adm('POST', `/${s.id}/products`, { productId: p.id })).status, 201);
    const dup = await adm('POST', `/${s.id}/products`, { productId: p.id });
    assert.equal(dup.status, 409);
    assert.equal(dup.json.code, 'DUPLICATE');
    assert.equal(tables.showcaseProduct.length, 1);
  });

  test('дубль, прошедший проверку (гонка запросов), останавливает уникальный индекс → 409', async () => {
    const p = seedProduct();
    const s = await newShowcase();
    const [x, y] = await Promise.all([
      adm('POST', `/${s.id}/products`, { productId: p.id }),
      adm('POST', `/${s.id}/products`, { productId: p.id }),
    ]);
    assert.deepEqual([x.status, y.status].sort(), [201, 409]);
    assert.equal(tables.showcaseProduct.length, 1);
  });

  test('несуществующий товар и несуществующая витрина → 404, ничего не создаётся', async () => {
    const s = await newShowcase();
    assert.equal((await adm('POST', `/${s.id}/products`, { productId: 'ghost' })).status, 404);
    const p = seedProduct();
    assert.equal((await adm('POST', '/ghost/products', { productId: p.id })).status, 404);
    assert.equal(tables.showcaseProduct.length, 0);
  });

  test('один товар в нескольких витринах без копий', async () => {
    const p = seedProduct({ name: 'Универсальный' });
    const nike = await newShowcase({ title: 'Nike', published: true });
    const adidas = await newShowcase({ title: 'Adidas', published: true });
    await adm('POST', `/${nike.id}/products`, { productId: p.id });
    await adm('POST', `/${adidas.id}/products`, { productId: p.id });
    assert.equal(tables.product.length, 1, 'копий товара нет');
    assert.equal(tables.showcaseProduct.length, 2);
    assert.deepEqual(names(await pub(`/${nike.id}/products`)), ['Универсальный']);
    assert.deepEqual(names(await pub(`/${adidas.id}/products`)), ['Универсальный']);
  });

  test('порядок товаров в витрине меняется и отражается в приложении', async () => {
    const [a, b, c] = ['A', 'B', 'C'].map((n) => seedProduct({ name: n }));
    const s = await newShowcase({ published: true });
    for (const p of [a, b, c]) await adm('POST', `/${s.id}/products`, { productId: p.id });
    assert.deepEqual(names(await pub(`/${s.id}/products`)), ['A', 'B', 'C']);
    assert.equal((await adm('PUT', `/${s.id}/products/order`, { productIds: [c.id, a.id, b.id] })).status, 200);
    assert.deepEqual(names(await pub(`/${s.id}/products`)), ['C', 'A', 'B']);
    assert.equal((await adm('PUT', `/${s.id}/products/order`, { productIds: [a.id, a.id] })).status, 400);
    assert.equal((await adm('PUT', `/${s.id}/products/order`, { productIds: [a.id, 'ghost'] })).status, 400);
    assert.deepEqual(names(await pub(`/${s.id}/products`)), ['C', 'A', 'B'], 'неверный запрос порядок не ломает');
  });
});

// ---------------------------------------------------------------------------
describe('выдача правильных товаров', () => {
  test('в витрине бренда только привязанные товары, совпадение названия ничего не значит', async () => {
    const nikeShoe = seedProduct({ name: 'Nike Air' });
    const nikeLookalike = seedProduct({ name: 'Nike Air (чужой)' }); // «Nike» в названии, но не привязан
    const adidasShoe = seedProduct({ name: 'Adidas Samba' });
    const nike = await newShowcase({ title: 'Nike', published: true });
    const adidas = await newShowcase({ title: 'Adidas', published: true });
    await adm('POST', `/${nike.id}/products`, { productId: nikeShoe.id });
    await adm('POST', `/${adidas.id}/products`, { productId: adidasShoe.id });

    assert.deepEqual(names(await pub(`/${nike.id}/products`)), ['Nike Air']);
    assert.deepEqual(names(await pub(`/${adidas.id}/products`)), ['Adidas Samba']);
    void nikeLookalike;
  });

  test('товар, скрытый в каталоге, архивный или без цены, покупателю не виден, но привязка не теряется', async () => {
    const ok = seedProduct({ name: 'Виден' });
    const hidden = seedProduct({ name: 'Скрыт', shopActive: false });
    const archived = seedProduct({ name: 'Архив', shopArchived: true });
    const noPrice = seedProduct({ name: 'БезЦены', shopPrice: null });
    const s = await newShowcase({ published: true });
    for (const p of [ok, hidden, archived, noPrice]) await adm('POST', `/${s.id}/products`, { productId: p.id });
    assert.deepEqual(names(await pub(`/${s.id}/products`)), ['Виден']);
    assert.equal(tables.showcaseProduct.length, 4);
    hidden.shopActive = true; // вернули в продажу
    assert.deepEqual(names(await pub(`/${s.id}/products`)), ['Виден', 'Скрыт']);
  });

  test('формат товара совпадает с общим каталогом (sku = артикул витрины, поля цены и картинок)', async () => {
    const p = seedProduct({ name: 'Формат', shopPrice: 4990, shopArticle: '1234567' });
    const s = await newShowcase({ published: true });
    await adm('POST', `/${s.id}/products`, { productId: p.id });
    const item = (await pub(`/${s.id}/products`)).json[0];
    assert.equal(item.sku, '1234567');
    assert.equal(item.price, 4990);
    assert.deepEqual(item.images, [`https://img.example/${p.id}.jpg`]);
    assert.equal('id' in item, false, 'внутренний id товара наружу не уходит (как и в /api/shop/products)');
  });

  test('поиск и сортировка внутри витрины', async () => {
    const a = seedProduct({ name: 'Бег', shopPrice: 300 });
    const b = seedProduct({ name: 'Ходьба', shopPrice: 100 });
    const c = seedProduct({ name: 'Бегемот', shopPrice: 200 });
    const s = await newShowcase({ published: true });
    for (const p of [a, b, c]) await adm('POST', `/${s.id}/products`, { productId: p.id });
    assert.deepEqual(names(await pub(`/${s.id}/products?q=${encodeURIComponent("бег")}`)), ['Бег', 'Бегемот']);
    assert.deepEqual(names(await pub(`/${s.id}/products?sort=price_asc`)), ['Ходьба', 'Бегемот', 'Бег']);
    assert.deepEqual(names(await pub(`/${s.id}/products?sort=price_desc`)), ['Бег', 'Бегемот', 'Ходьба']);
  });
});

// ---------------------------------------------------------------------------
describe('рекламные подборки', () => {
  test('создание, товары, порядок, скрытие и удаление; страница витрины показывает только опубликованные непустые подборки', async () => {
    const [a, b] = [seedProduct({ name: 'A' }), seedProduct({ name: 'B' })];
    const s = await newShowcase({ published: true });
    const col1 = (await adm('POST', `/${s.id}/collections`, { title: 'Новинки' })).json;
    const col2 = (await adm('POST', `/${s.id}/collections`, { title: 'Хиты продаж' })).json;
    const empty = (await adm('POST', `/${s.id}/collections`, { title: 'Пустая' })).json;
    for (const p of [a, b]) await adm('POST', `/${s.id}/collections/${col1.id}/items`, { productId: p.id });
    await adm('POST', `/${s.id}/collections/${col2.id}/items`, { productId: b.id });
    void empty;

    let page = (await pub(`/${s.id}`)).json;
    assert.deepEqual(page.collections.map((c: Row) => c.title), ['Новинки', 'Хиты продаж']);
    assert.deepEqual(page.collections[0].products.map((p: Row) => p.name), ['A', 'B']);

    // дубль в подборке
    assert.equal((await adm('POST', `/${s.id}/collections/${col1.id}/items`, { productId: a.id })).status, 409);
    // порядок подборок и товаров
    await adm('PUT', `/${s.id}/collections/order`, { ids: [col2.id, col1.id, empty.id] });
    await adm('PUT', `/${s.id}/collections/${col1.id}/items/order`, { productIds: [b.id, a.id] });
    page = (await pub(`/${s.id}`)).json;
    assert.deepEqual(page.collections.map((c: Row) => c.title), ['Хиты продаж', 'Новинки']);
    assert.deepEqual(page.collections[1].products.map((p: Row) => p.name), ['B', 'A']);

    // скрытая подборка не видна
    await adm('PATCH', `/${s.id}/collections/${col2.id}`, { published: false });
    assert.deepEqual((await pub(`/${s.id}`)).json.collections.map((c: Row) => c.title), ['Новинки']);

    // убрать товар из подборки — он остаётся и в каталоге, и в витрине
    await adm('POST', `/${s.id}/products`, { productId: a.id });
    assert.equal((await adm('DELETE', `/${s.id}/collections/${col1.id}/items/${a.id}`)).status, 200);
    assert.ok(tables.product.some((p) => p.id === a.id));
    assert.equal(tables.showcaseProduct.length, 1);

    // удалить подборку — товары остаются
    assert.equal((await adm('DELETE', `/${s.id}/collections/${col1.id}`)).status, 200);
    assert.equal(tables.product.length, 2);
    assert.equal(tables.showcaseCollectionItem.filter((i) => i.collectionId === col1.id).length, 0);
  });

  test('страница витрины грузит товары одним запросом, сколько бы ни было подборок; один товар в двух подборках', async () => {
    const [a, b, c] = ['A', 'B', 'C'].map((n) => seedProduct({ name: n }));
    const s = await newShowcase({ published: true });
    const cols: Row[] = [];
    for (const title of ['К1', 'К2', 'К3']) cols.push((await adm('POST', `/${s.id}/collections`, { title })).json);
    await adm('POST', `/${s.id}/collections/${cols[0].id}/items`, { productId: a.id });
    await adm('POST', `/${s.id}/collections/${cols[0].id}/items`, { productId: b.id });
    await adm('POST', `/${s.id}/collections/${cols[1].id}/items`, { productId: b.id });
    await adm('POST', `/${s.id}/collections/${cols[2].id}/items`, { productId: c.id });
    const orig = stub.product.findMany;
    let productQueries = 0;
    stub.product.findMany = async (...args: any[]) => { productQueries++; return orig(...args); };
    try {
      const page = (await pub(`/${s.id}`)).json;
      assert.deepEqual(page.collections.map((x: Row) => x.products.map((p: Row) => p.name)), [['A', 'B'], ['B'], ['C']]);
      assert.equal(productQueries, 1, 'запросов к товарам: ' + productQueries);
    } finally {
      stub.product.findMany = orig;
    }
  });

  test('подборку нельзя тронуть через чужую витрину', async () => {
    const s1 = await newShowcase({ title: 'S1' });
    const s2 = await newShowcase({ title: 'S2' });
    const col = (await adm('POST', `/${s1.id}/collections`, { title: 'К' })).json;
    assert.equal((await adm('PATCH', `/${s2.id}/collections/${col.id}`, { title: 'x' })).status, 404);
    assert.equal((await adm('DELETE', `/${s2.id}/collections/${col.id}`)).status, 404);
  });
});

// ---------------------------------------------------------------------------
describe('удаление витрины', () => {
  test('без подтверждения не удаляет; с подтверждением удаляет витрину, подборки и привязки, но НЕ товары', async () => {
    const p1 = seedProduct({ name: 'P1' });
    const p2 = seedProduct({ name: 'P2' });
    const nike = await newShowcase({ title: 'Nike', published: true });
    const adidas = await newShowcase({ title: 'Adidas', published: true });
    const col = (await adm('POST', `/${nike.id}/collections`, { title: 'Новинки' })).json;
    await adm('POST', `/${nike.id}/products`, { productId: p1.id });
    await adm('POST', `/${nike.id}/products`, { productId: p2.id });
    await adm('POST', `/${nike.id}/collections/${col.id}/items`, { productId: p1.id });
    await adm('POST', `/${adidas.id}/products`, { productId: p1.id });
    const productsBefore = JSON.stringify(tables.product);

    const noConfirm = await adm('DELETE', `/${nike.id}`);
    assert.equal(noConfirm.status, 400);
    assert.equal(noConfirm.json.code, 'CONFIRM_REQUIRED');
    assert.equal(tables.showcase.length, 2, 'без подтверждения ничего не удалено');

    assert.equal((await adm('DELETE', `/${nike.id}?confirm=1`)).status, 200);
    assert.equal(tables.showcase.length, 1);
    assert.equal(tables.showcaseCollection.length, 0);
    assert.equal(tables.showcaseCollectionItem.length, 0);
    assert.deepEqual(tables.showcaseProduct.map((l) => l.showcaseId), [adidas.id], 'связи другой витрины целы');
    assert.equal(JSON.stringify(tables.product), productsBefore, 'каталог товаров не изменился ни на байт');
    assert.deepEqual(names(await pub(`/${adidas.id}/products`)), ['P1']);
    assert.equal((await adm('DELETE', `/${nike.id}?confirm=1`)).status, 404);
  });
});

// ---------------------------------------------------------------------------
describe('доступ и публичный API', () => {
  const ADMIN_CALLS: Array<[string, string, unknown?]> = [
    ['GET', ''],
    ['POST', '', { type: 'brand', title: 'X' }],
    ['PUT', '/order', { ids: [] }],
    ['GET', '/product-search?q=a'],
    ['GET', '/s1'],
    ['PATCH', '/s1', { title: 'x' }],
    ['DELETE', '/s1?confirm=1'],
    ['POST', '/s1/products', { productId: 'p' }],
    ['PUT', '/s1/products/order', { productIds: [] }],
    ['DELETE', '/s1/products/p'],
    ['POST', '/s1/collections', { title: 'x' }],
    ['PUT', '/s1/collections/order', { ids: [] }],
    ['PATCH', '/s1/collections/c1', { title: 'x' }],
    ['DELETE', '/s1/collections/c1'],
    ['POST', '/s1/collections/c1/items', { productId: 'p' }],
    ['PUT', '/s1/collections/c1/items/order', { productIds: [] }],
    ['DELETE', '/s1/collections/c1/items/p'],
  ];

  test('все административные маршруты без входа → 401 и база не меняется', async () => {
    const p = seedProduct();
    const s = await newShowcase();
    await adm('POST', `/${s.id}/products`, { productId: p.id });
    const before = JSON.stringify(tables);
    for (const [m, path, body] of ADMIN_CALLS) {
      const r = await call(m, `/api/shop-admin/showcases${path}`, {}, body);
      assert.equal(r.status, 401, `${m} ${path}`);
      assert.equal(r.json?.code, 'ADMIN_AUTH_REQUIRED', `${m} ${path}`);
    }
    assert.equal(JSON.stringify(tables), before);
  });

  test('ключ приложения x-app-key НЕ даёт доступа к административным маршрутам', async () => {
    const before = JSON.stringify(tables);
    for (const [m, path, body] of ADMIN_CALLS) {
      const r = await call(m, `/api/shop-admin/showcases${path}`, KEY, body);
      assert.equal(r.status, 401, `${m} ${path}`);
    }
    assert.equal(JSON.stringify(tables), before);
  });

  test('неверный пароль и вариации адреса (регистр, двойной слэш, %-кодирование) тоже закрыты', async () => {
    const bad = { authorization: 'Basic ' + Buffer.from(`${ADMIN_USER}:wrong-password-123`).toString('base64') };
    for (const p of ['/api/shop-admin/showcases', '/API/SHOP-ADMIN/SHOWCASES', '/api//shop-admin/showcases', '/api/shop-admin/%73howcases', '/api/shop-admin/showcases/']) {
      assert.equal((await call('GET', p, bad)).status, 401, p);
      assert.equal((await call('GET', p, {})).status, 401, p);
    }
  });

  test('ADMIN_USER / ADMIN_PASSWORD не заданы → 503, открытого режима нет', async () => {
    const saved = process.env.ADMIN_PASSWORD;
    delete process.env.ADMIN_PASSWORD;
    try {
      const r = await call('GET', '/api/shop-admin/showcases', AUTH);
      assert.equal(r.status, 503);
      assert.equal(r.json.code, 'ADMIN_AUTH_NOT_CONFIGURED');
    } finally {
      process.env.ADMIN_PASSWORD = saved;
    }
  });

  test('изменяющий запрос с другого сайта блокируется (CSRF), даже с верным входом', async () => {
    const r = await call('POST', '/api/shop-admin/showcases', { ...AUTH, 'sec-fetch-site': 'cross-site' }, { type: 'brand', title: 'Evil' });
    assert.equal(r.status, 403);
    assert.equal(tables.showcase.length, 0);
  });

  test('публичный API требует x-app-key', async () => {
    const s = await newShowcase({ published: true });
    for (const p of ['', `/${s.id}`, `/${s.id}/products`]) {
      assert.equal((await call('GET', `/api/shop/showcases${p}`, {})).status, 401, p);
      assert.equal((await call('GET', `/api/shop/showcases${p}`, { 'x-app-key': 'wrong' })).status, 401, p);
    }
  });

  test('публичный API только читает: изменяющие методы не создают и не меняют данные', async () => {
    const s = await newShowcase({ published: true });
    const before = JSON.stringify(tables);
    for (const [m, p] of [['POST', ''], ['PATCH', `/${s.id}`], ['PUT', `/${s.id}`], ['DELETE', `/${s.id}`], ['POST', `/${s.id}/products`]] as const) {
      const r = await call(m, `/api/shop/showcases${p}`, KEY, {});
      assert.ok([404, 405].includes(r.status), `${m} ${p} → ${r.status}`);
    }
    assert.equal(JSON.stringify(tables), before);
  });

  test('публичный ответ не раскрывает административные данные', async () => {
    // в публичных данных товара (картинка, артикул) не должно быть внутреннего id — задаём их явно
    const p = seedProduct({ images: JSON.stringify(['https://img.example/pic.jpg']), shopArticle: '5550001', sku: 'sku-public' });
    const s = await newShowcase({ published: true, title: 'Nike', bannerText: 'Реклама' });
    await adm('POST', `/${s.id}/products`, { productId: p.id });
    await adm('POST', `/${s.id}/collections`, { title: 'К' });
    const list = (await pub('')).json[0];
    const detail = (await pub(`/${s.id}`)).json;
    const leak = ['published', 'sortOrder', 'createdAt', 'updatedAt', '_count', 'products'];
    for (const k of leak) {
      assert.equal(k in list, false, `список: ${k}`);
      if (k !== 'products') assert.equal(k in detail, false, `страница: ${k}`);
    }
    assert.deepEqual(Object.keys(list).sort(), ['bannerText', 'bannerTitle', 'bannerUrl', 'description', 'id', 'logoUrl', 'title', 'type']);
    assert.equal(list.title, 'Nike');
    // точное сравнение значений (подстрока 'id5' совпала бы с 'id51' у другой записи)
    const values: unknown[] = [];
    JSON.stringify(detail, (_k, v) => { values.push(v); return v; });
    assert.equal(values.includes(p.id), false, 'внутренний id товара не публикуется');
  });
});

// ---------------------------------------------------------------------------
describe('ошибки и валидация административного API', () => {
  test('устаревший (неполный) порядок товаров, подборок и товаров подборки → 409 без изменений', async () => {
    const [a, b] = [seedProduct({ name: 'A' }), seedProduct({ name: 'B' })];
    const s = await newShowcase();
    const c1 = (await adm('POST', `/${s.id}/collections`, { title: 'К1' })).json;
    const c2 = (await adm('POST', `/${s.id}/collections`, { title: 'К2' })).json;
    for (const p of [a, b]) {
      await adm('POST', `/${s.id}/products`, { productId: p.id });
      await adm('POST', `/${s.id}/collections/${c1.id}/items`, { productId: p.id });
    }
    const before = JSON.stringify(tables);
    for (const [path, body] of [
      [`/${s.id}/products/order`, { productIds: [a.id] }],
      [`/${s.id}/collections/order`, { ids: [c1.id] }],
      [`/${s.id}/collections/${c1.id}/items/order`, { productIds: [b.id] }],
    ] as const) {
      const r = await adm('PUT', path, body);
      assert.equal(r.status, 409, path);
      assert.equal(r.json.code, 'STALE_ORDER', path);
    }
    assert.equal(JSON.stringify(tables), before, 'порядок и данные не изменились');
    void c2;
  });

  test('порядок для несуществующей витрины / подборки → 404', async () => {
    const s = await newShowcase();
    assert.equal((await adm('PUT', '/ghost/products/order', { productIds: [] })).status, 404);
    assert.equal((await adm('PUT', '/ghost/collections/order', { ids: [] })).status, 404);
    assert.equal((await adm('PUT', `/${s.id}/collections/ghost/items/order`, { productIds: [] })).status, 404);
  });

  test('пустое изменение (PATCH без полей) → 400, данные не меняются', async () => {
    const s = await newShowcase();
    const col = (await adm('POST', `/${s.id}/collections`, { title: 'К' })).json;
    assert.equal((await adm('PATCH', `/${s.id}`, {})).status, 400);
    assert.equal((await adm('PATCH', `/${s.id}/collections/${col.id}`, {})).status, 400);
  });

  test('валидация: слишком длинные поля, неверные типы, тело не объект → 400', async () => {
    const bad: unknown[] = [
      { type: 'brand', title: 'x'.repeat(121) },
      { type: 'brand', title: 'X', description: 'x'.repeat(501) },
      { type: 'brand', title: 'X', bannerText: 'x'.repeat(1001) },
      { type: 'brand', title: 'X', bannerTitle: 'x'.repeat(121) },
      { type: 'brand', title: 123 },
      { type: 'brand', title: 'X', published: 'yes' },
      { type: 'brand', title: 'X', logoUrl: 'ftp://x/y.png' },
      { type: 'brand', title: 'X', logoUrl: 'https://' + 'a'.repeat(2000) + '.png' },
      [],
      'строка',
      null,
    ];
    for (const body of bad) assert.equal((await adm('POST', '', body)).status, 400, JSON.stringify(body)?.slice(0, 60));
    assert.equal(tables.showcase.length, 0);
    const s = await newShowcase();
    assert.equal((await adm('PATCH', `/${s.id}`, { sortOrder: -1 })).status, 400);
    assert.equal((await adm('PATCH', `/${s.id}`, { sortOrder: 1.5 })).status, 400);
    assert.equal((await adm('POST', `/${s.id}/collections`, { title: '  ' })).status, 400);
    assert.equal((await adm('POST', `/${s.id}/products`, {})).status, 400);
    assert.equal((await adm('POST', `/${s.id}/products`, { productId: 5 })).status, 400);
  });

  test('битый JSON в теле → 400 BAD_JSON без деталей парсера и без изменения данных', async () => {
    const raw = (path: string, body: string) =>
      new Promise<Res>((resolve, reject) => {
        const r = http.request({ host: '127.0.0.1', port, method: 'POST', path, headers: { ...AUTH, 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(body)) } }, (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => { const text = Buffer.concat(chunks).toString('utf8'); let json: any = null; try { json = JSON.parse(text); } catch { /* */ } resolve({ status: res.statusCode ?? 0, json, text }); });
        });
        r.on('error', reject);
        r.end(body);
      });
    for (const body of ['{"title": ', 'not json', '{"a":1,}']) {
      const r = await raw('/api/shop-admin/showcases', body);
      assert.equal(r.status, 400, body);
      assert.equal(r.json.code, 'BAD_JSON');
      assert.equal(r.text.includes('Unexpected'), false, 'детали парсера наружу не уходят');
    }
    assert.equal(tables.showcase.length, 0);
  });

  test('значения очищаются и обрезаются: пробелы в названии, пустая ссылка вместо картинки', async () => {
    const s = await newShowcase({ title: '  Nike  ', logoUrl: '', description: '   ' });
    assert.equal(s.title, 'Nike');
    assert.equal(s.logoUrl, null);
    assert.equal(s.description, null);
  });

  test('лимиты: не больше 500 товаров в витрине и подборке, не больше 30 подборок', async () => {
    const p = seedProduct();
    const s = await newShowcase();
    for (let i = 0; i < 500; i++) tables.showcaseProduct.push({ id: `l${i}`, showcaseId: s.id, productId: `x${i}`, sortOrder: i, createdAt: new Date(i) });
    const r = await adm('POST', `/${s.id}/products`, { productId: p.id });
    assert.equal(r.status, 400);
    assert.equal(r.json.code, 'LIMIT_REACHED');

    const col = (await adm('POST', `/${s.id}/collections`, { title: 'К' })).json;
    for (let i = 0; i < 500; i++) tables.showcaseCollectionItem.push({ id: `i${i}`, collectionId: col.id, productId: `y${i}`, sortOrder: i, createdAt: new Date(i) });
    assert.equal((await adm('POST', `/${s.id}/collections/${col.id}/items`, { productId: p.id })).json.code, 'LIMIT_REACHED');

    for (let i = 0; i < 29; i++) tables.showcaseCollection.push({ id: `c${i}`, showcaseId: s.id, title: `К${i}`, published: true, sortOrder: i, createdAt: new Date(i) });
    assert.equal((await adm('POST', `/${s.id}/collections`, { title: 'лишняя' })).json.code, 'LIMIT_REACHED');
  });

  test('несуществующие витрина / подборка / привязка → 404 (а не 500)', async () => {
    const s = await newShowcase();
    const col = (await adm('POST', `/${s.id}/collections`, { title: 'К' })).json;
    for (const [m, path, body] of [
      ['GET', '/ghost'],
      ['PATCH', '/ghost', { title: 'x' }],
      ['DELETE', '/ghost?confirm=1'],
      ['POST', '/ghost/collections', { title: 'x' }],
      ['DELETE', `/${s.id}/products/ghost`],
      ['POST', `/${s.id}/collections/ghost/items`, { productId: 'p' }],
      ['DELETE', `/${s.id}/collections/${col.id}/items/ghost`],
      ['DELETE', `/${s.id}/collections/ghost`],
    ] as Array<[string, string, unknown?]>) {
      assert.equal((await adm(m, path, body)).status, 404, `${m} ${path}`);
    }
  });

  test('запись удалили между проверкой и действием (P2025) → 404; уникальность (P2002) → 409', async () => {
    const s = await newShowcase();
    const orig = stub.showcase.delete;
    stub.showcase.delete = async () => { throw Object.assign(new Error('gone'), { code: 'P2025' }); };
    try {
      const r = await adm('DELETE', `/${s.id}?confirm=1`);
      assert.equal(r.status, 404);
      assert.equal(r.json.code, 'NOT_FOUND');
    } finally {
      stub.showcase.delete = orig;
    }
    const origUpdate = stub.showcase.update;
    stub.showcase.update = async () => { throw Object.assign(new Error('dup'), { code: 'P2002' }); };
    try {
      assert.equal((await adm('PATCH', `/${s.id}`, { title: 'Y' })).status, 409);
    } finally {
      stub.showcase.update = origUpdate;
    }
  });

  test('миграция витрин не применена (P2021): админка и приложение получают 503 с понятным кодом, без падения', async () => {
    const orig = stub.showcase.findMany;
    stub.showcase.findMany = async () => { throw Object.assign(new Error('The table `public.Showcase` does not exist'), { code: 'P2021' }); };
    try {
      const a = await adm('GET', '');
      assert.equal(a.status, 503);
      assert.equal(a.json.code, 'SHOWCASES_NOT_MIGRATED');
      const p = await pub('');
      assert.equal(p.status, 503);
      assert.equal(p.json.code, 'SHOWCASES_NOT_MIGRATED');
    } finally {
      stub.showcase.findMany = orig;
    }
    assert.equal((await pub('')).status, 200, 'после восстановления всё работает');
  });

  test('неожиданная ошибка БД → 500 с сообщением, не 200 и не зависание', async () => {
    const orig = stub.showcase.findMany;
    stub.showcase.findMany = async () => { throw new Error('connection lost'); };
    try {
      const r = await adm('GET', '');
      assert.equal(r.status, 500);
      assert.match(r.json.error, /Не удалось/);
      assert.equal((await pub('')).status, 500);
    } finally {
      stub.showcase.findMany = orig;
    }
  });

  test('поиск товаров: пустой запрос → [], очень длинный запрос не ломает сервер, товары без совпадений → []', async () => {
    seedProduct({ name: 'Кроссовки' });
    assert.deepEqual((await adm('GET', '/product-search?q=')).json, []);
    assert.deepEqual((await adm('GET', '/product-search')).json, []);
    assert.equal((await adm('GET', `/product-search?q=${'я'.repeat(5000).replace(/я/g, 'a')}`)).status, 200);
    assert.deepEqual((await adm('GET', '/product-search?q=zzzz')).json, []);
  });

  test('товар удалили из каталога: админка показывает пометку, приложение его пропускает, привязку можно убрать', async () => {
    const keep = seedProduct({ name: 'Остался' });
    const gone = seedProduct({ name: 'Удалённый' });
    const s = await newShowcase({ published: true });
    for (const p of [keep, gone]) await adm('POST', `/${s.id}/products`, { productId: p.id });
    tables.product.splice(tables.product.findIndex((p) => p.id === gone.id), 1);
    const admin = (await adm('GET', `/${s.id}`)).json;
    assert.equal(admin.products.find((p: Row) => p.id === gone.id).missing, true);
    assert.deepEqual(names(await pub(`/${s.id}/products`)), ['Остался']);
    assert.equal((await adm('DELETE', `/${s.id}/products/${gone.id}`)).status, 200);
  });

  test('список в админке: счётчики товаров и подборок, скрытые витрины тоже видны администратору', async () => {
    const p = seedProduct();
    const s = await newShowcase({ title: 'Скрытая' });
    await adm('POST', `/${s.id}/products`, { productId: p.id });
    await adm('POST', `/${s.id}/collections`, { title: 'К' });
    const list = (await adm('GET', '')).json;
    assert.equal(list.length, 1);
    assert.deepEqual(list[0]._count, { products: 1, collections: 1 });
    assert.equal(list[0].published, false);
    assert.deepEqual((await pub('')).json, [], 'а приложению скрытая витрина не видна');
  });

  test('удаление подборки не трогает привязки товаров к витрине, удаление привязки из витрины не трогает подборки', async () => {
    const p = seedProduct();
    const s = await newShowcase();
    const col = (await adm('POST', `/${s.id}/collections`, { title: 'К' })).json;
    await adm('POST', `/${s.id}/products`, { productId: p.id });
    await adm('POST', `/${s.id}/collections/${col.id}/items`, { productId: p.id });
    await adm('DELETE', `/${s.id}/products/${p.id}`);
    assert.equal(tables.showcaseCollectionItem.length, 1, 'товар в подборке остался');
    await adm('POST', `/${s.id}/products`, { productId: p.id });
    await adm('DELETE', `/${s.id}/collections/${col.id}`);
    assert.equal(tables.showcaseProduct.length, 1, 'товар в витрине остался');
    assert.equal(tables.product.length, 1);
  });
});

// ---------------------------------------------------------------------------
describe('контракт для Android и сквозной сценарий', () => {
  const keys = (o: Row) => Object.keys(o).sort();

  test('формат ответов совпадает с контрактом: поля списка, страницы витрины, подборки', async () => {
    const p = seedProduct({ name: 'Т' });
    const s = await newShowcase({ title: 'Nike', type: 'shop', description: 'D', logoUrl: 'https://b.example/l.png', bannerUrl: 'https://b.example/b.png', bannerTitle: 'BT', bannerText: 'BX', published: true });
    await adm('POST', `/${s.id}/products`, { productId: p.id });
    const col = (await adm('POST', `/${s.id}/collections`, { title: 'Новинки' })).json;
    await adm('POST', `/${s.id}/collections/${col.id}/items`, { productId: p.id });

    const list = (await pub('')).json;
    assert.deepEqual(list, [{ id: s.id, type: 'shop', title: 'Nike', description: 'D', logoUrl: 'https://b.example/l.png', bannerUrl: 'https://b.example/b.png', bannerTitle: 'BT', bannerText: 'BX' }]);

    const detail = (await pub(`/${s.id}`)).json;
    assert.deepEqual(keys(detail), ['bannerText', 'bannerTitle', 'bannerUrl', 'banners', 'beautyShelf', 'bigBannerItems', 'bigBanners', 'collections', 'description', 'id', 'logoUrl', 'products', 'smallBanners', 'tickerBg', 'tickerColor', 'tickerSize', 'tickerText', 'title', 'type', 'videoUrl', 'videos']);
    assert.deepEqual(keys(detail.collections[0]), ['id', 'products', 'title']);
    assert.equal(detail.collections[0].id, col.id);
    assert.equal(detail.collections[0].title, 'Новинки');
  });

  test('необязательные поля отдаются как null (а не пропадают и не "undefined")', async () => {
    const s = await newShowcase({ title: 'Минимум', published: true });
    const item = (await pub('')).json[0];
    for (const k of ['description', 'logoUrl', 'bannerUrl', 'bannerTitle', 'bannerText']) assert.equal(item[k], null, k);
    assert.equal(item.type, 'brand');
    const text = (await call('GET', '/api/shop/showcases', KEY)).text;
    assert.equal(text.includes('undefined'), false);
    void s;
  });

  test('товар в витрине ИДЕНТИЧЕН товару из общего каталога /api/shop/products (все поля и значения)', async () => {
    const p = seedProduct({ name: 'Общий', shopPrice: 2500, shopOldPrice: 3000, shopStock: 7, shopArticle: '7654321', description: 'Описание' });
    const s = await newShowcase({ published: true });
    await adm('POST', `/${s.id}/products`, { productId: p.id });
    const col = (await adm('POST', `/${s.id}/collections`, { title: 'К' })).json;
    await adm('POST', `/${s.id}/collections/${col.id}/items`, { productId: p.id });

    const catalog = (await call('GET', '/api/shop/products', KEY)).json as Row[];
    const fromCatalog = catalog.find((x) => x.sku === '7654321');
    assert.ok(fromCatalog, 'товар есть в общем каталоге');
    const fromShowcase = (await pub(`/${s.id}/products`)).json[0];
    const fromCollection = (await pub(`/${s.id}`)).json.collections[0].products[0];
    assert.deepEqual(fromShowcase, fromCatalog);
    assert.deepEqual(fromCollection, fromCatalog);
  });

  test('сквозной сценарий: создание → товары и подборки → порядок → публикация → публичный API → скрытие → удаление', async () => {
    const [a, b, c] = ['Кроссовки', 'Футболка', 'Шорты'].map((n) => seedProduct({ name: n }));
    // 1. создание (скрыта) и наполнение
    const s = await newShowcase({ title: 'Nike' });
    for (const p of [a, b, c]) assert.equal((await adm('POST', `/${s.id}/products`, { productId: p.id })).status, 201);
    const hits = (await adm('POST', `/${s.id}/collections`, { title: 'Хиты продаж' })).json;
    const news = (await adm('POST', `/${s.id}/collections`, { title: 'Новинки' })).json;
    await adm('POST', `/${s.id}/collections/${hits.id}/items`, { productId: a.id });
    await adm('POST', `/${s.id}/collections/${news.id}/items`, { productId: c.id });
    await adm('POST', `/${s.id}/collections/${news.id}/items`, { productId: b.id });
    // 2. приложение пока ничего не видит
    assert.deepEqual((await pub('')).json, []);
    // 3. порядок: подборки «Новинки», «Хиты»; товары витрины c, a, b; в «Новинки» b, c
    assert.equal((await adm('PUT', `/${s.id}/collections/order`, { ids: [news.id, hits.id] })).status, 200);
    assert.equal((await adm('PUT', `/${s.id}/products/order`, { productIds: [c.id, a.id, b.id] })).status, 200);
    assert.equal((await adm('PUT', `/${s.id}/collections/${news.id}/items/order`, { productIds: [b.id, c.id] })).status, 200);
    // 4. публикация и публичная выдача
    assert.equal((await adm('PATCH', `/${s.id}`, { published: true })).status, 200);
    assert.equal((await pub('')).json.length, 1);
    const page = (await pub(`/${s.id}`)).json;
    assert.deepEqual(page.collections.map((x: Row) => x.title), ['Новинки', 'Хиты продаж']);
    assert.deepEqual(page.collections[0].products.map((p: Row) => p.name), ['Футболка', 'Шорты']);
    assert.deepEqual(names(await pub(`/${s.id}/products`)), ['Шорты', 'Кроссовки', 'Футболка']);
    // 5. скрытие → исчезает; публикация снова → появляется с тем же содержимым
    await adm('PATCH', `/${s.id}`, { published: false });
    assert.equal((await pub(`/${s.id}`)).status, 404);
    await adm('PATCH', `/${s.id}`, { published: true });
    assert.deepEqual(names(await pub(`/${s.id}/products`)), ['Шорты', 'Кроссовки', 'Футболка']);
    // 6. удаление: витрина исчезает, товары каталога целы
    assert.equal((await adm('DELETE', `/${s.id}?confirm=1`)).status, 200);
    assert.equal((await pub(`/${s.id}`)).status, 404);
    assert.deepEqual((await pub('')).json, []);
    assert.equal(tables.product.length, 3);
  });
});

// ---------------------------------------------------------------------------
describe('пустые данные и граничные случаи публичного API', () => {
  test('опубликованная витрина без товаров и подборок: 200, пустые списки', async () => {
    const s = await newShowcase({ published: true });
    const page = await pub(`/${s.id}`);
    assert.equal(page.status, 200);
    assert.deepEqual(page.json.collections, []);
    const prods = await pub(`/${s.id}/products`);
    assert.equal(prods.status, 200);
    assert.deepEqual(prods.json, []);
  });

  test('все товары витрины скрыты в каталоге: страница витрины открывается, подборки без видимых товаров не показываются', async () => {
    const hidden = seedProduct({ name: 'Скрыт', shopActive: false });
    const s = await newShowcase({ published: true });
    await adm('POST', `/${s.id}/products`, { productId: hidden.id });
    const col = (await adm('POST', `/${s.id}/collections`, { title: 'К' })).json;
    await adm('POST', `/${s.id}/collections/${col.id}/items`, { productId: hidden.id });
    assert.deepEqual((await pub(`/${s.id}`)).json.collections, []);
    assert.deepEqual((await pub(`/${s.id}/products`)).json, []);
  });

  test('неизвестная и «странная» идентификация витрины → 404 JSON, не 500', async () => {
    for (const id of ['ghost', '%00', 'x'.repeat(300), '%E0%A4%A']) {
      for (const suffix of ['', '/products']) {
        const r = await call('GET', `/api/shop/showcases/${id}${suffix}`, KEY);
        assert.ok([400, 401, 404].includes(r.status), `${id}${suffix} → ${r.status}`);
        assert.notEqual(r.status, 500, `${id}${suffix}`);
      }
    }
  });

  test('сортировка и поиск по пустой/неизвестной опции безопасны: неизвестный sort = порядок администратора', async () => {
    const [a, b] = [seedProduct({ name: 'B', shopPrice: 1 }), seedProduct({ name: 'A', shopPrice: 2 })];
    const s = await newShowcase({ published: true });
    for (const p of [a, b]) await adm('POST', `/${s.id}/products`, { productId: p.id });
    assert.deepEqual(names(await pub(`/${s.id}/products?sort=hack`)), ['B', 'A']);
    assert.deepEqual(names(await pub(`/${s.id}/products?q=`)), ['B', 'A']);
    assert.deepEqual(names(await pub(`/${s.id}/products?q=%25`)), []);
    assert.deepEqual(names(await pub(`/${s.id}/products?sort=name`)), ['A', 'B']);
  });

  test('публикация подборки без публикации витрины ничего не раскрывает', async () => {
    const p = seedProduct();
    const s = await newShowcase();
    const col = (await adm('POST', `/${s.id}/collections`, { title: 'К', published: true })).json;
    await adm('POST', `/${s.id}/collections/${col.id}/items`, { productId: p.id });
    assert.equal((await pub(`/${s.id}`)).status, 404);
    assert.equal((await pub(`/${s.id}/products`)).status, 404);
    assert.deepEqual((await pub('')).json, []);
  });
});

// ---------------------------------------------------------------------------
describe('несколько баннеров и видео витрины', () => {
  const B1 = 'https://cdn.example/b1.png';
  const B2 = 'https://cdn.example/b2.png';
  const B3 = 'https://cdn.example/b3.png';
  const VIDEO = 'https://video.example/watch?v=1';

  test('создание и чтение: баннеры (с порядком) и видео сохраняются и отдаются в GET /showcases/:id', async () => {
    const s = await newShowcase({ title: 'Nike', published: true, banners: [B2, B1, B3], videoUrl: VIDEO });
    assert.deepEqual(s.banners, [B2, B1, B3]);
    assert.equal(s.videoUrl, VIDEO);
    const page = (await pub(`/${s.id}`)).json;
    assert.deepEqual(page.banners, [B2, B1, B3]);
    assert.equal(page.videoUrl, VIDEO);
    // админка читает то же самое
    const adminRow = (await adm('GET', `/${s.id}`)).json;
    assert.deepEqual(adminRow.banners, [B2, B1, B3]);
    assert.equal(adminRow.videoUrl, VIDEO);
  });

  test('старая витрина без новых полей: banners = [], videoUrl = null (поле не пропадает)', async () => {
    const s = await newShowcase({ published: true });
    const page = (await pub(`/${s.id}`)).json;
    assert.deepEqual(page.banners, []);
    assert.equal(page.videoUrl, null);
    // даже если в строке из базы значений нет вовсе
    const row = tables.showcase.find((r: Row) => r.id === s.id)!;
    delete row.banners; delete row.videoUrl;
    const again = (await pub(`/${s.id}`)).json;
    assert.deepEqual(again.banners, []);
    assert.equal(again.videoUrl, null);
  });

  test('список витрин (иконки) формат не меняет: banners и videoUrl там не отдаются', async () => {
    await newShowcase({ published: true, banners: [B1], videoUrl: VIDEO });
    const item = (await pub('')).json[0];
    assert.equal('banners' in item, false);
    assert.equal('videoUrl' in item, false);
  });

  test('редактирование: порядок баннеров меняется, повторы убираются, [] очищает, видео очищается пустой строкой', async () => {
    const s = await newShowcase({ banners: [B1, B2], videoUrl: VIDEO });
    let r = await adm('PATCH', `/${s.id}`, { banners: [B3, B1, B3, B2] });
    assert.equal(r.status, 200);
    assert.deepEqual(r.json.banners, [B3, B1, B2]);
    // PATCH других полей баннеры не трогает
    r = await adm('PATCH', `/${s.id}`, { title: 'Новое имя' });
    assert.deepEqual(r.json.banners, [B3, B1, B2]);
    assert.equal(r.json.videoUrl, VIDEO);
    r = await adm('PATCH', `/${s.id}`, { videoUrl: '' });
    assert.equal(r.json.videoUrl, null);
    r = await adm('PATCH', `/${s.id}`, { banners: [] });
    assert.deepEqual(r.json.banners, []);
  });

  test('проверка данных: не-http ссылки, пустой элемент, больше 10 баннеров, слишком длинное — 400, база не меняется', async () => {
    const s = await newShowcase({ banners: [B1] });
    const bad = [
      { banners: ['javascript:alert(1)'] },
      { banners: ['ftp://x/y.png'] },
      { banners: [''] },
      { banners: 'https://cdn.example/b1.png' },
      { banners: Array.from({ length: 11 }, (_, i) => `https://cdn.example/${i}.png`) },
      { banners: ['https://x/' + 'a'.repeat(2100)] },
      { videoUrl: 'javascript:alert(1)' },
      { videoUrl: 'не ссылка' },
      { videoUrl: 'https://v/' + 'a'.repeat(2100) },
    ];
    for (const body of bad) {
      const r = await adm('PATCH', `/${s.id}`, body);
      assert.equal(r.status, 400, JSON.stringify(body).slice(0, 80));
    }
    const create = await adm('POST', '', { type: 'brand', title: 'X', banners: ['bad'] });
    assert.equal(create.status, 400);
    const row = tables.showcase.find((r: Row) => r.id === s.id)!;
    assert.deepEqual(row.banners, [B1]);
    // ровно 10 — допустимо
    const ok = await adm('PATCH', `/${s.id}`, { banners: Array.from({ length: 10 }, (_, i) => `https://cdn.example/${i}.png`) });
    assert.equal(ok.status, 200);
  });

  test('новые поля доступны только администратору: без входа 401 и ничего не меняется', async () => {
    const s = await newShowcase({ banners: [B1] });
    const r = await call('PATCH', `/api/shop-admin/showcases/${s.id}`, {}, { banners: [B2], videoUrl: VIDEO });
    assert.equal(r.status, 401);
    assert.deepEqual(tables.showcase.find((x: Row) => x.id === s.id)!.banners, [B1]);
  });
});

describe('товары витрины: массовое добавление, products[] в публичном GET', () => {
  test('массово: строки и запятые, порядок как в списке, повторы в списке игнорируются', async () => {
    const sc = await newShowcase();
    const a = seedProduct({ id: 'pa', shopArticle: '1000001' });
    const b = seedProduct({ id: 'pb', shopArticle: '1000002' });
    const c = seedProduct({ id: 'pc', shopArticle: '1000003' });
    const r = await adm('POST', `/${sc.id}/products/bulk`, { codes: ' 1000003 \n1000001, 1000002;1000003\r\n' });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.json.added.map((x: Row) => x.code), ['1000003', '1000001', '1000002']);
    assert.deepEqual([r.json.alreadyIn, r.json.notFound, r.json.ambiguous, r.json.overLimit], [[], [], [], []]);
    const detail = await adm('GET', `/${sc.id}`);
    assert.deepEqual(detail.json.products.map((p: Row) => p.id), [c.id, a.id, b.id]);
  });

  test('массово: ищет по sku, артикулу витрины, id и артикулу площадки; массив тоже принимается', async () => {
    const sc = await newShowcase();
    seedProduct({ id: 'p1', sku: 'my-sku-1', shopArticle: '2000001' });
    seedProduct({ id: 'p2', shopArticle: '2000002', ozonOfferId: 'OZ-77' });
    seedProduct({ id: 'p3', shopArticle: '2000003' });
    const r = await adm('POST', `/${sc.id}/products/bulk`, { codes: ['my-sku-1', 'OZ-77', 'p3'] });
    assert.equal(r.json.added.length, 3);
  });

  test('массово: повторная загрузка → «уже были», неизвестные → notFound, остальное добавляется', async () => {
    const sc = await newShowcase();
    seedProduct({ id: 'pa', shopArticle: '3000001' });
    seedProduct({ id: 'pb', shopArticle: '3000002' });
    await adm('POST', `/${sc.id}/products/bulk`, { codes: '3000001' });
    const r = await adm('POST', `/${sc.id}/products/bulk`, { codes: '3000001\n9999999\n3000002' });
    assert.equal(r.status, 200);
    assert.deepEqual(r.json.alreadyIn, ['3000001']);
    assert.deepEqual(r.json.notFound, ['9999999']);
    assert.deepEqual(r.json.added.map((x: Row) => x.code), ['3000002']);
    assert.equal(tables.showcaseProduct.length, 2, 'дублей в базе нет');
  });

  test('массово: код, подходящий двум разным товарам, не угадывается — ambiguous', async () => {
    const sc = await newShowcase();
    seedProduct({ id: 'x1', sku: 'DUP', shopArticle: '4000001' });
    seedProduct({ id: 'x2', shopArticle: 'DUP' });
    const r = await adm('POST', `/${sc.id}/products/bulk`, { codes: 'DUP' });
    assert.deepEqual(r.json.ambiguous, ['DUP']);
    assert.equal(tables.showcaseProduct.length, 0);
  });

  test('массово: лимит витрины соблюдается — лишние попадают в overLimit', async () => {
    const sc = await newShowcase();
    for (let i = 0; i < 500; i++) tables.showcaseProduct.push({ id: `L${i}`, showcaseId: sc.id, productId: `fill${i}`, sortOrder: i + 1, createdAt: new Date(i) });
    seedProduct({ id: 'extra', shopArticle: '5000001' });
    const r = await adm('POST', `/${sc.id}/products/bulk`, { codes: '5000001' });
    assert.deepEqual(r.json.overLimit, ['5000001']);
    assert.equal(tables.showcaseProduct.length, 500);
  });

  test('массово: пустой список, слишком большой список, нет витрины, нет входа', async () => {
    const sc = await newShowcase();
    assert.equal((await adm('POST', `/${sc.id}/products/bulk`, { codes: ' \n , ' })).status, 400);
    assert.equal((await adm('POST', `/${sc.id}/products/bulk`, { codes: Array.from({ length: 501 }, (_, i) => `c${i}`) })).status, 400);
    assert.equal((await adm('POST', '/nope/products/bulk', { codes: 'a' })).status, 404);
    assert.equal((await call('POST', `/api/shop-admin/showcases/${sc.id}/products/bulk`, KEY, { codes: 'a' })).status, 401);
  });

  test('один товар в нескольких витринах; убрать из одной — в другой и в каталоге остаётся', async () => {
    const s1 = await newShowcase({ title: 'Первая' });
    const s2 = await newShowcase({ title: 'Вторая' });
    const p = seedProduct({ id: 'shared', shopArticle: '6000001' });
    await adm('POST', `/${s1.id}/products/bulk`, { codes: '6000001' });
    await adm('POST', `/${s2.id}/products/bulk`, { codes: '6000001' });
    assert.equal((await adm('DELETE', `/${s1.id}/products/${p.id}`)).status, 200);
    assert.equal((await adm('GET', `/${s1.id}`)).json.products.length, 0);
    assert.equal((await adm('GET', `/${s2.id}`)).json.products.length, 1);
    assert.ok(tables.product.some((x) => x.id === p.id), 'товар каталога не удалён');
  });

  test('поиск: по названию, sku, артикулу витрины и артикулу площадки', async () => {
    seedProduct({ id: 'q1', name: 'Кроссовки Nike', sku: 'sku-nike-1', shopArticle: '7000001' });
    seedProduct({ id: 'q2', name: 'Чайник', shopArticle: '7000002', kaspiSku: 'KASPI-XYZ' });
    const find = async (q: string) => (await adm('GET', `/product-search?q=${encodeURIComponent(q)}`)).json.map((x: Row) => x.id);
    assert.deepEqual(await find('nike'), ['q1']);
    assert.deepEqual(await find('sku-nike'), ['q1']);
    assert.deepEqual(await find('7000002'), ['q2']);
    assert.deepEqual(await find('kaspi-xyz'), ['q2']);
  });

  test('публичный GET витрины: products[] — товары этой витрины в порядке админки с картинкой, названием, ценой, oldPrice, shopArticle', async () => {
    const sc = await newShowcase({ published: true });
    const other = await newShowcase({ title: 'Чужая', published: true });
    seedProduct({ id: 'a', name: 'Альфа', shopPrice: 900, shopOldPrice: 1200, shopArticle: '8000001' });
    seedProduct({ id: 'b', name: 'Бета', shopArticle: '8000002' });
    seedProduct({ id: 'f', name: 'Чужой товар', shopArticle: '8000003' });
    await adm('POST', `/${sc.id}/products/bulk`, { codes: '8000002\n8000001' });
    await adm('POST', `/${other.id}/products/bulk`, { codes: '8000003' });
    const r = await pub(`/${sc.id}`);
    assert.equal(r.status, 200);
    assert.deepEqual(r.json.products.map((p: Row) => p.name), ['Бета', 'Альфа']);
    const first = r.json.products[1];
    assert.equal(first.price, 900);
    assert.equal(first.oldPrice, 1200);
    assert.equal(first.shopArticle, '8000001');
    assert.equal(first.image, 'https://img.example/a.jpg');
    assert.ok(!r.json.products.some((p: Row) => p.name === 'Чужой товар'));
  });

  test('публичный GET витрины: нет товаров → products: [] (не ошибка); скрытые товары не отдаются; существующие поля на месте', async () => {
    const sc = await newShowcase({ published: true });
    let r = await pub(`/${sc.id}`);
    assert.equal(r.status, 200);
    assert.deepEqual(r.json.products, []);
    assert.deepEqual(r.json.collections, []);
    assert.ok('banners' in r.json && 'videoUrl' in r.json && 'title' in r.json);
    seedProduct({ id: 'h', shopActive: false, shopArticle: '9000001' });
    const vis = seedProduct({ id: 'v', shopArticle: '9000002' });
    await adm('POST', `/${sc.id}/products/bulk`, { codes: '9000001\n9000002' });
    r = await pub(`/${sc.id}`);
    assert.deepEqual(r.json.products.map((p: Row) => p.shopArticle), ['9000002']);
    // отдельный список /:id/products по-прежнему работает
    assert.deepEqual(names(await pub(`/${sc.id}/products`)), [vis.name]);
  });
});

describe('товары «только для витрины» (showcaseOnly): изоляция от общего каталога', () => {
  const catalog = () => call('GET', '/api/shop/products', KEY);
  const createOnly = async (showcaseId: string, over: Row = {}) => {
    const body = { sku: `MM-${++seq}`, name: 'Только витрина', costPrice: 0, shopPrice: 700, shopOldPrice: 900, category: 'Обувь', type: 'Кроссовки', shopActive: true, shopArchived: false, showcaseOnly: true, ...over };
    const r = await call('POST', '/api/products', AUTH, body);
    assert.equal(r.status, 201, r.text);
    const link = await adm('POST', `/${showcaseId}/products`, { productId: r.json.id });
    assert.equal(link.status, 201, link.text);
    return r.json;
  };

  test('созданный из витрины товар виден в этой витрине и НЕ виден в общем каталоге', async () => {
    const sc = await newShowcase({ published: true });
    const regular = seedProduct({ name: 'Обычный' });
    const only = await createOnly(sc.id);
    assert.equal(only.showcaseOnly, true);
    assert.deepEqual(names(await catalog()), [regular.name], 'общий каталог');
    assert.ok((await pub(`/${sc.id}`)).json.products.some((p: Row) => p.name === 'Только витрина'), 'страница витрины');
    assert.deepEqual(names(await pub(`/${sc.id}/products`)), ['Только витрина'], 'список товаров витрины');
  });

  test('не появляется в других витринах, пока его туда не добавят; после добавления видим в обеих', async () => {
    const s1 = await newShowcase({ title: 'Первая', published: true });
    const s2 = await newShowcase({ title: 'Вторая', published: true });
    const only = await createOnly(s1.id);
    assert.deepEqual(names(await pub(`/${s2.id}/products`)), []);
    assert.equal((await adm('POST', `/${s2.id}/products`, { productId: only.id })).status, 201);
    assert.deepEqual(names(await pub(`/${s2.id}/products`)), ['Только витрина']);
    assert.deepEqual(names(await pub(`/${s1.id}/products`)), ['Только витрина']);
    // и через массовое добавление по артикулу тоже можно привязать существующий
    const s3 = await newShowcase({ title: 'Третья', published: true });
    const r = await adm('POST', `/${s3.id}/products/bulk`, { codes: only.sku });
    assert.equal(r.json.added.length, 1);
  });

  test('карточка /products/:sku открывается, только пока товар привязан к опубликованной витрине', async () => {
    const sc = await newShowcase({ published: true });
    const only = await createOnly(sc.id);
    const card = () => call('GET', `/api/shop/products/${only.sku}`, KEY);
    assert.equal((await card()).status, 200);
    await adm('PATCH', `/${sc.id}`, { published: false });
    assert.equal((await card()).status, 404, 'витрина скрыта');
    await adm('PATCH', `/${sc.id}`, { published: true });
    await adm('DELETE', `/${sc.id}/products/${only.id}`);
    assert.equal((await card()).status, 404, 'привязки нет');
    assert.ok(tables.product.some((x) => x.id === only.id), 'сам товар в базе остался');
  });

  test('скрытый (не в продаже) товар витрины покупателю не отдаётся и в витрине', async () => {
    const sc = await newShowcase({ published: true });
    await createOnly(sc.id, { shopActive: false });
    assert.deepEqual((await pub(`/${sc.id}`)).json.products, []);
  });

  test('обычные товары по-прежнему в каталоге; по умолчанию showcaseOnly=false', async () => {
    const r = await call('POST', '/api/products', AUTH, { sku: 'plain-1', name: 'Обычный', costPrice: 1 });
    assert.equal(r.status, 201, r.text);
    assert.ok(!r.json.showcaseOnly);
    const regular = seedProduct({ name: 'Каталожный' });
    assert.deepEqual(names(await catalog()), [regular.name]);
  });
});

// ---------------------------------------------------------------------------
describe('большая карусель bigBanners и маленькая smallBanners', () => {
  const B = (n: number) => `https://cdn.example/big${n}.png`;
  const OLD = 'https://cdn.example/old.png';

  test('bigBanners сохраняются в порядке админки (без повторов) и отдаются приложению; smallBanners = banners', async () => {
    const s = await newShowcase({ title: 'Nike', published: true, bigBanners: [B(2), B(1), B(2), B(3)], banners: [B(9)] });
    const page = (await pub(`/${s.id}`)).json;
    assert.deepEqual(page.bigBanners, [B(2), B(1), B(3)]);
    assert.deepEqual(page.smallBanners, [B(9)]);
    assert.deepEqual(page.banners, [B(9)]); // прежнее поле не пропало
    assert.deepEqual((await adm('GET', `/${s.id}`)).json.bigBanners, [B(2), B(1), B(3)]);
  });

  test('витрина только с bannerUrl продолжает работать: bigBanners = [bannerUrl]', async () => {
    const s = await newShowcase({ published: true, bannerUrl: OLD });
    const page = (await pub(`/${s.id}`)).json;
    assert.deepEqual(page.bigBanners, [OLD]);
    assert.equal(page.bannerUrl, OLD);
    assert.deepEqual(page.smallBanners, []);
    // строка из базы вовсе без нового поля (до миграции у старых записей)
    const row = tables.showcase.find((r: Row) => r.id === s.id)!;
    delete row.bigBanners;
    assert.deepEqual((await pub(`/${s.id}`)).json.bigBanners, [OLD]);
  });

  test('если bigBanners заполнен — bannerUrl не подмешивается; нет ни того ни другого — []', async () => {
    const a = await newShowcase({ published: true, bannerUrl: OLD, bigBanners: [B(1)] });
    assert.deepEqual((await pub(`/${a.id}`)).json.bigBanners, [B(1)]);
    const b = await newShowcase({ published: true });
    assert.deepEqual((await pub(`/${b.id}`)).json.bigBanners, []);
  });

  test('PATCH: заменить, переупорядочить, очистить; остальные поля не трогаются', async () => {
    const s = await newShowcase({ published: true, bigBanners: [B(1), B(2)], banners: [B(9)], bannerUrl: OLD });
    let r = await adm('PATCH', `/${s.id}`, { bigBanners: [B(2), B(1), B(3)] });
    assert.equal(r.status, 200);
    assert.deepEqual(r.json.bigBanners, [B(2), B(1), B(3)]);
    assert.deepEqual(r.json.banners, [B(9)]);
    assert.equal(r.json.bannerUrl, OLD);
    r = await adm('PATCH', `/${s.id}`, { title: 'Новое имя' });
    assert.deepEqual(r.json.bigBanners, [B(2), B(1), B(3)]);
    r = await adm('PATCH', `/${s.id}`, { bigBanners: [] });
    assert.deepEqual(r.json.bigBanners, []);
    assert.deepEqual((await pub(`/${s.id}`)).json.bigBanners, [OLD]); // снова запасной bannerUrl
  });

  test('валидация: не больше 10 и только http(s)', async () => {
    const s = await newShowcase({ published: true });
    const eleven = Array.from({ length: 11 }, (_, i) => B(i));
    assert.equal((await adm('PATCH', `/${s.id}`, { bigBanners: eleven })).status, 400);
    assert.equal((await adm('PATCH', `/${s.id}`, { bigBanners: ['javascript:alert(1)'] })).status, 400);
    assert.equal((await adm('PATCH', `/${s.id}`, { bigBanners: eleven.slice(0, 10) })).status, 200);
  });

  test('список витрин (иконки) формат не меняет', async () => {
    await newShowcase({ published: true, bigBanners: [B(1)] });
    const item = (await pub('')).json[0];
    assert.equal('bigBanners' in item, false);
    assert.equal('smallBanners' in item, false);
  });
});

// ---------------------------------------------------------------------------
describe('videos витрины (до 20)', () => {
  const V = (n: number) => `https://blob.example.com/shop/video/${n}.mp4`;

  test('нет видео → videos: [] (в том числе у старой витрины без поля); список витрин формат не меняет', async () => {
    const s = await newShowcase({ published: true });
    assert.deepEqual((await pub(`/${s.id}`)).json.videos, []);
    delete tables.showcase.find((r: Row) => r.id === s.id)!.videos;
    assert.deepEqual((await pub(`/${s.id}`)).json.videos, []);
    assert.equal('videos' in (await pub('')).json[0], false);
  });

  test('создание и PATCH: порядок сохраняется, API отдаёт videos, админка читает то же', async () => {
    const s = await newShowcase({ published: true, videos: [V(2), V(1)] });
    assert.deepEqual((await pub(`/${s.id}`)).json.videos, [V(2), V(1)]);
    let r = await adm('PATCH', `/${s.id}`, { videos: [V(1), V(2), V(3)] });
    assert.deepEqual(r.json.videos, [V(1), V(2), V(3)]);
    assert.deepEqual((await adm('GET', `/${s.id}`)).json.videos, [V(1), V(2), V(3)]);
    r = await adm('PATCH', `/${s.id}`, { title: 'Другое' });
    assert.deepEqual(r.json.videos, [V(1), V(2), V(3)]); // без videos в запросе не стирается
    r = await adm('PATCH', `/${s.id}`, { videos: [] });
    assert.deepEqual(r.json.videos, []);
    assert.deepEqual((await pub(`/${s.id}`)).json.videos, []);
  });

  test('валидация: больше 20, не http(s), повтор → 400', async () => {
    const s = await newShowcase({ published: true, videos: [V(1)] });
    for (const videos of [Array.from({ length: 21 }, (_, i) => V(i)), ['javascript:alert(1)'], [V(1), V(1)]]) {
      assert.equal((await adm('PATCH', `/${s.id}`, { videos })).status, 400, JSON.stringify(videos));
    }
    assert.deepEqual((await adm('GET', `/${s.id}`)).json.videos, [V(1)]);
  });

  test('ровно 20 видео сохраняются и отдаются в том же порядке; старые данные (1–3 видео) читаются как раньше', async () => {
    const twenty = Array.from({ length: 20 }, (_, i) => V(i + 1));
    const s = await newShowcase({ published: true, videos: twenty });
    assert.deepEqual((await pub(`/${s.id}`)).json.videos, twenty);
    assert.deepEqual((await adm('GET', `/${s.id}`)).json.videos, twenty);
    const old = await newShowcase({ published: true });
    tables.showcase.find((r: Row) => r.id === old.id)!.videos = [V(1), V(2), V(3)];
    assert.deepEqual((await pub(`/${old.id}`)).json.videos, [V(1), V(2), V(3)]);
  });

  test('товары витрины тоже отдают videos', async () => {
    const V1 = 'https://blob.example.com/shop/video/p1.mp4';
    const withVideo = seedProduct({ name: 'С видео', videos: [V1] });
    const without = seedProduct({ name: 'Без видео' });
    const s = await newShowcase({ published: true });
    await adm('POST', `/${s.id}/products`, { productId: withVideo.id });
    await adm('POST', `/${s.id}/products`, { productId: without.id });
    const page = (await pub(`/${s.id}`)).json;
    assert.deepEqual(page.products.map((x: Row) => x.videos), [[V1], []]);
    assert.deepEqual((await pub(`/${s.id}/products`)).json.map((x: Row) => x.videos), [[V1], []]);
  });
});

// ---------------------------------------------------------------------------
describe('текст и цвет баннеров большой карусели', () => {
  const U = (n: number) => `https://cdn.example/big${n}.png`;
  const OLD = 'https://cdn.example/old.png';

  test('bigBannerItems сохраняются и отдаются приложению; bigBanners остаётся массивом URL', async () => {
    const s = await newShowcase({
      published: true,
      bigBannerItems: [{ url: U(1), text: 'Скидка 40%', textColor: 'white' }, { url: U(2), text: 'Новинка', textColor: 'black' }, { url: U(3) }],
    });
    const page = (await pub(`/${s.id}`)).json;
    assert.deepEqual(page.bigBanners, [U(1), U(2), U(3)]);
    assert.deepEqual(page.bigBannerItems, [
      { url: U(1), text: 'Скидка 40%', sizes: [20], textColor: 'white' },
      { url: U(2), text: 'Новинка', sizes: [20], textColor: 'black' },
      { url: U(3), text: null, sizes: [], textColor: 'white' },
    ]);
    const adminRow = (await adm('GET', `/${s.id}`)).json;
    assert.deepEqual(adminRow.bigBannerTexts, ['Скидка 40%', 'Новинка', '']);
    assert.deepEqual(adminRow.bigBannerTextColors, ['white', 'black', 'white']);
  });

  test('старые данные: только URL (без текстов в БД) → text null, цвет white; нет баннеров — запасной bannerUrl', async () => {
    const s = await newShowcase({ published: true, bigBanners: [U(1), U(2)] });
    const row = tables.showcase.find((r: Row) => r.id === s.id)!;
    delete row.bigBannerTexts; delete row.bigBannerTextColors;
    assert.deepEqual((await pub(`/${s.id}`)).json.bigBannerItems, [
      { url: U(1), text: null, sizes: [], textColor: 'white' }, { url: U(2), text: null, sizes: [], textColor: 'white' },
    ]);
    const only = await newShowcase({ published: true, bannerUrl: OLD });
    const p2 = (await pub(`/${only.id}`)).json;
    assert.deepEqual(p2.bigBanners, [OLD]);
    assert.deepEqual(p2.bigBannerItems, [{ url: OLD, text: null, sizes: [], textColor: 'white' }]);
    const none = await newShowcase({ published: true });
    assert.deepEqual((await pub(`/${none.id}`)).json.bigBannerItems, []);
  });

  test('PATCH только bigBanners (старый клиент): тексты и цвета сохраняются за своей ссылкой при перестановке', async () => {
    const s = await newShowcase({ published: true, bigBannerItems: [{ url: U(1), text: 'Один', textColor: 'black' }, { url: U(2), text: 'Два', textColor: 'white' }] });
    const r = await adm('PATCH', `/${s.id}`, { bigBanners: [U(2), U(3), U(1)] });
    assert.equal(r.status, 200);
    assert.deepEqual((await pub(`/${s.id}`)).json.bigBannerItems, [
      { url: U(2), text: 'Два', sizes: [20], textColor: 'white' },
      { url: U(3), text: null, sizes: [], textColor: 'white' },
      { url: U(1), text: 'Один', sizes: [20], textColor: 'black' },
    ]);
  });

  test('PATCH без баннеров не трогает тексты; bigBannerItems: [] очищает всё; повтор ссылки убирается', async () => {
    const s = await newShowcase({ published: true, bigBannerItems: [{ url: U(1), text: 'Один', textColor: 'black' }] });
    await adm('PATCH', `/${s.id}`, { title: 'Другое имя' });
    assert.equal((await pub(`/${s.id}`)).json.bigBannerItems[0].text, 'Один');
    const dup = await adm('PATCH', `/${s.id}`, { bigBannerItems: [{ url: U(1), text: 'A' }, { url: U(1), text: 'B' }, { url: U(2), text: 'C' }] });
    assert.deepEqual(dup.json.bigBanners, [U(1), U(2)]);
    assert.deepEqual(dup.json.bigBannerTexts, ['A', 'C']);
    await adm('PATCH', `/${s.id}`, { bigBannerItems: [] });
    const page = (await pub(`/${s.id}`)).json;
    assert.deepEqual(page.bigBannerItems, []);
    assert.deepEqual(tables.showcase.find((r: Row) => r.id === s.id)!.bigBannerTexts, []);
  });

  test('валидация: цвет только white/black, текст до 600 символов, максимум 10, ссылка http(s)', async () => {
    const s = await newShowcase({ published: true });
    const bad: unknown[] = [
      [{ url: U(1), textColor: 'red' }],
      [{ url: U(1), text: 'x', sizes: [0] }],
      [{ url: U(1), text: 'x', sizes: [101] }],
      [{ url: U(1), text: 'x', sizes: [10.5] }],
      [{ url: U(1), text: 'x', sizes: ['big'] }],
      [{ url: U(1), text: 'x'.repeat(601) }],
      [{ url: 'javascript:alert(1)' }],
      Array.from({ length: 11 }, (_, i) => ({ url: U(i) })),
    ];
    for (const bigBannerItems of bad) assert.equal((await adm('PATCH', `/${s.id}`, { bigBannerItems })).status, 400, JSON.stringify(bigBannerItems).slice(0, 60));
    assert.equal((await adm('PATCH', `/${s.id}`, { bigBannerItems: [{ url: U(1), text: 'x'.repeat(600), textColor: 'black' }] })).status, 200);
  });

  test('sizes: размер каждой строки сохраняется и отдаётся; text многострочный (\\n)', async () => {
    const s = await newShowcase({
      published: true,
      bigBannerItems: [
        { url: U(1), text: 'CELL29\r\nИскусство ухода', sizes: [30, 15], textColor: 'white' },
        { url: U(2), text: 'Одна строка', sizes: [55] },
        { url: U(3), text: 'Без\nразмеров' },
        { url: U(4), text: 'A\nB\nC', sizes: [40] },
      ],
    });
    const page = (await pub(`/${s.id}`)).json;
    assert.deepEqual(page.bigBannerItems, [
      { url: U(1), text: 'CELL29\nИскусство ухода', sizes: [30, 15], textColor: 'white' },
      { url: U(2), text: 'Одна строка', sizes: [55], textColor: 'white' },
      { url: U(3), text: 'Без\nразмеров', sizes: [20, 20], textColor: 'white' },
      { url: U(4), text: 'A\nB\nC', sizes: [40, 20, 20], textColor: 'white' },
    ]);
    assert.deepEqual((await adm('GET', `/${s.id}`)).json.bigBannerSizes, ['30,15', '55', '20,20', '40,20,20']);
    assert.equal('fontStyle' in page.bigBannerItems[0], false);
  });

  test('пустые строки по краям срезаются вместе с размерами; пусто → text null, sizes []', async () => {
    const s = await newShowcase({
      published: true,
      bigBannerItems: [{ url: U(1), text: '\n  Верх  \n\nНиз\n ', sizes: [1, 2, 3, 4, 5] }, { url: U(2), text: '  \n ', sizes: [9] }],
    });
    assert.deepEqual((await pub(`/${s.id}`)).json.bigBannerItems, [
      { url: U(1), text: 'Верх\n\nНиз', sizes: [2, 3, 4], textColor: 'white' },
      { url: U(2), text: null, sizes: [], textColor: 'white' },
    ]);
  });

  test('старые данные: текст без bigBannerSizes (и прежний bigBannerFontStyles) → размер 20 на строку; PATCH только bigBanners сохраняет размеры за ссылкой', async () => {
    const s = await newShowcase({ published: true, bigBannerItems: [{ url: U(1), text: 'A\nB', sizes: [30, 15] }, { url: U(2), text: 'C', sizes: [60] }] });
    await adm('PATCH', `/${s.id}`, { bigBanners: [U(2), U(1)] });
    assert.deepEqual((await pub(`/${s.id}`)).json.bigBannerItems.map((b: any) => b.sizes), [[60], [30, 15]]);
    const row = tables.showcase.find((r: Row) => r.id === s.id)!;
    delete row.bigBannerSizes;
    row.bigBannerFontStyles = ['large', 'bold'];
    assert.deepEqual((await pub(`/${s.id}`)).json.bigBannerItems.map((b: any) => b.sizes), [[20], [20, 20]]);
  });

  test('список витрин (иконки) формат не меняет', async () => {
    await newShowcase({ published: true, bigBannerItems: [{ url: U(1), text: 'T' }] });
    assert.equal('bigBannerItems' in (await pub('')).json[0], false);
  });
});

// ---------------------------------------------------------------------------
describe('импорт товаров витрины из Excel (/products/import)', () => {
  const imp = (id: string, rows: Row[]) => adm('POST', `/${id}/products/import`, { rows });
  const bySku = (sku: string) => tables.product.find((p: Row) => p.sku === sku);
  const linkedIds = (id: string) => tables.showcaseProduct.filter((l: Row) => l.showcaseId === id).map((l: Row) => l.productId);
  const full = (o: Row = {}): Row => ({
    row: 2, sku: 'CELL29-001', name: 'Крем', category: 'Красота и здоровье', subcategory: 'Уход', type: 'Крем',
    shopPrice: 18900, shopOldPrice: 24900, shopStock: 15, shopDelivery: 'rocket', shopActive: true,
    images: JSON.stringify(['https://img.example/1.jpg', 'https://img.example/2.jpg']),
    description: 'Описание', composition: 'Произведено в Корее', videoUrl: null, ...o,
  });
  const sum = (j: Row) => ({ created: j.created, updated: j.updated, linked: j.linked, errors: j.errors.length });

  test('новый артикул → создаётся товар со всеми полями и добавляется в витрину', async () => {
    const s = await newShowcase();
    const r = await imp(s.id, [full()]);
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(sum(r.json), { created: 1, updated: 0, linked: 1, errors: 0 });
    const p = bySku('CELL29-001')!;
    assert.equal(p.category, 'Красота и здоровье');
    assert.equal(p.subcategory, 'Уход');
    assert.equal(p.type, 'Крем');
    assert.equal(p.shopPrice, 18900);
    assert.equal(p.shopOldPrice, 24900);
    assert.equal(p.shopStock, 15);
    assert.equal(p.shopDelivery, 'rocket');
    assert.equal(p.shopActive, true);
    assert.equal(p.composition, 'Произведено в Корее');
    assert.deepEqual(JSON.parse(p.images), ['https://img.example/1.jpg', 'https://img.example/2.jpg']); // несколько фото
    assert.equal(p.showcaseOnly, true);
    assert.match(p.shopArticle, /^\d{7}$/);
    assert.deepEqual(linkedIds(s.id), [p.id]);
  });

  test('артикул есть → данные обновляются, пустые необязательные ячейки ничего не стирают, товар попадает в витрину', async () => {
    const s = await newShowcase();
    const p = seedProduct({ sku: 'EX-1', name: 'Старое', shopOldPrice: 1500, description: 'Было', composition: 'Состав', subcategory: 'Старая', shopDelivery: 'truck', images: JSON.stringify(['https://img.example/old.jpg']) });
    const r = await imp(s.id, [full({ sku: 'EX-1', name: 'Новое', subcategory: null, shopOldPrice: null, shopDelivery: null, description: null, composition: null, images: null })]);
    assert.deepEqual(sum(r.json), { created: 0, updated: 1, linked: 1, errors: 0 });
    assert.equal(p.name, 'Новое');
    assert.equal(p.shopPrice, 18900);
    assert.equal(p.shopStock, 15);
    assert.equal(p.shopOldPrice, 1500);
    assert.equal(p.description, 'Было');
    assert.equal(p.composition, 'Состав');
    assert.equal(p.subcategory, 'Старая');
    assert.equal(p.shopDelivery, 'truck');
    assert.deepEqual(JSON.parse(p.images), ['https://img.example/old.jpg']);
    assert.deepEqual(linkedIds(s.id), [p.id]);
    assert.equal(tables.product.length, 1);
  });

  test('заполненные ячейки перезаписывают данные, фото заменяются списком из файла', async () => {
    const s = await newShowcase();
    const p = seedProduct({ sku: 'EX-2', description: 'Было', images: JSON.stringify(['https://img.example/old.jpg']) });
    await imp(s.id, [full({ sku: 'EX-2', images: 'https://img.example/a.jpg|https://img.example/b.jpg\nhttps://img.example/a.jpg' })]);
    assert.equal(p.description, 'Описание');
    assert.deepEqual(JSON.parse(p.images), ['https://img.example/a.jpg', 'https://img.example/b.jpg']);
  });

  test('уже в витрине → не дублируется (обновлён, linked=0)', async () => {
    const s = await newShowcase();
    const p = seedProduct({ sku: 'EX-3' });
    await adm('POST', `/${s.id}/products`, { productId: p.id });
    const r = await imp(s.id, [full({ sku: 'EX-3' })]);
    assert.deepEqual(sum(r.json), { created: 0, updated: 1, linked: 0, errors: 0 });
    assert.equal(linkedIds(s.id).length, 1);
  });

  test('«В продаже»: нет → выключено; категория не из списка → сохраняется с замечанием', async () => {
    const s = await newShowcase();
    const r = await imp(s.id, [
      full({ sku: 'A-1', shopActive: false }),
      full({ sku: 'A-2', category: 'Моя выдуманная' }),
    ]);
    assert.deepEqual(sum(r.json), { created: 2, updated: 0, linked: 2, errors: 0 });
    assert.equal(bySku('A-1')!.shopActive, false);
    assert.equal(bySku('A-2')!.shopActive, false);
    assert.equal(r.json.warnings.length, 1);
    assert.equal(r.json.warnings[0].sku, 'A-2');
    assert.match(r.json.warnings[0].message, /не из списка/);
  });

  test('видео: ссылка сохраняется; плохие ссылки на фото дают замечание, а не ошибку', async () => {
    const s = await newShowcase();
    const r = await imp(s.id, [full({ videoUrl: 'https://v.example/a.mp4', images: 'https://ok.example/1.jpg|javascript:alert(1)' })]);
    assert.deepEqual(sum(r.json), { created: 1, updated: 0, linked: 1, errors: 0 });
    const p = bySku('CELL29-001')!;
    assert.equal(p.videoUrl, 'https://v.example/a.mp4');
    assert.deepEqual(p.videos, ['https://v.example/a.mp4']);
    assert.deepEqual(JSON.parse(p.images), ['https://ok.example/1.jpg']);
    assert.equal(r.json.warnings.length, 1);
  });

  test('ошибки по строкам не мешают остальным', async () => {
    const s = await newShowcase();
    const r = await imp(s.id, [
      full({ row: 2, sku: '' }),
      full({ row: 3, sku: 'E-2', name: '' }),
      full({ row: 4, sku: 'E-3', category: '' }),
      full({ row: 5, sku: 'E-4', type: '' }),
      full({ row: 6, sku: 'E-5', shopPrice: null }),
      full({ row: 7, sku: 'E-6', shopStock: null }),
      full({ row: 8, sku: 'E-7', shopStock: 1.5 }),
      full({ row: 9, sku: 'E-8', shopPrice: -5 }),
      full({ row: 10, sku: 'OK-1' }),
    ]);
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.created, 1);
    assert.deepEqual(r.json.errors.map((e: Row) => e.row), [2, 3, 4, 5, 6, 7, 8, 9]);
    assert.match(r.json.errors[0].error, /артикул/);
    assert.match(r.json.errors[1].error, /название/);
    assert.match(r.json.errors[2].error, /категория/);
    assert.match(r.json.errors[3].error, /тип/);
    assert.match(r.json.errors[4].error, /цена/);
    assert.match(r.json.errors[5].error, /остаток/);
    assert.equal(tables.product.length, 1);
    assert.ok(bySku('OK-1'));
  });

  test('повтор артикула в одном файле: вторая строка обновляет созданный товар', async () => {
    const s = await newShowcase();
    const r = await imp(s.id, [full({ sku: 'DUP-1', name: 'Первый' }), full({ sku: 'DUP-1', name: 'Второй' })]);
    assert.deepEqual(sum(r.json), { created: 1, updated: 1, linked: 1, errors: 0 });
    assert.equal(bySku('DUP-1')!.name, 'Второй');
    assert.equal(linkedIds(s.id).length, 1);
  });

  test('числа из Excel: артикул числом, цена строкой «1 500,5»', async () => {
    const s = await newShowcase();
    const r = await imp(s.id, [full({ sku: 12345, shopPrice: '1 500,5', shopStock: '7' })]);
    assert.equal(r.json.created, 1, r.text);
    assert.equal(bySku('12345')!.shopPrice, 1500.5);
    assert.equal(bySku('12345')!.shopStock, 7);
  });

  test('лимит витрины: товар сверх лимита не создаётся и не обновляется', async () => {
    const s = await newShowcase();
    for (let i = 0; i < 500; i++) tables.showcaseProduct.push({ id: newId(), showcaseId: s.id, productId: `fake${i}`, sortOrder: i + 1 });
    const extra = seedProduct({ sku: 'EX-LIM', name: 'Как было' });
    const r = await imp(s.id, [full({ sku: 'NEW-LIM' }), full({ sku: 'EX-LIM', name: 'Изменено' })]);
    assert.equal(r.json.errors.length, 2);
    assert.match(r.json.errors[0].error, /лимит/);
    assert.equal(bySku('NEW-LIM'), undefined);
    assert.equal(extra.name, 'Как было');
  });

  test('валидация запроса: пустой список, больше 25 строк → 400; нет витрины → 404', async () => {
    const s = await newShowcase();
    assert.equal((await imp(s.id, [])).status, 400);
    assert.equal((await imp(s.id, Array.from({ length: 26 }, (_, i) => full({ sku: `X${i}` })))).status, 400);
    assert.equal((await imp('no-such-showcase', [full()])).status, 404);
  });

  test('не ломает массовую загрузку по артикулам', async () => {
    const s = await newShowcase();
    await imp(s.id, [full({ sku: 'NEW-9' })]);
    seedProduct({ sku: 'BULK-1', shopArticle: '3999991' });
    const b = await adm('POST', `/${s.id}/products/bulk`, { codes: 'BULK-1\nNEW-9' });
    assert.deepEqual(b.json.added.map((x: Row) => x.code), ['BULK-1']);
    assert.deepEqual(b.json.alreadyIn, ['NEW-9']);
  });
});

// ---------------------------------------------------------------------------
describe('бегущая строка витрины', () => {
  test('нет текста — в ответе null, цвета null (строки в приложении нет)', async () => {
    const s = await newShowcase({ published: true });
    const page = (await pub(`/${s.id}`)).json;
    assert.equal(page.tickerText, null);
    assert.equal(page.tickerBg, null);
    assert.equal(page.tickerColor, null);
    assert.equal(page.tickerSize, null);
  });

  test('текст и цвета сохраняются и отдаются; цвета по умолчанию — чёрная полоса, белые буквы', async () => {
    const s = await newShowcase({ published: true, tickerText: '  CELL29 — КОРЕЙСКАЯ КОСМЕТИКА  ' });
    let page = (await pub(`/${s.id}`)).json;
    assert.deepEqual([page.tickerText, page.tickerBg, page.tickerColor, page.tickerSize], ['CELL29 — КОРЕЙСКАЯ КОСМЕТИКА', '#000000', '#FFFFFF', 20]);
    const r = await adm('PATCH', `/${s.id}`, { tickerBg: '#ffffff', tickerColor: '#111111' });
    assert.equal(r.status, 200);
    page = (await pub(`/${s.id}`)).json;
    assert.deepEqual([page.tickerBg, page.tickerColor], ['#FFFFFF', '#111111']);
  });

  test('пустой текст убирает строку; плохой цвет — 400 и ничего не меняется', async () => {
    const s = await newShowcase({ published: true, tickerText: 'АКЦИЯ', tickerBg: '#112233' });
    const bad = await adm('PATCH', `/${s.id}`, { tickerBg: 'red' });
    assert.equal(bad.status, 400);
    assert.equal((await pub(`/${s.id}`)).json.tickerBg, '#112233');
    const off = await adm('PATCH', `/${s.id}`, { tickerText: '' });
    assert.equal(off.status, 200);
    assert.equal((await pub(`/${s.id}`)).json.tickerText, null);
  });
});

describe('размер шрифта бегущей строки', () => {
  test('по умолчанию 20; меняется с сервера; вне 8–60 — 400 и прежнее значение остаётся', async () => {
    const s = await newShowcase({ published: true, tickerText: 'АКЦИЯ' });
    assert.equal((await pub(`/${s.id}`)).json.tickerSize, 20);
    assert.equal((await adm('PATCH', `/${s.id}`, { tickerSize: 34 })).status, 200);
    assert.equal((await pub(`/${s.id}`)).json.tickerSize, 34);
    for (const bad of [7, 61, 20.5]) assert.equal((await adm('PATCH', `/${s.id}`, { tickerSize: bad })).status, 400, String(bad));
    assert.equal((await pub(`/${s.id}`)).json.tickerSize, 34);
    assert.equal((await adm('PATCH', `/${s.id}`, { tickerSize: null })).status, 200);
    assert.equal((await pub(`/${s.id}`)).json.tickerSize, 20);
  });
});
