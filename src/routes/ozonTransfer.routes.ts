import { Router } from 'express';
import { compareStatuses, copyPricesAndStocks, getJob, preview, saveShop, startTransfer, transferState, zeroSourceStocks } from '../services/ozonTransfer.service';

/** Перенос товаров между кабинетами Ozon («⇄ Перенос Ozon» в админке). */
export const ozonTransferRouter = Router();

const wrap = (fn: (req: any) => Promise<unknown>) => async (req: any, res: any) => {
  try { res.json(await fn(req)); } catch (e: any) { res.status(e?.status && e.status < 600 ? e.status : 500).json({ error: String(e?.message ?? e) }); }
};

ozonTransferRouter.get('/state', wrap(() => transferState()));
ozonTransferRouter.post('/target', wrap(async (req) => { await saveShop('target', req.body?.clientId, req.body?.apiKey); return transferState(); }));
ozonTransferRouter.post('/source', wrap(async (req) => { await saveShop('source', req.body?.clientId, req.body?.apiKey, Boolean(req.body?.reset)); return transferState(); }));
ozonTransferRouter.post('/preview', wrap((req) => preview(Boolean(req.body?.onlyActive))));
ozonTransferRouter.post('/start', wrap((req) => startTransfer(Boolean(req.body?.onlyActive))));
ozonTransferRouter.get('/job', wrap(async () => getJob()));
ozonTransferRouter.get('/statuses', wrap(() => compareStatuses()));
ozonTransferRouter.post('/stocks', wrap((req) => copyPricesAndStocks(req.body?.warehouseId)));
ozonTransferRouter.post('/zero-source', wrap(async (req) => {
  if (req.body?.confirm !== 'ОБНУЛИТЬ') throw Object.assign(new Error('Нужно подтверждение'), { status: 400 });
  return zeroSourceStocks();
}));
