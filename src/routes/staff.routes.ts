import express, { Router } from 'express';
import { randomBytes, randomUUID } from 'crypto';
import { z } from 'zod';
import { prisma } from '../db/prisma';
import { logger } from '../utils/logger';
import { SHOP_CATEGORIES, isValidShopCategory } from '../config/shopCategories';
import { SHOP_CATALOG_CANON } from '../config/shopCatalogCanon';
import { SHOP_TYPE_REQUIRED_FOR_SALE } from '../config/shopRules';
import { maybeGenerateShopArticle } from '../services/shopArticle';
import { quantityVariantsSchema, serializeJsonArray, parseQuantityVariants } from '../services/productExtras';
import { isR2Configured, presignR2Upload, uploadPublicFile, activeStorage } from '../services/mediaStorage.service';
import {
  STAFF_ROLES,
  logoutStaff,
  maskPhone,
  normalizeStaffPhone,
  requestStaffCode,
  requireStaff,
  verifyStaffCode,
  type StaffContext,
} from '../services/staff.service';

/**
 * /api/staff — телефонная админка сотрудников (/seller/). Basic-вход админки здесь НЕ нужен
 * (путь в списке isPublicApiPath), вместо него — токен сотрудника (Bearer). Открыты без токена
 * только /auth/request-code и /auth/verify; всё остальное — после requireStaff().
 * Сотрудник видит и меняет только товары My Market, только поля витрины.
 *
 * /api/staff-admin — для владельца (обычный Basic-вход админки): список сотрудников, коды,
 * товары «на проверке».
 */
export const staffRouter = Router();
export const staffAdminRouter = Router();

const noStore = (_req: express.Request, res: express.Response, next: express.NextFunction) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
};
staffRouter.use(noStore);
staffAdminRouter.use(noStore);

// ---------------------------------------------------------------------
// Вход
// ---------------------------------------------------------------------
staffRouter.post('/auth/request-code', async (req, res) => {
  try {
    const r = await requestStaffCode(req.body?.phone);
    if (!r.ok) {
      if (r.retryAfter) res.setHeader('Retry-After', String(r.retryAfter));
      return res.status(r.status).json({ error: r.error });
    }
    res.json({ ok: true, via: r.via });
  } catch (err: any) {
    logger.error({ err }, '[Staff] request-code упал');
    res.status(500).json({ error: 'Не удалось отправить код' });
  }
});

staffRouter.post('/auth/verify', async (req, res) => {
  try {
    const r = await verifyStaffCode(req.body?.phone, req.body?.code);
    if (!r.ok) return res.status(r.status).json({ error: r.error });
    res.json({ token: r.token, staff: r.staff });
  } catch (err: any) {
    logger.error({ err }, '[Staff] verify упал');
    res.status(500).json({ error: 'Не удалось проверить код' });
  }
});

// Всё ниже — только с токеном сотрудника.
staffRouter.use(requireStaff());
const who = (req: express.Request) => (req as any).staff as StaffContext;

staffRouter.get('/me', (req, res) => {
  const s = who(req);
  res.json({ id: s.id, name: s.name, role: s.role, canPublish: s.canPublish });
});

staffRouter.post('/auth/logout', async (req, res) => {
  await logoutStaff(who(req).sessionId);
  res.json({ ok: true });
});

staffRouter.get('/catalog', (_req, res) => {
  res.json({ categories: SHOP_CATEGORIES, canon: SHOP_CATALOG_CANON });
});

// ---------------------------------------------------------------------
// Товары My Market
// ---------------------------------------------------------------------
export type StaffStatus = 'shown' | 'review' | 'removed' | 'draft';

