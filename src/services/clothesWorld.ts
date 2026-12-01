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
  // вид товара («Платья»); пусто — вся категория; несколько написаний через запятую («Толстовки, Толстовка, Худи»)
  type: short(200).nullable().optional(),
  page: z.enum(['list', 'shoes']).optional(), // shoes — открывает полки обуви
  promos: z.array(banner).max(10).optional(), // страница категории: плашки «Акции» в самом верху
  banners: z.array(banner).max(10).optional(), // страница категории: рекламные баннеры
  banners2: z.array(banner).max(10).optional(), // страница категории: баннер-акция после брендов
  banners2Auto: z.boolean().optional(), // листать ли его сам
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

/**
 * Заготовка иконок по разделам (кнопка «Заготовить стандартные иконки»): название, картинка
 * из public/clothes-icons, категория товара и вид (несколько написаний через запятую).
 * Уже существующие иконки с тем же названием не трогаем.
 */
const ICON_BASE = 'https://unit-v4.vercel.app/clothes-icons/';
type Preset = [title: string, img: string, type: string | null, page?: 'shoes'];
const PRESETS: Record<ClothesSection, { category: string; items: Preset[] }> = {
  women: {
    category: 'Женская одежда',
    items: [
      ['Платья', 'dress', 'Платья, Платье'],
      ['Блузки и рубашки', 'blouse', 'Блузки, Блузка, Рубашки, Рубашка'],
      ['Футболки и топы', 'tshirt', 'Футболки, Футболка, Топы, Топ'],
      ['Свитеры', 'sweater', 'Свитеры, Свитер, Кардиганы, Кардиган, Джемперы, Джемпер'],
      ['Толстовки', 'hoodie', 'Толстовки, Толстовка, Худи, Свитшоты, Свитшот'],
      ['Джинсы', 'jeans', 'Джинсы'],
      ['Брюки и шорты', 'pants', 'Брюки, Шорты, Леггинсы'],
      ['Юбки', 'skirt', 'Юбки, Юбка'],
      ['Костюмы', 'suit-w', 'Костюмы, Костюм'],
      ['Верхняя одежда', 'coat', 'Верхняя одежда, Куртки, Куртка, Пальто, Плащи'],
      ['Пуховики', 'puffer', 'Пуховики, Пуховик'],
      ['Спорт', 'sport-w', 'Спортивная одежда, Спорт'],
      ['Бельё', 'lingerie', 'Бельё, Белье, Нижнее бельё'],
      ['Домашнее', 'pajamas', 'Домашняя одежда, Пижамы, Пижама, Халаты'],
      ['Купальники', 'swimsuit', 'Купальники, Купальник'],
      ['Обувь', 'heels', null, 'shoes'],
      ['Сумки', 'bag', 'Сумки, Сумка'],
      ['Украшения', 'jewelry', 'Украшения, Бижутерия'],
      ['Аксессуары', 'scarf', 'Аксессуары, Шарфы, Платки, Ремни'],
      ['Большие размеры', 'plus', 'Большие размеры'],
    ],
  },
  men: {
    category: 'Мужская одежда',
    items: [
      ['Футболки и поло', 'tshirt', 'Футболки, Футболка, Поло'],
      ['Рубашки', 'shirt', 'Рубашки, Рубашка'],
      ['Толстовки', 'hoodie', 'Толстовки, Толстовка, Худи, Свитшоты, Свитшот'],
      ['Свитеры', 'sweater', 'Свитеры, Свитер, Джемперы, Джемпер, Кардиганы'],
      ['Джинсы', 'jeans', 'Джинсы'],
      ['Брюки', 'pants', 'Брюки, Штаны, Чиносы, Карго'],
      ['Шорты', 'shorts', 'Шорты'],
      ['Костюмы', 'suit-m', 'Костюмы, Костюм, Пиджаки, Пиджак'],
      ['Верхняя одежда', 'coat', 'Верхняя одежда, Куртки, Куртка, Пальто'],
      ['Пуховики', 'puffer', 'Пуховики, Пуховик'],
      ['Спорт', 'sport-m', 'Спортивная одежда, Спорт, Спортивные костюмы'],
      ['Бельё и носки', 'briefs', 'Бельё, Белье, Носки, Трусы'],
      ['Домашнее', 'home', 'Домашняя одежда, Пижамы, Халаты'],
      ['Обувь', 'shoes', null, 'shoes'],
      ['Сумки и рюкзаки', 'backpack', 'Сумки, Рюкзаки, Рюкзак'],
      ['Часы', 'watch', 'Часы'],
      ['Головные уборы', 'cap', 'Головные уборы, Кепки, Шапки'],
      ['Аксессуары', 'belt', 'Аксессуары, Ремни, Ремень, Галстуки'],
      ['Большие размеры', 'plus', 'Большие размеры'],
    ],
  },
  kids: {
    category: 'Детская одежда',
    items: [
      ['Малыши 0–2', 'baby', 'Для малышей, Малыши'],
      ['Девочки', 'girl', 'Для девочек'],
      ['Мальчики', 'boy', 'Для мальчиков'],
      ['Боди', 'bodysuit', 'Боди, Комбинезоны, Комбинезон, Ползунки'],
      ['Футболки', 'tshirt', 'Футболки, Футболка'],
      ['Платья', 'dress', 'Платья, Платье'],
      ['Брюки и джинсы', 'jeans', 'Брюки, Джинсы, Штаны'],
      ['Толстовки', 'hoodie', 'Толстовки, Толстовка, Худи'],
      ['Верхняя одежда', 'coat', 'Верхняя одежда, Куртки, Куртка'],
      ['Пуховики', 'puffer', 'Пуховики, Пуховик'],
      ['Школьная форма', 'school', 'Школьная форма, Школа'],
      ['Спорт', 'ball', 'Спортивная одежда, Спорт'],
      ['Пижамы', 'pajamas', 'Пижамы, Пижама'],
      ['Бельё и носки', 'socks', 'Бельё, Белье, Носки, Колготки'],
      ['Обувь', 'sneakers', null, 'shoes'],
      ['Шапки и варежки', 'mittens', 'Шапки, Шапка, Варежки, Перчатки'],
      ['Рюкзаки', 'backpack', 'Рюкзаки, Рюкзак'],
      ['Аксессуары', 'bow', 'Аксессуары'],
    ],
  },
};

/** Добавляет к иконкам раздела недостающие стандартные (по названию, без учёта регистра). */
export function withPresetIcons(sec: ClothesSection, icons: ClothesSectionConfig['icons']): ClothesSectionConfig['icons'] {
  const have = new Set(icons.map((i) => i.title.trim().toLowerCase()));
  // «Толстовка» и «Толстовки» — одна иконка.
  const stem = (t: string) => t.trim().toLowerCase().replace(/[иыа]$/u, '');
  const haveStem = new Set(icons.map((i) => stem(i.title)));
  const p = PRESETS[sec];
  const add = p.items
    .filter(([title]) => !have.has(title.toLowerCase()) && !haveStem.has(stem(title)))
    .map(([title, img, type, page], n) => ({
      id: `p-${sec}-${n}-${img}`,
      title,
      img: ICON_BASE + img + '.png',
      category: page === 'shoes' ? 'Обувь' : p.category,
      type,
      page: page ?? ('list' as const),
      banners: [],
    }));
  return [...icons, ...add];
}
