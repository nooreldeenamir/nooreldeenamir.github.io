import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

// Teaching example: one process, in memory. It shows the order of the checks.
// A real system needs a database unique index, row locks and transactions
// where this file uses Maps. The signed field list is made up, not a provider's.
export const SIGNED_FIELDS = ['amount', 'currency', 'integrationId', 'orderId', 'state', 'transactionId'];
const RANK = { pending: 0, failed: 1, succeeded: 2 };

export function sign(body, secret) {
  const message = JSON.stringify(SIGNED_FIELDS.map(key => String(body[key])));
  return createHmac('sha512', secret).update(message).digest('hex');
}
export function verify(body, signature, secret) {
  if (typeof signature !== 'string' || !/^[a-f0-9]{128}$/i.test(signature)) return false;
  return timingSafeEqual(Buffer.from(sign(body, secret), 'hex'), Buffer.from(signature, 'hex'));
}

export function createStore({ attempts = [], integrationId = 'demo-integration' } = {}) {
  return {
    integrationId,
    attempts: new Map(attempts.map(a => [a.orderId, { ...a }])),
    events: new Map(),
    transactions: new Map(),
    bookings: [],
    cases: [],
  };
}

export function receive(store, body, signature, { secret, now }) {
  // 1. Authenticate before anything is stored.
  if (!verify(body, signature, secret)) return { status: 401, result: 'INVALID_SIGNATURE' };
  if (!Object.hasOwn(RANK, body.state)) return { status: 400, result: 'UNKNOWN_STATE' };
  // 2. Record before acting. The digest stands in for a database unique index.
  const signed = Object.fromEntries(SIGNED_FIELDS.map(key => [key, body[key]]));
  const id = createHash('sha256').update(JSON.stringify(signed)).digest('hex');
  const seen = store.events.get(id);
  if (seen?.result) return { status: 200, result: seen.result, duplicate: true };
  const event = seen ?? { signed, receivedAt: now, result: null };
  store.events.set(id, event);
  const result = apply(store, signed, now);
  // An unmatched event stays unprocessed, so a later pass can retry it.
  if (result !== 'AWAITING_MATCH') event.result = result;
  return { status: 200, result, duplicate: false };
}

function apply(store, event, now) {
  // 3. Match on a signed identifier only.
  const attempt = store.attempts.get(event.orderId);
  if (!attempt) return 'AWAITING_MATCH';
  // 5. State only moves forward.
  const before = store.transactions.get(event.transactionId);
  if (before && RANK[before] >= RANK[event.state]) return 'NO_CHANGE';
  store.transactions.set(event.transactionId, event.state);
  if (event.state !== 'succeeded') return 'RECORDED';
  // 4. Is it the payment we asked for?
  const refund = reason => {
    store.cases.push({ transactionId: event.transactionId, amount: event.amount, reason, refundRequired: true });
    return reason;
  };
  if (event.amount !== attempt.amount) return refund('AMOUNT_MISMATCH');
  if (event.currency !== attempt.currency) return refund('CURRENCY_MISMATCH');
  if (event.integrationId !== store.integrationId) return refund('INTEGRATION_MISMATCH');
  // 6. Is the seat still there to give?
  if (store.bookings.some(b => b.orderId === event.orderId)) return refund('EXTRA_PAYMENT');
  if (attempt.holdExpiresAt <= now) return refund('HOLD_EXPIRED');
  store.bookings.push({ orderId: event.orderId, transactionId: event.transactionId });
  return 'BOOKED';
}
