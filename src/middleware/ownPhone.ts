import type { NextFunction, Request, Response } from 'express';
import { customerFromToken } from '../services/customerProfile.service';
import { logger } from '../utils/logger';

/** Телефон того, кто вошёл в приложение по коду. Ставит ownPhoneOnly. */
export const ownPhoneOf = (req: Request): string => String((req as any).ownPhone ?? '');

export const RELOGIN = 'Обновите приложение, выйдите из аккаунта и войдите заново по коду';

const digits = (v: unknown): string => {
  const d = String(v ?? '').replace(/\D/g, '');
  return d.length === 10 ? `7${d}` : d.length === 11 && d[0] === '8' ? `7${d.slice(1)}` : d;
};

/**
 * Кабинеты курьера и креатора: действовать можно только от своего номера.
 * Номер берём из токена входа (его выдаёт код), а присланный в запросе — лишь сверяем:
 * раньше сервер верил номеру из запроса, и зная чужой телефон можно было сменить реквизиты или начать эфир.
 */
export async function ownPhoneOnly(req: Request, res: Response, next: NextFunction) {
  let phone: string | null;
  try {
    phone = await customerFromToken(req.header('authorization'));
  } catch (err: any) {
    logger.error({ err: String(err?.message ?? err) }, '[Вход] не удалось проверить токен');
    return res.status(503).json({ error: 'Не удалось проверить вход, попробуйте ещё раз' });
  }
  if (!phone) return res.status(401).json({ error: RELOGIN, reason: 'relogin' });
  const body = req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body) ? (req.body as Record<string, unknown>) : {};
  const claimed = [req.query.phone, body.phone, body.courierPhone].filter((v) => v !== undefined && v !== null && String(v).trim() !== '');
  if (claimed.some((v) => digits(v) !== phone)) {
    logger.warn({ path: req.path }, '[Вход] действие от чужого номера отклонено');
    return res.status(403).json({ error: 'Это можно сделать только со своего номера', reason: 'foreign' });
  }
  (req as any).ownPhone = phone;
  next();
}
