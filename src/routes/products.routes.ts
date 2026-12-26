import { Router } from 'express';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../db/prisma';
import { logger } from '../utils/logger';
import { getAllKaspiCategoriesWithRates } from '../integrations/kaspi.categories';
import { SHOP_TYPE_REQUIRED_FOR_SALE } from '../config/shopRules';
import { maybeGenerateShopArticle } from '../services/shopArticle';
import { isValidShopCategory } from '../config/shopCategories';
import { liveError, liveSchema } from '../services/liveGoods';
import { isTripoConfigured, startBuild, pollBuild } from '../services/tripo.service';
import { quantityVariantsSchema, detailsSchema, videosSchema, serializeJsonArray, hangerSchema, displayModeSchema } from '../services/productExtras';

export const productsRouter = Router();

productsRouter.get('/', async (_req, res) => {
  const startedAt = Date.now();
  try {
    const products = await prisma.product.findMany({ orderBy: { updatedAt: 'desc' } });
    logger.info(`[DB] GET /products — ${Date.now() - startedAt}мс, найдено: ${products.length}`);
    res.json(products);
  } catch (err) {
    logger.error({ err }, `[DB] GET /products упал через ${Date.now() - startedAt}мс`);
    res.status(500).json({ error: 'Ошибка получения товаров', details: String((err as any)?.message ?? err) });
  }
});

// ПОЛНЫЙ список категорий Kaspi со ставками — и верхнего уровня, и точных
// leaf-исключений (см. getAllKaspiCategoriesWithRates) — для выпадающего
// списка с поиском в разделе «Товары». Раньше отдавались только 20 верхних
// разделов — теперь плюс ~40 точных подкатегорий, тот же источник, что
// реально используется при расчёте комиссии.
productsRouter.get('/kaspi-categories', (_req, res) => {
  res.json(getAllKaspiCategoriesWithRates());
});

// ВАЖНО: shopArticle сюда НЕ добавлять как принимаемое клиентом поле — оно
// только генерируется сервером (services/shopArticle.ts), карточка и Excel
// не должны иметь возможность его вписать (в том числе значение вида
// ozon-.../wb-.../kaspi-...). Zod и так отбрасывает неизвестные ключи —
// пока shopArticle не объявлен ниже, прислать его снаружи невозможно.
const productSchema = z.object({
  sku: z.string().min(1),
  name: z.string().min(1),
  costPrice: z.number().nonnegative(),
  packagingCost: z.number().nonnegative().default(0),
  weightKg: z.number().positive().default(0.5),
  kaspiSku: z.string().optional().nullable(),
  kaspiTopCategory: z.string().optional().nullable(),
  kaspiLeafCategory: z.string().optional().nullable(),
  ozonOfferId: z.string().optional().nullable(),
  ozonSku: z.number().optional().nullable(),
  wbArticle: z.string().optional().nullable(),
  wbNmId: z.number().optional().nullable(),
  active: z.boolean().optional().default(true),
  // Цена продажи по каждой площадке — можно вписать вручную прямо в
  // каталоге (например, для ещё не проданного товара, чтобы сразу увидеть
  // прогноз прибыли), не только автоматически из факта продажи/API.
  kaspiReferencePrice: z.number().positive().optional().nullable(),
  ozonReferencePrice: z.number().positive().optional().nullable(),
  wbReferencePrice: z.number().positive().optional().nullable(),
  // Объём товара в литрах — для расчёта логистики WB по литрам (см.
  // src/integrations/wb.logistics.ts). Если не указан, по умолчанию 1 литр.
  wbVolumeLiters: z.number().positive().optional().nullable(),
  // --- Витрина приложения My Market (канал APP) ---
  shopActive: z.boolean().optional(),
  shopArchived: z.boolean().optional(),
  descriptionSource: z.string().nullable().optional(),
  compositionSource: z.string().nullable().optional(),
  categorySource: z.string().nullable().optional(),
  shopPrice: z.number().nonnegative().optional().nullable(),
  shopOldPrice: z.number().nonnegative().optional().nullable(),
  shopStock: z.number().int().nonnegative().optional(),
  category: z.string().optional().nullable(),
  subcategory: z.string().optional().nullable(),
  type: z.string().optional().nullable(),
  description: z.string().optional().nullable(),
  composition: z.string().optional().nullable(),
  images: z.string().optional().nullable(), // JSON-массив URL строкой
  shopDelivery: z.string().optional().nullable(),
  shopVideo: z.string().optional().nullable(),
  videoUrl: z.string().optional().nullable(),
  // Массивы от админки; в БД уходят JSON-строкой (см. services/productExtras.ts).
  showcaseOnly: z.boolean().optional(), // товар создан внутри витрины — в общий каталог My Market не попадает
  quantityVariants: quantityVariantsSchema.optional().nullable(),
  details: detailsSchema.optional().nullable(),
  videos: videosSchema.optional(), // до 3 видео товара (URL)
  hanger: hangerSchema.optional().nullable(), // одежда «на вешалке»: фото спереди/сбоку/сзади; null — убрать
  live: z.unknown().superRefine((v, ctx) => { const e = v == null ? null : liveError(v); if (e) ctx.addIssue({ code: 'custom', message: e }); }).optional(), // «Оживить товар»: свет, экран, 3D; null — убрать
  sizes: z.array(z.string().trim().min(1).max(12)).max(20).optional(), // размеры одежды: S, M, L, XL…
  displayMode: displayModeSchema.optional().nullable(), // card / hanger (одежда, сумки) / shelf (обувь)
  shelfImage: z.string().trim().regex(/^https?:\/\/\S+$/i).max(2000).optional().nullable(), // фото для полочки
  gender: z.enum(['women', 'men', 'kids', 'unisex']).optional().nullable(), // «Мир одежды»: для кого
  brand: z.string().trim().max(80).optional().nullable(), // бренд («Nike»)
  shopCost: z.number().nonnegative().optional().nullable(),
  // Подписка «Вау»: % скидки для подписчиков (1..30), null — без метки «Вау».
  wowPercent: z.number().int().min(1).max(30).optional().nullable(),
  wowUntil: z.coerce.date().optional().nullable(),
  banner: z.boolean().optional(),
  bannerTitle: z.string().optional().nullable(),
  bannerSubtitle: z.string().optional().nullable(),
});

