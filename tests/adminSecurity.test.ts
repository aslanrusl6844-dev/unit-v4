/** Защита входа: блокировка подбора, код из телефона, устройства, копии базы. Прогон на настоящем Express с базой-заглушкой в памяти. */
import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomBytes } from 'node:crypto';

const USER = 'admin-test', PASS = randomBytes(12).toString('hex');
process.env.DATABASE_URL = 'postgresql://stub:stub@127.0.0.1:1/none';
process.env.SHOP_APP_KEY = 'k'.repeat(16);
process.env.ADMIN_USER = USER;
process.env.ADMIN_PASSWORD = PASS;
process.env.BACKUP_KEY = 'backup-key-for-test';
delete process.env.ADMIN_2FA_OFF;

const rows = new Map<string, any>();
let dbDown = false;
const table = {
  findUnique: async ({ where }: any) => { if (dbDown) throw new Error('down'); return rows.get(where.name) ?? null; },
  findMany: async () => { if (dbDown) throw new Error('down'); return [...rows.values()]; },
  upsert: async ({ where, create, update }: any) => { const r = rows.has(where.name) ? { ...rows.get(where.name), ...update } : { ...create }; rows.set(where.name, r); return r; },
  deleteMany: async ({ where }: any) => { rows.delete(where.name); return { count: 1 }; },
};
class Stub { constructor() { return new Proxy(this, { get: (_t, k) => (k === 'then' ? undefined : k === 'serviceKey' ? table : new Proxy({}, { get: () => async () => [] })) }); } }
const pp = require.resolve('@prisma/client');
require.cache[pp] = { id: pp, filename: pp, loaded: true, exports: { PrismaClient: Stub, Prisma: {} } } as any;
// eslint-disable-next-line @typescript-eslint/no-var-requires
const app = require('../src/expressApp').default;
// eslint-disable-next-line @typescript-eslint/no-var-requires
const sec = require('../src/services/adminSecurity.service') as typeof import('../src/services/adminSecurity.service');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { toDelete, main } = require('../scripts/server/backup-offsite.js');

const basic = (p: string) => 'Basic ' + Buffer.from(`${USER}:${p}`).toString('base64');
let srv: http.Server, port = 0;
const alerts: string[] = [];
const PATH = '/api/settings/service-keys';
function call(path: string, o: { pass?: string | null; ip?: string; xff?: string; cookie?: string; body?: any; headers?: any } = {}): Promise<{ status: number; json: any; headers: http.IncomingHttpHeaders; cookie: string }> {
  return new Promise((ok, no) => {
    const h: any = { 'x-forwarded-for': o.xff ?? o.ip ?? '10.0.0.1', ...(o.pass === null ? {} : { authorization: basic(o.pass ?? PASS) }), ...(o.cookie ? { cookie: o.cookie } : {}), ...(o.body ? { 'content-type': 'application/json' } : {}), ...o.headers };
    const r = http.request({ host: '127.0.0.1', port, path, method: o.body ? 'POST' : 'GET', headers: h }, (res) => { let t = ''; res.on('data', (c) => (t += c)); res.on('end', () => { let j: any = null; try { j = JSON.parse(t); } catch { /* не JSON */ } ok({ status: res.statusCode!, json: j, headers: res.headers, cookie: String(res.headers['set-cookie']?.[0] ?? '').split(';')[0] }); }); });
    r.on('error', no); if (o.body) r.write(JSON.stringify(o.body)); r.end();
  });
}
const codeNow = (secret: string, shift = 0) => sec.totpAt(secret, Math.floor(Date.now() / 30_000) + shift);
async function turnOn() {
  const s = await call('/api/admin-security/setup', { body: {} });
  const e = await call('/api/admin-security/enable', { body: { code: codeNow(s.json.secret, -1) } });
  assert.equal(e.status, 200);
  return { secret: s.json.secret as string, recovery: e.json.recovery as string[], cookie: e.cookie };
}

before(async () => { srv = http.createServer(app); await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r)); port = (srv.address() as any).port; });
after(() => { srv.close(); });
beforeEach(() => { rows.clear(); dbDown = false; sec.resetForTests(); alerts.length = 0; sec.setAlertSender(async (t) => { alerts.push(t); }); process.env.ADMIN_PASSWORD = PASS; delete process.env.ADMIN_2FA_OFF; });

describe('TOTP', () => {
  test('контрольные значения RFC 6238', () => {
    const s = sec.base32Encode(Buffer.from('12345678901234567890'));
    for (const [t, c] of [[59, '287082'], [1111111109, '081804'], [1234567890, '005924'], [20000000000, '353130']] as const) assert.equal(sec.totpAt(s, Math.floor(t / 30)), c);
    assert.deepEqual(sec.base32Decode(s), Buffer.from('12345678901234567890'));
  });
});

