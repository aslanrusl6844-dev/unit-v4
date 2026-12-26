import { test } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';

process.env.DATABASE_URL = 'postgresql://stub:stub@127.0.0.1:1/none';
/* eslint-disable @typescript-eslint/no-var-requires */
const S = require('../src/services/assistantPhoto.service');
const { clientIp } = require('../src/routes/assistant.routes');
const { DEFAULT_MODEL } = require('../src/services/assistant.service');

const it = (sku: string, name: string, x: any = {}) => ({ sku, name, category: 'Красота и здоровье', subcategory: null, type: null, price: 1000, stock: 5, image: `https://img.test/${sku}.jpg`, info: '', details: '', showcases: [], ...x });
const items = [
  it('1', 'Тоник для лица SKIN1004 Madagascar', { type: 'Тоник', price: 2300 }),
  it('2', 'Бустер Cell 29 WTS Cellkey Shot', { type: 'Бустер', showcases: ['CELL 29'] }),
  it('3', 'Крем для лица увлажняющий', { type: 'Крем' }),
  it('4', 'Кроссовки белые', { category: 'Обувь', type: 'Кроссовки' }),
];
const catalog = { items, showcases: [] };
const seen = (x: any) => ({ verdict: 'product', brand: '', name: '', kind: '', title: '', volume: '', color: '', material: '', features: [], words: [], ...x });
/** Поддельный Claude: отвечает по очереди, запоминает запросы. */
function fake(replies: any[]) {
  const calls: any[] = [];
  const f: any = async (_u: string, init: any) => {
    calls.push(JSON.parse(init.body));
    const r = replies.shift();
    if (r.status) return new Response(r.body ?? '{}', { status: r.status });
    return new Response(JSON.stringify(r.stop_reason ? r : { content: [{ type: 'text', text: typeof r === 'string' ? r : JSON.stringify(r) }], stop_reason: 'end_turn' }), { status: 200 });
  };
  return { f, calls };
}
const run = (replies: any[], x: any = {}) => { const k = fake(replies); return S.answerPhoto({ apiKey: 'k', photo: 'AAAA', catalog, fetchImpl: k.f, ...x }).then((a: any) => ({ a, calls: k.calls })); };

test('preparePhoto: берёт фото, уменьшает, не берёт видео, мусор и анимацию', async () => {
  const big = await sharp({ create: { width: 2000, height: 1500, channels: 3, background: '#c33' } }).jpeg().withExif({ IFD0: { Copyright: 'секрет' } }).toBuffer();
  const out = Buffer.from(await S.preparePhoto('data:image/jpeg;base64,' + big.toString('base64')), 'base64');
  const m = await sharp(out).metadata();
  assert.deepEqual([m.format, m.width, m.height, m.exif], ['jpeg', 1024, 768, undefined]);
  const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypmp42'), Buffer.alloc(2000, 7)]);
  assert.equal(await S.preparePhoto(mp4.toString('base64')), null);
  assert.equal(await S.preparePhoto(Buffer.alloc(4000, 1).toString('base64')), null);
  const fr = await Promise.all(['#f00', '#0f0'].map((c) => sharp({ create: { width: 90, height: 90, channels: 3, background: c } }).png().toBuffer()));
  const anim = await sharp(fr, { join: { animated: true } }).webp().toBuffer();
  assert.equal(await S.preparePhoto(anim.toString('base64')), null);
  for (const bad of [null, 5, '', {}]) assert.equal(await S.preparePhoto(bad), null);
});

test('откровенное фото: одна дежурная фраза, в каталог и ко второй модели не идёт', async () => {
  const { a, calls } = await run([{ ...seen({}), verdict: 'explicit', kind: 'не должно попасть в ответ' }]);
  assert.equal(calls.length, 1);
  assert.equal(a.verdict, 'explicit');
  assert.equal(a.text, S.phrase('explicit', 'ru'));
  assert.equal(a.note, '');
  const r = await run([{ stop_reason: 'refusal', content: [] }]);
  assert.equal(r.a.verdict, 'explicit');
});

test('человек или пейзаж: просит фото товара, на языке приложения', async () => {
  const { a } = await run([seen({ verdict: 'no_product' })], { lang: 'kk' });
  assert.equal(a.text, S.phrase('no_product', 'kk'));
  assert.notEqual(a.text, S.phrase('no_product', 'ru'));
});

test('тот же товар: метка same, карточка и кнопки; фото каталога уходят на сверку', async () => {
  const st: string[] = [];
  const { a, calls } = await run([seen({ brand: 'SKIN1004', name: 'Madagascar Toner', kind: 'тоник для лица' }), { same: ['1'], similar: ['3'], reply: 'Узнал! {{999}} Есть, 2 300 ₸.', quick: ['В корзину', 'Похожие'] }], { onStage: (s: string) => st.push(s) });
  assert.deepEqual(a.matches, [{ sku: '1', level: 'same' }, { sku: '3', level: 'similar' }]);
  assert.equal(a.text, 'Узнал! Есть, 2 300 ₸.\n{{1}} {{3}}\n[[В корзину | Похожие]]');
  assert.deepEqual(st, ['look', 'search']);
  assert.ok(calls[1].messages[0].content.some((b: any) => b.source?.url === 'https://img.test/1.jpg'));
  assert.match(a.note, /SKIN1004/);
});

