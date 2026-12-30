# SMS Gateway take-home: build from the brief

**Claude** · Exported conversation · Project: `sms-gateway`

> Written afterwards from the repository's commit history. The code excerpts are copied from the files in this repo.

---

### Pulok

Here's the take-home brief: build a small SMS gateway. Two tenants (Acme Bank sends OTPs,
ShopFast sends 10k campaigns) share one carrier limited to 50 submits/s. Prepaid billing per
segment, no double sends caused by retries, no double charges. Part 1 is a mock carrier with
429/503/400/timeouts, signed DLRs that can come late, early or twice. Part 2 is the gateway:
send + batch API, idempotency, GSM-7/UCS-2 segments, prepaid ledger, dispatch with retries and
fairness, DLR state machine, tenant webhooks, a React/Next.js dashboard, a load script, 7+
tests, and DESIGN.md. Must run with `docker compose up`. Read it carefully before we write
anything.

### Claude

I read it twice. Here is what it really asks for, compared with the evaluation weights.

| Area | Weight | What decides the score |
|---|---|---|
| Correctness under failure | 25% | idempotency keys, retry 429/503/timeout but never 400, early and duplicate DLRs, forward-only status |
| Data model and billing | 20% | a ledger whose sum always explains the balance, no overdraft under concurrency, constraints instead of hope |
| Throughput and fairness | 15% | a *global* 50/s across all workers, OTP latency of a few seconds during a 10k campaign |
| API, validation, isolation | 10% | strict E.164, clear errors, 404 for another tenant's message |
| Dashboard | 10% | list + filters, detail + history, live updates, balances, send form with live price |
| Tests | 10% | 7 named cases |
| Design note / README | 10% | honest answers, including the risk that is left |

One sentence in the brief drives everything else:

> *A partial solution that is correct is better than a complete solution that loses messages or money.*

So the build order is **money and state first, speed second, UI last**. Correctness and billing
together are 45% of the score, and they are also the hardest things to add later.

The hard parts I can see before writing any code:

1. **Charge + enqueue atomicity.** If the charge and the queue live in different systems, a
   crash between them either loses a paid message or sends an unpaid one.
2. **Concurrent spend.** Forty parallel requests must not overdraw a balance that covers ten.
3. **The timeout.** The carrier may have accepted the message before it timed out. A retry can
   cause a duplicate SMS; not retrying can lose an OTP. Neither choice is free, and DESIGN.md
   must say so.
4. **DLR before submit response.** The DLR names a `carrier_id` that we have not saved yet.
5. **Global rate limit.** "50/s in total, across all workers" means a shared limiter, not a
   per-process sleep.
6. **Fairness.** A FIFO queue puts an OTP behind 10,000 marketing messages: 10,000 / 50 = 200 s.

---

### Pulok

OK. Make a plan. I have about 8–10 hours of focused time over 5 days. Python + FastAPI is fine
for me, and Next.js for the frontend. Commit step by step.

### Claude

Plan (it is also saved as [docs/PLAN.md](PLAN.md)):

### Stack decisions

| Decision | Choice | Why |
|---|---|---|
| Language | Python 3.12, FastAPI, asyncio | quickest to get right in 10 h; carrier calls are I/O-bound |
| DB access | `asyncpg` + raw SQL | transactions, row locks, advisory locks and `SKIP LOCKED` stay visible and easy to explain |
| Queue | **PostgreSQL** (the `messages` row *is* the job) | enqueue happens in the same transaction as the charge, so "charged but not queued" cannot happen |
| Rate limit | **Redis/Valkey** token bucket in Lua | one atomic bucket shared by any number of workers |
| Live UI | Postgres `NOTIFY` → API → SSE | NOTIFY is delivered only on commit, so the UI never shows a status that rolled back |
| Webhooks | outbox table + separate process | a slow tenant endpoint cannot block dispatch |
| Money | BIGINT micro-USD (1 USD = 1,000,000) | no floats |
| Migrations | numbered SQL files + a tiny runner | no ORM magic to explain |
| Frontend | Next.js + TypeScript + TanStack Query | no UI kit; the brief says no polish |

### Work plan (one commit per step)

| Step | Time | Output | Commit prefix |
|---|---|---|---|
| 0 | 0.5 h | plan, repo skeleton | `docs:` |
| 1 | 1 h | mock carrier | `feat(carrier)` |
| 2 | 1 h | schema, constraints, seed, migration runner | `feat(db)` |
| 3 | 0.5 h | encoding / segments / price | `feat(encoding)` |
| 4 | 1.5 h | send API, batch, idempotency, billing, isolation, DLR | `feat(api)` |
| 5 | 1.5 h | dispatcher: fair claim, token bucket, retries, leases | `feat(worker)` |
| 6 | 1 h | tenant webhooks (outbox) | `feat(webhooks)` |
| 7 | 1.5 h | dashboard | `feat(dashboard)` |
| 8 | 0.5 h | tests | `test:` |
| 9 | 0.5 h | load script + real run | `feat(load)` |
| 10 | — | docker compose | `build:` |
| 11 | 0.5 h | README, DESIGN.md | `docs:` |

**Cut line** if time runs out, in this order: bonus items → dashboard polish → webhook HMAC.
**Never cut:** ledger, idempotency, DLR rules, the global rate limit, tests.

---

### Pulok

Before code, show me the architecture and the main flows so I can explain them in the review.

### Claude


### Services

```
                 ┌──────────────┐  X-API-Key   ┌─────────────────────────────┐
  tenants ──────►│  api :8000   │─────────────►│ PostgreSQL 16               │
                 │  FastAPI     │◄── NOTIFY ───│ tenants, prices, messages   │
  dashboard ────►│  /v1 /admin  │              │ (= queue), message_events,  │
  :3000 (proxy)  │  /carrier/dlr│              │ ledger_entries, idempotency,│
                 │  SSE stream  │              │ dlr_inbox, webhook outbox   │
                 └──────▲───────┘              └──────▲───────────▲──────────┘
                        │ signed DLR                  │ claim     │ claim
                 ┌──────┴───────┐   POST /submit ┌────┴─────┐ ┌───┴──────┐
                 │ mock carrier │◄───────────────│ worker×2 │ │ webhooks │──► tenant callback
                 │ :9000        │                └────┬─────┘ └──────────┘
                 └──────────────┘                     │ token (Lua)
                                                ┌─────┴──────┐
                                                │ Valkey     │  one global bucket, 48/s + burst 2
                                                └────────────┘
```

### Status machine

```
ACCEPTED ─► QUEUED ─► SUBMITTED ─► DELIVERED | UNDELIVERED | EXPIRED
                 └──► FAILED  (permanent 4xx, or no more retries → refund)
```

Each status has a rank (`ACCEPTED 0, QUEUED 1, SUBMITTED 2, finals 3`). An update applies only
if the current status has a *lower* rank, so nothing ever moves back, and two final states can
never replace each other. `FAILED` is allowed only from `ACCEPTED/QUEUED`: once the carrier has
accepted a message, it can never become FAILED (and so is never refunded).

### Workflow A: send (API)

