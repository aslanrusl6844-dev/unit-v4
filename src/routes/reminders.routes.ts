import { Router } from 'express';
import { z } from 'zod';
import { env } from '../config/env';
import { logger } from '../utils/logger';
import { ownPhoneOf, ownPhoneOnly } from '../middleware/ownPhone';
import { cityFrom } from '../services/demand.service';
import { MAX_REMINDERS, REMINDER_SOURCES, addReminder, editReminder, listReminders, removeReminder } from '../services/productReminder.service';

/** «Напомнить, когда появится»: /api/shop/reminders. Телефон — только из входа. */
export const remindersRouter = Router();
remindersRouter.use((req, res, next) => {
  if (!env.shopAppKey) return res.status(503).json({ error: 'SHOP_APP_KEY не настроен' });
  if (req.header('x-app-key') !== env.shopAppKey) return res.status(401).json({ error: 'Неверный x-app-key' });
  next();
}, ownPhoneOnly);

const extra = { memory: z.string().max(12).nullish(), maxPrice: z.number().min(0).max(1e9).nullish(), without: z.string().max(80).nullish() };
const createSchema = z.object({ query: z.string().max(200).default(''), productSku: z.string().max(80).nullish(), source: z.enum(REMINDER_SOURCES).default('search'), lat: z.number().min(-90).max(90).nullish(), lng: z.number().min(-180).max(180).nullish(), ...extra });
const wrap = (fn: (req: any, res: any) => Promise<unknown>) => async (req: any, res: any) => {
  try { await fn(req, res); } catch (err) { logger.error({ err }, '[Напоминания] запрос упал'); res.status(500).json({ error: 'Не получилось, попробуйте ещё раз' }); }
};
const reply = (res: any, r: any) => { const { status, ...rest } = r; return res.status(r.error ? status : 200).json(rest); };

remindersRouter.get('/', wrap(async (req, res) => res.json({ reminders: await listReminders(ownPhoneOf(req)), max: MAX_REMINDERS })));
remindersRouter.post('/', wrap(async (req, res) => {
  const p = createSchema.safeParse(req.body);
  if (!p.success) return res.status(400).json({ error: 'Неверные данные' });
  const lang = String(req.header('x-app-lang') ?? '').slice(0, 2).toLowerCase() || null;
  return reply(res, await addReminder(ownPhoneOf(req), { ...p.data, lang, city: cityFrom(req.header('x-app-city')) }));
}));
remindersRouter.post('/:id', wrap(async (req, res) => {
  const p = z.object(extra).safeParse(req.body);
  if (!p.success) return res.status(400).json({ error: 'Неверные данные' });
  return reply(res, await editReminder(ownPhoneOf(req), req.params.id, p.data));
}));
remindersRouter.post('/:id/remove', wrap(async (req, res) => ((await removeReminder(ownPhoneOf(req), req.params.id)) ? res.json({ ok: true }) : res.status(404).json({ error: 'Напоминание не найдено' }))));