test('другой товар бренда: бренд узнаём сами («CELL29» = «Cell 29»), выдуманные артикулы отбрасываем', async () => {
  const { a } = await run([seen({ brand: 'CELL29', kind: 'маска' }), { same: ['777'], similar: ['3', '2', '888'], reply: 'Такой маски нет.', quick: [] }]);
  assert.deepEqual(a.matches, [{ sku: '2', level: 'brand' }]);
});

test('кандидаты: товар бренда и вида, обувь не попадает', () => {
  assert.deepEqual(S.photoCandidates(items, seen({ kind: 'крем для лица' })).map((p: any) => p.sku)[0], '3');
  assert.ok(!S.photoCandidates(items, seen({ kind: 'крем для лица', brand: 'CELL29' })).some((p: any) => p.sku === '4'));
  assert.deepEqual(S.photoCandidates(items, seen({ kind: 'холодильник' })), []);
});

test('фото каталога не открылось — сверяем по описаниям; модель недоступна — берём следующую', async () => {
  const { a, calls } = await run([{ status: 404, body: '{"error":{"type":"not_found_error"}}' }, seen({ kind: 'крем' }), { status: 400, body: 'image url' }, { same: [], similar: ['3'], reply: 'Похоже на крем.', quick: [] }]);
  // Первая модель пропала и для сверки: там она снова пробуется первой, но уже получила 400 — запасной путь без фото.
  assert.deepEqual(a.matches, [{ sku: '3', level: 'similar' }]);
  assert.equal(calls[1].model, DEFAULT_MODEL);
  assert.ok(!calls[3].messages[0].content.some((b: any) => b.source?.type === 'url'));
});

test('лимиты: 6 фото в минуту; три откровенных — пауза на час, другим не мешает', () => {
  const t = 1e12;
  for (let i = 0; i < 6; i++) assert.equal(S.photoGate('a', t + i), 'ok');
  assert.equal(S.photoGate('a', t + 10), 'slow');
  assert.equal(S.photoGate('a', t + 61_000), 'ok');
  for (let i = 0; i < 3; i++) S.addStrike('b', t);
  assert.equal(S.photoGate('b', t + 1000), 'blocked');
  assert.equal(S.photoGate('c', t + 1000), 'ok');
  assert.equal(S.photoGate('b', t + 3_600_001), 'ok');
});

test('clientIp: за nginx берём адрес, который дописал он сам', () => {
  assert.equal(clientIp({ ip: '127.0.0.1', headers: { 'x-forwarded-for': '1.1.1.1, 2.2.2.2' } }), '2.2.2.2');
  assert.equal(clientIp({ ip: '::ffff:127.0.0.1', headers: { 'x-real-ip': '3.3.3.3' } }), '3.3.3.3');
  assert.equal(clientIp({ ip: '5.5.5.5', headers: { 'x-forwarded-for': '6.6.6.6' } }), '5.5.5.5');
});

test('POST /photo: без ключа приложения — 401; не фото — дежурная фраза потоком', async () => {
  const { env } = require('../src/config/env');
  const { assistantRouter } = require('../src/routes/assistant.routes');
  const express = require('express');
  const [oldKey, oldApi] = [env.shopAppKey, process.env.ANTHROPIC_API_KEY];
  env.shopAppKey = 'app'; process.env.ANTHROPIC_API_KEY = 'k';
  const srv = express().use(express.json()).use('/a', assistantRouter).listen(0);
  try {
    await new Promise((r) => srv.once('listening', r));
    const url = `http://127.0.0.1:${srv.address().port}/a/photo`;
    const post = (headers: any) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ image: 'AAAA' }) });
    assert.equal((await post({})).status, 401);
    const text = await (await post({ 'x-app-key': 'app', 'x-app-lang': 'ru', 'x-device-id': 'device-test-1' })).text();
    assert.match(text, /event: photo\ndata: \{"verdict":"bad_file"/);
    assert.ok(text.includes(S.phrase('bad_file', 'ru')));
    assert.match(text, /event: done/);
  } finally {
    srv.close(); env.shopAppKey = oldKey; process.env.ANTHROPIC_API_KEY = oldApi ?? '';
    if (oldApi === undefined) delete process.env.ANTHROPIC_API_KEY;
  }
});

test('название для аналитики и напоминания — понятное, а не с упаковки', async () => {
  assert.equal(S.photoTitle(seen({ name: 'Sunscreen Series 50 Lotion A+B', brand: 'UAZAN', kind: 'Лосьон', title: 'Солнцезащитный лосьон UAZAN SPF 50' })), 'Солнцезащитный лосьон UAZAN SPF 50');
  assert.equal(S.photoTitle(seen({ name: 'CT-8822', kind: 'Триммер' })), 'Триммер');
  assert.equal(S.photoTitle(seen({ name: 'CT-8822' })), 'CT-8822');
  const { a } = await run([seen({ name: 'Series 50', brand: 'UAZAN', title: 'Лосьон UAZAN' }), { same: [], similar: [], reply: 'Нет', quick: [] }]);
  assert.deepEqual([a.product, a.label], ['Лосьон UAZAN', 'UAZAN Series 50']);
});
