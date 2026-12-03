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
export const SHOES_VIEWS = ['shelf', 'air'] as const;
export type ShoesView = (typeof SHOES_VIEWS)[number];
export const clothesConfigSchema = z.object({
  sections: z.object({ women: section, men: section, kids: section }).partial().default({}),
  // Как показывать обувь: полки с подсветкой или «в воздухе» по дуге (барабан).
  shoesView: z.enum(SHOES_VIEWS).optional(),
});

/** 3D-поворот обуви: артикул (sku) товара → папка с кадрами по кругу (00.webp … NN.webp). */
const spinSchema = z.object({ base: z.string().url().max(500), frames: z.number().int().min(8).max(120) });
export type ShoeSpin = z.infer<typeof spinSchema>;
export function readShoe360(raw: unknown): Record<string, ShoeSpin> {
  const m = raw && typeof raw === 'object' ? (raw as any).shoe360 : undefined;
  const out: Record<string, ShoeSpin> = {};
  if (!m || typeof m !== 'object') return out;
  for (const [id, v] of Object.entries(m)) {
    const r = spinSchema.safeParse(v);
    if (r.success && id.length <= 64) out[id] = r.data;
  }
  return out;
}

/** Вид обуви из конфига; нет/битый — полки (как было). */
export function readShoesView(raw: unknown): ShoesView {
  const v = raw && typeof raw === 'object' ? (raw as any).shoesView : undefined;
  return v === 'air' ? 'air' : 'shelf';
}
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
 * Заготовка иконок по разделам (кнопка «Заготовить стандартные иконки»): фото вещи из
 * public/clothes-icons/photo (те же, что в каталоге приложения), категория товара и вид
 * — как в каталоге (shopCatalogCanon), плюс старые написания через запятую.
 * Обувь — категория «Обувь», страница с полками.
 */
