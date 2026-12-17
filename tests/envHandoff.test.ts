import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, privateDecrypt, constants, createDecipheriv } from 'node:crypto';
import { collectEnv, encryptForServer } from '../src/ops/envHandoff';

test('env handoff: шифрует так, что расшифровать может только держатель ключа', () => {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
  const b = encryptForServer('{"A":"1"}', publicKey);
  // Шифротекст в base64 случайно может содержать букву «A» (~13% запусков) — проверяем, что не виден сам текст.
  assert.ok(!Buffer.from(b.data, 'base64').toString('utf8').includes('"A":"1"'));
  const key = privateDecrypt({ key: privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, Buffer.from(b.ek, 'base64'));
  const d = createDecipheriv('aes-256-gcm', key, Buffer.from(b.iv, 'base64'));
  d.setAuthTag(Buffer.from(b.tag, 'base64'));
  const out = Buffer.concat([d.update(Buffer.from(b.data, 'base64')), d.final()]).toString('utf8');
  assert.equal(out, '{"A":"1"}');
});

test('env handoff: служебные переменные платформы не передаются', () => {
  const e = collectEnv({ DATABASE_URL: 'x', VERCEL_ENV: 'p', AWS_REGION: 'r', PATH: '/bin', lower: 'y', TELEGRAM_BOT_TOKEN: 't' });
  assert.deepEqual(Object.keys(e).sort(), ['DATABASE_URL', 'TELEGRAM_BOT_TOKEN']);
});
