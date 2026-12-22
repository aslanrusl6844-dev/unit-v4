import { createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { prisma } from '../db/prisma';
import { logger } from '../utils/logger';
import { recordWaOtpStatus } from './whatsappOtp.service';

/**
 * Вход в My Market через WhatsApp — БЕСПЛАТНО для нас: не мы шлём код покупателю, а он нам.
 *
 *  1. Приложение: POST /api/shop/auth/wa/start {phone} → сервер даёт код (4 цифры) и ссылку wa.me с готовым текстом
 *     «Мой код входа в My Market: 4821» на наш номер WHATSAPP_LOGIN_NUMBER и секретный requestId.
 *  2. Покупатель жмёт «Отправить» в WhatsApp → Meta присылает сообщение на вебхук /api/whatsapp/webhook
 *     (подпись X-Hub-Signature-256 по секрету приложения WHATSAPP_APP_SECRET).
 *  3. Сервер находит ожидающий вход с этим кодом И ТЕМ ЖЕ номером отправителя (WhatsApp сам ставит номер
 *     отправителя — подделать нельзя) и отмечает его подтверждённым; отвечает «✅ Вы вошли» (ответ в окне 24 ч бесплатный).
 *  4. Приложение опрашивает POST /api/shop/auth/wa/check {requestId} → {ok:true} — вход.
 *
 * Ключи (админка → Ключи сервисов): WHATSAPP_LOGIN_NUMBER, WHATSAPP_APP_SECRET, WHATSAPP_TOKEN (для ответа).
 * WHATSAPP_VERIFY_TOKEN — в /etc/mymarket/app.env (Meta проверяет им адрес вебхука).
 */

export const WA_LOGIN_TTL_MS = 10 * 60_000;
const MAX_STARTS_PER_PHONE = 5; // за 10 минут

export const waLoginNumber = () => (process.env.WHATSAPP_LOGIN_NUMBER ?? '').replace(/\D/g, '');
/** Кнопку в приложении показываем, только когда всё для приёма сообщений настроено. */
export const waLoginEnabled = () => waLoginNumber().length >= 10 && !!(process.env.WHATSAPP_APP_SECRET ?? '').trim();

export const waLoginText = (code: string) => `Мой код входа в My Market: ${code}`;

/** Начать вход: код + ссылка в WhatsApp. null — WhatsApp-вход не настроен; 'too_many' — слишком часто. */
export async function startWaLogin(phone: string): Promise<null | 'too_many' | { requestId: string; code: string; text: string; link: string; number: string; expiresIn: number }> {
  if (!waLoginEnabled()) return null;
  const since = new Date(Date.now() - WA_LOGIN_TTL_MS);
  const recent = await prisma.shopWaLogin.count({ where: { phone, createdAt: { gte: since } } });
  if (recent >= MAX_STARTS_PER_PHONE) return 'too_many';
  // Код уникален среди ещё живых входов — чтобы сообщение однозначно указывало на один вход.
  let code = '';
  for (let i = 0; i < 20; i++) {
    const c = String(randomInt(1000, 10000));
    const busy = await prisma.shopWaLogin.findFirst({ where: { code: c, confirmedAt: null, expiresAt: { gt: new Date() } } });
    if (!busy) { code = c; break; }
  }
  if (!code) code = String(randomInt(1000, 10000));
  const requestId = randomBytes(24).toString('hex');
  await prisma.shopWaLogin.create({ data: { id: requestId, phone, code, expiresAt: new Date(Date.now() + WA_LOGIN_TTL_MS) } });
  const number = waLoginNumber();
  const text = waLoginText(code);
  return { requestId, code, text, number, link: `https://wa.me/${number}?text=${encodeURIComponent(text)}`, expiresIn: Math.round(WA_LOGIN_TTL_MS / 1000) };
}

/** Опрос из приложения: подтверждён ли вход. Подтверждённый вход срабатывает один раз. */
export async function checkWaLogin(requestId: string): Promise<{ status: 'confirmed'; phone: string } | { status: 'pending' | 'expired' | 'unknown' }> {
  if (!/^[a-f0-9]{48}$/.test(requestId)) return { status: 'unknown' };
  const row = await prisma.shopWaLogin.findUnique({ where: { id: requestId } });
  if (!row) return { status: 'unknown' };
  if (row.confirmedAt) {
    await prisma.shopWaLogin.delete({ where: { id: requestId } }).catch(() => undefined);
    return { status: 'confirmed', phone: row.phone };
  }
  if (row.expiresAt.getTime() < Date.now()) return { status: 'expired' };
  return { status: 'pending' };
}

/** Подпись Meta: X-Hub-Signature-256 = "sha256=" + HMAC-SHA256(секрет приложения, сырое тело). */
export function waSignatureOk(rawBody: Buffer | undefined, header: string | undefined, secret = process.env.WHATSAPP_APP_SECRET): boolean {
  const s = (secret ?? '').trim();
  if (!s || !rawBody || !header?.startsWith('sha256=')) return false;
  const expected = Buffer.from('sha256=' + createHmac('sha256', s).update(rawBody).digest('hex'));
  const given = Buffer.from(header);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

type ReplyFn = (phoneNumberId: string, to: string, text: string) => Promise<void>;

/** Ответ покупателю (в окне 24 ч после его сообщения — бесплатно). Без токена — молча пропускаем. */
export const sendWaReply: ReplyFn = async (phoneNumberId, to, text) => {
  const token = (process.env.WHATSAPP_TOKEN ?? '').trim();
  if (!token || !phoneNumberId) return;
  const r = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(phoneNumberId)}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ messaging_product: 'whatsapp', to, type: 'text', text: { body: text } }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!r.ok) logger.warn({ status: r.status, body: (await r.text().catch(() => '')).slice(0, 300) }, '[WaLogin] ответ в WhatsApp не ушёл');
};

