import { createHash, randomBytes, randomInt, timingSafeEqual } from 'crypto';
import type { NextFunction, Request, Response } from 'express';
import { prisma } from '../db/prisma';
import { logger } from '../utils/logger';
import { sendWaOtp, waOtpLimit } from './whatsappOtp.service';

/**
 * Сотрудники My Market: вход с телефона на /seller/ по номеру и 6-значному коду из WhatsApp.
 *
 * - Номер должен быть добавлен владельцем (админка → Сотрудники) и включён.
 * - Код живёт 5 минут, 3 попытки; не больше STAFF_CODES_PER_HOUR кодов на номер в час.
 * - Если WhatsApp код не доставил — код виден только владельцу в админке (adminCode),
 *   в ответе он не возвращается никогда.
 * - Сессия — случайный токен (в БД только его SHA-256), 30 дней; выключили сотрудника — токен
 *   перестаёт работать сразу.
 */

export const STAFF_CODE_TTL_MS = 5 * 60_000;
export const STAFF_CODE_MAX_ATTEMPTS = 3;
export const STAFF_CODES_PER_HOUR = 5;
export const STAFF_SESSION_TTL_MS = 30 * 24 * 3600_000;
export const STAFF_ROLES = ['products'] as const;
export type StaffRole = (typeof STAFF_ROLES)[number];

export function normalizeStaffPhone(raw: unknown): string | null {
  const digits = String(raw ?? '').replace(/\D/g, '');
  if (digits.length === 11 && digits[0] === '8') return '7' + digits.slice(1);
  if (digits.length === 11 && digits[0] === '7') return digits;
  if (digits.length === 10) return '7' + digits;
  return null;
}

/** +7 777 *** 45 67 — так номер показывается в списках. */
export function maskPhone(phone: string): string {
  const d = phone.replace(/\D/g, '');
  if (d.length !== 11) return '***';
  return `+${d[0]} ${d.slice(1, 4)} *** ${d.slice(7, 9)} ${d.slice(9, 11)}`;
}

const sha256 = (v: string) => createHash('sha256').update(v, 'utf8').digest('hex');

function sameHash(a: string, b: string): boolean {
  const x = Buffer.from(a, 'hex');
  const y = Buffer.from(b, 'hex');
  return x.length === y.length && timingSafeEqual(x, y);
}

export type RequestCodeResult =
  | { ok: true; via: 'whatsapp' | 'admin' }
  | { ok: false; status: 400 | 429; error: string; retryAfter?: number };

/**
 * Запросить код. Для номера, которого нет среди включённых сотрудников, ответ такой же, как для
 * настоящего (via: 'whatsapp'), — по ответу нельзя узнать, чей номер добавлен.
 */
export async function requestStaffCode(rawPhone: unknown, send = sendWaOtp): Promise<RequestCodeResult> {
  const phone = normalizeStaffPhone(rawPhone);
  if (!phone) return { ok: false, status: 400, error: 'Введите номер телефона полностью' };

  const hourAgo = new Date(Date.now() - 3600_000);
  const recent = await prisma.staffLoginCode.findMany({
    where: { phone, createdAt: { gte: hourAgo } },
    orderBy: { createdAt: 'asc' },
    select: { createdAt: true },
  });
  if (recent.length >= STAFF_CODES_PER_HOUR) {
    const retryAfter = Math.max(1, Math.ceil((recent[0].createdAt.getTime() + 3600_000 - Date.now()) / 1000));
    return { ok: false, status: 429, error: 'Слишком много кодов. Попробуйте через час', retryAfter };
  }

  const member = await prisma.staffMember.findUnique({ where: { phone } });
  if (!member || !member.active) {
    logger.info({ phone: phone.slice(-4) }, '[Staff] код запрошен для номера не из списка сотрудников');
    return { ok: true, via: 'whatsapp' };
  }

  const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
  let sent = false;
  try {
    const limited = await waOtpLimit(phone);
    if (!limited && (process.env.WHATSAPP_TOKEN ?? '').trim()) sent = await send(phone, code);
  } catch (err: any) {
    logger.warn({ err: String(err?.message ?? err) }, '[Staff] WhatsApp-код не ушёл');
  }
  await prisma.staffLoginCode.create({
    data: {
      phone,
      codeHash: sha256(`${phone}:${code}`),
      adminCode: sent ? null : code,
      expiresAt: new Date(Date.now() + STAFF_CODE_TTL_MS),
    },
  });
  return { ok: true, via: sent ? 'whatsapp' : 'admin' };
}

