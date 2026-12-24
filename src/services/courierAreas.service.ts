/**
 * Районы и микрорайоны заказов My Market по 2ГИС — для накладных «оптом» по району и для
 * раздела «Я курьер». Район определяется один раз и хранится в заказе; 2ГИС недоступен
 * (нет ключа, закончился срок) — заказ остаётся «не определён» и попробуется позже.
 */
import { prisma } from '../db/prisma';
import { logger } from '../utils/logger';
import { ALMATY, call, dgisEnabled, normalizeAddressQuery } from './dgis.service';
import { freeMapReady, freePlace } from './freeMap.service';

const FIELDS = 'items.point,items.address,items.adm_div';
export interface OrderAddress { id: string; city: string; street: string; house: string; lat?: number | null; lng?: number | null }
export interface OrderGeo { district: string; area: string; lat: number; lng: number }

const admOf = (item: any, type: string): string =>
  String((Array.isArray(item?.adm_div) ? item.adm_div : []).find((a: any) => a?.type === type)?.name ?? '').trim();

/** «Орбита-3 м-н», «микрорайон Шугыла» → «Орбита-3», «Шугыла». */
export function cleanAreaName(raw: string): string {
  const s = String(raw ?? '')
    .replace(/,?\s*жилой комплекс/gi, '').replace(/^\s*ЖК\s+/i, '')
    .replace(/(^|\s)(микрорайон|м-н|мкр\.?|жилой массив|ж\.?м\.?)(?=\s|$)/gi, ' ')
    .replace(/\s+/g, ' ').trim();
  // 2ГИС пишет один и тот же комплекс по-разному: «Алма-сити 5», «Alma city 5», «Alma City 4/2».
  const m = /^(?:алма|alma)[\s-]*(?:сити|city)\s*(\d+)?(?:\/\d+)?$/i.exec(s);
  if (m) return `Alma City${m[1] ? ` ${m[1]}` : ''}`;
  return /^\d+(-?[йа])?$/i.test(s) ? `${s} мкр` : s; // «8-й» → «8-й мкр»
}

/** Район и микрорайон из ответа 2ГИС. Микрорайона нет — жилой комплекс; за городом — посёлок/город. */
export function areaOfItem(item: any): { district: string; area: string; city: string } | null {
  const city = admOf(item, 'city') || admOf(item, 'settlement');
  const outer = admOf(item, 'district_area');
  const inner = admOf(item, 'district');
  const rural = !inner && outer && !/администрац/i.test(outer);
  const district = inner || (rural ? outer : '') || city;
  if (!district) return null;
  const name = String(item?.name ?? '');
  const complex = /жилой комплекс/i.test(name) ? cleanAreaName(name) : '';
  const area = cleanAreaName(admOf(item, 'living_area')) || complex || (rural ? city : '');
  return { district, area, city };
}

const LETTERS: Record<string, string> = { ә: 'а', ғ: 'г', қ: 'к', ң: 'н', ө: 'о', ұ: 'у', ү: 'у', һ: 'х', і: 'и', ё: 'е' };
const plain = (s: string) => String(s ?? '').toLowerCase().replace(/[әғқңөұүһіё]/g, (c) => LETTERS[c] ?? c);
/** «10/16», «10 к16», «10 корпус 16», «дом 10 блок 16» → «10/16». */
const houseKey = (s: string) => plain(s).replace(/дом|д\./g, '').replace(/(\d[а-яa-z]?)\s*(?:\/|корпус|корп\.?|блок|строение|стр\.?|к)\s*(?=\d)/g, '$1/').replace(/[^a-zа-я0-9/]/g, '');
const GENERIC = new Set(['улица', 'проспект', 'микрорайон', 'переулок', 'бульвар', 'шоссе', 'жилой', 'комплекс', 'массив', 'район', 'имени']);
const words = (s: string) => plain(s).split(/[^a-zа-я0-9]+/).filter((w) => w.length >= 4 && !GENERIC.has(w));

