/**
 * 2ГИС для адресов доставки My Market: подсказки адреса (Suggest API), адрес по точке на
 * карте (Geocoder API) и страница карты (MapGL JS) для приложения. Ключ — DGIS_API_KEY
 * («Настройки → Ключи сервисов»). Ключ в приложение не уходит, кроме страницы карты
 * (MapGL работает только в браузере, ключ там виден — так устроен сам 2ГИС).
 */
import { logger } from '../utils/logger';

const BASE = 'https://catalog.api.2gis.com/3.0';
const FIELDS = 'items.point,items.address,items.adm_div,items.full_address_name';
/** Центр Алматы — подсказки сначала рядом с ним, если приложение не прислало точку. */
export const ALMATY = { lat: 43.2567, lon: 76.9286 };

export interface GeoPlace {
  /** Для списка подсказок: «проспект Абая, 15». */
  title: string;
  /** «Алматы, Алмалинский район». */
  subtitle: string;
  city: string;
  street: string;
  house: string;
  district: string;
  /** Жилой комплекс, если 2ГИС его знает («Alma City»). */
  complex: string;
  postcode: string;
  lat: number | null;
  lon: number | null;
}

export const dgisKey = (): string => String(process.env.DGIS_API_KEY ?? '').trim();
export const dgisEnabled = (): boolean => dgisKey().length > 0;

/** Один объект 2ГИС → наш адрес. Здания без улицы и дома не годятся для доставки — null. */
export function toGeoPlace(item: any): GeoPlace | null {
  if (!item || typeof item !== 'object') return null;
  const adm: any[] = Array.isArray(item.adm_div) ? item.adm_div : [];
  const admName = (...types: string[]) => adm.find((a) => types.includes(a?.type))?.name ?? '';
  const city = String(admName('city', 'settlement') || '').trim();
  const district = String(admName('district', 'district_area') || '').trim();
  const comps: any[] = Array.isArray(item.address?.components) ? item.address.components : [];
  const sn = comps.find((c) => c?.type === 'street_number') ?? comps.find((c) => c?.street);
  let street = String(sn?.street ?? '').trim();
  let house = String(sn?.number ?? '').trim();
  const addrName = String(item.address_name ?? (item.type === 'building' ? item.name : '') ?? '').trim();
  if ((!street || !house) && addrName.includes(',')) {
    const i = addrName.lastIndexOf(',');
    street = street || addrName.slice(0, i).trim();
    house = house || addrName.slice(i + 1).trim();
  }
  if (!street || !house) return null;
  // У здания в ЖК name — «Alma City, жилой комплекс», а address_name — сам адрес.
  const name = String(item.name ?? '').trim();
  const complex = /жилой комплекс/i.test(name) && name !== addrName
    ? name.replace(/,?\s*жилой комплекс/i, '').trim()
    : '';
  const lat = Number(item.point?.lat);
  const lon = Number(item.point?.lon);
  return {
    title: `${street}, ${house}`,
    subtitle: [[city, district].filter(Boolean).join(', '), complex ? `ЖК ${complex}` : ''].filter(Boolean).join(' · '),
    city, street, house, district, complex,
    postcode: String(item.address?.postcode ?? '').trim(),
    lat: Number.isFinite(lat) ? lat : null,
    lon: Number.isFinite(lon) ? lon : null,
  };
}

// Небольшой кэш: одинаковые запросы (часто — тот же текст) не тратят лимит 2ГИС.
const cache = new Map<string, { at: number; value: GeoPlace[] }>();
const TTL = 6 * 60 * 60 * 1000;
function cached(k: string): GeoPlace[] | undefined {
  const hit = cache.get(k);
  if (hit && Date.now() - hit.at < TTL) return hit.value;
  if (hit) cache.delete(k);
  return undefined;
}
function remember(k: string, value: GeoPlace[]) {
  if (cache.size > 2000) cache.delete(cache.keys().next().value as string);
  cache.set(k, { at: Date.now(), value });
}

export async function call(path: string, params: Record<string, string>, fetchImpl: typeof fetch): Promise<any[] | null> {
  const key = dgisKey();
  if (!key) return null;
  const url = new URL(BASE + path);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  url.searchParams.set('key', key);
  try {
    const res = await fetchImpl(url.toString(), { signal: AbortSignal.timeout(8000) } as any);
    const data: any = await res.json().catch(() => null);
    const code = Number(data?.meta?.code ?? res.status);
    if (code === 404) return []; // «ничего не найдено»
    if (!res.ok || code !== 200) {
      logger.warn({ status: res.status, code, error: data?.meta?.error?.message }, '[2ГИС] ошибка запроса');
      return null;
    }
    return Array.isArray(data?.result?.items) ? data.result.items : [];
  } catch (err: any) {
    logger.warn({ err: String(err?.message ?? err) }, '[2ГИС] запрос не прошёл');
    return null;
  }
}

