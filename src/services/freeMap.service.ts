/**
 * Бесплатная карта (OpenStreetMap + OSRM) — служба map/ на этом же сервере, 127.0.0.1:4100.
 * Дом и район под меткой, тайлы, порядок адресов и дорога для курьера. Платить никому не нужно.
 * Служба не отвечает (запасной сервер, обновление карты) — всё идёт прежним путём через 2ГИС.
 * FREE_MAP=0 в «Ключах сервисов» возвращает 2ГИС целиком.
 */
import { logger } from '../utils/logger';

export const MAP_URL = (): string => String(process.env.MAP_URL || 'http://127.0.0.1:4100');
export const freeMapOn = (): boolean => String(process.env.FREE_MAP ?? '').trim() !== '0' && !process.env.VERCEL;

export interface FreeHouse { street: string; house: string; name: string; inside: boolean; poly: Array<[number, number]> }
export interface FreePlace { city: string; district: string; area: string; house: FreeHouse | null }
export interface FreeLeg { i: number; distance: number; duration: number; line: Array<[number, number]> }

async function ask<T>(path: string, init: any, fetchImpl: typeof fetch, ms = 6000): Promise<T | null> {
  if (!freeMapOn()) return null;
  try {
    const res = await fetchImpl(MAP_URL() + path, { ...init, signal: AbortSignal.timeout(ms) } as any);
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch (err: any) {
    logger.debug({ err: String(err?.name ?? err), path: path.split('?')[0] }, '[Карта] служба не ответила');
    return null;
  }
}

// Жива ли служба: спрашиваем не чаще раза в 30 секунд.
let state = { at: 0, ok: false, routes: false };
export async function freeMapReady(fetchImpl: typeof fetch = fetch): Promise<boolean> {
  if (!freeMapOn()) return false;
  if (Date.now() - state.at > 30_000) {
    const h = await ask<{ ok: boolean; routes: boolean }>('/health', {}, fetchImpl, 1500);
    state = { at: Date.now(), ok: !!h?.ok, routes: !!h?.routes };
  }
  return state.ok;
}
export const resetFreeMap = () => { state = { at: 0, ok: false, routes: false }; };

const short = (s: string) => String(s ?? '').replace(/^(микрорайон|мкр\.?)\s+(?=[^№\d])/i, '').trim();

/** Город, район, микрорайон и дом под точкой. null — служба не ответила. */
export async function freePlace(lat: number, lng: number, fetchImpl: typeof fetch = fetch): Promise<FreePlace | null> {
  const r = await ask<FreePlace>(`/house?lat=${lat.toFixed(6)}&lng=${lng.toFixed(6)}`, {}, fetchImpl);
  if (!r) return null;
  return { city: r.city ?? '', district: r.district ?? '', area: short(r.area), house: r.house ?? null };
}

/** Дом под меткой в виде адреса приложения; дома с номером нет — null. */
export function freeGeoPlace(p: FreePlace, at: { lat: number; lon: number }) {
  const h = p.house;
  const street = h?.street || (p.area ? `мкр. ${p.area}` : '');
  if (!h?.house || !street) return null;
  return {
    title: `${street}, ${h.house}`, subtitle: [p.city, p.district].filter(Boolean).join(', '),
    city: p.city, street, house: h.house, district: p.district, complex: '', postcode: '', lat: at.lat, lon: at.lon,
  };
}

/** Порядок адресов и дорога по отрезкам. null — служба не ответила или вернула не все адреса. */
export async function freeRoute(start: { lat: number; lng: number }, stops: Array<{ lat: number; lng: number }>, fetchImpl: typeof fetch = fetch): Promise<FreeLeg[] | null> {
  const at = (p: { lat: number; lng: number }) => ({ lat: p.lat, lng: p.lng });
  const r = await ask<{ legs: FreeLeg[] }>('/route', { method: 'POST', body: JSON.stringify({ start: at(start), stops: stops.map(at) }) }, fetchImpl, 8000);
  const legs = r?.legs;
  if (!Array.isArray(legs) || legs.length !== stops.length || new Set(legs.map((l) => l.i)).size !== stops.length || !legs.every((l) => stops[l.i])) return null;
  return legs;
}

/** Тайл для приложения: { status, body }. */
export async function freeTile(style: string, z: string, x: string, y: string, fetchImpl: typeof fetch = fetch): Promise<{ status: number; body?: Buffer } | null> {
  if (!freeMapOn()) return null;
  try {
    const res = await fetchImpl(`${MAP_URL()}/t/${style}/${z}/${x}/${y}.webp`, { signal: AbortSignal.timeout(15_000) } as any);
    return res.ok ? { status: 200, body: Buffer.from(await res.arrayBuffer()) } : { status: res.status };
  } catch {
    return null;
  }
}
