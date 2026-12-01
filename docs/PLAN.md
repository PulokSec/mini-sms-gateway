# Strategic Plan — Mini SMS Gateway (DigiCloud Communications take-home)

Budget: 8–10 h of focused work, 5 calendar days. Rule from the brief that drives every
decision: **a partial solution that is correct beats a complete one that loses messages or
money.** So the order of work is: data model + billing → correctness (idempotency, DLR,
status) → throughput/fairness → dashboard → polish.

## 1. What is actually being graded

| Area | Weight | What "good" looks like |
|---|---|---|
| Correctness under failure | 25% | Idempotency keys, retries with backoff, no retry on 400, DLR before submit, duplicate DLR, forward-only status |
| Data model & billing | 20% | Ledger, `CHECK (balance >= 0)`, atomic conditional debit, unique constraints that make double charge impossible |
| Throughput & fairness | 15% | Global 50/s limit across workers, OTP p95 < few seconds during a 10k campaign |
| API, validation, isolation | 10% | Strict E.164, clear errors, 404 across tenants |
| Dashboard | 10% | List/filter, detail + history, live updates, balances, send form with live price |
| Tests | 10% | ≥ 7, covering the 7 listed cases |
| Design note / README | 10% | Honest answers, including what risk is left |

## 2. Architecture decisions (and why)

| Decision | Choice | Reason |
|---|---|---|
| Language | Python 3.12 + FastAPI, asyncio everywhere | Fastest to write correctly in 10 h; async handles the I/O-bound carrier calls |
| DB access | `asyncpg` + raw SQL | Transactions, row locks, advisory locks and `SKIP LOCKED` are visible in the code — easy to explain live |
| Queue | **PostgreSQL** (`messages` table + `FOR UPDATE SKIP LOCKED` + lease) | The message row *is* the job: enqueue is in the same transaction as the charge, so "accepted but not queued" cannot happen, and a crashed worker's lease simply expires |
| Rate limit | **Redis** token bucket (Lua, atomic) | One shared bucket across any number of worker processes = global 50/s |
| Live updates | Postgres `NOTIFY` → API → Server-Sent Events | Notifications are sent only on commit, so the UI never shows a status that was rolled back |
| Fairness | Per-tenant round-robin in the claim query (`LATERAL` per tenant) + priority | Each claim round gives every tenant with ready work a slot, so OTPs never wait behind a 10k campaign |
| Webhooks | Outbox table + separate webhook worker | A slow tenant endpoint cannot block dispatch |
| Money | Integer micro-units (1 USD = 1,000,000) | No float rounding |
| Frontend | Next.js + TypeScript + TanStack Query | Your daily stack; no UI kit (brief says no polish) |
| Migrations | Numbered SQL files + tiny runner | Transparent; no ORM magic |

### Services (docker compose)

```
postgres  redis  migrate(one-shot, runs SQL + seed)
api        :8000  FastAPI  (public API, /carrier/dlr, admin API, SSE)
worker  x2        dispatcher (claims → rate limit → carrier → result)
webhooks          tenant callback delivery with retries
carrier    :9000  mock carrier (+ a flaky tenant-webhook sink for demos)
dashboard  :3000  Next.js
```

### Status machine

`ACCEPTED → QUEUED → SUBMITTED → DELIVERED | UNDELIVERED | EXPIRED`, plus `FAILED`.
Each status has a rank; an update applies only if the new rank is higher → nothing moves back.
DLRs are written to a `dlr_inbox` first (unique on `carrier_id,status` → duplicates are no-ops)
and applied when the message with that `carrier_id` exists. The submit-result transaction
and the DLR transaction take the same advisory lock on the `carrier_id`, so an early DLR can
never slip between them.

## 3. Work plan (≈ 10 h)