productsRouter.post('/', async (req, res) => {
  const parsed = productSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.flatten() });
  }
  const data: Prisma.ProductUncheckedCreateInput = { ...parsed.data } as Prisma.ProductUncheckedCreateInput;
  if (parsed.data.quantityVariants !== undefined) (data as any).quantityVariants = serializeJsonArray(parsed.data.quantityVariants);
  if (parsed.data.details !== undefined) (data as any).details = parsed.data.details ?? [];
  if (parsed.data.hanger !== undefined) (data as any).hanger = parsed.data.hanger ?? Prisma.DbNull;
  if (parsed.data.live !== undefined) (data as any).live = parsed.data.live == null ? Prisma.DbNull : liveSchema.parse(parsed.data.live);
  if (parsed.data.sizes !== undefined) (data as any).sizes = [...new Set(parsed.data.sizes)];
  if (parsed.data.displayMode !== undefined) (data as any).displayMode = parsed.data.displayMode;
  if (parsed.data.shelfImage !== undefined) (data as any).shelfImage = parsed.data.shelfImage;
  if (parsed.data.brand !== undefined) (data as any).brand = parsed.data.brand || null;
  // Та же защита, что и в PUT: нельзя СРАЗУ создать товар «В продаже» без
  // корректной category/цены — на практике карточка всегда создаёт новый
  // товар с shopActive=false, но проверяем и здесь, а не только в PUT.
  if (data.shopActive === true) {
    if (!data.category) {
      return res.status(400).json({ error: 'Нельзя включить «В продаже» без заполненной category' });
    }
    if (!isValidShopCategory(data.category)) {
      return res.status(400).json({ error: `Нельзя включить «В продаже»: категория «${data.category}» не из списка разделов витрины` });
    }
    if (SHOP_TYPE_REQUIRED_FOR_SALE && !data.type) {
      return res.status(400).json({ error: 'Нельзя включить «В продаже» без заполненных category и type' });
    }
    if (data.shopPrice == null) {
      return res.status(400).json({ error: 'Нельзя включить «В продаже» без цены на витрине (shopPrice)' });
    }
  }
  // Та же логика, что и при сохранении карточки (services/shopArticle.ts) —
  // если новый товар создаётся сразу с ценой или сразу «В продаже», артикул
  // витрины генерируется здесь же, не дожидаясь первого PUT.
  if (data.shopPrice !== undefined || data.shopActive === true) {
    const article = await maybeGenerateShopArticle({
      currentShopArticle: null, // новый товар — артикула ещё точно нет
      effectivePrice: data.shopPrice,
      effectiveActive: data.shopActive,
    });
    if (article) data.shopArticle = article;
  }
  const startedAt = Date.now();
  try {
    const product = await prisma.product.create({ data });
    logger.info(`[DB] POST /products — ${Date.now() - startedAt}мс, создан: ${product.id}`);
    res.status(201).json(product);
  } catch (err: any) {
    logger.error({ err }, `[DB] POST /products упал через ${Date.now() - startedAt}мс`);
    // P2002 = нарушение уникальности (например, такой SKU/kaspiSku уже есть) — частая, понятная причина.
    if (err?.code === 'P2002') {
      return res.status(409).json({
        error: 'Товар с таким SKU, артикулом Kaspi, Ozon или WB уже существует',
        details: String(err?.meta?.target ?? ''),
      });
    }
    res.status(500).json({ error: 'Ошибка создания товара', details: String(err?.message ?? err) });
  }
});

