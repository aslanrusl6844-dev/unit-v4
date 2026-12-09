/**
 * Сервис эфиров: бесплатные минуты Agora → Cloudflare. Счёт минут по пульсу ведущего,
 * автопереключение при лимите, уведомления по одному разу, ручной режим. БД — заглушка.
 */
import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

process.env.DATABASE_URL = 'postgresql://stub:stub@127.0.0.1:1/none';
delete process.env.AGORA_CUSTOMER_ID;
delete process.env.AGORA_CUSTOMER_SECRET;

type Row = Record<string, any>;
let usage: Row[] = [];
let config: Row | null = null;
const stub: Row = {
  liveUsageMonth: {
    findUnique: async (a: Row) => { const r = usage.find((x) => x.month === a.where.month); return r ? { ...r } : null; },
    upsert: async (a: Row) => {
      let r = usage.find((x) => x.month === a.where.month);
      if (!r) { r = { warnedAt: null, limitAt: null, ...a.create }; usage.push(r); return { ...r }; }
      for (const [k, v] of Object.entries(a.update)) r[k] = (v as any)?.increment !== undefined ? (r[k] ?? 0) + (v as any).increment : v;
      return { ...r };
    },
    updateMany: async (a: Row) => {
      const r = usage.find((x) => x.month === a.where.month);
      const key = Object.keys(a.where).find((k) => k !== 'month')!;
      if (!r || r[key] !== null) return { count: 0 };
      Object.assign(r, a.data); return { count: 1 };
    },
  },
  liveProviderConfig: {
    findUnique: async () => (config ? { ...config } : null),
    upsert: async (a: Row) => { config = { ...(config ?? a.create), ...a.update }; return { ...config }; },
  },
  shopCustomerPushToken: { findMany: async () => [] },
};
class StubPrismaClient {
  constructor() {
    return new Proxy(this, { get(_t, key) { if (key === 'then') return undefined; if (key in stub) return stub[key as string]; return new Proxy({}, { get: () => async () => [] }); } });
  }
}
const prismaPath = require.resolve('@prisma/client');
require.cache[prismaPath] = { id: prismaPath, filename: prismaPath, loaded: true, exports: { PrismaClient: StubPrismaClient, Prisma: {} } } as any;
// eslint-disable-next-line @typescript-eslint/no-var-requires
const lp = require('../src/services/liveProvider.service');

const now = new Date('2026-12-15T10:00:00Z');
const ago = (sec: number) => new Date(now.getTime() - sec * 1000);
const setMinutes = (min: number) => { usage = [{ month: '2026-12', agoraSec: min * 60, cloudflareSec: 0, warnedAt: null, limitAt: null }]; };

beforeEach(() => {
  usage = []; config = null;
  delete process.env.CLOUDFLARE_STREAM_TOKEN; delete process.env.LIVE_CLOUDFLARE_ENABLED;
  process.env.R2_ACCOUNT_ID = 'acc';
});

describe('Сервис эфиров (Agora → Cloudflare)', () => {
  test('пульс: (ведущий + зрители) × время, пропуск больше 90 с не считается целиком', async () => {
    assert.equal(await lp.recordStreamBeat({ provider: 'agora', lastBeatAt: ago(20) }, 11, now), 220);
    assert.equal(await lp.recordStreamBeat({ provider: 'agora', lastBeatAt: ago(600) }, 2, now), 180);
    assert.equal(await lp.recordStreamBeat({ provider: 'cloudflare', lastBeatAt: ago(30) }, 4, now), 120);
    assert.equal(usage[0].agoraSec, 400);
    assert.equal(usage[0].cloudflareSec, 120);
    assert.equal(await lp.recordStreamBeat({ provider: 'agora', lastBeatAt: null }, 5, now), 0);
  });

  test('авто: до 9 500 минут — Agora, после — Cloudflare (когда подключён), 1-го числа — снова Agora', async () => {
    process.env.CLOUDFLARE_STREAM_TOKEN = 't'; process.env.LIVE_CLOUDFLARE_ENABLED = '1';
    setMinutes(9499);
    assert.equal((await lp.chooseProvider(now)).provider, 'agora');
    setMinutes(9500);
    const c = await lp.chooseProvider(now);
    assert.equal(c.provider, 'cloudflare');
    assert.equal(c.reason, 'limit_reached');
    assert.equal((await lp.chooseProvider(new Date('2027-01-01T00:05:00Z'))).provider, 'agora');
  });

  test('Cloudflare не подключён — остаёмся на Agora, причина видна', async () => {
    setMinutes(9800);
    const c = await lp.chooseProvider(now);
    assert.equal(c.provider, 'agora');
    assert.equal(c.wanted, 'cloudflare');
    assert.equal(c.reason, 'cloudflare_not_ready');
    process.env.CLOUDFLARE_STREAM_TOKEN = 't';
    assert.equal((await lp.chooseProvider(now)).provider, 'agora', 'ключ есть, но приложение ещё не умеет — не переключаем');
  });

  test('уведомления: 9 000 и 9 500 — по одному разу за месяц', async () => {
    setMinutes(8999);
    assert.equal(await lp.checkAlerts(now), null);
    setMinutes(9000);
    assert.equal(await lp.checkAlerts(now), 'warn');
    assert.equal(await lp.checkAlerts(now), null);
    usage[0].agoraSec = 9600 * 60;
    assert.equal(await lp.checkAlerts(now), 'limit');
    assert.equal(await lp.checkAlerts(now), null);
  });

  test('ручной режим и границы настроек', async () => {
    process.env.CLOUDFLARE_STREAM_TOKEN = 't'; process.env.LIVE_CLOUDFLARE_ENABLED = '1';
    await lp.setProviderConfig({ mode: 'cloudflare' });
    assert.equal((await lp.chooseProvider(now)).provider, 'cloudflare');
    await lp.setProviderConfig({ mode: 'agora' });
    setMinutes(20000);
    assert.equal((await lp.chooseProvider(now)).provider, 'agora');
    assert.equal(await lp.checkAlerts(now), null, 'в ручном режиме не шлём');
    const cfg = await lp.setProviderConfig({ mode: 'auto', limitMinutes: 5, warnMinutes: 999999 });
    assert.equal(cfg.limitMinutes, 1000);
    assert.equal(cfg.warnMinutes, 1000);
  });

  test('статус для админки', async () => {
    setMinutes(1234);
    const s = await lp.providerStatus(now);
    assert.equal(s.month, '2026-12');
    assert.equal(s.mode, 'auto');
    assert.equal(s.agora.used, 1234);
    assert.equal(s.agora.freeLeft, 10000 - 1234);
    assert.equal(s.next.provider, 'agora');
    assert.equal(s.cloudflare.configured, false);
  });
});
