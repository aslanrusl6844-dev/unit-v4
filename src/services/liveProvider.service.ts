import { prisma } from '../db/prisma';
import { logger } from '../utils/logger';
import { sendTelegramAdminText } from '../lib/telegram';
import { sendPush } from './push.service';
import { AGORA_FREE_MINUTES, agoraMonthUsage, agoraUsageConfigured } from './agoraUsage.service';

/**
 * Площадка видео эфиров: сначала бесплатные 10 000 минут Agora в месяц, потом — Cloudflare Stream Live.
 *
 * - Минуты считает сам сервер по «пульсу» ведущего (/creator/streams/:id/beat, раз в ~20 с):
 *   (ведущий + зрители + запись) × прошедшее время. Agora считает так же, но её отчёт приходит с задержкой
 *   до суток, поэтому берём большее из двух чисел.
 * - Режим auto: пока за месяц (UTC) потрачено меньше limitMinutes (9 500) — новые эфиры через Agora,
 *   дальше — через Cloudflare. 1-го числа счётчик новый — снова Agora. Эфир, который уже идёт,
 *   остаётся на своей площадке до конца.
 * - При warnMinutes (9 000) и limitMinutes — по одному сообщению в Telegram и пуш владельцу.
 * - Пока Cloudflare не подключён (ключ) или приложение его ещё не умеет — эфиры остаются на Agora,
 *   а сообщение об этом предупреждает.
 */

export type LiveProvider = 'agora' | 'cloudflare';
export type LiveProviderMode = 'auto' | 'agora' | 'cloudflare';

/** Один «пульс» не может дать больше этого (приложение отмечается раз в ~20 с; пропуски не считаем). */
export const MAX_BEAT_GAP_SEC = 90;
/** Цена Cloudflare Stream: $1 за 1 000 минут просмотра. */
export const CLOUDFLARE_PRICE_PER_1000 = 1;

export const monthKey = (now = new Date()) => now.toISOString().slice(0, 7);

/** Ключ Cloudflare Stream есть (аккаунт — тот же, что у R2). */
export const cloudflareStreamConfigured = () =>
  !!(process.env.CLOUDFLARE_STREAM_TOKEN?.trim() && (process.env.CLOUDFLARE_ACCOUNT_ID?.trim() || process.env.R2_ACCOUNT_ID?.trim()));

/**
 * Эфиры через Cloudflare можно запускать: есть ключ и включено LIVE_CLOUDFLARE_ENABLED=1
 * (включаем, когда приложение научится эфиру через Cloudflare — шаг 3).
 */
export const cloudflareLiveReady = () => cloudflareStreamConfigured() && process.env.LIVE_CLOUDFLARE_ENABLED?.trim() === '1';

/** Кому слать пуш о минутах (телефон владельца). */
const alertPhone = () => (process.env.LIVE_ALERT_PHONE ?? '').replace(/\D/g, '') || '77772761813';

export type ProviderConfig = { mode: LiveProviderMode; limitMinutes: number; warnMinutes: number };
const DEFAULT_CONFIG: ProviderConfig = { mode: 'auto', limitMinutes: 9500, warnMinutes: 9000 };

export async function getProviderConfig(): Promise<ProviderConfig> {
  try {
    const row: any = await prisma.liveProviderConfig.findUnique({ where: { id: 1 } });
    if (!row) return { ...DEFAULT_CONFIG };
    const mode = (['auto', 'agora', 'cloudflare'] as const).includes(row.mode) ? row.mode : 'auto';
    return { mode, limitMinutes: Number(row.limitMinutes) || DEFAULT_CONFIG.limitMinutes, warnMinutes: Number(row.warnMinutes) || DEFAULT_CONFIG.warnMinutes };
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

export async function setProviderConfig(patch: Partial<ProviderConfig>): Promise<ProviderConfig> {
  const cur = await getProviderConfig();
  const next: ProviderConfig = {
    mode: patch.mode && ['auto', 'agora', 'cloudflare'].includes(patch.mode) ? patch.mode : cur.mode,
    limitMinutes: clampInt(patch.limitMinutes, 1000, AGORA_FREE_MINUTES * 10, cur.limitMinutes),
    warnMinutes: clampInt(patch.warnMinutes, 500, AGORA_FREE_MINUTES * 10, cur.warnMinutes),
  };
  if (next.warnMinutes > next.limitMinutes) next.warnMinutes = next.limitMinutes;
  await prisma.liveProviderConfig.upsert({ where: { id: 1 }, update: next, create: { id: 1, ...next } });
  return next;
}

function clampInt(v: unknown, min: number, max: number, fallback: number): number {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n) || v === undefined || v === null || v === '') return fallback;
  return Math.min(max, Math.max(min, n));
}

