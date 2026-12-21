import test from 'node:test';
import assert from 'node:assert/strict';
import { createStore, receive, sign, verify } from '../examples/payment-callback.mjs';
const secret = 'test-secret';
const attempt = { orderId: 'o1', amount: 5000, currency: 'EGP', holdExpiresAt: 1000 };
const paid = { transactionId: 't1', orderId: 'o1', amount: 5000, currency: 'EGP', integrationId: 'demo-integration', state: 'succeeded' };
const setup = () => {
  const store = createStore({ attempts: [attempt] });
  const send = (body, now = 500) => receive(store, body, sign(body, secret), { secret, now });
  return { store, send };
};
test('a bad signature changes nothing', () => {
  const { store } = setup();
  for (const bad of ['0'.repeat(128), 'not-hex', undefined, sign(paid, 'other')])
    assert.equal(receive(store, paid, bad, { secret, now: 500 }).status, 401);
  assert.equal(receive(store, { ...paid, amount: 1 }, sign(paid, secret), { secret, now: 500 }).status, 401);
  assert.equal(store.events.size, 0);
});
test('an unsigned field does not break or extend the signature', () => {
  const { store } = setup();
  const body = { ...paid, refundedAmount: 5000 };
  assert.equal(verify(body, sign(paid, secret), secret), true);
  receive(store, body, sign(paid, secret), { secret, now: 500 });
  assert.equal('refundedAmount' in [...store.events.values()][0].signed, false);
});
test('duplicates return the first result and book once', () => {
  const { store, send } = setup();
  assert.equal(send(paid).result, 'BOOKED');
  assert.deepEqual(send(paid), { status: 200, result: 'BOOKED', duplicate: true });
  assert.equal(store.bookings.length, 1);
});
test('late pending and failed updates never downgrade a success', () => {
  const { store, send } = setup();
  send({ ...paid, state: 'pending' });
  assert.equal(send(paid).result, 'BOOKED');
  assert.equal(send({ ...paid, state: 'failed' }).result, 'NO_CHANGE');
  assert.equal(store.transactions.get('t1'), 'succeeded');
});
for (const [name, change, reason] of [
  ['amount', { amount: 4999 }, 'AMOUNT_MISMATCH'],
  ['currency', { currency: 'USD' }, 'CURRENCY_MISMATCH'],
  ['integration', { integrationId: 'other' }, 'INTEGRATION_MISMATCH'],
]) test(`wrong ${name} opens a refund case instead of booking`, () => {
  const { store, send } = setup();
  assert.equal(send({ ...paid, ...change }).result, reason);
  assert.equal(store.bookings.length, 0);
  assert.equal(store.cases[0].refundRequired, true);
});
test('success after the hold expired never books', () => {
  const { store, send } = setup();
  assert.equal(send(paid, 1000).result, 'HOLD_EXPIRED');
  assert.equal(store.bookings.length, 0);
  assert.equal(store.cases.length, 1);
});
test('a second successful payment becomes a refund, not a second booking', () => {
  const { store, send } = setup();
  send(paid);
  assert.equal(send({ ...paid, transactionId: 't2' }).result, 'EXTRA_PAYMENT');
  assert.equal(store.bookings.length, 1);
});
test('an early callback is kept and can be retried once the order exists', () => {
  const store = createStore();
  const send = () => receive(store, paid, sign(paid, secret), { secret, now: 500 });
  assert.equal(send().result, 'AWAITING_MATCH');
  store.attempts.set('o1', { ...attempt });
  assert.equal(send().result, 'BOOKED');
  assert.equal(store.events.size, 1);
});
