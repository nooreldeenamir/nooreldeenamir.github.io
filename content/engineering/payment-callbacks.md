# A payment callback is a claim, not a fact

By Nooreldeen Abdelkarim · Published 21 December 2026

When a payment provider calls your server and says "transaction 123 succeeded", it's tempting to treat that as the end of the story: mark the order paid, issue the ticket, send the email.

I learned to treat it differently while building a booking platform where students pay for places in limited-seat sessions. **A callback is a claim that has to earn the right to change your data.** It can be forged, repeated, late, out of order, for the wrong amount, or for a seat that no longer exists. A payment integration should expect all of these.

This note walks through the checks and what each one prevents. The platform uses Paymob in **test mode**. It has not handled real customers' money, so what follows is backed by code and PostgreSQL integration tests, not by production traffic.

## Check who sent it

Paymob signs transaction callbacks with HMAC-SHA512 over a fixed list of fields in a fixed order. The server recomputes the signature and compares it in constant time:

```js
const expected = createHmac('sha512', secret).update(message).digest()
const ok = expected.length === actual.length && timingSafeEqual(expected, actual)
```

The subtle part is what the signature does not cover. The refunded amount, for example, is outside Paymob's signed fields. So is the flag that says whether a transaction is live. A valid signature vouches for the signed fields and says nothing about the rest of the body.

So unsigned refund amounts are confirmed with a separate request to the provider before anything is posted. The live flag is only ever used to refuse a payment, never to accept one.

## Record it before acting on it

A verified callback is stored before any booking logic runs. Each event gets a digest of its meaningful fields, such as transaction, state, amount and currency, with a unique constraint on that digest. That gives three things:

- **Duplicates collapse.** The same message arriving twice hits the unique constraint, and the second copy returns the first result.
- **Failures are recoverable.** If processing fails halfway, the event is still saved as unprocessed and gets retried.
- **There is a record** of what the provider said and when.

"Check whether it was processed, then process it" is not enough on its own, because two copies can pass the check at the same moment. The unique index and a row lock on the event close that gap.

## Match it with identifiers you can trust

Which booking attempt does this payment belong to? Only the provider's order ID, which is signed, or a match we made ourselves by asking the provider, can link a payment to an attempt. An unsigned reference in the body could point the money at someone else's booking.

A callback can also arrive before our own server has finished saving the order ID. So an unmatched event waits. If an hour passes and it's still a successful payment with no match, it becomes a case for a person to resolve.

## Check it's the payment you asked for

A verified, matched success still has to agree with the original request:

| Check | What it prevents |
|---|---|
| Amount equals the attempt's amount | Paying less for a seat |
| Currency is EGP | Treating 200 of one currency as 200 of another |
| Test and simulated payments stay separate | A simulated payment confirming a test booking |
| Not flagged live while in test mode | A configuration mistake |
| Known integration and order | A payment from a different checkout |

Any mismatch opens a case marked "refund required". The booking is not made.

## Only move state forward

Callbacks can arrive out of order, so a "pending" update may land after the success for the same transaction. Each state has a rank: pending, then failed, then succeeded. An update can only move a transaction up, so a late "pending" never undoes a success.

## Check the seat still exists

Between the student pressing Pay and the callback arriving, things change. The seat hold may have expired. The centre may have cancelled the session or changed it. The student may already have a booking from another successful payment.

Everything is therefore checked again inside one database transaction, with locks taken in a fixed order: centre, session, hold, payment attempt, event. The fixed order matters because two transactions that take the same locks in opposite orders can deadlock.

If the seat can't be issued, the payment is still recorded and a case says a refund is due. The system never oversells to make the money fit.

## Give every payment an outcome

The rule that ties this together is that every verified successful payment ends up somewhere explicit: a booking, or a case that someone has to resolve. "Logged a warning and returned 200" is not one of the options.

## What the tests cover

The platform's integration tests run against a real PostgreSQL database with a mock payment provider. They cover forged, duplicate and reordered callbacks, a callback that arrives before the order is saved, wrong amounts and integrations, success after a hold expired or the session was cancelled, and a processing failure followed by a retry.

That code is private, so I wrote a small standalone version for this post. It shows the order of the checks in about 70 lines and runs without a database or an account:

```sh
npm test
npm run demo:payments
```

The example runs in memory in one process. It does not demonstrate the unique index, the row locks or the behaviour under concurrent requests, which are the parts you need a real database for.

## The takeaway

A webhook handler is the front door, where claims get checked, recorded and passed on. The mistakes I'd look for first come from trusting the callback too early: before checking its signature, before storing it, or before checking that the thing it paid for still exists.

*Preparation note: AI assisted drafting, code and test execution. The example uses made-up data and a made-up signed field list; it is not Paymob's format or the platform's source code.*
