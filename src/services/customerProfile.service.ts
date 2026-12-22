import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { prisma } from '../db/prisma';
import { uploadPublicFile } from './mediaStorage.service';

/**
 * Профиль покупателя в аккаунте.
 *  • После входа (код или WhatsApp) сервер выдаёт токен покупателя — приложение хранит его,
 *    в базе только SHA-256; живёт 180 дней.
 *  • GET/PUT /api/shop/me/profile и POST /api/shop/me/avatar — только с этим токеном,
 *    телефон берётся из токена, а не из запроса (чужой профиль не прочитать и не поменять).
 */

export const CUSTOMER_SESSION_DAYS = 180;
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

export async function issueCustomerToken(phone: string): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  await prisma.shopCustomerSession.create({ data: { tokenHash: sha(token), phone, expiresAt: new Date(Date.now() + CUSTOMER_SESSION_DAYS * 86400_000) } });
  return token;
}

/** Телефон по токену из заголовка Authorization: Bearer …; null — нет или неверный/истёк. */
export async function customerFromToken(header: string | undefined): Promise<string | null> {
  const m = /^Bearer\s+([\w-]{20,100})$/.exec(String(header ?? '').trim());
  if (!m) return null;
  const hash = sha(m[1]);
  const row = await prisma.shopCustomerSession.findUnique({ where: { tokenHash: hash } });
  if (!row || row.expiresAt.getTime() < Date.now()) return null;
  const a = Buffer.from(row.tokenHash); const b = Buffer.from(hash);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  if (!row.lastUsedAt || Date.now() - row.lastUsedAt.getTime() > 3600_000) {
    await prisma.shopCustomerSession.update({ where: { id: row.id }, data: { lastUsedAt: new Date() } }).catch(() => undefined);
  }
  return row.phone;
}

const clean = (max: number) => z.string().trim().max(max).nullable().optional().transform((v) => (v ? v : null));
const line = (max: number) => z.string().trim().max(max).nullable().optional().transform((v) => v ?? '');
/** Один адрес доставки; поля — как в приложении. */
export const addressSchema = z.object({
  id: z.string().trim().min(1).max(60),
  label: line(30), city: line(80), street: z.string().trim().min(1, 'Укажите улицу').max(160), house: z.string().trim().min(1, 'Укажите дом').max(30),
  corpus: line(20), flat: line(20), entrance: line(20), floor: line(20), intercom: line(40),
  lat: z.number().min(-90).max(90).nullable().optional().transform((v) => v ?? null),
  lng: z.number().min(-180).max(180).nullable().optional().transform((v) => v ?? null),
});
export const profileSchema = z.object({
  addresses: z.array(addressSchema).max(20, 'Можно сохранить до 20 адресов').optional(),
  selectedAddressId: z.string().trim().max(60).nullable().optional().transform((v) => (v ? v : null)),
  firstName: clean(60),
  lastName: clean(60),
  email: z.string().trim().max(120).nullable().optional()
    .refine((v) => !v || /^\S+@\S+\.\S+$/.test(v), 'Проверьте email').transform((v) => (v ? v : null)),
  birthDate: z.string().trim().max(10).nullable().optional()
    .refine((v) => !v || /^\d{2}\.\d{2}\.\d{4}$/.test(v), 'Дата в формате ДД.ММ.ГГГГ').transform((v) => (v ? v : null)),
  gender: z.enum(['MALE', 'FEMALE', 'UNSET']).nullable().optional().transform((v) => (v && v !== 'UNSET' ? v : null)),
});

const view = (p: any) => ({
  firstName: p?.firstName ?? '', lastName: p?.lastName ?? '', email: p?.email ?? '',
  birthDate: p?.birthDate ?? '', gender: p?.gender ?? 'UNSET', avatarUrl: p?.avatarUrl ?? '',
  // null — адресов в аккаунте ещё не сохраняли (приложение отправит свои); [] — покупатель удалил все.
  addresses: Array.isArray(p?.addresses) ? p.addresses : null, selectedAddressId: p?.selectedAddressId ?? '',
  updatedAt: p?.updatedAt ?? null,
});

export async function getProfile(phone: string) {
  return view(await prisma.shopCustomerProfile.findUnique({ where: { phone } }));
}

/** Сохранить присланные поля (не присланные не трогаем). */
export async function putProfile(phone: string, body: unknown) {
  const parsed = profileSchema.safeParse(body);
  if (!parsed.success) throw Object.assign(new Error(parsed.error.issues[0]?.message || 'Проверьте поля'), { status: 400 });
  const raw = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const data: Record<string, any> = {};
  for (const k of ['firstName', 'lastName', 'email', 'birthDate', 'gender', 'addresses', 'selectedAddressId'] as const) if (k in raw) data[k] = (parsed.data as any)[k];
  const p = await prisma.shopCustomerProfile.upsert({ where: { phone }, create: { phone, ...data }, update: data });
  return view(p);
}

export const AVATAR_MAX = 2 * 1024 * 1024;
const AVATAR_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

export async function putAvatar(phone: string, contentType: string, dataBase64: string) {
  if (!AVATAR_TYPES.includes(contentType)) throw Object.assign(new Error('Нужно фото JPEG, PNG или WEBP'), { status: 400 });
  const buf = Buffer.from(String(dataBase64 || ''), 'base64');
  if (!buf.length) throw Object.assign(new Error('Пустое фото'), { status: 400 });
  if (buf.length > AVATAR_MAX) throw Object.assign(new Error('Фото больше 2 МБ'), { status: 413 });
  const ext = contentType === 'image/png' ? 'png' : contentType === 'image/webp' ? 'webp' : 'jpg';
  const { url } = await uploadPublicFile('avatars', `avatar-${randomBytes(6).toString('hex')}.${ext}`, buf, contentType);
  const p = await prisma.shopCustomerProfile.upsert({ where: { phone }, create: { phone, avatarUrl: url }, update: { avatarUrl: url } });
  return view(p);
}

/** Удаление аккаунта: профиль и все токены этого номера. */
export async function deleteCustomerProfile(phone: string) {
  const a = await prisma.shopCustomerProfile.deleteMany({ where: { phone } });
  const b = await prisma.shopCustomerSession.deleteMany({ where: { phone } });
  return { profile: a.count, sessions: b.count };
}
