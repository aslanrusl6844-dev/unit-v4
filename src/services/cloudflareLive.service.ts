/**
 * Эфиры через Cloudflare Stream Live (когда кончились бесплатные минуты Agora).
 * Ведущий шлёт видео по WebRTC (WHIP), зрители смотрят по WebRTC (WHEP) — задержка < 1 с.
 * Cloudflare сам пишет эфир; после окончания запись становится «Повтором» (HLS).
 * Ключ: CLOUDFLARE_STREAM_TOKEN (право Stream: Edit), аккаунт — CLOUDFLARE_ACCOUNT_ID или R2_ACCOUNT_ID.
 */
import { prisma } from '../db/prisma';
import { logger } from '../utils/logger';

const API = 'https://api.cloudflare.com/client/v4';

const accountId = () => (process.env.CLOUDFLARE_ACCOUNT_ID?.trim() || process.env.R2_ACCOUNT_ID?.trim() || '');
const token = () => process.env.CLOUDFLARE_STREAM_TOKEN?.trim() || '';

async function cf(path: string, init: RequestInit = {}, fetchImpl: typeof fetch = fetch): Promise<any> {
  const res = await fetchImpl(`${API}/accounts/${accountId()}/stream${path}`, {
    ...init,
    headers: { authorization: `Bearer ${token()}`, 'content-type': 'application/json', ...(init.headers ?? {}) },
    signal: AbortSignal.timeout(15_000),
  } as any);
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok || data?.success === false) {
    const msg = data?.errors?.[0]?.message ?? `HTTP ${res.status}`;
    throw new Error(`Cloudflare Stream: ${msg}`);
  }
  return data?.result;
}

export interface CloudflareInput { uid: string; whipUrl: string; whepUrl: string }

/** Новый «вход» эфира: адрес для ведущего (WHIP) и для зрителей (WHEP). Запись — автоматически. */
export async function createLiveInput(name: string, fetchImpl: typeof fetch = fetch): Promise<CloudflareInput> {
  const r = await cf('/live_inputs', {
    method: 'POST',
    body: JSON.stringify({ meta: { name: name.slice(0, 100) }, recording: { mode: 'automatic', timeoutSeconds: 10 } }),
  }, fetchImpl);
  const whipUrl = r?.webRTC?.url ?? '';
  const whepUrl = r?.webRTCPlayback?.url ?? '';
  if (!r?.uid || !whipUrl || !whepUrl) throw new Error('Cloudflare Stream не вернул адреса эфира');
  return { uid: r.uid, whipUrl, whepUrl };
}

/** Готовая запись эфира (если Cloudflare уже её обработал): uid видео и HLS-ссылка. */
export async function liveInputRecording(inputUid: string, fetchImpl: typeof fetch = fetch): Promise<{ videoUid: string; hls: string } | null> {
  const videos: any[] = (await cf(`/live_inputs/${inputUid}/videos`, {}, fetchImpl)) ?? [];
  const ready = videos.filter((v) => v?.readyToStream && v?.playback?.hls).sort((a, b) => (b.duration ?? 0) - (a.duration ?? 0));
  const v = ready[0];
  return v ? { videoUid: v.uid, hls: v.playback.hls } : null;
}

export async function deleteCloudflareVideo(videoUid: string, fetchImpl: typeof fetch = fetch): Promise<void> {
  await cf(`/${videoUid}`, { method: 'DELETE' }, fetchImpl).catch((err) => logger.warn({ err: String(err?.message ?? err) }, '[Live/CF] не удалось удалить запись'));
}

/** Адреса эфира: берём сохранённые, иначе создаём вход и запоминаем в эфире. */
export async function ensureCloudflareInput(stream: { id: string; title?: string; cfInputId?: string | null; cfWhipUrl?: string | null; cfWhepUrl?: string | null }): Promise<CloudflareInput> {
  if (stream.cfInputId && stream.cfWhipUrl && stream.cfWhepUrl) return { uid: stream.cfInputId, whipUrl: stream.cfWhipUrl, whepUrl: stream.cfWhepUrl };
  const input = await createLiveInput(`mymarket ${stream.id} ${stream.title ?? ''}`.trim());
  await prisma.liveStream.update({ where: { id: stream.id }, data: { cfInputId: input.uid, cfWhipUrl: input.whipUrl, cfWhepUrl: input.whepUrl } });
  return input;
}

/** После эфира ждём, пока Cloudflare обработает запись (до ~10 мин), и ставим её «Повтором». */
export async function attachCloudflareReplay(streamId: string, opts: { tries?: number; delayMs?: number } = {}): Promise<boolean> {
  const tries = opts.tries ?? 20;
  const delayMs = opts.delayMs ?? 30_000;
  for (let i = 0; i < tries; i++) {
    const s: any = await prisma.liveStream.findUnique({ where: { id: streamId } });
    if (!s?.cfInputId || s.replayUrl) return !!s?.replayUrl;
    try {
      const rec = await liveInputRecording(s.cfInputId);
      if (rec) {
        await prisma.liveStream.update({ where: { id: s.id }, data: { replayUrl: rec.hls, cfVideoId: rec.videoUid, recState: 'stopped' } });
        return true;
      }
    } catch (err: any) {
      logger.warn({ err: String(err?.message ?? err), streamId }, '[Live/CF] запись ещё не готова');
    }
    if (i < tries - 1) await new Promise((r) => setTimeout(r, delayMs));
  }
  return false;
}