const ICON_BASE = 'https://unit-v4.vercel.app/clothes-icons/photo/';
type Preset = [title: string, img: string, type: string, category?: string];
const SHOES = 'Обувь';
const PRESETS: Record<ClothesSection, { category: string; items: Preset[] }> = {
  women: {
    category: 'Женская одежда',
    items: [
      ['Платья и сарафаны', 'wc_platya_i_sarafany', 'Платья и сарафаны, Платья, Платье'],
      ['Блузы и рубашки', 'wc_bluzy_i_rubashki', 'Блузы и рубашки, Блузки, Блузка, Рубашки'],
      ['Футболки и топы', 'wc_futbolki_i_topy', 'Футболки и топы, Футболки, Футболка, Топы'],
      ['Лонгсливы', 'wc_longslivy', 'Лонгсливы, Лонгслив'],
      ['Свитеры и кардиганы', 'wc_dzhempery_svitery_i_kardigany', 'Джемперы, свитеры и кардиганы, Свитеры, Свитер, Кардиганы, Джемперы'],
      ['Толстовки и худи', 'wc_tolstovki_svitshoty_i_hudi', 'Толстовки, свитшоты и худи, Толстовки, Толстовка, Худи, Свитшоты'],
      ['Джинсы', 'wc_dzhinsy_i_dzhegginsy', 'Джинсы и джеггинсы, Джинсы'],
      ['Брюки', 'wc_bryuki_bridzhi_i_kapri', 'Брюки, бриджи и капри, Брюки, Леггинсы'],
      ['Юбки', 'wc_yubki', 'Юбки, Юбка'],
      ['Шорты', 'wc_shorty', 'Шорты'],
      ['Костюмы', 'wc_kostyumy_i_komplekty_odezhdy', 'Костюмы и комплекты одежды, Костюмы, Костюм'],
      ['Пиджаки и жакеты', 'wc_pidzhaki_zhakety_i_zhilety', 'Пиджаки, жакеты и жилеты, Пиджаки, Жакеты'],
      ['Верхняя одежда', 'wc_kurtki_i_puhoviki', 'Верхняя одежда, Куртки, Пуховики, Пальто, Плащи'],
      ['Комбинезоны', 'wc_kombinezony', 'Комбинезоны, Комбинезон'],
      ['Домашняя одежда', 'wc_domashnyaya_odezhda', 'Домашняя одежда, Пижамы, Халаты'],
      ['Бельё', 'wc2_lingerie', 'Бельё, Белье, Нижнее бельё'],
      ['Купальники', 'wc_kupalniki_i_plyazhnaya_odezhda', 'Купальники и пляжная одежда, Купальники, Купальник'],
      ['Туфли и балетки', 'ws_tufli_i_baletki', 'Туфли и балетки, Туфли', SHOES],
      ['Кроссовки и кеды', 'ws_krossovki_i_kedy', 'Кроссовки и кеды, Кроссовки', SHOES],
      ['Ботинки', 'ws_botinki_i_polubotinki', 'Ботинки и полуботинки, Ботинки', SHOES],
      ['Большие размеры', 'wc_odezhda_bolshih_razmerov', 'Одежда больших размеров, Большие размеры'],
    ],
  },
  men: {
    category: 'Мужская одежда',
    items: [
      ['Футболки', 'mc2_tshirts', 'Футболки, Футболка, Футболки и майки, Поло'],
      ['Рубашки', 'mc_rubashki', 'Рубашки, Рубашка'],
      ['Лонгсливы', 'mc_longslivy', 'Лонгсливы, Лонгслив'],
      ['Толстовки и худи', 'mc_tolstovki_svitshoty_i_hudi', 'Толстовки, свитшоты и худи, Толстовки, Толстовка, Худи, Свитшоты'],
      ['Свитеры', 'mc_dzhempery_svitery_i_kardigany', 'Джемперы, свитеры и кардиганы, Свитеры, Свитер, Джемперы'],
      ['Джинсы', 'mc_dzhinsy', 'Джинсы'],
      ['Брюки', 'mc_bryuki', 'Брюки, Штаны, Чиносы, Карго'],
      ['Шорты', 'mc_shorty', 'Шорты'],
      ['Пиджаки', 'mc_pidzhaki_zhilety_i_zhakety', 'Пиджаки, жилеты и жакеты, Пиджаки, Пиджак'],
      ['Костюмы', 'mc_kostyumy_i_komplekty_odezhdy', 'Костюмы и комплекты одежды, Костюмы, Костюм'],
      ['Верхняя одежда', 'mc_verhnyaya_odezhda', 'Верхняя одежда, Куртки, Пуховики, Пальто'],
      ['Домашняя одежда', 'mc_domashnyaya_odezhda', 'Домашняя одежда, Пижамы, Халаты'],
      ['Бельё', 'mc2_lingerie', 'Бельё, Белье, Нижнее бельё, Трусы'],
      ['Носки', 'mc_noski_i_getry', 'Носки и гетры, Носки'],
      ['Пляжная одежда', 'mc_plyazhnaya_odezhda_i_plavki', 'Пляжная одежда, Плавки'],
      ['Туфли', 'ms_tufli', 'Туфли', SHOES],
      ['Кроссовки', 'ms_kedy_krossovki_i_slipony', 'Кеды, кроссовки и слипоны, Кроссовки и кеды, Кроссовки', SHOES],
      ['Ботинки', 'ms_botinki_i_polubotinki', 'Ботинки и полуботинки, Ботинки', SHOES],
      ['Большие размеры', 'mc_odezhda_bolshih_razmerov', 'Одежда больших размеров, Большие размеры'],
    ],
  },
  kids: {
    category: 'Детская одежда',
    items: [
      ['Девочки', 'gc2_girls', 'Одежда для девочек'],
      ['Мальчики', 'gc2_boys', 'Одежда для мальчиков'],
      ['Малыши', 'gc2_newborn', 'Одежда для новорождённых, Одежда для новорожденных'],
      ['Школа', 'gc2_school', 'Школа, Школьная форма'],
      ['Обувь для девочек', 'ks_tufli_i_baletki', 'Обувь для девочек', SHOES],
      ['Обувь для мальчиков', 'ks_krossovki_i_kedy', 'Обувь для мальчиков', SHOES],
    ],
  },
};

function presetIcons(sec: ClothesSection): ClothesSectionConfig['icons'] {
  const p = PRESETS[sec];
  return p.items.map(([title, img, type, category]) => ({
    id: `p-${sec}-${img}`.slice(0, 40),
    title,
    img: ICON_BASE + img + '.jpg',
    category: category ?? p.category,
    type,
    page: category === SHOES ? ('shoes' as const) : ('list' as const),
    banners: [],
  }));
}

const hasPage = (i: ClothesSectionConfig['icons'][number]) =>
  !!((i.banners?.length ?? 0) + (i.promos?.length ?? 0) + (i.banners2?.length ?? 0));

/**
 * Добавляет к иконкам раздела недостающие стандартные (по названию, без учёта регистра).
 * replace=true — заменяет прежние заготовки (id «p-…» / «auto…») новыми фото-иконками;
 * иконки, сделанные вручную, и заготовки, у которых уже есть баннеры страницы, остаются.
 */
export function withPresetIcons(sec: ClothesSection, icons: ClothesSectionConfig['icons'], replace = false): ClothesSectionConfig['icons'] {
  const kept = replace ? icons.filter((i) => !/^(p-|auto)/.test(i.id) || hasPage(i)) : icons;
  // «Толстовка», «Толстовки» и «Толстовки и худи» — одна иконка (сравниваем первое слово без окончания).
  const stem = (t: string) => (t.trim().toLowerCase().split(/[\s,]+/)[0] ?? '').replace(/[иыа]$/u, '');
  const have = new Set(kept.map((i) => stem(i.title)));
  const add = presetIcons(sec).filter((i) => !have.has(stem(i.title)));
  // Сначала стандартные (в порядке каталога), ручные — после них.
  return replace ? [...add, ...kept] : [...kept, ...add];
}
