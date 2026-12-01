# DESIGN.md

**Shape.** FastAPI API → Postgres (source of truth *and* queue) → N dispatcher processes →
mock carrier → signed DLRs back to the API. Redis/Valkey holds only one thing: the global
token bucket. A separate process delivers tenant webhooks from an outbox table.

**Data model.**
* `tenants`: `balance` with `CHECK (balance >= 0)`, plus `opening_balance`.
* `messages`: the message row is also the job, with `status`, `attempts`, `next_attempt_at`, and a lease in `locked_until`/`locked_by`. `carrier_id` is `UNIQUE`.
* `message_events`: append-only history of every status change, attempt, retry, refund and webhook.
* `ledger_entries`: `UNIQUE (message_id, kind)`, so there is at most one CHARGE and one REFUND per message.
* `idempotency_keys`: primary key `(tenant_id, key)`.
* `dlr_inbox`: `UNIQUE (carrier_id, status)`.
* `webhook_deliveries`: the outbox for tenant callbacks.

Money is BIGINT micro-USD.

**Where the transactions and locks are, and why.**

| Operation | Transaction / lock | Guarantees |
|---|---|---|
| Send / batch | One tx: idempotency row → `UPDATE tenants SET balance = balance - $total WHERE balance >= $total` → insert messages, CHARGE ledger rows, events | Charge and enqueue together or not at all. The tenant row lock serializes concurrent spenders, so the balance never goes below 0. |
| Idempotency | PK insert `ON CONFLICT DO NOTHING` inside that tx | A concurrent duplicate blocks until the first commits, then replays the stored response. A different body returns 422. A failed request rolls back the key. |
| Claim | `FOR UPDATE SKIP LOCKED` + lease | Workers never claim the same row and never wait on each other. A crash only leaves a lease, which expires. |
| Submit result / DLR | Both take `pg_advisory_xact_lock(hashtext(carrier_id))` | An early DLR cannot fall into the gap between "message not found" and "carrier_id saved". |
| Status change | `UPDATE … WHERE status = ANY(<lower ranks>)` on the locked row | Status only moves forward. A late or repeated event is a no-op. |
| Final state | Same tx writes the event, the refund (FAILED only), the webhook outbox row and `pg_notify` | Nothing is half-done. The UI only hears about committed changes. |

## 1. Carrier accepts, then the worker crashes before saving. Can the customer get the SMS twice?

The row stays `QUEUED` with a lease. When the lease expires (30 s), another worker claims it
and submits again with the **same `message_id`**. Whether the handset gets two SMS depends on
the carrier:

* **Idempotent carrier** (our mock, `CARRIER_IDEMPOTENT=true`): the carrier returns the
  original `carrier_id` and does not send again. Exactly one SMS. The load run shows 102 such
  deduped resubmits after timeouts.
* **Non-idempotent carrier** (plain SMPP, many real operators): yes, the customer can get it
  twice. The first DLR also cannot be matched to the message, because we never stored that
  `carrier_id`, so it stays unapplied in `dlr_inbox`, where we can see it.

The customer is **never charged twice** in either case: the charge is tied to the message
(`UNIQUE (message_id, kind)`), not to attempts.

The same applies to a **timeout**: we retry with the same id, because dropping an OTP is worse
than a rare duplicate. When retries run out after a timeout, the message is marked FAILED and
refunded, but the carrier may still have delivered it. In that case we lose the segment price.
The event history records this as `last: timeout`.

How to reduce the remaining risk:
* Shorter leases with heartbeats.
* Treat "timeout then no answer" as `UNKNOWN` and reconcile it from late DLRs or carrier
  reports, instead of refunding.
* Prefer carriers that accept a client reference.

## 2. At-least-once vs exactly-once

