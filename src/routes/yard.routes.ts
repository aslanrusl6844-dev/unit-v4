import { Router } from 'express';
import type { NextFunction, Request, Response } from 'express';
import { ownPhoneOf, ownPhoneOnly } from '../middleware/ownPhone';
import { customerFromToken } from '../services/customerProfile.service';
import { announce, mergePending, pendingForOwner } from '../services/ownCabinet.service';
import { savePushToken } from '../services/pushToken.service';
import { isOwnMedia } from '../services/liveGoods';
import { FOLLOW_LEVELS, NEWS_PAGE, canNotifyToday, newsView, publishNews, yardOpenNow } from '../services/yardNews.service';
import { z } from 'zod';
import { put } from '@vercel/blob';
import { prisma } from '../db/prisma';
import { env } from '../config/env';
import { logger } from '../utils/logger';
import { normalizePhone } from './shop.routes';
import { sendPush } from '../services/push.service';
import {
  YARD_RADIUS_OPTIONS,
  yardShopRadius,
  yardParseBuyerRadius,
  YARD_PHONE_VISIBLE_STATUSES,
  YARD_SELLER_DETAIL_STATUSES,
  YARD_PAID_OR_LATER,
  yardAppStatus,
  yardOrderDistance,
  yardDistanceMeters,
  yardShopIsLive,
  generateYardPublicId,
  yardApplyPayment,
  yardApplyAccept,
  yardApplyClose,
  YardTransitionError,
} from '../services/yard.service';

export const yardRouter = Router();

/** Заказ и адрес: номер покупателя в теле — только свой. */
const ownBuyerOnly = (req: Request, res: Response, next: NextFunction) => {
  if (normalizePhone(String(req.body?.buyerPhone ?? '')) !== ownPhoneOf(req)) return res.status(403).json({ error: 'Это можно сделать только со своего номера', reason: 'foreign' });
  next();
};

/**
 * Тот же x-app-key, что и у всего /api/shop/* — «Двор» живёт под тем же
 * приложением покупателя, путь /api/shop/yard/....
 */
yardRouter.use((req, res, next) => {
  if (!env.shopAppKey) {
    return res.status(503).json({ error: 'SHOP_APP_KEY не настроен на сервере — Двор недоступен' });
  }
  const key = req.header('x-app-key');
  if (key !== env.shopAppKey) {
    return res.status(401).json({ error: 'Неверный или отсутствующий заголовок x-app-key' });
  }
  next();
});

// =====================================================================
// Вакансия -> Заявка -> Одобрение -> Кабинет (та же логика, что у вакансии
// курьера: YardInvite/YardApplication зеркалят ShopCourierInvite/
// ShopCourierApplication).
// =====================================================================

/**
 * Вакансия на этот телефон — только она, ничего о чужих. Нет вакансии —
 * пустой ответ (null): в приложении раздел «Двор» для этого номера пустой,
 * кнопки подачи заявки нет.
 */
yardRouter.get('/yard/invite', ownPhoneOnly, async (req, res) => {
  const normalizedPhone = normalizePhone(String(req.query.phone ?? ''));
  if (!normalizedPhone) return res.status(400).json({ error: 'Некорректный номер телефона' });
  try {
    const invite = await prisma.yardInvite.findUnique({ where: { phone: normalizedPhone } });
    res.json(invite ?? null);
  } catch (err: any) {
    logger.error({ err }, '[Yard] GET /yard/invite упал');
    res.status(500).json({ error: 'Не удалось получить вакансию', details: String(err?.message ?? err) });
  }
});

/**
 * Общее видео-инструкция «Как пользоваться» для покупателей — одна ссылка на весь
 * сервер (YardSettings, строка "main"). Без телефона, тот же x-app-key. Нет
 * ссылки — { videoUrl: null }, приложение блок не рисует.
 */
yardRouter.get('/yard/instruction', async (_req, res) => {
  try {
    res.setHeader('Cache-Control', 'no-store');
    const row = await prisma.yardSettings.findUnique({ where: { id: 'main' } });
    res.json({ videoUrl: row?.instructionUrl ?? null });
  } catch (err: any) {
    logger.error({ err }, '[Yard] GET /yard/instruction упал');
    res.status(500).json({ error: 'Не удалось получить видео-инструкцию', details: String(err?.message ?? err) });
  }
});

const applySchema = z.object({
  phone: z.string().min(1),
  shopName: z.string().min(1),
  shopPhoto: z.string().url().optional().nullable(),
  lat: z.number(),
  lng: z.number(),
});

/**
 * Заявка на магазин — без вакансии на этот телефон отвечаем 403. Имя,
 * фамилия и ИИН берутся из вакансии, не из того, что прислал бы заявитель.
 * Одна заявка на телефон: повторная с того же номера, пока ещё pending,
 * обновляет название/фото/точку, решённую заявку задним числом не трогает.
 */
yardRouter.post('/yard/apply', ownPhoneOnly, async (req, res) => {
  const parsed = applySchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Неверные данные', details: parsed.error.flatten() });
  const normalizedPhone = normalizePhone(parsed.data.phone);
  if (!normalizedPhone) return res.status(400).json({ error: 'Некорректный номер телефона' });

  try {
    const invite = await prisma.yardInvite.findUnique({ where: { phone: normalizedPhone } });
    if (!invite) return res.status(403).json({ error: 'На этот телефон нет вакансии — заявка недоступна' });

    const existing = await prisma.yardApplication.findUnique({ where: { phone: normalizedPhone } });
    if (existing) {
      if (existing.status === 'pending') {
        const updated = await prisma.yardApplication.update({
          where: { phone: normalizedPhone },
          data: { shopName: parsed.data.shopName, shopPhoto: parsed.data.shopPhoto ?? null, lat: parsed.data.lat, lng: parsed.data.lng },
        });
        return res.json({ status: updated.status });
      }
      return res.json({ status: existing.status }); // approved/rejected — решение уже принято
    }
    const created = await prisma.yardApplication.create({
      data: {
        phone: normalizedPhone,
        firstName: invite.firstName,
        lastName: invite.lastName,
        iin: invite.iin,
        shopName: parsed.data.shopName,
        shopPhoto: parsed.data.shopPhoto ?? null,
        lat: parsed.data.lat,
        lng: parsed.data.lng,
        status: 'pending',
      },
    });
    res.status(201).json({ status: created.status });
  } catch (err: any) {
    logger.error({ err }, '[Yard] POST /yard/apply упал');
    res.status(500).json({ error: 'Не удалось отправить заявку', details: String(err?.message ?? err) });
  }
});

// Загрузка фото товара двора — x-app-key, не админ. JSON base64.
const yardUploadSchema = z.object({
  kind: z.literal('image'),
  filename: z.string().min(1),
  contentType: z.string().min(1),
  dataBase64: z.string().min(1),
});