/** Нашёлся ли тот самый дом: город, номер дома и хотя бы одно слово улицы совпадают. */
export function sameAddress(item: any, a: { city: string; street: string; house: string }): boolean {
  const cities = (Array.isArray(item?.adm_div) ? item.adm_div : []).filter((d: any) => ['city', 'settlement'].includes(d?.type)).map((d: any) => plain(d.name));
  if (!cities.includes(plain(a.city).trim())) return false;
  const comps: any[] = Array.isArray(item?.address?.components) ? item.address.components : [];
  const label = String(item?.address_name ?? '');
  const house = comps.find((c) => c?.number)?.number ?? label.slice(label.lastIndexOf(',') + 1);
  const want = houseKey(a.house), got = houseKey(house);
  // «247», а в 2ГИС только «247а» и «247 блок 1» — это тот же участок, для района и карты точности хватает.
  if (!want || (got !== want && !(/^\d+$/.test(want) && new RegExp(`^${want}(?!\\d)`).test(got)))) return false;
  const streets = comps.map((c) => c?.street).filter(Boolean).join(' ') || label.slice(0, Math.max(0, label.lastIndexOf(',')));
  const found = plain([streets, admOf(item, 'living_area')].join(' '));
  // «Орбита-3» и «Орбита-4» — разные места: числа в названии обязаны совпасть.
  const nums = (t: string): string[] => t.match(/\d+/g) ?? [];
  if (nums(a.street).some((n) => !nums(found).includes(n))) return false;
  const w = words(a.street);
  if (w.length) return w.some((x) => found.includes(x));
  // Короткие названия («Абая», «8 мкр»): хватает букв или числа, которое уже совпало.
  const short = plain(a.street).split(/[^a-zа-я]+/).filter((x) => x.length >= 3 && !['ул', 'мкр', 'пр', 'просп'].includes(x));
  return short.length ? short.some((x) => found.includes(x)) : nums(a.street).length > 0;
}

/** Дом вписан в улицу («Жунисова 10/16», а в поле «дом» — квартира) → разделяем. */
export function splitStreet(street: string): { street: string; house: string } | null {
  const m = /^(.*[A-Za-zА-Яа-яЁёӘәҒғҚқҢңӨөҰұҮүҺһІі].*?)[\s,]+(?:дом\s*|д\.\s*)?(\d+[а-яa-z]?(?:\s*(?:\/|к)\s*\d+)?)$/i.exec(normalizeAddressQuery(street));
  return m && words(m[1]).length ? { street: m[1].trim(), house: m[2] } : null;
}

const point = (item: any): { lat: number; lng: number } | null => {
  const lat = Number(item?.point?.lat), lng = Number(item?.point?.lon);
  return Number.isFinite(lat) && Number.isFinite(lng) && (lat !== 0 || lng !== 0) ? { lat, lng } : null;
};

/** null — 2ГИС недоступен (попробуем позже); 'none' — адрес не найден. */
export async function findOrderGeo(o: Omit<OrderAddress, 'id'>, fetchImpl: typeof fetch = fetch): Promise<OrderGeo | 'none' | null> {
  if (o.lat != null && o.lng != null) {
    // Покупатель поставил метку — район знает наша карта, 2ГИС не нужен.
    const free = await freePlace(o.lat, o.lng, fetchImpl);
    const district = free ? free.district || free.city : '';
    if (free && district) return { district, area: cleanAreaName(free.area), lat: o.lat, lng: o.lng };
    if (!dgisEnabled()) return free ? 'none' : null;
    const q = { lat: String(o.lat), lon: String(o.lng), fields: FIELDS, locale: 'ru_KZ' };
    let items = await call('/items/geocode', { ...q, type: 'building' }, fetchImpl);
    if (items && !items.some(areaOfItem)) items = await call('/items/geocode', { ...q, type: 'adm_div' }, fetchImpl);
    if (!items) return null;
    const hit = items.map(areaOfItem).find(Boolean);
    if (hit) return { district: hit.district, area: hit.area, lat: o.lat, lng: o.lng };
  }
  if (!dgisEnabled()) return 'none';
  const split = splitStreet(o.street);
  for (const v of [{ street: o.street, house: o.house }, ...(split ? [split] : [])]) {
    const items = await call('/items/geocode', {
      q: normalizeAddressQuery(`${o.city}, ${v.street}, ${v.house}`), type: 'building', fields: FIELDS, page_size: '5', locale: 'ru_KZ',
    }, fetchImpl);
    if (!items) return null;
    for (const it of items) {
      const p = point(it); const a = areaOfItem(it);
      if (p && a && sameAddress(it, { city: o.city, ...v })) return { district: a.district, area: a.area, ...p };
    }
  }
  return 'none';
}