| Part | Guarantee | Enforced by | Proved by |
|---|---|---|---|
| Accept + charge + enqueue | Exactly once per idempotency key | PK on `idempotency_keys` + single tx | `test_idempotency_*` (incl. 10 concurrent duplicates) |
| Charge / refund | Exactly once per message | `UNIQUE (message_id, kind)` + `CHECK (balance >= 0)` | `test_concurrent_sends_never_overdraw…`, load script billing check (0 double charges, balance = opening − ledger) |
| Submit to carrier | **At least once** | Leases + retries, same `message_id` | `test_crashed_worker_lease_expires…`, `test_timeout_is_retried…` |
| DLR processing | Effectively exactly once | `UNIQUE (carrier_id, status)` + forward-only status | `test_duplicate_dlr_has_no_effect`, `test_late_conflicting_dlr…` |
| Tenant webhook | **At least once** | Outbox + retry. Tenants dedupe on `X-Delivery-Id` / `message_id` | Load run: 230/230 delivered despite a 20%-failing sink |

## 3. Fairness, and 50 tenants instead of 2

The claim query uses `LATERAL` to take up to *k* ready messages **per tenant**. It numbers them
per tenant (`row_number()`) and orders by that number first. So every round gives each tenant
with ready work one slot before any tenant gets a second one. Tenant priority (Acme = 10) only
breaks ties inside a round.

A 10,000-message campaign is just one more tenant in the rotation. Each worker claims only 8
messages ahead of the rate limiter, so a new OTP waits roughly one round (≤ ~0.3 s), not
behind 10k rows.

Measured during the load run: **OTP accept→SUBMITTED p50 307 ms, p95 566 ms.** This includes
the 20–300 ms carrier latency. The single 4 s outlier was an OTP whose first attempt hit the
simulated carrier timeout.

With 50 tenants, each tenant gets about 1/50 of the 50/s when all are busy, i.e. ~1 msg/s.
The OTP latency stays about one round long: 50 slots ≈ 1 s at 50/s. That is still "a few
seconds", but it grows with tenant count. The next step would be:
* weighted fair queuing (weight per tenant or per traffic class, e.g. OTP vs marketing);
* a reserved share of the bucket for the transactional class (e.g. 20% kept for OTP);
* per-tenant rate caps, so one tenant cannot use all idle capacity at once.

The per-tenant `LATERAL` scan is one index range scan per tenant. That is fine for hundreds of
tenants. For thousands, I would keep an "active tenants" set and rotate a cursor over it.

## 4. What breaks first at 1,000 msg/s, and what I would change

1. **The carrier contract (50/s).** No gateway design fixes this. We need more carriers or
   binds: a token bucket per carrier, routing by prefix, failover. The bucket key is already
   per carrier (`carrier:default:bucket`).
2. **Postgres write amplification.** Each message is about 1 insert plus ~5 updates plus ~5
   event inserts, so ~10–15k writes/s. I would:
   * batch the result writes (one tx per N results);
   * move `message_events` to a partitioned or append-only table, or ship it to a log store;
   * partition `messages` by day;
   * use a pgbouncer pool.
3. **Polling claims.** At ~1k/s I would move dispatch to Redis Streams or Kafka, one stream
   per tenant class, and keep Postgres for state and money. The money path does not change.
4. **SSE fan-out and dashboard counts.** `count(*) GROUP BY status` gets slow. I would use
   counters maintained per tenant and status, and send aggregated live events (per second)
   instead of one event per message.
5. **Worker HTTP concurrency.** Use more replicas and HTTP/2 or SMPP connection pools. Raise
   `MAX_INFLIGHT`.

## Assumptions and trade-offs

* `ACCEPTED` and `QUEUED` are written in the same transaction, because the row *is* the queue
  entry. Both appear in the history. The API answers `ACCEPTED`.
* A batch is all-or-nothing: validation or balance failure rejects all 1,000 messages. This is
  simpler for clients to reason about than partial success.
* A failed request (402, 422) does not store its idempotency key, so the client can fix the
  problem and retry with the same key.
* A segment split never breaks a surrogate pair or a GSM escape sequence in real carriers. The
  counter ignores this edge case.
* The dashboard is internal. It talks to `/admin/*` through a Next.js server proxy that holds
  `ADMIN_KEY`, so the key never reaches the browser.