/** Номер отправителя из WhatsApp («77011234567») → наш формат 7XXXXXXXXXX. Только Казахстан/+7. */
export function waSenderPhone(from: string): string | null {
  const d = String(from ?? '').replace(/\D/g, '');
  return d.length === 11 && d[0] === '7' ? d : null;
}

/** Вебхук Meta: разбираем входящие текстовые сообщения и подтверждаем входы. */
export async function handleWaWebhook(body: any, reply: ReplyFn = sendWaReply): Promise<{ confirmed: number; ignored: number }> {
  let confirmed = 0;
  let ignored = 0;
  for (const entry of Array.isArray(body?.entry) ? body.entry : []) {
    for (const change of Array.isArray(entry?.changes) ? entry.changes : []) {
      const value = change?.value ?? {};
      const phoneNumberId = String(value?.metadata?.phone_number_id ?? '');
      // Статусы наших сообщений (коды входа): не доставлено — пишем причину от Meta в лог.
      for (const st of Array.isArray(value?.statuses) ? value.statuses : []) {
        const to = String(st?.recipient_id ?? '').slice(-4);
        await recordWaOtpStatus(st?.id, st?.status).catch((err: any) => logger.warn({ err: String(err?.message ?? err) }, '[WaOtp] статус кода не записан'));
        if (st?.status === 'failed') {
          const e = Array.isArray(st?.errors) ? st.errors[0] : undefined;
          logger.warn({ to, code: e?.code, title: e?.title, details: e?.error_data?.details ?? e?.message }, '[WaStatus] сообщение не доставлено');
        } else {
          logger.info({ to, status: st?.status }, '[WaStatus] статус сообщения');
        }
      }
      for (const m of Array.isArray(value?.messages) ? value.messages : []) {
        const from = String(m?.from ?? '');
        const text = String(m?.text?.body ?? m?.button?.text ?? '');
        const code = text.match(/(?<!\d)(\d{4})(?!\d)/)?.[1];
        const phone = waSenderPhone(from);
        if (!code || !phone) { ignored++; continue; }
        const live = { code, confirmedAt: null, expiresAt: { gt: new Date() } };
        const row = await prisma.shopWaLogin.findFirst({ where: { ...live, phone }, orderBy: { createdAt: 'desc' } });
        if (!row) {
          ignored++;
          const other = await prisma.shopWaLogin.findFirst({ where: live });
          if (other) logger.warn({ want: other.phone.slice(-4), got: phone.slice(-4) }, '[WaLogin] код пришёл с другого номера');
          await reply(phoneNumberId, from, other
            ? 'Этот код создан для другого номера. Отправьте сообщение с того WhatsApp, номер которого вы ввели в My Market.'
            : 'Код не найден или устарел. Откройте My Market и нажмите «Подтвердить через WhatsApp» ещё раз.').catch(() => undefined);
          continue;
        }
        await prisma.shopWaLogin.update({ where: { id: row.id }, data: { confirmedAt: new Date() } });
        confirmed++;
        logger.info({ phone: phone.slice(-4) }, '[WaLogin] вход подтверждён через WhatsApp');
        await reply(phoneNumberId, from, '✅ Номер подтверждён. Вернитесь в приложение My Market — вы уже вошли.').catch(() => undefined);
      }
    }
  }
  return { confirmed, ignored };
}