/**
 * Массовая загрузка товаров (Excel/CSV) — файл парсится в браузере
 * (см. public/dashboard.js), сюда приходит уже готовый JSON-массив.
 * Сервер сам режет присланное на партии по 200 строк на транзакцию —
 * так безопаснее для serverless-таймаутов, даже если с фронта вдруг
 * прилетит большой массив целиком.
 */
const bulkRowSchema = z.object({
  sku: z.string().min(1),
  name: z.string().min(1),
  kaspiSku: z.string().optional().nullable(),
  costPrice: z.number().nonnegative().default(0),
  kaspiTopCategory: z.string().optional().nullable(),
  // Цена витрины из файла (например, колонка "price" в выгрузке Kaspi) —
  // используется как referencePrice для прогноза юнит-экономики Kaspi,
  // если у товара ещё нет цены из реальной продажи.
  kaspiReferencePrice: z.number().positive().optional().nullable(),
});

const BULK_CHUNK_SIZE = 200;

productsRouter.post('/bulk-upsert', async (req, res) => {
  const bodySchema = z.object({ products: z.array(bulkRowSchema).min(1).max(2000) });
  const parsed = bodySchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Неверный формат данных', details: parsed.error.flatten() });
  }

  const rows = parsed.data.products;
  let created = 0;
  let updated = 0;
  const errors: string[] = [];

  for (let i = 0; i < rows.length; i += BULK_CHUNK_SIZE) {
    const chunk = rows.slice(i, i + BULK_CHUNK_SIZE);
    try {
      const results = await prisma.$transaction(
        chunk.map((row) =>
          prisma.product.upsert({
            where: { sku: row.sku },
            update: {
              name: row.name,
              costPrice: row.costPrice,
              ...(row.kaspiSku ? { kaspiSku: row.kaspiSku } : {}),
              ...(row.kaspiTopCategory ? { kaspiTopCategory: row.kaspiTopCategory } : {}),
              ...(row.kaspiReferencePrice ? { kaspiReferencePrice: row.kaspiReferencePrice, kaspiReferencePriceUpdatedAt: new Date() } : {}),
            },
            create: {
              sku: row.sku,
              name: row.name,
              costPrice: row.costPrice,
              kaspiSku: row.kaspiSku || null,
              kaspiTopCategory: row.kaspiTopCategory || null,
              ...(row.kaspiReferencePrice ? { kaspiReferencePrice: row.kaspiReferencePrice, kaspiReferencePriceUpdatedAt: new Date() } : {}),
            },
          }),
        ),
      );
      // upsert не говорит напрямую "создан или обновлён" — считаем по createdAt≈updatedAt.
      results.forEach((r) => {
        if (Math.abs(r.createdAt.getTime() - r.updatedAt.getTime()) < 1000) created += 1;
        else updated += 1;
      });
    } catch (err: any) {
      logger.error({ err }, `[Bulk] Ошибка в партии строк ${i}-${i + chunk.length}`);
      // Транзакция всей партии упала (например, дубликат kaspiSku внутри
      // самой партии) — пробуем построчно, чтобы не терять весь пакет из-за одной плохой строки.
      for (const row of chunk) {
        try {
          const existing = await prisma.product.findUnique({ where: { sku: row.sku } });
          if (existing) {
            await prisma.product.update({
              where: { sku: row.sku },
              data: {
                name: row.name,
                costPrice: row.costPrice,
                ...(row.kaspiSku ? { kaspiSku: row.kaspiSku } : {}),
                ...(row.kaspiTopCategory ? { kaspiTopCategory: row.kaspiTopCategory } : {}),
                ...(row.kaspiReferencePrice ? { kaspiReferencePrice: row.kaspiReferencePrice, kaspiReferencePriceUpdatedAt: new Date() } : {}),
              },
            });
            updated += 1;
          } else {
            await prisma.product.create({
              data: {
                sku: row.sku,
                name: row.name,
                costPrice: row.costPrice,
                kaspiSku: row.kaspiSku || null,
                kaspiTopCategory: row.kaspiTopCategory || null,
                ...(row.kaspiReferencePrice ? { kaspiReferencePrice: row.kaspiReferencePrice, kaspiReferencePriceUpdatedAt: new Date() } : {}),
              },
            });
            created += 1;
          }
        } catch (rowErr: any) {
          errors.push(`${row.sku}: ${String(rowErr?.message ?? rowErr).slice(0, 150)}`);
        }
      }
    }
  }

  logger.info(`[Bulk] Загрузка завершена: создано ${created}, обновлено ${updated}, ошибок ${errors.length}`);
  res.json({ ok: true, total: rows.length, created, updated, errors: errors.slice(0, 50) });
});

