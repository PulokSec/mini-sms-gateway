# Mini SMS Gateway

A small CPaaS SMS gateway with these parts:
* multi-tenant API with idempotency and prepaid billing;
* a Postgres-backed queue;
* globally rate-limited, fair dispatch to an unreliable carrier;
* signed delivery receipts;
* tenant webhooks;
* a live Next.js dashboard.

<picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/overview-dark.png"><img src="docs/screenshots/overview.png" alt="Overview: live throughput against the 50/s limit, carrier counters and tenant balances"></picture>

**Stack:** Python 3.12, FastAPI, asyncpg · PostgreSQL 16 (state + queue) · Valkey/Redis (global
token bucket) · Next.js 16, TypeScript, TanStack Query (dashboard).

* Design decisions and the four design questions: [DESIGN.md](DESIGN.md)
* Plan and free-hosting options: [docs/PLAN.md](docs/PLAN.md)
* How it was built, step by step: [docs/WORKFLOW.md](docs/WORKFLOW.md)

## Run

```bash
cp .env.example .env          # optional; defaults work locally
docker compose up --build
```

| What | URL |
|---|---|
| Homepage (landing page) | http://localhost:3000 |
| Dashboard (operations console) | http://localhost:3000/dashboard |
| Gateway API (OpenAPI docs at `/docs`) | http://localhost:8000 |
| Mock carrier (`/stats`) | http://localhost:9000 |

Seed data is applied by the `migrate` service on every start. Re-running it is safe.

| Tenant | API key | Opening balance | Notes |
|---|---|---|---|
| `acme` (Acme Bank) | `acme-test-key` | $100.00 | priority 10, webhook → mock's flaky sink |
| `shopfast` (ShopFast) | `shopfast-test-key` | $200.00 | |

Prices per segment: `+880` Bangladesh $0.0035 · `+971` UAE $0.025 · `+44` UK $0.04. Any other
destination is rejected.

```bash
docker compose run --rm tests      # 40 automated tests (separate sms_test database)
docker compose run --rm loadtest   # 10k campaign + 1 OTP/s, prints the report below
```

<details><summary>Without Docker</summary>

You need Postgres 16 and Redis/Valkey running locally, with the role and database `sms`/`sms`.

```bash
python -m venv .venv && . .venv/bin/activate && pip install -r backend/requirements.txt
cd backend && python -m app.migrate
uvicorn app.main:app --port 8000 &
WORKER_ID=w1 python -m app.worker & WORKER_ID=w2 python -m app.worker & python -m app.webhooks &
(cd ../carrier && GATEWAY_URL=http://localhost:8000 uvicorn main:app --port 9000 &)
(cd ../dashboard && npm i && API_URL=http://localhost:8000 npm run dev)
DATABASE_URL=postgresql://sms:sms@localhost:5432/sms_test pytest -q
```
</details>

## API

All `/v1` calls need `X-API-Key`. Errors look like this:
`{"error": {"code": "...", "message": "...", "field"?, "index"?}}`.

| Method | Path | Notes |
|---|---|---|
| POST | `/v1/messages` | `{to, from, text, client_ref?}` → **202** `{id, status: "ACCEPTED", encoding, segments, price}`. Optional `Idempotency-Key`. |
| POST | `/v1/messages/batch` | `{messages: [...]}`, up to 1,000, all-or-nothing. Item errors include `index`. |
| GET | `/v1/messages` | Filters: `status`, `from`, `to` (ISO dates), `client_ref`, `limit`, `offset` |
| GET | `/v1/messages/{id}` | Includes `events` (full history). Another tenant's message returns **404**. |
| GET | `/v1/balance` | `balance`, `opening_balance`, `ledger_sum`, `consistent` |
| GET | `/v1/ledger` | Every CHARGE (+) and REFUND (−) |
| PUT | `/v1/webhook` | `{url}`: set the callback for final statuses. Requests are signed with `X-Signature` (HMAC-SHA256). |
| POST | `/carrier/dlr` | Called by the carrier. A missing or wrong `X-Signature` returns **401** and changes nothing. |

Status codes:
* 202 accepted;
* 401 bad key;
* 402 `INSUFFICIENT_BALANCE`;
* 422 validation errors: `INVALID_PHONE_NUMBER` (strict E.164, never "fixed"), `UNSUPPORTED_DESTINATION`, `IDEMPOTENCY_KEY_REUSED`, `BATCH_TOO_LARGE`.

```bash
curl -X POST localhost:8000/v1/messages -H 'X-API-Key: acme-test-key' -H 'Idempotency-Key: otp-42' \
     -H 'Content-Type: application/json' -d '{"to":"+8801711000001","from":"ACME","text":"Your OTP is 123456"}'
```

## Load test: output of one real run

Setup: 2 dispatcher processes, mock carrier with default failure rates (3% 503, 1% 400, 1%
timeout, 10% duplicate DLRs, 5% early DLRs), on a single machine. Full log:
[docs/load-test-output.txt](docs/load-test-output.txt).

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

How to read the report:
* **Rate.** The limiter runs at 48/s with a burst of 2. The carrier never saw more than 49
  submits in a second and returned no 429s.
* **Failures and refunds.** All 102 FAILED messages are the carrier's permanent 400s. None
  were retried, and each was refunded exactly once. No message ran out of retries.
* **Timeouts.** All 102 timeouts were retried with the same `message_id`. The idempotent mock
  deduped them.
