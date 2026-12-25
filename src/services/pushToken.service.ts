import { prisma } from '../db/prisma';
import { logger } from '../utils/logger';
import { customerFromToken } from './customerProfile.service';

const JUST_LOGGED_MS = 15 * 60_000;

/**
 * Привязать телефон (устройство) к номеру. На привязанное устройство уходит и код входа, поэтому номеру из
 * запроса не верим: иначе, зная чужой номер, можно подставить своё устройство и получить код на себя.
 * Доказательство — токен входа; старые версии его не шлют, для них — вход с этим номером за последние 15 минут.
 * Без доказательства чужую подтверждённую привязку не меняем, а новую помечаем неподтверждённой: обычные
 * уведомления на неё ходят, коды входа — нет.
 */
export async function savePushToken(phone: string, token: string, authorization?: string): Promise<'ok' | 'foreign' | 'ignored'> {
  const own = await customerFromToken(authorization);
  if (own && own !== phone) return 'foreign';
  let proven = own === phone;
  if (!proven) {
    const fresh = await prisma.shopCustomerSession.findFirst({ where: { phone, createdAt: { gte: new Date(Date.now() - JUST_LOGGED_MS) } }, select: { id: true } });
    proven = !!fresh;
  }
  const old = await prisma.shopCustomerPushToken.findUnique({ where: { phone } });
  if (!proven && old?.trusted && old.token !== token) {
    logger.warn({ phone: phone.slice(-4) }, '[Пуш] чужая привязка без входа отклонена');
    return 'ignored';
  }
  const trusted = proven || (!!old?.trusted && old.token === token);
  await prisma.shopCustomerPushToken.upsert({ where: { phone }, update: { token, trusted }, create: { phone, token, trusted } });
  return 'ok';
}
