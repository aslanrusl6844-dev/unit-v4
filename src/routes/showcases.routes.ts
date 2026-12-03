import { Router } from 'express';
import { prisma } from '../db/prisma';
import { env } from '../config/env';
import { logger } from '../utils/logger';
import { mapDbError } from './showcases.errors';
import { MAX_SHOWCASE_VIDEOS, parseVideos } from '../services/productExtras';
import { bigBannerItemsOf } from '../services/showcaseBanners';
import { publicBeautyShelf } from '../services/beautyShelf';
import { CLOTHES_SECTIONS, SECTION_TITLES, inSection, readClothesConfig, readShoe360, readShoesView, topSkus } from '../services/clothesWorld';
import {
  SHOP_VISIBLE_IN_SHOWCASE_WHERE,
  toShopProduct,
  ensureShopArticle,
  getReviewStatsMap,
  getProductVariantsMap,
} from './shop.routes';

/**
 * Подбаннерные витрины брендов и магазинов — ПУБЛИЧНАЯ часть для приложения.
 * Путь: /api/shop/showcases/... Доступ — тот же x-app-key, что у /api/shop/*
 * (проверка своя, как у yardRouter). Здесь только чтение и только опубликованное;
 * никаких административных полей (published, sortOrder, даты, id связей) наружу
 * не отдаётся. Управление витринами — showcasesAdmin.routes.ts (вход Basic).
 *
 * Товары витрины = ТОЛЬКО явные привязки (ShowcaseProduct / ShowcaseCollectionItem),
 * никакого подбора по названию. Видимость самого товара — общий фильтр каталога
 * SHOP_VISIBLE_IN_SHOWCASE_WHERE (те же правила видимости, но товары «только для витрин» допускаются): скрытый/архивный товар в витрине не показывается, но
 * привязка при этом не теряется.
 */
export const showcasesRouter = Router();

showcasesRouter.use((req, res, next) => {
  if (!env.shopAppKey) {
    return res.status(503).json({ error: 'SHOP_APP_KEY не настроен на сервере — API My Market недоступен' });
  }
  if (req.header('x-app-key') !== env.shopAppKey) {
    return res.status(401).json({ error: 'Неверный или отсутствующий заголовок x-app-key' });
  }
  next();
});

/** Витрина для списка/шапки — только публичные поля. */
/** Бегущая строка витрины: по умолчанию чёрная полоса, белые буквы, шрифт 20. */
export const TICKER_DEFAULT_SIZE = 20;
export function tickerOf(s: any) {
  const text = typeof s.tickerText === 'string' ? s.tickerText.trim() : '';
  const hex = (v: unknown, fallback: string) => (typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v) ? v.toUpperCase() : fallback);
  const size = Number.isInteger(s.tickerSize) && s.tickerSize >= 8 && s.tickerSize <= 60 ? s.tickerSize : TICKER_DEFAULT_SIZE;
  return text
    ? { tickerText: text, tickerBg: hex(s.tickerBg, '#000000'), tickerColor: hex(s.tickerColor, '#FFFFFF'), tickerSize: size }
    : { tickerText: null, tickerBg: null, tickerColor: null, tickerSize: null };
}

function publicShowcase(s: any) {
  return {
    id: s.id,
    type: s.type,
    title: s.title,
    description: s.description ?? null,
    logoUrl: s.logoUrl ?? null,
    bannerUrl: s.bannerUrl ?? null,
    bannerTitle: s.bannerTitle ?? null,
    bannerText: s.bannerText ?? null,
  };
}

/**
 * Загружает видимые товары ОДНИМ набором запросов и отдаёт карту id → товар в
 * формате каталога. Невидимые (нет в каталоге / не в продаже / архив / без цены)
 * в карту не попадают. Порядок задаёт вызывающий код.
 */
async function loadVisibleProductMap(productIds: string[]): Promise<Map<string, any>> {
  const out = new Map<string, any>();
  const ids = Array.from(new Set(productIds));
  if (ids.length === 0) return out;
  const rows: any[] = await prisma.product.findMany({ where: { AND: [SHOP_VISIBLE_IN_SHOWCASE_WHERE, { id: { in: ids } }] } });
  const withArticles: any[] = await Promise.all(rows.map((r) => ensureShopArticle(r)));
  const statsMap = await getReviewStatsMap(withArticles);
  const variantsMap = await getProductVariantsMap(withArticles);
  for (const p of withArticles) out.set(p.id, { ...toShopProduct(p), ...statsMap.get(p.id), variants: variantsMap.get(p.id) });
  return out;
}

