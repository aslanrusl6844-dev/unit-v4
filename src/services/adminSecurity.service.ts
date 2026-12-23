import { createHash, createHmac, randomBytes, timingSafeEqual } from 'crypto';
import type { IncomingMessage } from 'http';
import { prisma } from '../db/prisma';
import { logger } from '../utils/logger';
import { sendTelegramAdminText } from '../lib/telegram';

/**
 * Дополнительная защита входа в админку поверх логина и пароля:
 *  1) LoginGuard — после 5 РАЗНЫХ неверных паролей с одного адреса вход с него закрыт на 15 минут;
 *  2) второй шаг — 6-значный код из приложения на телефоне (TOTP, RFC 6238). Включает владелец
 *     в «Настройках»; пока не включил, всё работает как раньше.
 * Подтверждённое устройство помнится 30 дней (подписанная cookie). Смена пароля админки и
 * «Выйти на всех устройствах» отзывают все устройства.
 *
 * Состояние лежит в таблице ServiceKey (имя ADMIN_2FA) — в список «Ключей сервисов» оно не
 * попадает. Аварийное отключение — только на самом сервере: ADMIN_2FA_OFF=1.
 */
export const COOKIE = 'mm_admin_2fa';
export const DEVICE_TTL_MS = 30 * 24 * 3600_000;
const ROW = 'ADMIN_2FA';
const ISSUER = 'My Market Admin';

const sha = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');
const same = (a: string, b: string) => timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/**
 * Адрес клиента. Берём ПОСЛЕДНИЙ адрес из X-Forwarded-For: его дописывает наш nginx, а всё,
 * что левее, клиент мог подставить сам.
 */
export function clientIp(req: Pick<IncomingMessage, 'headers'> & { socket?: { remoteAddress?: string } }): string {
  const xff = String(one(req.headers['x-forwarded-for']) ?? '').split(',').pop()!.trim();
  return (xff || String(one(req.headers['x-real-ip']) ?? '').trim() || req.socket?.remoteAddress || 'x').slice(0, 64);
}

// ---------------------------------------------------------------------
// Ограничение попыток
// ---------------------------------------------------------------------
export class AttemptGuard {
  private map = new Map<string, { seen: Set<string>; since: number; until: number }>();
  constructor(readonly max = 5, readonly windowMs = 15 * 60_000, readonly blockMs = 15 * 60_000, private maxKeys = 5000) {}

  /** Сколько секунд ещё закрыто (0 — можно пробовать). */
  blockedFor(key: string, now = Date.now()): number {
    const e = this.map.get(key);
    return e && e.until > now ? Math.ceil((e.until - now) / 1000) : 0;
  }

  /**
   * Неудача. Одинаковые значения считаются один раз: браузер со старым паролем шлёт десятки
   * одновременных запросов, и это не подбор. true — именно эта попытка закрыла вход.
   */
  fail(key: string, value: string, now = Date.now()): boolean {
    let e = this.map.get(key);
    if (!e || (e.until <= now && now - e.since > this.windowMs) || (e.until && e.until <= now)) {
      if (this.map.size >= this.maxKeys) this.prune(now);
      e = { seen: new Set(), since: now, until: 0 };
      this.map.set(key, e);
    }
    if (e.until > now) return false;
    e.seen.add(sha(value).slice(0, 16));
    if (e.seen.size < this.max) return false;
    e.until = now + this.blockMs;
    return true;
  }

  clear(key: string) { this.map.delete(key); }

  private prune(now: number) {
    for (const [k, e] of this.map) if (e.until <= now && now - e.since > this.windowMs) this.map.delete(k);
    // Всё ещё полно (атака с тысяч адресов) — убираем самые старые незаблокированные.
    if (this.map.size >= this.maxKeys) for (const [k, e] of this.map) { if (e.until <= now) this.map.delete(k); if (this.map.size < this.maxKeys * 0.9) break; }
    if (this.map.size >= this.maxKeys) this.map.delete(this.map.keys().next().value as string);
  }
}
export const loginGuard = new AttemptGuard();
/** Коды второго шага: сюда доходит только тот, кто уже знает пароль. */
export const codeGuard = new AttemptGuard();
/** Общий предел на все адреса сразу: 6 цифр нельзя перебрать, меняя адреса. */
export const codeGuardAll = new AttemptGuard(20, 3600_000, 3600_000);

