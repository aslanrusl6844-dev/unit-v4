import { prisma } from '../db/prisma';
import { logger } from '../utils/logger';
import { waPhoneNumberId } from './whatsappOtp.service';
import { waSenderPhone } from './whatsappLogin.service';

/**
 * Чат WhatsApp в админке (как переписка с покупателями в Ozon).
 *  • recordWaWebhook — вебхук Meta пишет входящие сообщения и статусы наших ответов в WaMessage;
 *  • waThreads / waThread — список диалогов и переписка с карточкой собеседника (заказы, кто это);
 *  • sendWaText — ответ из админки. Meta разрешает свободный текст только в течение 24 ч после
 *    последнего сообщения собеседника; позже — только шаблоном (здесь не отправляем, говорим об этом).
 */

const GRAPH = 'https://graph.facebook.com/v21.0';
export const WA_WINDOW_MS = 24 * 3600_000;
const STATUS_RANK: Record<string, number> = { sent: 1, delivered: 2, read: 3, failed: 4 };
const LOGIN_TEXT = /Мой код входа в My Market/i;

type Parsed = { kind: string; text: string | null; mediaId: string | null; mimeType: string | null };

/** Сообщение Meta → что показать в чате. */
export function parseWaMessage(m: any): Parsed {
  const t = String(m?.type ?? 'text');
  const media = (o: any) => ({ mediaId: o?.id ? String(o.id) : null, mimeType: o?.mime_type ? String(o.mime_type) : null });
  switch (t) {
    case 'text': return { kind: 'text', text: String(m?.text?.body ?? ''), mediaId: null, mimeType: null };
    case 'button': return { kind: 'text', text: String(m?.button?.text ?? ''), mediaId: null, mimeType: null };
    case 'interactive': return { kind: 'text', text: String(m?.interactive?.button_reply?.title ?? m?.interactive?.list_reply?.title ?? ''), mediaId: null, mimeType: null };
    case 'image': case 'video': case 'sticker': case 'audio':
      return { kind: t, text: m?.[t]?.caption ? String(m[t].caption) : null, ...media(m?.[t]) };
    case 'document': return { kind: 'document', text: String(m?.document?.caption ?? m?.document?.filename ?? 'Документ'), ...media(m?.document) };
    case 'location': {
      const l = m?.location ?? {};
      return { kind: 'location', text: `📍 ${l.name ? l.name + ' · ' : ''}${l.latitude},${l.longitude}`, mediaId: null, mimeType: null };
    }
    case 'reaction': return { kind: 'text', text: `реакция ${m?.reaction?.emoji ?? ''}`.trim(), mediaId: null, mimeType: null };
    default: return { kind: 'other', text: `[${t}]`, mediaId: null, mimeType: null };
  }
}

/** Вебхук Meta: сохранить входящие сообщения и обновить статусы наших. Ошибки не мешают входу по WhatsApp. */
export async function recordWaWebhook(body: any): Promise<{ saved: number; statuses: number }> {
  let saved = 0;
  let statuses = 0;
  for (const entry of Array.isArray(body?.entry) ? body.entry : []) {
    for (const change of Array.isArray(entry?.changes) ? entry.changes : []) {
      const value = change?.value ?? {};
      const names = new Map<string, string>();
      for (const c of Array.isArray(value?.contacts) ? value.contacts : []) if (c?.wa_id && c?.profile?.name) names.set(String(c.wa_id), String(c.profile.name));
      for (const m of Array.isArray(value?.messages) ? value.messages : []) {
        const phone = waSenderPhone(String(m?.from ?? '')) ?? String(m?.from ?? '').replace(/\D/g, '');
        if (!phone) continue;
        const p = parseWaMessage(m);
        const ts = Number(m?.timestamp);
        try {
          await prisma.waMessage.create({
            data: {
              waId: m?.id ? String(m.id) : null, phone, name: names.get(String(m?.from ?? '')) ?? null, direction: 'in',
              kind: p.kind, text: p.text, mediaId: p.mediaId, mimeType: p.mimeType,
              system: p.kind === 'text' && LOGIN_TEXT.test(p.text ?? ''),
              createdAt: Number.isFinite(ts) && ts > 0 ? new Date(ts * 1000) : new Date(),
            },
          });
          saved++;
        } catch (err: any) {
          if (err?.code !== 'P2002') throw err; // P2002 — Meta прислала то же сообщение повторно
        }
      }
      for (const st of Array.isArray(value?.statuses) ? value.statuses : []) {
        const id = st?.id ? String(st.id) : '';
        const s = String(st?.status ?? '');
        if (!id || !STATUS_RANK[s]) continue;
        const row = await prisma.waMessage.findUnique({ where: { waId: id } });
        if (!row || (STATUS_RANK[row.status ?? ''] ?? 0) >= STATUS_RANK[s]) continue; // статусы приходят не по порядку — назад не откатываем
        const e = Array.isArray(st?.errors) ? st.errors[0] : undefined;
        await prisma.waMessage.update({ where: { id: row.id }, data: { status: s, error: s === 'failed' ? String(e?.error_data?.details ?? e?.title ?? 'не доставлено').slice(0, 300) : null } });
        statuses++;
      }
    }
  }
  return { saved, statuses };
}

