import { Readable } from 'node:stream';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { env } from '../config/env';
import { logger } from '../utils/logger';

/**
 * «Оживить товар» (Product.live): в карточке приложения лампа загорается, на экране телевизора идёт
 * ролик, а мебель и технику можно покрутить в 3D. Показывает это страница public/live — одна и та же
 * в приложении и в предпросмотре админки.
 *
 * Фото и ролики страница рисует на холсте, поэтому браузеру нужны файлы с того же адреса.
 * Для этого есть /live-media: отдаёт ТОЛЬКО файлы из наших хранилищ.
 */
export function isOwnMedia(url: unknown): url is string {
  if (typeof url !== 'string' || url.length > 2000) return false;
  let u: URL;
  try { u = new URL(url); } catch { return false; }
  if (u.protocol !== 'https:' || u.username || u.password || u.port) return false;
  const r2 = env.r2.publicUrl;
  if (r2) {
    try { const b = new URL(r2); if (u.host === b.host && u.pathname.startsWith(b.pathname.replace(/\/?$/, '/'))) return true; } catch { /* адрес хранилища не задан */ }
  }
  return /^[a-z0-9-]+\.public\.blob\.vercel-storage\.com$/.test(u.host);
}
const media = z.string().trim().refine(isOwnMedia, 'Загрузите файл с телефона или компьютера: ссылка на чужой сайт не подойдёт');
const unit = z.number().min(0).max(1);
const label = z.string().trim().max(24);

export const LIVE_KINDS = ['fridge', 'stove', 'washer', 'sofa', 'armchair', 'chair', 'table', 'rug'] as const;
const TINTS = ['warm', 'day', 'cold'] as const;
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/);

const light = z.object({
  type: z.literal('light'),
  img: media,
  on: media.optional(), // фото с включённым светом, снятое с того же места
  lamps: z.array(z.tuple([unit, unit, z.number().min(0.004).max(0.4)])).max(16).default([]),
  tints: z.array(z.enum(TINTS)).min(1).max(3).default(['warm']),
  blink: z.boolean().optional(),
}).refine((v) => v.lamps.length > 0 || !!v.on, 'Отметьте лампочки на фото или добавьте фото с включённым светом');

/** Четыре угла экрана: слева сверху и дальше по часовой стрелке, фигура выпуклая и не вывернута. */
const quad = z.array(z.tuple([unit, unit])).length(4).refine((q) => {
  for (let i = 0; i < 4; i++) {
    const [a, b, c] = [q[i], q[(i + 1) % 4], q[(i + 2) % 4]];
    if ((b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]) < 1e-4) return false;
  }
  return true;
}, 'Поставьте четыре точки по углам экрана');
const screen = z.object({
  type: z.literal('screen'),
  room: z.boolean().optional(), // готовая комната вместо своих фото
  views: z.array(z.object({ img: media, quad, label: label.optional() })).max(6).optional(),
  channels: z.array(z.object({ name: label.min(1), url: media })).max(10).optional(),
}).refine((v) => v.room === true || (v.views?.length ?? 0) > 0, 'Выберите готовую комнату или отметьте экран на своём фото');

const opt = z.union([z.string().max(20), z.number(), z.boolean()]);
const model = z.object({
  type: z.literal('model'),
  kind: z.enum(LIVE_KINDS),
  w: z.number().positive().max(1000).optional(), h: z.number().positive().max(1000).optional(), d: z.number().positive().max(1000).optional(),
  color: color.optional(), color2: color.optional(), color3: color.optional(), leg: color.optional(), metal: z.boolean().optional(),
  doors: opt.optional(), shape: opt.optional(), bed: opt.optional(), cloth: opt.optional(), ext: opt.optional(), pattern: opt.optional(), fringe: opt.optional(),
  photo: media.optional(), // рисунок ковра — фото сверху
  facts: z.array(z.object({ part: z.string().regex(/^[a-z]{1,12}$/), title: z.string().trim().min(1).max(60), text: z.string().trim().max(300).default('') })).max(8).optional(),
});
// 3D из фото (Tripo): пока строится — url пустой, есть taskId и status; когда готово — url на GLB в нашем R2.
const mesh = z.object({
  type: z.literal('mesh'),
  url: media.optional(),
  poster: media.optional(),
  status: z.enum(['building', 'ready', 'failed']).default('building'),
  taskId: z.string().trim().max(100).optional(),
  error: z.string().trim().max(300).optional(),
}).refine((v) => v.status !== 'ready' || !!v.url, 'Готовая 3D-модель без файла');

