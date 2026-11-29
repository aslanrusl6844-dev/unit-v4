import { z } from 'zod';

/**
 * «Мир одежды» — настройки витрины type=clothes (Showcase.config).
 * Три раздела: Женщины / Мужчины / Дети. В каждом сверху вниз, как в телефоне:
 *   баннеры (карусель) → иконки каталога (листаются влево) → акции → «Сейчас в тренде».
 * У иконки может быть своя страница категории со своими баннерами; вешалка, бренды и
 * карточки на ней собираются из товаров сами (по gender + category/type).
 */
export const CLOTHES_SECTIONS = ['women', 'men', 'kids'] as const;
export type ClothesSection = (typeof CLOTHES_SECTIONS)[number];
export const SECTION_TITLES: Record<ClothesSection, string> = { women: 'Женщины', men: 'Мужчины', kids: 'Дети' };
export const GENDERS = ['women', 'men', 'kids', 'unisex'] as const;

const url = z.string().trim().max(2000).regex(/^https?:\/\/\S+$/i, 'Ссылка на картинку — http(s)://');
const short = (n: number) => z.string().trim().max(n);

/** Куда ведёт баннер: иконка раздела (её страница), товар или ничего. */
const target = z
  .object({ iconId: short(40).optional(), sku: short(80).optional() })
  .partial()
  .nullable()
  .optional();

const banner = z.object({ img: url, title: short(80).optional(), target });
const icon = z.object({
  id: short(40).min(1),
  title: short(30).min(1),
  img: url.nullable().optional(),
  category: short(80).nullable().optional(), // категория товара («Женская одежда», «Обувь»)
  type: short(80).nullable().optional(), // вид товара («Платья»); пусто — вся категория
  page: z.enum(['list', 'shoes']).optional(), // shoes — открывает полки обуви
  banners: z.array(banner).max(10).optional(), // баннеры страницы категории
});
const section = z.object({
  banners: z.array(banner).max(10).default([]),
  icons: z.array(icon).max(40).default([]),
  promos: z.array(banner).max(10).default([]),
  trending: z.object({ mode: z.enum(['auto', 'manual']).default('auto'), skus: z.array(short(80)).max(30).default([]) }).default({ mode: 'auto', skus: [] }),
});
export const clothesConfigSchema = z.object({
  sections: z.object({ women: section, men: section, kids: section }).partial().default({}),
});
export type ClothesConfig = z.infer<typeof clothesConfigSchema>;
export type ClothesSectionConfig = z.infer<typeof section>;

export function emptySection(): ClothesSectionConfig {
  return { banners: [], icons: [], promos: [], trending: { mode: 'auto', skus: [] } };
}

/** Безопасно прочитать конфиг из БД: всё неверное отбрасывается, разделы всегда есть. */
export function readClothesConfig(raw: unknown): Record<ClothesSection, ClothesSectionConfig> {
  const parsed = clothesConfigSchema.safeParse(raw ?? {});
  const sections = parsed.success ? parsed.data.sections : {};
  const out = {} as Record<ClothesSection, ClothesSectionConfig>;
  for (const k of CLOTHES_SECTIONS) out[k] = (sections as any)[k] ?? emptySection();
  return out;
}

/** Товар попадает в раздел: kids — только детское; women/men — своё + унисекс. */
export function inSection(gender: string | null | undefined, sec: ClothesSection): boolean {
  if (!gender) return false;
  if (sec === 'kids') return gender === 'kids';
  return gender === sec || gender === 'unisex';
}

/**
 * Иконки каталога «по умолчанию» из товаров раздела: группы категория+вид,
 * картинка — фото товара (лучше вешалка/полка), обувь открывает полки.
 */
export function autoIcons(
  products: Array<{ category: string | null; type: string | null; image: string | null; shoes: boolean }>,
): z.infer<typeof icon>[] {
  const groups = new Map<string, { category: string; type: string; img: string | null; n: number; shoes: boolean }>();
  for (const p of products) {
    const category = (p.category || '').trim();
    if (!category) continue;
    const shoes = p.shoes || /обув/i.test(category);
    const type = shoes ? '' : (p.type || '').trim();
    const key = `${category}|${type}`;
    const g = groups.get(key) ?? { category, type, img: null, n: 0, shoes };
    g.n++;
    if (!g.img && p.image) g.img = p.image;
    groups.set(key, g);
  }
  return [...groups.values()]
    .sort((a, b) => b.n - a.n)
    .slice(0, 24)
    .map((g, i) => ({
      id: `auto${i + 1}`,
      title: (g.shoes ? 'Обувь' : g.type || g.category).slice(0, 30),
      img: g.img,
      category: g.category,
      type: g.type || null,
      page: g.shoes ? ('shoes' as const) : ('list' as const),
      banners: [],
    }));
}

/** Самые заказываемые sku из JSON строк заказов. */
export function topSkus(orderItemsJson: string[], limit = 20): string[] {
  const cnt = new Map<string, number>();
  for (const raw of orderItemsJson) {
    try {
      for (const it of JSON.parse(raw) as Array<{ sku?: string; quantity?: number }>) {
        if (it?.sku) cnt.set(it.sku, (cnt.get(it.sku) ?? 0) + (Number(it.quantity) || 1));
      }
    } catch { /* битый JSON пропускаем */ }
  }
  return [...cnt.entries()].sort((a, b) => b[1] - a[1]).slice(0, limit).map(([sku]) => sku);
}