yardRouter.post('/yard/upload-photo', ownPhoneOnly, async (req, res) => {
  const parsed = yardUploadSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Неверные данные', details: parsed.error.flatten() });
  if (!env.blobToken) return res.status(501).json({ error: 'Blob не настроен' });
  const { filename, contentType, dataBase64 } = parsed.data;
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(contentType)) {
    return res.status(400).json({ error: `Формат не поддерживается: ${contentType}` });
  }
  try {
    const buffer = Buffer.from(dataBase64, 'base64');
    if (buffer.length > 3 * 1024 * 1024) return res.status(413).json({ error: 'Файл слишком большой' });
    const random = Math.random().toString(36).slice(2, 10);
    const pathname = `yard/items/${random}-${filename.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
    const blob = await put(pathname, buffer, { access: 'public', contentType, token: env.blobToken });
    res.json({ url: blob.url });
  } catch (err: any) {
    logger.error({ err }, '[Yard] Ошибка загрузки фото');
    res.status(500).json({ error: 'Не удалось загрузить фото', details: String(err?.message ?? err) });
  }
});

// Регистрация push-токена.
yardRouter.post('/yard/push-token', async (req, res) => {
  const { phone, token } = req.body ?? {};
  if (!phone || typeof token !== 'string' || !token || token.length > 4096) return res.status(400).json({ error: 'Нужны phone и token' });
  const normalized = normalizePhone(phone);
  if (!normalized) return res.status(400).json({ error: 'Некорректный телефон' });
  try {
    if (await savePushToken(normalized, token, req.header('authorization')) === 'foreign') return res.status(403).json({ error: 'Это можно сделать только со своего номера', reason: 'foreign' });
    res.json({ ok: true });
  } catch (err: any) {
    logger.error({ err }, '[Yard] POST /yard/push-token упал');
    res.status(500).json({ error: 'Не удалось сохранить токен', details: String(err?.message ?? err) });
  }
});

/** Статус заявки по телефону — "none", если заявки нет вовсе. Только по этому номеру, ничего о чужих. */
yardRouter.get('/yard/me', ownPhoneOnly, async (req, res) => {
  const normalizedPhone = normalizePhone(String(req.query.phone ?? ''));
  if (!normalizedPhone) return res.status(400).json({ error: 'Некорректный номер телефона' });
  try {
    const application = await prisma.yardApplication.findUnique({ where: { phone: normalizedPhone } });
    res.json({ status: application?.status ?? 'none' });
  } catch (err: any) {
    logger.error({ err }, '[Yard] GET /yard/me упал');
    res.status(500).json({ error: 'Не удалось получить статус заявки', details: String(err?.message ?? err) });
  }
});

// =====================================================================
// Кабинет и полка — открываются только после одобрения (YardShop создаётся
// исключительно через POST /yard-admin/applications/:id/approve).
// =====================================================================

function parseLatLng(latRaw: unknown, lngRaw: unknown): { lat: number; lng: number } | null {
  const lat = Number(latRaw);
  const lng = Number(lngRaw);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  return { lat, lng };
}

/** Три товара полки для предпросмотра в списке дворов — только активные. */
async function previewItems(shopId: string) {
  return prisma.yardItem.findMany({
    where: { shopId, active: true, archived: false },
    orderBy: { id: 'asc' },
    take: 3,
    select: { name: true, price: true, photo: true },
  });
}

/**
 * Магазины рядом — имя, метры, координаты (точка на карте), 3 товара. БЕЗ телефона.
 * Параметр radius — радиус покупателя в метрах (по умолчанию 500). В ответ
 * попадает магазин, только если расстояние ≤ radius покупателя И ≤ radiusMeters
 * самого магазина: дальше радиуса магазина его не видно, даже при большом radius.
 * Подписка просрочена/магазин выключен — в список не попадает.
 */
yardRouter.get('/yard/nearby', async (req, res) => {
  const point = parseLatLng(req.query.lat, req.query.lng);
  if (!point) return res.status(400).json({ error: 'Некорректные координаты' });
  const buyerRadius = yardParseBuyerRadius(req.query.radius);
  if (buyerRadius === null) return res.status(400).json({ error: 'Некорректный radius (метры, число больше 0)' });

  try {
    const shops = await prisma.yardShop.findMany({});
    const nearby = (shops as Array<{ id: string; name: string; photo: string | null; lat: number; lng: number; active: boolean; paidUntil: Date | null; radiusMeters?: number | null }>)
      .filter((s) => yardShopIsLive(s))
      .map((s) => ({ ...s, meters: yardDistanceMeters(point.lat, point.lng, s.lat, s.lng) }))
      .filter((s) => s.meters <= buyerRadius && s.meters <= yardShopRadius(s))
      .sort((a, b) => a.meters - b.meters);

    const result = await Promise.all(
      nearby.map(async (s) => ({
        id: s.id,
        name: s.name,
        photo: s.photo,
        meters: Math.round(s.meters),
        // Координаты магазина — красная точка на карте покупателя. Только широта и
        // долгота: телефона и прочих данных магазина в списке по-прежнему нет.
        lat: s.lat,
        lng: s.lng,
        open: yardOpenNow(s as any),
        items: await previewItems(s.id),
      })),
    );
    res.json(result);
  } catch (err: any) {
    logger.error({ err }, '[Yard] GET /yard/nearby упал');
    res.status(500).json({ error: 'Не удалось получить список дворов', details: String(err?.message ?? err) });
  }
});

/** Полка одного магазина — только если точка клиента в радиусе этого магазина (radiusMeters). */
yardRouter.get('/yard/shop/:id', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const point = parseLatLng(req.query.lat, req.query.lng);
  if (!point) return res.status(400).json({ error: 'Некорректные координаты' });

  try {
    const shop = await prisma.yardShop.findUnique({ where: { id: req.params.id } });
    if (!shop || !yardShopIsLive(shop)) return res.status(404).json({ error: 'Двор не найден' });
    // Радиус проверяется в списке nearby. Здесь открываем полку.
    const items = await prisma.yardItem.findMany({ where: { shopId: shop.id, active: true, archived: false }, orderBy: { id: 'asc' } });
    // Подписан ли этот покупатель: без входа или со старым токеном просто «нет».
    const phone = await customerFromToken(req.header('authorization')).catch(() => null);
    const [followers, mine] = await Promise.all([
      prisma.yardFollow.count({ where: { shopId: shop.id } }),
      phone ? prisma.yardFollow.findUnique({ where: { shopId_phone: { shopId: shop.id, phone } } }) : null,
    ]);
    res.json({
      id: shop.id,
      name: shop.name,
      photo: shop.photo,
      open: yardOpenNow(shop),
      hoursFrom: shop.hoursFrom ?? null,
      hoursTo: shop.hoursTo ?? null,
      followers,
      follow: mine?.level ?? null,
      distance: Math.round(yardDistanceMeters(point.lat, point.lng, shop.lat, shop.lng)),
      radiusMeters: yardShopRadius(shop),
      bannerUrl: shop.bannerUrl ?? null,
      videoUrl: shop.videoUrl ?? null,
      tickerText: shop.tickerText ?? null,
      items: items.map((i: { id: string; name: string; price: number; stock: number; photo: string | null; category: string | null }) => ({
        id: i.id,
        name: i.name,
        price: i.price,
        stock: i.stock,
        photo: i.photo,
        category: i.category,
      })),
    });
  } catch (err: any) {
    logger.error({ err }, '[Yard] GET /yard/shop/:id упал');
    res.status(500).json({ error: 'Не удалось получить полку', details: String(err?.message ?? err) });
  }
});

const createOrderSchema = z.object({
  shopId: z.string().min(1),
  lat: z.number(),
  lng: z.number(),
  buyerPhone: z.string().min(1),
  // Имя в профиле может быть пустым: заказ всё равно должен создаться (имя — «Покупатель»).
  buyerName: z.string().trim().optional(),
  address: z.string().trim().max(300).optional(),
  // Адрес доставки: подъезд, этаж, квартира, домофон (необязательные; приложение может прислать их
  // следом через POST /yard/order-address).
  entrance: z.string().trim().max(100).optional(),
  floor: z.string().trim().max(100).optional(),
  apartment: z.string().trim().max(100).optional(),
  intercom: z.string().trim().max(100).optional(),
  items: z.array(z.object({ itemId: z.string().min(1), qty: z.number().int().positive() })).min(1),
});

/** Пустая строка -> null, undefined -> не трогать. */
function cleanAddressPart(v: string | null | undefined): string | null | undefined {
  if (v === undefined) return undefined;
  const t = (v ?? '').trim();
  return t === '' ? null : t;
}

/**
 * Создание заказа — остаток НЕ списываем (только при подтверждении оплаты).
 * Телефон магазина в ответ не кладём. У покупателя кнопки отмены нет —
 * эндпоинта на отмену заказа в этом файле намеренно нет.
 */
yardRouter.post('/yard/orders', ownPhoneOnly, ownBuyerOnly, async (req, res) => {
  // Каждая попытка оформить заказ оставляет след в логах: раньше сбой был тихим и «заказа нет» нельзя было объяснить.
  const reject = (status: number, reason: string, extra: Record<string, unknown> = {}) => {
    logger.warn({ status, reason, ...extra }, '[Yard] POST /yard/orders отклонён');
    return status;
  };
  const parsed = createOrderSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(reject(400, 'неверные данные', { fields: Object.keys(parsed.error.flatten().fieldErrors) })).json({ error: 'Неверные данные', details: parsed.error.flatten() });
  }

  const normalizedPhone = normalizePhone(parsed.data.buyerPhone);
  if (!normalizedPhone) return res.status(reject(400, 'некорректный телефон')).json({ error: 'Некорректный номер телефона' });
  logger.info({ shopId: parsed.data.shopId, buyer: normalizedPhone.slice(-4), lines: parsed.data.items.length, pointKnown: !(parsed.data.lat === 0 && parsed.data.lng === 0) }, '[Yard] POST /yard/orders получен');

  try {
    const shop = await prisma.yardShop.findUnique({ where: { id: parsed.data.shopId } });
    if (!shop || !yardShopIsLive(shop)) return res.status(reject(404, 'двор не найден или не активен', { shopId: parsed.data.shopId })).json({ error: 'Двор не найден' });
    if (!yardOpenNow(shop)) return res.status(reject(409, 'магазин закрыт', { shopId: shop.id })).json({ error: 'Магазин сейчас закрыт' });
    // Точка покупателя 0,0 — приложение не знает местоположение (геолокация выключена): заказ не
    // отклоняем и расстояние не считаем. Реальная точка вне радиуса магазина по-прежнему отклоняется.
    const pointUnknown = parsed.data.lat === 0 && parsed.data.lng === 0;
    const shopRadius = yardShopRadius(shop);
    if (!pointUnknown) {
      const distance = yardDistanceMeters(parsed.data.lat, parsed.data.lng, shop.lat, shop.lng);
      if (distance > shopRadius) return res.status(reject(403, 'вне радиуса', { distance: Math.round(distance), shopRadius })).json({ error: `Вы вне радиуса ${shopRadius} м от этого двора` });
    }

    const itemIds = parsed.data.items.map((i) => i.itemId);
    const shelfItems = await prisma.yardItem.findMany({ where: { id: { in: itemIds }, shopId: shop.id, active: true, archived: false } });
    const shelfById = new Map(shelfItems.map((i: { id: string }) => [i.id, i]));

    const orderItemsData: Array<{ itemId: string; name: string; price: number; qty: number }> = [];
    for (const line of parsed.data.items) {
      const shelfItem = shelfById.get(line.itemId) as { id: string; name: string; price: number; stock: number } | undefined;
      if (!shelfItem) return res.status(reject(400, 'товар не найден на полке', { itemId: line.itemId })).json({ error: `Товар ${line.itemId} не найден на этой полке` });
      if (shelfItem.stock < line.qty) return res.status(reject(400, 'не хватает на полке', { itemId: line.itemId, stock: shelfItem.stock, qty: line.qty })).json({ error: `На полке недостаточно «${shelfItem.name}»` });
      orderItemsData.push({ itemId: shelfItem.id, name: shelfItem.name, price: shelfItem.price, qty: line.qty });
    }
    const total = orderItemsData.reduce((sum, i) => sum + i.price * i.qty, 0);
    const publicId = await generateYardPublicId();

    const order = await prisma.yardOrder.create({
      data: {
        publicId,
        shopId: shop.id,
        buyerPhone: normalizedPhone,
        buyerName: parsed.data.buyerName || 'Покупатель',
        address: cleanAddressPart(parsed.data.address) ?? null,
        entrance: cleanAddressPart(parsed.data.entrance) ?? null,
        floor: cleanAddressPart(parsed.data.floor) ?? null,
        apartment: cleanAddressPart(parsed.data.apartment) ?? null,
        intercom: cleanAddressPart(parsed.data.intercom) ?? null,
        lat: pointUnknown ? null : parsed.data.lat,
        lng: pointUnknown ? null : parsed.data.lng,
        total,
        status: 'waiting_payment',
        items: { create: orderItemsData },
      },
      include: { items: true },
    });
    logger.info({ orderId: order.id, publicId: order.publicId, total: order.total }, '[Yard] Заказ создан');
    res.status(201).json({
      id: order.id,
      publicId: order.publicId,
      status: order.status,
      total: order.total,
      items: order.items,
      shop: { id: shop.id, name: shop.name },
    });
  } catch (err: any) {
    logger.error({ err }, '[Yard] POST /yard/orders упал');
    res.status(500).json({ error: 'Не удалось создать заказ', details: String(err?.message ?? err) });
  }
});

function toBuyerOrderDto(order: any) {
  const phoneVisible = YARD_PHONE_VISIBLE_STATUSES.includes(order.status);
  return {
    id: order.id,
    publicId: order.publicId,
    status: order.status,
    total: order.total,
    createdAt: order.createdAt,
    paidAt: order.paidAt ?? null,
    items: order.items,
    shop: {
      id: order.shop.id,
      name: order.shop.name,
      phone: phoneVisible ? order.shop.phone : null,
    },
  };
}

/** Заказы покупателя — только его собственные, по телефону. Чужой номер чужой полки не видит. */
yardRouter.get('/yard/orders', ownPhoneOnly, async (req, res) => {
  const normalizedPhone = normalizePhone(String(req.query.phone ?? ''));
  if (!normalizedPhone) return res.status(400).json({ error: 'Некорректный номер телефона' });

  try {
    const orders = await prisma.yardOrder.findMany({
      where: { buyerPhone: normalizedPhone },
      include: { items: true, shop: true },
      orderBy: { createdAt: 'desc' },
    });
    res.json(orders.map(toBuyerOrderDto));
  } catch (err: any) {
    logger.error({ err }, '[Yard] GET /yard/orders упал');
    res.status(500).json({ error: 'Не удалось получить заказы', details: String(err?.message ?? err) });
  }
});

const orderAddressSchema = z.object({
  orderId: z.string().min(1),
  phone: z.string().min(1),
  address: z.string().trim().max(300).optional(),
  entrance: z.string().trim().max(100).optional(),
  floor: z.string().trim().max(100).optional(),
  apartment: z.string().trim().max(100).optional(),
  intercom: z.string().trim().max(100).optional(),
  // Точка на карте 2ГИС (подъезд) — для маршрута курьера.
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
});

/**
 * Адрес доставки к заказу — присылает покупатель следом за заказом (улица и дом, подъезд,
 * этаж, квартира, домофон). Только покупатель этого заказа и только пока заказ не закрыт.
 * Меняются лишь присланные поля; пустая строка очищает поле.
 */
yardRouter.post('/yard/order-address', ownPhoneOnly, async (req, res) => {
  const parsed = orderAddressSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Неверные данные', details: parsed.error.flatten() });
  const phone = normalizePhone(parsed.data.phone);
  if (!phone) return res.status(400).json({ error: 'Некорректный номер телефона' });
  try {
    const order = await prisma.yardOrder.findUnique({ where: { id: parsed.data.orderId } });
    if (!order) return res.status(404).json({ error: 'Заказ не найден' });
    if (order.buyerPhone !== phone) return res.status(403).json({ error: 'Адрес может добавить только покупатель этого заказа' });
    if (['done', 'no_payment', 'not_picked', 'out_of_stock'].includes(order.status)) {
      return res.status(409).json({ error: 'Заказ уже закрыт' });
    }
    const data: Record<string, string | number | null> = {};
    for (const key of ['address', 'entrance', 'floor', 'apartment', 'intercom'] as const) {
      const v = cleanAddressPart(parsed.data[key]);
      if (v !== undefined) data[key] = v;
    }
    if (parsed.data.lat !== undefined && parsed.data.lng !== undefined) { data.lat = parsed.data.lat; data.lng = parsed.data.lng; }
    if (Object.keys(data).length === 0) return res.status(400).json({ error: 'Нет полей адреса' });
    await prisma.yardOrder.update({ where: { id: order.id }, data });
    res.json({ ok: true });
  } catch (err: any) {
    logger.error({ err }, '[Yard] POST /yard/order-address упал');
    res.status(500).json({ error: 'Не удалось сохранить адрес', details: String(err?.message ?? err) });
  }
});

/**
 * Заказ целиком — для покупателя и для продавца (по телефону). Накладная для продавца:
 * номер и имя покупателя, адрес (улица, подъезд, этаж, квартира, домофон), расстояние от
 * магазина и радиус магазина — адрес и расстояние только с «Оплачено». Телефон магазина
 * покупателю — только с «Принял», как и в списке заказов.
 */
function toOrderDetailDto(order: any, role: 'buyer' | 'seller') {
  const showAddress = role === 'buyer' || YARD_SELLER_DETAIL_STATUSES.includes(order.status);
  return {
    id: order.id,
    publicId: order.publicId,
    status: yardAppStatus(order.status),
    serverStatus: order.status,
    total: order.total,
    createdAt: order.createdAt,
    paidAt: order.paidAt ?? null,
    shopId: order.shopId,
    shopName: order.shop.name,
    shop: {
      id: order.shop.id,
      name: order.shop.name,
      phone: role === 'seller' || YARD_PHONE_VISIBLE_STATUSES.includes(order.status) ? order.shop.phone : null,
    },
    buyerName: order.buyerName,
    buyerPhone: order.buyerPhone,
    address: showAddress ? order.address ?? null : null,
    entrance: showAddress ? order.entrance ?? null : null,
    floor: showAddress ? order.floor ?? null : null,
    apartment: showAddress ? order.apartment ?? null : null,
    intercom: showAddress ? order.intercom ?? null : null,
    distanceMeters: showAddress ? yardOrderDistance(order, order.shop) : null,
    shopRadiusMeters: yardShopRadius(order.shop),
    items: (order.items ?? []).map((i: any) => ({ id: i.id, itemId: i.itemId, name: i.name, price: i.price, qty: i.qty })),
    messages: (order.messages ?? []).map((m: any) => ({
      id: m.id, from: m.from, text: m.text, imageUrl: m.imageUrl, createdAt: m.createdAt,
    })),
  };
}

yardRouter.get('/yard/orders/:id', ownPhoneOnly, async (req, res) => {
  const phone = normalizePhone(String(req.query.phone ?? ''));
  if (!phone) return res.status(400).json({ error: 'Некорректный номер телефона' });
  try {
    const order = await prisma.yardOrder.findUnique({
      where: { id: req.params.id },
      include: { items: true, shop: true, messages: { orderBy: { createdAt: 'asc' } } },
    });
    if (!order) return res.status(404).json({ error: 'Заказ не найден' });
    const isSeller = phone === order.shop.phone;
    if (!isSeller && phone !== order.buyerPhone) return res.status(403).json({ error: 'Этот номер не участвует в заказе' });
    res.json(toOrderDetailDto(order, isSeller ? 'seller' : 'buyer'));
  } catch (err: any) {
    logger.error({ err }, '[Yard] GET /yard/orders/:id упал');
    res.status(500).json({ error: 'Не удалось получить заказ', details: String(err?.message ?? err) });
  }
});

/** Определяет, какая сторона заказа шлёт сообщение — покупатель или магазин. */
async function resolveYardParty(orderId: string, phone: string): Promise<'buyer' | 'shop' | null> {
  const order = await prisma.yardOrder.findUnique({ where: { id: orderId }, include: { shop: true } });
  if (!order) return null;
  const normalized = normalizePhone(phone);
  if (!normalized) return null;
  if (normalized === order.buyerPhone) return 'buyer';
  if (normalized === order.shop.phone) return 'shop';
  return null;
}

const receiptSchema = z.object({ phone: z.string().min(1), imageUrl: z.string().url() });

/** Скрин чека в чат заказа — от любой из двух сторон, чужой номер отклоняем. */
yardRouter.post('/yard/orders/:id/receipt', ownPhoneOnly, async (req, res) => {
  const parsed = receiptSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Неверные данные', details: parsed.error.flatten() });
  try {
    const from = await resolveYardParty(req.params.id, parsed.data.phone);
    if (!from) return res.status(403).json({ error: 'Этот номер не участвует в заказе' });
    const message = await prisma.yardMessage.create({
      data: { orderId: req.params.id, from, imageUrl: parsed.data.imageUrl },
    });
    res.status(201).json(message);
  } catch (err: any) {
    logger.error({ err }, '[Yard] POST /yard/orders/:id/receipt упал');
    res.status(500).json({ error: 'Не удалось отправить скрин чека', details: String(err?.message ?? err) });
  }
});

const messageSchema = z.object({ phone: z.string().min(1), text: z.string().min(1).max(1000) });

/** Сообщение в чат заказа — чат только внутри заказа, не публично. */
yardRouter.post('/yard/orders/:id/message', ownPhoneOnly, async (req, res) => {
  const parsed = messageSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Неверные данные', details: parsed.error.flatten() });
  try {
    const from = await resolveYardParty(req.params.id, parsed.data.phone);
    if (!from) return res.status(403).json({ error: 'Этот номер не участвует в заказе' });
    const message = await prisma.yardMessage.create({
      data: { orderId: req.params.id, from, text: parsed.data.text },
    });
    res.status(201).json(message);
  } catch (err: any) {
    logger.error({ err }, '[Yard] POST /yard/orders/:id/message упал');
    res.status(500).json({ error: 'Не удалось отправить сообщение', details: String(err?.message ?? err) });
  }
});

// =====================================================================
// Чат магазина БЕЗ заказа. Клиент пишет магазину до покупки, продавец
// отвечает. Ветка переписки = (магазин, телефон клиента). Каждый пишет и
// читает только со своего телефона; чужой магазин и чужие ветки не читаются.
// Телефон магазина в ответах не отдаётся никогда. Заказы, полки и
// существующий чат ЗАКАЗА (YardMessage) не затрагиваются.
// =====================================================================

const shopMessageSchema = z.object({
  shopId: z.string().min(1),
  buyerPhone: z.string().min(1),
  // Кто пишет. Не передан — пишет сам клиент (phone = buyerPhone). Продавец
  // передаёт свой телефон, а в buyerPhone — клиента, которому отвечает.
  phone: z.string().min(1).optional(),
  text: z.string().max(1000).optional(),
  imageUrl: z.string().url().optional(),
});

/**
 * Написать магазину / ответить клиенту. Клиент пишет в живой магазин (подписка
 * действует). Продавец отвечает только в ветку, где клиент уже писал первым —
 * по этому методу нельзя написать на произвольный номер.
 */
yardRouter.post('/yard/shops/:id/messages', ownPhoneOnly, async (req, res) => {
  const parsed = shopMessageSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Неверные данные', details: parsed.error.flatten() });
  if (parsed.data.shopId !== req.params.id) return res.status(400).json({ error: 'shopId в теле не совпадает с адресом' });

  const buyerPhone = normalizePhone(parsed.data.buyerPhone);
  if (!buyerPhone) return res.status(400).json({ error: 'Некорректный номер клиента' });
  const senderPhone = ownPhoneOf(req);
  if (!senderPhone) return res.status(400).json({ error: 'Некорректный номер отправителя' });
  const text = parsed.data.text?.trim() || null;
  const imageUrl = parsed.data.imageUrl ?? null;
  if (!text && !imageUrl) return res.status(400).json({ error: 'Нужен text или imageUrl' });

  try {
    const shop = await prisma.yardShop.findUnique({ where: { id: req.params.id } });
    if (!shop) return res.status(404).json({ error: 'Двор не найден' });

    let from: 'buyer' | 'shop';
    if (senderPhone === shop.phone) {
      if (buyerPhone === shop.phone) return res.status(400).json({ error: 'Укажите номер клиента, которому отвечаете' });
      from = 'shop';
    } else if (senderPhone === buyerPhone) {
      if (!yardShopIsLive(shop)) return res.status(404).json({ error: 'Двор не найден' });
      from = 'buyer';
    } else {
      return res.status(403).json({ error: 'Писать можно только со своего номера' });
    }

    const message = await prisma.yardShopMessage.create({
      data: { shopId: shop.id, buyerPhone, from, text, imageUrl },
    });
    // Push только получателю. Нормализуем оба телефона.
    const shopPhoneNorm = normalizePhone(shop.phone) || shop.phone;
    const buyerPhoneNorm = normalizePhone(buyerPhone) || buyerPhone;
    const recipient = from === 'buyer' ? shopPhoneNorm : buyerPhoneNorm;
    const senderName = from === 'buyer' ? 'Покупатель' : (shop.name || 'Магазин');
    logger.info({ from, recipient, shopPhone: shop.phone, buyerPhone }, '[Yard] Пуш: отправляю');
    sendPush(recipient, { title: senderName, body: (text ?? '').slice(0, 100), data: { shopId: shop.id, type: 'chat' } })
      .then(() => logger.info({ recipient }, '[Yard] Пуш отправлен'))
      .catch((err) => logger.error({ err, recipient }, '[Yard] Пуш не ушёл'));
    res.status(201).json({ id: message.id, from: message.from, text: message.text, imageUrl: message.imageUrl, createdAt: message.createdAt });
  } catch (err: any) {
    logger.error({ err }, '[Yard] POST /yard/shops/:id/messages упал');
    res.status(500).json({ error: 'Не удалось отправить сообщение', details: String(err?.message ?? err) });
  }
});

/**
 * Читать переписку. ?phone= — кто читает (обязателен). Клиент видит только
 * свою ветку с этим магазином. Продавец (phone = телефон магазина) видит
 * входящие своего магазина: всю переписку или одну ветку, если указан
 * ?buyerPhone=. Чужой магазин и чужие ветки — 403.
 */
yardRouter.get('/yard/shops/:id/messages', ownPhoneOnly, async (req, res) => {
  const reader = normalizePhone(String(req.query.phone ?? ''));
  if (!reader) return res.status(400).json({ error: 'Укажите свой номер телефона (phone)' });
  const buyerQuery = req.query.buyerPhone ? normalizePhone(String(req.query.buyerPhone)) : null;
  if (req.query.buyerPhone && !buyerQuery) return res.status(400).json({ error: 'Некорректный номер клиента' });

  try {
    const shop = await prisma.yardShop.findUnique({ where: { id: req.params.id } });
    if (!shop) return res.status(404).json({ error: 'Двор не найден' });

    const isSeller = reader === shop.phone;
    if (!isSeller) {
      if (buyerQuery && buyerQuery !== reader) return res.status(403).json({ error: 'Чужая переписка недоступна' });
      if (!yardShopIsLive(shop)) return res.status(404).json({ error: 'Двор не найден' });
    }

    const where = isSeller
      ? { shopId: shop.id, ...(buyerQuery ? { buyerPhone: buyerQuery } : {}) }
      : { shopId: shop.id, buyerPhone: reader };
    const latest = await prisma.yardShopMessage.findMany({ where, orderBy: { createdAt: 'desc' }, take: 50 });
    const messages = [...latest].reverse();

    res.json(
      messages.map((m: any) => ({
        id: m.id,
        from: m.from,
        text: m.text,
        imageUrl: m.imageUrl,
        createdAt: m.createdAt,
        // Продавцу нужно знать, чья это ветка; клиент и так знает, что это его.
        ...(isSeller ? { buyerPhone: m.buyerPhone } : {}),
      })),
    );
  } catch (err: any) {
    logger.error({ err }, '[Yard] GET /yard/shops/:id/messages упал');
    res.status(500).json({ error: 'Не удалось получить сообщения', details: String(err?.message ?? err) });
  }
});

/**
 * Кабинет «Я магазин» — по телефону. YardShop существует ТОЛЬКО после
 * одобрения заявки (создаётся в POST /yard-admin/applications/:id/approve)
 * — до одобрения здесь просто shop:null, не ошибка. Заказы отдаём с
 * телефоном покупателя ТОЛЬКО с accepted и дальше — симметрично покупателю.
 */
/*
 * Профиль магазина двора из кабинета продавца: фото (аватар), название, номер Kaspi.
 * Раньше приложение хранило их в старом бэкенде Rork — после переезда эти адреса
 * отвечали 404 («Cannot POST /api/shop/yard/shop-photo»). Теперь — в YardShop.
 * Владельца узнаём по токену входа. Фото и название меняются сразу, номер Kaspi ждёт «Одобрить».
 */
const shopProfileSchema = z.object({
  shopId: z.string().min(1).max(64),
  phone: z.string().max(32).optional(),
});

async function shopForProfileEdit(req: Request): Promise<{ shop?: any; status?: number; error?: string }> {
  const parsed = shopProfileSchema.safeParse(req.body);
  if (!parsed.success) return { status: 400, error: 'Неверные данные' };
  const shop = await prisma.yardShop.findUnique({ where: { id: parsed.data.shopId } });
  if (!shop) return { status: 404, error: 'Магазин не найден' };
  if (shop.phone !== ownPhoneOf(req)) return { status: 403, error: 'Это не ваш магазин' };
  return { shop };
}

yardRouter.post('/yard/shop-photo', ownPhoneOnly, async (req, res) => {
  const photo = typeof req.body?.photo === 'string' ? req.body.photo.trim() : '';
  if (photo && !/^https:\/\/\S+$/i.test(photo)) return res.status(400).json({ error: 'Нужна ссылка https на фото' });
  try {
    const r = await shopForProfileEdit(req);
    if (!r.shop) return res.status(r.status!).json({ error: r.error });
    await prisma.yardShop.update({ where: { id: r.shop.id }, data: { photo: photo || null } });
    res.json({ ok: true, photo: photo || null });
  } catch (err: any) {
    logger.error({ err }, '[Yard] POST /yard/shop-photo упал');
    res.status(500).json({ error: 'Не удалось сохранить фото' });
  }
});

yardRouter.post('/yard/shop-name', ownPhoneOnly, async (req, res) => {
  const name = typeof req.body?.name === 'string' ? req.body.name.trim().replace(/\s+/g, ' ') : '';
  if (name.length < 2 || name.length > 60) return res.status(400).json({ error: 'Название — от 2 до 60 символов' });
  try {
    const r = await shopForProfileEdit(req);
    if (!r.shop) return res.status(r.status!).json({ error: r.error });
    await prisma.yardShop.update({ where: { id: r.shop.id }, data: { name } });
    res.json({ ok: true, name });
  } catch (err: any) {
    logger.error({ err }, '[Yard] POST /yard/shop-name упал');
    res.status(500).json({ error: 'Не удалось сохранить название' });
  }
});

yardRouter.post('/yard/shop-kaspi', ownPhoneOnly, async (req, res) => {
  const kaspi = normalizePhone(String(req.body?.kaspi ?? ''));
  const clean = (v: unknown) => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').slice(0, 40) : '');
  if (!kaspi) return res.status(400).json({ error: 'Номер Kaspi — телефон, например +7 777 123 45 67' });
  try {
    const r = await shopForProfileEdit(req);
    if (!r.shop) return res.status(r.status!).json({ error: r.error });
    const set: Record<string, string> = {};
    if (kaspi !== r.shop.kaspi) set.kaspi = kaspi;
    const payeeName = clean(req.body?.payeeName), payeeSurname = clean(req.body?.payeeSurname);
    if (payeeName && payeeName !== r.shop.payeeName) set.payeeName = payeeName;
    if (payeeSurname && payeeSurname !== r.shop.payeeSurname) set.payeeSurname = payeeSurname;
    if (!Object.keys(set).length) return res.json({ ok: true, sent: false, pending: pendingForOwner(r.shop) });
    const saved = await prisma.yardShop.update({ where: { id: r.shop.id }, data: { pendingChanges: mergePending(r.shop, set) as any } });
    await announce('yard', saved as any);
    res.json({ ok: true, sent: true, pending: pendingForOwner(saved as any) });
  } catch (err: any) {
    logger.error({ err }, '[Yard] POST /yard/shop-kaspi упал');
    res.status(500).json({ error: 'Не удалось сохранить номер Kaspi' });
  }
});

/** Номер Kaspi магазина для перевода: {kaspi, name, surname}; не задан — {kaspi:null}. */
yardRouter.get('/yard/shop-kaspi', async (req, res) => {
  const shopId = String(req.query.shopId ?? '').slice(0, 64);
  if (!shopId) return res.status(400).json({ error: 'Нужен shopId' });
  const shop = await prisma.yardShop.findUnique({ where: { id: shopId }, select: { kaspi: true, payeeName: true, payeeSurname: true } }).catch(() => null);
  res.json({ kaspi: shop?.kaspi ?? null, name: shop?.payeeName ?? '', surname: shop?.payeeSurname ?? '' });
});

/** Фото всех активных магазинов: {photos:{shopId:url}}. */
yardRouter.get('/yard/shop-photos', async (_req, res) => {
  const rows = await prisma.yardShop.findMany({ where: { archived: false, photo: { not: null } }, select: { id: true, photo: true } }).catch(() => []);
  res.json({ photos: Object.fromEntries((rows as any[]).filter((r) => r.photo).map((r) => [r.id, r.photo])) });
});

/** Названия всех активных магазинов: {names:{shopId:name}}. */
yardRouter.get('/yard/shop-names', async (_req, res) => {
  const rows = await prisma.yardShop.findMany({ where: { archived: false }, select: { id: true, name: true } }).catch(() => []);
  res.json({ names: Object.fromEntries((rows as any[]).map((r) => [r.id, r.name])) });
});

yardRouter.get('/yard/mine', ownPhoneOnly, async (req, res) => {
  const normalizedPhone = normalizePhone(String(req.query.phone ?? ''));
  if (!normalizedPhone) return res.status(400).json({ error: 'Некорректный номер телефона' });

  try {
    const shop = await prisma.yardShop.findUnique({ where: { phone: normalizedPhone } });
    if (!shop) return res.json({ shop: null, items: [], orders: [] });

    const [followers, news] = await Promise.all([
      prisma.yardFollow.count({ where: { shopId: shop.id } }),
      prisma.yardNews.findMany({ where: { shopId: shop.id, hidden: false }, orderBy: { createdAt: 'desc' }, take: NEWS_PAGE }),
    ]);
    const { pendingChanges: _pending, newsPushAt: _pushed, ...shopView } = shop as any;
    const [items, orders] = await Promise.all([
      prisma.yardItem.findMany({ where: { shopId: shop.id }, orderBy: { id: 'asc' } }),
      prisma.yardOrder.findMany({ where: { shopId: shop.id }, include: { items: true }, orderBy: { createdAt: 'desc' } }),
    ]);

    res.json({
      shop: { ...shopView, open: yardOpenNow(shop) },
      followers,
      news: news.map(newsView),
      canNotify: canNotifyToday(shop),
      pending: pendingForOwner(shop as any),
      items,
      orders: orders.map((o: any) => {
        // Накладная: адрес, подъезд, этаж, квартира, домофон и расстояние — сразу после «Оплачено».
        // Номер покупателя — с самого начала (он и так виден продавцу в чате), по нему приложение
        // находит заказ для «Подтвердить оплату».
        const details = YARD_SELLER_DETAIL_STATUSES.includes(o.status);
        return {
          id: o.id,
          publicId: o.publicId,
          status: yardAppStatus(o.status),
          serverStatus: o.status,
          total: o.total,
          createdAt: o.createdAt,
          paidAt: o.paidAt ?? null,
          items: o.items,
          buyerName: o.buyerName,
          buyerPhone: o.buyerPhone,
          address: details ? o.address ?? null : null,
          entrance: details ? o.entrance ?? null : null,
          floor: details ? o.floor ?? null : null,
          apartment: details ? o.apartment ?? null : null,
          intercom: details ? o.intercom ?? null : null,
          distanceMeters: details ? yardOrderDistance(o, shop) : null,
          shopRadiusMeters: yardShopRadius(shop),
        };
      }),
    });
  } catch (err: any) {
    logger.error({ err }, '[Yard] GET /yard/mine упал');
    res.status(500).json({ error: 'Не удалось получить кабинет', details: String(err?.message ?? err) });
  }
});

const httpUrl = z
  .string()
  .trim()
  .max(2000)
  .refine((v) => v === '' || /^https?:\/\//i.test(v), 'Ссылка должна начинаться с http:// или https://')
  .nullable()
  .optional();

const hour = z.string().trim().regex(/^(([01]\d|2[0-3]):[0-5]\d)?$/, 'Время в формате 08:00').nullable().optional();
const mineSettingsSchema = z.object({
  phone: z.string().min(1),
  radiusMeters: z.number().refine((v) => (YARD_RADIUS_OPTIONS as readonly number[]).includes(v), `Радиус: ${YARD_RADIUS_OPTIONS.join(', ')} м`).optional(),
  bannerUrl: httpUrl,
  videoUrl: httpUrl,
  tickerText: z.string().trim().max(300).nullable().optional(),
  closedNow: z.boolean().optional(),
  hoursFrom: hour,
  hoursTo: hour,
});

/**
 * Настройки магазина в кабинете: радиус (200 / 300 / 500 / 1000 м), баннер,
 * видео и бегущая строка. Только владелец (по телефону) и только после
 * одобрения. Меняется лишь то, что прислали; '' или null очищают баннер/видео/
 * строку (радиус очистить нельзя — он всегда один из четырёх).
 */
yardRouter.post('/yard/mine/settings', ownPhoneOnly, async (req, res) => {
  const parsed = mineSettingsSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Неверные данные', details: parsed.error.flatten() });
  const normalizedPhone = normalizePhone(parsed.data.phone);
  if (!normalizedPhone) return res.status(400).json({ error: 'Некорректный номер телефона' });
  const { phone: _phone, ...fields } = parsed.data;
  if (Object.values(fields).every((v) => v === undefined)) return res.status(400).json({ error: 'Нет полей для изменения' });

  try {
    const shop = await prisma.yardShop.findUnique({ where: { phone: normalizedPhone } });
    if (!shop) return res.status(404).json({ error: 'Заявка ещё не одобрена — настройки недоступны' });
    const blank = (v: string | null | undefined) => (v === undefined ? undefined : v === null || v.trim() === '' ? null : v.trim());
    const data: Record<string, unknown> = {};
    if (fields.radiusMeters !== undefined) data.radiusMeters = fields.radiusMeters;
    if (fields.closedNow !== undefined) data.closedNow = fields.closedNow;
    for (const k of ['bannerUrl', 'videoUrl', 'tickerText', 'hoursFrom', 'hoursTo'] as const) {
      const v = blank(fields[k]);
      if (v !== undefined) data[k] = v;
    }
    const updated = await prisma.yardShop.update({ where: { id: shop.id }, data });
    res.json({
      id: updated.id,
      radiusMeters: yardShopRadius(updated),
      bannerUrl: updated.bannerUrl ?? null,
      videoUrl: updated.videoUrl ?? null,
      tickerText: updated.tickerText ?? null,
      closedNow: !!updated.closedNow,
      hoursFrom: updated.hoursFrom ?? null,
      hoursTo: updated.hoursTo ?? null,
      open: yardOpenNow(updated),
    });
  } catch (err: any) {
    logger.error({ err }, '[Yard] POST /yard/mine/settings упал');
    res.status(500).json({ error: 'Не удалось сохранить настройки', details: String(err?.message ?? err) });
  }
});

const mineItemSchema = z.object({
  phone: z.string().min(1),
  id: z.string().optional(),
  name: z.string().min(1),
  price: z.number().nonnegative(),
  stock: z.number().int().nonnegative(),
  photo: z.string().url().optional().nullable(),
  active: z.boolean().optional().default(true),
  // Категория — свободная строка, фиксированного списка нет. Не передали
  // (undefined) — при правке старое значение остаётся; пустая строка/null — сброс.
  category: z.string().max(100).optional().nullable(),
});

/**
 * Добавить/поправить одну позицию полки — только владелец (по телефону),
 * и только если его YardShop уже существует (а значит, заявка одобрена).
 * До одобрения товары грузить нельзя — 404 по тому же принципу, что и у
 * курьера до одобрения заявки.
 */
yardRouter.post('/yard/mine/items', ownPhoneOnly, async (req, res) => {
  const parsed = mineItemSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Неверные данные', details: parsed.error.flatten() });
  const normalizedPhone = normalizePhone(parsed.data.phone);
  if (!normalizedPhone) return res.status(400).json({ error: 'Некорректный номер телефона' });

  try {
    const shop = await prisma.yardShop.findUnique({ where: { phone: normalizedPhone } });
    if (!shop) return res.status(404).json({ error: 'Заявка ещё не одобрена — товары грузить нельзя' });

    const itemData = {
      name: parsed.data.name,
      price: parsed.data.price,
      stock: parsed.data.stock,
      photo: parsed.data.photo ?? null,
      active: parsed.data.active,
    };

    const categoryProvided = parsed.data.category !== undefined;
    const category = (parsed.data.category ?? '').trim() || null;

    if (parsed.data.id) {
      const existing = await prisma.yardItem.findUnique({ where: { id: parsed.data.id } });
      if (!existing || existing.shopId !== shop.id) return res.status(404).json({ error: 'Товар не найден на вашей полке' });
      const updated = await prisma.yardItem.update({
        where: { id: parsed.data.id },
        data: { ...itemData, ...(categoryProvided ? { category } : {}) },
      });
      return res.json(updated);
    }
    const created = await prisma.yardItem.create({ data: { ...itemData, category, shopId: shop.id } });
    res.status(201).json(created);
  } catch (err: any) {
    logger.error({ err }, '[Yard] POST /yard/mine/items упал');
    res.status(500).json({ error: 'Не удалось сохранить товар', details: String(err?.message ?? err) });
  }
});

const paymentSchema = z.object({ phone: z.string().min(1), ok: z.boolean() });

async function requireYardShopOwner(
  orderId: string,
  phone: string,
): Promise<{ error: string; status: number } | { order: any }> {
  const order = await prisma.yardOrder.findUnique({ where: { id: orderId }, include: { shop: true } });
  if (!order) return { error: 'Заказ не найден', status: 404 };
  const normalized = normalizePhone(phone);
  if (!normalized || normalized !== order.shop.phone) {
    return { error: 'Только продавец может выполнить это действие', status: 403 };
  }
  return { order };
}

/** «Оплата есть/нет» — только продавец своего заказа. Полка списывается ТОЛЬКО по «Оплата есть». */
yardRouter.post('/yard/orders/:id/payment', ownPhoneOnly, async (req, res) => {
  const parsed = paymentSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Неверные данные', details: parsed.error.flatten() });
  try {
    const check = await requireYardShopOwner(req.params.id, parsed.data.phone);
    if ('error' in check) return res.status(check.status).json({ error: check.error });
    const order = await yardApplyPayment(req.params.id, parsed.data.ok);
    res.json(order);
  } catch (err: any) {
    if (err instanceof YardTransitionError) return res.status(err.status).json({ error: err.message });
    logger.error({ err }, '[Yard] POST /yard/orders/:id/payment упал');
    res.status(500).json({ error: 'Не удалось отметить оплату', details: String(err?.message ?? err) });
  }
});

const phoneOnlySchema = z.object({ phone: z.string().min(1) });

/**
 * «Оплачено» — кнопка продавца в чате и в заказе (приложение зовёт именно этот путь; /payment
 * остаётся для прежнего вызова с ok). Повторное нажатие — не ошибка. Покупателю уходит
 * «✅ Оплачено» в чат магазина и пуш: зелёный блок «Оплачено, ожидайте 15–25 минут» строится по нему.
 */
yardRouter.post('/yard/orders/:id/paid', ownPhoneOnly, async (req, res) => {
  const parsed = z.object({ phone: z.string().min(1) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Неверные данные', details: parsed.error.flatten() });
  try {
    const check = await requireYardShopOwner(req.params.id, parsed.data.phone);
    if ('error' in check) return res.status(check.status).json({ error: check.error });
    const current = check.order;
    if (YARD_PAID_OR_LATER.includes(current.status)) return res.json({ id: current.id, status: current.status });
    const order = await yardApplyPayment(req.params.id, true);
    try {
      await prisma.yardShopMessage.create({
        data: { shopId: current.shopId, buyerPhone: current.buyerPhone, from: 'shop', text: '✅ Оплачено' },
      });
    } catch (err) {
      logger.warn({ err }, '[Yard] «✅ Оплачено» в чат не записалось');
    }
    const recipient = normalizePhone(current.buyerPhone) || current.buyerPhone;
    sendPush(recipient, {
      title: current.shop?.name || 'Магазин',
      body: 'Оплата подтверждена. Ожидайте 15–25 минут',
      data: { shopId: current.shopId, type: 'chat' },
    }).catch((err) => logger.error({ err, recipient }, '[Yard] Пуш об оплате не ушёл'));
    res.json(order);
  } catch (err: any) {
    if (err instanceof YardTransitionError) return res.status(err.status).json({ error: err.message });
    logger.error({ err }, '[Yard] POST /yard/orders/:id/paid упал');
    res.status(500).json({ error: 'Не удалось отметить оплату', details: String(err?.message ?? err) });
  }
});

/** «Оплаты нет» — гасит заказ, остаток полки не трогает. Повтор — не ошибка. */
yardRouter.post('/yard/orders/:id/reject', ownPhoneOnly, async (req, res) => {
  const parsed = z.object({ phone: z.string().min(1) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Неверные данные', details: parsed.error.flatten() });
  try {
    const check = await requireYardShopOwner(req.params.id, parsed.data.phone);
    if ('error' in check) return res.status(check.status).json({ error: check.error });
    if (check.order.status === 'no_payment') return res.json({ id: check.order.id, status: check.order.status });
    const order = await yardApplyPayment(req.params.id, false);
    res.json(order);
  } catch (err: any) {
    if (err instanceof YardTransitionError) return res.status(err.status).json({ error: err.message });
    logger.error({ err }, '[Yard] POST /yard/orders/:id/reject упал');
    res.status(500).json({ error: 'Не удалось отметить «оплаты нет»', details: String(err?.message ?? err) });
  }
});

/** «Принял» — только продавец, только из paid. Дальше телефон покупателя виден. */
yardRouter.post('/yard/orders/:id/accept', ownPhoneOnly, async (req, res) => {
  const parsed = phoneOnlySchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Неверные данные', details: parsed.error.flatten() });
  try {
    const check = await requireYardShopOwner(req.params.id, parsed.data.phone);
    if ('error' in check) return res.status(check.status).json({ error: check.error });
    const order = await yardApplyAccept(req.params.id);
    res.json(order);
  } catch (err: any) {
    if (err instanceof YardTransitionError) return res.status(err.status).json({ error: err.message });
    logger.error({ err }, '[Yard] POST /yard/orders/:id/accept упал');
    res.status(500).json({ error: 'Не удалось принять заказ', details: String(err?.message ?? err) });
  }
});

const closeSchema = z.object({ phone: z.string().min(1), status: z.enum(['done', 'not_picked', 'out_of_stock']) });

/** Закрытие — done | not_picked | out_of_stock. Последние два возвращают остаток на полку. */
yardRouter.post('/yard/orders/:id/close', ownPhoneOnly, async (req, res) => {
  const parsed = closeSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Неверные данные', details: parsed.error.flatten() });
  try {
    const check = await requireYardShopOwner(req.params.id, parsed.data.phone);
    if ('error' in check) return res.status(check.status).json({ error: check.error });
    const order = await yardApplyClose(req.params.id, parsed.data.status);
    res.json(order);
  } catch (err: any) {
    if (err instanceof YardTransitionError) return res.status(err.status).json({ error: err.message });
    logger.error({ err }, '[Yard] POST /yard/orders/:id/close упал');
    res.status(500).json({ error: 'Не удалось закрыть заказ', details: String(err?.message ?? err) });
  }
});

// =====================================================================
// Подписка и новости. Уведомление получают только подписчики этого магазина.
// =====================================================================

/** Новости магазина — видны всем, кто открыл страницу. */
yardRouter.get('/yard/shop/:id/news', async (req, res) => {
  try {
    res.setHeader('Cache-Control', 'no-store');
    const shop = await prisma.yardShop.findUnique({ where: { id: req.params.id } });
    if (!shop || !yardShopIsLive(shop)) return res.status(404).json({ error: 'Двор не найден' });
    const rows = await prisma.yardNews.findMany({ where: { shopId: shop.id, hidden: false }, orderBy: { createdAt: 'desc' }, take: NEWS_PAGE });
    res.json(rows.map((n: any) => { const { notified: _n, ...v } = newsView(n); return v; }));
  } catch (err: any) {
    logger.error({ err }, '[Yard] GET /yard/shop/:id/news упал');
    res.status(500).json({ error: 'Не удалось получить новости' });
  }
});

/** Подписаться, сменить громкость или отписаться (level: null). */
yardRouter.post('/yard/shop/:id/follow', ownPhoneOnly, async (req, res) => {
  const parsed = z.object({ level: z.enum(FOLLOW_LEVELS).nullable() }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Неверные данные' });
  const phone = ownPhoneOf(req), level = parsed.data.level;
  try {
    const shop = await prisma.yardShop.findUnique({ where: { id: req.params.id } });
    if (!shop) return res.status(404).json({ error: 'Двор не найден' });
    if (level === null) await prisma.yardFollow.deleteMany({ where: { shopId: shop.id, phone } });
    else {
      if (!yardShopIsLive(shop)) return res.status(404).json({ error: 'Двор не найден' });
      if (shop.phone === phone) return res.status(409).json({ error: 'Это ваш магазин' });
      await prisma.yardFollow.upsert({ where: { shopId_phone: { shopId: shop.id, phone } }, update: { level }, create: { shopId: shop.id, phone, level } });
    }
    res.json({ follow: level, followers: await prisma.yardFollow.count({ where: { shopId: shop.id } }) });
  } catch (err: any) {
    logger.error({ err }, '[Yard] POST /yard/shop/:id/follow упал');
    res.status(500).json({ error: 'Не удалось сохранить подписку' });
  }
});

const newsSchema = z.object({
  title: z.string().trim().min(2, 'Напишите новость').max(60),
  body: z.string().trim().max(300).optional(),
  photo: z.string().trim().refine((v) => v === '' || isOwnMedia(v), 'Загрузите фото через приложение').optional(),
  notify: z.boolean(),
});

/** Новость магазина. notify — ещё и уведомить подписчиков (раз в день, с 21:00 до 8:00 без звука). */
yardRouter.post('/yard/mine/news', ownPhoneOnly, async (req, res) => {
  const parsed = newsSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Неверные данные' });
  try {
    const shop = await prisma.yardShop.findUnique({ where: { phone: ownPhoneOf(req) } });
    if (!shop) return res.status(404).json({ error: 'Магазин не найден' });
    if (!yardShopIsLive(shop)) return res.status(409).json({ error: 'Подписка магазина не оплачена: покупатели его не видят' });
    const r = await publishNews(shop, parsed.data);
    if ('error' in r) return res.status(429).json({ error: r.error });
    res.status(201).json(r);
  } catch (err: any) {
    logger.error({ err }, '[Yard] POST /yard/mine/news упал');
    res.status(500).json({ error: 'Не удалось опубликовать новость' });
  }
});

yardRouter.post('/yard/mine/news/:id/hide', ownPhoneOnly, async (req, res) => {
  try {
    const shop = await prisma.yardShop.findUnique({ where: { phone: ownPhoneOf(req) } });
    const done = shop ? await prisma.yardNews.updateMany({ where: { id: req.params.id, shopId: shop.id }, data: { hidden: true } }) : { count: 0 };
    if (!done.count) return res.status(404).json({ error: 'Новость не найдена' });
    res.json({ ok: true });
  } catch (err: any) {
    logger.error({ err }, '[Yard] скрыть новость не удалось');
    res.status(500).json({ error: 'Не удалось убрать новость' });
  }
});