/** Кто это: покупатель (заказы), курьер, креатор, магазин Двора. */
async function whoIs(phones: string[]) {
  if (!phones.length) return new Map<string, { roles: string[]; orders: number }>();
  const [orders, couriers, creators, shops] = await Promise.all([
    prisma.shopOrder.groupBy({ by: ['phone'], where: { phone: { in: phones } }, _count: { phone: true } }),
    prisma.courier.findMany({ where: { phone: { in: phones } }, select: { phone: true, name: true } }),
    prisma.creator.findMany({ where: { phone: { in: phones } }, select: { phone: true, name: true } }),
    prisma.yardShop.findMany({ where: { phone: { in: phones } }, select: { phone: true, name: true } }),
  ]);
  const out = new Map<string, { roles: string[]; orders: number }>();
  const get = (p: string) => out.get(p) ?? (out.set(p, { roles: [], orders: 0 }), out.get(p)!);
  for (const o of orders as Array<{ phone: string; _count: { phone: number } }>) get(o.phone).orders = o._count.phone;
  for (const c of couriers) get(c.phone).roles.push(`курьер ${c.name}`);
  for (const c of creators) get(c.phone).roles.push(`креатор ${c.name}`);
  for (const s of shops) get(s.phone).roles.push(`магазин Двора «${s.name}»`);
  return out;
}

const preview = (m: { kind: string; text: string | null }) =>
  m.kind === 'image' ? `📷 ${m.text ?? 'Фото'}` : m.kind === 'video' ? `🎬 ${m.text ?? 'Видео'}` : m.kind === 'audio' ? '🎤 Голосовое' : m.kind === 'sticker' ? 'Стикер' : m.kind === 'document' ? `📄 ${m.text ?? 'Документ'}` : (m.text ?? '');

/** Список диалогов: новые сверху, непрочитанные, открыто ли окно 24 ч, кто собеседник. */
export async function waThreads(q = '', now = new Date()) {
  const rows = await prisma.waMessage.findMany({ where: { system: false }, orderBy: { createdAt: 'desc' }, take: 5000 });
  const threads = new Map<string, any>();
  for (const m of rows) {
    let t = threads.get(m.phone);
    if (!t) {
      t = { phone: m.phone, name: null as string | null, last: { text: preview(m), direction: m.direction, status: m.status, at: m.createdAt }, unread: 0, lastIncomingAt: null as Date | null };
      threads.set(m.phone, t);
    }
    if (!t.name && m.name) t.name = m.name;
    if (m.direction === 'in') {
      if (!m.readAt) t.unread += 1;
      if (!t.lastIncomingAt) t.lastIncomingAt = m.createdAt;
    }
  }
  let list = [...threads.values()];
  const needle = q.trim().toLowerCase();
  if (needle) {
    const digits = needle.replace(/\D/g, '');
    list = list.filter((t) => (digits && t.phone.includes(digits)) || String(t.name ?? '').toLowerCase().includes(needle) || String(t.last.text).toLowerCase().includes(needle));
  }
  const who = await whoIs(list.map((t) => t.phone));
  return list.map((t) => ({
    ...t,
    windowOpen: !!t.lastIncomingAt && now.getTime() - t.lastIncomingAt.getTime() < WA_WINDOW_MS,
    roles: who.get(t.phone)?.roles ?? [],
    orders: who.get(t.phone)?.orders ?? 0,
  }));
}