/** Видимые товары СТРОГО в порядке списка id; невидимые пропускаются. */
async function loadVisibleProductsInOrder(productIds: string[]) {
  const map = await loadVisibleProductMap(productIds);
  return productIds.filter((id) => map.has(id)).map((id) => map.get(id));
}

/** Опубликованная витрина по id или null (скрытая для приложения не существует). */
async function findPublished(id: string) {
  return prisma.showcase.findFirst({ where: { id, published: true } });
}

/** Список опубликованных витрин — иконки под главным баннером. */
showcasesRouter.get('/', async (req, res) => {
  try {
    const rows = await prisma.showcase.findMany({
      where: { published: true },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    });
    // Плитки-кнопки знают только новые версии приложения: «Магазин у дома» (type market) — с ?v=2,
    // «Магазин одежды» (type clothes) — с ?v=3. Старые показали бы их пустой витриной.
    const v = Number(req.query.v ?? 0) || 0;
    res.json(
      rows
        .filter((r: any) => (r.type !== 'market' || v >= 2) && (r.type !== 'clothes' || v >= 3))
        .map(publicShowcase),
    );
  } catch (err: any) {
    logger.error({ err }, '[Showcases API] GET / упал');
    const mapped = mapDbError(err);
    if (mapped) return res.status(mapped.status === 404 ? 500 : mapped.status).json(mapped.body);
    res.status(500).json({ error: 'Не удалось получить витрины' });
  }
});

/**
 * «Мир одежды» (витрина type=clothes): разделы Женщины / Мужчины / Дети.
 * Отдаёт настройки разделов (баннеры, иконки, акции), «в тренде», бренды с описанием
 * и все видимые товары с заданным «Для кого» — вешалку, бренды и карточки категории
 * приложение собирает из них само. ВАЖНО: объявлен раньше '/:id'.
 */
showcasesRouter.get('/clothes-world', async (_req, res) => {
  try {
    const showcase: any = await prisma.showcase.findFirst({
      where: { type: 'clothes', published: true },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    });
    const cfg = readClothesConfig(showcase?.config);
    const rows: any[] = await prisma.product.findMany({
      where: { AND: [SHOP_VISIBLE_IN_SHOWCASE_WHERE, { gender: { not: null } }] },
      orderBy: { updatedAt: 'desc' },
      take: 800,
    });
    const withArticles: any[] = await Promise.all(rows.map((r) => ensureShopArticle(r)));
    const statsMap = await getReviewStatsMap(withArticles);
    const variantsMap = await getProductVariantsMap(withArticles);
    const products = withArticles.map((p) => ({ ...toShopProduct(p), ...statsMap.get(p.id), variants: variantsMap.get(p.id) }));
    const brands = await prisma.clothesBrand.findMany({ orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] });

    // «Сейчас в тренде» (авто): самые заказываемые за 30 дней; не хватает — новые товары раздела.
    const since = new Date(Date.now() - 30 * 24 * 3600 * 1000);
    const orders = await prisma.shopOrder.findMany({ where: { createdAt: { gte: since }, status: { not: 'cancelled' } }, select: { items: true }, take: 3000 });
    const top = topSkus(orders.map((o: any) => o.items), 200);

    const sections: Record<string, any> = {};
    for (const key of CLOTHES_SECTIONS) {
      const c = cfg[key];
      const mine = products.filter((p: any) => inSection(p.gender, key));
      const skus = new Set(mine.map((p: any) => p.sku));
      let trending: string[] =
        c.trending.mode === 'manual' ? c.trending.skus.filter((s) => skus.has(s)) : top.filter((s) => skus.has(s));
      if (trending.length < 6) for (const p of mine) if (trending.length < 12 && !trending.includes(p.sku)) trending.push(p.sku);
      trending = trending.slice(0, 20);
      sections[key] = { title: SECTION_TITLES[key], banners: c.banners, icons: c.icons, promos: c.promos, trending };
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      title: showcase?.title ?? 'Мир одежды',
      // Обувь: 'shelf' — полки с подсветкой, 'air' — «в воздухе» по дуге.
      shoesView: readShoesView(showcase?.config),
      // Кроссовки, которые крутятся на 360° в шторке: sku товара → кадры.
      shoe360: readShoe360(showcase?.config),
      sections,
      brands: brands.map((b: any) => ({ name: b.name, logoUrl: b.logoUrl ?? null, description: b.description ?? null })),
      products,
    });
  } catch (err: any) {
    logger.error({ err }, '[Showcases API] GET /clothes-world упал');
    const mapped = mapDbError(err);
    if (mapped) return res.status(mapped.status === 404 ? 500 : mapped.status).json(mapped.body);
    res.status(500).json({ error: 'Не удалось загрузить «Мир одежды»' });
  }
});

