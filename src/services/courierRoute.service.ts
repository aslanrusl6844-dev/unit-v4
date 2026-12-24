/**
 * Маршрут курьера: в каком порядке объехать адреса и как ехать.
 * Сначала считает наша бесплатная карта (freeMap.service, OSRM). Она не ответила — 2ГИС:
 * порядок с пробками считает 2ГИС (TSP API), линию по дорогам — Routing API (до 10 точек в запросе).
 * 2ГИС не ответил — порядок «от ближнего к ближнему», линия прямая: курьер без маршрута не остаётся.
 */
import { logger } from '../utils/logger';
import { dgisKey } from './dgis.service';
import { meters } from './courierAreas.service';
import { freeRoute } from './freeMap.service';

export interface Pt { lat: number; lng: number }
export interface Stop extends Pt { number: string }
export interface PlanStop { number: string; lat: number; lng: number; distance: number; duration: number; line: Array<[number, number]> }
/** source: '2gis' — дорога построена (бесплатной картой или 2ГИС; так это значение понимают уже выпущенные версии приложения), 'near' — только порядок от ближнего. */
export interface RoutePlan { source: '2gis' | 'near'; distance: number; duration: number; stops: PlanStop[] }

export const MAX_STOPS = 60;
const BASE = 'https://routing.api.2gis.com';
const CHUNK = 10; // начало, конец и 8 промежуточных — предел Routing API
type Deps = { fetchImpl?: typeof fetch; now?: () => Date; sleep?: (ms: number) => Promise<void> };

async function ask(url: string, body: unknown, f: typeof fetch): Promise<any | null> {
  try {
    const res = await f(`${BASE}${url}${url.includes('?') ? '&' : '?'}key=${dgisKey()}`, {
      ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}), headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(10_000),
    } as any);
    const data: any = await res.json().catch(() => null);
    if (!res.ok || !data) { logger.warn({ status: res.status, path: url.split('?')[0] }, '[Маршрут] 2ГИС ответил ошибкой'); return null; }
    return data;
  } catch (err: any) {
    logger.warn({ err: String(err?.name ?? 'ошибка'), path: url.split('?')[0] }, '[Маршрут] 2ГИС недоступен');
    return null;
  }
}

/** Порядок объезда и длина каждого отрезка. null — 2ГИС не справился. */
async function tsp(start: Pt, stops: Stop[], d: Required<Deps>): Promise<Array<{ i: number; distance: number; duration: number }> | null> {
  const local = new Date(d.now().getTime() + 5 * 3600_000 + 60_000); // время Алматы, UTC+5
  let date = local.toISOString().slice(0, 10); let from = local.toISOString().slice(11, 16);
  if (from >= '20:00') { date = new Date(local.getTime() + 86400_000).toISOString().slice(0, 10); from = '10:00'; } // поздно вечером окна до полуночи не хватит
  const w = { time_window: `${from}-23:59`, hard_time_window: `${from}-23:59` };
  const at = (p: Pt) => ({ lat: p.lat, lon: p.lng, type: 'stop' });
  const made = await ask('/logistics/vrp/2.0/create', {
    waypoints: stops.map((s, i) => ({ id: `s${i}`, point: at(s), type: 'delivery', service_duration_s: 0, depot_ids: ['me'], time_windows: [w], shipment_size: { weight_kg: 1 } })),
    agents: [{ id: 'c', capacity: { weight_kg: 100_000 }, start_at: 'me' }],
    depots: [{ id: 'me', point: at(start), service_duration_s: 0, time_window: w }],
    options: { route_type: 'jam', routing_type: 'driving', date, time_zone: 'Asia/Almaty', solver_time_limit_s: 5 },
  }, d.fetchImpl);
  if (!made?.task_id) return null;
  for (let k = 0; k < 20; k += 1) {
    await d.sleep(k < 4 ? 500 : 1000);
    const r = await ask(`/logistics/vrp/2.0/status?task_id=${encodeURIComponent(made.task_id)}`, null, d.fetchImpl);
    const st = r?.status?.status;
    if (st === 'Fail') return null;
    if (st !== 'Done' && st !== 'Partial') continue;
    const legs = ((r.result?.routes?.[0]?.route ?? []) as any[]).filter((x) => x?.node?.type === 'waypoint')
      .map((x) => ({ i: Number(String(x.node.value?.waypoint_id ?? '').slice(1)), distance: Number(x.transit_distance_m) || 0, duration: Number(x.transit_duration_s) || 0 }));
    // Потерять адрес нельзя: в ответе обязаны быть все и по одному разу.
    return legs.length === stops.length && new Set(legs.map((l) => l.i)).size === stops.length && legs.every((l) => stops[l.i]) ? legs : null;
  }
  return null;
}

