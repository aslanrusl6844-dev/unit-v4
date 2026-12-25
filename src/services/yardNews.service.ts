import { prisma } from '../db/prisma';
import { logger } from '../utils/logger';
import { sendTelegramAdminText } from '../lib/telegram';
import { sendBroadcast } from './pushBroadcast.service';

/** Подписка на магазин: all — со звуком, quiet — без звука, off — новости только в приложении. */
export const FOLLOW_LEVELS = ['all', 'quiet', 'off'] as const;
export const NEWS_PAGE = 30;
const NEWS_PER_DAY = 10;
const SHIFT = 5 * 3600_000; // в Казахстане один часовой пояс, UTC+5

const local = (now: Date) => new Date(now.getTime() + SHIFT);
export const almatyDayStart = (now = new Date()): Date => { const d = local(now); d.setUTCHours(0, 0, 0, 0); return new Date(d.getTime() - SHIFT); };

/** С 21:00 до 8:00 люди отдыхают: уведомление приходит без звука и вибрации. */
export const isQuietHour = (now = new Date()): boolean => { const h = local(now).getUTCHours(); return h >= 21 || h < 8; };

const minutes = (v: string | null | undefined): number | null => { const m = /^(\d\d):(\d\d)$/.exec(v ?? ''); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
/** Открыт ли магазин: «Закрыто» вручную главнее часов; часы не заданы — открыт; 20:00–02:00 тоже понимаем. */
export function yardOpenNow(shop: { closedNow?: boolean | null; hoursFrom?: string | null; hoursTo?: string | null }, now = new Date()): boolean {
  if (shop.closedNow) return false;
  const a = minutes(shop.hoursFrom), b = minutes(shop.hoursTo);
  if (a === null || b === null || a === b) return true;
  const d = local(now), t = d.getUTCHours() * 60 + d.getUTCMinutes();
  return a < b ? t >= a && t < b : t >= a || t < b;
}

export const canNotifyToday = (shop: { newsPushAt?: Date | null }, now = new Date()): boolean => !shop.newsPushAt || shop.newsPushAt < almatyDayStart(now);

export const newsView = (n: { id: string; title: string; body?: string | null; photo?: string | null; notified?: number; createdAt: Date }) =>
  ({ id: n.id, title: n.title, body: n.body ?? '', photo: n.photo ?? '', notified: n.notified ?? 0, createdAt: n.createdAt });

/** Кому слать: подписчики магазина, кроме «выключено». Одному телефону — одно уведомление. */
async function audience(shopId: string): Promise<{ loud: string[]; quiet: string[] }> {
  const follows = await prisma.yardFollow.findMany({ where: { shopId, level: { in: ['all', 'quiet'] } }, select: { phone: true, level: true } });
  if (!follows.length) return { loud: [], quiet: [] };
  const rows = await prisma.shopCustomerPushToken.findMany({ where: { phone: { in: follows.map((f) => f.phone) } } });
  const level = new Map(follows.map((f) => [f.phone, f.level]));
  const loud = new Set(rows.filter((r) => level.get(r.phone) === 'all').map((r) => r.token));
  return { loud: [...loud], quiet: rows.filter((r) => level.get(r.phone) === 'quiet' && !loud.has(r.token)).map((r) => r.token) };
}

export async function publishNews(
  shop: { id: string; name: string; newsPushAt?: Date | null },
  input: { title: string; body?: string; photo?: string; notify: boolean },
  now = new Date(),
) {
  const day = almatyDayStart(now);
  if (await prisma.yardNews.count({ where: { shopId: shop.id, createdAt: { gte: day } } }) >= NEWS_PER_DAY) return { error: `Не больше ${NEWS_PER_DAY} новостей в день` };
  const row = await prisma.yardNews.create({ data: { shopId: shop.id, title: input.title, body: input.body || null, photo: input.photo || null } });
  // Право на уведомление занимаем одним запросом: два нажатия подряд не отправят два уведомления.
  let notified = false;
  if (input.notify) {
    const got = await prisma.yardShop.updateMany({ where: { id: shop.id, OR: [{ newsPushAt: null }, { newsPushAt: { lt: day } }] }, data: { newsPushAt: now } });
    notified = got.count > 0;
  }
  let sent = 0;
  const night = isQuietHour(now);
  if (notified) {
    const a = await audience(shop.id);
    const groups = night ? [{ tokens: [...new Set([...a.loud, ...a.quiet])], quiet: true }] : [{ tokens: a.loud, quiet: false }, { tokens: a.quiet, quiet: true }];
    for (const g of groups) {
      if (!g.tokens.length) continue;
      const r = await sendBroadcast({
        title: shop.name, body: input.body ? `${input.title}. ${input.body}` : input.title, imageUrl: input.photo || null, tokens: g.tokens, fullText: true,
        data: { type: 'yard_news', shopId: shop.id, ...(g.quiet ? { quiet: '1' } : {}) },
      }).catch((err) => { logger.error({ err }, '[Двор] новость не разослана'); return null; });
      sent += r?.sent ?? 0;
    }
    if (sent) await prisma.yardNews.update({ where: { id: row.id }, data: { notified: sent } });
  }
  void sendTelegramAdminText(`📰 «Двор»: новость магазина ${shop.name}\n${input.title}${input.body ? `\n${input.body}` : ''}\n${notified ? `Уведомление получили: ${sent}` : 'Без уведомления'}`).catch(() => 0);
  return { news: newsView({ ...row, notified: sent } as any), notified, quiet: notified && night, sent, canNotify: notified ? false : canNotifyToday(shop, now) };
}
