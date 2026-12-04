import { constants, createCipheriv, publicEncrypt, randomBytes } from 'node:crypto';
import type { Request, Response } from 'express';

/**
 * Временная передача настроек (переменных окружения) на новый сервер My Market в PS.kz.
 *
 * Ответ зашифрован открытым ключом этого сервера: AES-256-GCM для данных,
 * RSA-OAEP-SHA256 для ключа AES. Закрытый ключ есть только на сервере
 * (/etc/mymarket/transfer.key), поэтому прочитать ответ не может никто другой —
 * даже если увидит его. Эндпоинт сам выключается после OPS_HANDOFF_UNTIL.
 */
export const OPS_HANDOFF_UNTIL = Date.parse('2026-12-20T00:00:00Z');

const SERVER_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MIIBojANBgkqhkiG9w0BAQEFAAOCAY8AMIIBigKCAYEArdlEIVnZOmTai1tL6N6n
5/+LLuUEnQmTa/EI6lMorUoag6SyJWDYGLFzfIcMPKJFet21XJh/X/fS4PlxGT3B
BT5R6B8MI+FQvjiqr00F8m9fbTJ45jLfOuxPoVvFUO/AZIfp2hcLB0ZIEFxvwox/
xy46K6VM9lPGUW/BLwB9j7rktUJKmIw/Nc1QJD8pzcNdmWln9rcH2RmMhFe5yHn9
IxcVbuoK7YvJDv7JqoJBe8U8kSP3MWxpJoDAbkZYPqwTqc/jj1I9bTl7ixhzCdva
U8xhYejNwflJeoP9DVGOolJXmWeqVVzZK7Rwgu3QvNrbfEuHct3FapesprkxaRTl
TM48qKIbzR0zPi47qnKxwEuUJggN99EdE6OdBMz4klP1bXkjR0SD+7NEmbsuJ9kA
8uyi/NpHSaxU7fWn+wSFRrXlGzKm6aFZ6WpDbYGbgJEBf/ikvVyjRa3Ag2P4S6rG
f7gC+shIHioJwt6yrGcZyUBXUPhYHBrAsugLaG80apptAgMBAAE=
-----END PUBLIC KEY-----`;

/** Служебные переменные платформы — не нужны на новом сервере. */
const SKIP_PREFIXES = ['VERCEL', 'AWS_', 'LAMBDA_', 'NX_', 'TURBO_', 'NOW_', '_'];
const SKIP_NAMES = new Set(['PATH', 'HOME', 'PWD', 'LANG', 'TZ', 'SHLVL', 'HOSTNAME', 'USER', 'TERM', 'NODE_OPTIONS', 'NODE_ENV', 'PORT', 'LD_LIBRARY_PATH', 'OLDPWD']);

export function collectEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined || !/^[A-Z][A-Z0-9_]*$/.test(k)) continue;
    if (SKIP_NAMES.has(k) || SKIP_PREFIXES.some((p) => k.startsWith(p))) continue;
    out[k] = v;
  }
  return out;
}

export function encryptForServer(plain: string, publicKeyPem: string = SERVER_PUBLIC_KEY) {
  const key = randomBytes(32);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  const ek = publicEncrypt({ key: publicKeyPem, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, key);
  return { v: 1, ek: ek.toString('base64'), iv: iv.toString('base64'), tag: tag.toString('base64'), data: data.toString('base64') };
}

export function envHandoffHandler(_req: Request, res: Response) {
  if (Date.now() > OPS_HANDOFF_UNTIL) return res.status(404).json({ error: 'not found' });
  const env = collectEnv(process.env);
  res.setHeader('Cache-Control', 'no-store');
  res.json({ keys: Object.keys(env).length, bundle: encryptForServer(JSON.stringify(env)) });
}