```mermaid
sequenceDiagram
  participant C as Tenant
  participant A as API
  participant P as Postgres
  C->>A: POST /v1/messages (X-API-Key, Idempotency-Key?)
  A->>A: validate ALL items (E.164, sender, text, price exists)
  A->>P: BEGIN
  A->>P: INSERT idempotency_keys ON CONFLICT DO NOTHING
  alt key exists, same body hash
    A-->>C: replay stored response (Idempotent-Replayed: true)
  else key exists, different body
    A-->>C: 422 IDEMPOTENCY_KEY_REUSED
  end
  A->>P: UPDATE tenants SET balance=balance-total WHERE balance>=total
  alt no row
    A->>P: ROLLBACK (idempotency row too)
    A-->>C: 402 INSUFFICIENT_BALANCE
  end
  A->>P: INSERT messages (status QUEUED), ledger CHARGE, events ACCEPTED+QUEUED, pg_notify
  A->>P: store response in idempotency row; COMMIT
  A-->>C: 202 {id, status: ACCEPTED, encoding, segments, price}
```

### Workflow B: dispatch (worker)

```mermaid
sequenceDiagram
  participant W as Worker
  participant P as Postgres
  participant R as Valkey
  participant K as Carrier
  loop
    W->>P: fair claim: per tenant LATERAL ... FOR UPDATE SKIP LOCKED, round-robin, set lease 30s, attempts+1
    W->>R: token bucket (Lua): wait until a token is free
    W->>K: POST /submit {message_id = our id}
    alt 200
      W->>P: BEGIN; advisory lock(carrier_id); SUBMITTED; apply DLRs waiting in the inbox; COMMIT
    else 400 / other 4xx
      W->>P: FAILED (from QUEUED only) + REFUND + webhook outbox
    else 429 / 5xx / timeout / network
      W->>P: next_attempt_at = now + backoff, release lease (or FAILED + REFUND at MAX_ATTEMPTS)
    end
  end
```

### Workflow C: DLR

```mermaid
sequenceDiagram
  participant K as Carrier
  participant A as API
  participant P as Postgres
  K->>A: POST /carrier/dlr + X-Signature
  A->>A: HMAC-SHA256 over the RAW body; bad or missing → 401, no DB access
  A->>P: BEGIN; pg_advisory_xact_lock(hashtext(carrier_id))
  A->>P: INSERT dlr_inbox ON CONFLICT (carrier_id,status) DO NOTHING
  alt conflict
    A-->>K: 200 {duplicate: true}  (no effect)
  else new
    A->>P: message with this carrier_id exists? → forward-only transition; else wait in inbox
    A->>P: COMMIT
  end
```

### Workflow D: webhook

The final-status transaction inserts a `webhook_deliveries` row (outbox). A separate process
claims rows with `SKIP LOCKED`, posts each one as its own task with a 3 s timeout, signs it
with HMAC, and retries with backoff (8 attempts). Every try is written to the message history.

---

### Pulok

Start with the mock carrier. Keep it simple but it must follow the contract exactly, and every
number must come from an env var.

### Claude

`carrier/main.py` is one FastAPI file. How each rule in the contract is built:

| Contract | Implementation | Env var (default) |
|---|---|---|
| 20–300 ms latency | `asyncio.sleep(uniform(min,max))` | `CARRIER_LATENCY_MIN_MS` 20, `..._MAX_MS` 300 |
| >50/s total → 429 | sliding 1-second window of accepted submits | `CARRIER_RATE_LIMIT` 50 |
| ~3% 503 | one random draw per submit | `CARRIER_P_503` 0.03 |
| ~1% 400 `INVALID_DESTINATION` | same draw | `CARRIER_P_400` 0.01 |
| ~1% timeout, still delivered | store `carrier_id`, schedule the DLR, sleep 5 s, return 504 | `CARRIER_P_TIMEOUT` 0.01, `CARRIER_TIMEOUT_SECONDS` 5 |
| DLR after 0.5–10 s, 90/7/3 | background task, `pick_status()` | `CARRIER_DLR_MIN_S`, `CARRIER_DLR_MAX_S` |
| ~10% DLR twice | post again 50 ms–1 s later | `CARRIER_P_DLR_DUPLICATE` 0.10 |
| ~5% DLR before submit response | `await` the DLR *before* returning | `CARRIER_P_DLR_EARLY` 0.05 |
| `X-Signature` | `hmac.new(DLR_SECRET, raw_body, sha256).hexdigest()` | `DLR_SECRET` |

The timeout branch is the important one, because the carrier accepts the message and then
does not answer:

```python
carrier_id = f"c-{uuid.uuid4().hex[:16]}"
seen[msg_id] = carrier_id
stats["accepted"] += 1

if r < P_503 + P_400 + P_TIMEOUT:
    # Accepted and delivered, but the response never arrives in time.
    stats["timeouts"] += 1
    spawn(deliver_later(carrier_id, random.uniform(DLR_MIN_S, DLR_MAX_S)))
    await asyncio.sleep(TIMEOUT_S)
    return JSONResponse({"error": "GATEWAY_TIMEOUT"}, status_code=504)
```

Three extras, each with a reason:
* `CARRIER_IDEMPOTENT` (default `true`): a repeated `message_id` returns the first
  `carrier_id` and sends nothing new. Set it to `false` to see the duplicate-SMS risk that
  DESIGN.md §1 describes.
* `GET /stats` and `POST /stats/reset`: counters, including `max_per_second`. The load script
  uses them to *prove* the limit held, instead of just claiming it.
* `POST /tenant-webhook`: a flaky tenant endpoint (20% fail, some of them slow for 6 s) to
  exercise webhook retries.

Check: run it, `curl` `/submit` in a loop above 50/s, and see 429s and `max_per_second` = 50.

Commit: `feat(carrier): mock carrier with 429/503/400/timeout, signed DLRs, early and duplicate DLRs`

---

### Pulok

Now the data model. Show me where the constraints protect us.

### Claude

`backend/migrations/001_schema.sql`. My rule: every invariant that matters is a *constraint*,
so even a bug in the application code cannot break it.

| Table | Key constraint | The bug it makes impossible |
|---|---|---|
| `tenants` | `CHECK (balance >= 0)` | overdraft, even from a buggy UPDATE |
| `tenants` | `api_key_hash UNIQUE` (sha256) | raw keys are never stored |
| `prices` | `prefix ~ '^\+[0-9]{1,4}$'`, `price_per_segment > 0` | free or malformed prices |
| `messages` | `to_number ~ '^\+[1-9][0-9]{7,14}$'`, status `CHECK IN (...)`, `carrier_id UNIQUE` | non-E.164 rows, unknown states, one carrier id on two messages |
| `ledger_entries` | `UNIQUE (message_id, kind)` + sign check | **double charge or double refund** |
| `idempotency_keys` | `PRIMARY KEY (tenant_id, key)` | two messages for one key; keys leaking across tenants |
| `dlr_inbox` | `UNIQUE (carrier_id, status)` | a duplicate DLR having any effect |
| `webhook_deliveries` | `UNIQUE (message_id)` | two final callbacks for one message |

The ledger invariant, written down in the schema:

```sql
-- Ledger: amount > 0 is a charge, amount < 0 is a refund.
-- Invariant: tenants.balance = tenants.opening_balance - SUM(ledger_entries.amount)
CONSTRAINT sign_matches_kind CHECK ((kind = 'CHARGE' AND amount >= 0) OR (kind = 'REFUND' AND amount <= 0)),
-- At most one charge and one refund per message: a double charge is impossible by construction.
CONSTRAINT one_entry_per_kind UNIQUE (message_id, kind)
```

The `messages` row is also the job. It has `attempts`, `next_attempt_at`, and a lease
(`locked_until`, `locked_by`). A partial index serves the claim query:

