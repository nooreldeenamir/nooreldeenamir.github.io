import { createStore, receive, sign } from './payment-callback.mjs';
const secret = 'demo-secret';
const store = createStore({ attempts: [
  { orderId: 'order-1', amount: 20000, currency: 'EGP', holdExpiresAt: 1000 },
  { orderId: 'order-2', amount: 20000, currency: 'EGP', holdExpiresAt: 1000 },
] });
const base = { transactionId: 't1', orderId: 'order-1', amount: 20000, currency: 'EGP', integrationId: 'demo-integration', state: 'succeeded' };
const send = (label, body, now = 500, signature = sign(body, secret)) =>
  console.log(label.padEnd(22), receive(store, body, signature, { secret, now }).result);
send('forged', base, 500, '0'.repeat(128));
send('success', base);
send('same message again', base);
send('late pending', { ...base, state: 'pending' });
send('second payment', { ...base, transactionId: 't2' });
send('after hold expired', { ...base, transactionId: 't3', orderId: 'order-2' }, 1500);
console.log({ bookings: store.bookings.length, refundsDue: store.cases.length });