const lastAlert = new Map<string, number>();
let sendAlert: (text: string) => Promise<unknown> = sendTelegramAdminText;
export function setAlertSender(f: ((text: string) => Promise<unknown>) | null) { sendAlert = f ?? sendTelegramAdminText; lastAlert.clear(); }
/** Сообщение владельцу в Telegram, не чаще раза в 10 минут на один вид события. */
export function alertOwner(kind: string, text: string, now = Date.now()) {
  if (now - (lastAlert.get(kind) ?? 0) < 600_000) return;
  lastAlert.set(kind, now);
  Promise.resolve(sendAlert(text)).catch((err) => logger.warn({ err: String(err?.message ?? err) }, '[Security] сообщение не ушло'));
}

// ---------------------------------------------------------------------
// TOTP
// ---------------------------------------------------------------------
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function base32Encode(buf: Buffer): string {
  let bits = 0, val = 0, out = '';
  for (const b of buf) { val = (val << 8) | b; bits += 8; while (bits >= 5) { out += B32[(val >>> (bits - 5)) & 31]; bits -= 5; } val &= (1 << bits) - 1; }
  if (bits) out += B32[(val << (5 - bits)) & 31];
  return out;
}
export function base32Decode(s: string): Buffer {
  let bits = 0, val = 0; const out: number[] = [];
  for (const c of s.toUpperCase().replace(/[^A-Z2-7]/g, '')) { val = (val << 5) | B32.indexOf(c); bits += 5; if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; } val &= (1 << bits) - 1; }
  return Buffer.from(out);
}
export function totpAt(secret: string, step: number): string {
  const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(step));
  const h = createHmac('sha1', base32Decode(secret)).update(msg).digest();
  const o = h[h.length - 1] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}
/** Номер шага, которому подошёл код (часы телефона могут спешить или отставать на 30 секунд), иначе null. */
export function matchTotp(secret: string, code: string, now = Date.now()): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  const cur = Math.floor(now / 30_000);
  let hit: number | null = null;
  for (const s of [cur - 1, cur, cur + 1]) if (same(totpAt(secret, s), code)) hit = s;
  return hit;
}

// ---------------------------------------------------------------------
// Состояние
// ---------------------------------------------------------------------
export interface TwoFaState {
  secret: string;
  cookieKey: string;
  /** Последний принятый шаг: один и тот же код второй раз не подойдёт. */
  lastStep: number;
  /** Запасные одноразовые коды — только хэши. */
  recovery: string[];
  enabledAt: string;
}
let state: TwoFaState | null = null;
let loadedAt = 0;
let loading: Promise<boolean> | null = null;

export function parseState(raw: string | null | undefined): TwoFaState | null {
  if (!raw) return null;
  const v = JSON.parse(raw);
  if (!v || typeof v.secret !== 'string' || v.secret.length < 16 || typeof v.cookieKey !== 'string' || v.cookieKey.length < 32) throw new Error('повреждённые настройки второго шага');
  return { secret: v.secret, cookieKey: v.cookieKey, lastStep: Number(v.lastStep) || 0, recovery: Array.isArray(v.recovery) ? v.recovery.map(String) : [], enabledAt: String(v.enabledAt ?? '') };
}

/**
 * Прочитать настройки (не чаще раза в минуту). false — ни разу не удалось прочитать: тогда вход
 * закрыт, а не открыт. Если база моргнула позже, действует последнее известное состояние.
 */
