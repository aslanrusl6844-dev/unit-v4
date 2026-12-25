import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../db/prisma';
import { logger } from '../utils/logger';
import { isOwnMedia } from './liveGoods';
import { parseAnswers } from './creator.service';
import { sendTelegramAdminText } from '../lib/telegram';
import { sendBroadcast } from './pushBroadcast.service';

/**
 * «Мои данные» за шестерёнкой у курьера и креатора.
 *  • Часть полей меняется сразу (адрес проживания, пешком/авто, город, соцсети, интересы).
 *  • Реквизиты, имя, прописка и фото документов ждут «Одобрить» в админке: до решения работают прежние
 *    данные и выплаты идут на прежний счёт. Владельцу — Telegram, хозяину кабинета — пуш.
 *  • Телефон, ИИН, код и процент отсюда не меняются.
 * Номер карты и ИИН наружу отдаём только скрытыми (последние 4 цифры).
 */
export type CabinetKind = 'courier' | 'creator' | 'yard';
type Dict = Record<string, unknown>;
export interface PendingChanges { at: string; set: Record<string, string> }
export interface ChangeItem { key: string; label: string; from: string; to: string; photo?: boolean }

const t = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
export const maskTail = (v: string | null | undefined): string => { const d = String(v ?? '').replace(/\D/g, ''); return d ? `•••• ${d.slice(-4)}` : ''; };
export const requisitesView = (type: unknown, value: unknown): string => (t(value) ? `${type === 'card' ? 'Карта' : 'Kaspi'} ${maskTail(t(value))}` : '');

/** Реквизиты: номер карты (16 цифр, проверка контрольной цифры) или казахстанский телефон для перевода Kaspi. */
export function parseRequisites(raw: string): { type: 'card' | 'kaspi'; value: string } | null {
  const d = raw.replace(/\D/g, '');
  if (d.length === 16) {
    const sum = [...d].reduce((s, c, i) => { let n = Number(c); if (i % 2 === 0) { n *= 2; if (n > 9) n -= 9; } return s + n; }, 0);
    return sum % 10 === 0 && !/^0+$/.test(d) ? { type: 'card', value: d } : null;
  }
  const phone = d.length === 10 ? `7${d}` : d.length === 11 && d[0] === '8' ? `7${d.slice(1)}` : d;
  return /^77\d{9}$/.test(phone) ? { type: 'kaspi', value: phone } : null;
}
export const REQUISITES_HINT = 'Проверьте реквизиты: 16 цифр карты или телефон Kaspi +7 7…';

/** Адрес и транспорт курьера хранятся одной строкой каждый (см. courierForm.ts) — разбираем обратно. */
export function splitAddress(v: string | null | undefined): { reg: string; actual: string } {
  const s = t(v); const m = /^Прописка: ([\s\S]*?)\. Живёт: ([\s\S]*)$/.exec(s);
  return m ? { reg: m[1], actual: m[2] } : { reg: s, actual: s };
}
export const joinAddress = (reg: string, actual: string): string => (reg && actual && reg !== actual ? `Прописка: ${reg}. Живёт: ${actual}` : actual || reg);
export function splitVehicle(v: string | null | undefined): { transport: 'car' | 'walk'; carNumber: string } {
  const m = /^Авто\s*(.*)$/.exec(t(v)); return m ? { transport: 'car', carNumber: m[1] } : { transport: 'walk', carNumber: '' };
}

export function readPending(raw: unknown): PendingChanges | null {
  const p = raw as any;
  if (!p || typeof p !== 'object' || typeof p.at !== 'string' || !p.set || typeof p.set !== 'object') return null;
  const set: Record<string, string> = {};
  for (const [k, v] of Object.entries(p.set)) if (typeof v === 'string' && v) set[k] = v;
  return Object.keys(set).length ? { at: p.at, set } : null;
}

