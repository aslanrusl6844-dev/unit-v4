import { prisma } from '../db/prisma';
import { logger } from '../utils/logger';

/**
 * Код входа В WhatsApp ПОКУПАТЕЛЮ (платно, ~9–10 ₸ за код): сервер сам шлёт шаблон «authentication»
 * с кнопкой «Скопировать код». Работает после подтверждения компании в Meta (ИП Тушкеев — 09.12.2026)
 * и одобрения шаблона. Код проверяет тот же POST /auth/verify-code, что и для пуша/SMS.
 *
 * Шаблон создаётся сам (ensureWaOtpTemplate) через WHATSAPP_TOKEN; пока Meta его не одобрила,
 * кнопка в приложении не показывается (waOtpReady() = false).
 *
 * Защита от лишних трат: не больше WA_OTP_PER_PHONE_HOUR кодов на номер в час и
 * WHATSAPP_OTP_DAILY_LIMIT (по умолчанию 200) кодов на всех за сутки.
 */

export const WA_OTP_TEMPLATE = 'mymarket_login_code';
export const WA_OTP_LANG = 'ru';
export const WA_OTP_PER_PHONE_HOUR = 3;
const GRAPH = 'https://graph.facebook.com/v21.0';

/** Номер WhatsApp My Market (+7 705 356 1035) и его WhatsApp-аккаунт в Meta — не секреты. */
export const waPhoneNumberId = () => (process.env.WHATSAPP_PHONE_NUMBER_ID ?? '').trim() || '1398249610048581';
export const waBusinessAccountId = () => (process.env.WHATSAPP_WABA_ID ?? '').trim() || '3058748544466014';
const waToken = () => (process.env.WHATSAPP_TOKEN ?? '').trim();

export function waOtpDailyLimit(): number {
  const raw = (process.env.WHATSAPP_OTP_DAILY_LIMIT ?? '').trim();
  if (!raw) return 200;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 200;
}

type TemplateStatus = 'APPROVED' | 'PENDING' | 'REJECTED' | 'MISSING' | 'ERROR' | string;
let cached: { status: TemplateStatus; at: number } | null = null;
let ensuring: Promise<TemplateStatus> | null = null;

/** Тело запроса на создание шаблона кода (категория AUTHENTICATION, русский). */
export function waOtpTemplateBody() {
  return {
    name: WA_OTP_TEMPLATE,
    language: WA_OTP_LANG,
    category: 'AUTHENTICATION',
    components: [
      { type: 'BODY', add_security_recommendation: true },
      { type: 'FOOTER', code_expiration_minutes: 5 },
      { type: 'BUTTONS', buttons: [{ type: 'OTP', otp_type: 'COPY_CODE' }] },
    ],
  };
}

async function graph(path: string, init?: RequestInit): Promise<{ ok: boolean; status: number; json: any }> {
  const r = await fetch(`${GRAPH}/${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${waToken()}`, 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
    signal: AbortSignal.timeout(10_000),
  });
  const json = await r.json().catch(() => ({}));
  return { ok: r.ok, status: r.status, json };
}

/** Найти шаблон и, если его нет, создать. Статус кэшируется на 10 минут (одобренный — на 6 часов). */
export function ensureWaOtpTemplate(force = false): Promise<TemplateStatus> {
  if (!waToken()) return Promise.resolve('MISSING');
  const ttl = cached?.status === 'APPROVED' ? 6 * 3600_000 : 10 * 60_000;
  if (!force && cached && Date.now() - cached.at < ttl) return Promise.resolve(cached.status);
  if (ensuring) return ensuring;
  ensuring = (async (): Promise<TemplateStatus> => {
    try {
      const waba = encodeURIComponent(waBusinessAccountId());
      const found = await graph(`${waba}/message_templates?name=${WA_OTP_TEMPLATE}&fields=name,status,language`);
      if (!found.ok) {
        logger.warn({ status: found.status, err: found.json?.error?.message }, '[WaOtp] не удалось прочитать шаблоны');
        return 'ERROR';
      }
      const row = (found.json?.data ?? []).find((t: any) => t?.name === WA_OTP_TEMPLATE && t?.language === WA_OTP_LANG);
      if (row) return String(row.status ?? 'PENDING').toUpperCase();
      const created = await graph(`${waba}/message_templates`, { method: 'POST', body: JSON.stringify(waOtpTemplateBody()) });
      if (!created.ok) {
        logger.warn({ status: created.status, err: created.json?.error?.message }, '[WaOtp] шаблон не создан');
        return 'ERROR';
      }
      logger.info({ id: created.json?.id, status: created.json?.status }, '[WaOtp] шаблон кода отправлен на одобрение');
      return String(created.json?.status ?? 'PENDING').toUpperCase();
    } catch (err: any) {
      logger.warn({ err: String(err?.message ?? err) }, '[WaOtp] проверка шаблона упала');
      return 'ERROR';
    }
  })().then((status) => {
    cached = { status, at: Date.now() };
    ensuring = null;
    return status;
  });
  return ensuring;
}