async function usageRow(month: string): Promise<{ agoraSec: number; cloudflareSec: number; warnedAt: Date | null; limitAt: Date | null }> {
  const r: any = await prisma.liveUsageMonth.findUnique({ where: { month } }).catch(() => null);
  return { agoraSec: r?.agoraSec ?? 0, cloudflareSec: r?.cloudflareSec ?? 0, warnedAt: r?.warnedAt ?? null, limitAt: r?.limitAt ?? null };
}

/** Минуты Agora за месяц: наш счёт и отчёт Agora (если есть ключи) — берём большее. */
export async function agoraUsedMinutes(now = new Date()): Promise<{ own: number; reported: number | null; used: number }> {
  const month = monthKey(now);
  const own = Math.round((await usageRow(month)).agoraSec / 60);
  let reported: number | null = null;
  if (agoraUsageConfigured()) {
    try {
      const u = await agoraMonthUsage(month, now);
      reported = u.minutes.total + u.recording.total;
    } catch (err: any) {
      logger.warn({ err: String(err?.message ?? err) }, '[LiveProvider] отчёт Agora недоступен');
    }
  }
  return { own, reported, used: Math.max(own, reported ?? 0) };
}

export type ProviderChoice = { provider: LiveProvider; wanted: LiveProvider; reason: string };

/** Через какую площадку запускать НОВЫЙ эфир. */
export async function chooseProvider(now = new Date()): Promise<ProviderChoice> {
  const cfg = await getProviderConfig();
  let wanted: LiveProvider = 'agora';
  let reason = 'free_minutes';
  if (cfg.mode === 'agora') { wanted = 'agora'; reason = 'manual_agora'; }
  else if (cfg.mode === 'cloudflare') { wanted = 'cloudflare'; reason = 'manual_cloudflare'; }
  else {
    const { used } = await agoraUsedMinutes(now);
    if (used >= cfg.limitMinutes) { wanted = 'cloudflare'; reason = 'limit_reached'; }
  }
  if (wanted === 'cloudflare' && !cloudflareLiveReady()) return { provider: 'agora', wanted, reason: 'cloudflare_not_ready' };
  return { provider: wanted, wanted, reason };
}

/**
 * Пульс ведущего: добавить минуты эфира. participants — ведущий + зрители (+1, если идёт запись).
 * Возвращает добавленные секунды (уже с учётом участников).
 */
export async function recordStreamBeat(
  stream: { provider?: string | null; lastBeatAt?: Date | null },
  participants: number,
  now = new Date(),
): Promise<number> {
  if (!stream.lastBeatAt) return 0;
  const gap = Math.floor((now.getTime() - new Date(stream.lastBeatAt).getTime()) / 1000);
  if (gap <= 0) return 0;
  const sec = Math.min(gap, MAX_BEAT_GAP_SEC) * Math.max(1, Math.floor(participants));
  const month = monthKey(now);
  const field = stream.provider === 'cloudflare' ? 'cloudflareSec' : 'agoraSec';
  try {
    await prisma.liveUsageMonth.upsert({
      where: { month },
      update: { [field]: { increment: sec } },
      create: { month, agoraSec: field === 'agoraSec' ? sec : 0, cloudflareSec: field === 'cloudflareSec' ? sec : 0 },
    });
    if (field === 'agoraSec') await checkAlerts(now);
  } catch (err: any) {
    logger.warn({ err: String(err?.message ?? err) }, '[LiveProvider] минуты не записались');
  }
  return sec;
}

