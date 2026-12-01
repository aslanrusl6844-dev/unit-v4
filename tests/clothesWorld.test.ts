import { test } from 'node:test';
import assert from 'node:assert/strict';
import { autoIcons, clothesConfigSchema, inSection, readClothesConfig, topSkus } from '../src/services/clothesWorld';

test('мир одежды: пустой или битый конфиг — три пустых раздела', () => {
  for (const raw of [null, undefined, 'мусор', { sections: { women: { banners: 'x' } } }]) {
    const c = readClothesConfig(raw);
    assert.deepEqual(Object.keys(c), ['women', 'men', 'kids']);
    assert.equal(c.men.icons.length, 0);
    assert.equal(c.women.trending.mode, 'auto');
  }
});

test('мир одежды: конфиг с баннером и иконкой читается', () => {
  const raw = {
    sections: {
      women: {
        banners: [{ img: 'https://x/b.jpg', target: { iconId: 'dresses' } }],
        icons: [{ id: 'dresses', title: 'Платья', category: 'Женская одежда', type: 'Платья' }],
      },
    },
  };
  assert.ok(clothesConfigSchema.safeParse(raw).success);
  const c = readClothesConfig(raw);
  assert.equal(c.women.icons[0].title, 'Платья');
  assert.equal(c.women.banners[0].target?.iconId, 'dresses');
  assert.equal(c.kids.banners.length, 0);
});

test('мир одежды: картинка только по http(s)', () => {
  assert.equal(clothesConfigSchema.safeParse({ sections: { men: { banners: [{ img: 'javascript:alert(1)' }] } } }).success, false);
});

test('мир одежды: унисекс у женщин и мужчин, но не у детей', () => {
  assert.equal(inSection('unisex', 'women'), true);
  assert.equal(inSection('unisex', 'men'), true);
  assert.equal(inSection('unisex', 'kids'), false);
  assert.equal(inSection('kids', 'kids'), true);
  assert.equal(inSection('men', 'women'), false);
  assert.equal(inSection(null, 'women'), false);
});

test('мир одежды: авто-иконки — группы по виду, обувь одной иконкой', () => {
  const icons = autoIcons([
    { category: 'Женская одежда', type: 'Платья', image: 'https://x/1.png', shoes: false },
    { category: 'Женская одежда', type: 'Платья', image: null, shoes: false },
    { category: 'Женская одежда', type: 'Юбки', image: null, shoes: false },
    { category: 'Обувь', type: 'Кроссовки', image: 'https://x/s.png', shoes: true },
    { category: 'Обувь', type: 'Кеды', image: null, shoes: true },
    { category: null, type: 'x', image: null, shoes: false },
  ]);
  assert.equal(icons.length, 3);
  assert.equal(icons[0].title, 'Платья');
  assert.equal(icons[0].img, 'https://x/1.png');
  const shoes = icons.find((i) => i.page === 'shoes');
  assert.equal(shoes?.title, 'Обувь');
  assert.equal(shoes?.type, null);
});

test('мир одежды: «в тренде» считает штуки и терпит битый JSON', () => {
  const top = topSkus([
    JSON.stringify([{ sku: 'A', quantity: 1 }, { sku: 'B', quantity: 3 }]),
    JSON.stringify([{ sku: 'A', quantity: 1 }]),
    'не json',
  ]);
  assert.deepEqual(top, ['B', 'A']);
});

test('мир одежды: заготовка иконок не дублирует «Толстовка» и «Обувь»', async () => {
  const { withPresetIcons } = await import('../src/services/clothesWorld');
  const mine = [
    { id: 'a', title: 'Обувь', img: null, category: 'Обувь', type: null, page: 'shoes' as const, banners: [] },
    { id: 'b', title: 'Толстовка', img: null, category: 'Мужская одежда', type: 'Толстовка', page: 'list' as const, banners: [] },
  ];
  const out = withPresetIcons('men', mine);
  assert.equal(out[0].id, 'a');
  assert.equal(out.filter((i) => /обувь/i.test(i.title)).length, 1);
  assert.equal(out.filter((i) => /толстовк/i.test(i.title)).length, 1);
  assert.ok(out.some((i) => i.title === 'Брюки' && i.type?.includes('Штаны')));
  assert.equal(withPresetIcons('men', out).length, out.length);
});