```sql
CREATE INDEX messages_ready_idx ON messages (tenant_id, priority DESC, next_attempt_at)
    WHERE status = 'QUEUED';
```

`app/migrate.py`:
* keeps a `schema_migrations` table;
* takes `pg_advisory_lock(42)`, so two containers starting together cannot migrate twice;
* runs an idempotent seed (`ON CONFLICT DO UPDATE`).

Seed data:
* **acme**: Acme Bank, key `acme-test-key`, $100, priority 10, callback set to the mock's sink;
* **shopfast**: ShopFast, key `shopfast-test-key`, $200;
* **prices**: `+880` $0.0035, `+971` $0.025, `+44` $0.04 per segment.

Check: `python -m app.migrate` twice; the second run applies nothing and the seed is unchanged.

Commit: `feat(db): schema with balance CHECK, ledger uniqueness, DLR inbox, outbox; migration runner + seed`

---

### Pulok

Encoding next. Don't forget the extension characters and emoji.

### Claude

`app/encoding.py` holds pure functions with no I/O, so they can be tested without a database.

* GSM-7 only if **every** character is in the basic set or the extension table.
* Extension characters `^ { } \ [ ~ ] | €` (and form feed) are sent as ESC + char, so they
  count as **2 septets**.
* UCS-2 is counted in **UTF-16 code units**, so an emoji (a surrogate pair) counts as 2.
* One segment holds 160 / 70 units; once a message is split, each segment holds 153 / 67.

```python
def analyze(text: str) -> Encoded:
    if detect_encoding(text) == "GSM7":
        units = sum(2 if c in GSM7_EXTENSION else 1 for c in text)
        single, multi = 160, 153
        enc = "GSM7"
    else:
        # UTF-16 code units: an emoji outside the BMP is a surrogate pair = 2 units.
        units = len(text.encode("utf-16-le")) // 2
        single, multi = 70, 67
        enc = "UCS2"
    segments = 1 if units <= single else math.ceil(units / multi)
```

Edge cases I pinned down as test rows: `"€"*80` is 160 septets, so still 1 segment, but
`"€"*81` is 2 segments; `"Hello — world"` turns UCS-2 because of a single em dash; Bangla
`"আপনার কোড ১২৩৪"` is 14 units, 1 segment.

Pricing is `segments × price_per_segment`, with the **longest prefix** matched first
(`find_price` in `validation.py` tries 5 → 2 characters), so a future `+1` vs `+1242` overlap
picks the right country.

Commit: `feat(encoding): GSM-7/UCS-2 detection, extension chars, segment count`

---

### Pulok

This is the core. Send, batch, idempotency, prepaid billing, tenant isolation, and the DLR
endpoint. Walk me through the transaction.

### Claude


### Validation (`app/validation.py`): never guess

* `to` must match `^\+[1-9][0-9]{7,14}$` exactly. No stripping spaces, no adding `+`.
  `8801711000001` → 422 `INVALID_PHONE_NUMBER` with `field: "to"`.
* `from`: alphanumeric 1–11 characters (with at least one letter), or numeric up to 15 digits.
* `text`: non-empty, at most 1,600 characters. `client_ref`: at most 64 characters.
* No price for the destination → 422 `UNSUPPORTED_DESTINATION`.
* In a batch, every error carries its `index`. The **whole** batch is validated before any money moves.

### The send transaction (`send()` in `app/main.py` + `core.accept_messages`)

```python
async with conn.transaction():
    if idem_key:
        # The PK (tenant_id, key) is the lock: a concurrent request with the same key
        # blocks on this INSERT until the first commits, then sees its stored answer.
        inserted = await conn.fetchval(
            """INSERT INTO idempotency_keys (tenant_id, key, request_hash, status_code, response)
               VALUES ($1,$2,$3,0,'{}'::jsonb) ON CONFLICT DO NOTHING RETURNING key""", ...)
        if inserted is None:
            prev = ...
            if prev["request_hash"] != req_hash:
                raise ApiError(422, "IDEMPOTENCY_KEY_REUSED", ...)
            return JSONResponse(prev["response"], status_code=prev["status_code"],
                                headers={"Idempotent-Replayed": "true"})
    ids = await core.accept_messages(conn, tenant["id"], tenant["priority"], items)
    ...store the response in the idempotency row...
```

And the debit inside `accept_messages`:

```python
# Conditional debit: the row lock taken by UPDATE serializes concurrent sends of the
# same tenant, and `balance >= total` is re-checked on the locked row, so two
# requests can never both spend the last dollar. CHECK (balance >= 0) backs it up.
row = await conn.fetchrow(
    "UPDATE tenants SET balance = balance - $2 WHERE id = $1 AND balance >= $2 RETURNING balance",
    tenant_id, total)
if row is None:
    raise InsufficientBalance()
```

The bulk inserts then follow in the same transaction, using `unnest`, which handles 1,000
messages in one statement:
* `messages` (status `QUEUED`),
* `ledger_entries` (`CHARGE`),
* `message_events` (`ACCEPTED` then `QUEUED`),
* `pg_notify`.

Why this is safe:
* **Charge + enqueue are one transaction.** There is no window in which money is taken but no job exists.
* **The request hash covers path + raw body.** The same key on `/v1/messages` and `/v1/messages/batch` cannot collide.
* **A 402 or 422 rolls back the idempotency row too**, so the client can top up and retry with the same key.
* **Concurrent duplicates** block on the primary key and then replay the response; they do not create a second message.

### Tenant isolation

`tenant_from_key` hashes the key and loads the tenant. Every `/v1` read puts the tenant in the
`WHERE` clause:

```python
m = await pool.fetchrow("SELECT * FROM messages WHERE id = $1 AND ($2::text IS NULL OR tenant_id = $2)",
                        mid, tenant_id)
if m is None:
    raise ApiError(404, "NOT_FOUND", "message not found")
```

Another tenant's message is simply "not found" (404, not 403), so the API does not even confirm
that the id exists. `/v1/balance` returns `balance`, `opening_balance`, `ledger_sum` and
`consistent`, so the invariant can be checked from outside at any moment.

### DLR endpoint

```python
raw = await request.body()  # sign the RAW bytes, never a re-serialized dict
expected = hmac.new(config.DLR_SECRET.encode(), raw, hashlib.sha256).hexdigest()
if not x_signature or not hmac.compare_digest(x_signature.lower(), expected):
    raise ApiError(401, "INVALID_SIGNATURE", "missing or wrong X-Signature")
...
async with pool.acquire() as conn, conn.transaction():
    await core.lock_carrier_id(conn, carrier_id)            # pg_advisory_xact_lock(hashtext(id))
    new = await conn.fetchval("""INSERT INTO dlr_inbox ... ON CONFLICT (carrier_id, status) DO NOTHING RETURNING id""", ...)
    if new is None:
        return {"ok": True, "duplicate": True}  # a repeated DLR has no effect
    await core.apply_pending_dlrs(conn, carrier_id)
```

* The signature is checked **before** any database access. A bad signature changes nothing,
  not even an inbox row.
* **Early DLR.** If no message has this `carrier_id` yet, the DLR waits in `dlr_inbox` with
  `applied_at = NULL`. The submit-result handler takes **the same advisory lock** and then
  applies any waiting DLRs. This closes the race between "message not found" and
  "carrier_id saved".
* **Forward-only status.** `core.transition` does
  `UPDATE ... WHERE old.status = ANY(<lower ranks>)` on a `FOR UPDATE`-locked row. A second,
  conflicting DLR (`DELIVRD`, then `UNDELIV`) is recorded as a `DLR_IGNORED` event and changes
  nothing.