/** «жунисова10/16» → «жунисова 10/16»: 2ГИС не находит дом, если номер прилип к улице. */
export function normalizeAddressQuery(q: string): string {
  return String(q ?? '')
    .replace(/([A-Za-zА-Яа-яЁёӘәҒғҚқҢңӨөҰұҮүҺһІі])(\d)/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
}

/** Подсказки адреса (только здания с улицей и домом). null — 2ГИС недоступен. */
export async function suggestAddress(q: string, near?: { lat: number; lon: number } | null, fetchImpl: typeof fetch = fetch): Promise<GeoPlace[] | null> {
  const text = normalizeAddressQuery(q);
  if (text.length < 3) return [];
  const point = near ?? ALMATY;
  const k = `s|${text.toLowerCase()}|${point.lat.toFixed(2)},${point.lon.toFixed(2)}`;
  const hit = cached(k);
  if (hit) return hit;
  const items = await call('/suggests', {
    q: text, suggest_type: 'address', type: 'building', fields: FIELDS, page_size: '8',
    location: `${point.lon},${point.lat}`, locale: 'ru_KZ',
  }, fetchImpl);
  if (!items) return null;
  const out: GeoPlace[] = [];
  const seen = new Set<string>();
  for (const it of items) {
    const p = toGeoPlace(it);
    if (!p) continue;
    const id = `${p.city}|${p.title}`.toLowerCase();
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(p);
  }
  remember(k, out);
  return out;
}

/** Здание по точке на карте. null — 2ГИС недоступен; undefined — здесь нет дома. */
export async function reverseGeocode(lat: number, lon: number, fetchImpl: typeof fetch = fetch): Promise<GeoPlace | null | undefined> {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return undefined;
  const k = `r|${lat.toFixed(5)},${lon.toFixed(5)}`;
  const hit = cached(k);
  if (hit) return hit[0] ?? undefined;
  const items = await call('/items/geocode', {
    lat: String(lat), lon: String(lon), type: 'building', fields: FIELDS, locale: 'ru_KZ',
  }, fetchImpl);
  if (!items) return null;
  const p = items.map(toGeoPlace).find(Boolean) ?? null;
  // Точку берём ту, что выбрал покупатель (подъезд), а не центр здания.
  const place = p ? { ...p, lat, lon } : null;
  remember(k, place ? [place] : []);
  return place ?? undefined;
}

/** Ссылка 2ГИС для курьера: маршрут к точке, без точки — поиск по адресу. */
export function dgisRouteUrl(p: { lat?: number | null; lng?: number | null; city?: string; street?: string; house?: string }): string {
  if (Number.isFinite(p.lat as number) && Number.isFinite(p.lng as number)) {
    return `https://2gis.kz/directions/points/%7C${Number(p.lng).toFixed(6)}%2C${Number(p.lat).toFixed(6)}`;
  }
  const text = [p.city, p.street, p.house].filter(Boolean).join(', ');
  return `https://2gis.kz/search/${encodeURIComponent(text)}`;
}

/**
 * В WebView приложения страница часто стартует с размером 0×0 (экран ещё раскладывается) —
 * MapGL тогда рисует пустой холст. Ждём реальный размер и пересчитываем карту при изменении.
 */
const SIZE_GUARD = `function whenSized(f){var n=0;(function t(){var e=document.getElementById('map');if((e.clientWidth>0&&e.clientHeight>0)||n++>100)f();else setTimeout(t,50);})();}
function keepSized(m){function r(){try{m.invalidateSize();}catch(e){}}window.addEventListener('resize',r);if(window.ResizeObserver)new ResizeObserver(r).observe(document.getElementById('map'));setTimeout(r,300);setTimeout(r,1200);}
window.addEventListener('error',function(e){try{if(window.MyMarketMap&&window.MyMarketMap.onLog)window.MyMarketMap.onLog(String(e.message||e));}catch(x){}});
function mapDiag(){var e=document.getElementById('map'),c=document.querySelector('canvas'),g=null;try{var t=document.createElement('canvas');g=!!(t.getContext('webgl2')||t.getContext('webgl'));}catch(x){}
return 'mapgl='+(typeof mapgl)+' box='+(e?e.clientWidth+'x'+e.clientHeight:'-')+' canvas='+(c?c.width+'x'+c.height:'none')+' webgl='+g+' dpr='+window.devicePixelRatio+' ua='+navigator.userAgent.slice(-40);}
function watchLoad(m){var ok=false;m.on('styleload',function(){ok=true;});setTimeout(function(){if(!ok&&window.MyMarketMap&&window.MyMarketMap.onError)window.MyMarketMap.onError('нет загрузки карты: '+mapDiag());},9000);}`;

/** Страница карты для приложения: метка в центре, карта двигается, точка уходит в приложение. */
export function mapPageHtml(center: { lat: number; lon: number }, lang: string): string {
  const key = JSON.stringify(dgisKey());
  const c = JSON.stringify([center.lon, center.lat]);
  const l = JSON.stringify(/^[a-z]{2}$/.test(lang) ? lang : 'ru');
  return `<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">
<style>html,body,#map{margin:0;width:100%;height:100%;overflow:hidden;background:#EDEFE6}
#pin{position:absolute;left:50%;top:50%;width:40px;height:52px;margin:-52px 0 0 -20px;pointer-events:none;z-index:5}
#dot{position:absolute;left:50%;top:50%;width:8px;height:8px;margin:-4px 0 0 -4px;border-radius:4px;background:#0003;z-index:4;pointer-events:none}</style>
</head><body><div id="map"></div><div id="dot"></div>
<svg id="pin" viewBox="0 0 24 30" aria-hidden="true"><path d="M12 29s-10-9-10-17a10 10 0 0 1 20 0c0 8-10 17-10 17z" fill="#2563EB"/><circle cx="12" cy="12" r="4" fill="#fff"/></svg>
<script src="https://mapgl.2gis.com/api/js/v1"></script>
<script>
${SIZE_GUARD}
whenSized(function(){
  function send(m){try{var c=m.getCenter();if(window.MyMarketMap)window.MyMarketMap.onMove(c[1],c[0]);}catch(e){}}
  try{
    var map=new mapgl.Map('map',{center:${c},zoom:17,key:${key},lang:${l},zoomControl:'centerRight'});
    keepSized(map); watchLoad(map);
    map.on('moveend',function(){send(map)});
    window.myMarketCenter=function(lat,lon){map.setCenter([lon,lat]);map.setZoom(17);};
    setTimeout(function(){send(map)},600);
  }catch(e){if(window.MyMarketMap&&window.MyMarketMap.onError)window.MyMarketMap.onError(String(e)+' '+mapDiag());}
});
</script></body></html>`;
}

/**
 * Карта «Двора» для приложения: круг радиуса, красные точки магазинов с названием,
 * голубая точка покупателя. Данные приходят из приложения: window.myMarketYard({...}).
 * Тап по магазину — MyMarketMap.onShop(id); карта готова — MyMarketMap.onReady().
 */
export function yardMapPageHtml(center: { lat: number; lon: number }, lang: string): string {
  const key = JSON.stringify(dgisKey());
  const c = JSON.stringify([center.lon, center.lat]);
  const l = JSON.stringify(/^[a-z]{2}$/.test(lang) ? lang : 'ru');
  return `<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">
<style>html,body,#map{margin:0;width:100%;height:100%;overflow:hidden;background:#EDEFE6;font-family:system-ui,sans-serif}</style>
</head><body><div id="map"></div>
<script src="https://mapgl.2gis.com/api/js/v1"></script>
<script>
${SIZE_GUARD}
var DOT='box-sizing:border-box;width:16px;height:16px;border-radius:50%;background:#E53935;border:3px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,.4)';
var LBL='margin-top:3px;max-width:130px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:11px;font-weight:600;color:#1F2430;background:rgba(255,255,255,.95);border-radius:6px;padding:1px 6px;box-shadow:0 1px 3px rgba(0,0,0,.2)';
var ME='box-sizing:border-box;width:20px;height:20px;border-radius:50%;background:#3F8CEF;border:4px solid #fff;box-shadow:0 1px 6px rgba(0,0,0,.4);transform:translate(-50%,-50%)';
whenSized(function(){
  var B=window.MyMarketMap, map, circle=null, marks=[];
  try{ map=new mapgl.Map('map',{center:${c},zoom:14,key:${key},lang:${l},zoomControl:false}); keepSized(map); watchLoad(map); }
  catch(e){ if(B&&B.onError)B.onError(String(e)+' '+mapDiag()); return; }
  function clear(){ if(circle){circle.destroy();circle=null;} marks.forEach(function(m){m.destroy()}); marks=[]; }
  window.myMarketYard=function(d){
    try{
      clear();
      var ctr=[d.lon,d.lat];
      map.setCenter(ctr); if(d.zoom) map.setZoom(d.zoom);
      circle=new mapgl.Circle(map,{coordinates:ctr,radius:d.radius,color:'#7CB3422E',strokeColor:'#7CB342D9',strokeWidth:2});
      (d.shops||[]).forEach(function(s){
        var el=document.createElement('div'); el.style.cssText='display:flex;flex-direction:column;align-items:center;transform:translate(-50%,-8px);cursor:pointer';
        var dot=document.createElement('div'); dot.style.cssText=DOT; el.appendChild(dot);
        if(d.labels){var t=document.createElement('div'); t.style.cssText=LBL; t.textContent=s.name; el.appendChild(t);}
        el.addEventListener('click',function(ev){ev.stopPropagation(); if(B&&B.onShop)B.onShop(String(s.id));});
        marks.push(new mapgl.HtmlMarker(map,{coordinates:[s.lng,s.lat],html:el,interactive:true}));
      });
      var me=document.createElement('div'); me.style.cssText=ME;
      marks.push(new mapgl.HtmlMarker(map,{coordinates:ctr,html:me}));
    }catch(e){ if(B&&B.onError)B.onError(String(e)); }
  };
  map.on('styleload',function(){ if(B&&B.onReady)B.onReady(); });
  setTimeout(function(){ if(B&&B.onReady)B.onReady(); },1500);
});
</script></body></html>`;
}