export function parseImages(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export function staffStatusOf(p: { shopActive: boolean; staffReview: boolean; shopRemovedAt?: Date | null }): StaffStatus {
  if (p.shopActive) return 'shown';
  if (p.staffReview) return 'review';
  if (p.shopRemovedAt) return 'removed';
  return 'draft';
}

const MM_BASE_WHERE = { sellerId: null, showcaseOnly: false, shopArchived: false } as const;
const MM_LIST_WHERE = {
  ...MM_BASE_WHERE,
  OR: [{ shopActive: true }, { shopPrice: { not: null } }, { addedByStaffId: { not: null } }, { staffReview: true }],
};

const PRODUCT_SELECT = {
  id: true, name: true, category: true, subcategory: true, type: true, brand: true, shopPrice: true, shopOldPrice: true,
  shopStock: true, description: true, images: true, marketImages: true, videos: true, shopActive: true, staffReview: true,
  shopArticle: true, addedByStaffId: true, updatedAt: true,
  composition: true, sizes: true, quantityVariants: true, variantGroup: true, variantLabel: true, shopRemovedAt: true,
  weightKg: true,
} as const;

function toStaffProduct(p: any) {
  const images = parseImages(p.images);
  return {
    id: p.id,
    name: p.name,
    category: p.category ?? null,
    subcategory: p.subcategory ?? null,
    type: p.type ?? null,
    brand: p.brand ?? null,
    price: p.shopPrice ?? null,
    oldPrice: p.shopOldPrice ?? null,
    stock: p.shopStock ?? 0,
    description: p.description ?? null,
    images,
    cover: images[0] ?? parseImages(p.marketImages)[0] ?? null,
    videos: Array.isArray(p.videos) ? p.videos : [],
    status: staffStatusOf(p),
    article: p.shopArticle ?? null,
    addedByStaffId: p.addedByStaffId ?? null,
    updatedAt: p.updatedAt,
    composition: p.composition ?? null,
    // Вес храним в кг (weightKg), но наружу отдаём в граммах целым числом — так форма
    // показывает точное значение без ошибок округления (0.8 кг → 800 г).
    weightGrams: p.weightKg != null ? Math.round(p.weightKg * 1000) : null,
    sizes: Array.isArray(p.sizes) ? p.sizes : [],
    quantityVariants: parseQuantityVariants(p.quantityVariants),
    variantGroup: p.variantGroup ?? null,
    variantLabel: p.variantLabel ?? null,
  };
}

staffRouter.get('/products', async (req, res) => {
  const status = String(req.query.status ?? 'all');
  const q = String(req.query.q ?? '').trim().slice(0, 80);
  const where: any = { ...MM_LIST_WHERE, AND: [] as any[] };
  if (status === 'shown') where.AND.push({ shopActive: true });
  else if (status === 'review') where.AND.push({ shopActive: false, staffReview: true });
  else if (status === 'draft') where.AND.push({ shopActive: false, staffReview: false, shopRemovedAt: null });
  else if (status === 'removed') where.AND.push({ shopActive: false, staffReview: false, shopRemovedAt: { not: null } });
  if (q) where.AND.push({ OR: [{ name: { contains: q, mode: 'insensitive' } }, { shopArticle: { contains: q } }, { sku: { contains: q, mode: 'insensitive' } }] });
  try {
    const [rows, counts] = await Promise.all([
      prisma.product.findMany({ where, select: PRODUCT_SELECT, orderBy: { updatedAt: 'desc' }, take: 150 }),
      Promise.all([
        prisma.product.count({ where: MM_LIST_WHERE }),
        prisma.product.count({ where: { ...MM_LIST_WHERE, shopActive: true } }),
        prisma.product.count({ where: { ...MM_LIST_WHERE, shopActive: false, staffReview: true } }),
        prisma.product.count({ where: { ...MM_LIST_WHERE, shopActive: false, staffReview: false, shopRemovedAt: { not: null } } }),
      ]),
    ]);
    const [all, shown, review, removed] = counts;
    res.json({ products: rows.map(toStaffProduct), counts: { all, shown, review, removed, draft: Math.max(0, all - shown - review - removed) } });
  } catch (err: any) {
    logger.error({ err }, '[Staff] список товаров упал');
    res.status(500).json({ error: 'Не удалось загрузить товары' });
  }
});

staffRouter.get('/products/:id', async (req, res) => {
  const p = await prisma.product.findFirst({ where: { id: req.params.id, ...MM_BASE_WHERE }, select: PRODUCT_SELECT });
  if (!p) return res.status(404).json({ error: 'Товар не найден' });
  res.json(toStaffProduct(p));
});

const httpsUrl = z.string().trim().max(2000).regex(/^https:\/\/\S+$/i, 'Нужна ссылка https://');
export const staffProductSchema = z.object({
  name: z.string().trim().min(2, 'Название слишком короткое').max(200),
  category: z.string().trim().max(80).nullable().optional(),
  subcategory: z.string().trim().max(120).nullable().optional(),
  type: z.string().trim().max(120).nullable().optional(),
  brand: z.string().trim().max(80).nullable().optional(),
  price: z.number().nonnegative().max(100_000_000).nullable().optional(),
  oldPrice: z.number().nonnegative().max(100_000_000).nullable().optional(),
  stock: z.number().int().nonnegative().max(1_000_000).optional(),
  // Вес единицы товара в граммах (форма отдаёт граммами; в базе лежит кг — weightKg). До 1000 кг.
  weightGrams: z.number().int().positive().max(1_000_000).nullable().optional(),
  description: z.string().trim().max(5000).nullable().optional(),
  images: z.array(httpsUrl).max(15).optional(),
  videos: z.array(httpsUrl).max(3).optional(),
  // Детали карточки: состав, размеры одежды, варианты количества (1/2/3 шт с ценой), подпись варианта (цвет/объём).
  composition: z.string().trim().max(3000).nullable().optional(),
  sizes: z.array(z.string().trim().min(1).max(12)).max(20).optional(),
  quantityVariants: quantityVariantsSchema.nullable().optional(),
  variantLabel: z.string().trim().max(40).nullable().optional(),
  show: z.boolean().default(false),
});
export type StaffProductInput = z.infer<typeof staffProductSchema>;

/** Чего не хватает, чтобы показать товар в приложении (пусто — можно). */
export function missingForShow(p: { category?: string | null; type?: string | null; price?: number | null; images?: string[] }): string[] {
  const miss: string[] = [];
  if (!p.category || !isValidShopCategory(p.category)) miss.push('категория');
  if (SHOP_TYPE_REQUIRED_FOR_SALE && !p.type) miss.push('подкатегория (тип)');
  if (p.price == null || p.price <= 0) miss.push('цена');
  if (!p.images || p.images.length === 0) miss.push('хотя бы одно фото');
  return miss;
}

function fieldsFrom(d: StaffProductInput) {
  const data: Record<string, any> = { name: d.name };
  if (d.category !== undefined) data.category = d.category || null;
  if (d.subcategory !== undefined) data.subcategory = d.subcategory || null;
  if (d.type !== undefined) data.type = d.type || null;
  if (d.brand !== undefined) data.brand = d.brand || null;
  if (d.price !== undefined) data.shopPrice = d.price;
  if (d.oldPrice !== undefined) data.shopOldPrice = d.oldPrice;
  if (d.stock !== undefined) data.shopStock = d.stock;
  if (d.weightGrams != null) data.weightKg = d.weightGrams / 1000; // граммы с формы → кг в базе
  if (d.description !== undefined) data.description = d.description || null;
  if (d.images !== undefined) data.images = JSON.stringify(d.images);
  if (d.videos !== undefined) data.videos = d.videos;
  if (d.composition !== undefined) data.composition = d.composition || null;
  if (d.sizes !== undefined) data.sizes = [...new Set(d.sizes)];
  if (d.quantityVariants !== undefined) data.quantityVariants = serializeJsonArray(d.quantityVariants);
  if (d.variantLabel !== undefined) data.variantLabel = d.variantLabel || null;
  return data;
}

async function saveProduct(req: express.Request, res: express.Response, existingId: string | null) {
  const parsed = staffProductSchema.safeParse(req.body);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return res.status(400).json({ error: first?.message || 'Проверьте поля', details: parsed.error.flatten() });
  }
  const staff = who(req);
  const d = parsed.data;
  const data = fieldsFrom(d);

  let current: any = null;
  if (existingId) {
    current = await prisma.product.findFirst({ where: { id: existingId, ...MM_BASE_WHERE }, select: PRODUCT_SELECT });
    if (!current) return res.status(404).json({ error: 'Товар не найден' });
  }
  const merged = {
    category: data.category !== undefined ? data.category : current?.category,
    type: data.type !== undefined ? data.type : current?.type,
    price: data.shopPrice !== undefined ? data.shopPrice : current?.shopPrice,
    images: d.images !== undefined ? d.images : parseImages(current?.images),
  };

  if (d.show) {
    const miss = missingForShow(merged);
    if (miss.length) return res.status(400).json({ error: `Чтобы показать в приложении, заполните: ${miss.join(', ')}`, missing: miss });
    if (staff.canPublish) Object.assign(data, { shopActive: true, staffReview: false, shopArchived: false, shopRemovedAt: null });
    else data.staffReview = true;
  } else {
    Object.assign(data, { shopActive: false, staffReview: false });
    if (current?.shopActive) data.shopRemovedAt = new Date(); // был в продаже → «Снято с продажи», а не черновик
  }

  const article = await maybeGenerateShopArticle({
    currentShopArticle: current?.shopArticle ?? null,
    effectivePrice: merged.price,
    effectiveActive: data.shopActive,
  });
  if (article) data.shopArticle = article;

  try {
    const saved = existingId
      ? await prisma.product.update({ where: { id: existingId }, data, select: PRODUCT_SELECT })
      : await prisma.product.create({
          data: { ...data, sku: `MM-${randomBytes(5).toString('hex').toUpperCase()}`, costPrice: 0, addedByStaffId: staff.id } as any,
          select: PRODUCT_SELECT,
        });
    logger.info({ staff: staff.id, product: saved.id, show: d.show }, '[Staff] товар сохранён');
    res.status(existingId ? 200 : 201).json(toStaffProduct(saved));
  } catch (err: any) {
    logger.error({ err }, '[Staff] сохранение товара упало');
    res.status(500).json({ error: 'Не удалось сохранить товар' });
  }
}