### Smoke check
* Replay with the same key → identical body plus `Idempotent-Replayed: true`.
* Same key, different body → 422.
* No `+` → 422 `INVALID_PHONE_NUMBER`.
* `GET /v1/messages/<acme id>` with ShopFast's key → 404.

Commit: `feat(api): send/batch API, idempotency keys, atomic prepaid billing, tenant isolation, DLR inbox, SSE`

---

### Pulok

Workers now. 50/s across all of them, retries with backoff, no retry on 400, no lost messages
on a crash, and the OTP must not wait behind the campaign.

### Claude

`app/worker.py` + `app/limiter.py`. Four mechanisms, each answering one requirement.

### 1. Fair claim (fairness)

```sql
WITH cand AS (
    SELECT m.id, m.priority, m.next_attempt_at,
           row_number() OVER (PARTITION BY m.tenant_id ORDER BY m.priority DESC, m.next_attempt_at) AS rn
      FROM tenants t
      CROSS JOIN LATERAL (
            SELECT id, tenant_id, priority, next_attempt_at
              FROM messages
             WHERE tenant_id = t.id AND status = 'QUEUED' AND next_attempt_at <= now()
               AND (locked_until IS NULL OR locked_until < now())
             ORDER BY priority DESC, next_attempt_at
             LIMIT $1
               FOR UPDATE SKIP LOCKED) m
), pick AS (
    SELECT id FROM cand ORDER BY rn, priority DESC, next_attempt_at LIMIT $1
)
UPDATE messages m
   SET locked_until = now() + make_interval(secs => $2), locked_by = $3, attempts = m.attempts + 1
  FROM pick WHERE m.id = pick.id
RETURNING ...
```

* `LATERAL` per tenant: one index range scan each, on the partial index.
* `row_number()` per tenant, then `ORDER BY rn`: every tenant with ready work gets one slot
  before anybody gets a second one. A 10,000-message campaign is just one more tenant in the
  rotation.
* `CLAIM_BATCH = 8`: a worker only claims a few messages ahead of the limiter, so a fresh OTP
  waits about one round, not behind thousands of already-claimed rows.
* `SKIP LOCKED`: two workers never claim the same row and never wait on each other.

### 2. Global token bucket (carrier limit)

A Lua script runs atomically in Redis and uses **Redis' clock** (`TIME`), so worker clock skew
does not matter:

```lua
tokens = math.min(burst, tokens + (now - ts) * rate)
if tokens >= 1 then tokens = tokens - 1 else wait_ms = math.ceil((1 - tokens) / rate * 1000) end
```

With rate 48 and burst 2, any 1-second window sees at most 48 + 2 = **50** submits, whatever
the number of workers. I stay a little below 50 on purpose: the carrier's window and ours are
not aligned. The bucket key is per carrier (`carrier:default:bucket`), ready for a second carrier.

### 3. Result handling and retries

```python
RETRYABLE = {429, 500, 502, 503, 504}

def backoff(attempt: int) -> float:
    # Exponential with jitter so retries from many messages do not arrive in lock-step.
    return min(config.BACKOFF_CAP, config.BACKOFF_BASE * 2 ** (attempt - 1)) * random.uniform(0.5, 1.0)
```

| Carrier answer | Action |
|---|---|
| 200 | one tx: advisory lock on `carrier_id` → `SUBMITTED` (only from ACCEPTED/QUEUED) → apply early DLRs |
| 400 / other 4xx | `FAILED` (only from QUEUED) → `REFUND` → webhook outbox. **No retry.** |
| 429, 5xx, timeout, network error | `next_attempt_at = now + backoff`, release the lease, `RETRY_SCHEDULED` event |
| retryable, but `attempts >= MAX_ATTEMPTS` (6) | `FAILED` + `REFUND`, reason `no more retries ... (last: timeout ...)` |

* Our client timeout is 3 s; the carrier hangs for 5 s. A timeout is retried **with the same
  `message_id`**, so an idempotent carrier can dedupe it.
* The retry `UPDATE` also checks `locked_by = me AND status = 'QUEUED'`, so a worker whose
  lease was taken over cannot overwrite another worker's result.

### 4. Crash safety

Nothing exists only in worker memory:
* a claimed message is a row with a lease;
* if the worker dies, the lease expires (30 s) and another worker claims the row again;
* on SIGTERM, `release()` hands back claimed-but-unsent rows right away (`attempts - 1`).

`MAX_INFLIGHT = 64` bounds concurrent HTTP calls per worker.

### Smoke check
200 messages, 2 workers:
* carrier `max_per_second` = 48, zero 429s;
* one timeout was retried and deduped by the carrier;
* 199 DLRs applied (one message got a 400), 0 pending;
* `/v1/balance` `consistent: true`.

Commit: `feat(worker): fair round-robin claim with SKIP LOCKED, Redis token bucket, retries with backoff, leases`

---

### Pulok

Callbacks to tenants on final status. A slow tenant must not slow down sending.

### Claude

* **Outbox.** `core.on_final` inserts a `webhook_deliveries` row in the **same transaction** as
  the final status (`ON CONFLICT (message_id) DO NOTHING`). The callback cannot be lost, and it
  is never sent for a status that rolled back.
* **Separate process** (`app/webhooks.py`) with its own HTTP client. It claims up to 50 rows
  with `SKIP LOCKED`, and each delivery runs as its own task (up to 100 at once) with a 3 s
  timeout. A broken endpoint only delays its own callbacks.
* **Retry:** `min(300, 2^attempt) × jitter` seconds, up to 8 attempts, then `dead_at`. Every
  try is a `WEBHOOK` event in the message history.
* **Bonus done:** `X-Signature` = HMAC-SHA256 of the body with `WEBHOOK_SECRET`, plus
  `X-Delivery-Id`, so tenants can verify the sender and dedupe (delivery is at least once).

Commit: `feat(webhooks): outbox-based tenant callbacks with HMAC signature and backoff`

---

### Pulok

Dashboard in Next.js + TypeScript. List with filters, detail with history, live updates,
balances and per-status counts, a send form with live encoding/segments/price, and proper
loading/empty/error states.

### Claude

Layout of `dashboard/`:

| File | Purpose |
|---|---|
| `app/page.tsx` | tenant cards (balance, invariant ✓, count per status) + message list with tenant/status/date filters and paging |
| `app/messages/[id]/page.tsx` | message detail + full event history (STATUS, ATTEMPT, RETRY_SCHEDULED, DLR_IGNORED, REFUND, WEBHOOK) |
| `app/send/page.tsx` | send form with a live estimate |
| `app/api/admin/[...path]/route.ts` | server-side proxy to `/admin/*` that adds `X-Admin-Key` |
| `lib/live.tsx` | one `EventSource` → throttled cache invalidation |
| `app/components.tsx` | shared `ErrorBox`, status badges, `useTenants` |

Decisions:
* **The admin key never reaches the browser.** The proxy adds it on the server side and passes
  the upstream body through **as a stream**, so SSE works through it. If the API is down, it
  returns 502 `GATEWAY_UNREACHABLE`, which the UI shows as an error state.
* **Live updates.** Postgres `NOTIFY` → `events.Hub` in the API → `/admin/stream` (SSE with a
  15 s keep-alive) → `LiveUpdates` invalidates TanStack Query caches. Invalidations are
  **throttled to once per second**: during a 10k campaign there are hundreds of events per
  second, and refetching on each one would melt the browser. A header shows `live`, `connecting`
  or `offline`.
