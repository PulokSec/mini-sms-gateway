# Build workflow: step by step

This file is the narrated build log, one section per commit: what was built, why, and how it
was checked. It is written so you can explain each decision in the review call.

> The brief asks for the **complete AI transcript**. This file does not replace it. Export
> the full chat (all messages and tool calls) and add it as `docs/ai-transcript.md` (or the
> raw export) before you submit.

---

## Step 0: Read the brief and plan (`docs: strategic plan…`)

* Turned the evaluation table into priorities. Correctness and billing are 45% of the score,
  and the brief says a correct partial solution beats a complete one that loses money. So the
  money path and the status rules were built and tested before the UI.
* Key decision: **the Postgres `messages` row is the queue**. Enqueue happens in the same
  transaction as the charge, so "charged but never queued" cannot happen.
* Redis is used for exactly one thing: a shared token bucket, because the 50/s limit is
  *global across workers*.
* Checked current free hosting tiers. Oracle Always Free was halved in 2026 to 2 OCPU / 12 GB.
  Render free Postgres expires after 30 days. Upstash free has 500K commands per month.
  Details are in PLAN.md §4.

## Step 1: Mock carrier (`feat(carrier)…`)

`carrier/main.py` is a single FastAPI file. Every probability is an env var.

| Behaviour | Implementation |
|---|---|
| 50/s total → 429 | Sliding 1-second window of accepted submit timestamps |
| 20–300 ms latency | `asyncio.sleep(uniform)` |
| 3% 503, 1% 400 | One random draw per submit |
| 1% timeout but still delivered | Store `carrier_id`, schedule the DLR, sleep 5 s, return 504 |
| DLR in 0.5–10 s; 90/7/3 split | Background task |
| 10% duplicate DLR, 5% early DLR | Send twice, or `await` the DLR *before* returning the submit response |
| HMAC | `hmac.new(DLR_SECRET, raw_body, sha256).hexdigest()` in `X-Signature` |

It also has extras: `CARRIER_IDEMPOTENT` (a repeated `message_id` gets the same `carrier_id`),
`/stats` (used by the load script to prove the limit held), and `/tenant-webhook`, a flaky
endpoint that fails 20% of the time to exercise webhook retries.

## Step 2: Schema, migrations, seed (`feat(db)…`)

* `001_schema.sql`. Each constraint is there to make a bug impossible, not just unlikely:
  * `CHECK (balance >= 0)`: an overdraft is impossible even with buggy code.
  * `UNIQUE (message_id, kind)` on the ledger: a double charge or double refund is impossible.
  * `UNIQUE (carrier_id, status)` on the DLR inbox: a duplicate DLR is a no-op.
  * `UNIQUE carrier_id` on messages.
  * `CHECK` on E.164 and on the status values.
  * A partial index `WHERE status='QUEUED'` serves the claim query.
* `app/migrate.py` is a tiny runner (a `schema_migrations` table and an advisory lock, so two
  containers cannot migrate at the same time) plus an idempotent seed. API keys are stored as
  sha256 hashes.
* Checked by running `python -m app.migrate` twice: the second run is a no-op.

## Step 3: Encoding (`feat(encoding)…`)

* A text is GSM-7 only if *every* character is in the basic set or the extension table.
  Extension characters (`^{}\[~]|€` and form feed) cost 2 septets.
* UCS-2 length is counted in UTF-16 code units, so an emoji counts as 2.
* Segment sizes: 160/153 for GSM-7, 70/67 for UCS-2.
* This is a pure function, so the 15 parametrized tests run without a database.

## Step 4: API + billing (`feat(api)…`)

`send()` in `app/main.py` is the most important function to know for the review.

1. Validate **all** items first: strict E.164, sender, text, price exists. Nothing is guessed
   or normalized.
2. Open one transaction.
3. If there is an `Idempotency-Key`, `INSERT … ON CONFLICT DO NOTHING` on `(tenant_id, key)`.
   * On conflict with the same body hash → replay the stored response.
   * On conflict with a different hash → 422.
   * A concurrent duplicate blocks on the primary key until the first request commits.
4. `core.accept_messages` runs a conditional debit:
   `UPDATE tenants SET balance = balance - total WHERE id = $1 AND balance >= total`.
   No row returned → 402, and the rollback also removes the idempotency row. Then bulk-insert
   the messages, ledger CHARGE rows and the ACCEPTED/QUEUED events, and `pg_notify`.
5. Store the response in the idempotency row and commit.

The DLR endpoint works like this:
* Verify the HMAC over the **raw bytes**; on failure return 401 before touching the database.
* Take an advisory lock on `carrier_id`.
* Insert into `dlr_inbox`; a conflict means it is a duplicate, so return 200 and do nothing.
* `apply_pending_dlrs`: if the message with that `carrier_id` exists, move it forward;
  otherwise the DLR waits in the inbox.

