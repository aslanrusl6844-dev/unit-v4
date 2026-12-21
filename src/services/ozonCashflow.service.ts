import { ozonPoster, sourceCreds, targetCreds, type OzCreds } from './ozonTransfer.service';
import { prisma } from '../db/prisma';

/**
 * Выплаты Ozon за период по каждому кабинету: финансовый отчёт Ozon
 * POST /v1/finance/cash-flow-statement/list (with_details) — по неделям: баланс на начало,
 * выплаты (payments, со знаком «−»), баланс на конец = сколько Ozon ещё должен.
 * Кабинеты: магазин из «Настроек», кабинеты из «⇄ Перенос Ozon» (откуда/куда).
 */

export type PayoutPeriod = { begin: string; end: string; beginBalance: number; paid: number; endBalance: number };
export type CabinetPayouts = {
  clientId: string; name: string | null;
  periods: PayoutPeriod[]; payouts: PayoutPeriod[];
  openingBalance: number; paid: number; owed: number; periodFrom: string | null; periodTo: string | null;
  error?: string;
};

const r2 = (n: number) => Math.round(n * 100) / 100;
const day = (s: string) => String(s ?? '').slice(0, 10);

/** Недельные строки отчёта → итог: долг на начало, выплачено, долг сейчас. */
export function summarizeCashFlow(details: any[]): Omit<CabinetPayouts, 'clientId' | 'name'> {
  const seen = new Map<string, PayoutPeriod>();
  for (const d of details ?? []) {
    const begin = day(d?.period?.begin); const end = day(d?.period?.end);
    if (!begin) continue;
    const paid = r2(-(d?.payments ?? []).reduce((a: number, p: any) => a + Number(p?.payment ?? 0), 0));
    seen.set(`${begin}|${end}`, { begin, end, beginBalance: r2(Number(d?.begin_balance_amount ?? 0)), paid, endBalance: r2(Number(d?.end_balance_amount ?? 0)) });
  }
  const periods = [...seen.values()].sort((a, b) => a.begin.localeCompare(b.begin));
  const payouts = periods.filter((p) => Math.abs(p.paid) >= 0.01);
  return {
    periods, payouts,
    openingBalance: periods[0]?.beginBalance ?? 0,
    paid: r2(payouts.reduce((a, p) => a + p.paid, 0)),
    owed: periods.at(-1)?.endBalance ?? 0,
    periodFrom: periods[0]?.begin ?? null,
    periodTo: periods.at(-1)?.end ?? null,
  };
}

export async function cabinetPayouts(creds: OzCreds, from: string, to: string): Promise<CabinetPayouts> {
  const post = ozonPoster(creds);
  let name: string | null = null;
  try { const i = await post('/v1/seller/info', {}); name = i?.company?.name || i?.company?.legal_name || null; } catch { /* без имени */ }
  try {
    // Кусками по ~60 дней (Ozon может ограничивать период), недели на стыках убираем как дубли.
    const details: any[] = [];
    let cur = new Date(`${from}T00:00:00.000Z`);
    const end = new Date(`${to}T23:59:59.000Z`);
    for (let guard = 0; cur <= end && guard < 20; guard++) {
      const next = new Date(Math.min(end.getTime(), cur.getTime() + 60 * 86400000));
      for (let page = 1; page <= 10; page++) {
        const r = await post('/v1/finance/cash-flow-statement/list', { date: { from: cur.toISOString(), to: next.toISOString() }, with_details: true, page, page_size: 100 });
        details.push(...(r?.result?.details ?? []));
        if (page >= Number(r?.result?.page_count ?? 1)) break;
      }
      cur = new Date(next.getTime() + 1000);
    }
    return { clientId: creds.clientId, name, ...summarizeCashFlow(details) };
  } catch (e: any) {
    return { clientId: creds.clientId, name, periods: [], payouts: [], openingBalance: 0, paid: 0, owed: 0, periodFrom: null, periodTo: null, error: String(e?.message ?? e) };
  }
}

async function cabinets(): Promise<OzCreds[]> {
  const list: OzCreds[] = [];
  const add = (c: OzCreds | null) => { if (c && !list.some((x) => x.clientId === c.clientId)) list.push(c); };
  const row = await prisma.ozonStore.findFirst({ orderBy: { updatedAt: 'desc' } }).catch(() => null);
  if (row?.clientId && row?.apiKey) add({ clientId: row.clientId.trim(), apiKey: row.apiKey.trim() });
  add(await sourceCreds());
  add(targetCreds());
  return list;
}

const cache = new Map<string, { at: number; data: unknown }>();

export async function ozonPayouts(from: string, to: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) throw Object.assign(new Error('Даты в формате ГГГГ-ММ-ДД'), { status: 400 });
  const key = `${from}|${to}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit.data;
  const list = await Promise.all((await cabinets()).map((c) => cabinetPayouts(c, from, to)));
  const ok = list.filter((c) => !c.error);
  const data = {
    cabinets: list,
    total: { paid: r2(ok.reduce((a, c) => a + c.paid, 0)), owed: r2(ok.reduce((a, c) => a + c.owed, 0)), openingBalance: r2(ok.reduce((a, c) => a + c.openingBalance, 0)) },
  };
  cache.set(key, { at: Date.now(), data });
  return data;
}