* **One source of truth for pricing.** The send form calls `/admin/estimate` with a 150 ms
  debounce instead of duplicating the GSM table in TypeScript, so the preview cannot disagree
  with the real charge.
* The send form uses `crypto.randomUUID()` as the `Idempotency-Key`, so a double click cannot
  double-send.

Check: `tsc --noEmit`, `next build`, and headless-Chrome screenshots of the three pages
(`docs/screenshots/`).

Commit: `feat(dashboard): message list + filters, detail with history, SSE live updates, balances, send form with live price`

---

### Pulok

Tests. At least the 7 required cases. Use a real database — I don't want mocks hiding the
locking.

### Claude

35 tests in `backend/tests`, run against a real Postgres (`sms_test`). The guarantees live in
constraints and locks, and mocking the database would hide exactly those.

How the tests are set up:
* `conftest.py` resets the schema once per run, then truncates and re-seeds before every test.
* The carrier is replaced by `httpx.MockTransport` scripts such as `scripted(503, 429, 200)`.
* The rate limiter is replaced by `NoLimit`, so tests are fast and deterministic.
* Race tests fire real concurrent requests with `asyncio.gather`.
* `MAX_ATTEMPTS=3` in tests.

| Required case | Test | What it asserts |
|---|---|---|
| Encoding + segments, GSM-7 ext, UCS-2 (Bangla, emoji) | `test_encoding_and_segments` (15 rows), `test_price_is_segments_times_country_price` | exact `(encoding, units, segments)` at every boundary: 160/161, 306/307, `€`×80/81, `ক`×70/71/135, `Hi 🎉` = 5 units |
| Idempotency | `test_idempotency_same_request_twice_creates_one_message_and_one_charge`, `..._concurrent_duplicates_still_one_message` (10 parallel), `..._same_key_different_body_is_an_error` | 1 message, 1 CHARGE; 422 `IDEMPOTENCY_KEY_REUSED` |
| DLR before submit, duplicate DLR | `test_dlr_before_submit_response_is_kept_and_applied`, `test_duplicate_dlr_has_no_effect`, `test_late_conflicting_dlr_never_moves_status_back` | history is exactly `ACCEPTED, QUEUED, SUBMITTED, DELIVERED`; the event count is unchanged after the duplicate; no refund |
| Concurrent overdraw | `test_concurrent_sends_never_overdraw_the_balance`, `test_batch_is_all_or_nothing_when_balance_is_short` | balance covers 10, 40 fired at once → exactly 10×202 and 30×402, balance 0, `consistent` |
| 429/503 retried, 400 not | `test_503_and_429_are_retried_then_succeed`, `test_400_is_not_retried_and_is_refunded`, `test_gives_up_after_max_attempts_and_refunds_once`, `test_timeout_is_retried_with_the_same_message_id` | 3 calls, same `message_id`, 2 `RETRY_SCHEDULED`; the 400 makes 1 call + 1 refund |
| Bad DLR signature | `test_dlr_with_missing_or_wrong_signature_is_rejected_and_changes_nothing` | missing / wrong key / tampered body / empty → all 401, `dlr_inbox` empty |
| Tenant isolation | `test_tenant_cannot_read_another_tenants_message` | ShopFast gets 404 for Acme's id |
| Extras | `test_crashed_worker_lease_expires_and_message_is_not_lost`, `test_fair_claim_gives_the_otp_a_slot_during_a_campaign`, validation and batch-limit tests, `test_detail_contains_event_history` | lease blocks a double claim, then recovery; the OTP sent *after* 1,000 campaign rows is in the first claim of 8 |

The fairness test is the shortest proof of the design:

```python
msgs = [{"to": f"+8801711{i:06d}", "from": "ShopFast", "text": "Sale"} for i in range(1000)]
assert (await client.post("/v1/messages/batch", json={"messages": msgs}, headers=SHOP)).status_code == 202
otp = await send_one(client)   # created AFTER the whole campaign
batch = await d.claim(8)
assert str(otp) in {str(m["id"]) for m in batch}
```

Run: `docker compose run --rm tests` → `35 passed`.

Commit: `test: encoding, idempotency, overdraw race, DLR order/dupes/signature, retries, lease recovery, fairness, isolation`

---

### Pulok

Load script: 10k ShopFast plus one Acme OTP per second, wait until everything is final, then
print the report the brief asks for. Then run it for real.

### Claude

`scripts/load_test.py`:
1. Resets the carrier's `/stats`.
2. Sends the campaign as 10 × 1,000 batches. The texts mix GSM-7, Bangla (UCS-2), and a
   multi-segment message with extension characters.
3. At the same time, sends one Acme OTP per second until the campaign is drained.
4. Polls per-status counts until nothing is in `ACCEPTED/QUEUED/SUBMITTED`.
5. Computes:
   * OTP accept → SUBMITTED from each OTP's **event history** (p50, p95, max);
   * the submit rate and peak per second from the carrier's `/stats` (independent evidence);
   * billing from `/v1/balance` and the full `/v1/ledger`: balance = opening − ledger, CHARGE
     count = message count, no message with two charges.

Real run, 2 dispatchers, default failure rates (full log in `docs/load-test-output.txt`):

```
================ LOAD TEST REPORT ================
messages: 10000 ShopFast + 230 Acme OTP
total time (start -> every message final): 240.7 s
dispatch phase (start -> nothing left queued): 224.3 s
average submit rate to carrier: 47.5 /s (10655 submits incl. retries); carrier max in any 1-s bucket: 49; 429s: 0
carrier: 503=323 400=102 timeouts=102 deduped resubmits=102 DLRs sent=11168
OTP accept -> SUBMITTED: p50=307 ms  p95=566 ms  max=4051 ms  (n=229)
final states:
  shopfast  DELIVERED=8936  UNDELIVERED=657  EXPIRED=306  FAILED=101
  acme      DELIVERED=203  UNDELIVERED=22  EXPIRED=4  FAILED=1
billing (micro-USD):
  acme      opening=100,000,000  ledger_sum=    801,500  balance= 99,198,500  balance==opening-ledger: True  charges=230 double_charged=0 refunds=1  OK
  shopfast  opening=200,000,000  ledger_sum= 46,172,000  balance=153,828,000  balance==opening-ledger: True  charges=10000 double_charged=0 refunds=101  OK
billing check: PASS
```

How to read it:
* **Limit held:** peak 49/s, zero 429s. 47.5/s on average is close to the 48/s bucket rate.
* **Fairness:** OTP p95 566 ms *during* the campaign, which includes 20–300 ms of carrier
  latency. The 4 s max is an OTP whose first attempt hit the simulated timeout.
* **Failures:** all 102 FAILED messages are permanent 400s. Each was refunded exactly once,
  and none ran out of retries.
* **Timeouts:** 102 timeouts, retried and deduped by the carrier (102 deduped resubmits). No duplicate SMS.
* **After the run:** 0 unapplied DLRs, 0 rows stuck, 230/230 webhooks delivered (some on retry).

Commit: `feat(load): load script (10k campaign + 1 OTP/s) and output of a real run`

---

### Pulok

One command: `docker compose up` must start everything with seed data.

### Claude

`docker-compose.yml`:

| Service | Notes |
|---|---|
| `postgres` | 16-alpine, healthcheck `pg_isready` |
| `redis` | `valkey/valkey:8-alpine`, healthcheck |
| `migrate` | one-shot `python -m app.migrate` (schema + seed); the others wait for `service_completed_successfully` |
| `api` | :8000, healthcheck on `/healthz` |
| `worker` | `deploy.replicas: 2`: two dispatchers share **one** 50/s bucket; `stop_grace_period: 15s` for the graceful release |
| `webhooks` | outbox delivery |
| `carrier` | :9000, same `DLR_SECRET` |
| `dashboard` | :3000, `API_URL` + `ADMIN_KEY` live only on the server |
| `tests`, `loadtest` | `profiles: ["tools"]`: `docker compose run --rm tests / loadtest`; the tests create and use `sms_test` |

* One backend image (`backend/Dockerfile`, build context = repo root) also ships `scripts/`,
  so the load test runs inside the network.
* Secrets come from `.env` with dev defaults (`.env.example`).
* `.dockerignore` excludes `node_modules`, `.next`, `.git`, `docs` and `.venv`.

Commit: `build: docker compose for the whole stack (2 workers, valkey, migrate+seed, tools profile)`

---

### Pulok

Write the README and DESIGN.md. 1–2 pages, answer the four questions honestly.

### Claude

**README.md:** run instructions, URLs, seed keys and balances, the API table with error codes,
the load-test output and how to read it, the test table, screenshots, assumptions, and
"not done / with more time".

**DESIGN.md:** a transactions-and-locks table, then the four answers in short form.

1. **Carrier accepts, then the worker crashes before saving.** The row stays `QUEUED` with a
   lease. After 30 s, another worker resubmits it with the **same `message_id`**.
   * With an idempotent carrier (our mock): exactly one SMS.
   * With a non-idempotent carrier (plain SMPP): **yes, the customer can get it twice**, and
     the first DLR stays unmatched in `dlr_inbox`, where we can see it.
   * **Never charged twice**: the charge is tied to the message (`UNIQUE (message_id, kind)`),
     not to attempts.
   * Remaining risk: a timeout until retries run out → FAILED + refund, while the carrier may
     have delivered it. We lose that segment price.
   * How to reduce it: shorter leases with heartbeats, an `UNKNOWN` state reconciled from late
     DLRs, carriers that accept a client reference.
2. **At-least-once vs exactly-once.**
   * Exactly once: accept + charge per idempotency key; charge and refund per message (PK and
     UNIQUE); DLR effect (inbox UNIQUE + forward-only status).
   * At least once: carrier submit (leases + retries) and tenant webhooks (outbox + retry,
     dedupe on `X-Delivery-Id`).
   * Each claim is backed by a named test or by the load-run billing check.
3. **Fairness.** Round-robin by tenant in the claim, priority only breaks ties, small claim
   batches. With 50 tenants, each gets about 1/50 of 50/s and the OTP waits about one round
   (≈1 s). Next steps: weighted fair queuing, a reserved OTP share of the bucket, per-tenant
   caps, and an active-tenant cursor for thousands of tenants.
4. **1,000 msg/s.**
   * The carrier contract breaks first: we need more carriers or binds, a bucket per carrier,
     prefix routing and failover.
   * Then Postgres write amplification (~10–15k writes/s): batch the result writes, partition
     `messages`/`message_events`, add pgbouncer.
   * Then polling claims: move dispatch to Redis Streams or Kafka, and keep Postgres for money.
   * Then SSE fan-out and `count(*)`: switch to counter tables and aggregated events.

What is **not** done is stated openly:
* bonus items: a second carrier with routing and failover, scheduled messages, Prometheus,
  templates (the webhook HMAC *is* done);
* lease heartbeats;
* a reconciliation job;
* weighted fair queuing;
* keyset pagination.

Commits: `docs: README, DESIGN.md answers, step-by-step workflow`, then `chore: ignore redis dump`.

---

### Pulok

I'm on Windows 11. Help me get it running here.

### Claude

What I found and how it was solved (details in `docs/LOCAL-SETUP-NOTES.md`):

| Problem | Fix |
|---|---|
| `wsl --install` → `Forbidden (403)` | `winget install -e --id Microsoft.WSL`, then reboot |
| Docker not installed | `winget install -e --id Docker.DockerDesktop`, start the engine, check `docker version` |
| Port 5432 used by the local Postgres 18 service | `Stop-Service postgresql-x64-18`, or map compose to `"5433:5432"` |
| Old Windows Redis 5 builds | the limiter's Lua uses `TIME` + writes, so it needs **Redis 7+**; use Valkey in Docker (or portable Redis 8) |
| Local `.venv` was sent in the Docker build context | added `.venv` to `.dockerignore` |

Route A (recommended):

```powershell
cd D:\FreelancP\CSEJob\sms-gateway\sms-gateway
copy .env.example .env
docker compose up --build
docker compose run --rm tests
docker compose run --rm loadtest
```

Result: the whole stack is healthy. Dashboard on http://localhost:3000, API docs on
http://localhost:8000/docs, carrier stats on http://localhost:9000/stats.

Route B (no Docker): run each process in its own terminal: `python -m app.migrate`, `uvicorn
app.main:app`, two `python -m app.worker` (different `WORKER_ID`), `python -m app.webhooks`,
the carrier with `GATEWAY_URL`, and `npm run dev` in `dashboard/`.

---

### Pulok

Quiz me like the reviewer would, and tell me where to change code for live requests.

### Claude


**Q: Why Postgres as the queue and not Redis?**
Charging and enqueueing would be in two systems. A crash between them gives either a
charged-but-lost message or the need for an outbox anyway. With the row as the job, the charge
and the job commit together. `SKIP LOCKED` + leases are plenty at 50/s.

**Q: Show me the line that stops overdraft.**
`UPDATE tenants SET balance = balance - $2 WHERE id = $1 AND balance >= $2` in
`core.accept_messages`, with `CHECK (balance >= 0)` behind it.
`test_concurrent_sends_never_overdraw_the_balance` proves it: exactly 10 of 40 succeed.

**Q: An early DLR arrives. Walk me through it.**
1. The DLR takes the advisory lock, finds no message with that `carrier_id`, and stores the
   DLR in the inbox with `applied_at NULL`.
2. The submit result takes the same lock, saves `carrier_id` and moves the message to SUBMITTED.
3. `apply_pending_dlrs` then moves it to DELIVERED.

The history is ordered correctly and nothing is lost.

**Q: Why refund FAILED but not UNDELIVERED?**
FAILED means the carrier never accepted the message, so it never charged us. For UNDELIVERED
and EXPIRED, the carrier did charge us. `FAILED` is only reachable from `QUEUED`, so an
accepted message can never be refunded.

**Likely live changes:**

| Ask | Where |
|---|---|
| Change retry rules | `MAX_ATTEMPTS`, `BACKOFF_BASE`, `BACKOFF_CAP` env vars; retryable codes are `RETRYABLE` in `worker.py`; for a per-code budget, branch on `attempt['http_status']` in `on_retryable`, plus a test in `test_worker.py` |
| Second carrier + failover | add a `carrier` column to `prices`, one `TokenBucket` per carrier (`carrier:<name>:bucket`), pick the URL in `process()`; after N consecutive network errors mark the carrier down in Redis and route to the other |
| Reserve capacity for OTPs | a second bucket or a weighted claim (`ORDER BY rn * weight`) |
| Scheduled messages | the row already has `next_attempt_at`: accept `send_at` and set it, and the claim already ignores future rows |
| Prometheus | a `/metrics` endpoint with queue depth (`count WHERE status='QUEUED'`), submit counter, DLR delay histogram (`final_at - submitted_at`) |