/**
 * Массово проставить себестоимость — самый частый сценарий: после
 * автосоздания товаров из заказов у десятков позиций себестоимость 0,
 * и по одной их вручную не находишься. Обновляет ВСЕ товары с нулевой
 * себестоимостью на одно и то же значение одним запросом.
 */
productsRouter.post('/bulk-set-cost-price', async (req, res) => {
  const schema = z.object({ costPrice: z.number().nonnegative() });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  try {
    const result = await prisma.product.updateMany({
      where: { costPrice: 0 },
      data: { costPrice: parsed.data.costPrice },
    });
    res.json({ ok: true, updated: result.count });
  } catch (err: any) {
    res.status(500).json({ error: 'Не удалось обновить себестоимость', details: String(err?.message ?? err) });
  }
});

/** Массовое удаление — для очистки мусорных карточек (например,
 *  "Товар без названия", появившихся из-за проблем при синхронизации). */
productsRouter.post('/bulk-delete', async (req, res) => {
  const schema = z.object({ ids: z.array(z.string()).min(1).max(2000) });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  try {
    const result = await prisma.product.deleteMany({ where: { id: { in: parsed.data.ids } } });
    res.json({ ok: true, deleted: result.count });
  } catch (err: any) {
    res.status(500).json({ error: 'Не удалось удалить товары', details: String(err?.message ?? err) });
  }
});

/** Массовая архивация (снятие с продажи внутри сервиса — active=false),
 *  без физического удаления записей и истории заказов по ним. */
productsRouter.post('/bulk-archive', async (req, res) => {
  const schema = z.object({ ids: z.array(z.string()).min(1).max(2000) });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  try {
    const result = await prisma.product.updateMany({ where: { id: { in: parsed.data.ids } }, data: { active: false } });
    res.json({ ok: true, archived: result.count });
  } catch (err: any) {
    res.status(500).json({ error: 'Не удалось архивировать товары', details: String(err?.message ?? err) });
  }
});

/**
 * Массовое проставление категории Kaspi выбранным товарам — для очистки
 * пачки "нет категории" за один раз. Категория должна ТОЧНО совпадать с
 * одной из категорий в справочнике (getAllKaspiCategoriesWithRates) — не
 * принимаем произвольный текст, иначе комиссия потом посчитается по
 * безопасному дефолту, а не по реальной ставке (то же самое "не
 * выдумывать проценты", что и везде в проекте). Сервер сам решает, в
 * kaspiTopCategory или kaspiLeafCategory положить значение — по уровню
 * найденной категории, не полагаясь на то, что прислал фронтенд.
 */
productsRouter.post('/bulk-set-category', async (req, res) => {
  const schema = z.object({ ids: z.array(z.string()).min(1).max(2000), categoryName: z.string().min(1) });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  const option = getAllKaspiCategoriesWithRates().find((c) => c.name === parsed.data.categoryName);
  if (!option) {
    return res.status(400).json({ error: `Категория «${parsed.data.categoryName}» не найдена в справочнике Kaspi — выберите точное совпадение из списка` });
  }

  try {
    const data = option.level === 'leaf' ? { kaspiLeafCategory: option.name } : { kaspiTopCategory: option.name };
    const result = await prisma.product.updateMany({ where: { id: { in: parsed.data.ids } }, data });
    res.json({ ok: true, updated: result.count });
  } catch (err: any) {
    res.status(500).json({ error: 'Не удалось проставить категорию', details: String(err?.message ?? err) });
  }
});