describe('подбор пароля', () => {
  test('5 разных неверных паролей закрывают адрес, верный пароль не проходит, другой адрес работает', async () => {
    for (let i = 0; i < 5; i++) assert.equal((await call(PATH, { pass: 'bad' + i })).status, 401);
    const r = await call(PATH);
    assert.equal(r.status, 429); assert.equal(r.json.code, 'ADMIN_LOGIN_BLOCKED'); assert.ok(Number(r.headers['retry-after']) > 800);
    assert.equal((await call(PATH, { ip: '10.0.0.2' })).status, 200);
    assert.equal(alerts.length, 1); assert.match(alerts[0], /подбирает пароль/); assert.ok(!alerts[0].includes('bad'));
  });
  test('один и тот же старый пароль много раз и запросы без пароля — не подбор', async () => {
    for (let i = 0; i < 12; i++) { await call(PATH, { pass: 'old' }); await call(PATH, { pass: null }); }
    assert.equal((await call(PATH)).status, 200);
  });
  test('подставной X-Forwarded-For не помогает обойти блокировку', async () => {
    for (let i = 0; i < 5; i++) await call(PATH, { pass: 'bad' + i, xff: `1.2.3.${i}, 10.0.0.9` });
    assert.equal((await call(PATH, { xff: '8.8.8.8, 10.0.0.9' })).status, 429);
  });
  test('приложение покупателя блокировка не трогает', async () => {
    for (let i = 0; i < 6; i++) await call(PATH, { pass: 'bad' + i });
    assert.equal((await call('/api/health', { pass: 'x' })).status, 200);
  });
  test('через 15 минут вход снова открыт; память не растёт без предела', () => {
    const g = new sec.AttemptGuard(3, 1000, 1000, 10);
    for (const v of ['a', 'b', 'c']) g.fail('ip', v, 0);
    assert.ok(g.blockedFor('ip', 500)); assert.equal(g.blockedFor('ip', 1001), 0);
    assert.equal(g.fail('ip', 'd', 1002), false); assert.equal(g.blockedFor('ip', 1003), 0);
    for (let i = 0; i < 500; i++) g.fail('n' + i, 'x', 2000);
    assert.ok((g as any).map.size <= 11);
  });
});

