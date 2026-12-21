import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.DATABASE_URL = 'postgresql://stub:stub@127.0.0.1:1/none';
class StubPrismaClient { constructor() { return new Proxy(this, { get: (_t, k) => (k === 'then' ? undefined : new Proxy({}, { get: () => async () => [] })) }); } }
const prismaPath = require.resolve('@prisma/client');
require.cache[prismaPath] = { id: prismaPath, filename: prismaPath, loaded: true, exports: { PrismaClient: StubPrismaClient, Prisma: {} } } as any;
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { almatyStarts } = require('../src/routes/shopAdmin.routes');

test('начало дня и месяца по Алматы (UTC+5)', () => {
  // 21.12.2026 02:30 по Алматы = 20.12 21:30 UTC
  const r = almatyStarts(new Date('2026-12-20T21:30:00Z'));
  assert.equal(r.day.toISOString(), '2026-12-20T19:00:00.000Z');
  assert.equal(r.month.toISOString(), '2026-11-30T19:00:00.000Z');
  // 20.12 23:00 по Алматы = 20.12 18:00 UTC — ещё 20-е
  assert.equal(almatyStarts(new Date('2026-12-20T18:00:00Z')).day.toISOString(), '2026-12-19T19:00:00.000Z');
});
