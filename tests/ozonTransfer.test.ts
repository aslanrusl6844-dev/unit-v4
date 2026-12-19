import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildImportItem, classify } from '../src/services/ozonTransfer.service';

const attrs = {
  name: 'Гель для душа', offer_id: '235534535', description_category_id: 17028983, type_id: 97704,
  height: 230, depth: 80, width: 80, dimension_unit: 'mm', weight: 1000, weight_unit: 'g',
  images: ['https://ir.ozone.ru/1.jpg', 'https://ir.ozone.ru/2.jpg'], primary_image: 'https://ir.ozone.ru/0.jpg',
  barcode: 'OZN5556203597', barcodes: ['OZN5556203597'], color_image: '', pdf_list: [],
  attributes: [
    { id: 85, complex_id: 0, values: [{ dictionary_value_id: 972089112, value: 'ADOLPH' }] },
    { id: 4191, complex_id: 0, values: [{ dictionary_value_id: 0, value: '<p>Описание</p>' }] },
  ],
  complex_attributes: [{ id: 21845, complex_id: 100002, values: [{ dictionary_value_id: 0, value: 'https://v.ozone.ru/a.mp4' }] }],
};

test('перенос Ozon: карточка собирается для /v3/product/import', () => {
  const it = buildImportItem({ offerId: '235534535', name: 'x', price: 13400, oldPrice: 19800, currency: 'KZT', vat: '0.00' }, attrs);
  assert.equal(it.offer_id, '235534535');
  assert.equal(it.description_category_id, 17028983);
  assert.equal(it.type_id, 97704);
  assert.equal(it.price, '13400');
  assert.equal(it.old_price, '19800');
  assert.equal(it.vat, '0');
  assert.equal(it.currency_code, 'KZT');
  assert.equal(it.barcode, undefined, 'штрихкод OZN старого кабинета не переносим');
  assert.equal(it.color_image, undefined);
  assert.deepEqual(it.attributes[0], { id: 85, complex_id: 0, values: [{ dictionary_value_id: 972089112, value: 'ADOLPH' }] });
  assert.deepEqual(it.attributes[1].values, [{ value: '<p>Описание</p>' }]);
  assert.deepEqual(it.complex_attributes, [{ attributes: [{ id: 21845, complex_id: 100002, values: [{ value: 'https://v.ozone.ru/a.mp4' }] }] }]);
  assert.equal(it.primary_image, 'https://ir.ozone.ru/0.jpg');
  assert.equal(it.images.length, 2);
});

test('перенос Ozon: зачёркнутая цена не ниже цены, настоящий штрихкод сохраняется', () => {
  const it = buildImportItem({ offerId: '1', name: 'x', price: 5000, oldPrice: 4000, currency: 'KZT' }, { ...attrs, barcodes: ['OZN1', '4600000000001'] });
  assert.equal(it.old_price, '0');
  assert.equal(it.barcode, '4600000000001');
});

test('перенос Ozon: что делаем с каждым товаром', () => {
  const base = { archived: false, status: 'Продаётся', fbo: 0, errors: [] as string[], hasAttrs: true };
  assert.equal(classify(base, false, false).result, 'create');
  assert.equal(classify(base, true, false).result, 'exists');
  assert.equal(classify({ ...base, archived: true }, false, false).result, 'skip');
  assert.equal(classify({ ...base, status: 'Не продаётся' }, false, true).result, 'skip');
  assert.equal(classify({ ...base, status: 'Не продаётся' }, false, false).result, 'create');
  assert.equal(classify({ ...base, hasAttrs: false }, false, false).result, 'error');
  assert.match(classify({ ...base, fbo: 3 }, false, false).note, /складе Ozon/);
});

test('перенос Ozon: «Не продаётся» не считается продажей', async () => {
  const { isOnSale } = await import('../src/services/ozonTransfer.service');
  assert.equal(isOnSale('Продаётся'), true);
  assert.equal(isOnSale('Готов к продаже'), true);
  assert.equal(isOnSale('Не продаётся'), false);
  assert.equal(isOnSale(''), false);
});

test('перенос Ozon: Client-Id только цифрами — и для «Откуда», и для «Куда»', async () => {
  const { saveShop } = await import('../src/services/ozonTransfer.service');
  await assert.rejects(saveShop('source', 'ABC Market', 'key'), /только цифры/);
  await assert.rejects(saveShop('target', '', 'key'), /только цифры/);
});