describe('код из телефона', () => {
  test('выключен — всё как раньше', async () => {
    assert.equal((await call(PATH)).status, 200);
    assert.equal((await call('/api/admin-security/status')).json.enabled, false);
  });
  test('включён — с одним паролем закрыто всё, кроме статуса и ввода кода', async () => {
    const t = await turnOn();
    const r = await call(PATH);
    assert.equal(r.status, 403); assert.equal(r.json.code, 'ADMIN_2FA_REQUIRED'); assert.equal(r.headers['x-admin-2fa'], 'required');
    for (const p of ['disable', 'logout-all', 'backup-key', 'setup', 'enable']) assert.equal((await call('/api/admin-security/' + p, { body: { code: '000000' } })).status, 403, p);
    assert.equal((await call('/API/Admin-Security/../settings/service-keys')).status, 403);
    assert.deepEqual((await call('/api/admin-security/status')).json, { enabled: true, trusted: false });
    assert.equal((await call('/api/admin-security/status', { pass: null })).status, 401);
    assert.equal((await call(PATH, { cookie: t.cookie })).status, 200);
    assert.equal((await call(PATH, { cookie: t.cookie, pass: null })).status, 401, 'cookie без пароля не пускает');
    const v = await call('/api/admin-security/verify', { body: { code: codeNow(t.secret) }, ip: '10.0.0.3' });
    assert.equal(v.status, 200); assert.equal((await call(PATH, { cookie: v.cookie })).status, 200);
    assert.match(String(v.headers['set-cookie']), /HttpOnly; SameSite=Strict/);
    assert.ok(alerts.some((a) => /нового устройства/.test(a)));
  });
  test('код действует один раз, даже при одновременных запросах', async () => {
    const t = await turnOn(); const code = codeNow(t.secret);
    const rs = await Promise.all([1, 2, 3, 4].map((i) => call('/api/admin-security/verify', { body: { code }, ip: '10.1.0.' + i })));
    assert.equal(rs.filter((r) => r.status === 200).length, 1);
  });
  test('перебор кода закрывается и владелец получает тревогу', async () => {
    const t = await turnOn(); const good = codeNow(t.secret);
    const bad = ['000000', '111111', '222222', '333333', '444444', '555555'].filter((c) => ![-1, 0, 1].some((k) => codeNow(t.secret, k) === c)).slice(0, 5);
    for (const code of bad) assert.equal((await call('/api/admin-security/verify', { body: { code } })).status, 401);
    assert.equal((await call('/api/admin-security/verify', { body: { code: good } })).status, 429);
    assert.ok(alerts.some((a) => /срочно смените пароль/.test(a)));
  });
  test('перебор с разных адресов упирается в общий предел', async () => {
    const t = await turnOn(); let blocked = 0;
    for (let i = 0; i < 24; i++) if ((await call('/api/admin-security/verify', { body: { code: 'zz' }, ip: '10.2.0.' + i })).status === 429) blocked++;
    assert.equal(blocked, 4); assert.equal((await call(PATH, { cookie: t.cookie })).status, 200, 'владелец на своём устройстве работает');
  });
  test('запасной код срабатывает один раз', async () => {
    const t = await turnOn(); assert.equal(t.recovery.length, 10);
    assert.equal((await call('/api/admin-security/verify', { body: { code: t.recovery[0].toUpperCase() } })).status, 200);
    assert.equal((await call('/api/admin-security/verify', { body: { code: t.recovery[0] } })).status, 401);
    assert.equal((await call('/api/admin-security/status', { cookie: t.cookie })).json.recoveryLeft, 9);
    assert.ok(!rows.get('ADMIN_2FA').value.includes(t.recovery[1]), 'запасные коды хранятся только хэшами');
  });
  test('смена пароля, «выйти везде», подделка и истечение отзывают устройство', async () => {
    const t = await turnOn();
    assert.equal((await call(PATH, { cookie: t.cookie.slice(0, -3) + 'AAA' })).status, 403);
    assert.equal(sec.deviceTrusted(t.cookie, Date.now() + sec.DEVICE_TTL_MS + 1000), false);
    const r = await call('/api/admin-security/logout-all', { cookie: t.cookie, body: { x: 1 } });
    assert.equal((await call(PATH, { cookie: t.cookie })).status, 403); assert.equal((await call(PATH, { cookie: r.cookie })).status, 200);
    process.env.ADMIN_PASSWORD = PASS + 'new';
    assert.equal((await call(PATH, { cookie: r.cookie, pass: PASS + 'new' })).status, 403);
  });
  test('подтверждённое устройство не страдает от подбора с того же адреса', async () => {
    const t = await turnOn();
    for (let i = 0; i < 6; i++) await call(PATH, { pass: 'bad' + i });
    assert.equal((await call(PATH)).status, 429); assert.equal((await call(PATH, { cookie: t.cookie })).status, 200);
  });
  test('выключение и ключ копий требуют свежий код; чужой сайт не может', async () => {
    const t = await turnOn(); const cookie = t.cookie;
    assert.equal((await call('/api/admin-security/disable', { cookie, body: { code: '12' } })).status, 401);
    assert.equal((await call('/api/admin-security/backup-key', { cookie, body: { code: codeNow(t.secret) }, headers: { 'sec-fetch-site': 'cross-site' } })).status, 403);
    assert.equal((await call('/api/admin-security/backup-key', { cookie, body: { code: codeNow(t.secret) } })).json.key, 'backup-key-for-test');
    assert.equal((await call('/api/admin-security/disable', { cookie, body: { code: codeNow(t.secret, 1) } })).status, 200);
    assert.equal((await call(PATH)).status, 200);
  });
  test('в списке ключей второй шаг не виден; аварийное отключение на сервере работает', async () => {
    const t = await turnOn(); const l = await call(PATH, { cookie: t.cookie });
    assert.ok(!JSON.stringify(l.json).includes('ADMIN_2FA')); assert.ok(!JSON.stringify(l.json).includes(t.secret));
    process.env.ADMIN_2FA_OFF = '1'; assert.equal((await call(PATH)).status, 200);
  });
  test('база не отвечает: сразу после запуска вход закрыт, позже действует последнее состояние', async () => {
    dbDown = true; assert.equal((await call(PATH)).status, 503);
    dbDown = false; await turnOn(); dbDown = true; await sec.loadTwoFa(true);
    assert.equal((await call(PATH)).status, 403);
  });
  test('повреждённая запись не открывает вход', async () => {
    rows.set('ADMIN_2FA', { name: 'ADMIN_2FA', value: '{"secret":"x"}' });
    assert.equal((await call(PATH)).status, 503);
  });
});

describe('прочее', () => {
  test('временный адрес переезда убран, заголовки защиты есть', async () => {
    assert.equal((await call('/api/ops/env-handoff', { pass: null })).status, 401);
    const h = (await call('/api/health')).headers; assert.equal(h['x-frame-options'], 'SAMEORIGIN'); assert.equal(h['x-powered-by'], undefined);
  });
  test('старые копии: удаляются старше 30 дней, последние 7 остаются всегда, чужие файлы не трогаем', () => {
    const now = Date.now(), o = (n: number, k = `db/mymarket-${n}.dump.enc`) => ({ Key: k, LastModified: new Date(now - n * 864e5) });
    assert.deepEqual(toDelete([...Array(40).keys()].map((n) => o(n)), now).length, 9);
    assert.deepEqual(toDelete([100, 101, 102].map((n) => o(n)), now), []);
    assert.deepEqual(toDelete([...Array(8).keys()].map((n) => o(n)).concat(o(99, 'photos/a.jpg'), o(99, 'db/readme.txt')), now), []);
  });
  test('незашифрованный файл и публичный бакет — отказ', async () => {
    const env = { R2_ACCOUNT_ID: 'a', R2_ACCESS_KEY_ID: 'b', R2_SECRET_ACCESS_KEY: 'c', R2_BUCKET_NAME: 'pub' };
    await assert.rejects(main(__filename, env, {}), /не зашифрован/);
    await assert.rejects(main(__filename, { ...env, BACKUP_R2_BUCKET: 'pub' }, {}), /публичным/);
  });
});
