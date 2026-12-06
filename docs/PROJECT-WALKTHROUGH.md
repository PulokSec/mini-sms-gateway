# Project walkthrough: Mini SMS Gateway

A guided tour of the project, in this order:

1. [SMPP in plain words](#1-smpp-in-plain-words): how SMS really moves between a gateway and a carrier
2. [How this project maps to SMPP](#2-how-this-project-maps-to-smpp)
3. [The requirements and my approach to each one](#3-the-requirements-and-my-approach-to-each-one)
4. [Data model (schema)](#4-data-model-schema)
5. [Key code, explained](#5-key-code-explained)
6. [Optimizing message sending](#6-optimizing-message-sending)
7. [Error handling](#7-error-handling)
8. [Billing for the provider's clients](#8-billing-for-the-providers-clients)
9. [What I built, in short](#9-what-i-built-in-short)
10. [Drawbacks](#10-drawbacks)
11. [Improvements](#11-improvements)

For deeper detail see [DESIGN.md](../DESIGN.md) (locks, guarantees, the four design questions)
and the [README](../README.md) (install, API, configuration).

---

## 1. SMPP in plain words

**SMPP** (Short Message Peer-to-Peer, v3.4 is the common version) is the protocol SMS gateways
use to talk to mobile operators. Two roles:

* **ESME** (External Short Message Entity): that's us, the gateway.
* **SMSC** (Short Message Service Centre): the carrier's server that delivers to phones.

It runs over one long-lived TCP connection. Every message on the wire is a **PDU** (protocol
data unit) with a `command_id`, a `command_status` (0 = OK, otherwise an error code) and a
`sequence_number` that pairs each request with its response.

### The flow

```mermaid
sequenceDiagram
    participant G as Gateway (ESME)
    participant C as Carrier (SMSC)
    participant P as Phone

    G->>C: bind_transceiver (system_id, password)
    C-->>G: bind_transceiver_resp (status 0 = OK)

    G->>C: submit_sm (seq=7, to, from, text, data_coding, registered_delivery=1)
    C-->>G: submit_sm_resp (seq=7, status 0, message_id="c-abc123")
    C->>P: SMS over the radio network

    Note over C,P: seconds to hours later
    C->>G: deliver_sm (receipt: id:c-abc123 stat:DELIVRD)
    G-->>C: deliver_sm_resp

    G->>C: enquire_link (keep-alive, every ~30 s)
    C-->>G: enquire_link_resp
    G->>C: unbind
    C-->>G: unbind_resp
```

Step by step:

1. **Bind.** The gateway logs in. `bind_transmitter` = send only, `bind_receiver` = receive
   only, `bind_transceiver` = both on one connection.
2. **Submit.** `submit_sm` carries one SMS. Important fields:
   * `destination_addr`, `source_addr` (the sender ID, e.g. `AcmeBank`);
   * `data_coding`: `0x00` = GSM-7 (160 chars per SMS), `0x08` = UCS-2 (70 chars, needed for
     Bangla, Arabic, emoji);
   * `registered_delivery = 1`: "please send me a delivery receipt".
3. **Submit response.** `submit_sm_resp` says "accepted" and gives the carrier's own
   **`message_id`**. This is the only key the carrier will use later. If we lose it, we can't
   match the receipt.
4. **Delivery receipt (DLR).** Later the carrier sends `deliver_sm` with a receipt text such as
   `id:c-abc123 stat:DELIVRD`. Final states are `DELIVRD`, `UNDELIV`, `EXPIRED`, `REJECTD`, etc.
5. **Keep-alive and close.** `enquire_link` checks the connection is alive; `unbind` closes it.

### Things that make SMPP hard (and that the brief simulates)

| Real-world behaviour | Why it hurts |
|---|---|
| **Throttling** (`ESME_RTHROTTLED`, `0x58`) | The carrier contract allows N submits/second *for the whole account*. Go over and messages are refused. |
| **Temporary errors** (`ESME_RSYSERR`, `0x08`, or no response) | The submit should be retried later. |
| **Permanent errors** (`ESME_RINVDSTADR`, `0x0B`: invalid destination) | Retrying is pointless and costs money. |
| **Timeouts** | The carrier may have accepted the message and the response got lost. Retrying can send it twice; not retrying can lose an OTP. |
| **DLR before submit_sm_resp** | The receipt names a `message_id` the gateway hasn't saved yet. |
| **Duplicate DLRs** | Carriers resend receipts if they didn't see an ack. |
| **Long messages** | Above 160 / 70 characters the text is split into parts. Each part carries a 6-byte UDH header, so a part holds only **153** GSM-7 or **67** UCS-2 characters. The carrier charges **per part (segment)**. |
| **Windowing** | Only a limited number of submits may be waiting for a response at once on one bind. |

---

## 2. How this project maps to SMPP

The brief's mock carrier speaks **HTTP + JSON** instead of binary SMPP, but it copies SMPP's
behaviour one to one. The gateway logic would stay the same if the transport became a real
SMPP bind.

| SMPP | This project | Where |
|---|---|---|
| `bind_*` + system_id/password | none needed over HTTP | — |
| `submit_sm` | `POST /submit {message_id, to, from, text, encoding}` | `carrier/main.py: submit` |
| `submit_sm_resp` with `message_id` | `200 {"carrier_id": "c-..."}` | saved in `messages.carrier_id` |
| `ESME_RTHROTTLED` | `429` | retried |
| `ESME_RSYSERR` / temporary | `503` | retried |
| `ESME_RINVDSTADR` | `400 INVALID_DESTINATION` | **never retried**, charge kept |
| no response | client timeout after 3 s (carrier hangs 5 s) | retried with the same `message_id` |
| `deliver_sm` receipt | `POST /carrier/dlr {carrier_id, status}` signed with HMAC `X-Signature` | `main.py: carrier_dlr` |
| `stat:DELIVRD / UNDELIV / EXPIRED` | `DELIVRD / UNDELIV / EXPIRED` | `core.DLR_TO_STATUS` |
| `data_coding 0x00 / 0x08` | `GSM7 / UCS2` | `encoding.py` |
| account throughput limit | 50 submits/s total | Redis token bucket, `limiter.py` |
| window size | `MAX_INFLIGHT = 64` per worker | `worker.py` |

The mock carrier injects every failure on purpose: 3% `503`, 1% `400`, 1% timeouts, 20–300 ms
latency, 10% duplicate DLRs, 5% DLRs that arrive *before* the submit response, and a hard
50/s limit that returns `429`.

---

## 3. The requirements and my approach to each one

The brief: two tenants share one carrier capped at 50 submits/s. **Acme Bank** sends OTPs
(must be fast), **ShopFast** sends 10,000-message campaigns. Prepaid billing per segment. No
double charges, no lost messages. The rule that shaped every decision:

> A partial solution that is correct is better than a complete one that loses messages or money.

So the build order was **money and state first, speed second, UI last.**

| Requirement | My approach (one line) |
|---|---|
| Multi-tenant API, isolation | `X-API-Key` stored only as SHA-256; every query filters by tenant; another tenant's message returns `404`, not `403`. |
| Send + batch (≤ 1,000) | Validate every item first, then one transaction. A batch is all-or-nothing. |
| Strict validation | E.164 regex, sender rules, text length. Input is never "fixed" for the client. Errors name the `field` and, for batches, the `index`. |
| Idempotency | `(tenant_id, key)` primary key, inserted in the **same transaction** as the charge. Same body replays the stored response; different body returns `422`. |
| GSM-7 / UCS-2 + segments | Pure function: detect charset, count septets or UTF-16 units, 160/153 or 70/67 split. |
| Prepaid billing | Conditional debit `UPDATE … WHERE balance >= total`, ledger row per message, `CHECK (balance >= 0)`. |
| No refunds | The charge taken on accept is final for every outcome, `FAILED` included. |
| Global 50/s | One token bucket in Redis, shared by every worker process. |
| Retries | 429 / 5xx / timeout → jittered exponential backoff, same `message_id`, max 6 attempts. 400 → fail now. |
| Fairness | The claim query takes tenants **in turn**, so an OTP never waits behind 10k campaign rows. |
| Crash safety | Postgres *is* the queue. Workers hold a 30 s lease; if a worker dies the lease expires and another worker picks the message up. |
| Forward-only status | Each status has a rank; an update only applies if the rank goes up. |
| Early / duplicate DLR | DLR inbox table with `UNIQUE (carrier_id, status)` + an advisory lock shared with the submit-result code. |
| DLR security | HMAC-SHA256 of the raw body; wrong or missing signature → `401`, nothing changes. |
| Tenant webhooks | Transactional outbox + separate worker, signed, retried; a slow tenant can't slow dispatch. |
| Dashboard | Next.js console: live list (SSE), detail with full history, balances, send form with live price, analytics, in-app load test. |
| Proof | 35 tests + a load script that sends 10,000 + 230 messages and checks billing to the micro-dollar. |

### Message lifecycle

```mermaid
stateDiagram-v2
    [*] --> ACCEPTED: API validates + charges
    ACCEPTED --> QUEUED: same transaction
    QUEUED --> QUEUED: 429 / 503 / timeout (retry later)
    QUEUED --> SUBMITTED: carrier returns carrier_id
    QUEUED --> FAILED: 400, or retries exhausted
    SUBMITTED --> DELIVERED: DLR DELIVRD
    SUBMITTED --> UNDELIVERED: DLR UNDELIV
    SUBMITTED --> EXPIRED: DLR EXPIRED
    DELIVERED --> [*]
    UNDELIVERED --> [*]
    EXPIRED --> [*]
    FAILED --> [*]
```

### System shape

```mermaid
flowchart LR
    T[Tenant apps] -- X-API-Key --> API[FastAPI API]
    API -- one tx: charge + enqueue --> PG[(Postgres<br/>state + queue + ledger)]
    W1[Worker 1] & W2[Worker 2] -- claim SKIP LOCKED --> PG
    W1 & W2 -- take token --> R[(Redis<br/>token bucket)]
    W1 & W2 -- submit --> C[Mock carrier]
    C -- signed DLR --> API
    PG -- outbox --> WH[Webhook worker] --> T
    PG -- NOTIFY --> API -- SSE --> D[Next.js dashboard]
```

---

## 4. Data model (schema)

All in `backend/migrations/001_schema.sql`. Money is **BIGINT micro-USD** (1 USD = 1,000,000),
so there are no floats and no rounding errors.

| Table | What it holds | The constraint that protects it |
|---|---|---|
| `tenants` | name, hashed API key, `opening_balance`, `balance`, `priority`, `callback_url` | `CHECK (balance >= 0)`: even a buggy query can't overdraw |
| `prices` | price per segment by country prefix (`+880`, `+971`, `+44`) | prefix format check, price > 0 |
| `messages` | the message **and** its queue job: `status`, `attempts`, `next_attempt_at`, lease (`locked_until`, `locked_by`), `carrier_id`, `segments`, `price` | `carrier_id UNIQUE`, status `CHECK`, E.164 `CHECK` |
| `message_events` | append-only history: every status change, attempt, retry, DLR, webhook | append-only by convention |
| `ledger_entries` | one `CHARGE` per message (the `REFUND` kind exists in the schema but is no longer written) | `UNIQUE (message_id, kind)`: a double charge is impossible by construction |
| `idempotency_keys` | stored request hash + response per key | `PRIMARY KEY (tenant_id, key)` |
| `dlr_inbox` | every receipt lands here first; `applied_at` is null until it's matched | `UNIQUE (carrier_id, status)`: a repeated DLR is a no-op |
| `webhook_deliveries` | the outbox of tenant callbacks with attempts / backoff | `UNIQUE (message_id)`: one final callback per message |

The one partial index that makes dispatch fast:

```sql
CREATE INDEX messages_ready_idx ON messages (tenant_id, priority DESC, next_attempt_at)
    WHERE status = 'QUEUED';
```

It only contains messages that still need sending, so it stays small even when `messages` has
millions of finished rows.

**The billing invariant**, checked by the load test:

```
tenants.balance = tenants.opening_balance − SUM(ledger_entries.amount)
```

---

## 5. Key code, explained

### 5.1 Charge and enqueue in one step (`backend/app/core.py: accept_messages`)

```python
row = await conn.fetchrow(
    "UPDATE tenants SET balance = balance - $2 WHERE id = $1 AND balance >= $2 RETURNING balance",
    tenant_id, total)
if row is None:
    raise InsufficientBalance()
# ... then INSERT messages (status QUEUED), INSERT ledger CHARGE rows, INSERT events
```

* The `UPDATE` locks the tenant row, so two concurrent sends from the same tenant take turns.
* `balance >= total` is re-checked on the locked row, so two requests can never both spend the
  last dollar.
* Messages, ledger rows and events are inserted with `unnest(...)` arrays: **one SQL statement
  for a whole 1,000-message batch**, not 1,000 statements.
* Because the message row *is* the queue job, there is no "charged but not queued" gap.

### 5.2 Idempotency (`backend/app/main.py: send`)

```python
inserted = await conn.fetchval(
    """INSERT INTO idempotency_keys (tenant_id, key, request_hash, status_code, response)
       VALUES ($1,$2,$3,0,'{}'::jsonb) ON CONFLICT DO NOTHING RETURNING key""", ...)
if inserted is None:          # key already used
    if prev["request_hash"] != req_hash: -> 422 IDEMPOTENCY_KEY_REUSED
    else:                     -> replay the stored response
```

The primary key acts as the lock: a second request with the same key blocks on this `INSERT`
until the first one commits, then sees its stored answer. If the first request fails (402, 422)
the whole transaction rolls back, key included, so the client can fix it and retry with the
same key. Tested with 10 concurrent duplicates → 1 message, 1 charge.

### 5.3 Encoding and segments (`backend/app/encoding.py`)

```python
if detect_encoding(text) == "GSM7":
    units = sum(2 if c in GSM7_EXTENSION else 1 for c in text)   # € [ ] { } ~ ^ | \ cost 2
    single, multi = 160, 153
else:
    units = len(text.encode("utf-16-le")) // 2                  # emoji = 2 units
    single, multi = 70, 67
segments = 1 if units <= single else math.ceil(units / multi)
```

Examples: `"Your OTP is 123456"` → GSM-7, 1 segment. 161 GSM-7 characters → 2 segments.
A Bangla text of 71 characters → UCS-2, 2 segments. Price = segments × price of the longest
matching country prefix; an unpriced destination is rejected before any money moves.

### 5.4 Fair claim (`backend/app/worker.py: CLAIM_SQL`)

```sql
WITH cand AS (
  SELECT m.id, ..., row_number() OVER (PARTITION BY m.tenant_id ORDER BY ...) AS rn
    FROM tenants t
    CROSS JOIN LATERAL (
      SELECT ... FROM messages
       WHERE tenant_id = t.id AND status = 'QUEUED' AND next_attempt_at <= now()
         AND (locked_until IS NULL OR locked_until < now())
       ORDER BY priority DESC, next_attempt_at
       LIMIT $1 FOR UPDATE SKIP LOCKED) m
), pick AS (SELECT id FROM cand ORDER BY rn, priority DESC, next_attempt_at LIMIT $1)
UPDATE messages SET locked_until = now() + lease, locked_by = me, attempts = attempts + 1 ...
```

* `LATERAL` = "for each tenant, take its first few ready messages" (one index scan each).
* `ORDER BY rn` = round-robin: every tenant's 1st message, then every tenant's 2nd, and so on.
  A 10,000-message campaign gets the same one slot per round as a single OTP.
* `SKIP LOCKED` = two workers never pick the same row and never wait on each other.
* The lease (`locked_until`) means a crashed worker only leaves behind a timestamp that expires.

### 5.5 Global rate limit (`backend/app/limiter.py`)

A token bucket written as a Lua script, so Redis runs it atomically. It uses Redis's own clock
(`TIME`), not each worker's. Set to **48 tokens/s + burst 2**, so any 1-second window sees at
most 50 submits, no matter how many workers run. The load test measured a maximum of 49 in any
second and **zero 429s**.

### 5.6 Forward-only status (`backend/app/core.py: transition`)

```python
RANK = {ACCEPTED: 0, QUEUED: 1, SUBMITTED: 2, DELIVERED: 3, UNDELIVERED: 3, EXPIRED: 3, FAILED: 3}
allowed_from = [s for s, r in RANK.items() if r < RANK[to]]
# UPDATE messages ... WHERE id = $1 AND old.status = ANY(allowed_from)
```

If the update matches nothing, the event was late or repeated and is ignored. The same
transaction writes the history event, the webhook outbox row and a
`pg_notify`, which Postgres only delivers on commit, so the dashboard never shows a status
that was rolled back.

### 5.7 DLR that arrives before the submit response (`core.lock_carrier_id`)

```python
await conn.execute("SELECT pg_advisory_xact_lock(hashtext($1))", carrier_id)
```

Both the DLR handler and the "carrier accepted" handler take this lock on the `carrier_id`.

* DLR first: the message isn't linked yet, so the DLR waits in `dlr_inbox` (`applied_at IS NULL`).
* Submit result next: it saves `carrier_id`, moves to `SUBMITTED`, then applies any waiting DLR.

Without the shared lock, a DLR could check "no message with this carrier_id" just before the
submit result saves it, and be lost.

---

## 6. Optimizing message sending

| Technique | Effect |
|---|---|
| **Bulk inserts with `unnest`** | A 1,000-message batch is 5 SQL statements (debit, messages, ledger, events, notify), not thousands. |
| **Partial index on `QUEUED` only** | The claim query scans a small index, not the whole history. |
| **Small claim batches (8)** | A worker never hoards hundreds of messages ahead of the rate limiter, which is what keeps OTP latency low during a campaign. |
| **Round-robin claim across tenants** | OTP accept → SUBMITTED: **p50 307 ms, p95 566 ms** while a 10k campaign was running. Plain FIFO would have meant ~200 s. |
| **Shared Redis token bucket at 48/s + 2** | Uses ~95% of the carrier contract with **0 429s**: no capacity wasted on refused submits. |
| **Async I/O + up to 64 in-flight submits per worker** | Carrier latency (20–300 ms) overlaps instead of adding up; two workers easily fill 50/s. |
| **`SKIP LOCKED`** | Any number of workers, no lock waiting between them. |
| **Webhooks in a separate process** | A slow or broken tenant endpoint never slows dispatch. |
| **Graceful shutdown** | On SIGTERM a worker hands back claimed-but-unsent messages at once, instead of waiting 30 s for the lease. |

Measured (`docs/load-test-output.txt`): 10,000 ShopFast + 230 Acme OTPs, average **47.5
submits/s** (limit 50), dispatch done in 224 s, every message final in 241 s.

---

## 7. Error handling

### Carrier errors (dispatcher, `worker.py: process`)

| Carrier answer | Classified as | What happens |
|---|---|---|
| `200` + `carrier_id` | accepted | → `SUBMITTED`, carrier_id saved, pending DLRs applied |
| `429`, `500`, `502`, `503`, `504` | retryable | back to the queue with backoff |
| timeout | retryable | same, **with the same `message_id`** (the carrier may already have it) |
| connection error | retryable | same |
| `400` and other 4xx | permanent | → `FAILED` immediately, never retried, charge kept |
| 6th failed attempt | exhausted | → `FAILED`, charge kept, `last_error` says why |

Backoff: `min(30 s, 0.5 s × 2^(attempt−1)) × random(0.5–1.0)`, i.e. about 0.5, 1, 2, 4, 8 s.
The jitter stops thousands of messages that failed in the same second from all retrying in the
same second again.

Every attempt is stored as an `ATTEMPT` event with outcome, HTTP status, latency and worker id,
so the dashboard shows exactly why a message took long or failed.

### Crash and duplicate safety

* **Worker crash mid-send:** the lease expires after 30 s, another worker claims the message.
  Tested in `test_crashed_worker_lease_expires…`.
* **Duplicate DLR:** `UNIQUE (carrier_id, status)` → second insert does nothing.
* **Conflicting late DLR** (e.g. `UNDELIV` after `DELIVRD`): status can't move sideways; it's
  recorded as `DLR_IGNORED` in the history.
* **Bad DLR signature:** `401`, nothing written.

### API errors (client-facing)

All errors have one shape: `{"error": {"code", "message", "field"?, "index"?}}`.

| Code | HTTP | When |
|---|---|---|
| `UNAUTHORIZED` | 401 | missing / wrong `X-API-Key` |
| `INVALID_PHONE_NUMBER`, `INVALID_SENDER`, `INVALID_TEXT`, `TEXT_TOO_LONG`, `UNSUPPORTED_DESTINATION` | 422 | validation (batch errors include `index`) |
| `IDEMPOTENCY_KEY_REUSED` | 422 | same key, different body |
| `INSUFFICIENT_BALANCE` | 402 | includes `required` amount |
| `INVALID_JSON` | 400 | body is not JSON |
| not found | 404 | unknown id **or another tenant's** message |

### Tenant webhook errors

Up to 8 attempts, backoff `min(300 s, 2^n) × jitter`, 3 s timeout, then marked dead. Each
delivery carries `X-Delivery-Id` and an HMAC `X-Signature`, so tenants can dedupe and verify.
In the load test 230/230 callbacks arrived even though the test endpoint failed 20% of the time.

---

## 8. Billing for the provider's clients

**Model:** prepaid, per segment, priced by destination country.

| Country | Prefix | Price per segment |
|---|---|---|
| Bangladesh | `+880` | 3,500 micro-USD ($0.0035) |
| United Arab Emirates | `+971` | 25,000 ($0.025) |
| United Kingdom | `+44` | 40,000 ($0.04) |

**When money moves:**

1. **On accept:** `price = segments × price_per_segment` is charged in the same transaction that
   queues the message. Not enough balance → `402`, nothing queued, nothing charged.
2. **No refunds, for any outcome.** `DELIVERED`, `UNDELIVERED`, `EXPIRED` and `FAILED` all keep
   the charge. A message the carrier rejected (400) or that ran out of retries still costs the
   client the price taken on accept.

**Why it can't go wrong:**

| Risk | Prevented by |
|---|---|
| Two parallel sends overspend | conditional `UPDATE … WHERE balance >= total` on the locked row |
| Balance goes negative through a bug | `CHECK (balance >= 0)` in the database |
| Client retries the HTTP call | idempotency key in the same transaction |
| Worker retries the carrier submit | the charge is tied to the message, not to attempts |
| Money returned by mistake | no refund path in the code; the ledger only gets `CHARGE` rows |
| Rounding errors | integer micro-USD everywhere |
| "Where did my money go?" | every change is a ledger row; `GET /v1/ledger` and `GET /v1/balance` |

**Load-test proof:** 10,230 charges, **0 double charges**, and for both tenants
`balance == opening − ledger_sum`: **PASS**. (That run predates the no-refund rule and still
shows 102 refunds for the 102 `FAILED` messages; with the current code that number is 0.)

---

## 9. What I built, in short

* **Mock carrier** (`carrier/`): a deliberately unreliable operator with every SMPP-style
  failure, signed DLRs (late, early, duplicate), a 50/s limit and a `/stats` endpoint to prove
  the limit held. Also a flaky tenant-webhook endpoint for testing callbacks.
* **Gateway API** (`backend/app/main.py`): send, batch, list, detail with history, balance,
  ledger, webhook setup, DLR intake, and an admin API for the dashboard with live SSE.
* **Core logic** (`core.py`): charging, the status machine, DLR matching, outbox.
* **Dispatcher** (`worker.py`, runs ×2): fair claim, global rate limit, retries, leases.
* **Webhook worker** (`webhooks.py`): signed, retried tenant callbacks.
* **Database** (`migrations/001_schema.sql`): 8 tables whose constraints enforce the money
  and status rules, plus a migration runner and seed.
* **Dashboard** (`dashboard/`, Next.js + TypeScript): landing page; console with live message
  list and filters, message detail and timeline, tenant balances, send form with live
  segment/price estimate, status analytics, and a load test you can start from the browser.
  The admin key stays on the server (Next.js proxy).
* **Tests:** 35 pytest tests covering idempotency (incl. concurrent duplicates), no overdraft
  under concurrency, batch all-or-nothing, validation, tenant isolation, retries, no retry on
  400, max attempts with the charge kept, timeout retry, crash recovery, fairness, early/duplicate/
  conflicting DLRs, DLR signatures, encoding and pricing.
* **Load script** (`scripts/load_test.py`) and its real output, plus `DESIGN.md`, `README.md`,
  a plan and a build log.
* **One command:** `docker compose up` runs Postgres, Redis, migrations + seed, API, 2 workers,
  webhook worker, carrier and dashboard.

---

## 10. Drawbacks

Honest limits of the current design:

1. **Duplicate SMS are possible.** Submits are at-least-once. If the carrier accepts and the
   worker crashes (or times out) before saving the answer, the retry sends again. Safe only if
   the carrier dedupes on `message_id`, as the mock does. The client is still never charged
   twice.
2. **Clients pay for messages that were never sent.** With no refunds, a message the carrier
   rejected (400) or that ran out of retries is still charged, although the carrier never billed
   the provider for it. Tenants may dispute these charges.
3. **One carrier, one ceiling.** No routing or failover; 50 msg/s is the hard maximum.
4. **Postgres as the queue** costs ~10–15 writes per message and polls for work. Fine for tens
   to a few hundred msg/s, not for thousands.
5. **Plain round-robin fairness.** No weights, no reserved OTP share. With 50 busy tenants an OTP
   waits about 1 s per round.
6. **30 s crash recovery.** No lease heartbeats.
7. **No reconciliation job** for unmatched DLRs or timed-out messages.
8. **Single-admin console**, no user accounts or audit log; tenants, keys and prices come from
   seed data with no management API.
9. **Reads don't scale forever:** offset pagination and `count(*) GROUP BY status`.
10. **Segment-split edge case:** splitting doesn't avoid breaking an emoji surrogate pair or a
    GSM escape across two parts.
11. **No metrics, CI or production hosting config** yet.

---

## 11. Improvements

In the order I would do them:

1. **Multiple carriers:** a token bucket per carrier (the Redis key is already per carrier),
   routing by prefix and cost, health checks and failover.
2. **Real SMPP transport:** a bind pool with `enquire_link`, window size, and `submit_sm`/
   `deliver_sm` mapped to the current submit/DLR code paths.
3. **Smarter fairness:** weighted fair queuing, a reserved share of the bucket for OTP traffic,
   per-tenant rate caps.
4. **Safer timeouts:** an `UNKNOWN` state after a timeout, reconciled from late DLRs or carrier
   reports, so tenants can see what really happened; lease heartbeats for ~5 s recovery.
5. **Higher throughput:** dispatch through Redis Streams or Kafka while Postgres keeps state and
   money; batched result writes; partition `messages` and `message_events` by day; pgbouncer.
6. **Cheaper reads:** keyset pagination, per-tenant status counters, aggregated live events.
7. **Observability:** Prometheus metrics (queue depth, submit rate, retries, DLR lag),
   OpenTelemetry traces, alerts.
8. **Tenant self-service:** tenant and key management, top-ups, price management, console login
   with roles and an audit log.
9. **Product features:** scheduled sends, templates, opt-out/STOP lists, sender-ID registration,
   inbound SMS.
10. **CI/CD and hosting:** GitHub Actions for tests and images, a hosted demo.