/** «LINESTRING(76.8 43.2 7820, …)» → точки [lat, lng]. */
export function linePoints(wkt: string): Array<[number, number]> {
  return [...String(wkt ?? '').matchAll(/(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)(?:\s+-?\d+(?:\.\d+)?)?\s*(?=[,)])/g)].map((m) => [Number(m[2]), Number(m[1])]);
}

async function road(pts: Pt[], f: typeof fetch): Promise<{ line: Array<[number, number]>; distance: number; duration: number } | null> {
  const last = pts.length - 1;
  const r = await ask('/routing/7.0.0/global', {
    points: pts.map((p, i) => ({ type: i === 0 || i === last ? 'stop' : 'pref', lat: p.lat, lon: p.lng, ...(i === 0 ? { start: true } : {}) })),
    transport: 'driving', route_mode: 'fastest', traffic_mode: 'jam', output: 'detailed', locale: 'ru',
  }, f);
  const best = r?.result?.[0];
  if (!best) return null;
  const line: Array<[number, number]> = [];
  for (const m of best.maneuvers ?? []) for (const g of m?.outcoming_path?.geometry ?? []) for (const p of linePoints(g?.selection)) {
    const e = line[line.length - 1];
    if (!e || e[0] !== p[0] || e[1] !== p[1]) line.push(p);
  }
  return line.length > 1 ? { line, distance: Number(best.total_distance) || 0, duration: Number(best.total_duration) || 0 } : null;
}

/** Режет общую линию на отрезки по адресам. share — ожидаемая доля пути до каждого адреса. */
export function cutLine(line: Array<[number, number]>, stops: Pt[], share: number[]): Array<Array<[number, number]>> {
  const at = (p: [number, number]) => ({ lat: p[0], lng: p[1] });
  const cum = [0];
  for (let i = 1; i < line.length; i += 1) cum.push(cum[i - 1] + meters(at(line[i - 1]), at(line[i])));
  const total = cum[cum.length - 1] || 1;
  const out: Array<Array<[number, number]>> = [];
  let from = 0;
  stops.forEach((s, k) => {
    let best = line.length - 1;
    if (k < stops.length - 1) {
      let score = Infinity;
      // Ближе всего к адресу; если дорога проходит мимо дважды — тот проход, что совпадает с пройденным путём.
      for (let i = from; i < line.length; i += 1) {
        const v = meters(at(line[i]), s) + Math.abs(cum[i] - share[k] * total) * 0.15;
        if (v < score) { score = v; best = i; }
      }
    }
    out.push(line.slice(from, best + 1));
    from = best;
  });
  return out;
}

export function nearestOrder(start: Pt, stops: Stop[]): number[] {
  const left = stops.map((_, i) => i); const out: number[] = []; let pos = start;
  while (left.length) {
    const n = left.reduce((a, b) => (meters(stops[b], pos) < meters(stops[a], pos) ? b : a));
    left.splice(left.indexOf(n), 1); out.push(n); pos = stops[n];
  }
  return out;
}

