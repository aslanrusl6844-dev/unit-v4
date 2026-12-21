import { Router } from 'express';
import { timingSafeEqual } from 'node:crypto';
import { logger } from '../utils/logger';
import { handleWaWebhook, waSignatureOk } from '../services/whatsappLogin.service';
import { recordWaWebhook } from '../services/waChat.service';

/**
 * Вебхук WhatsApp (Meta Cloud API) для входа покупателей.
 *  GET  — Meta проверяет адрес: hub.verify_token должен совпасть с WHATSAPP_VERIFY_TOKEN, в ответ — hub.challenge.
 *  POST — входящие сообщения; принимаем только с верной подписью X-Hub-Signature-256 (секрет приложения).
 */
export const whatsappRouter = Router();

const same = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

whatsappRouter.get('/webhook', (req, res) => {
  const expected = (process.env.WHATSAPP_VERIFY_TOKEN ?? '').trim();
  const mode = String(req.query['hub.mode'] ?? '');
  const token = String(req.query['hub.verify_token'] ?? '');
  const challenge = String(req.query['hub.challenge'] ?? '');
  if (expected && mode === 'subscribe' && same(token, expected)) {
    logger.info('[WaLogin] Meta подтвердила адрес вебхука');
    return res.type('text/plain').send(challenge);
  }
  return res.sendStatus(403);
});

whatsappRouter.post('/webhook', async (req: any, res) => {
  if (!waSignatureOk(req.rawBody, req.header('x-hub-signature-256'))) {
    logger.warn('[WaLogin] вебхук без верной подписи — отклонён');
    return res.sendStatus(401);
  }
  // Meta ждёт быстрый 200; разбор короткий (несколько запросов к базе).
  // Сначала — в чат админки (своя защита от ошибок: вход по WhatsApp не должен из-за чата ломаться).
  try {
    await recordWaWebhook(req.body);
  } catch (err: any) {
    logger.error({ err: String(err?.message ?? err) }, '[WaChat] не сохранили сообщение');
  }
  try {
    const r = await handleWaWebhook(req.body);
    if (r.confirmed || r.ignored) logger.info(r, '[WaLogin] вебхук обработан');
  } catch (err: any) {
    logger.error({ err: String(err?.message ?? err) }, '[WaLogin] ошибка вебхука');
  }
  res.sendStatus(200);
});
