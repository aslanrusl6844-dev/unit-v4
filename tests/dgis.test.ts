/** 2ГИС: разбор ответа, подсказки только с домом, адрес по точке, ссылка маршрута, страница карты. */
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.DATABASE_URL = 'postgresql://stub:stub@127.0.0.1:1/none';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const g = require('../src/services/dgis.service');

const building = {
  type: 'building',
  address_name: 'проспект Абая, 15',
  address: { components: [{ type: 'street_number', street: 'проспект Абая', number: '15' }], postcode: '050000' },
  adm_div: [{ type: 'country', name: 'Казахстан' }, { type: 'city', name: 'Алматы' }, { type: 'district', name: 'Алмалинский район' }],
  point: { lat: 43.2389, lon: 76.9455 },
};

test('объект 2ГИС → адрес: улица, дом, город, район, точка', () => {
  const p = g.toGeoPlace(building);
  assert.equal(p.street, 'проспект Абая');
  assert.equal(p.house, '15');
  assert.equal(p.city, 'Алматы');
  assert.equal(p.district, 'Алмалинский район');
  assert.equal(p.title, 'проспект Абая, 15');
  assert.equal(p.subtitle, 'Алматы, Алмалинский район');
  assert.equal(p.lat, 43.2389);
  assert.equal(p.postcode, '050000');
});

test('без компонентов — улица и дом из address_name; без дома — не адрес', () => {
  const p = g.toGeoPlace({ address_name: 'улица Сатпаева, 30/1', adm_div: [{ type: 'city', name: 'Алматы' }] });
  assert.equal(p.street, 'улица Сатпаева');
  assert.equal(p.house, '30/1');
  assert.equal(g.toGeoPlace({ type: 'street', name: 'проспект Абая' }), null);
});

test('подсказки: ключ уходит в 2ГИС, тип здания, дубликаты убираются, без ключа — null', async () => {
  delete process.env.DGIS_API_KEY;
  assert.equal(await g.suggestAddress('Абая 15', null, (async () => { throw new Error('не должно звать'); }) as any), null);
  process.env.DGIS_API_KEY = 'K1';
  let url = '';
  const fake = (async (u: string) => {
    url = u;
    return { ok: true, status: 200, json: async () => ({ meta: { code: 200 }, result: { items: [building, building, { type: 'street', name: 'Абая' }] } }) };
  }) as any;
  const items = await g.suggestAddress('Абая 15', null, fake);
  assert.equal(items.length, 1);
  assert.match(url, /suggests\?/);
  assert.match(url, /key=K1/);
  assert.match(url, /type=building/);
  assert.match(url, /suggest_type=address/);
  assert.deepEqual(await g.suggestAddress('Аб', null, fake), []);
  delete process.env.DGIS_API_KEY;
});

test('адрес по точке: точка покупателя сохраняется; «не найдено» — undefined; ошибка — null', async () => {
  process.env.DGIS_API_KEY = 'K1';
  const ok = (async () => ({ ok: true, status: 200, json: async () => ({ meta: { code: 200 }, result: { items: [building] } }) })) as any;
  const p = await g.reverseGeocode(43.23901, 76.94561, ok);
  assert.equal(p.house, '15');
  assert.equal(p.lat, 43.23901);
  const none = (async () => ({ ok: false, status: 404, json: async () => ({ meta: { code: 404 } }) })) as any;
  assert.equal(await g.reverseGeocode(43.1, 76.1, none), undefined);
  const bad = (async () => ({ ok: false, status: 403, json: async () => ({ meta: { code: 403 } }) })) as any;
  assert.equal(await g.reverseGeocode(43.2, 76.2, bad), null);
  delete process.env.DGIS_API_KEY;
});

test('ссылка для курьера: маршрут к точке, без точки — поиск адреса', () => {
  assert.equal(g.dgisRouteUrl({ lat: 43.2389, lng: 76.9455 }), 'https://2gis.kz/directions/points/%7C76.945500%2C43.238900');
  assert.match(g.dgisRouteUrl({ city: 'Алматы', street: 'проспект Абая', house: '15' }), /^https:\/\/2gis\.kz\/search\//);
});

test('страница карты: центр и мост в приложение', () => {
  process.env.DGIS_API_KEY = 'K1';
  const html = g.mapPageHtml({ lat: 43.2, lon: 76.9 }, 'kk');
  assert.match(html, /mapgl\.2gis\.com/);
  assert.match(html, /\[76\.9,43\.2\]/);
  assert.match(html, /MyMarketMap\.onMove/);
  assert.match(html, /"kk"/);
  delete process.env.DGIS_API_KEY;
});

test('ЖК: название жилого комплекса попадает в подсказку', () => {
  const p = g.toGeoPlace({
    type: 'building', name: 'Alma City, жилой комплекс', address_name: 'улица Жунисова, 10 к1',
    address: { components: [{ type: 'street_number', street: 'улица Жунисова', number: '10 к1' }] },
    adm_div: [{ type: 'city', name: 'Алматы' }, { type: 'district', name: 'Алатауский район' }],
  });
  assert.equal(p.complex, 'Alma City');
  assert.equal(p.subtitle, 'Алматы, Алатауский район · ЖК Alma City');
  assert.equal(g.toGeoPlace(building).complex, '');
});

test('карта Двора: круг, магазины и мост в приложение', () => {
  process.env.DGIS_API_KEY = 'K1';
  const html = g.yardMapPageHtml({ lat: 43.2, lon: 76.9 }, 'ru');
  assert.match(html, /mapgl\.Circle/);
  assert.match(html, /HtmlMarker/);
  assert.match(html, /MyMarketMap/);
  assert.match(html, /myMarketYard/);
  delete process.env.DGIS_API_KEY;
});

test('запрос адреса: номер дома отделяется от улицы', () => {
  assert.equal(g.normalizeAddressQuery('Алматы, жунисова10/16'), 'Алматы, жунисова 10/16');
  assert.equal(g.normalizeAddressQuery('  Абая   15 '), 'Абая 15');
});

test('страницы карт ждут размер и пересчитывают карту', () => {
  process.env.DGIS_API_KEY = 'K1';
  for (const html of [g.mapPageHtml({ lat: 43.2, lon: 76.9 }, 'ru'), g.yardMapPageHtml({ lat: 43.2, lon: 76.9 }, 'ru')]) {
    assert.match(html, /whenSized/);
    assert.match(html, /invalidateSize/);
  }
  delete process.env.DGIS_API_KEY;
});