staffRouter.post('/products', (req, res) => saveProduct(req, res, null));
staffRouter.put('/products/:id', (req, res) => saveProduct(req, res, req.params.id));

// ---------------------------------------------------------------------
// Переключатель «В продаже» в списке: включить — товар в приложении (без права публикации — на проверку),
// выключить — товар убирается из приложения и переходит в черновики. Ничего не удаляется.
// ---------------------------------------------------------------------
const activeSchema = z.object({ active: z.boolean() });
staffRouter.post('/products/:id/active', async (req, res) => {
  const parsed = activeSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Нужно active: true/false' });
  const staff = who(req);
  const cur = await prisma.product.findFirst({ where: { id: req.params.id, ...MM_BASE_WHERE }, select: PRODUCT_SELECT });
  if (!cur) return res.status(404).json({ error: 'Товар не найден' });
  let data: Record<string, any>;
  if (parsed.data.active) {
    const miss = missingForShow({ category: cur.category, type: cur.type, price: cur.shopPrice, images: parseImages(cur.images) });
    if (miss.length) return res.status(400).json({ error: `Чтобы выставить в продажу, заполните: ${miss.join(', ')}`, missing: miss });
    data = staff.canPublish ? { shopActive: true, staffReview: false, shopArchived: false, shopRemovedAt: null } : { staffReview: true };
    const article = await maybeGenerateShopArticle({ currentShopArticle: cur.shopArticle ?? null, effectivePrice: cur.shopPrice, effectiveActive: data.shopActive });
    if (article) data.shopArticle = article;
  } else {
    data = { shopActive: false, staffReview: false, shopRemovedAt: new Date() };
  }
  try {
    const saved = await prisma.product.update({ where: { id: cur.id }, data, select: PRODUCT_SELECT });
    logger.info({ staff: staff.id, product: cur.id, active: parsed.data.active }, '[Staff] переключатель «В продаже»');
    res.json(toStaffProduct(saved));
  } catch (err: any) {
    logger.error({ err }, '[Staff] переключатель «В продаже» упал');
    res.status(500).json({ error: 'Не удалось изменить' });
  }
});