export const liveSchema = z.union([light, screen, model, mesh]);
export type Live = z.infer<typeof liveSchema>;

/** Понятный текст первой ошибки — его видит владелец в админке. */
export function liveError(raw: unknown): string | null {
  const t = (raw as any)?.type, s = t === 'light' ? light : t === 'screen' ? screen : t === 'model' ? model : null;
  if (!s) return 'Неизвестный вид «живого» товара';
  const r = s.safeParse(raw);
  return r.success ? null : r.error.issues[0]?.message ?? 'Проверьте настройки';
}

const via = (u: string) => `/live-media?u=${encodeURIComponent(u)}`;
/** Для приложения и предпросмотра: проверенные настройки, файлы — через наш адрес. Битое → null. */
export function liveForApp(raw: unknown): Record<string, unknown> | null {
  const r = liveSchema.safeParse(raw);
  if (!r.success) return null;
  const v = r.data;
  if (v.type === 'light') return { ...v, img: via(v.img), ...(v.on ? { on: via(v.on) } : {}) };
  if (v.type === 'screen') return { ...v, ...(v.views ? { views: v.views.map((x) => ({ ...x, img: via(x.img) })) } : {}), ...(v.channels ? { channels: v.channels.map((x) => ({ ...x, url: via(x.url) })) } : {}) };
  if (v.type === 'mesh') return { ...v, ...(v.url ? { url: via(v.url) } : {}), ...(v.poster ? { poster: via(v.poster) } : {}) };
  return { ...v, ...(v.photo ? { photo: via(v.photo) } : {}) };
}

const MAX_BYTES = 80 * 1024 * 1024;
let fetchImpl: typeof fetch = (...a) => fetch(...a);
export const setLiveFetch = (f: typeof fetch | null) => { fetchImpl = f ?? ((...a) => fetch(...a)); };
export async function liveMediaHandler(req: Request, res: Response) {
  const u = req.query.u;
  if (!isOwnMedia(u)) return res.status(404).end();
  const range = /^bytes=\d*-\d*$/.test(String(req.headers.range ?? '')) ? String(req.headers.range) : null;
  const stop = new AbortController();
  res.on('close', () => stop.abort());
  try {
    const r = await fetchImpl(u, { headers: range ? { range } : {}, redirect: 'error', signal: stop.signal });
    const type = String(r.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
    if ((r.status !== 200 && r.status !== 206) || !/^(image\/(jpeg|png|webp|gif)|video\/(mp4|webm))$/.test(type) || Number(r.headers.get('content-length') ?? 0) > MAX_BYTES) {
      stop.abort();
      return res.status(404).end();
    }
    res.status(r.status);
    res.setHeader('Content-Type', type);
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'public, max-age=2592000, immutable');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    for (const h of ['content-length', 'content-range']) { const x = r.headers.get(h); if (x) res.setHeader(h, x); }
    if (req.method === 'HEAD' || !r.body) { stop.abort(); return res.end(); }
    Readable.fromWeb(r.body as any).on('error', () => res.destroy()).pipe(res);
  } catch (err: any) {
    if (!stop.signal.aborted) logger.warn({ err: String(err?.message ?? err) }, '[Live] файл не отдался');
    if (!res.headersSent) res.status(502).end(); else res.destroy();
  }
}
