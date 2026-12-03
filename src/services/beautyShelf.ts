import { z } from 'zod';

/**
 * «Бьюти-полка» витрины бренда (Showcase.config.beautyShelf): под бегущей строкой —
 * товары на подставках, лента сама едет, нажали — карточка с «В корзину».
 * items — товары на полке и их фото без фона (img), которые продавец загрузил сам.
 * На полке только товары с загруженным фото; нет ни одного — полки нет.
 */
const url = z.string().trim().max(2000).regex(/^https?:\/\/\S+$/i, 'Ссылка на картинку — http(s)://');
export const beautyShelfSchema = z.object({
  enabled: z.boolean().default(false),
  title: z.string().trim().max(60).nullable().optional(),
  bg: url.nullable().optional(),
  items: z.array(z.object({ productId: z.string().min(1).max(64), img: url.nullable().optional() })).max(40).default([]),
  // Номер правки: админка присылает тот, что загрузила; не совпал — полку уже поменяли
  // в другом окне (или страница старая), сохранять поверх нельзя.
  rev: z.number().int().min(0).optional(),
});
export type BeautyShelf = z.infer<typeof beautyShelfSchema>;
export const DEFAULT_BG = 'https://unit-v4.vercel.app/beauty/bg/shelves.jpg';

export function readBeautyShelf(config: unknown): BeautyShelf {
  const raw = config && typeof config === 'object' ? (config as any).beautyShelf : undefined;
  const parsed = beautyShelfSchema.safeParse(raw ?? {});
  return parsed.success ? { ...parsed.data, rev: parsed.data.rev ?? 0 } : { enabled: false, title: null, bg: null, items: [], rev: 0 };
}

/** Для приложения: null — полки нет; иначе заголовок, фон и товары (sku + фото без фона) в порядке полки. */
export function publicBeautyShelf(
  config: unknown,
  showcaseTitle: string,
  productIds: string[],
  map: Map<string, any>,
): { title: string; bg: string | null; items: { sku: string; img: string | null }[] } | null {
  const s = readBeautyShelf(config);
  if (!s.enabled) return null;
  void productIds;
  const items = s.items
    .map((i) => {
      const p = map.get(i.productId);
      if (!p || !i.img) return null;
      return { sku: String(p.sku), img: i.img };
    })
    .filter((x): x is { sku: string; img: string } => !!x);
  if (!items.length) return null;
  // Фон по умолчанию — магазин с арками и подсвеченными полками (public/beauty/bg).
  return { title: s.title?.trim() || `${showcaseTitle} на полке`, bg: s.bg ?? DEFAULT_BG, items };
}
