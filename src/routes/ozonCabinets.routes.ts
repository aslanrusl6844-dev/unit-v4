import { Router } from 'express';
import { logger } from '../utils/logger';
import { cabinetProducts, cabinetSummary, listOzonCabinets } from '../services/ozonCabinets.service';

/** Кабинеты Ozon для «My Market ⌄» новой админки (вход админки, ключи — только с сервера). */
export const ozonCabinetsRouter = Router();

const fail = (res: any, err: any, what: string) => {
  const status = Number(err?.status) || 502;
  if (status >= 500) logger.warn({ err: String(err?.message ?? err) }, `[Ozon cabinets] ${what}`);
  res.status(status).json({ error: String(err?.message ?? err) });
};

ozonCabinetsRouter.get('/', async (_req, res) => {
  try { res.json({ cabinets: await listOzonCabinets() }); } catch (err) { fail(res, err, 'список'); }
});

ozonCabinetsRouter.get('/:id/summary', async (req, res) => {
  try { res.json(await cabinetSummary(req.params.id, String(req.query.from ?? ''), String(req.query.to ?? ''))); } catch (err) { fail(res, err, 'сводка'); }
});

ozonCabinetsRouter.get('/:id/products', async (req, res) => {
  try { res.json(await cabinetProducts(req.params.id)); } catch (err) { fail(res, err, 'товары'); }
});
