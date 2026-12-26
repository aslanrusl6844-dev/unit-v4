// «Напомнить, когда появится»: подходит ли товар под просьбу. Лучше промолчать, чем позвать зря:
// iPhone 17 ≠ iPhone 17 Pro, S22 ≠ S22 Ultra, чехол ≠ телефон.
import { latinBrands } from './demand.service';
import { looseKey } from './assistant.service';

export interface Wanted { query: string; memory?: string | null; maxPrice?: number | null; without?: string | null }
export interface Offer { name: string; price: number; extra?: string; about?: string }

const DEVICE = /iphone|ipad|macbook|samsung|galaxy|xiaomi|redmi|poco|honor|huawei|realme|pixel|tecno|infinix|смартфон|телефон|планшет|(?<![\p{L}\d])[asm]\d{2}(?!\d)/u;
const QUALIFIER = new Set(['pro', 'max', 'plus', 'ultra', 'mini', 'air', 'lite', 'fe', 'se', 'fold', 'flip']);
const ACCESSORY = /(?<!\p{L})(чехол|чехл|стекл|пленк|кабел|заряд|адаптер|переходник|ремеш|держател|накладк|бампер|брелок|подставк|защитн|аккумулятор|корпус|case|cover|glass|cable|charger|strap|қап|шыны)/u;
const STOP = new Set(['купить', 'куплю', 'хочу', 'нужен', 'нужна', 'нужно', 'нужны', 'недорого', 'дешево', 'цена', 'в', 'на', 'для', 'с', 'со', 'и', 'из', 'по', 'от', 'до', 'за', 'или', 'the', 'for', 'a', 'гб', 'gb', 'керек', 'үшін']);
const SAME: Record<string, string> = { телефон: 'смартфон', мобильник: 'смартфон', айпад: 'ipad', макбук: 'macbook', ноут: 'ноутбук', телик: 'телевизор', тв: 'телевизор', ультра: 'ultra', плюс: 'plus', мини: 'mini' };
const ENDINGS = ['ами', 'ями', 'ого', 'его', 'ому', 'ему', 'ыми', 'ими', 'ах', 'ях', 'ов', 'ев', 'ей', 'ой', 'ый', 'ий', 'ая', 'яя', 'ое', 'ее', 'ые', 'ие', 'ую', 'юю', 'ом', 'ем', 'ам', 'ям', 'ых', 'их', 'ья', 'ье', 'ьи', 'а', 'я', 'о', 'е', 'ы', 'и', 'у', 'ю', 'ь'];

const plain = (s: string) => latinBrands(s).replace(/ё/g, 'е').replace(/spf[\s-]*(\d+)\s*\+*/g, 'spf $1 ').replace(/(\d)\s*\+/g, '$1 plus ').replace(/promax/g, 'pro max').replace(/(\d)(pro|max|plus|ultra|mini|air|lite|fe)(?!\p{L})/gu, '$1 $2');
/** Основа слова: «детские кроссовки», «детских кроссовок», «детская» сходятся. Числа не трогаем: 11 ≠ 1. */
export function root(w: string): string {
  if (/\d/.test(w)) return w;
  const same = SAME[w];
  if (same) return looseKey(same);
  let t = w;
  if (/[а-я]/.test(t)) {
    const e = ENDINGS.find((x) => t.endsWith(x) && t.length - x.length >= 3);
    if (e) t = t.slice(0, -e.length);
    t = t.replace(/ь$/, '').replace(/([бвгджзклмнпрстфхцчшщ])[ое]к$/, '$1к');
  }
  return looseKey(SAME[t] ?? t) || t;
}
export const words = (s: string) => plain(s).split(/[^\p{L}\d]+/u).filter(Boolean);
const MEMORY = /(?<![\p{L}\d])(\d+)\s?(гб|gb|тб|tb)(?![\p{L}\d])/giu;
const SIZES = new Set(['32', '64', '128', '256', '512', '1024']);
const mem = (n: string, unit: string) => (/т|t/i.test(unit) ? String(Number(n) * 1024) : n);

