import { test } from 'node:test';
import assert from 'node:assert/strict';
import { maskKey, applyServiceKey, isServiceKeyName, testAnthropicKey } from '../src/services/serviceKeys';

test('ключи сервисов: маска показывает только хвост', () => {
  assert.equal(maskKey(''), null);
  assert.equal(maskKey('short'), '••••');
  assert.equal(maskKey('sk-ant-abcdefgh1234'), '•••• 1234');
});

test('ключи сервисов: только разрешённые имена, подстановка в env', () => {
  assert.ok(isServiceKeyName('ANTHROPIC_API_KEY'));
  assert.ok(!isServiceKeyName('DATABASE_URL'));
  const e: NodeJS.ProcessEnv = {};
  applyServiceKey('GEMINI_API_KEY', 'g-123456789', e);
  assert.equal(e.GEMINI_API_KEY, 'g-123456789');
});

test('проверка ключа Anthropic: 401 → понятное сообщение', async () => {
  const r = await testAnthropicKey('bad-key-xxxxxxxx', (async () => new Response('{}', { status: 401 })) as any);
  assert.equal(r.ok, false);
  assert.match(r.message, /401/);
  const ok = await testAnthropicKey('good-key-xxxxxxx', (async () => new Response('{}', { status: 200 })) as any);
  assert.equal(ok.ok, true);
});
