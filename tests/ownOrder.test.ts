import test from 'node:test';
import assert from 'node:assert/strict';
import { mayCarryOwnOrder } from '../src/services/ownOrder';
test('свой заказ может забрать только владелец', () => {
  assert.equal(mayCarryOwnOrder('+77010000001', '77010000001, 87020000002'), true);
  assert.equal(mayCarryOwnOrder('+77020000002', '77010000001, 87020000002'), true);
  assert.equal(mayCarryOwnOrder('+77030000003', '77010000001'), false);
  assert.equal(mayCarryOwnOrder('+77010000001', ''), false);
  assert.equal(mayCarryOwnOrder('', ','), false);
});
