import { Router } from 'express';
import { z } from 'zod';
import { logger } from '../utils/logger';
import { sendWaText, waMedia, waThread, waThreads, waUnreadCount } from '../services/waChat.service';

/** Чат WhatsApp в админке (за adminAuth). */
export const waChatRouter = Router();

const fail = (res: any, err: any, what: string) => {
  const status = Number(err?.status) || 500;
  if (status >= 500) logger.error({ err: String(err?.message ?? err) }, `[WaChat] ${what}`);
  res.status(status).json({ error: status >= 500 && status !== 502 ? `Не удалось: ${what}` : String(err?.message ?? err) });
};

waChatRouter.get('/threads', async (req, res) => {
  try { res.setHeader('Cache-Control', 'no-store'); res.json(await waThreads(String(req.query.q ?? ''))); } catch (err) { fail(res, err, 'список чатов'); }
});

waChatRouter.get('/unread', async (_req, res) => {
  try { res.setHeader('Cache-Control', 'no-store'); res.json({ unread: await waUnreadCount() }); } catch (err) { fail(res, err, 'непрочитанные'); }
});

waChatRouter.get('/threads/:phone', async (req, res) => {
  try { res.setHeader('Cache-Control', 'no-store'); res.json(await waThread(req.params.phone)); } catch (err) { fail(res, err, 'переписка'); }
});

const sendSchema = z.object({ text: z.string().min(1).max(4000) });
waChatRouter.post('/threads/:phone/send', async (req, res) => {
  const parsed = sendSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Напишите текст сообщения' });
  try {
    const m = await sendWaText(req.params.phone, parsed.data.text, 'admin');
    res.json({ ok: true, message: { id: m.id, direction: 'out', kind: 'text', text: m.text, status: m.status, at: m.createdAt } });
  } catch (err) { fail(res, err, 'отправка'); }
});

waChatRouter.get('/media/:id', async (req, res) => {
  try {
    if (!/^[\w.-]{5,80}$/.test(req.params.id)) return res.status(400).end();
    const f = await waMedia(req.params.id);
    res.setHeader('Content-Type', f.mimeType);
    res.setHeader('Cache-Control', 'private, max-age=86400');
    res.send(f.data);
  } catch (err) { fail(res, err, 'файл'); }
});