Smoke test:
* Idempotent replay returned the same response with `Idempotent-Replayed: true`.
* Same key with a different body → 422.
* `8801711000001` without the `+` → 422 `INVALID_PHONE_NUMBER`.

## Step 5: Dispatcher (`feat(worker)…`)

* **Claim** (`CLAIM_SQL`):
  * For each tenant, a `LATERAL` subquery takes up to 8 ready rows with `FOR UPDATE SKIP LOCKED`.
  * `row_number()` per tenant, then order by that number, gives round-robin fairness.
  * The claimed rows get a lease (`locked_until = now() + 30s`) and `attempts + 1`.
* **Rate limit**: before each submit, `TokenBucket.acquire()` runs the Lua script atomically
  in Redis, using Redis' own clock. With rate 48 and burst 2, at most 50 submits can happen in
  any second, whatever the number of workers.
* **Result handling** (`process`), one transaction per outcome:

| Carrier answer | What happens |
|---|---|
| 200 | Advisory lock on `carrier_id` → `SUBMITTED` → apply any DLR waiting in the inbox |
| 400 or other 4xx | `FAILED` (only from QUEUED), charge kept → webhook outbox |
| 429, 5xx, timeout, network | Retry with exponential backoff and jitter; after `MAX_ATTEMPTS` → `FAILED`, charge kept |

* **Crash safety**: nothing is held in memory that is not also in Postgres. If a worker dies,
  its lease expires. On SIGTERM it hands back the messages it claimed but has not sent.
* Smoke test with 200 messages and 2 workers:
  * the carrier's max per second was 48;
  * one timeout was retried and deduped;
  * 199 DLRs were applied, with 0 left pending;
  * `consistent: true`.

## Step 6: Webhooks (`feat(webhooks)…`)

* The final-status transaction writes a `webhook_deliveries` row. This is the outbox pattern,
  so the callback is never lost and never sent for a status that rolled back.
* A separate process claims rows with `SKIP LOCKED` and sends them as independent tasks with a
  3 s timeout, so one slow tenant does not delay the others.
* Requests are signed with HMAC (a bonus item) and carry `X-Delivery-Id`.
* Retries use backoff, up to 8 attempts. Every try is logged in the message history.

## Step 7: Dashboard (`feat(dashboard)…`)

* `app/api/admin/[...path]/route.ts` is a server-side proxy. It adds `X-Admin-Key` and streams
  the response body through, so SSE works through it and the key never reaches the browser.
* `lib/live.tsx` opens one `EventSource`. Each event invalidates the TanStack Query caches,
  throttled to once per second, which matters when 10k messages are moving.
* The send form asks `/admin/estimate`, debounced by 150 ms, so the server stays the single
  source of truth for the encoding rules.
* Checked with `tsc --noEmit`, `next build`, and headless Chrome screenshots of all three
  pages (in `docs/screenshots`).

## Step 8: Tests (`test: …`)

There are 35 tests. They run against a real Postgres, because the guarantees live in
constraints and locks, and mocks would hide them.

* The carrier is replaced with `httpx.MockTransport` scripts, for example "503, then 429, then
  200".
* The rate limiter is stubbed, so the tests are fast and deterministic.
* The race tests (`asyncio.gather` of 10–40 requests) exercise the real row locks.

## Step 9: Load test + docs

* `scripts/load_test.py` sends 10 × 1,000 ShopFast messages plus 1 Acme OTP per second. It
  polls until everything is final, then computes:
  * OTP latency from each OTP's event history;
  * submit rate and the observed peak from the carrier's `/stats`;
  * billing from `/v1/balance` and the full `/v1/ledger`.
* Result: 47.5 submits/s, peak 49, zero 429s, OTP p95 566 ms, billing PASS. The full output
  is in `docs/load-test-output.txt`.

---

## Practice for the review call: likely live changes

| Ask | Where to change it |
|---|---|
| "Change the retry rules" | Env `MAX_ATTEMPTS`, `BACKOFF_BASE`, `BACKOFF_CAP`. Which codes are retryable: `RETRYABLE` in `worker.py`. Example: give 429 a longer attempt budget than 503 by branching on `attempt['http_status']` in `on_retryable`, plus a test in `test_worker.py`. |
| "Add a second carrier" | Add a `carrier` column to `prices` (route by prefix), one `TokenBucket` per carrier (`carrier:<name>:bucket`), and pick `CARRIER_URL` by route in `process()`. For failover, on N consecutive network errors mark the carrier down in Redis and route to the other one. |
| "Explain test X" | Each test name states its guarantee. Point to the constraint or lock that makes it true (table at the top of DESIGN.md). |
| "Why not Redis as the queue?" | Charging and enqueueing would be two systems. A crash between them would mean a charged-but-lost message, or an outbox anyway. Postgres + SKIP LOCKED is plenty at 50/s. |
