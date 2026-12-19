import { test } from 'node:test';
import assert from 'node:assert/strict';
import { summarizeCashFlow } from '../src/services/ozonCashflow.service';

const w = (begin: string, end: string, b: number, pay: number, e: number) => ({ period: { begin: `${begin}T00:00:00Z`, end: `${end}T00:00:00Z` }, begin_balance_amount: b, payments: [{ payment: pay }], end_balance_amount: e });

test('выплаты Ozon: выплачено, долг на начало и сейчас (данные ABC 08.11–19.12)', () => {
  const r = summarizeCashFlow([
    w('2026-12-14', '2026-12-20', 158001.86, -158001.86, 179812.86),
    w('2026-11-02', '2026-11-08', 451947.17, 0, 443944.82),
    w('2026-11-09', '2026-11-15', 443944.82, -443323.42, 157.41),
    w('2026-11-30', '2026-11-30', 222270.74, -106451.58, 134681.39),
    w('2026-12-07', '2026-12-13', 276250.79, -115819.16, 158001.86),
    w('2026-12-07', '2026-12-13', 276250.79, -115819.16, 158001.86), // дубль на стыке кусков
  ]);
  assert.equal(r.openingBalance, 451947.17);
  assert.equal(r.paid, 823596.02);
  assert.equal(r.owed, 179812.86);
  assert.equal(r.payouts.length, 4);
  assert.deepEqual(r.payouts.map((p) => p.begin), ['2026-11-09', '2026-11-30', '2026-12-07', '2026-12-14']);
  assert.equal(r.periodFrom, '2026-11-02');
});

test('выплаты Ozon: пустой отчёт', () => {
  const r = summarizeCashFlow([]);
  assert.equal(r.paid, 0); assert.equal(r.owed, 0); assert.equal(r.payouts.length, 0);
});