/** Можно ли сейчас слать коды в WhatsApp (токен есть и шаблон одобрен). */
export async function waOtpReady(): Promise<boolean> {
  return (await ensureWaOtpTemplate()) === 'APPROVED';
}

/** Для тестов: сбросить кэш статуса шаблона. */
export function resetWaOtpCache(status: TemplateStatus | null = null) {
  cached = status ? { status, at: Date.now() } : null;
  ensuring = null;
}

/**
 * Номера без лимита «3 кода в час» (ключ WA_OTP_NO_LIMIT в админке, через запятую) — например,
 * владелец, когда проверяет вход. Сравниваем последние 10 цифр: 8777…, +7777… и 7777… — один номер.
 */
export function waOtpNoLimit(phone: string): boolean {
  const tail = (v: string) => v.replace(/\D/g, '').slice(-10);
  const me = tail(phone);
  if (me.length < 10) return false;
  return (process.env.WA_OTP_NO_LIMIT ?? '').split(',').some((n) => tail(n) === me);
}

/** Лимиты: null — можно; иначе причина. */
export async function waOtpLimit(phone: string): Promise<null | { reason: 'phone_hour' | 'daily'; retryAfter?: number }> {
  const hourAgo = new Date(Date.now() - 3600_000);
  const perPhone = waOtpNoLimit(phone)
    ? []
    : await prisma.shopWaOtpSend.findMany({ where: { phone, createdAt: { gte: hourAgo } }, orderBy: { createdAt: 'asc' }, select: { createdAt: true } });
  if (perPhone.length >= WA_OTP_PER_PHONE_HOUR) {
    const retryAfter = Math.max(1, Math.ceil((perPhone[0].createdAt.getTime() + 3600_000 - Date.now()) / 1000));
    return { reason: 'phone_hour', retryAfter };
  }
  const dayAgo = new Date(Date.now() - 24 * 3600_000);
  const total = await prisma.shopWaOtpSend.count({ where: { createdAt: { gte: dayAgo } } });
  if (total >= waOtpDailyLimit()) return { reason: 'daily' };
  return null;
}

/** Отправить код шаблоном. true — Meta приняла сообщение (и отправка засчитана в лимиты). */
export async function sendWaOtp(phone: string, code: string): Promise<boolean> {
  return (await sendWaOtpTracked(phone, code)) !== null;
}

/** То же, но возвращает id отправки — по нему приложение узнаёт, доставлен ли код. null — не ушло. */
export async function sendWaOtpTracked(phone: string, code: string): Promise<string | null> {
  const body = {
    messaging_product: 'whatsapp',
    to: phone,
    type: 'template',
    template: {
      name: WA_OTP_TEMPLATE,
      language: { code: WA_OTP_LANG },
      components: [
        { type: 'body', parameters: [{ type: 'text', text: code }] },
        { type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: code }] },
      ],
    },
  };
  try {
    const r = await graph(`${encodeURIComponent(waPhoneNumberId())}/messages`, { method: 'POST', body: JSON.stringify(body) });
    if (!r.ok) {
      logger.warn({ phone: phone.slice(-4), status: r.status, err: r.json?.error?.message, code: r.json?.error?.code }, '[WaOtp] код в WhatsApp не ушёл');
      return null;
    }
    const messageId = r.json?.messages?.[0]?.id;
    const row = await prisma.shopWaOtpSend.create({ data: { phone, messageId: messageId ? String(messageId) : null } });
    return row.id;
  } catch (err: any) {
    logger.warn({ phone: phone.slice(-4), err: String(err?.message ?? err) }, '[WaOtp] отправка упала');
    return null;
  }
}

/** Вебхук Meta: статус нашего сообщения с кодом. Чужие сообщения (чат админки) просто не находятся. */
export async function recordWaOtpStatus(messageId: unknown, status: unknown): Promise<void> {
  if (typeof messageId !== 'string' || !messageId) return;
  const value = status === 'failed' ? 'failed' : status === 'delivered' || status === 'read' ? 'delivered' : null;
  if (value) await prisma.shopWaOtpSend.updateMany({ where: { messageId }, data: { status: value } });
}

/** Доставлен ли код: id знает только тот, кто его запросил, поэтому чужой номер так не проверить. */
export async function waOtpDelivery(id: string): Promise<'pending' | 'delivered' | 'failed'> {
  const row = await prisma.shopWaOtpSend.findUnique({ where: { id }, select: { status: true } });
  return row?.status === 'failed' || row?.status === 'delivered' ? row.status : 'pending';
}
