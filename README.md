# Mini SMS Gateway

A multi-tenant SMS gateway (a small CPaaS). Tenants send SMS through a REST API. The gateway
charges a prepaid balance, queues the messages in Postgres, and sends them to an unreliable
carrier. Every tenant shares one global limit of 50 msg/s and gets a fair share of it. Delivery
receipts are signed and verified, and tenants get signed webhooks for final statuses. Everything
can be watched live in an operations console.

<picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/welcome-dark.png"><img src="docs/screenshots/welcome.png" alt="Mini SMS Gateway homepage"></picture>

**Stack:** Python 3.12 · FastAPI · asyncpg · PostgreSQL 16 (state *and* queue) · Valkey/Redis 7+
(global token bucket) · Next.js 16 · TypeScript · TanStack Query · Docker Compose.

## Contents

* [Key features](#key-features)
* [Architecture](#architecture)
* [Installation](#installation)
  * [Option A: Docker (recommended)](#option-a-docker-recommended)
  * [Option B: run natively, without Docker](#option-b-run-natively-without-docker)
  * [Troubleshooting](#troubleshooting)
  * [Hosting on Render (free tier)](#hosting-on-render-free-tier)
* [Configuration](#configuration)
* [Using the API](#using-the-api)
* [Dashboard](#dashboard)
* [Tests](#tests)
* [Load test](#load-test)
* [Project structure](#project-structure)
* [Limitations and drawbacks](#limitations-and-drawbacks)
* [Future improvements](#future-improvements)
* [Further reading](#further-reading)

## Key features

**Sending and billing**
* **Multi-tenant API keys.** Keys are stored only as SHA-256 hashes. A tenant can never see
  another tenant's data; asking for another tenant's message returns `404`.
* **Single and batch sends.** A batch takes up to 1,000 messages and is all-or-nothing. Errors
  for single messages point at the failing field, and batch errors also give the item's `index`.
* **Idempotency.** With an `Idempotency-Key`, sending the same request again returns the first
  response, even when both arrive at the same moment. The same key with a different body returns
  `422`.
* **Prepaid billing in integer micro-USD.** The message is charged when it is accepted, in the
  same transaction that queues it. `CHECK (balance >= 0)` means the balance can never go below
  zero, and every charge and refund is written to a ledger.
* **Refund once.** `FAILED` messages are refunded exactly once (`UNIQUE (message_id, kind)`).
* **GSM-7 and UCS-2.** Extension characters count as 2. Bangla and emoji switch the message to
  UCS-2. Segment count and price are computed per destination prefix, and unpriced destinations
  are rejected.
* **Strict E.164 validation.** Phone numbers are never "fixed" for you, and error codes are clear.

**Dispatch and delivery**
* **Postgres is the queue.** The message row *is* the job. Workers claim rows with
  `FOR UPDATE SKIP LOCKED` and a 30 s lease, so a crashed worker's messages are picked up again.
* **One global rate limit.** A Redis/Valkey token bucket (an atomic Lua script) set to 48/s plus
  a burst of 2 is shared by every dispatcher, so the carrier never sees more than 50 submits in
  any second.
* **Fair dispatch.** Workers claim small batches, taking tenants in turn, so an OTP never waits
  behind a 10,000-message campaign.
* **Retries with backoff.** 429, 5xx and timeouts are retried with jittered exponential backoff,
  always with the same `message_id`, up to 6 attempts. A `400` is permanent and is never retried.
* **Forward-only statuses.** `ACCEPTED → QUEUED → SUBMITTED → DELIVERED / UNDELIVERED / EXPIRED /
  FAILED`. A late or duplicate event can't move a message back, and every change is stored in
  the message's event history.
* **Signed delivery receipts (DLRs).** A missing or wrong `X-Signature` returns `401` and changes
  nothing. DLRs that arrive early (before the submit response) or twice are handled through an
  inbox table.
* **Tenant webhooks.** Final statuses go to the tenant's callback from a transactional outbox,
  signed with HMAC-SHA256 and retried separately from dispatch.

**Operations console**
* **Homepage.** An animated product tour.
* **Live dashboard.** Updates over SSE, fed by Postgres `NOTIFY`: overview, messages, message
  detail with full history, analytics, a send form with a live price estimate, and an in-app
  load test.
* **Analytics.** Status over time, delivery vs failure rate, latency, delivery attempts,
  outcome and spend per tenant, and top errors, for windows from 15 minutes to 7 days.
* **Ledger check per tenant.** The console checks that `balance = opening − ledger` for each
  tenant.

**Quality**
* 40 automated tests, including concurrency, crash recovery and DLR race cases.
* A reproducible load test (10k campaign + 1 OTP/s) that ends with a PASS/FAIL billing check.
* The whole stack starts with one command (`docker compose up --build`).

## Architecture

```mermaid
flowchart LR
  T[Tenant app] -- "POST /v1/messages<br/>X-API-Key, Idempotency-Key" --> API
  subgraph Gateway
    API[FastAPI API<br/>validate · price · charge]
    PG[(PostgreSQL<br/>messages = queue<br/>ledger · events · outbox)]
    W1[Dispatcher 1]
    W2[Dispatcher 2]
    R[(Valkey<br/>token bucket 48/s + 2)]
    WH[Webhook sender]
  end
  API -- "one tx: charge + enqueue" --> PG
  PG -- "SKIP LOCKED claim + lease" --> W1 & W2
  W1 & W2 -- "take token" --> R
  W1 & W2 -- "submit (retry on 429/5xx/timeout)" --> C[Carrier<br/>≤ 50 msg/s]
  C -- "signed DLR" --> API
  PG -- "outbox" --> WH -- "signed callback" --> T
  PG -- "NOTIFY → SSE" --> D[Next.js console]
```

| Service (compose) | What it does | Port |
|---|---|---|
| `api` | FastAPI: tenant API, DLR endpoint, admin API for the console, SSE stream | 8000 |
| `worker` ×2 | Dispatchers: claim, rate-limit, submit, retry | – |
| `webhooks` | Delivers tenant callbacks from the outbox | – |
| `carrier` | Mock carrier with failure injection, DLRs and a flaky tenant webhook sink | 9000 |
| `dashboard` | Next.js console. Its server-side proxy holds `ADMIN_KEY`, so the key never reaches the browser | 3000 |
| `postgres` | State, queue, ledger, event history, outbox | 5432 |
| `redis` | Valkey 8: only the global token bucket | – |
| `migrate` | Applies the schema and seed data on every start (safe to re-run) | – |

Transactions, locks and the four design questions are covered in [DESIGN.md](DESIGN.md).

## Installation

### Option A: Docker (recommended)

**Prerequisites**
* Docker Desktop (Windows/macOS) or Docker Engine (Linux) with **Compose v2**.
* About 4 GB of free RAM for the build and 2 GB to run.
* Free ports **3000**, **8000**, **9000** and **5432**.

**Steps**

```bash
# 1. Get the code
git clone https://github.com/PulokSec/mini-sms-gateway.git
cd mini-sms-gateway

# 2. Optional: copy the env file (the defaults work locally; change them for any shared host)
cp .env.example .env             # Windows PowerShell: Copy-Item .env.example .env

# 3. Build and start everything (add -d to run in the background)
docker compose up --build
```

The first build takes a few minutes. The stack is ready when `api` reports healthy and the
dashboard answers:

| What | URL |
|---|---|
| Homepage (product tour) | http://localhost:3000 |
| Operations console | http://localhost:3000/dashboard |
| Gateway API + OpenAPI docs | http://localhost:8000/docs |
| Mock carrier stats | http://localhost:9000/stats |

**4. Check that it works.** Send a message, then open it in the console:

```bash
curl -X POST localhost:8000/v1/messages \
  -H 'X-API-Key: acme-test-key' -H 'Content-Type: application/json' \
  -d '{"to":"+8801711000001","from":"ACME","text":"Hello from the gateway"}'
# → 202 {"id":"…","status":"ACCEPTED","encoding":"GSM7","segments":1,"price":3500}
```

Within a few seconds the message moves to `DELIVERED` (or one of the other final statuses) at
http://localhost:3000/dashboard/messages.

**5. Optional: run the tests and the load test**

```bash
docker compose run --rm tests      # 40 tests, in a separate sms_test database
docker compose run --rm loadtest   # 10k campaign + 1 OTP/s; prints the report shown below
```

You can also start a load test from the console (**Load test** page), with presets from 100
to 10,000 messages.

**Stopping and resetting**

```bash
docker compose down        # stop; the data stays in the pgdata volume
docker compose down -v     # stop and delete all data (balances, messages)
```

**Seed data.** It is applied on every start, so the API keys always match `.env`:

| Tenant | API key | Opening balance | Notes |
|---|---|---|---|
| `acme` (Acme Bank) | `acme-test-key` | $100.00 | priority 10; webhook → the mock's flaky sink |
| `shopfast` (ShopFast) | `shopfast-test-key` | $200.00 | |

Prices per segment: `+880` Bangladesh $0.0035 · `+971` UAE $0.025 · `+44` UK $0.04. Any other
destination is rejected with `UNSUPPORTED_DESTINATION`.

### Option B: run natively, without Docker

**Prerequisites:** Python 3.12+, Node.js 20+, PostgreSQL 16+, and Redis 7+ or Valkey. Redis 7
is required: the limiter's Lua script calls `TIME` before writing.

1. **Create the database role and databases** (as the Postgres superuser):
   ```sql
   CREATE ROLE sms LOGIN PASSWORD 'sms' CREATEDB;
   CREATE DATABASE sms OWNER sms;
   CREATE DATABASE sms_test OWNER sms;
   ```
2. **Install the backend and apply the schema and seed data:**
   ```bash
   python -m venv .venv
   . .venv/bin/activate            # Windows: .venv\Scripts\activate
   pip install -r backend/requirements.txt -r carrier/requirements.txt
   cd backend && python -m app.migrate
   ```
3. **Start each process in its own terminal** (from `backend/`, with the venv active):
   ```bash
   uvicorn app.main:app --port 8000
   WORKER_ID=w1 python -m app.worker        # PowerShell: $env:WORKER_ID="w1"; python -m app.worker
   WORKER_ID=w2 python -m app.worker
   python -m app.webhooks
   ```
   To run fewer processes, start the API with `RUN_WORKERS_IN_API=1` and skip the worker and
   webhook processes.
4. **Start the mock carrier** (from `carrier/`):
   ```bash
   GATEWAY_URL=http://localhost:8000 uvicorn main:app --port 9000
   ```
5. **Start the dashboard** (from `dashboard/`):
   ```bash
   npm ci
   API_URL=http://localhost:8000 ADMIN_KEY=dev-admin-key npm run dev
   ```
6. **Run the tests** (from `backend/`):
   ```bash
   DATABASE_URL=postgresql://sms:sms@localhost:5432/sms_test pytest -q
   ```

### Troubleshooting

| Symptom | Fix |
|---|---|
| `port is already allocated` on 5432 | A local Postgres is running. Stop it (Windows, admin: `Stop-Service postgresql-x64-<version>`; Linux: `sudo systemctl stop postgresql`), or change the mapping in `docker-compose.yml` to `"5433:5432"`. |
| Docker Desktop crashes during the dashboard build | Give Docker more memory (Settings → Resources). The build is already capped at 2 workers in `dashboard/next.config.ts`. |
| `docker: command not found` right after installing Docker Desktop | Open a new terminal so the updated `PATH` is loaded. |
| Windows: WSL errors when Docker starts | Run `wsl --update` and restart. Docker Desktop needs WSL 2. |
| Messages stay `QUEUED` | Check that `worker` and `redis` are running: `docker compose ps`, then `docker compose logs worker`. |
| Dashboard shows "Offline" | The API is down, or `API_URL`/`ADMIN_KEY` in the dashboard environment don't match the API. |

### Hosting on Render (free tier)

`render.yaml` is a Render Blueprint: Postgres, Key Value (Valkey), and three Docker web services
(API, mock carrier, dashboard), all on the free plan. Live demo:

* Dashboard: https://sms-gateway-dashboard-2093.onrender.com
* API: https://sms-gateway-api-zywl.onrender.com (`/healthz`)
* Mock carrier: https://sms-gateway-carrier.onrender.com (`/stats`)

How it differs from Docker Compose:

* Render has no free background workers, so `RUN_WORKERS_IN_API=1` runs the dispatcher and
  webhook loop inside the API process, and `MIGRATE_ON_START=1` runs migrations before uvicorn.
* Free services can't receive private-network traffic, so they reach each other over their public
  URLs. `CARRIER_URL`, `ACME_CALLBACK_URL`, `GATEWAY_URL` and `API_URL` are `sync: false`: set
  them on each service's Environment page after the first deploy (Render adds a random suffix to
  a service URL when the name is taken).
* Secrets (`ADMIN_KEY`, `DLR_SECRET`, tenant API keys, ...) are generated by Render, so they are
  not the `*-test-key` defaults. Read them from the API service's Environment page.
* Free services sleep after 15 minutes idle (about a minute to wake), and the free Postgres
  expires after 30 days. If the carrier is asleep, the first messages can fail after retries.

## Configuration

Set these in `.env` (Docker) or in the process environment. The defaults are meant for local
development only. **Change every secret before you share or host the stack.**

| Variable | Default | Used by | Meaning |
|---|---|---|---|
| `ADMIN_KEY` | `dev-admin-key` | api, dashboard | Key for `/admin/*`. The dashboard proxy sends it server-side. |
| `DLR_SECRET` | `dev-dlr-secret` | api, carrier | HMAC secret for delivery receipts |
| `WEBHOOK_SECRET` | `dev-webhook-secret` | webhooks | HMAC secret for tenant callbacks |
| `ACME_API_KEY`, `SHOPFAST_API_KEY` | `acme-test-key`, `shopfast-test-key` | migrate | Seeded tenant keys (stored hashed) |
| `DATABASE_URL` | `postgresql://sms:sms@localhost:5432/sms` | backend | Postgres connection |
| `REDIS_URL` | `redis://localhost:6379/0` | backend | Token bucket store |
| `CARRIER_URL` | `http://localhost:9000` | worker | Carrier base URL |
| `CARRIER_RATE` / `CARRIER_BURST` | `48` / `2` | worker | Global token bucket (rate·1 s + burst ≤ 50) |
| `MAX_ATTEMPTS` | `6` | worker | Submit attempts before giving up |
| `BACKOFF_BASE` / `BACKOFF_CAP` | `0.5` / `30` s | worker | Exponential backoff with jitter |
| `CLAIM_BATCH` / `LEASE_SECONDS` | `8` / `30` | worker | Claim size (fairness) and crash lease |
| `MAX_INFLIGHT` | `64` | worker | Concurrent carrier requests per worker |
| `WEBHOOK_MAX_ATTEMPTS` | `8` | webhooks | Callback retries |
| `RUN_WORKERS_IN_API` | `0` | api | `1` runs the dispatcher and webhook loop inside the API (single-service hosting) |
| `API_URL` | `http://localhost:8000` | dashboard | Where the console proxy sends requests |

The mock carrier's failure rates can be changed too: `CARRIER_P_503` (0.03), `CARRIER_P_400`
(0.01), `CARRIER_P_TIMEOUT` (0.01), `CARRIER_P_DLR_DUPLICATE` (0.10), `CARRIER_P_DLR_EARLY`
(0.05), `SINK_P_FAIL` (0.2), and `CARRIER_IDEMPOTENT` (`true`; set it to `false` to see the
duplicate-SMS risk described in DESIGN.md §1).

## Using the API

All `/v1` calls need `X-API-Key`. Every error has the same shape:
`{"error": {"code": "...", "message": "...", "field"?, "index"?}}`.

| Method | Path | Notes |
|---|---|---|
| POST | `/v1/messages` | `{to, from, text, client_ref?}` → **202** `{id, status: "ACCEPTED", encoding, segments, price}`. Optional `Idempotency-Key`. |
| POST | `/v1/messages/batch` | `{messages: [...]}`, up to 1,000, all-or-nothing. Item errors include `index`. |
| GET | `/v1/messages` | Filters: `status`, `from`, `to` (ISO dates), `client_ref`, `limit`, `offset` |
| GET | `/v1/messages/{id}` | Includes `events` (full history). Another tenant's message returns **404**. |
| GET | `/v1/balance` | `balance`, `opening_balance`, `ledger_sum`, `consistent` |
| GET | `/v1/ledger` | Every CHARGE (+) and REFUND (−) |
| PUT | `/v1/webhook` | `{url}`: set the callback for final statuses |
| POST | `/carrier/dlr` | Called by the carrier. A missing or wrong `X-Signature` returns **401** and changes nothing. |

Status codes:
* **202** accepted;
* **401** bad or missing key;
* **402** `INSUFFICIENT_BALANCE`;
* **422** validation errors: `INVALID_PHONE_NUMBER`, `UNSUPPORTED_DESTINATION`,
  `IDEMPOTENCY_KEY_REUSED`, `BATCH_TOO_LARGE`.

```bash
# Idempotent send: run it twice and you still get one message and one charge
curl -X POST localhost:8000/v1/messages -H 'X-API-Key: acme-test-key' -H 'Idempotency-Key: otp-42' \
     -H 'Content-Type: application/json' -d '{"to":"+8801711000001","from":"ACME","text":"Your OTP is 123456"}'

# Balance and ledger
curl localhost:8000/v1/balance -H 'X-API-Key: acme-test-key'
```

**Webhooks.** After `PUT /v1/webhook {"url": "https://you.example/callback"}`, every final
status is POSTed to your URL. The body is
`{message_id, client_ref, status, to, segments, price, final_at}`. The headers are
`X-Signature` (hex HMAC-SHA256 of the raw body, keyed with `WEBHOOK_SECRET`) and `X-Delivery-Id`.
Delivery is at-least-once, so dedupe on `X-Delivery-Id` or `message_id`.

## Dashboard

The homepage (`/`) is a product tour. It has:
* an animated loop that follows a message from `POST` to delivery receipt;
* the status lifecycle with its four outcomes;
* a fair-dispatch simulation (a campaign and OTPs under one token bucket);
* retry, idempotency and signature demos;
* the feature list, a screenshot gallery, the load-test numbers and the API.

The operations console is under `/dashboard`. The old paths (`/messages`, …) redirect there.

Screenshots were taken during an in-app load test. GitHub shows the dark versions when your
GitHub theme is dark.

| Overview | Analytics |
|---|---|
| <picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/overview-dark.png"><img src="docs/screenshots/overview.png" alt="Overview"></picture> | <picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/analytics-dark.png"><img src="docs/screenshots/analytics.png" alt="Analytics"></picture> |
| **Messages** | **Message detail + history** |
| <picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/messages-dark.png"><img src="docs/screenshots/messages.png" alt="Messages"></picture> | <picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/detail-dark.png"><img src="docs/screenshots/detail.png" alt="Message detail"></picture> |
| **Send form with live price** | **In-app load test** |
| <picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/send-dark.png"><img src="docs/screenshots/send.png" alt="Send"></picture> | <picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/load-test-dark.png"><img src="docs/screenshots/load-test.png" alt="Load test"></picture> |

| Page | Path | What it shows |
|---|---|---|
| Overview | `/dashboard` | Live throughput vs the 50/s limit, carrier counters, tenant balances with the ledger check, recent messages |
| Messages | `/dashboard/messages` | Filters (tenant, status, date range), paging, live updates |
| Message detail | `/dashboard/messages/{id}` | Every status change, attempt, DLR, refund and webhook, with its payload |
| Analytics | `/dashboard/analytics` | Status over time (count or share), delivery vs failure rate, status mix, latency, attempts, per-tenant outcome and spend, top errors |
| Send | `/dashboard/send` | Encoding, segments and price as you type, through the real send path |
| Load test | `/dashboard/load-test` | Runs the load-test scenario from the browser with live progress and a PASS/FAIL report |

Live updates use one SSE connection per open console, and refetches are limited to one per
second. The console has light and dark themes, plus loading, empty and error states.

## Tests

40 tests in `backend/tests`, run against a separate `sms_test` database:

| Required case | Tests |
|---|---|
| Encoding/segments incl. GSM-7 extension, Bangla and emoji | `test_encoding.py` (15 parametrized + price) |
| Idempotency: same request twice = one message and one charge | `test_idempotency_same_request_twice…`, `…concurrent_duplicates…`, `…different_body_is_an_error` |
| DLR before submit response; duplicate DLR | `test_dlr_before_submit_response…`, `test_duplicate_dlr_has_no_effect`, `test_late_conflicting_dlr_never_moves_status_back` |
| Concurrent sends never overdraw | `test_concurrent_sends_never_overdraw_the_balance` (40 parallel for 10 messages' worth), `test_batch_is_all_or_nothing…` |
| 429/503 retried, 400 not | `test_503_and_429_are_retried…`, `test_400_is_not_retried_and_is_refunded`, `test_gives_up_after_max_attempts…`, `test_timeout_is_retried…` |
| Bad or missing DLR signature → 401, nothing changes | `test_dlr_with_missing_or_wrong_signature…` (missing, wrong key, tampered body, empty) |
| Tenant isolation | `test_tenant_cannot_read_another_tenants_message` |
| Console endpoints | load test: admin key required, parameter limits, one run at a time · throughput · analytics per tenant and range |
| Extras | crash/lease recovery, fair claim gives the OTP a slot behind 1,000 queued, validation, batch limits |

## Load test

`docker compose run --rm loadtest` (or `python scripts/load_test.py --api … --carrier …
--batches 10 --batch-size 1000`) sends a 10,000-message ShopFast campaign while Acme sends one
OTP per second. It then waits until every message is final and checks the billing.

One real run: 2 dispatchers, the mock carrier's default failure rates, one machine. Full log:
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
* **Rate.** The carrier never saw more than 49 submits in one second and returned no 429s.
* **Failures and refunds.** All 102 FAILED messages are the carrier's permanent 400s. None were
  retried, and each was refunded exactly once.
* **Timeouts.** All 102 timeouts were retried with the same `message_id`, and the idempotent
  mock deduped them.
* **OTP latency.** The 4 s max is an OTP whose first attempt hit the simulated timeout. n=229 of
  230, because one OTP got a permanent 400.
* **Leftovers.** After the run there were 0 unapplied DLRs, 0 stuck messages, and 230/230
  webhooks delivered (some on retry).

## Project structure

```
backend/
  app/
    main.py          API: /v1 tenant API, /carrier/dlr, /admin console API, SSE
    core.py          charge, transition (forward-only), refund, DLR inbox, webhook outbox
    worker.py        dispatcher: claim (fair, SKIP LOCKED), rate limit, submit, retry
    limiter.py       global token bucket (Lua on Valkey/Redis)
    encoding.py      GSM-7 / UCS-2 detection and segment counting
    validation.py    E.164, pricing, request validation
    webhooks.py      outbox delivery with HMAC signatures
    loadtest.py      in-app load test (same scenario as scripts/load_test.py)
    migrate.py       schema + seed (idempotent)
  migrations/001_schema.sql
  tests/             40 pytest tests
carrier/main.py      mock carrier: failure injection, DLRs, flaky webhook sink, /stats
dashboard/
  app/page.tsx       homepage (product tour, app/_landing/)
  app/dashboard/     console pages: overview, messages, analytics, send, load-test
  app/api/admin/     server-side proxy that adds ADMIN_KEY
  lib/               API client and types, live SSE updates
scripts/load_test.py command-line load test
docs/                plan, build workflow, transcripts, load-test output, screenshots
```

## Limitations and drawbacks

These are known trade-offs of the current design. Most are deliberate for the scope of this
project.

* **Duplicate SMS are possible.** Submits to the carrier are at-least-once. If a worker crashes
  after the carrier accepts but before the result is saved, the message is sent again with the
  same `message_id`. That is safe only if the carrier dedupes on `message_id`, as the mock does
  by default (see DESIGN.md §1).
* **One carrier, one ceiling.** All traffic goes to a single carrier capped at 50 msg/s. There
  is no routing by prefix, no failover and no second carrier, so total throughput can't go
  above 50/s.
* **Postgres as the queue has limits.** Claims poll the table, and each message costs about
  10–15 writes (status updates, events, ledger). This is comfortable at tens to a few hundred
  msg/s, but not at thousands (see DESIGN.md §4).
* **Fairness is plain round-robin.** There are no weights, no per-tenant rate caps, and no
  reserved share for OTP traffic. With many busy tenants, OTP latency grows by about 1 s per 50
  tenants.
* **Slow crash recovery.** There are no lease heartbeats, so a crashed worker's messages wait
  until the 30 s lease expires.
* **No reconciliation job.** DLRs that never match a message, and messages that timed out and
  were then marked FAILED, are only recorded. Nothing reconciles them automatically.
* **The console is single-admin.** It sees all tenants through one shared `ADMIN_KEY`. There
  are no user accounts, roles or audit log, and it is not meant to be exposed publicly as it is.
* **No key management.** Tenants and their keys come from seed data. There is no API to create
  tenants, rotate keys or top up balances.
* **Prices are fixed.** Three prefixes (BD, UAE, UK) at one price each. Prices can't be changed
  at runtime, and there are no time-based rates or currency conversion.
* **Segment-split edge case.** The segment counter ignores the rule that a split must not break
  a surrogate pair or a GSM escape sequence.
* **Scaling the reads.** Message lists use offset pagination, and dashboard counts use
  `count(*) … GROUP BY status`. Both slow down on very large tables.
* **Missing features.** Scheduled messages, templates, opt-out/STOP handling, sender-ID
  registration, MMS and inbound SMS are not implemented.
* **Missing operations tooling.** There are no Prometheus/OpenTelemetry metrics, no CI
  pipeline, no backups, and no production hosting config. The load test ran on one machine.

## Future improvements

Roughly in priority order:

1. **Multiple carriers.** A token bucket per carrier (the bucket key is already per carrier),
   routing by prefix and cost, health checks and automatic failover.
2. **Better fairness.** Weighted fair queuing per tenant or traffic class, a reserved share of
   the bucket for OTP/transactional traffic, and per-tenant rate caps.
3. **Faster recovery and reconciliation.** Lease heartbeats (recovery in about 5 s instead of
   30 s) and a reconciliation job for unmatched DLRs and timed-out-then-FAILED messages.
4. **A dispatch queue for higher throughput.** Move dispatch to Redis Streams or Kafka and keep
   Postgres for state and money. Batch result writes, partition `messages`/`message_events` by
   day, and add pgbouncer.
5. **Cheaper reads.** Keyset pagination, counter tables per tenant and status, and per-second
   aggregated live events instead of one event per message.
6. **Observability.** Prometheus metrics (queue depth, submit rate, retries, DLR lag), tracing
   with OpenTelemetry, alerting.
7. **Tenant self-service and security.** An admin API for tenants, key rotation and top-ups.
   Console login (SSO) with roles and an audit log. Secrets from a vault.
8. **Product features.** Scheduled messages, templates, opt-out lists, sender-ID management,
   inbound SMS.
9. **Delivery pipeline.** GitHub Actions to run the tests and build the images, and a hosted
   demo (docs/PLAN.md recommends one Oracle Cloud Always Free VM running the same compose file).

## Further reading

* [DESIGN.md](DESIGN.md): data model, transactions and locks, and the four design questions:
  duplicate SMS after a crash, at-least-once vs exactly-once, fairness with 50 tenants, and what
  breaks first at 1,000 msg/s.
* [docs/PROJECT-WALKTHROUGH.md](docs/PROJECT-WALKTHROUGH.md): SMPP basics, requirements and approach, schema, key code, sending, errors, billing, drawbacks and improvements.
* [docs/PLAN.md](docs/PLAN.md): plan and free-hosting options.
* [docs/WORKFLOW.md](docs/WORKFLOW.md): how it was built, step by step.
* [docs/transcripts.md](docs/transcripts.md): the development chat log.
