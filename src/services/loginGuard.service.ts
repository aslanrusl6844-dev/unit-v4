// Вход по коду: 6 цифр, три попытки, дальше пауза, которая растёт. Считаем по номеру и по адресу.
import { createHmac, randomInt, timingSafeEqual } from 'crypto';
import type { Request } from 'express';
import { prisma } from '../db/prisma';
import { env } from '../config/env';
import { alertOwner, clientIp } from './adminSecurity.service';
import { waOtpNoLimit } from './whatsappOtp.service';

export const CODE_ATTEMPTS = 3;
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
/** Пауза после каждых трёх ошибок подряд: 15 минут, час, сутки. */
export const PAUSES = [15 * MIN, HOUR, DAY];
export const SENDS_PER_DAY = 10;

export const codeHash = (phone: string, code: string) => createHmac('sha256', env.shopAppKey || 'no-key').update(`${phone}:${code}`).digest('hex');
/** Новое приложение говорит, что умеет шесть цифр. Старым шлём четыре: у них на экране четыре клетки. */
export const codeDigits = (req: Request): 4 | 6 => (req.header('x-app-code') === '6' ? 6 : 4);
export const newCode = (digits: 4 | 6) => String(randomInt(0, 10 ** digits)).padStart(digits, '0');

export interface Refusal { status: number; error: string; reason: string; retryAfter?: number }
const waitText = (sec: number) => (sec >= 2 * 3600 ? `${Math.ceil(sec / 3600)} ч` : sec > 3600 ? '2 часа' : `${Math.max(1, Math.ceil(sec / 60))} мин`);
const locked = (until: Date): Refusal => {
  const sec = Math.max(1, Math.ceil((until.getTime() - Date.now()) / 1000));
  return { status: 429, reason: 'locked', retryAfter: sec, error: `Слишком много неверных кодов. Попробуйте через ${waitText(sec)}` };
};

// ------------------------------------------------------------------ по адресу (в памяти)
const seen = new Map<string, Array<{ at: number; v: string }>>();
export const resetLoginGuard = () => seen.clear();
/** Сколько разных значений было с этого ключа за время ms. */
function distinct(key: string, value: string | null, ms: number, now = Date.now()): number {
  if (seen.size > 20_000) for (const [k, a] of seen) if (now - (a[a.length - 1]?.at ?? 0) > HOUR) seen.delete(k);
  const a = (seen.get(key) ?? []).filter((x) => now - x.at < ms);
  if (value !== null && !a.some((x) => x.v === value)) a.push({ at: now, v: value });
  seen.set(key, a.slice(-500));
  return a.length;
}
/** Общий предел «не чаще max раз за ms» для открытых адресов приложения. */
export function tooMany(req: Request, what: string, max: number, ms: number): boolean {
  return distinct(`${what}|${clientIp(req)}`, `${Date.now()}-${Math.random()}`, ms) > max;
}

// ------------------------------------------------------------------ запрос кода
/** Можно ли прислать код на этот номер. null — можно, отправка засчитана. */
export async function maySend(phone: string, req: Request, unlimited = false): Promise<Refusal | null> {
  const g = await prisma.shopLoginGuard.findUnique({ where: { phone } });
  if (g?.blockedUntil && g.blockedUntil.getTime() > Date.now()) return locked(g.blockedUntil);
  // Один адрес просит коды на десятки чужих номеров: рассылка или подбор.
  if (distinct(`phones|${clientIp(req)}`, phone, HOUR) > 20) {
    alertOwner('login-spray', '🚨 My Market: с одного адреса просят коды входа на много разных номеров. Новые коды этому адресу час не отправляются.');
    return { status: 429, reason: 'too_many', error: 'Слишком много разных номеров. Попробуйте через час', retryAfter: 3600 };
  }
  const fresh = !g?.sendsSince || Date.now() - g.sendsSince.getTime() > DAY;
  if (!fresh && g!.sends >= SENDS_PER_DAY && !unlimited && !waOtpNoLimit(phone)) {
    const sec = Math.ceil((g!.sendsSince!.getTime() + DAY - Date.now()) / 1000);
    return { status: 429, reason: 'too_many', error: `На этот номер отправлено слишком много кодов. Попробуйте через ${waitText(sec)}`, retryAfter: sec };
  }
  const data = fresh ? { sends: 1, sendsSince: new Date() } : { sends: { increment: 1 } };
  await prisma.shopLoginGuard.upsert({ where: { phone }, create: { phone, sends: 1, sendsSince: new Date() }, update: data });
  return null;
}