export function loadTwoFa(force = false): Promise<boolean> {
  if (!force && loadedAt && Date.now() - loadedAt < 60_000) return Promise.resolve(true);
  if (loading) return loading;
  loading = (async () => {
    try {
      const row: any = await prisma.serviceKey.findUnique({ where: { name: ROW } });
      state = parseState(row?.value);
      loadedAt = Date.now();
      return true;
    } catch (err: any) {
      logger.error({ err: String(err?.message ?? err) }, '[Security] не удалось прочитать настройки второго шага');
      return loadedAt > 0;
    } finally {
      loading = null;
    }
  })();
  return loading;
}
async function saveState(next: TwoFaState | null) {
  if (next) await prisma.serviceKey.upsert({ where: { name: ROW }, create: { name: ROW, value: JSON.stringify(next) }, update: { value: JSON.stringify(next) } });
  else await prisma.serviceKey.deleteMany({ where: { name: ROW } });
  state = next;
  loadedAt = Date.now();
}
export const twoFaOff = () => process.env.ADMIN_2FA_OFF === '1';
export const twoFaEnabled = () => !!state && !twoFaOff();
export const recoveryLeft = () => state?.recovery.length ?? 0;
export const enabledAt = () => state?.enabledAt || null;
export function resetForTests() { state = null; loadedAt = 0; loginGuard['map'].clear(); codeGuard['map'].clear(); codeGuardAll['map'].clear(); lastAlert.clear(); pending = null; }

// ---------------------------------------------------------------------
// Устройство (cookie)
// ---------------------------------------------------------------------
const passTag = () => sha(`${process.env.ADMIN_USER ?? ''}\n${process.env.ADMIN_PASSWORD ?? ''}`).slice(0, 24);
const sign = (key: string, body: string) => createHmac('sha256', key).update(`${body}.${passTag()}`).digest('base64url');

export function issueDevice(now = Date.now()): string {
  if (!state) throw new Error('второй шаг выключен');
  const body = `${now + DEVICE_TTL_MS}.${randomBytes(9).toString('base64url')}`;
  return `${body}.${sign(state.cookieKey, body)}`;
}
export function readCookie(header: string | string[] | undefined, name = COOKIE): string | null {
  for (const part of String(one(header) ?? '').split(';')) { const i = part.indexOf('='); if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim(); }
  return null;
}
export function deviceTrusted(cookieHeader: string | string[] | undefined, now = Date.now()): boolean {
  if (!state) return false;
  const m = /^(\d{13})\.([A-Za-z0-9_-]{12})\.([A-Za-z0-9_-]{43})$/.exec(readCookie(cookieHeader) ?? '');
  return !!m && Number(m[1]) > now && same(sign(state.cookieKey, `${m[1]}.${m[2]}`), m[3]);
}
export function deviceCookie(token: string, host: string | undefined): string {
  const local = /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host ?? '');
  return `${COOKIE}=${token}; Path=/; Max-Age=${token ? Math.floor(DEVICE_TTL_MS / 1000) : 0}; HttpOnly; SameSite=Strict${local ? '' : '; Secure'}`;
}

// ---------------------------------------------------------------------
// Действия
// ---------------------------------------------------------------------
type Res<T = {}> = ({ ok: true } & T) | { ok: false; status: number; error: string; retryAfter?: number };
let pending: { secret: string; until: number } | null = null;
let queue: Promise<unknown> = Promise.resolve();
/** Проверка и запись — строго по очереди: иначе один код можно успеть применить дважды. */
function serial<T>(f: () => Promise<T>): Promise<T> { const p = queue.then(f, f); queue = p.catch(() => {}); return p; }

export function startSetup(): Res<{ secret: string; uri: string }> {
  if (state) return { ok: false, status: 409, error: 'Второй шаг уже включён' };
  pending = { secret: base32Encode(randomBytes(20)), until: Date.now() + 15 * 60_000 };
  const label = encodeURIComponent(`${ISSUER}:${(process.env.ADMIN_USER ?? 'admin').trim()}`);
  return { ok: true, secret: pending.secret, uri: `otpauth://totp/${label}?secret=${pending.secret}&issuer=${encodeURIComponent(ISSUER)}&digits=6&period=30` };
}
const newRecovery = () => Array.from({ length: 10 }, () => { const s = base32Encode(randomBytes(7)).slice(0, 10).toLowerCase(); return `${s.slice(0, 5)}-${s.slice(5)}`; });
const normRec = (s: string) => s.toLowerCase().replace(/[^a-z2-7]/g, '');

