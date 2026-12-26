import { env } from '../config/env';
import { logger } from '../utils/logger';
import { uploadPublicFile } from './mediaStorage.service';

/**
 * 3D из фото через Tripo (tripo3d.ai). Продавец загрузил фото товара (они лежат в нашем R2),
 * мы отдаём их ссылки Tripo, он строит 3D-модель (GLB). Готовый GLB временный (ссылка живёт пару
 * часов), поэтому мы его СКАЧИВАЕМ и кладём в наш R2 навсегда — и уже наш адрес показываем на карточке.
 *
 * Ключ (TRIPO_API_KEY) вводится в админке → «Ключи сервисов». Без ключа функция выключена.
 * ВНИМАНИЕ: точные поля ответа Tripo проверяются на живом ключе — читаем ответ защитно и логируем.
 */

const BASE = 'https://api.tripo3d.ai/v2/openapi';

function key(): string {
  return (process.env.TRIPO_API_KEY || '').trim();
}
export function isTripoConfigured(): boolean {
  return key().length > 0 && !!env.r2 && !!env.r2.accessKeyId;
}

type Json = Record<string, any>;
async function call(path: string, init: RequestInit): Promise<Json> {
  const res = await fetch(BASE + path, {
    ...init,
    headers: { Authorization: `Bearer ${key()}`, 'Content-Type': 'application/json', ...(init.headers || {}) },
  });
  const text = await res.text();
  let body: Json = {};
  try { body = text ? JSON.parse(text) : {}; } catch { body = { raw: text.slice(0, 300) }; }
  if (!res.ok || (typeof body.code === 'number' && body.code !== 0)) {
    throw new Error(`Tripo ${path}: ${res.status} ${body.message || body.raw || text.slice(0, 200)}`);
  }
  return body;
}

/** Запустить построение 3D из нескольких фото (ссылки на наши R2-файлы). Вернёт id задачи. */
export async function startBuild(imageUrls: string[]): Promise<string> {
  const urls = imageUrls.filter((u) => typeof u === 'string' && /^https:\/\//.test(u)).slice(0, 4);
  if (!urls.length) throw new Error('Нет фото для 3D');
  // Один снимок → image_to_model; несколько → multiview_to_model (лучше качество).
  const payload: Json = urls.length === 1
    ? { type: 'image_to_model', file: { type: guessType(urls[0]), url: urls[0] }, texture: true, pbr: true }
    : { type: 'multiview_to_model', files: urls.map((u) => ({ type: guessType(u), url: u })), texture: true, pbr: true };
  const body = await call('/task', { method: 'POST', body: JSON.stringify(payload) });
  const taskId = body?.data?.task_id || body?.task_id;
  if (!taskId) throw new Error('Tripo не вернул id задачи');
  logger.info(`[tripo] запущена задача ${taskId} по ${urls.length} фото`);
  return String(taskId);
}

/** Проверить задачу. Если готово — скачать GLB и сохранить в наш R2, вернуть наш адрес. */
export async function pollBuild(taskId: string): Promise<{ status: 'building' | 'ready' | 'failed'; progress?: number; url?: string; poster?: string; error?: string }> {
  const body = await call(`/task/${encodeURIComponent(taskId)}`, { method: 'GET' });
  const d: Json = body?.data || body || {};
  const status = String(d.status || '').toLowerCase();
  const progress = typeof d.progress === 'number' ? d.progress : undefined;
  if (status === 'success') {
    const out: Json = d.output || d.result || {};
    const modelUrl = out.pbr_model || out.model || out.model_url || out.pbr_model_url;
    const renderUrl = out.rendered_image || out.rendered_image_url || out.preview;
    if (!modelUrl) { logger.warn({ out }, '[tripo] success без ссылки на модель'); return { status: 'failed', error: 'Tripo не вернул файл модели' }; }
    const saved = await downloadToR2(String(modelUrl), 'glb', 'model/gltf-binary');
    let poster: string | undefined;
    if (renderUrl) { try { poster = (await downloadToR2(String(renderUrl), 'webp', 'image/webp')).url; } catch { /* превью необязательно */ } }
    logger.info(`[tripo] задача ${taskId} готова, модель в R2`);
    return { status: 'ready', url: saved.url, poster };
  }
  if (status === 'failed' || status === 'banned' || status === 'cancelled' || status === 'expired') {
    return { status: 'failed', progress, error: `Tripo: ${status}` };
  }
  return { status: 'building', progress };
}

function guessType(url: string): string {
  const m = url.toLowerCase().match(/\.(jpg|jpeg|png|webp)(\?|$)/);
  const e = m ? m[1] : 'jpg';
  return e === 'jpeg' ? 'jpg' : e;
}

async function downloadToR2(url: string, ext: string, contentType: string): Promise<{ url: string }> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Не скачать файл Tripo: ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  const name = `tripo-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
  const saved = await uploadPublicFile('model3d', name, buf, contentType);
  return { url: saved.url };
}