| Step | Time | Output | Commit |
|---|---|---|---|
| 0 | 0.5 h | This plan, repo skeleton | `docs: plan` |
| 1 | 1 h | Mock carrier (all failure modes, HMAC DLR, `/stats`) | `feat(carrier)` |
| 2 | 1 h | Schema, constraints, seed, migration runner | `feat(db)` |
| 3 | 0.5 h | Encoding / segments / price (pure functions + tests) | `feat(encoding)` |
| 4 | 1.5 h | Send API, batch, idempotency, billing, isolation | `feat(api)` |
| 5 | 1.5 h | Dispatcher: fair claim, token bucket, retries, lease | `feat(worker)` |
| 6 | 1 h | DLR endpoint, inbox, forward-only status, webhooks | `feat(dlr)` |
| 7 | 1.5 h | Dashboard (list, detail, SSE, balances, send form) | `feat(dashboard)` |
| 8 | 0.5 h | Tests (≥ 7 required cases) | `test:` |
| 9 | 0.5 h | Load script + real run, README, DESIGN.md | `docs:` |

Cut line if time runs out (in this order): bonus items → dashboard polish → webhook HMAC.
Never cut: ledger, idempotency, DLR rules, global rate limit, tests.

## 4. Free hosting strategy

The reviewers run `docker compose up` locally — that is the real deliverable. A hosted demo is
a bonus that makes the review call smoother. Free tiers checked December 2026:

### Option A — recommended: one Oracle Cloud "Always Free" Arm VM

* Always Free Ampere A1 was **halved in mid-2026**: now 1,500 OCPU-hours and 9,000 GB-hours
  per month, i.e. one VM with **2 OCPU / 12 GB** running 24/7. Plenty for this stack.
* Run the exact same `docker-compose.yml` (all images are multi-arch: Postgres, Redis, Python,
  Node). Add Caddy in front for free HTTPS (`api.<your-domain>`, `dash.<your-domain>`), or use a
  free DuckDNS/nip.io hostname.
* Pros: identical to local, workers run 24/7, no command quotas, Postgres data persists.
* Cons: sign-up needs a card for verification; A1 capacity in popular regions can be "out of
  host capacity" — pick a less busy home region (e.g. Singapore/Mumbai/Jeddah for Dhaka latency).
  Stay within 2 OCPU / 12 GB total or Oracle disables the A1 instances.

Steps: create VM (Ubuntu 24.04 Arm) → open ports 80/443 in the security list *and* `iptables` →
install Docker → `git clone` → `cp .env.example .env` (set real secrets) → `docker compose up -d`
→ Caddy reverse proxy.

### Option B — all-managed free tiers (no VM to maintain)

| Piece | Free service | Limit that matters |
|---|---|---|
| Dashboard | Vercel (Next.js) | fine |
| Postgres | Neon free | prefer over Render Postgres, which **expires after 30 days** |
| Redis | Upstash free | **500K commands / month**; our limiter costs ~1 command per submit, so a 10k load test ≈ 10–15k commands — OK for demos, not for repeated load tests |
| API + worker + carrier | Render free web services | **spin down after 15 min idle (~1 min cold start)**, background workers are *not* free, so set `RUN_WORKERS_IN_API=1` to run the dispatcher inside the API process |

Option B is fine for a clickable demo but cold starts and the sleeping worker make the
fairness/latency story worse. Use A for anything you show live.

### Hosting checklist
- [ ] Never commit real secrets — `.env.example` only; set `DLR_SECRET`, `ADMIN_KEY`, API keys on the host.
- [ ] Put the hosted URL + demo API key in the README only if you are fine with reviewers sending real requests.
- [ ] Turn the load script off in hosted mode (or cap it) to stay inside free quotas.

## 5. Submission checklist (from the brief)
- [ ] Git repo with real step-by-step history
- [ ] README: setup, run, output of one real load run
- [ ] DESIGN.md (1–2 pages, 4 questions)
- [ ] Migrations + seed
- [ ] Assumptions & trade-offs, "what I'd improve"
- [ ] Complete AI transcript/session export (export this chat) + `docs/WORKFLOW.md`
- [ ] Be ready to live-change: add a 2nd carrier, change retry rules, explain any test
