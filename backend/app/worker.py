"""Dispatcher: claim fairly -> wait for a global token -> submit -> save result.

Run several copies (docker compose scales `worker`). They coordinate only through
Postgres (row locks + leases) and Redis (the token bucket).
"""
import asyncio
import random
import signal
import time

import asyncpg
import httpx
import redis.asyncio as redis

from . import config, core
from .db import get_pool
from .limiter import TokenBucket

# Fair claim. For EVERY tenant take up to $1 ready messages (LATERAL, one index range
# scan per tenant, SKIP LOCKED so workers never wait on each other), then interleave
# them round-robin (rn = 1 from every tenant first, then rn = 2 ...). A 10,000-message
# campaign therefore competes for the same slots as one OTP: each round, each tenant
# gets one. Tenant priority only breaks ties inside a round.
CLAIM_SQL = """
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
RETURNING m.id, m.tenant_id, m.to_number, m.sender, m.body, m.encoding, m.attempts, m.priority, m.price
"""

RETRYABLE = {429, 500, 502, 503, 504}


def backoff(attempt: int) -> float:
    # Exponential with jitter so retries from many messages do not arrive in lock-step.
    return min(config.BACKOFF_CAP, config.BACKOFF_BASE * 2 ** (attempt - 1)) * random.uniform(0.5, 1.0)