/** Определяет район заказа и записывает в заказ. Никогда не бросает исключений. */
export async function resolveOrderGeo(o: OrderAddress, fetchImpl: typeof fetch = fetch): Promise<OrderGeo | 'none' | null> {
  try {
    if (!dgisEnabled() && !(await freeMapReady(fetchImpl))) return null;
    const g = await findOrderGeo(o, fetchImpl);
    if (!g) return null;
    await prisma.shopOrder.update({
      where: { id: o.id },
      data: g === 'none'
        ? { geoStatus: 'none', district: null, area: null, geoLat: null, geoLng: null }
        : { geoStatus: 'ok', district: g.district, area: g.area || null, geoLat: g.lat, geoLng: g.lng },
    });
    return g;
  } catch (err: any) {
    logger.warn({ err: String(err?.message ?? err) }, '[Районы] не удалось определить район заказа');
    return null;
  }
}

type GeoRow = OrderAddress & { geoStatus?: string | null; district?: string | null; area?: string | null; geoLat?: number | null; geoLng?: number | null };

/** Доопределяет районы у заказов, где их ещё нет (по 4 сразу, не дольше budgetMs). Меняет переданные строки. */
export async function fillOrderGeo<T extends GeoRow>(orders: T[], limit = 40, budgetMs = 6000): Promise<T[]> {
  const todo = orders.some((o) => !o.geoStatus) && (dgisEnabled() || (await freeMapReady())) ? orders.filter((o) => !o.geoStatus).slice(0, limit) : [];
  const until = Date.now() + budgetMs;
  let i = 0;
  let down = false;
  const worker = async () => {
    while (i < todo.length && !down && Date.now() < until) {
      const o = todo[i++];
      const g = await resolveOrderGeo(o);
      if (!g) { down = true; return; }
      if (g === 'none') o.geoStatus = 'none';
      else Object.assign(o, { geoStatus: 'ok', district: g.district, area: g.area || null, geoLat: g.lat, geoLng: g.lng });
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  return orders;
}

// --- Круг микрорайона на карте --------------------------------------------------------------------
export interface AreaCircle { lat: number; lng: number; radius: number }
export const areaKey = (city: string, district: string, area: string) => plain([city, district, area].join('|')).trim();

/** Метры между точками (для города точности хватает). */
export function meters(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const dy = (a.lat - b.lat) * 111_200;
  const dx = (a.lng - b.lng) * 111_200 * Math.cos(((a.lat + b.lat) / 2) * Math.PI / 180);
  return Math.hypot(dx, dy);
}

/** Круг по границам 2ГИС (POLYGON / MULTIPOLYGON): центр и половина диагонали, немного поджатая. */
export function circleOfWkt(wkts: string[]): AreaCircle | null {
  const pts = wkts.flatMap((w) => [...String(w ?? '').matchAll(/(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)/g)].map((m) => ({ lng: Number(m[1]), lat: Number(m[2]) })));
  if (pts.length < 3) return null;
  const lat0 = Math.min(...pts.map((p) => p.lat)), lat1 = Math.max(...pts.map((p) => p.lat));
  const lng0 = Math.min(...pts.map((p) => p.lng)), lng1 = Math.max(...pts.map((p) => p.lng));
  const radius = Math.round(meters({ lat: lat0, lng: lng0 }, { lat: lat1, lng: lng1 }) / 2 * 0.85);
  return radius > 20_000 ? null : { lat: (lat0 + lat1) / 2, lng: (lng0 + lng1) / 2, radius: Math.max(120, radius) };
}

const memo = new Map<string, AreaCircle | null>();
async function circleOf(city: string, district: string, area: string, near: { lat: number; lng: number }): Promise<AreaCircle | null> {
  const key = areaKey(city, district, area);
  if (memo.has(key)) return memo.get(key) ?? null;
  const row = await prisma.shopGeoArea.findUnique({ where: { key } }).catch(() => null);
  if (row) {
    const c = row.lat != null && row.lng != null && row.radius != null ? { lat: row.lat, lng: row.lng, radius: row.radius } : null;
    memo.set(key, c);
    return c;
  }
  if (!dgisEnabled()) return null;
  const items = await call('/items', {
    q: `${city} ${area}`, type: 'adm_div', fields: 'items.geometry.hover,items.subtype', page_size: '10', location: `${near.lng},${near.lat}`, locale: 'ru_KZ',
  }, fetch);
  if (!items) return null;
  const same = items.filter((it) => {
    const name = cleanAreaName(String(it?.name ?? '').replace(/^жилой комплекс\s+/i, ''));
    return ['living_area', 'place', 'settlement', 'city'].includes(it?.subtype) && plain(name) === plain(area);
  });
  let c = circleOfWkt(same.map((it) => it?.geometry?.hover ?? ''));
  if (c && meters(c, near) > c.radius + 5000) c = null; // тёзка в другом конце города
  memo.set(key, c);
  await prisma.shopGeoArea.upsert({ where: { key }, update: { lat: c?.lat ?? null, lng: c?.lng ?? null, radius: c?.radius ?? null }, create: { key, lat: c?.lat ?? null, lng: c?.lng ?? null, radius: c?.radius ?? null } }).catch(() => undefined);
  return c;
}

/** Круги всех микрорайонов из списка заказов; ключ — areaKey. Точки заказов всегда внутри круга. */
export async function circlesFor(orders: GeoRow[]): Promise<Map<string, AreaCircle>> {
  const groups = new Map<string, GeoRow[]>();
  for (const o of orders) {
    if (o.geoStatus !== 'ok' || o.geoLat == null || o.geoLng == null) continue;
    const k = areaKey(o.city, o.district ?? '', o.area ?? '');
    groups.set(k, [...(groups.get(k) ?? []), o]);
  }
  const out = new Map<string, AreaCircle>();
  await Promise.all([...groups].map(async ([k, list]) => {
    const pts = list.map((o) => ({ lat: o.geoLat as number, lng: o.geoLng as number }));
    const mid = { lat: pts.reduce((s, p) => s + p.lat, 0) / pts.length, lng: pts.reduce((s, p) => s + p.lng, 0) / pts.length };
    const first = list[0];
    const known = first.area ? await circleOf(first.city, first.district ?? '', first.area, mid).catch(() => null) : null;
    const c = known ?? { ...mid, radius: 250 };
    out.set(k, { ...c, radius: Math.round(Math.max(c.radius, ...pts.map((p) => meters(c, p) + 60))) });
  }));
  return out;
}

/**
 * Порядок доставки: район за районом, внутри — микрорайон за микрорайоном, внутри — дом за домом;
 * каждый следующий — ближайший к предыдущему. Заказы без точки — в конце.
 */
export function routeOrder<T extends GeoRow>(orders: T[], start: { lat: number; lng: number } = { lat: ALMATY.lat, lng: ALMATY.lon }): T[] {
  const ready = orders.filter((o) => o.geoStatus === 'ok' && o.geoLat != null && o.geoLng != null);
  const rest = orders.filter((o) => !ready.includes(o));
  const at = (o: T) => ({ lat: o.geoLat as number, lng: o.geoLng as number });
  let pos = start;
  const walk = (list: T[], keys: Array<(o: T) => string>): T[] => {
    const left = [...list];
    const out: T[] = [];
    while (left.length) {
      const near = left.reduce((a, b) => (meters(at(b), pos) < meters(at(a), pos) ? b : a));
      if (!keys.length) { out.push(near); left.splice(left.indexOf(near), 1); pos = at(near); continue; }
      const k = keys[0](near);
      const group = left.filter((o) => keys[0](o) === k);
      out.push(...walk(group, keys.slice(1)));
      for (const g of group) left.splice(left.indexOf(g), 1);
    }
    return out;
  };
  return [...walk(ready, [(o) => o.city, (o) => o.district ?? '', (o) => o.area ?? '']), ...rest];
}

export const areaLabel = (o: { district?: string | null; area?: string | null }) => [o.district, o.area].filter(Boolean).join(' · ');