export const enable = (rawCode: unknown): Promise<Res<{ recovery: string[]; token: string }>> => serial(async () => {
  if (state) return { ok: false as const, status: 409, error: 'Второй шаг уже включён' };
  if (!pending || pending.until < Date.now()) return { ok: false as const, status: 400, error: 'Начните настройку заново' };
  const step = matchTotp(pending.secret, String(rawCode ?? '').replace(/\D/g, ''));
  if (step === null) return { ok: false as const, status: 401, error: 'Код не подошёл. Проверьте, что время на телефоне ставится автоматически' };
  const recovery = newRecovery();
  await saveState({ secret: pending.secret, cookieKey: randomBytes(32).toString('base64url'), lastStep: step, recovery: recovery.map((r) => sha(normRec(r))), enabledAt: new Date().toISOString() });
  pending = null;
  alertOwner('2fa-on', '🛡️ Админка My Market: включён вход с кодом из телефона.');
  return { ok: true as const, recovery, token: issueDevice() };
});

/** Проверить код из приложения или запасной код. Запасной сгорает. */
const checkCode = async (raw: unknown, ip: string): Promise<Res<{ recovery: boolean }>> => {
  if (!state) return { ok: false, status: 409, error: 'Второй шаг не включён' };
  const wait = Math.max(codeGuard.blockedFor(ip), codeGuardAll.blockedFor('all'));
  if (wait) return { ok: false, status: 429, error: `Слишком много неверных кодов. Попробуйте через ${Math.ceil(wait / 60)} мин.`, retryAfter: wait };
  const text = String(raw ?? '').trim().slice(0, 40);
  const digits = text.replace(/\s/g, '');
  const step = matchTotp(state.secret, digits);
  if (step !== null && step > state.lastStep) { await saveState({ ...state, lastStep: step }); codeGuard.clear(ip); return { ok: true, recovery: false }; }
  if (step !== null) return { ok: false, status: 401, error: 'Этот код уже использован. Дождитесь следующего' };
  const rec = normRec(text);
  if (rec.length === 10 && !/^\d+$/.test(digits)) {
    const h = sha(rec); const i = state.recovery.findIndex((r) => same(r, h));
    if (i >= 0) { await saveState({ ...state, recovery: state.recovery.filter((_, k) => k !== i) }); codeGuard.clear(ip); return { ok: true, recovery: true }; }
  }
  // Каждая неудача считается отдельно: повтор того же кода — тоже попытка.
  const nonce = randomBytes(6).toString('hex');
  codeGuardAll.fail('all', nonce);
  if (codeGuard.fail(ip, nonce)) alertOwner('2fa-block', `🚨 Админка My Market: пароль введён верно, но 5 раз подряд неверный код из телефона (адрес ${ip}). Если это не вы — срочно смените пароль админки.`);
  return { ok: false, status: 401, error: 'Код не подошёл' };
};

export const verify = (code: unknown, ip: string, agent = ''): Promise<Res<{ token: string; left: number }>> => serial(async () => {
  const r = await checkCode(code, ip);
  if (!r.ok) return r;
  alertOwner(`2fa-new-${ip}`, `🔐 Вход в админку My Market с нового устройства: ${deviceName(agent)}, адрес ${ip}${r.recovery ? `. Использован запасной код, осталось ${state!.recovery.length}` : ''}. Если это не вы — смените пароль админки.`);
  return { ok: true as const, token: issueDevice(), left: state!.recovery.length };
});
export const disable = (code: unknown, ip: string): Promise<Res> => serial(async () => {
  const r = await checkCode(code, ip);
  if (!r.ok) return r;
  await saveState(null);
  alertOwner('2fa-off', '⚠️ Админка My Market: вход с кодом из телефона ВЫКЛЮЧЕН. Если это не вы — срочно смените пароль админки.');
  return { ok: true as const };
});
export const logoutAll = (): Promise<Res<{ token: string }>> => serial(async () => {
  if (!state) return { ok: false as const, status: 409, error: 'Второй шаг не включён' };
  await saveState({ ...state, cookieKey: randomBytes(32).toString('base64url') });
  return { ok: true as const, token: issueDevice() };
});
export const confirmCode = (code: unknown, ip: string) => serial(() => checkCode(code, ip));

export function deviceName(ua: string): string {
  const os = /iPhone|iPad/.test(ua) ? 'iPhone' : /Android/.test(ua) ? 'телефон Android' : /Windows/.test(ua) ? 'Windows' : /Mac OS/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : 'неизвестное устройство';
  const br = /YaBrowser/.test(ua) ? 'Яндекс Браузер' : /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : '';
  return br ? `${os}, ${br}` : os;
}