productsRouter.put('/:id', async (req, res) => {
  const parsed = productSchema.partial().safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.flatten() });
  }
  // Если цену по площадке вводят вручную — отмечаем её "свежей" (сейчас),
  // чтобы синхронизация заказов её не перезаписала более старой датой, но
  // реальная новая продажа всё равно сможет обновить эту цену дальше.
  const data: Record<string, any> = { ...parsed.data };
  if (parsed.data.quantityVariants !== undefined) data.quantityVariants = serializeJsonArray(parsed.data.quantityVariants);
  if (parsed.data.details !== undefined) data.details = parsed.data.details ?? [];
  if (parsed.data.hanger !== undefined) data.hanger = parsed.data.hanger ?? Prisma.DbNull;
  if (parsed.data.live !== undefined) data.live = parsed.data.live == null ? Prisma.DbNull : liveSchema.parse(parsed.data.live);
  if (parsed.data.sizes !== undefined) data.sizes = [...new Set(parsed.data.sizes)];
  if (parsed.data.displayMode !== undefined) data.displayMode = parsed.data.displayMode;
  if (parsed.data.shelfImage !== undefined) data.shelfImage = parsed.data.shelfImage;
  if (parsed.data.brand !== undefined) data.brand = parsed.data.brand || null;
  if (data.kaspiReferencePrice != null) data.kaspiReferencePriceUpdatedAt = new Date();
  if (data.ozonReferencePrice != null) data.ozonReferencePriceUpdatedAt = new Date();
  if (data.wbReferencePrice != null) data.wbReferencePriceUpdatedAt = new Date();

  // My Market (APP): нельзя включить "В продаже" (shopActive=true) без
  // category И type — карточка без них не может корректно попасть в
  // категории приложения. Проверяем ОБЕ версии (то, что уже сохранено, и
  // то, что пришло в этом же запросе), чтобы не заблокировать случай
  // "включаю И одновременно проставляю категорию одним запросом".
  // Включили «В продаже» — значит товар возвращается из архива витрины
  // (архивный товар в продаже быть не может), если архив явно не задан.
  if (data.shopActive === true && data.shopArchived === undefined) data.shopArchived = false;

  // Ручная правка описания/состава/категории/типа в карточке снимает пометку
  // «это записал синк Ozon» — такое поле синк больше не перезаписывает.
  // Сравниваем с тем, что уже сохранено: карточка шлёт все поля целиком, и
  // «сохранил без изменений» источник не сбрасывает.
  if (data.description !== undefined || data.composition !== undefined || data.category !== undefined || data.type !== undefined) {
    const cur = await prisma.product.findUnique({
      where: { id: req.params.id },
      select: { description: true, composition: true, category: true, type: true },
    });
    if (cur) {
      const differs = (a: unknown, b: unknown) => (a || null) !== (b || null);
      if (data.description !== undefined && differs(data.description, cur.description)) data.descriptionSource = null;
      if (data.composition !== undefined && differs(data.composition, cur.composition)) data.compositionSource = null;
      if ((data.category !== undefined && differs(data.category, cur.category)) || (data.type !== undefined && differs(data.type, cur.type))) data.categorySource = null;
    }
  }

  if (data.shopActive === true) {
    const existing = await prisma.product.findUnique({ where: { id: req.params.id } });
    const category = data.category !== undefined ? data.category : existing?.category;
    const type = data.type !== undefined ? data.type : existing?.type;
    const shopPrice = data.shopPrice !== undefined ? data.shopPrice : existing?.shopPrice;
    if (!category) {
      return res.status(400).json({ error: 'Нельзя включить «В продаже» без заполненной category' });
    }
    // Жёсткий список разделов витрины (src/config/shopCategories.ts) — старое
    // значение вне списка («украшение», «Кухня», нижний регистр и т.п.) не
    // угадывается и не пропускается, продавец должен явно выбрать раздел.
    if (!isValidShopCategory(category)) {
      return res.status(400).json({ error: `Нельзя включить «В продаже»: категория «${category}» не из списка разделов витрины` });
    }
    // type для продажи обязателен только при SHOP_TYPE_REQUIRED_FOR_SALE (config/shopRules.ts).
    if (SHOP_TYPE_REQUIRED_FOR_SALE && !type) {
      return res.status(400).json({ error: 'Нельзя включить «В продаже» без заполненных category и type' });
    }
    // Цену Ozon/Kaspi/WB на витрину не подставляем — её задают вручную.
    if (shopPrice == null) {
      return res.status(400).json({ error: 'Нельзя включить «В продаже» без цены на витрине (shopPrice)' });
    }
  }

  // Артикул витрины — генерируется один раз (см. services/shopArticle.ts):
  // при первом сохранении, где в итоге есть цена, либо при включении «В
  // продаже», и только если ещё не сгенерирован. Дальше не перегенерируется.
  if (data.shopPrice !== undefined || data.shopActive === true) {
    const cur = await prisma.product.findUnique({ where: { id: req.params.id }, select: { shopArticle: true, shopPrice: true } });
    if (cur) {
      const article = await maybeGenerateShopArticle({
        currentShopArticle: cur.shopArticle,
        effectivePrice: data.shopPrice !== undefined ? data.shopPrice : cur.shopPrice,
        effectiveActive: data.shopActive,
      });
      if (article) data.shopArticle = article;
    }
  }

  try {
    const product = await prisma.product.update({ where: { id: req.params.id }, data });
    res.json(product);
  } catch (err: any) {
    if (err?.code === 'P2025') return res.status(404).json({ error: 'Товар не найден' });
    logger.error({ err }, `[DB] PUT /products/${req.params.id} упал`);
    res.status(500).json({ error: 'Не удалось обновить товар', details: String(err?.message ?? err) });
  }
});