/** Что изменится — для админки. full: админ видит номер карты целиком (как и в карточке курьера), чтобы сверить по телефону. */
export function describeChanges(row: Dict, pending: PendingChanges | null, full = false): ChangeItem[] {
  if (!pending) return [];
  const s = pending.set, out: ChangeItem[] = [];
  const req = (type: unknown, value: unknown) => (full && t(value) ? `${type === 'card' ? 'Карта' : 'Kaspi'} ${t(value)}` : requisitesView(type, value));
  if (s.requisitesValue) out.push({ key: 'requisites', label: 'Реквизиты', from: req(row.requisitesType, row.requisitesValue) || 'не указаны', to: req(s.requisitesType, s.requisitesValue) });
  if (s.kaspi) out.push({ key: 'requisites', label: 'Kaspi для оплаты', from: full ? t(row.kaspi) || 'не указан' : maskTail(t(row.kaspi)) || 'не указан', to: full ? s.kaspi : maskTail(s.kaspi) });
  const payee = `${s.payeeName ?? ''} ${s.payeeSurname ?? ''}`.trim();
  if (payee) out.push({ key: 'payee', label: 'Получатель', from: `${t(row.payeeName)} ${t(row.payeeSurname)}`.trim() || 'не указан', to: payee });
  if (s.name) out.push({ key: 'name', label: 'Имя', from: t(row.name), to: s.name });
  if (s.regAddress) out.push({ key: 'regAddress', label: 'Адрес прописки', from: splitAddress(t(row.address)).reg, to: s.regAddress });
  if (s.idPhotoUrl) out.push({ key: 'idPhotoUrl', label: 'Фото удостоверения', from: full ? t(row.idPhotoUrl) : 'прежнее', to: full ? s.idPhotoUrl : 'новое', photo: true });
  if (s.facePhotoUrl) out.push({ key: 'facePhotoUrl', label: 'Фото лица', from: full ? t(row.facePhotoUrl) : 'прежнее', to: full ? s.facePhotoUrl : 'новое', photo: true });
  return out;
}

export const pendingForOwner = (row: Dict) => {
  const p = readPending(row.pendingChanges);
  return p ? { at: p.at, fields: describeChanges(row, p).map((i) => i.label) } : null;
};

/** Анкета полностью заполнена — дальше любые важные изменения идут через «Одобрить». */
export const courierRegistered = (c: Dict | null): boolean => !!(c && c.iin && c.idPhotoUrl && c.facePhotoUrl);

export function courierView(c: Dict) {
  const a = splitAddress(t(c.address)), v = splitVehicle(t(c.vehicle)), parts = t(c.name).split(/\s+/);
  return {
    firstName: parts[0] ?? '', lastName: parts.slice(1).join(' '), iin: maskTail(t(c.iin)),
    requisites: requisitesView(c.requisitesType, c.requisitesValue), regAddress: a.reg, actualAddress: a.actual, ...v,
    facePhotoUrl: t(c.facePhotoUrl), hasIdPhoto: !!c.idPhotoUrl, pending: pendingForOwner(c),
  };
}

const opt = (max: number) => z.string().trim().max(max).optional();
const photo = z.string().trim().refine(isOwnMedia, 'Загрузите фото через приложение').optional();
export const courierProfileSchema = z.object({
  firstName: opt(60), lastName: opt(60), regAddress: opt(200), actualAddress: opt(200),
  transport: z.enum(['car', 'walk']).optional(), carNumber: opt(20), requisites: opt(40), idPhotoUrl: photo, facePhotoUrl: photo,
});
export const creatorProfileSchema = z.object({
  name: opt(80), city: opt(80), socials: opt(400), language: opt(30), format: opt(40),
  interests: z.array(z.string().trim().max(40)).max(12).optional(), requisites: opt(40),
});

export class CabinetError extends Error { constructor(message: string, readonly status = 400) { super(message); } }

function withRequisites(raw: string | undefined, row: Dict, set: Record<string, string>) {
  if (!raw) return;
  const r = parseRequisites(raw);
  if (!r) throw new CabinetError(REQUISITES_HINT);
  if (r.value !== t(row.requisitesValue).replace(/\D/g, '')) { set.requisitesType = r.type; set.requisitesValue = r.value; }
}

/** Новый запрос дополняет прежний, ещё не решённый: иначе смена фото стёрла бы ждущую карту. */
export function mergePending(row: Dict, set: Record<string, string>): PendingChanges | null {
  if (!Object.keys(set).length) return readPending(row.pendingChanges);
  return { at: new Date().toISOString(), set: { ...(readPending(row.pendingChanges)?.set ?? {}), ...set } };
}

