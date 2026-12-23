import { Router, type Response } from 'express';
import fs from 'node:fs/promises';
import QRCode from 'qrcode';
import { logger } from '../utils/logger';
import * as sec from '../services/adminSecurity.service';

/**
 * /api/admin-security — «Настройки → 🛡️ Безопасность». Всё за Basic-входом админки.
 * Без подтверждённого устройства доступны только /status и /verify (см. adminAuth.ts).
 */
export const adminSecurityRouter = Router();
adminSecurityRouter.use((_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });

const fail = (res: Response, r: { status: number; error: string; retryAfter?: number }) => {
  if (r.retryAfter) res.setHeader('Retry-After', String(r.retryAfter));
  res.status(r.status).json({ error: r.error });
};
const wrap = (f: (req: any, res: Response) => Promise<unknown>) => (req: any, res: Response) => {
  f(req, res).catch((err) => { logger.error({ err: String(err?.message ?? err) }, '[Security] запрос упал'); if (!res.headersSent) res.status(500).json({ error: 'Не получилось. Попробуйте ещё раз' }); });
};

/** Итог последней копии базы: файл пишет backup.sh на сервере. */
async function backupStatus() {
  try {
    const j = JSON.parse(await fs.readFile(process.env.BACKUP_STATUS_FILE || '/var/lib/mymarket/backup.json', 'utf8'));
    return { at: typeof j.at === 'string' ? j.at : null, local: j.local === true, offsite: j.offsite === true };
  } catch { return null; }
}

adminSecurityRouter.get('/status', wrap(async (req, res) => {
  const on = sec.twoFaEnabled(), trusted = !on || sec.deviceTrusted(req.headers.cookie);
  if (!trusted) return res.json({ enabled: true, trusted: false });
  res.json({ enabled: on, trusted: true, enabledAt: sec.enabledAt(), recoveryLeft: sec.recoveryLeft(), backup: await backupStatus(), hasBackupKey: !!process.env.BACKUP_KEY });
}));
adminSecurityRouter.post('/verify', wrap(async (req, res) => {
  const r = await sec.verify(req.body?.code, sec.clientIp(req), String(req.headers['user-agent'] ?? ''));
  if (!r.ok) return fail(res, r);
  res.setHeader('Set-Cookie', sec.deviceCookie(r.token, req.headers.host));
  res.json({ ok: true, recoveryLeft: r.left });
}));
adminSecurityRouter.post('/setup', wrap(async (_req, res) => {
  const r = sec.startSetup();
  if (!r.ok) return fail(res, r);
  res.json({ secret: r.secret, uri: r.uri, qr: await QRCode.toDataURL(r.uri, { margin: 1, width: 260 }) });
}));
adminSecurityRouter.post('/enable', wrap(async (req, res) => {
  const r = await sec.enable(req.body?.code);
  if (!r.ok) return fail(res, r);
  res.setHeader('Set-Cookie', sec.deviceCookie(r.token, req.headers.host));
  res.json({ ok: true, recovery: r.recovery });
}));
adminSecurityRouter.post('/disable', wrap(async (req, res) => {
  const r = await sec.disable(req.body?.code, sec.clientIp(req));
  if (!r.ok) return fail(res, r);
  res.setHeader('Set-Cookie', sec.deviceCookie('', req.headers.host));
  res.json({ ok: true });
}));
adminSecurityRouter.post('/logout-all', wrap(async (req, res) => {
  const r = await sec.logoutAll();
  if (!r.ok) return fail(res, r);
  res.setHeader('Set-Cookie', sec.deviceCookie(r.token, req.headers.host));
  res.json({ ok: true });
}));
/** Ключ расшифровки копий базы — только со свежим кодом из телефона. */
adminSecurityRouter.post('/backup-key', wrap(async (req, res) => {
  if (!sec.twoFaEnabled()) return fail(res, { status: 409, error: 'Сначала включите вход с кодом из телефона' });
  if (!process.env.BACKUP_KEY) return fail(res, { status: 404, error: 'Ключ появится после настройки копий на сервере' });
  const r = await sec.confirmCode(req.body?.code, sec.clientIp(req));
  if (!r.ok) return fail(res, r);
  res.json({ key: process.env.BACKUP_KEY });
}));
