import { test } from 'node:test';
import assert from 'node:assert/strict';
import { beautyShelfSchema, publicBeautyShelf, readBeautyShelf } from '../src/services/beautyShelf';

const map = new Map<string, any>([
  ['p1', { sku: '1000001', images: ['https://x/1.jpg'] }],
  ['p2', { sku: '1000002', images: ['https://x/2.jpg'] }],
]);

test('бьюти-полка: выключена или битая — null', () => {
  assert.equal(publicBeautyShelf(null, 'CELL 29', ['p1'], map), null);
  assert.equal(publicBeautyShelf({ beautyShelf: { enabled: 'да' } }, 'CELL 29', ['p1'], map), null);
  assert.equal(readBeautyShelf({ sections: {} }).enabled, false);
});

test('бьюти-полка: без загруженных фото полки нет (товары витрины сами не встают)', () => {
  assert.equal(publicBeautyShelf({ beautyShelf: { enabled: true } }, 'CELL 29', ['p1', 'p2'], map), null);
  assert.equal(publicBeautyShelf({ beautyShelf: { enabled: true, items: [{ productId: 'p1' }] } }, 'CELL 29', ['p1'], map), null);
  const r = publicBeautyShelf({ beautyShelf: { enabled: true, items: [{ productId: 'p1', img: 'https://x/1.png' }] } }, 'CELL 29', ['p1'], map)!;
  assert.equal(r.title, 'CELL 29 на полке');
  assert.match(r.bg!, /beauty\/bg\/shelves\.jpg$/);
});

test('бьюти-полка: свои товары, фото без фона, скрытые пропускаются', () => {
  const r = publicBeautyShelf(
    { beautyShelf: { enabled: true, title: 'Бьюти-полка', bg: 'https://x/bg.jpg', items: [{ productId: 'p2', img: 'https://x/2-cut.png' }, { productId: 'hidden' }] } },
    'CELL 29', ['p1', 'p2'], map,
  )!;
  assert.equal(r.bg, 'https://x/bg.jpg');
  assert.deepEqual(r.items, [{ sku: '1000002', img: 'https://x/2-cut.png' }]);
  assert.equal(beautyShelfSchema.safeParse({ enabled: true, bg: 'javascript:1' }).success, false);
});

test('бьюти-полка: номер правки — старых данных нет, начинается с 0', () => {
  assert.equal(readBeautyShelf(null).rev, 0);
  assert.equal(readBeautyShelf({ beautyShelf: { enabled: true, items: [] } }).rev, 0);
  assert.equal(readBeautyShelf({ beautyShelf: { enabled: true, items: [], rev: 5 } }).rev, 5);
});