// 3D из фото (Tripo): запустить построение. Берём фото товара (images) и отдаём их Tripo.
productsRouter.post('/:id/model3d/build', async (req, res) => {
  if (!isTripoConfigured()) return res.status(400).json({ error: 'Не задан ключ Tripo. Админка → «Ключи сервисов» → TRIPO_API_KEY.' });
  const p = await prisma.product.findUnique({ where: { id: req.params.id }, select: { images: true } });
  if (!p) return res.status(404).json({ error: 'Товар не найден' });
  let photos: string[] = [];
  try { const a = JSON.parse(p.images || '[]'); if (Array.isArray(a)) photos = a.filter((x) => typeof x === 'string'); } catch { /* нет фото */ }
  if (!photos.length) return res.status(400).json({ error: 'У товара нет фото. Сначала загрузите 4–8 фото со всех сторон.' });
  try {
    const taskId = await startBuild(photos);
    const live = { type: 'mesh' as const, status: 'building' as const, taskId };
    await prisma.product.update({ where: { id: req.params.id }, data: { live } });
    res.json(live);
  } catch (err: any) {
    logger.error({ err }, `[tripo] build ${req.params.id} упал`);
    res.status(502).json({ error: 'Tripo не принял задачу', details: String(err?.message ?? err) });
  }
});

// 3D из фото: узнать статус; когда готово — сохранить ссылку на модель в live товара.
productsRouter.get('/:id/model3d/status', async (req, res) => {
  const p = await prisma.product.findUnique({ where: { id: req.params.id }, select: { live: true } });
  if (!p) return res.status(404).json({ error: 'Товар не найден' });
  const live = (p.live || null) as any;
  if (!live || live.type !== 'mesh') return res.json({ status: 'none' });
  if (live.status !== 'building' || !live.taskId) return res.json(live);
  try {
    const r = await pollBuild(String(live.taskId));
    if (r.status === 'building') return res.json({ ...live, progress: r.progress });
    const next = r.status === 'ready'
      ? { type: 'mesh' as const, status: 'ready' as const, url: r.url, ...(r.poster ? { poster: r.poster } : {}), taskId: live.taskId }
      : { type: 'mesh' as const, status: 'failed' as const, taskId: live.taskId, error: r.error || 'Не удалось построить 3D' };
    await prisma.product.update({ where: { id: req.params.id }, data: { live: next } });
    res.json(next);
  } catch (err: any) {
    logger.error({ err }, `[tripo] status ${req.params.id} упал`);
    res.status(502).json({ error: 'Не удалось проверить задачу Tripo', details: String(err?.message ?? err) });
  }
});

productsRouter.delete('/:id', async (req, res) => {
  try {
    await prisma.product.delete({ where: { id: req.params.id } });
    res.status(204).send();
  } catch (err: any) {
    if (err?.code === 'P2025') return res.status(404).json({ error: 'Товар не найден' });
    logger.error({ err }, `[DB] DELETE /products/${req.params.id} упал`);
    res.status(500).json({ error: 'Не удалось удалить товар', details: String(err?.message ?? err) });
  }
});
