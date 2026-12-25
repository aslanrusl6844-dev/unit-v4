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
function root(w: string): string {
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
const words = (s: string) => plain(s).split(/[^\p{L}\d]+/u).filter(Boolean);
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

export function matches(w: Wanted, o: Offer): boolean {
  const { tokens, memory } = parseWanted(w.query, w.memory);
  if (!tokens.length || !(o.price > 0)) return false;
  if (w.maxPrice && o.price > w.maxPrice) return false;
  const list = words(o.name);
  const name = list.map(root);
  const have = new Set([...name, ...words(o.extra ?? '').map(root)]);
  if (!tokens.every((t) => have.has(t))) return false;
  if (w.without && words(w.without).filter((x) => !STOP.has(x)).map(root).some((t) => have.has(t))) return false;

  const ask = plain(w.query), title = plain(o.name);
  if (!ACCESSORY.test(ask)) {
    // «Чехол для iPhone 17»: наш товар назван только после «для» — значит, это вещь к нему.
    const at = name.findIndex((t) => tokens.includes(t)), dlya = list.indexOf('для');
    if (dlya >= 0 && at > dlya && !words(w.query).includes('для')) return false;
    if (DEVICE.test(ask) && ACCESSORY.test(title)) return false;
  }
  if (DEVICE.test(ask) && tokens.some((t) => /\d/.test(t))) {
    if (name.some((t) => QUALIFIER.has(t) && !tokens.includes(t))) return false;
  }
  if (memory) {
    const text = `${o.name} ${o.extra ?? ''}`;
    const all = new Set([...text.matchAll(MEMORY)].map((x) => mem(x[1], x[2])));
    for (const x of text.split(/[^\p{L}\d]+/u)) if (SIZES.has(x)) all.add(x);
    if (!all.size) for (const x of (o.about ?? '').matchAll(MEMORY)) all.add(mem(x[1], x[2]));
    if (all.size && !all.has(memory)) return false;
  }
  return true;
}

/** Одинаковые просьбы одного человека («айфон 17 про 256», «iPhone 17 Pro 256 ГБ») — один ключ. */
export function wantedKey(query: string, memory: string | null, productId?: string | null): string {
  if (productId) return `p:${productId}`;
  const p = parseWanted(query, memory);
  return `${[...p.tokens].sort().join(' ')}|${p.memory ?? ''}`.slice(0, 200);
}