---

### Pulok

Commit this and push it to `https://github.com/PulokSec/mini-sms-gateway` on `main`. Don't
list Claude as a contributor.

### Claude

Committed the setup notes, this transcript and `.venv` in `.dockerignore`, added `origin` and
pushed. The new commit has no co-author line, but the 13 earlier commits each ended with a
`Co-Authored-By` line naming Claude, and that line is what puts a contributor on GitHub.
Removing it means rewriting history and force-pushing, so I asked first.

---

### Pulok

Yes, remove the trailers and force push. Also ignore `docs/LOCAL-SETUP-NOTES.md`.

### Claude

Rewrote every commit message to drop the `Co-Authored-By` and `Claude-Session` lines, removed
the setup notes from all history, added them to `.gitignore`, restored the local copy and
force-pushed with `--force-with-lease` so nothing newer on the remote could be overwritten.

---

### Pulok

Use my GitHub account (`PulokSec`) as the committer.

### Claude

GitHub only credits a commit to an account when the email belongs to it. Every account has a
private address of the form `<id>+<login>@users.noreply.github.com`, so I looked up the ID
(43988111), rewrote author and committer on all commits to
`43988111+PulokSec@users.noreply.github.com`, set it as this repo's `user.email`, and
force-pushed.

---

### Pulok

From now on, add new chats and replies to the transcript, and the contributor is always me.

### Claude

Noted: each session's turns go here before the appendix sections, and commits never carry a
Claude trailer.

---

### Pulok

Create a modern UI with a load test page for all the dashboards, and add favicons and a
suitable logo.

### Claude

**Backend.** `app/loadtest.py` runs the `scripts/load_test.py` scenario inside the API process
(ShopFast campaign through the normal `send()` path plus one Acme OTP per interval). It samples
progress once a second and ends with the same report: peak carrier rate, 429s, OTP accept →
SUBMITTED p50/p95/max, final states and a billing check (balance = opening − ledger, no
duplicate charge or refund). Only one run at a time (409), parameters are range-checked (422).
New admin endpoints: `GET/POST /admin/loadtest`, `POST /admin/loadtest/stop`,
`GET /admin/throughput` (accepted/submitted/final per second) and `GET /admin/carrier`
(mock carrier counters). Tests in `tests/test_loadtest.py`.

**Dashboard.** Sidebar layout with light/dark themes (saved, no flash on load), a
dependency-free SVG line chart with hover tooltips, and these pages:

| Page | What it shows |
|---|---|
| `/` Overview | KPIs, live throughput vs the 50/s limit, carrier link counters, tenant balances with status bars, recent messages |
| `/messages` | filterable list (tenant, status, dates, client ref), click-through rows |
| `/messages/[id]` | details, message bubble, event timeline |
| `/send` | form with samples, live estimate (encoding, units, segments, price) and phone preview |
| `/load-test` | presets, live phase stepper, pipeline and submit-rate charts, PASS/FAIL report and billing table |

**Brand.** A chat-bubble-with-signal mark on a violet→cyan tile: `app/icon.svg` (favicon),
`app/apple-icon.tsx` (180×180 PNG), `app/manifest.ts`, plus `public/logo.svg` and
`public/logo-wordmark.svg`.

Verified on the Docker stack: a 1 × 100 run passed every check (peak 47/s, OTP p95 2.2 s,
billing consistent). Rebuilding the dashboard image later crashed Docker Desktop during
`next build` and left zero-byte files in the build cache; the cache was pruned and the API
image rebuilt cleanly, but the dashboard image still needs a rebuild.

---

### Pulok

Commit and push.

### Claude

Committed and pushed to `main`.

---

### Pulok

Retry the worker limit and rebuild the stack.

### Claude

Set `experimental: { cpus: 2 }` in `dashboard/next.config.ts`, so `next build` generates pages
with 2 workers instead of one per core. Pruned the corrupted build cache and rebuilt every
image with `--no-cache`; the dashboard image now builds inside Docker without taking the
engine down. All services are healthy, `docker compose run --rm tests` gives **39 passed**
(35 existing + 4 new load-test tests), every page returns 200, and a 1 × 50 load test from the
dashboard API finished with peak 47/s, OTP p95 593 ms and billing consistent.

---

### Pulok

Commit and push.

### Claude

Committed the worker limit and transcript, pushed to `main`.

---

### Pulok

Add analytics charts of the status of message sending to the dashboard.

### Claude

New **Analytics** page (`/analytics`, in the sidebar) backed by `GET /admin/analytics?range=&tenant=`.
Ranges are 15 min, 1 h, 6 h, 24 h and 7 days (buckets of 30 s, 1 min, 5 min, 15 min and 2 h,
aligned with `date_bin`), filterable by tenant and refreshed every 5 s.

| Chart | Shows |
|---|---|
| KPIs | messages accepted (segments, UCS-2 share), delivery rate, not-delivered rate, accept → submitted p50/p95 and DLR p50 |
| Status over time | stacked bars per bucket by current status, as counts or share % |
| Delivery vs failure rate | per-bucket delivered % vs failed/undelivered/expired % of final messages |
| Status mix | donut of every status in the window |
| Latency | dispatch p50/p95 and DLR p50 per bucket |
| Delivery attempts | messages by number of carrier submits (retries) |
| By tenant | messages, delivered %, not-delivered %, spend, mini status bar |
| Last errors | most common `last_error` values |

New chart components in `app/ui/bars.tsx` (stacked bars, donut, bar list); the line chart now
leaves a gap for buckets without data instead of drawing a line across them. Two bugs found
by the new test and fixed: asyncpg needs `timedelta` (not a string) for interval parameters,
and a query must not declare a parameter it never uses. `docker compose run --rm tests`:
**40 passed**.

Screenshots of the browser timed out during checking; the page itself was fine (JavaScript
responsive, every chart rendered, no `NaN`). Chrome had stopped painting the window
(0 frames per second on every page, Overview included), which happens when the window is
minimised or covered.

---

### Pulok

(New chat) Add analytics charts of the status of message sending to the dashboard.

### Claude

The Analytics page from the turn above was already in the working tree, uncommitted. Checked
it again: `tsc --noEmit` is clean. Docker was not running, so the backend tests were not run
again this time.

### Pulok

Commit and push.

### Claude

Committed `3976bd2` (analytics page) and pushed to `main`.

---

### Pulok

Update the screenshots in the README and add a modern landing page that shows all the
features, functionality and workflow animations.

### Claude

Started the stack, ran the tests (**40 passed**), ran an in-app load test (4 × 1,000 + 1 OTP/s)
so every page had real data, and took new screenshots with headless Chrome in both themes:
overview, analytics, messages, message detail, send and load test (`docs/screenshots/`).
The README now shows them with `<picture>`, so GitHub picks the dark versions in dark mode.
It also has an overview image at the top, a longer dashboard section, and the test count fixed
from 35 to 40.

New landing page at **`/welcome`** (also linked as "Product tour" in the sidebar). It renders
without the console sidebar. Sections:

| Section | What moves |
|---|---|
| Hero | tilted console screenshot with floating status cards |
| How it works | a message travels the loop app → API → queue → dispatchers → token bucket → carrier → DLR → finalize → webhook; stages light up as it passes, and you can click any stage |
| Lifecycle | four outcomes (delivered, undelivered, expired, failed + refund) play out with their event log |
| Fair dispatch | a campaign lane and an OTP lane share one token bucket; the OTP takes the next slot |
| Reliability | retry/backoff timeline, idempotent replay, signature checks |
| Features, console gallery, load-test numbers (count up), API tabs, CTA | |