export async function planRoute(start: Pt, stops: Stop[], deps: Deps = {}): Promise<RoutePlan> {
  const d = { fetchImpl: deps.fetchImpl ?? fetch, now: deps.now ?? (() => new Date()), sleep: deps.sleep ?? ((ms: number) => new Promise<void>((r) => { setTimeout(r, ms); })) };
  const on = !!dgisKey() && stops.length > 0;
  // Два заказа в один дом — одна остановка для 2ГИС.
  const spots: Array<Stop & { all: Stop[] }> = [];
  for (const s of stops) { const same = spots.find((x) => meters(x, s) < 15); if (same) same.all.push(s); else spots.push({ ...s, all: [s] }); }
  const free = spots.length ? await freeRoute(start, spots, d.fetchImpl) : null;
  if (free) {
    return {
      source: '2gis', distance: free.reduce((s, l) => s + l.distance, 0), duration: free.reduce((s, l) => s + l.duration, 0),
      stops: free.flatMap((l) => spots[l.i].all.map((s, j) => ({
        number: s.number, lat: s.lat, lng: s.lng, ...(j === 0 ? { distance: l.distance, duration: l.duration, line: l.line } : { distance: 0, duration: 0, line: [] }),
      }))),
    };
  }
  const solved = on && spots.length > 1 ? await tsp(start, spots, d) : null;
  const order = solved?.map((l) => l.i) ?? nearestOrder(start, spots);
  const seq = order.map((i) => spots[i]);
  const legs = order.map((i, k) => {
    const straight = meters(k ? seq[k - 1] : start, seq[k]);
    return { distance: solved?.[k].distance ?? Math.round(straight * 1.3), duration: solved?.[k].duration ?? Math.round((straight * 1.3) / 6), line: [[k ? seq[k - 1].lat : start.lat, k ? seq[k - 1].lng : start.lng], [seq[k].lat, seq[k].lng]] as Array<[number, number]> };
  });
  let roads = 0;
  if (on) {
    const parts: number[][] = [];
    for (let i = 0; i < seq.length; i += CHUNK - 1) parts.push([i, Math.min(seq.length, i + CHUNK - 1)]);
    await Promise.all(parts.map(async ([a, b]) => {
      const part = seq.slice(a, b);
      const r = await road([a ? seq[a - 1] : start, ...part], d.fetchImpl);
      if (!r) return;
      roads += 1;
      const sum = legs.slice(a, b).reduce((s, l) => s + l.distance, 0) || 1;
      let run = 0; const share = legs.slice(a, b).map((l) => { run += l.distance; return run / sum; });
      cutLine(r.line, part, share).forEach((line, k) => {
        const l = legs[a + k];
        if (line.length > 1) l.line = line;
        // Порядок без 2ГИС, но дорога есть — берём настоящие километры и минуты, поделив по отрезкам.
        if (!solved) { const f = l.distance / sum; l.distance = Math.round(r.distance * f); l.duration = Math.round(r.duration * f); }
      });
    }));
  }
  const out: PlanStop[] = seq.flatMap((spot, k) => spot.all.map((s, j) => ({
    number: s.number, lat: s.lat, lng: s.lng, ...(j === 0 ? legs[k] : { distance: 0, duration: 0, line: [] }),
  })));
  return { source: solved || roads ? '2gis' : 'near', distance: legs.reduce((s, l) => s + l.distance, 0), duration: legs.reduce((s, l) => s + l.duration, 0), stops: out };
}

// Тот же набор адресов почти с того же места в течение 3 минут — прежний ответ: бережём платные запросы.
const memo = new Map<string, { at: number; plan: RoutePlan }>();
const calls = new Map<string, number[]>();
export const HOUR_LIMIT = 40;
export async function planForCourier(courierId: string, start: Pt, stops: Stop[], deps: Deps = {}): Promise<RoutePlan | 'limit'> {
  const now = (deps.now?.() ?? new Date()).getTime();
  const key = [courierId, start.lat.toFixed(3), start.lng.toFixed(3), ...stops.map((s) => s.number).sort()].join('|');
  const hit = memo.get(key);
  if (hit && now - hit.at < 180_000) return hit.plan;
  const recent = (calls.get(courierId) ?? []).filter((t) => now - t < 3600_000);
  if (recent.length >= HOUR_LIMIT) return 'limit';
  calls.set(courierId, [...recent, now]);
  const plan = await planRoute(start, stops, deps);
  for (const [k, v] of memo) if (now - v.at > 180_000) memo.delete(k);
  if (plan.source === '2gis') memo.set(key, { at: now, plan });
  return plan;
}