/** «256 ГБ», «256gb», «1 ТБ» → 256 / 1024. */
export function memoryOf(s: string | null | undefined): string | null {
  const v = String(s ?? '').trim();
  const m = [...v.matchAll(MEMORY)].pop();
  if (m) return mem(m[1], m[2]);
  return SIZES.has(v) ? v : null;
}
export const memoryLabel = (m: string) => (Number(m) >= 1024 && Number(m) % 1024 === 0 ? `${Number(m) / 1024} ТБ` : `${m} ГБ`);

/** Разобрать просьбу: слова отдельно, память отдельно. */
export function parseWanted(query: string, memory?: string | null): { query: string; memory: string | null; tokens: string[] } {
  let m = memoryOf(memory) ?? memoryOf(query);
  let q = query.replace(MEMORY, ' ');
  if (DEVICE.test(plain(q))) {
    const bare = q.split(/\s+/).find((w) => SIZES.has(w));
    if (bare) { q = q.split(/\s+/).filter((w) => w !== bare).join(' '); m = m ?? bare; }
  }
  q = q.replace(/\s+/g, ' ').trim();
  const tokens = [...new Set(words(q).filter((w) => !STOP.has(w)).map(root).filter(Boolean))];
  return { query: q, memory: m, tokens };
}

/** Товар, разобранный один раз: дальше сверка с тысячами просьб почти бесплатна. */
export interface ReadyOffer { price: number; name: string[]; have: Set<string>; dlya: number; accessory: boolean; qualifiers: string[]; memories: Set<string> }
export function readyOffer(o: Offer): ReadyOffer {
  const list = words(o.name), name = list.map(root);
  const text = `${o.name} ${o.extra ?? ''}`;
  const memories = new Set([...text.matchAll(MEMORY)].map((x) => mem(x[1], x[2])));
  for (const x of text.split(/[^\p{L}\d]+/u)) if (SIZES.has(x)) memories.add(x);
  if (!memories.size) for (const x of (o.about ?? '').matchAll(MEMORY)) memories.add(mem(x[1], x[2]));
  return {
    price: o.price, name, have: new Set([...name, ...words(o.extra ?? '').map(root)]), dlya: list.indexOf('для'),
    accessory: ACCESSORY.test(plain(o.name)), qualifiers: name.filter((t) => QUALIFIER.has(t)), memories,
  };
}
export interface ReadyWanted { tokens: string[]; memory: string | null; without: string[]; accessory: boolean; device: boolean; model: boolean; dlya: boolean }
export function readyWanted(w: Pick<Wanted, 'query' | 'memory' | 'without'>): ReadyWanted {
  const { tokens, memory } = parseWanted(w.query, w.memory);
  const ask = plain(w.query), device = DEVICE.test(ask);
  return {
    tokens, memory, without: w.without ? words(w.without).filter((x) => !STOP.has(x)).map(root) : [], accessory: ACCESSORY.test(ask),
    device, model: device && tokens.some((t) => /\d/.test(t)), dlya: words(w.query).includes('для'),
  };
}
export function fits(w: ReadyWanted, maxPrice: number | null | undefined, o: ReadyOffer): boolean {
  if (!w.tokens.length || !(o.price > 0)) return false;
  if (maxPrice && o.price > maxPrice) return false;
  if (!w.tokens.every((t) => o.have.has(t)) || w.without.some((t) => o.have.has(t))) return false;
  if (!w.accessory) {
    // «Чехол для iPhone 17»: наш товар назван только после «для» — значит, это вещь к нему.
    if (o.dlya >= 0 && !w.dlya && o.name.findIndex((t) => w.tokens.includes(t)) > o.dlya) return false;
    if (w.device && o.accessory) return false;
  }
  if (w.model && o.qualifiers.some((t) => !w.tokens.includes(t))) return false;
  return !(w.memory && o.memories.size && !o.memories.has(w.memory));
}
export const matches = (w: Wanted, o: Offer): boolean => fits(readyWanted(w), w.maxPrice, readyOffer(o));

/** Одинаковые просьбы одного человека («айфон 17 про 256», «iPhone 17 Pro 256 ГБ») — один ключ. */
export function wantedKey(query: string, memory: string | null, productId?: string | null): string {
  if (productId) return `p:${productId}`;
  const p = parseWanted(query, memory);
  return `${[...p.tokens].sort().join(' ')}|${p.memory ?? ''}`.slice(0, 200);
}