/** Страница витрины: шапка, баннер и опубликованные подборки с товарами. */
showcasesRouter.get('/:id', async (req, res) => {
  try {
    const showcase = await findPublished(req.params.id);
    if (!showcase) return res.status(404).json({ error: 'Витрина не найдена' });
    const collections = await prisma.showcaseCollection.findMany({
      where: { showcaseId: showcase.id, published: true },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      include: { items: { orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }] } },
    });
    const links = await prisma.showcaseProduct.findMany({
      where: { showcaseId: showcase.id },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    });
    // Один набор запросов на всю страницу (товары витрины + подборки), а не по запросу на каждую.
    const map = await loadVisibleProductMap([
      ...links.map((l: any) => l.productId),
      ...collections.flatMap((c: any) => c.items.map((i: any) => i.productId)),
    ]);
    const outCollections: any[] = [];
    for (const c of collections) {
      const products = c.items.map((i: any) => map.get(i.productId)).filter((x: any) => x !== undefined);
      // Пустая подборка (все товары скрыты) покупателю не нужна.
      if (products.length > 0) outCollections.push({ id: c.id, title: c.title, products });
    }
    // banners / videoUrl — только на странице витрины; список (иконки) не меняется.
    // bigBanners — большая карусель сверху (пусто → запасной bannerUrl, как раньше);
    // smallBanners — маленькая карусель ниже (то же, что banners, оставлено для совместимости).
    const smallBanners: string[] = Array.isArray(showcase.banners) ? showcase.banners : [];
    const bigItems = bigBannerItemsOf(showcase); // {url, text, sizes, textColor}; пусто → запасной bannerUrl
    res.json({
      ...publicShowcase(showcase),
      // bigBanners — только ссылки (как раньше); bigBannerItems — те же баннеры с текстом (многострочный, \n), sizes (размер в % для каждой строки; по умолчанию 20) и цветом текста.
      bigBanners: bigItems.map((b) => b.url),
      bigBannerItems: bigItems,
      smallBanners,
      // До 20 видео витрины (URL); нет видео — [].
      videos: parseVideos(showcase.videos, MAX_SHOWCASE_VIDEOS),
      banners: smallBanners,
      videoUrl: showcase.videoUrl ?? null,
      // Бегущая строка: текст и цвета (текст пуст → null и цвета null; строки в приложении нет).
      ...tickerOf(showcase),
      // Товары именно этой витрины в порядке админки (видимые покупателю); нет товаров — [].
      products: links
        .map((l: any) => map.get(l.productId))
        .filter((x: any) => x !== undefined)
        .map((p: any) => ({ ...p, image: Array.isArray(p.images) && p.images.length ? p.images[0] : null, shopArticle: p.article ?? null })),
      collections: outCollections,
      // «Бьюти-полка» под бегущей строкой; выключена — null.
      beautyShelf: publicBeautyShelf(showcase.config, showcase.title, links.map((l: any) => l.productId), map),
    });
  } catch (err: any) {
    logger.error({ err }, '[Showcases API] GET /:id упал');
    const mapped = mapDbError(err);
    if (mapped) return res.status(mapped.status === 404 ? 500 : mapped.status).json(mapped.body);
    res.status(500).json({ error: 'Не удалось получить витрину' });
  }
});

/**
 * Каталог товаров витрины. Порядок по умолчанию — заданный администратором.
 * Необязательно: ?q= (поиск по названию), ?sort=price_asc|price_desc|name.
 */
showcasesRouter.get('/:id/products', async (req, res) => {
  try {
    const showcase = await findPublished(req.params.id);
    if (!showcase) return res.status(404).json({ error: 'Витрина не найдена' });
    const links = await prisma.showcaseProduct.findMany({
      where: { showcaseId: showcase.id },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    });
    let products = await loadVisibleProductsInOrder(links.map((l: any) => l.productId));

    const q = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
    if (q) products = products.filter((p) => String(p.name ?? '').toLowerCase().includes(q));

    const sort = typeof req.query.sort === 'string' ? req.query.sort : '';
    if (sort === 'price_asc') products = [...products].sort((a, b) => (a.price ?? 0) - (b.price ?? 0));
    else if (sort === 'price_desc') products = [...products].sort((a, b) => (b.price ?? 0) - (a.price ?? 0));
    else if (sort === 'name') products = [...products].sort((a, b) => String(a.name).localeCompare(String(b.name), 'ru'));

    res.json(products);
  } catch (err: any) {
    logger.error({ err }, '[Showcases API] GET /:id/products упал');
    const mapped = mapDbError(err);
    if (mapped) return res.status(mapped.status === 404 ? 500 : mapped.status).json(mapped.body);
    res.status(500).json({ error: 'Не удалось получить товары витрины' });
  }
});