// ---------------------------------------------------------------------
// Варианты (цвет, объём, размер): отдельные товары со своей ценой, остатком и фото,
// связанные общим variantGroup — как вкладка «Варианты» в админке. В приложении
// показываются кружками-переключателями с подписью variantLabel.
// ---------------------------------------------------------------------
staffRouter.get('/products/:id/variants', async (req, res) => {
  const p = await prisma.product.findFirst({ where: { id: req.params.id, ...MM_BASE_WHERE }, select: PRODUCT_SELECT });
  if (!p) return res.status(404).json({ error: 'Товар не найден' });
  if (!p.variantGroup) return res.json({ variants: [] });
  const rows = await prisma.product.findMany({ where: { variantGroup: p.variantGroup, ...MM_BASE_WHERE }, select: PRODUCT_SELECT, orderBy: { createdAt: 'asc' } as any });
  res.json({ variants: rows.map(toStaffProduct) });
});

const variantCreateSchema = z.object({
  label: z.string().trim().min(1, 'Напишите, чем отличается вариант: цвет, объём или размер').max(40),
  currentLabel: z.string().trim().min(1).max(40).optional(),
});
/** Новый вариант текущего товара: копия названия, категории, бренда, описания и состава; фото, цена и остаток — свои. */
export async function createStaffVariant(currentId: string, label: string, currentLabel: string | undefined, staffId: string) {
  const cur = await prisma.product.findFirst({ where: { id: currentId, ...MM_BASE_WHERE }, select: { ...PRODUCT_SELECT, sku: true } });
  if (!cur) throw Object.assign(new Error('Товар не найден'), { status: 404 });
  const myLabel = cur.variantLabel || currentLabel;
  if (!myLabel) throw Object.assign(new Error('Сначала подпишите этот вариант (например «Розовый» или «250 мл»)'), { status: 400 });
  const group = cur.variantGroup ?? randomUUID();
  if (cur.variantGroup) {
    const same = await prisma.product.count({ where: { variantGroup: group, variantLabel: label } });
    if (same) throw Object.assign(new Error(`Вариант «${label}» уже есть`), { status: 409 });
  }
  if (!cur.variantGroup || !cur.variantLabel) await prisma.product.update({ where: { id: cur.id }, data: { variantGroup: group, variantLabel: myLabel } });
  const created = await prisma.product.create({
    data: {
      sku: `MM-${randomBytes(5).toString('hex').toUpperCase()}`, costPrice: 0, addedByStaffId: staffId,
      name: cur.name, category: cur.category, subcategory: cur.subcategory, type: cur.type, brand: cur.brand,
      description: cur.description, composition: cur.composition, sizes: cur.sizes ?? [],
      shopPrice: cur.shopPrice, shopOldPrice: cur.shopOldPrice, shopStock: 0,
      variantGroup: group, variantLabel: label, shopActive: false, staffReview: false,
    } as any,
    select: PRODUCT_SELECT,
  });
  return created;
}
staffRouter.post('/products/:id/variants', async (req, res) => {
  const parsed = variantCreateSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Проверьте поля' });
  try {
    const v = await createStaffVariant(req.params.id, parsed.data.label, parsed.data.currentLabel, who(req).id);
    logger.info({ staff: who(req).id, from: req.params.id, variant: v.id }, '[Staff] новый вариант товара');
    res.status(201).json(toStaffProduct(v));
  } catch (err: any) {
    const status = Number(err?.status) || 500;
    if (status >= 500) logger.error({ err }, '[Staff] вариант не создан');
    res.status(status).json({ error: status >= 500 ? 'Не удалось создать вариант' : String(err.message) });
  }
});

