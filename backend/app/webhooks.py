"""Tenant callback delivery from the webhook_deliveries outbox.

Separate process with its own HTTP client and short timeouts: a slow or broken tenant
endpoint only delays its own callbacks, never message dispatch.
"""
import asyncio
import hashlib
import hmac
import json
import random

import asyncpg
import httpx

from . import config, core
from .db import get_pool

CLAIM = """
UPDATE webhook_deliveries w SET locked_until = now() + interval '30 seconds', attempts = w.attempts + 1
 WHERE w.id IN (SELECT id FROM webhook_deliveries
                 WHERE delivered_at IS NULL AND dead_at IS NULL AND next_attempt_at <= now()
                   AND (locked_until IS NULL OR locked_until < now())
                 ORDER BY next_attempt_at LIMIT 50 FOR UPDATE SKIP LOCKED)
RETURNING w.*
"""


def sign(body: bytes) -> str:
    return hmac.new(config.WEBHOOK_SECRET.encode(), body, hashlib.sha256).hexdigest()


async def deliver(pool: asyncpg.Pool, http: httpx.AsyncClient, w) -> None:
    body = json.dumps(w["payload"], separators=(",", ":")).encode()
    error = None
    try:
        r = await http.post(w["url"], content=body, timeout=config.WEBHOOK_TIMEOUT,
                            headers={"Content-Type": "application/json", "X-Signature": sign(body),
                                     "X-Delivery-Id": str(w["id"])})
        if r.status_code >= 300:
            error = f"HTTP {r.status_code}"
    except httpx.HTTPError as e:
        error = type(e).__name__
    async with pool.acquire() as conn, conn.transaction():
        if error is None:
            await conn.execute("UPDATE webhook_deliveries SET delivered_at = now(), locked_until = NULL WHERE id = $1", w["id"])
            await core.add_event(conn, w["message_id"], w["tenant_id"], "WEBHOOK",
                                 detail={"result": "delivered", "attempt": w["attempts"]})
        elif w["attempts"] >= config.WEBHOOK_MAX_ATTEMPTS:
            await conn.execute("UPDATE webhook_deliveries SET dead_at = now(), last_error = $2, locked_until = NULL "
                               "WHERE id = $1", w["id"], error)
            await core.add_event(conn, w["message_id"], w["tenant_id"], "WEBHOOK",
                                 detail={"result": "gave_up", "attempt": w["attempts"], "error": error})
        else:
            delay = min(300, 2 ** w["attempts"]) * random.uniform(0.5, 1.0)
            await conn.execute(
                "UPDATE webhook_deliveries SET next_attempt_at = now() + make_interval(secs => $2), "
                "last_error = $3, locked_until = NULL WHERE id = $1", w["id"], delay, error)
            await core.add_event(conn, w["message_id"], w["tenant_id"], "WEBHOOK",
                                 detail={"result": "retry", "attempt": w["attempts"], "error": error,
                                         "in_seconds": round(delay, 1)})


async def run(pool: asyncpg.Pool) -> None:
    http = httpx.AsyncClient(limits=httpx.Limits(max_connections=100))
    sem = asyncio.Semaphore(100)
    tasks: set[asyncio.Task] = set()
    print("webhook worker started", flush=True)

    async def one(w):
        try:
            await deliver(pool, http, w)
        finally:
            sem.release()

    while True:
        batch = await pool.fetch(CLAIM)
        if not batch:
            await asyncio.sleep(0.5)
            continue
        for w in batch:  # fire and forget: one slow endpoint does not hold up the others
            await sem.acquire()
            t = asyncio.create_task(one(w))
            tasks.add(t)
            t.add_done_callback(tasks.discard)


async def main() -> None:
    await run(await get_pool())


if __name__ == "__main__":
    asyncio.run(main())