export type VerifyResult =
  | { ok: true; token: string; staff: { id: string; name: string; role: string; canPublish: boolean } }
  | { ok: false; status: 400 | 401 | 429; error: string };

export async function verifyStaffCode(rawPhone: unknown, rawCode: unknown): Promise<VerifyResult> {
  const phone = normalizeStaffPhone(rawPhone);
  const code = String(rawCode ?? '').replace(/\D/g, '');
  if (!phone || code.length !== 6) return { ok: false, status: 400, error: 'Введите номер и 6 цифр кода' };

  const row = await prisma.staffLoginCode.findFirst({
    where: { phone, expiresAt: { gt: new Date() } },
    orderBy: { createdAt: 'desc' },
  });
  if (!row) return { ok: false, status: 401, error: 'Код устарел. Запросите новый' };
  // Попытку занимаем до сравнения: одновременные запросы не дают лишних попыток.
  const took = await prisma.staffLoginCode.updateMany({ where: { id: row.id, attempts: { lt: STAFF_CODE_MAX_ATTEMPTS } }, data: { attempts: { increment: 1 } } });
  if (!took.count) return { ok: false, status: 429, error: 'Слишком много попыток. Запросите новый код' };
  if (!sameHash(row.codeHash, sha256(`${phone}:${code}`))) {
    return { ok: false, status: 401, error: 'Неверный код' };
  }

  const member = await prisma.staffMember.findUnique({ where: { phone } });
  await prisma.staffLoginCode.deleteMany({ where: { phone } });
  if (!member || !member.active) return { ok: false, status: 401, error: 'Доступ выключен владельцем' };

  const token = randomBytes(32).toString('base64url');
  await prisma.staffSession.create({
    data: { tokenHash: sha256(token), staffId: member.id, expiresAt: new Date(Date.now() + STAFF_SESSION_TTL_MS) },
  });
  await prisma.staffMember.update({ where: { id: member.id }, data: { lastLoginAt: new Date() } });
  return { ok: true, token, staff: { id: member.id, name: member.name, role: member.role, canPublish: member.canPublish } };
}

export interface StaffContext {
  id: string;
  name: string;
  role: string;
  canPublish: boolean;
  sessionId: string;
}

export function bearerToken(header: string | string[] | undefined): string | null {
  const h = Array.isArray(header) ? header[0] : header;
  const m = /^Bearer\s+([A-Za-z0-9_-]{20,200})$/.exec(String(h ?? '').trim());
  return m ? m[1] : null;
}

export async function staffFromToken(token: string | null): Promise<StaffContext | null> {
  if (!token) return null;
  const session = await prisma.staffSession.findUnique({ where: { tokenHash: sha256(token) } });
  if (!session || session.expiresAt.getTime() <= Date.now()) return null;
  const member = await prisma.staffMember.findUnique({ where: { id: session.staffId } });
  if (!member || !member.active) return null;
  return { id: member.id, name: member.name, role: member.role, canPublish: member.canPublish, sessionId: session.id };
}

/** Express: всё, что стоит после этого middleware, — только для вошедшего сотрудника. */
export function requireStaff() {
  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      const staff = await staffFromToken(bearerToken(req.headers.authorization));
      if (!staff) {
        res.setHeader('Cache-Control', 'no-store');
        return res.status(401).json({ error: 'Войдите снова', code: 'STAFF_AUTH_REQUIRED' });
      }
      (req as any).staff = staff;
      next();
    } catch (err: any) {
      logger.error({ err }, '[Staff] проверка входа упала');
      res.status(500).json({ error: 'Не удалось проверить вход' });
    }
  };
}

export async function logoutStaff(sessionId: string): Promise<void> {
  await prisma.staffSession.deleteMany({ where: { id: sessionId } });
}