// ---------------------------------------------------------------------
// Фото и видео
// ---------------------------------------------------------------------
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const VIDEO_TYPES = ['video/mp4', 'video/webm', 'video/quicktime'];
export const STAFF_IMAGE_MAX = 3 * 1024 * 1024;
export const STAFF_VIDEO_MAX = 100 * 1024 * 1024;

const imageSchema = z.object({
  filename: z.string().min(1).max(200),
  contentType: z.string().min(1),
  dataBase64: z.string().min(1),
});

staffRouter.post('/media/image', async (req, res) => {
  const parsed = imageSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Неверные данные фото' });
  const { filename, contentType, dataBase64 } = parsed.data;
  if (!IMAGE_TYPES.includes(contentType)) return res.status(400).json({ error: 'Нужно фото JPEG, PNG или WEBP' });
  if (activeStorage(contentType) === 'none') return res.status(501).json({ error: 'Хранилище фото не настроено' });
  const buffer = Buffer.from(dataBase64, 'base64');
  if (buffer.length === 0) return res.status(400).json({ error: 'Пустой файл' });
  if (buffer.length > STAFF_IMAGE_MAX) return res.status(413).json({ error: 'Фото слишком большое (больше 3 МБ)' });
  try {
    const { url } = await uploadPublicFile('image', filename, buffer, contentType);
    res.json({ url });
  } catch (err: any) {
    logger.error({ err }, '[Staff] загрузка фото упала');
    res.status(500).json({ error: 'Не удалось загрузить фото' });
  }
});

