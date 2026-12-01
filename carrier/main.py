"""Mock carrier (Part 1).

A deliberately unreliable stand-in for a mobile operator. Every knob is an env var.

POST /submit           -> 200 {carrier_id} | 429 | 503 | 400 INVALID_DESTINATION | (timeout)
POST /tenant-webhook   -> a flaky tenant callback endpoint, to exercise webhook retries
GET  /stats            -> counters the load script uses to prove the 50/s limit held
"""
import asyncio
import hashlib
import hmac
import json
import os
import random
import time
import uuid
from collections import deque
from datetime import datetime, timezone

import httpx
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse


def env_f(name: str, default: float) -> float:
    return float(os.getenv(name, default))


GATEWAY_URL = os.getenv("GATEWAY_URL", "http://localhost:8000")
DLR_SECRET = os.getenv("DLR_SECRET", "dev-dlr-secret").encode()
RATE_LIMIT = int(env_f("CARRIER_RATE_LIMIT", 50))          # submits / second, total
LAT_MIN_MS = env_f("CARRIER_LATENCY_MIN_MS", 20)
LAT_MAX_MS = env_f("CARRIER_LATENCY_MAX_MS", 300)
P_503 = env_f("CARRIER_P_503", 0.03)
P_400 = env_f("CARRIER_P_400", 0.01)
P_TIMEOUT = env_f("CARRIER_P_TIMEOUT", 0.01)
TIMEOUT_S = env_f("CARRIER_TIMEOUT_SECONDS", 5)
DLR_MIN_S = env_f("CARRIER_DLR_MIN_S", 0.5)
DLR_MAX_S = env_f("CARRIER_DLR_MAX_S", 10)
P_DLR_DUP = env_f("CARRIER_P_DLR_DUPLICATE", 0.10)
P_DLR_EARLY = env_f("CARRIER_P_DLR_EARLY", 0.05)
# Real carriers differ here. When true, a repeated message_id returns the same carrier_id
# and does not send a second SMS (an idempotent carrier). See DESIGN.md, question 1.
IDEMPOTENT = os.getenv("CARRIER_IDEMPOTENT", "true").lower() == "true"
P_WEBHOOK_FAIL = env_f("SINK_P_FAIL", 0.2)

app = FastAPI(title="Mock carrier")
window: deque[float] = deque()          # timestamps of submits counted against the limit
seen: dict[str, str] = {}               # message_id -> carrier_id (idempotency)
stats = {"submits": 0, "accepted": 0, "r429": 0, "r503": 0, "r400": 0, "timeouts": 0,
         "duplicate_submits": 0, "dlr_sent": 0, "dlr_failed": 0, "max_per_second": 0,
         "webhooks_ok": 0, "webhooks_failed": 0}
per_second: dict[int, int] = {}
http: httpx.AsyncClient | None = None
background: set[asyncio.Task] = set()


@app.on_event("startup")
async def startup() -> None:
    global http
    http = httpx.AsyncClient(timeout=10)


def spawn(coro) -> None:
    t = asyncio.create_task(coro)
    background.add(t)
    t.add_done_callback(background.discard)


def pick_status() -> str:
    r = random.random()
    return "DELIVRD" if r < 0.90 else ("UNDELIV" if r < 0.97 else "EXPIRED")


async def post_dlr(carrier_id: str, status: str) -> None:
    body = json.dumps({"carrier_id": carrier_id, "status": status,
                       "timestamp": datetime.now(timezone.utc).isoformat()}).encode()
    sig = hmac.new(DLR_SECRET, body, hashlib.sha256).hexdigest()
    for attempt in range(5):  # a real carrier retries DLR delivery too
        try:
            r = await http.post(f"{GATEWAY_URL}/carrier/dlr", content=body,
                                headers={"Content-Type": "application/json", "X-Signature": sig})
            if r.status_code < 500:
                stats["dlr_sent"] += 1
                return
        except httpx.HTTPError:
            pass
        await asyncio.sleep(1 + attempt)
    stats["dlr_failed"] += 1


async def deliver_later(carrier_id: str, delay: float) -> None:
    await asyncio.sleep(delay)
    status = pick_status()
    await post_dlr(carrier_id, status)
    if random.random() < P_DLR_DUP:
        await asyncio.sleep(random.uniform(0.05, 1.0))
        await post_dlr(carrier_id, status)


def over_limit() -> bool:
    now = time.monotonic()
    while window and now - window[0] >= 1.0:
        window.popleft()
    if len(window) >= RATE_LIMIT:
        return True
    window.append(now)
    sec = int(time.time())
    per_second[sec] = per_second.get(sec, 0) + 1
    stats["max_per_second"] = max(stats["max_per_second"], per_second[sec])
    return False


@app.post("/submit")
async def submit(req: Request):
    body = await req.json()
    stats["submits"] += 1
    if over_limit():
        stats["r429"] += 1
        return JSONResponse({"error": "TOO_MANY_REQUESTS"}, status_code=429)

    await asyncio.sleep(random.uniform(LAT_MIN_MS, LAT_MAX_MS) / 1000)
    msg_id = str(body.get("message_id", ""))

    if IDEMPOTENT and msg_id in seen:
        stats["duplicate_submits"] += 1
        return {"carrier_id": seen[msg_id]}

    r = random.random()
    if r < P_503:
        stats["r503"] += 1
        return JSONResponse({"error": "TEMPORARY_FAILURE"}, status_code=503)
    if r < P_503 + P_400:
        stats["r400"] += 1
        return JSONResponse({"error": "INVALID_DESTINATION"}, status_code=400)

    carrier_id = f"c-{uuid.uuid4().hex[:16]}"
    seen[msg_id] = carrier_id
    stats["accepted"] += 1

    if r < P_503 + P_400 + P_TIMEOUT:
        # Accepted and delivered, but the response never arrives in time.
        stats["timeouts"] += 1
        spawn(deliver_later(carrier_id, random.uniform(DLR_MIN_S, DLR_MAX_S)))
        await asyncio.sleep(TIMEOUT_S)
        return JSONResponse({"error": "GATEWAY_TIMEOUT"}, status_code=504)

    if random.random() < P_DLR_EARLY:
        # DLR reaches the gateway before the submit response does.
        await deliver_later(carrier_id, 0)
    else:
        spawn(deliver_later(carrier_id, random.uniform(DLR_MIN_S, DLR_MAX_S)))
    return {"carrier_id": carrier_id}


@app.post("/tenant-webhook")
async def tenant_webhook(req: Request):
    """Flaky tenant endpoint: sometimes slow, sometimes 500."""
    await req.body()
    if random.random() < P_WEBHOOK_FAIL:
        stats["webhooks_failed"] += 1
        await asyncio.sleep(random.choice([0, 0, 6]))  # 6 s > gateway webhook timeout
        return JSONResponse({"ok": False}, status_code=500)
    stats["webhooks_ok"] += 1
    return {"ok": True}


@app.get("/stats")
async def get_stats():
    return stats


@app.post("/stats/reset")
async def reset_stats():
    for k in stats:
        stats[k] = 0
    per_second.clear()
    return stats


@app.get("/healthz")
async def healthz():
    return {"ok": True}