* **OTP latency.** The 4 s OTP max is an OTP whose first attempt hit the simulated timeout.
  n=229 of 230, because one OTP got a permanent 400.
* **Leftovers.** After the run: 0 unapplied DLRs, 0 messages stuck in QUEUED/SUBMITTED, and
  230/230 webhooks delivered (some on retry).

## Tests (40, `backend/tests`)

| Required case | Tests |
|---|---|
| Encoding/segments incl. GSM-7 extension, Bangla and emoji | `test_encoding.py` (15 parametrized + price) |
| Idempotency: same request twice = one message and one charge | `test_idempotency_same_request_twice…`, `…concurrent_duplicates…`, `…different_body_is_an_error` |
| DLR before submit response; duplicate DLR | `test_dlr_before_submit_response…`, `test_duplicate_dlr_has_no_effect`, `test_late_conflicting_dlr_never_moves_status_back` |
| Concurrent sends never overdraw | `test_concurrent_sends_never_overdraw_the_balance` (40 parallel for 10 messages' worth), `test_batch_is_all_or_nothing…` |
| 429/503 retried, 400 not | `test_503_and_429_are_retried…`, `test_400_is_not_retried_and_is_refunded`, `test_gives_up_after_max_attempts…`, `test_timeout_is_retried…` |
| Bad or missing DLR signature → 401, nothing changes | `test_dlr_with_missing_or_wrong_signature…` (missing, wrong key, tampered body, empty) |
| Tenant isolation | `test_tenant_cannot_read_another_tenants_message` |
| Extras | crash/lease recovery, fair claim gives the OTP a slot behind 1,000 queued, validation, batch limits |

## Dashboard

Screenshots were taken during an in-app load test (4,000-message campaign + 1 OTP/s). GitHub shows
the dark versions when your GitHub theme is dark.

| Overview | Analytics |
|---|---|
| <picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/overview-dark.png"><img src="docs/screenshots/overview.png" alt="Overview"></picture> | <picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/analytics-dark.png"><img src="docs/screenshots/analytics.png" alt="Analytics"></picture> |
| **Messages** | **Message detail + history** |
| <picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/messages-dark.png"><img src="docs/screenshots/messages.png" alt="Messages"></picture> | <picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/detail-dark.png"><img src="docs/screenshots/detail.png" alt="Message detail"></picture> |
| **Send form with live price** | **In-app load test** |
| <picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/send-dark.png"><img src="docs/screenshots/send.png" alt="Send"></picture> | <picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/load-test-dark.png"><img src="docs/screenshots/load-test.png" alt="Load test"></picture> |

The dashboard has:
* an overview with live throughput against the 50/s limit, carrier counters and tenant balances;
* an analytics page: status over time (count or share), delivery vs failure rate, status mix,
  dispatch and DLR latency, delivery attempts, outcome and spend per tenant, and top errors,
  for 15 min to 7 days, per tenant;
* a message list with filters (tenant, status, date range) and paging;
* a detail page with the full event history;
* live updates over SSE, fed by Postgres `NOTIFY` and throttled to one refetch per second;
* a balance-invariant check per tenant;
* a send form that shows encoding, segments and price while you type;
* an in-app load test with live progress and a PASS/FAIL billing check;
* light and dark themes, and loading, empty and error states.

### Homepage (landing page)

The homepage (`/`) presents the gateway, and the console lives under `/dashboard`
(`/dashboard/messages`, `/dashboard/analytics`, `/dashboard/send`, `/dashboard/load-test`). The old
paths (`/messages`, `/welcome`, …) redirect. The landing page has an animated message loop from `POST`
to delivery receipt, the status lifecycle with its four outcomes, a fair-dispatch simulation
(campaign vs OTP under one token bucket), retry, idempotency and signature demos, the feature
list, a screenshot gallery, the load-test numbers and the API. It needs no backend data and
respects `prefers-reduced-motion`.

<picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/welcome-dark.png"><img src="docs/screenshots/welcome.png" alt="Homepage (landing page)"></picture>

## Assumptions and trade-offs

See also DESIGN.md.
* Money is integer micro-USD. The price is fixed when the message is accepted.
* `ACCEPTED → QUEUED` happens in the same transaction, because the row is the queue entry.
  Both states appear in the history.
* The mock carrier is idempotent on `message_id` by default (`CARRIER_IDEMPOTENT`). Setting
  it to `false` shows the duplicate-SMS risk described in DESIGN.md §1.
* The dashboard is an internal tool: it can see all tenants, through a server-side proxy that
  holds `ADMIN_KEY`.
* `RUN_WORKERS_IN_API=1` runs the dispatcher and the webhook loop inside the API process, for
  single-service free hosting.

## Not done / what I would improve with more time

* Bonus items not built: a second carrier with prefix routing and failover, scheduled
  messages, Prometheus metrics, templates. The webhook HMAC signature *is* built.
* Lease heartbeats, so a crashed worker's messages come back in about 5 s instead of 30 s.
* A reconciliation job for unmatched DLRs and for "timed out, then FAILED" messages.
* Weighted fair queuing and a reserved OTP share of the rate limit (see DESIGN.md §3).
* Keyset pagination, counter tables for dashboard counts, and partitioning of
  `messages`/`message_events`.
* Docker images were written but not built in my build environment (no registry access there).
  Everything was run and load-tested natively on Postgres 16 and Redis 7.