const imageUrlSchema = z.object({
  filename: z.string().min(1).max(200),
  contentType: z.string().min(1),
  size: z.number().int().positive(),
});

/**
 * Фото грузится с телефона напрямую в R2 (PUT по ссылке), как видео: без base64 и без сервера в середине —
 * десяток фото сразу по мобильной сети так не обрывается. Нет R2 — 501, телефон грузит старым способом.
 */
staffRouter.post('/media/image-url', async (req, res) => {
  const parsed = imageUrlSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Неверные данные фото' });
  const { filename, contentType, size } = parsed.data;
  if (!IMAGE_TYPES.includes(contentType)) return res.status(400).json({ error: 'Нужно фото JPEG, PNG или WEBP' });
  if (size > STAFF_IMAGE_MAX) return res.status(413).json({ error: 'Фото слишком большое (больше 3 МБ)' });
  if (!isR2Configured()) return res.status(501).json({ error: 'Прямая загрузка не настроена' });
  try {
    const signed = await presignR2Upload(filename, contentType);
    res.json({ ...signed, method: 'PUT', headers: { 'Content-Type': contentType } });
  } catch (err: any) {
    logger.error({ err }, '[Staff] ссылка на загрузку фото не выдана');
    res.status(503).json({ error: 'Хранилище фото недоступно, попробуйте позже' });
  }
});

const videoSchema = z.object({
  filename: z.string().min(1).max(200),
  contentType: z.string().min(1),
  size: z.number().int().positive(),
});

/** Видео грузится с телефона напрямую в R2 (PUT по ссылке), через сервер идёт только ссылка. */
staffRouter.post('/media/video-url', async (req, res) => {
  const parsed = videoSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Неверные данные видео' });
  const { filename, size } = parsed.data;
  // iPhone отдаёт .mov (video/quicktime) — сохраняем как mp4-контейнер, его играют браузеры и приложение.
  const contentType = parsed.data.contentType === 'video/quicktime' ? 'video/mp4' : parsed.data.contentType;
  if (!VIDEO_TYPES.includes(parsed.data.contentType)) return res.status(400).json({ error: 'Нужно видео MP4, MOV или WEBM' });
  if (size > STAFF_VIDEO_MAX) return res.status(413).json({ error: 'Видео больше 100 МБ — обрежьте его' });
  if (!isR2Configured()) return res.status(501).json({ error: 'Загрузка видео не настроена (Cloudflare R2)' });
  try {
    const signed = await presignR2Upload(filename.replace(/\.mov$/i, '.mp4'), contentType);
    res.json({ ...signed, method: 'PUT', headers: { 'Content-Type': contentType } });
  } catch (err: any) {
    logger.error({ err }, '[Staff] ссылка на загрузку видео не выдана');
    res.status(503).json({ error: 'Хранилище видео недоступно, попробуйте позже' });
  }
});

// =====================================================================
// Владелец: /api/staff-admin
// =====================================================================
const memberSchema = z.object({
  name: z.string().trim().min(1, 'Введите имя').max(60),
  phone: z.string().min(10),
  role: z.enum(STAFF_ROLES).default('products'),
  canPublish: z.boolean().default(false),
});
const memberPatchSchema = z.object({
  name: z.string().trim().min(1).max(60).optional(),
  role: z.enum(STAFF_ROLES).optional(),
  canPublish: z.boolean().optional(),
  active: z.boolean().optional(),
});

function toMember(m: any) {
  return {
    id: m.id, name: m.name, phone: maskPhone(m.phone), role: m.role, canPublish: m.canPublish, active: m.active,
    lastLoginAt: m.lastLoginAt, createdAt: m.createdAt,
  };
}