const fmt = (n: number) => Math.round(n).toLocaleString('ru-RU');

/** Порог пройден — одно сообщение за месяц на каждый порог (warnedAt / limitAt). */
export async function checkAlerts(now = new Date()): Promise<'warn' | 'limit' | null> {
  const cfg = await getProviderConfig();
  if (cfg.mode !== 'auto') return null;
  const month = monthKey(now);
  const row = await usageRow(month);
  const { used } = await agoraUsedMinutes(now);
  if (used >= cfg.limitMinutes && !row.limitAt) {
    const claimed = await prisma.liveUsageMonth.updateMany({ where: { month, limitAt: null }, data: { limitAt: now } });
    if (!claimed.count) return null;
    const ready = cloudflareLiveReady();
    const text = ready
      ? `🔴 Эфиры: бесплатные минуты Agora за месяц закончились (${fmt(used)} из ${fmt(AGORA_FREE_MINUTES)}). Новые эфиры теперь идут через Cloudflare Stream Live. Эфир, который сейчас идёт, доиграет на Agora. 1-го числа всё вернётся на Agora.`
      : `🔴 Эфиры: бесплатные минуты Agora за месяц почти закончились (${fmt(used)} из ${fmt(AGORA_FREE_MINUTES)}), но Cloudflare Stream ещё не подключён — эфиры продолжают идти через Agora, дальше платно (~$4 за 1 000 минут).`;
    await notifyOwner('Бесплатные минуты эфиров закончились', text);
    return 'limit';
  }
  if (used >= cfg.warnMinutes && used < cfg.limitMinutes && !row.warnedAt) {
    const claimed = await prisma.liveUsageMonth.updateMany({ where: { month, warnedAt: null }, data: { warnedAt: now } });
    if (!claimed.count) return null;
    const text = `🟡 Эфиры: потрачено ${fmt(used)} из ${fmt(AGORA_FREE_MINUTES)} бесплатных минут Agora за месяц. При ${fmt(cfg.limitMinutes)} новые эфиры сами переключатся на Cloudflare${cloudflareLiveReady() ? '' : ' (сначала его нужно подключить)'}.`;
    await notifyOwner('Бесплатные минуты эфиров заканчиваются', text);
    return 'warn';
  }
  return null;
}

async function notifyOwner(title: string, text: string): Promise<void> {
  logger.info({ title }, '[LiveProvider] уведомление владельцу');
  await Promise.all([
    sendTelegramAdminText(text).catch(() => 0),
    sendPush(alertPhone(), { title, body: text.replace(/^\S+\s/, '').slice(0, 230), data: { type: 'admin' } }).catch(() => undefined),
  ]);
}

/** Всё для карточки «Сервис эфиров» в админке. */
export async function providerStatus(now = new Date()) {
  const month = monthKey(now);
  const [cfg, row, agora, choice] = await Promise.all([getProviderConfig(), usageRow(month), agoraUsedMinutes(now), chooseProvider(now)]);
  const cloudflareMinutes = Math.round(row.cloudflareSec / 60);
  return {
    month,
    mode: cfg.mode,
    limitMinutes: cfg.limitMinutes,
    warnMinutes: cfg.warnMinutes,
    freeMinutes: AGORA_FREE_MINUTES,
    agora: { own: agora.own, reported: agora.reported, used: agora.used, freeLeft: Math.max(0, AGORA_FREE_MINUTES - agora.used) },
    cloudflare: {
      configured: cloudflareStreamConfigured(),
      ready: cloudflareLiveReady(),
      minutes: cloudflareMinutes,
      costUsd: Math.round(((cloudflareMinutes / 1000) * CLOUDFLARE_PRICE_PER_1000) * 100) / 100,
    },
    next: choice,
    warnedAt: row.warnedAt,
    limitAt: row.limitAt,
  };
}