Animations pause off-screen and respect `prefers-reduced-motion`. Checked at 1440 px in light and
dark mode and at 390 px: no console errors, no horizontal scroll. Bugs found and fixed during
checking: the node icons were stretched by an over-broad SVG rule, the bullet text split into
columns, the counters froze when scrolled away mid-count, and the OTP wait counter was
off by one. The production Docker image was not serving `public/` (so `/logo.svg` was 404 too);
the Dockerfile now copies it.

---

### Pulok

Make the welcome page the homepage, and move the other dashboard pages under the dashboard route.

### Claude

The landing page is now `/` and the console is under `/dashboard`: `/dashboard`
(overview), `/dashboard/messages`, `/dashboard/messages/{id}`, `/dashboard/analytics`,
`/dashboard/send` and `/dashboard/load-test`.

* `app/dashboard/layout.tsx` holds the sidebar and the live SSE stream, so the homepage no
  longer opens an event stream. The conditional `shell.tsx` is gone.
* Every internal link, the sidebar (with a "Home" link back to `/`) and the PWA `start_url` point
  at the new paths. `next.config.ts` redirects `/welcome`, `/messages/*`, `/analytics`, `/send`
  and `/load-test` to their new places.
* Checked: typecheck clean, production Docker build lists the new routes, every route returns
  200, the old paths return 307 to the new ones, and clicking from the homepage CTA to the
  overview, then Messages, then a message's detail page and back home works with the right
  sidebar item highlighted and no console errors.

---

### Pulok

Commit and push.

### Claude

Committed `e6df181` (landing page as homepage, console under `/dashboard`, screenshots) and
pushed to `main`.

---

### Pulok

Update the README properly, with a proper installation guide, key features, future improvements
and drawbacks.

### Claude

Rewrote the README around a table of contents:

* **Key features**, grouped as sending and billing, dispatch and delivery, operations console,
  and quality.
* **Architecture**: a Mermaid diagram (checked that it renders) and a table of the compose
  services.
* **Installation**: Docker steps with prerequisites, a first `curl` check, tests, load test,
  stop/reset and seed data; native steps per process (including `RUN_WORKERS_IN_API`); and a
  troubleshooting table (the 5432 clash, Docker memory, PATH, WSL, stuck `QUEUED`, "Offline").
* **Configuration**: every env variable with its default and which service uses it, plus the mock
  carrier's failure knobs.
* Existing sections kept: API (now with webhook signature details), dashboard pages, tests,
  load-test report, and a project-structure map.
* **Limitations and drawbacks**: 13 known trade-offs, e.g. at-least-once submit, single-carrier
  50/s ceiling, Postgres-as-queue write cost, round-robin fairness, 30 s crash recovery, no
  reconciliation job, single-admin console.
* **Future improvements**: 9 items in priority order, from multi-carrier routing to CI and
  hosting.

---

### Pulok

Using the codebase and the task requirements, create a doc that starts with a simple explanation
of the SMPP protocol flows, then the key code, the schema/data model and my approach to every key
requirement. Also explain my work on the project, the gateway's improvements and drawbacks, and
how I optimized message sending, error handling and billing for the provider's clients.

### Claude

Wrote `docs/PROJECT-WALKTHROUGH.md` (linked from the README's Further reading):

1. **SMPP in plain words**: ESME/SMSC, bind → `submit_sm` → `submit_sm_resp` (carrier
   `message_id`) → `deliver_sm` receipt → `enquire_link`/`unbind`, as a sequence diagram, plus a
   table of what makes SMPP hard (throttling, temporary vs permanent errors, timeouts, early and
   duplicate DLRs, 153/67 concatenated segments, windowing).
2. **SMPP → this project**: how the HTTP mock carrier mirrors each PDU and error code.
3. **Requirements → approach** table, a status state diagram and a system flowchart.
4. **Schema**: every table with the constraint that protects it, and the billing invariant.
5. **Key code**: atomic charge+enqueue, idempotency, encoding, fair `LATERAL` claim, Redis token
   bucket, forward-only `transition`, the advisory lock for early DLRs.
6. **Sending optimizations**, **error handling** (carrier, crash/DLR, API codes, webhooks) and
   **billing** (prices, when money moves, why it can't go wrong, load-test proof).
7. A short summary of the work, 11 drawbacks and 10 improvements.

---

### Pulok

Don't refund if a message fails.

### Claude

Removed refunds (FAILED kept its charge), updated tests and docs, 40/40 passing, committed as
`dccc014`. Flagged that the brief lists "refund FAILED only, once" as a requirement.

### Pulok

Revert the current changes.

### Claude

Reverted with `git revert dccc014`, so FAILED messages are refunded exactly once again, as the
brief requires. Code, tests, docs and landing page are back to the previous state; 40/40 tests
pass.

---

### Pulok

Host the SMS gateway on Render (dashboard open in the browser).

### Claude

Added `render.yaml` (free Postgres, Key Value, API/carrier/dashboard Docker web services, workers
inside the API process) and deployed it as a Blueprint. Fixed two problems along the way: Render
ran the quoted `dockerCommand` as one word, so the Dockerfiles now read `$PORT` and the API can
migrate on start; and the API got a suffixed URL and missed the prompted env vars, so the service
URLs were set by hand. End-to-end check passed: send → carrier → DLR → webhook.

---

## Requirement → code map

| Requirement | Where |
|---|---|
| Mock carrier contract | `carrier/main.py` |
| `X-API-Key`, tenant isolation (404) | `main.py: tenant_from_key`, `message_detail` |
| `POST /v1/messages`, `/batch` (≤1,000, all-or-nothing) | `main.py: send_one`, `send_batch`, `send` |
| Strict E.164, clear errors | `validation.py: prepare` |
| Idempotency-Key (same body replays, different body → 422) | `main.py: send` + `idempotency_keys` PK |
| GSM-7/UCS-2, extension = 2, segments, price, unpriced → reject | `encoding.py`, `validation.py: find_price` |
| Charge on accept, never below zero, ledger | `core.accept_messages`, `CHECK (balance >= 0)`, `ledger_entries` |
| Refund FAILED only, once | `core.on_final`, `core.refund`, `UNIQUE (message_id, kind)` |
| Global 50/s | `limiter.py` (48/s + burst 2) |
| Retry 429/503/timeout with backoff, not 400, max attempts | `worker.py: RETRYABLE`, `backoff`, `on_retryable`, `on_failed` |
| Fairness | `worker.py: CLAIM_SQL`, `CLAIM_BATCH = 8` |
| Crash safety | leases in `CLAIM_SQL`, `Dispatcher.release` |
| Forward-only status, event history | `core.transition`, `RANK`, `message_events` |
| Early / duplicate DLR | `dlr_inbox`, `core.lock_carrier_id`, `core.apply_pending_dlrs` |
| DLR signature → 401, nothing changes | `main.py: carrier_dlr` |
| Tenant webhook + retry, isolated | `core.on_final` (outbox), `webhooks.py` |
| Dashboard | `dashboard/app/*`, `dashboard/lib/live.tsx`, `/admin/*` + `/admin/stream` |
| Load script | `scripts/load_test.py`, output in `docs/load-test-output.txt` |
| Tests (35) | `backend/tests/` |
| One-command run with seed | `docker-compose.yml`, `app/migrate.py` |