/** Переписка с одним номером (последние 300) + карточка собеседника; входящие отмечаются прочитанными. */
export async function waThread(phone: string, now = new Date()) {
  const p = String(phone).replace(/\D/g, '');
  if (!/^\d{10,15}$/.test(p)) throw Object.assign(new Error('Неверный номер'), { status: 400 });
  const messages = (await prisma.waMessage.findMany({ where: { phone: p, system: false }, orderBy: { createdAt: 'desc' }, take: 300 })).reverse();
  await prisma.waMessage.updateMany({ where: { phone: p, direction: 'in', readAt: null }, data: { readAt: now } });
  const lastIn = [...messages].reverse().find((m) => m.direction === 'in');
  const [orders, who] = await Promise.all([
    prisma.shopOrder.findMany({ where: { phone: p }, orderBy: { createdAt: 'desc' }, take: 5, select: { id: true, number: true, status: true, total: true, createdAt: true, city: true } }),
    whoIs([p]),
  ]);
  return {
    phone: p,
    name: [...messages].reverse().find((m) => m.name)?.name ?? null,
    windowOpen: !!lastIn && now.getTime() - lastIn.createdAt.getTime() < WA_WINDOW_MS,
    windowEndsAt: lastIn ? new Date(lastIn.createdAt.getTime() + WA_WINDOW_MS) : null,
    roles: who.get(p)?.roles ?? [],
    orders,
    messages: messages.map((m) => ({ id: m.id, direction: m.direction, kind: m.kind, text: m.text, mediaId: m.mediaId, mimeType: m.mimeType, status: m.status, error: m.error, sentBy: m.sentBy, at: m.createdAt })),
  };
}

type GraphFetch = (url: string, init: any) => Promise<{ ok: boolean; status: number; json: () => Promise<any> }>;

/** Ответ из админки. Только в окне 24 ч после сообщения собеседника (правило WhatsApp). */
export async function sendWaText(phone: string, text: string, sentBy = 'admin', doFetch: GraphFetch = fetch as any, now = new Date()) {
  const p = String(phone).replace(/\D/g, '');
  const body = String(text ?? '').trim();
  if (!/^\d{10,15}$/.test(p)) throw Object.assign(new Error('Неверный номер'), { status: 400 });
  if (!body) throw Object.assign(new Error('Пустое сообщение'), { status: 400 });
  if (body.length > 4000) throw Object.assign(new Error('Сообщение длиннее 4000 символов'), { status: 400 });
  const token = (process.env.WHATSAPP_TOKEN ?? '').trim();
  if (!token) throw Object.assign(new Error('Нет ключа WHATSAPP_TOKEN — вставьте его в Настройки → Ключи сервисов'), { status: 409 });
  const lastIn = await prisma.waMessage.findFirst({ where: { phone: p, direction: 'in' }, orderBy: { createdAt: 'desc' } });
  if (!lastIn || now.getTime() - lastIn.createdAt.getTime() >= WA_WINDOW_MS) {
    throw Object.assign(new Error('Прошло больше 24 часов после последнего сообщения клиента — WhatsApp разрешает написать первым только готовым шаблоном. Дождитесь, когда клиент напишет, или позвоните.'), { status: 409 });
  }
  const r = await doFetch(`${GRAPH}/${encodeURIComponent(waPhoneNumberId())}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ messaging_product: 'whatsapp', recipient_type: 'individual', to: p, type: 'text', text: { preview_url: true, body } }),
    signal: AbortSignal.timeout(15_000),
  });
  const json = await r.json().catch(() => ({}));
  if (!r.ok) {
    const msg = json?.error?.error_data?.details ?? json?.error?.message ?? `ошибка ${r.status}`;
    logger.warn({ status: r.status, msg }, '[WaChat] сообщение не ушло');
    throw Object.assign(new Error(`WhatsApp не принял сообщение: ${msg}`), { status: 502 });
  }
  const waId = json?.messages?.[0]?.id ? String(json.messages[0].id) : null;
  return prisma.waMessage.create({ data: { waId, phone: p, direction: 'out', kind: 'text', text: body, status: 'sent', sentBy } });
}

/** Файл из сообщения (фото, голосовое, документ) — только те, что есть в нашей переписке. */
export async function waMedia(mediaId: string, doFetch: GraphFetch = fetch as any) {
  const known = await prisma.waMessage.findFirst({ where: { mediaId }, select: { id: true, mimeType: true } });
  if (!known) throw Object.assign(new Error('Файл не найден'), { status: 404 });
  const token = (process.env.WHATSAPP_TOKEN ?? '').trim();
  if (!token) throw Object.assign(new Error('Нет WHATSAPP_TOKEN'), { status: 409 });
  const meta = await doFetch(`${GRAPH}/${encodeURIComponent(mediaId)}`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10_000) });
  const info = await meta.json().catch(() => ({}));
  if (!meta.ok || !info?.url) throw Object.assign(new Error('Meta не отдала файл (ссылки живут 30 дней)'), { status: 404 });
  const file: any = await doFetch(String(info.url), { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30_000) });
  if (!file.ok) throw Object.assign(new Error('Файл не скачался'), { status: 502 });
  return { mimeType: String(info.mime_type ?? known.mimeType ?? 'application/octet-stream'), data: Buffer.from(await file.arrayBuffer()) };
}

/** Сколько непрочитанных — для красной точки в меню. */
export const waUnreadCount = () => prisma.waMessage.count({ where: { direction: 'in', readAt: null, system: false } });
