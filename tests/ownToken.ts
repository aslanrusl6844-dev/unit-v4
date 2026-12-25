/** Помощник тестов: вход покупателя. Токен «tok_<телефон>…» — как будто его выдал код из WhatsApp. */
import { createHash } from 'node:crypto';
export const norm = (v: unknown): string => { const d = String(v ?? '').replace(/\D/g, ''); return d.length === 10 ? `7${d}` : d.length === 11 && d[0] === '8' ? `7${d.slice(1)}` : d; };
const known = new Map<string, string>();
export function tokenOf(phone: unknown): string {
  const t = `tok_${norm(phone)}_`.padEnd(32, 'x');
  known.set(createHash('sha256').update(t).digest('hex'), norm(phone));
  return t;
}
export const bearer = (phone: unknown): string => `Bearer ${tokenOf(phone)}`;
/** Заглушка таблицы ShopCustomerSession: узнаёт токены, выданные tokenOf/bearer. */
export const sessions = {
  findUnique: async (a: any) => {
    const phone = known.get(a.where.tokenHash);
    return phone ? { id: phone, phone, tokenHash: a.where.tokenHash, expiresAt: new Date(Date.now() + 1e9), lastUsedAt: new Date() } : null;
  },
};
/** Телефон из запроса — чтобы старые тесты «своего» номера ходили со своим токеном. */
export function phoneIn(path: string, body: any): string {
  return norm(body?.phone ?? body?.courierPhone ?? new URLSearchParams(path.split('?')[1] ?? '').get('phone') ?? '');
}