export async function saveCourierProfile(phone: string, input: z.infer<typeof courierProfileSchema>) {
  const c = await prisma.courier.findUnique({ where: { phone } });
  if (!c || !courierRegistered(c as any)) throw new CabinetError('Сначала заполните анкету курьера', 409);
  if (!c.active) throw new CabinetError('Кабинет курьера заблокирован, напишите в поддержку', 403);
  const row = c as unknown as Dict, set: Record<string, string> = {}, data: Dict = {};
  const old = splitAddress(c.address), first = input.firstName ?? '', last = input.lastName ?? '';
  if (first && last) { const name = `${first} ${last}`; if (name !== c.name) set.name = name; }
  if (input.regAddress && input.regAddress !== old.reg) set.regAddress = input.regAddress;
  if (input.actualAddress && input.actualAddress !== old.actual) data.address = joinAddress(old.reg, input.actualAddress);
  if (input.transport) {
    if (input.transport === 'car' && !input.carNumber) throw new CabinetError('Укажите госномер');
    const vehicle = input.transport === 'car' ? `Авто ${input.carNumber}` : 'Пешком';
    if (vehicle !== c.vehicle) data.vehicle = vehicle;
  }
  withRequisites(input.requisites, row, set);
  if (input.idPhotoUrl && input.idPhotoUrl !== c.idPhotoUrl) set.idPhotoUrl = input.idPhotoUrl;
  if (input.facePhotoUrl && input.facePhotoUrl !== c.facePhotoUrl) set.facePhotoUrl = input.facePhotoUrl;
  const asked = Object.keys(set).length > 0;
  if (asked) data.pendingChanges = mergePending(row, set);
  const saved = Object.keys(data).length ? await prisma.courier.update({ where: { id: c.id }, data: data as any }) : c;
  if (asked) await announce('courier', saved as any);
  return { sent: asked, profile: courierView(saved as any) };
}

export async function creatorView(c: Dict) {
  const app = await prisma.creatorApplication.findUnique({ where: { phone: t(c.phone) } });
  const a = parseAnswers(app?.answers) as Dict;
  return {
    name: t(c.name), code: t(c.code), percent: Number(c.percent) || 0, avatarUrl: t(c.avatarUrl), requisites: requisitesView(c.requisitesType, c.requisitesValue),
    city: app?.city ?? '', socials: t(a.socials), language: t(a.language), format: t(a.format),
    interests: Array.isArray(a.interests) ? a.interests.filter((x) => typeof x === 'string') : [], pending: pendingForOwner(c),
  };
}

export async function saveCreatorProfile(phone: string, input: z.infer<typeof creatorProfileSchema>) {
  const c = await prisma.creator.findUnique({ where: { phone } });
  if (!c || !c.active) throw new CabinetError('Только для креаторов', 403);
  const set: Record<string, string> = {};
  if (input.name !== undefined) { if (input.name.length < 2) throw new CabinetError('Напишите имя'); if (input.name !== c.name) set.name = input.name; }
  withRequisites(input.requisites, c as any, set);
  const app = await prisma.creatorApplication.findUnique({ where: { phone } });
  if (app) {
    const a = parseAnswers(app.answers) as Dict;
    for (const k of ['socials', 'language', 'format', 'interests'] as const) if (input[k] !== undefined) a[k] = input[k];
    await prisma.creatorApplication.update({ where: { phone }, data: { answers: JSON.stringify(a), ...(input.city ? { city: input.city } : {}) } });
  }
  const asked = Object.keys(set).length > 0;
  const saved = asked ? await prisma.creator.update({ where: { id: c.id }, data: { pendingChanges: mergePending(c as any, set) as any } }) : c;
  if (asked) await announce('creator', saved as any);
  return { sent: asked, profile: await creatorView(saved as any) };
}

