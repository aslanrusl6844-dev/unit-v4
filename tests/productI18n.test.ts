/** Автоперевод витрины: разбор ответа ИИ, ручные правки не перезаписываются, отпечаток текста. */
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.DATABASE_URL = 'postgresql://stub:stub@127.0.0.1:1/none';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const svc = require('../src/services/productI18n.service');

test('отпечаток меняется при изменении названия или описания', () => {
  assert.equal(svc.sourceHash('А', 'б'), svc.sourceHash('А', 'б'));
  assert.notEqual(svc.sourceHash('А', 'б'), svc.sourceHash('А', 'в'));
  assert.notEqual(svc.sourceHash('А', null), svc.sourceHash('Б', null));
});

test('перевод: JSON из ответа ИИ, только известные ключи и языки', async () => {
  process.env.ANTHROPIC_API_KEY = 'k';
  let sent: any = null;
  const fake = (async (_u: string, init: any) => {
    sent = JSON.parse(init.body);
    return { ok: true, json: async () => ({ content: [{ type: 'text', text: 'Вот: {"kk":{"name":"Кроссовкалар","x":"лишнее"},"en":{"name":"Sneakers","description":"Light"},"fr":{"name":"no"}}' }] }) };
  }) as any;
  const r = await svc.translateTexts({ name: 'Кроссовки', description: 'Лёгкие' }, fake);
  delete process.env.ANTHROPIC_API_KEY;
  assert.deepEqual(r.kk, { name: 'Кроссовкалар' });
  assert.deepEqual(r.en, { name: 'Sneakers', description: 'Light' });
  assert.equal(r.fr, undefined);
  assert.match(sent.system, /kk — казахский/);
  assert.equal(JSON.parse(sent.messages[0].content).name, 'Кроссовки');
});

test('без ключа ИИ — null', async () => {
  delete process.env.ANTHROPIC_API_KEY;
  assert.equal(await svc.translateTexts({ name: 'x' }), null);
});

test('ручная правка языка не перезаписывается автопереводом', () => {
  const prev = { kk: { name: 'Моё' }, en: { name: 'Old' } };
  const next = svc.mergeProductI18n(prev, { kk: { name: 'Авто' }, en: { name: 'New' }, zh: { name: '鞋' } }, ['kk']);
  assert.deepEqual(next.kk, { name: 'Моё' });
  assert.deepEqual(next.en, { name: 'New' });
  assert.deepEqual(next.zh, { name: '鞋' });
});
