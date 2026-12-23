// Заготовки 3D: названия, размеры по умолчанию (см), настройки для админки. Без three.js — подключается и в админке.
const TECH = [['Сталь', '#d3d6d9', true], ['Белый', '#f1f1ee', false], ['Чёрный', '#3a3c41', false], ['Бежевый', '#d9c9b0', false]];
const CLOTH = [['Серый', '#8d9196'], ['Бежевый', '#cbb898'], ['Зелёный', '#4f6b5a'], ['Синий', '#3f587d'], ['Терракота', '#b1603f'], ['Молочный', '#e9e2d4'], ['Чёрный', '#33343a']];
const WOOD = [['Дуб', '#c79c66'], ['Орех', '#7a5033'], ['Белый', '#eceae4'], ['Венге', '#4a362b'], ['Чёрный', '#2c2b2b']];
const RUG = [['Красный', '#9c2f2a'], ['Синий', '#2f4a73'], ['Бежевый', '#d8c6a6'], ['Зелёный', '#4a6650'], ['Серый', '#8f9296']];
export const KINDS = {
  fridge: { parts: { door: 'Дверь', shelf: 'Полки', box: 'Ящики', freezer: 'Морозилка', panel: 'Табло' }, words: /холодильник|морозильник/i, name: 'Холодильник', size: [91, 180, 70], min: [50, 80, 50], max: [120, 215, 90], colors: TECH, opts: { doors: ['Двери', [[2, '2 двери'], [4, '4 двери']], 4] } },
  stove: { parts: { hob: 'Конфорки', grate: 'Решётка', oven: 'Духовка', knobs: 'Ручки', low: 'Ящик для посуды' }, words: /газовая плита|плита газ|газ.{0,3}плит|плит.*духов/i, name: 'Газовая плита с духовкой', size: [60, 85, 60], min: [50, 80, 50], max: [90, 95, 70], colors: TECH, opts: {} },
  washer: { parts: { drum: 'Барабан', door: 'Дверца', panel: 'Панель', soap: 'Лоток' }, words: /стиральн/i, name: 'Стиральная машина', size: [60, 85, 55], min: [45, 65, 38], max: [65, 95, 70], colors: TECH, opts: {} },
  sofa: { parts: { seat: 'Сиденье', back: 'Спинка', arm: 'Подлокотник', leg: 'Ножки', cloth: 'Ткань', bed: 'Механизм' }, words: /диван|софа|тахта/i, name: 'Диван', size: [220, 85, 95], min: [140, 65, 80], max: [340, 110, 200], colors: CLOTH, opts: { shape: ['Форма', [['straight', 'Прямой'], ['corner', 'Угловой']], 'straight'], bed: ['Раскладывается', [[true, 'Да'], [false, 'Нет']], true], cloth: ['Обивка', [['fabric', 'Ткань'], ['velvet', 'Велюр'], ['leather', 'Кожа']], 'fabric'] }, sizeFor: { shape: { corner: [270, 85, 160], straight: [220, 85, 95] } } },
  armchair: { parts: { seat: 'Сиденье', back: 'Спинка', leg: 'Ножки', cloth: 'Ткань' }, words: /кресл/i, name: 'Кресло', size: [80, 85, 78], min: [55, 65, 55], max: [120, 125, 110], colors: CLOTH, opts: { cloth: ['Обивка', [['fabric', 'Ткань'], ['velvet', 'Велюр'], ['leather', 'Кожа']], 'velvet'] } },
  chair: { parts: { seat: 'Сиденье', back: 'Спинка', leg: 'Ножки', cloth: 'Ткань' }, words: /стул|табурет/i, name: 'Стул', size: [47, 86, 54], min: [36, 70, 38], max: [65, 115, 70], colors: CLOTH, opts: { cloth: ['Обивка', [['fabric', 'Ткань'], ['velvet', 'Велюр'], ['leather', 'Кожа']], 'fabric'] } },
  table: { parts: { top: 'Столешница', edge: 'Край', leg: 'Ножки', ext: 'Вставка' }, words: /(^|[^а-я])стол([^а-я]|$)|столик/i, name: 'Стол', size: [140, 75, 80], min: [60, 40, 55], max: [260, 115, 130], colors: WOOD, opts: { shape: ['Форма', [['rect', 'Прямоугольный'], ['round', 'Круглый']], 'rect'], ext: ['Вставка', [[0, 'Нет'], [40, '40 см'], [50, '50 см']], 40] }, sizeFor: { shape: { round: [110, 75, 110], rect: [140, 75, 80] } } },
  rug: { parts: { pile: 'Ворс', pattern: 'Рисунок', back: 'Изнанка', fringe: 'Бахрома' }, words: /ковёр|ковер|ковр|палас|дорожка/i, name: 'Ковёр', size: [160, 1.2, 230], min: [50, .4, 50], max: [400, 6, 600], colors: RUG, thin: true, opts: { shape: ['Форма', [['rect', 'Прямоугольный'], ['round', 'Круглый']], 'rect'], pattern: ['Рисунок', [['ornament', 'Орнамент'], ['stripes', 'Полосы'], ['plain', 'Однотонный']], 'ornament'], fringe: ['Бахрома', [[true, 'Есть'], [false, 'Нет']], true] }, sizeFor: { shape: { round: [200, 1.2, 200], rect: [160, 1.2, 230] } } },
};
const isDark = (h) => { const n = parseInt(String(h).slice(1), 16); return ((n >> 16) * .3 + ((n >> 8) & 255) * .59 + (n & 255) * .11) < 90; };
/** Настройки из админки → параметры заготовки. Всё, чего нет или вне границ, берётся по умолчанию. */
export function normalize(cfg) {
  const kind = KINDS[cfg.kind] ? cfg.kind : 'fridge', K = KINDS[kind], o = { kind };
  for (const [id, [, vals, def]] of Object.entries(K.opts)) o[id] = vals.some(([v]) => v === cfg[id]) ? cfg[id] : def;
  let base = K.size; if (K.sizeFor) for (const [id, m] of Object.entries(K.sizeFor)) base = m[o[id]] || base; if (kind === 'fridge' && o.doors === 2) base = [60, 190, 65];
  ['w', 'h', 'd'].forEach((k, i) => { const v = Number(cfg[k]); o[k] = Number.isFinite(v) && v > 0 ? Math.max(K.min[i], Math.min(K.max[i], v)) : base[i]; });
  const pick = K.colors.find((c) => c[1] === cfg.color); o.color = /^#[0-9a-f]{6}$/i.test(cfg.color || '') ? cfg.color : K.colors[0][1]; o.metal = pick ? !!pick[2] : cfg.color ? !!cfg.metal : !!K.colors[0][2]; o.dark = isDark(o.color);
  if (kind === 'table' && o.shape === 'round') o.ext = 0; if (o.shape === 'round') o.d = o.w;
  for (const k of ['color2', 'color3', 'leg']) if (/^#[0-9a-f]{6}$/i.test(cfg[k] || '')) o[k] = cfg[k]; if (kind === 'rug' && typeof cfg.photo === 'string') o.photo = cfg.photo;
  return o;
}