async function pushOwner(phone: string, title: string, body: string, kind: CabinetKind) {
  try {
    const d = await prisma.shopCustomerPushToken.findUnique({ where: { phone } });
    if (d?.token) await sendBroadcast({ title, body, tokens: [d.token], data: { type: kind } });
  } catch (err: any) { logger.warn({ err: String(err?.message ?? err) }, '[Кабинет] пуш не ушёл'); }
}

/** Владельцу — Telegram (без номеров карт), хозяину кабинета — пуш «ваши данные хотят изменить». */
export async function announce(kind: CabinetKind, row: Dict) {
  const items = describeChanges(row, readPending(row.pendingChanges)), money = items.some((i) => i.key === 'requisites');
  const who = { courier: 'Курьер', creator: 'Креатор', yard: 'Магазин «Двора»' }[kind], what = items.map((i) => (i.photo ? i.label : `${i.label}: ${i.from} → ${i.to}`)).join('\n');
  await Promise.all([
    sendTelegramAdminText(`🔐 ${who} ${t(row.name)} хочет изменить данные\n${what}\n\nПока работают прежние.${money ? ' Перед одобрением позвоните ему.' : ''}\nАдминка → Курьеры и креаторы, блок «Изменения данных на проверке»`).catch(() => 0),
    pushOwner(t(row.phone), money ? 'Меняются реквизиты' : 'Меняются ваши данные', 'Запрос отправлен на проверку. Если это не вы, сразу напишите в поддержку My Market.', kind),
  ]);
}

/** Все запросы, которые ждут решения, — для админки. */
export async function pendingList() {
  const [couriers, creators, shops] = await Promise.all([prisma.courier.findMany(), prisma.creator.findMany(), prisma.yardShop.findMany({})]);
  const pack = (kind: CabinetKind, rows: unknown[]) => (rows as Dict[]).flatMap((r) => {
    const p = readPending(r.pendingChanges);
    return p ? [{ kind, id: t(r.id), name: t(r.name), phone: t(r.phone), at: p.at, items: describeChanges(r, p, true) }] : [];
  });
  return [...pack('courier', couriers), ...pack('creator', creators), ...pack('yard', shops)].sort((a, b) => a.at.localeCompare(b.at));
}

/** «Одобрить» / «Отклонить». at — какой запрос видел админ: если его с тех пор изменили, просим посмотреть заново. */
export async function decideChanges(kind: CabinetKind, id: string, at: string, approve: boolean) {
  const table = (kind === 'courier' ? prisma.courier : kind === 'creator' ? prisma.creator : prisma.yardShop) as any;
  const row: Dict | null = await table.findUnique({ where: { id } });
  if (!row) throw new CabinetError('Не найден', 404);
  const p = readPending(row.pendingChanges);
  if (!p) throw new CabinetError('Запроса уже нет', 409);
  if (p.at !== at) throw new CabinetError('Данные только что изменили ещё раз. Обновите страницу и проверьте заново', 409);
  const { regAddress, ...rest } = p.set, data: Dict = {};
  if (approve) {
    const allowed = kind === 'yard' ? ['kaspi', 'payeeName', 'payeeSurname'] : kind === 'courier' ? ['name', 'requisitesType', 'requisitesValue', 'idPhotoUrl', 'facePhotoUrl'] : ['name', 'requisitesType', 'requisitesValue'];
    for (const k of allowed) if (rest[k]) data[k] = rest[k];
    if (kind === 'courier' && regAddress) data.address = joinAddress(regAddress, splitAddress(t(row.address)).actual);
  }
  // Условие по pendingChanges.at закрывает гонку: между чтением и записью запрос могли поменять.
  const done = await table.updateMany({ where: { id, pendingChanges: { path: ['at'], equals: at } }, data: { ...data, pendingChanges: Prisma.DbNull ?? null } });
  if (!done.count) throw new CabinetError('Данные только что изменили ещё раз. Обновите страницу и проверьте заново', 409);
  logger.info({ kind, id, approve, fields: Object.keys(p.set) }, '[Кабинет] решение по изменению данных');
  await pushOwner(t(row.phone), approve ? 'Изменения одобрены' : 'Изменения отклонены', approve ? 'Новые данные уже работают.' : 'Данные остались прежними. Вопросы — в поддержку My Market.', kind);
  return { ok: true };
}