// ------------------------------------------------------------------ проверка кода
/** null — код верный и сгорел. Попытку занимаем до сравнения: сотня одновременных запросов не даст сотни попыток. */
export async function checkCode(phone: string, code: string, req: Request): Promise<Refusal | null> {
  const g = await prisma.shopLoginGuard.findUnique({ where: { phone } });
  if (g?.blockedUntil && g.blockedUntil.getTime() > Date.now()) return locked(g.blockedUntil);
  if (distinct(`bad|${clientIp(req)}`, null, HOUR) >= 30) return { status: 429, reason: 'too_many', error: 'Слишком много неверных кодов. Попробуйте через час', retryAfter: 3600 };
  const row = await prisma.shopLoginCode.findUnique({ where: { phone } });
  if (!row || row.expiresAt.getTime() < Date.now()) return { status: 400, reason: 'expired', error: 'Код истёк или не запрашивался. Запросите новый' };
  const took = await prisma.shopLoginCode.updateMany({ where: { phone, codeHash: row.codeHash, attempts: { lt: CODE_ATTEMPTS } }, data: { attempts: { increment: 1 } } });
  if (!took.count) return { status: 429, reason: 'too_many', error: 'Слишком много попыток. Запросите новый код' };

  const given = Buffer.from(codeHash(phone, code)), stored = Buffer.from(row.codeHash);
  if (given.length === stored.length && timingSafeEqual(given, stored)) {
    const burned = await prisma.shopLoginCode.deleteMany({ where: { phone, codeHash: row.codeHash } });
    if (!burned.count) return { status: 400, reason: 'expired', error: 'Код уже использован. Запросите новый' };
    await prisma.shopLoginGuard.updateMany({ where: { phone }, data: { fails: 0, strikes: 0, blockedUntil: null } });
    return null;
  }

  distinct(`bad|${clientIp(req)}`, `${Date.now()}-${Math.random()}`, HOUR);
  // Ошибки копятся по номеру, а не по коду: новый код не даёт новых трёх попыток.
  const calm = !g || Date.now() - g.updatedAt.getTime() > DAY;
  const now = await prisma.shopLoginGuard.upsert({ where: { phone }, create: { phone, fails: 1 }, update: calm ? { fails: 1, strikes: 0 } : { fails: { increment: 1 } } });
  if (now.fails < CODE_ATTEMPTS) {
    const left = CODE_ATTEMPTS - now.fails;
    return { status: 400, reason: 'wrong_code', error: `Неверный код. ${left === 1 ? 'Осталась 1 попытка' : `Осталось попыток: ${left}`}` };
  }
  const until = new Date(Date.now() + PAUSES[Math.min(now.strikes, PAUSES.length - 1)]);
  await prisma.shopLoginGuard.update({ where: { phone }, data: { fails: 0, strikes: { increment: 1 }, blockedUntil: until } });
  await prisma.shopLoginCode.deleteMany({ where: { phone } });
  if (now.strikes >= 1) alertOwner(`login-${phone}`, `🔐 My Market: на номер …${phone.slice(-4)} много раз вводят неверный код входа. Вход по коду для него закрыт на ${waitText(Math.ceil((until.getTime() - Date.now()) / 1000))}.`);
  return locked(until);
}