staffAdminRouter.get('/', async (_req, res) => {
  try {
    const [members, codes, review] = await Promise.all([
      prisma.staffMember.findMany({ orderBy: { createdAt: 'asc' } }),
      prisma.staffLoginCode.findMany({
        where: { adminCode: { not: null }, expiresAt: { gt: new Date() } },
        orderBy: { createdAt: 'desc' },
        take: 20,
      }),
      prisma.product.findMany({
        where: { ...MM_BASE_WHERE, shopActive: false, staffReview: true },
        select: PRODUCT_SELECT,
        orderBy: { updatedAt: 'desc' },
        take: 100,
      }),
    ]);
    const names = new Map(members.map((m) => [m.id, m.name]));
    const byPhone = new Map(members.map((m) => [m.phone, m.name]));
    res.json({
      staff: members.map(toMember),
      codes: codes.map((c) => ({ name: byPhone.get(c.phone) ?? '—', phone: maskPhone(c.phone), code: c.adminCode, expiresAt: c.expiresAt })),
      review: review.map((p) => ({ ...toStaffProduct(p), addedBy: p.addedByStaffId ? names.get(p.addedByStaffId) ?? '—' : null })),
      sellerUrl: '/seller/',
    });
  } catch (err: any) {
    logger.error({ err }, '[Staff Admin] список упал');
    res.status(500).json({ error: 'Не удалось загрузить сотрудников' });
  }
});

staffAdminRouter.post('/', async (req, res) => {
  const parsed = memberSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Проверьте поля' });
  const phone = normalizeStaffPhone(parsed.data.phone);
  if (!phone) return res.status(400).json({ error: 'Номер телефона в формате +7 7XX XXX XX XX' });
  try {
    const m = await prisma.staffMember.create({ data: { name: parsed.data.name, phone, role: parsed.data.role, canPublish: parsed.data.canPublish } });
    res.status(201).json(toMember(m));
  } catch (err: any) {
    if (err?.code === 'P2002') return res.status(409).json({ error: 'Этот номер уже добавлен' });
    logger.error({ err }, '[Staff Admin] добавление упало');
    res.status(500).json({ error: 'Не удалось добавить сотрудника' });
  }
});

staffAdminRouter.patch('/:id', async (req, res) => {
  const parsed = memberPatchSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Проверьте поля' });
  try {
    const m = await prisma.staffMember.update({ where: { id: req.params.id }, data: parsed.data });
    if (parsed.data.active === false) await prisma.staffSession.deleteMany({ where: { staffId: m.id } });
    res.json(toMember(m));
  } catch (err: any) {
    if (err?.code === 'P2025') return res.status(404).json({ error: 'Сотрудник не найден' });
    res.status(500).json({ error: 'Не удалось сохранить' });
  }
});

/** Удаляется только доступ сотрудника (запись и его сессии); добавленные им товары остаются. */
staffAdminRouter.delete('/:id', async (req, res) => {
  try {
    await prisma.staffSession.deleteMany({ where: { staffId: req.params.id } });
    await prisma.staffMember.delete({ where: { id: req.params.id } });
    res.json({ ok: true });
  } catch (err: any) {
    if (err?.code === 'P2025') return res.status(404).json({ error: 'Сотрудник не найден' });
    res.status(500).json({ error: 'Не удалось удалить' });
  }
});

staffAdminRouter.post('/review/:productId', async (req, res) => {
  const action = String(req.body?.action ?? '');
  if (action !== 'approve' && action !== 'reject') return res.status(400).json({ error: 'action: approve или reject' });
  const p = await prisma.product.findFirst({ where: { id: req.params.productId, ...MM_BASE_WHERE }, select: PRODUCT_SELECT });
  if (!p) return res.status(404).json({ error: 'Товар не найден' });
  if (action === 'reject') {
    await prisma.product.update({ where: { id: p.id }, data: { staffReview: false } });
    return res.json({ ok: true, status: 'draft' });
  }
  const miss = missingForShow({ category: p.category, type: p.type, price: p.shopPrice, images: parseImages(p.images) });
  if (miss.length) return res.status(400).json({ error: `Не хватает: ${miss.join(', ')}` });
  const article = await maybeGenerateShopArticle({ currentShopArticle: p.shopArticle, effectivePrice: p.shopPrice, effectiveActive: true });
  await prisma.product.update({
    where: { id: p.id },
    data: { shopActive: true, staffReview: false, shopArchived: false, ...(article ? { shopArticle: article } : {}) },
  });
  res.json({ ok: true, status: 'shown' });
});
