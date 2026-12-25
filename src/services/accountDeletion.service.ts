/**
 * Удаление аккаунта покупателя по его просьбе (требование Google Play: кнопка в приложении + страница
 * mymarket.kz/delete-account). Что удаляется и что остаётся — ровно как написано на этой странице:
 *  - удаляется: push-токены, код входа, отзывы, чаты с продавцами «Двора» и с поддержкой, подписки на эфиры,
 *    напоминания о корзине;
 *  - остаётся без имени, телефона и адреса: заказы, возвраты, заказы «Двора», подписка «Вау» (налоговый учёт).
 * Владельцу магазина «Двора», креатору и курьеру удаление в приложении не делается — у них есть
 * обязательства (товары, эфиры, выплаты), такие аккаунты удаляем вручную по письму.
 */
import { prisma } from '../db/prisma';
import { logger } from '../utils/logger';

export const DELETED_NAME = 'Удалён';
export const DELETED_PHONE = 'deleted';

/** Номер, записанный в любом виде, совпадает с нормализованным 7XXXXXXXXXX. */
function samePhone(raw: string | null | undefined, phone: string): boolean {
  if (!raw) return false;
  const d = raw.replace(/\D/g, '');
  const n = d.length === 11 && d[0] === '8' ? '7' + d.slice(1) : d.length === 10 ? '7' + d : d;
  return n === phone;
}

export type BusinessRole = 'yard_shop' | 'creator' | 'courier';

/** Есть ли у номера роль, которую нельзя удалить из приложения. */
export async function businessRolesOf(phone: string): Promise<BusinessRole[]> {
  const [shop, creator, courier] = await Promise.all([
    prisma.yardShop.findUnique({ where: { phone } }).catch(() => null),
    prisma.creator.findUnique({ where: { phone } }).catch(() => null),
    prisma.courier.findUnique({ where: { phone } }).catch(() => null),
  ]);
  const roles: BusinessRole[] = [];
  if (shop) roles.push('yard_shop');
  if (creator) roles.push('creator');
  if (courier) roles.push('courier');
  return roles;
}

export interface DeletionReport {
  deleted: Record<string, number>;
  anonymized: Record<string, number>;
}

/** Удаляет и обезличивает данные покупателя. phone — уже нормализованный 7XXXXXXXXXX. */
export async function deleteCustomerAccount(phone: string): Promise<DeletionReport> {
  const last4 = phone.slice(-4);
  const deleted: Record<string, number> = {};
  const anonymized: Record<string, number> = {};
  const count = (r: unknown) => (r && typeof r === 'object' && 'count' in (r as any) ? Number((r as any).count) : 0);

  deleted.pushTokens = count(await prisma.shopCustomerPushToken.deleteMany({ where: { phone } }));
  deleted.pushTokensOld = count(await prisma.pushToken.deleteMany({ where: { phone } }));
  deleted.loginCodes = count(await prisma.shopLoginCode.deleteMany({ where: { phone } }));
  deleted.profile = count(await prisma.shopCustomerProfile.deleteMany({ where: { phone } }));
  deleted.sessions = count(await prisma.shopCustomerSession.deleteMany({ where: { phone } }));
  deleted.reviews = count(await prisma.shopReview.deleteMany({ where: { authorPhone: phone } }));
  deleted.yardFollows = count(await prisma.yardFollow.deleteMany({ where: { phone } }));
  deleted.yardChats = count(await prisma.yardShopMessage.deleteMany({ where: { buyerPhone: phone } }));
  deleted.cartReminders = count(await prisma.cartReminder.deleteMany({ where: { phone } }));
  deleted.productReminders = count(await prisma.productReminder.deleteMany({ where: { phone } }));
  deleted.liveFollows = count(await prisma.liveFollow.deleteMany({ where: { phone } }));
  deleted.liveReminders = count(await prisma.liveReminder.deleteMany({ where: { phone } }));
  // Чаты поддержки: сообщения уходят каскадом вместе с чатом.
  deleted.supportChats = count(await prisma.supportChat.deleteMany({ where: { phone } }));

  anonymized.events = count(await prisma.shopEvent.updateMany({ where: { phone }, data: { phone: null } }));

  // Заказы: телефон мог быть записан в любом виде — ищем по последним цифрам и сверяем точно.
  const orders = (await prisma.shopOrder.findMany({ where: { phone: { contains: last4 } }, select: { id: true, phone: true } })) as { id: string; phone: string }[];
  const orderIds = orders.filter((o) => samePhone(o.phone, phone)).map((o) => o.id);
  anonymized.orders = orderIds.length
    ? count(await prisma.shopOrder.updateMany({
        where: { id: { in: orderIds } },
        data: { customerName: DELETED_NAME, phone: DELETED_PHONE, email: null, street: '', house: '', apartment: null, entrance: null, floor: null, intercom: null, comment: null },
      }))
    : 0;
  anonymized.returns = count(await prisma.shopReturn.updateMany({ where: { customerPhone: phone }, data: { customerName: DELETED_NAME, customerPhone: DELETED_PHONE } }));
  anonymized.yardOrders = count(await prisma.yardOrder.updateMany({
    where: { buyerPhone: phone },
    data: { buyerName: DELETED_NAME, buyerPhone: DELETED_PHONE, address: null, entrance: null, floor: null, apartment: null, intercom: null, lat: null, lng: null },
  }));
  anonymized.memberships = count(await prisma.wowMembership.updateMany({ where: { phone }, data: { phone: DELETED_PHONE, customerName: null } }));

  logger.info({ phone: last4, deleted, anonymized }, '[Account] аккаунт покупателя удалён по его просьбе');
  return { deleted, anonymized };
}
