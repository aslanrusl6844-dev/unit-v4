// Название и цена в заказе сверяются с базой: приложение их только показывает, решает сервер.
import { prisma } from '../db/prisma';
import { parseQuantityVariants } from './productExtras';

export interface OrderLine { sku: string; name: string; price: number; quantity: number; variant?: string | null }
type Row = { name: string; shopPrice: number | null; quantityVariants?: unknown };

/** По какой цене эта строка продаётся сейчас: у варианта «3 шт» своя цена, иначе обычная. */
export function priceOf(p: Row, variant?: string | null): number | null {
  const said = /(\d+(?:[.,]\d+)?)\s*(шт|кг)/iu.exec(variant ?? '');
  const v = said && parseQuantityVariants(p.quantityVariants).find((x) => x.quantity === Number(said[1].replace(',', '.')) && x.unit === said[2].toLowerCase());
  return v ? v.price : p.shopPrice;
}

export type Checked<T> = { ok: true; items: Array<Omit<T, 'variant'>> } | { ok: false; body: { error: string; reason: string; sku: string; price?: number } };
export async function checkOrderItems<T extends OrderLine>(items: T[]): Promise<Checked<T>> {
  const skus = [...new Set(items.map((i) => i.sku))];
  const rows = await prisma.product.findMany({ where: { OR: [{ sku: { in: skus } }, { shopArticle: { in: skus } }] }, select: { sku: true, shopArticle: true, name: true, shopPrice: true, quantityVariants: true } });
  const out: Array<Omit<T, 'variant'>> = [];
  for (const { variant, ...i } of items) {
    const p = rows.find((r) => r.shopArticle === i.sku) ?? rows.find((r) => r.sku === i.sku);
    const price = p ? priceOf(p, variant) : null;
    if (!p || price == null) return { ok: false, body: { error: `«${i.name}» больше не продаётся. Уберите товар из корзины`, reason: 'gone', sku: i.sku } };
    if (Math.abs(price - i.price) >= 1) return { ok: false, body: { error: `Цена на «${p.name}» изменилась: теперь ${price.toLocaleString('ru-RU')} ₸. Обновите каталог и оформите заказ ещё раз`, reason: 'price_changed', sku: i.sku, price } };
    // Название тоже из базы: иначе под артикулом дешёвого товара можно вписать дорогой.
    out.push({ ...i, price, name: variant ? `${p.name} (${variant})` : p.name });
  }
  return { ok: true, items: out };
}