class Dispatcher:
    def __init__(self, pool: asyncpg.Pool, http: httpx.AsyncClient | None = None,
                 limiter: TokenBucket | None = None, worker_id: str | None = None):
        self.pool = pool
        self.http = http or httpx.AsyncClient(timeout=config.CARRIER_TIMEOUT)
        self.limiter = limiter or TokenBucket(redis.from_url(config.REDIS_URL), "carrier:default:bucket",
                                              config.CARRIER_RATE, config.CARRIER_BURST)
        self.worker_id = worker_id or config.WORKER_ID
        self.inflight = asyncio.Semaphore(config.MAX_INFLIGHT)
        self.tasks: set[asyncio.Task] = set()
        self.stopping = False

    async def claim(self, n: int):
        return await self.pool.fetch(CLAIM_SQL, n, config.LEASE_SECONDS, self.worker_id)

    async def run(self) -> None:
        print(f"dispatcher {self.worker_id} started (rate={config.CARRIER_RATE}/s)", flush=True)
        while not self.stopping:
            batch = await self.claim(config.CLAIM_BATCH)
            if not batch:
                await asyncio.sleep(0.05)
                continue
            batch = sorted(batch, key=lambda m: -m["priority"])
            for i, msg in enumerate(batch):
                if self.stopping:
                    await self.release([m["id"] for m in batch[i:]])
                    break
                await self.limiter.acquire()          # global 50/s across all workers
                await self.inflight.acquire()
                t = asyncio.create_task(self.process(msg))
                self.tasks.add(t)
                t.add_done_callback(self._done)
        if self.tasks:
            await asyncio.gather(*self.tasks, return_exceptions=True)

    def _done(self, t: asyncio.Task) -> None:
        self.tasks.discard(t)
        self.inflight.release()
        if not t.cancelled() and t.exception():
            print("process error:", repr(t.exception()), flush=True)

    async def release(self, ids) -> None:
        """Graceful shutdown: hand back claimed-but-unsent messages immediately."""
        await self.pool.execute(
            "UPDATE messages SET locked_until = NULL, locked_by = NULL, attempts = attempts - 1 "
            "WHERE id = ANY($1::uuid[]) AND locked_by = $2 AND status = 'QUEUED'", ids, self.worker_id)

    # ------------------------------------------------------------------ one submit
    async def process(self, msg) -> None:
        payload = {"message_id": str(msg["id"]), "to": msg["to_number"], "from": msg["sender"],
                   "text": msg["body"], "encoding": msg["encoding"]}
        started = time.monotonic()
        status_code, outcome, carrier_id = None, None, None
        try:
            r = await self.http.post(f"{config.CARRIER_URL}/submit", json=payload, timeout=config.CARRIER_TIMEOUT)
            status_code = r.status_code
            if r.status_code == 200:
                carrier_id, outcome = r.json()["carrier_id"], "accepted"
            elif r.status_code in RETRYABLE:
                outcome = "retryable"
            else:
                outcome = "permanent"
        except httpx.TimeoutException:
            outcome = "timeout"     # the carrier MAY have accepted it - see DESIGN.md
        except httpx.HTTPError as e:
            outcome = "network"     # connection refused etc.: nothing was accepted
            status_code = type(e).__name__
        attempt = {"attempt": msg["attempts"], "outcome": outcome, "http_status": status_code,
                   "latency_ms": int((time.monotonic() - started) * 1000), "worker": self.worker_id}
        if outcome == "accepted":
            await self.on_accepted(msg, carrier_id, attempt)
        elif outcome == "permanent":
            await self.on_failed(msg, attempt, f"carrier rejected: {status_code}")
        else:
            await self.on_retryable(msg, attempt)

    async def on_accepted(self, msg, carrier_id: str, attempt: dict) -> None:
        async with self.pool.acquire() as conn, conn.transaction():
            await core.lock_carrier_id(conn, carrier_id)
            await core.add_event(conn, msg["id"], msg["tenant_id"], "ATTEMPT", detail={**attempt, "carrier_id": carrier_id})
            await core.transition(conn, msg["id"], core.SUBMITTED, carrier_id=carrier_id,
                                  detail={"carrier_id": carrier_id}, allowed_from=[core.ACCEPTED, core.QUEUED])
            # A DLR that beat this response is waiting in the inbox: apply it now.
            await core.apply_pending_dlrs(conn, carrier_id)

    async def on_failed(self, msg, attempt: dict, reason: str) -> None:
        async with self.pool.acquire() as conn, conn.transaction():
            await core.add_event(conn, msg["id"], msg["tenant_id"], "ATTEMPT", detail=attempt)
            await conn.execute("UPDATE messages SET last_error = $2 WHERE id = $1", msg["id"], reason)
            # FAILED only from QUEUED: a message the carrier already accepted can never fail.
            await core.transition(conn, msg["id"], core.FAILED, detail={"reason": reason},
                                  allowed_from=[core.ACCEPTED, core.QUEUED])

    async def on_retryable(self, msg, attempt: dict) -> None:
        if msg["attempts"] >= config.MAX_ATTEMPTS:
            await self.on_failed(msg, attempt, f"no more retries after {msg['attempts']} attempts "
                                               f"(last: {attempt['outcome']} {attempt['http_status']})")
            return
        delay = backoff(msg["attempts"])
        async with self.pool.acquire() as conn, conn.transaction():
            await core.add_event(conn, msg["id"], msg["tenant_id"], "ATTEMPT", detail=attempt)
            updated = await conn.fetchval(
                """UPDATE messages SET next_attempt_at = now() + make_interval(secs => $2),
                          locked_until = NULL, locked_by = NULL, last_error = $3, updated_at = now()
                    WHERE id = $1 AND status = 'QUEUED' AND locked_by = $4 RETURNING id""",
                msg["id"], delay, f"{attempt['outcome']} {attempt['http_status']}", self.worker_id)
            if updated:
                await core.add_event(conn, msg["id"], msg["tenant_id"], "RETRY_SCHEDULED",
                                     detail={"in_seconds": round(delay, 2), "next_attempt": msg["attempts"] + 1})


async def main() -> None:
    pool = await get_pool()
    d = Dispatcher(pool)
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGTERM, signal.SIGINT):
        loop.add_signal_handler(sig, lambda: setattr(d, "stopping", True))
    await d.run()
    print("dispatcher stopped cleanly", flush=True)


if __name__ == "__main__":
    asyncio.run(main())
