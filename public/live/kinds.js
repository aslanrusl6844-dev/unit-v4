// Заготовки 3D: чем рисуется каждый вид товара. Названия и настройки — в meta.js.
import { fridge } from './fridge.js';
import { stove, washer } from './appliances.js';
import { sofa, armchair, chair, table, rug } from './furniture.js';
import { normalize } from './meta.js';
const MAKE = { fridge, stove, washer, sofa, armchair, chair, table, rug };
/** Построить модель: размеры в метрах. */
export function make(cfg, ctx) { const o = normalize(cfg); return { o, ...MAKE[o.kind]({ ...o, w: o.w / 100, h: o.h / 100, d: o.d / 100, ext: (o.ext || 0) / 100 }, ctx) }; }
