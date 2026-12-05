import dayjs from 'dayjs';
import { refreshServiceKeys } from '../services/serviceKeys';
import { syncKaspiOrders, syncOzonOrders, syncWbOrders, syncOzonPrices } from '../services/sync.service';
import { runRepricingCycle } from '../services/repricer.service';
import { prisma } from '../db/prisma';

/**
 * Синхронизация заказов по всем трём площадкам. Вызывается по HTTP из
 * api/[...slug].ts (эндпоинт /api/cron/sync) — расписание задаёт внешний
 * планировщик (Vercel Cron раз в сутки на бесплатном тарифе, и/или
 * бесплатный внешний сервис вроде cron-job.org для более частого запуска).
 */
export async function runOrderSync(lookbackDays = 3) {
  const dateTo = new Date();
  const dateFrom = dayjs(dateTo).subtract(lookbackDays, 'day').toDate();

  const [kaspi, ozon, wb] = await Promise.allSettled([
    syncKaspiOrders(dateFrom, dateTo),
    syncOzonOrders(dateFrom, dateTo),
    syncWbOrders(dateFrom, dateTo),
  ]);

  return { kaspi, ozon, wb };
}

/** Один цикл автобота снижения цены на Kaspi. */
export async function runReprice() {
  return runRepricingCycle();
}

/**
 * Лёгкий "пинг" базы данных — ничего полезного не делает, кроме одного
 * простого SELECT. Единственная цель: не дать бесплатной базе Neon
 * "заснуть" от простоя (autosuspend через ~5 минут бездействия). Первый
 * запрос после засыпания просыпается несколько секунд — вместе с холодным
 * стартом самой функции Vercel это может привести к таймауту 504.
 * Настройте внешний планировщик (cron-job.org) дёргать этот эндпоинт
 * каждые 4 минуты — см. README.
 */
export async function runWarmup() {
  const startedAt = Date.now();
  await prisma.$queryRaw`SELECT 1`;
  return { ok: true, ms: Date.now() - startedAt };
}

/** Напоминания о корзине (товар в корзине > 24 ч, заказа нет). */
export async function runCartReminder() {
  const { runCartReminders } = await import('../services/cartReminder.service');
  return runCartReminders();
}

/** Живые цены Ozon (с учётом акций) — каждые 5 минут, см. .github/workflows/ozon-prices.yml. */
export async function runOzonPrices() {
  const prices = await syncOzonPrices();
  // Заодно начисления Ozon по заказам — сама функция ходит в Ozon не чаще раза в 20 минут.
  let accruals: unknown = null;
  try {
    const { refreshOzonAccruals } = await import('../services/ozonPayouts.service');
    accruals = await refreshOzonAccruals();
  } catch (err: any) {
    accruals = { error: String(err?.message ?? err) };
  }
  return { prices, accruals };
}

/** Раз в сутки закрыть смену онлайн-кассы re:Kassa (смена не может жить больше 24 ч). */
export async function runRekassaShiftClose() {
  const { closeRekassaShift } = await import('../services/rekassa.service');
  return closeRekassaShift();
}

/** Удалить повторы эфиров с вышедшим сроком хранения (R2 + приложение). */
export async function runReplayPurge() {
  const { purgeExpiredReplays } = await import('../services/live.service');
  return purgeExpiredReplays(200);
}

/** Озон-менеджер: утренний / вечерний отчёт владельцу в Telegram. */
export async function runOzonBotReport(kind: 'morning' | 'evening') {
  await refreshServiceKeys(true);
  const { sendOzonBotReport } = await import('../routes/ozonBot.routes');
  return sendOzonBotReport(kind);
}
