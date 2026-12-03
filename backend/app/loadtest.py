"""Load test run from the dashboard (same scenario as scripts/load_test.py).

A ShopFast campaign (batches x batch_size) is accepted through the normal send path while
Acme sends one OTP per interval. The run samples progress once a second so the dashboard can
draw it live, and finishes with the same report as the script: dispatch rate, carrier peak
per second, OTP accept -> SUBMITTED latency, final states and a billing check.

State lives in the API process (one API replica). Only one run at a time.
"""
import asyncio
import json
import time
import uuid
from datetime import datetime, timezone

import httpx

from . import config
from .db import get_pool

FINAL = ["DELIVERED", "UNDELIVERED", "EXPIRED", "FAILED"]
ALL = ["ACCEPTED", "QUEUED", "SUBMITTED", *FINAL]
TEXTS = [
    "Flash sale! 30% off everything today only at ShopFast. Reply STOP to opt out.",
    "ShopFast: আজই কিনুন, ৩০% ছাড়!",  # Bangla -> UCS-2
    "ShopFast weekend deals: " + "great prices on {electronics}, [fashion] and home goods. " * 3,  # 2+ segments
]
LIMITS = {"batches": (1, 20), "batch_size": (1, 1000), "otp_interval": (0.2, 10.0)}
MAX_SAMPLES = 1800  # 30 min at 1/s


class LoadTestError(Exception):
    def __init__(self, status: int, code: str, message: str):
        self.status, self.code, self.message = status, code, message


class Run:
    def __init__(self, batches: int, batch_size: int, otp_interval: float):
        self.id = uuid.uuid4().hex[:8]
        self.batches, self.batch_size, self.otp_interval = batches, batch_size, otp_interval
        self.total = batches * batch_size
        self.started_at = datetime.now(timezone.utc)
        self.t0 = time.monotonic()
        self.phase = "starting"  # starting | sending | dispatching | draining | reporting | done | failed | stopped
        self.error: str | None = None
        self.accepted_campaign = 0
        self.campaign_accept_secs: float | None = None
        self.dispatch_done_secs: float | None = None
        self.finished_secs: float | None = None
        self.otp_ids: list[uuid.UUID] = []
        self.counts = {"shopfast": dict.fromkeys(ALL, 0), "acme": dict.fromkeys(ALL, 0)}
        self.carrier: dict = {}
        self.samples: list[dict] = []
        self.report: dict | None = None
        self.task: asyncio.Task | None = None

    def elapsed(self) -> float:
        return round((self.finished_secs if self.finished_secs is not None else time.monotonic() - self.t0), 1)

    def out(self) -> dict:
        return {"id": self.id, "phase": self.phase, "running": self.phase not in ("done", "failed", "stopped"),
                "error": self.error, "started_at": self.started_at.isoformat(), "elapsed": self.elapsed(),
                "config": {"batches": self.batches, "batch_size": self.batch_size, "otp_interval": self.otp_interval},
                "total": self.total, "accepted_campaign": self.accepted_campaign, "otps_sent": len(self.otp_ids),
                "campaign_accept_secs": self.campaign_accept_secs, "dispatch_done_secs": self.dispatch_done_secs,
                "counts": self.counts, "carrier": self.carrier, "samples": self.samples, "report": self.report}


current: Run | None = None


def status() -> dict | None:
    return current.out() if current else None


def start(params: dict) -> dict:
    global current
    if current and current.task and not current.task.done():
        raise LoadTestError(409, "LOADTEST_RUNNING", "a load test is already running")
    vals = {}
    for k, (lo, hi) in LIMITS.items():
        default = {"batches": 10, "batch_size": 1000, "otp_interval": 1.0}[k]
        v = params.get(k, default)
        try:
            v = float(v) if k == "otp_interval" else int(v)
        except (TypeError, ValueError):
            raise LoadTestError(422, "INVALID_PARAM", f"{k} must be a number")
        if not lo <= v <= hi:
            raise LoadTestError(422, "INVALID_PARAM", f"{k} must be between {lo} and {hi}")
        vals[k] = v
    current = Run(**vals)
    current.task = asyncio.create_task(_run(current))
    return current.out()


def stop() -> dict | None:
    if current and current.task and not current.task.done():
        current.task.cancel()
    return status()


# ------------------------------------------------------------------ runner
async def _counts(pool, since: datetime) -> dict:
    rows = await pool.fetch(
        "SELECT tenant_id, status, count(*) AS n FROM messages "
        "WHERE tenant_id IN ('acme', 'shopfast') AND created_at >= $1 GROUP BY 1, 2", since)
    out = {"shopfast": dict.fromkeys(ALL, 0), "acme": dict.fromkeys(ALL, 0)}
    for r in rows:
        out[r["tenant_id"]][r["status"]] = r["n"]
    return out


async def _carrier(http: httpx.AsyncClient) -> dict:
    try:
        return (await http.get("/stats")).json()
    except (httpx.HTTPError, ValueError):
        return {}


async def _run(run: Run) -> None:
    from .main import send  # late import: main imports this module

    pool = await get_pool()
    tenants = {r["id"]: r for r in await pool.fetch("SELECT * FROM tenants WHERE id IN ('acme', 'shopfast')")}
    if len(tenants) < 2:
        run.phase, run.error = "failed", "tenants acme and shopfast must exist (seed the database)"
        return
    since = run.started_at
    campaign_done = asyncio.Event()

    async def accept(tenant_id: str, msgs: list[dict], key: str, path: str, batch: bool) -> dict:
        body = {"messages": msgs} if batch else msgs[0]
        resp = await send(tenants[tenant_id], msgs, key, json.dumps(body).encode(), path, batch=batch)
        if resp.status_code >= 300:
            raise RuntimeError(f"{path} returned {resp.status_code}: {resp.body.decode()[:200]}")
        return json.loads(resp.body)

    async def campaign():
        async def one(i: int):
            msgs = [{"to": f"+8801{7 + (j % 3)}{(i * run.batch_size + j):08d}", "from": "ShopFast",
                     "text": TEXTS[j % len(TEXTS)], "client_ref": f"lt-{run.id}-c{i}-{j}"}
                    for j in range(run.batch_size)]
            r = await accept("shopfast", msgs, f"lt-{run.id}-batch-{i}", "/v1/messages/batch", True)
            run.accepted_campaign += r["count"]
        await asyncio.gather(*(one(i) for i in range(run.batches)))
        run.campaign_accept_secs = round(time.monotonic() - run.t0, 2)

    async def otps():
        i = 0
        while not campaign_done.is_set():
            r = await accept("acme", [{"to": "+8801711000001", "from": "ACME", "text": f"Your Acme OTP is {100000 + i}",
                                       "client_ref": f"lt-{run.id}-otp-{i}"}],
                             f"lt-{run.id}-otp-{i}", "/v1/messages", False)
            run.otp_ids.append(uuid.UUID(r["id"]))
            i += 1
            await asyncio.sleep(run.otp_interval)

    async with httpx.AsyncClient(base_url=config.CARRIER_URL, timeout=5) as carrier:
        otp_task = None
        try:
            try:
                await carrier.post("/stats/reset")
            except httpx.HTTPError:
                pass  # the run still works; the carrier columns stay empty
            run.phase = "sending"
            otp_task = asyncio.create_task(otps())
            camp_task = asyncio.create_task(campaign())
            prev_submits, prev_t = 0, 0.0

            while True:
                await asyncio.sleep(1)
                if camp_task.done() and camp_task.exception():
                    raise camp_task.exception()
                if otp_task.done() and otp_task.exception():
                    raise otp_task.exception()
                run.counts = await _counts(pool, since)
                run.carrier = await _carrier(carrier)
                t = time.monotonic() - run.t0
                shop, acme = run.counts["shopfast"], run.counts["acme"]
                queued = shop["ACCEPTED"] + shop["QUEUED"]
                final = sum(shop[s] for s in FINAL)
                submits = run.carrier.get("submits", 0) - run.carrier.get("r429", 0)
                rate = (submits - prev_submits) / (t - prev_t) if t > prev_t else 0
                prev_submits, prev_t = submits, t
                run.samples.append({"t": round(t, 1), "queued": queued, "submitted": shop["SUBMITTED"],
                                    "final": final, "acme_final": sum(acme[s] for s in FINAL),
                                    "otps": len(run.otp_ids), "rate": round(max(rate, 0), 1)})
                del run.samples[:-MAX_SAMPLES]

                if camp_task.done():
                    run.phase = "dispatching"
                    if queued == 0 and run.dispatch_done_secs is None and run.accepted_campaign == run.total:
                        run.dispatch_done_secs = round(t, 1)
                    if final == run.total:
                        break

            campaign_done.set()
            await otp_task
            run.phase = "draining"
            while True:  # let the last OTPs reach a final state
                run.counts = await _counts(pool, since)
                if sum(run.counts["acme"][s] for s in FINAL) >= len(run.otp_ids):
                    break
                await asyncio.sleep(1)
            run.finished_secs = round(time.monotonic() - run.t0, 1)
            run.phase = "reporting"
            run.carrier = await _carrier(carrier)
            run.report = await _report(pool, run)
            run.phase = "done"
        except asyncio.CancelledError:
            run.phase, run.error = "stopped", "stopped from the dashboard; accepted messages keep dispatching"
        except Exception as e:  # noqa: BLE001 — surface any failure to the dashboard
            api_error = getattr(e, "body", None)  # main.ApiError carries {"error": {...}}
            run.phase = "failed"
            run.error = api_error["error"]["message"] if api_error else str(e) or type(e).__name__
        finally:
            campaign_done.set()
            if otp_task and not otp_task.done():
                otp_task.cancel()
            if run.finished_secs is None:
                run.finished_secs = round(time.monotonic() - run.t0, 1)


async def _report(pool, run: Run) -> dict:
    lat = [r["ms"] for r in await pool.fetch(
        """SELECT EXTRACT(EPOCH FROM (s.created_at - a.created_at)) * 1000 AS ms
             FROM message_events a
             JOIN message_events s ON s.message_id = a.message_id AND s.kind = 'STATUS' AND s.to_status = 'SUBMITTED'
            WHERE a.kind = 'STATUS' AND a.to_status = 'ACCEPTED' AND a.message_id = ANY($1::uuid[])""",
        run.otp_ids)]
    lat = sorted(float(x) for x in lat)

    def pct(p):
        if not lat:
            return None
        k = (len(lat) - 1) * p
        lo, hi = int(k), min(int(k) + 1, len(lat) - 1)
        return round(lat[lo] + (lat[hi] - lat[lo]) * (k - lo))

    billing = []
    for tid in ("acme", "shopfast"):
        r = await pool.fetchrow(
            """SELECT t.balance, t.opening_balance, COALESCE(SUM(l.amount), 0)::bigint AS ledger_sum
                 FROM tenants t LEFT JOIN ledger_entries l ON l.tenant_id = t.id WHERE t.id = $1 GROUP BY t.id""", tid)
        dup = await pool.fetchrow(
            """SELECT count(*) FILTER (WHERE kind = 'CHARGE') AS charges,
                      count(*) FILTER (WHERE kind = 'REFUND') AS refunds,
                      (SELECT count(*) FROM (SELECT 1 FROM ledger_entries WHERE tenant_id = $1
                          GROUP BY message_id, kind HAVING count(*) > 1) d) AS duplicates
                 FROM ledger_entries WHERE tenant_id = $1""", tid)
        consistent = r["balance"] == r["opening_balance"] - r["ledger_sum"]
        billing.append({"tenant": tid, "opening": r["opening_balance"], "ledger_sum": r["ledger_sum"],
                        "balance": r["balance"], "consistent": consistent, "charges": dup["charges"],
                        "refunds": dup["refunds"], "duplicates": dup["duplicates"],
                        "ok": consistent and dup["duplicates"] == 0})

    c = run.carrier
    dispatch = run.dispatch_done_secs or run.finished_secs or 1
    submits = c.get("submits", 0) - c.get("r429", 0)
    return {
        "total_secs": run.finished_secs, "dispatch_secs": dispatch,
        "avg_rate": round(submits / dispatch, 1) if dispatch else None, "carrier_submits": submits,
        "carrier_max_per_second": c.get("max_per_second"), "r429": c.get("r429"), "r503": c.get("r503"),
        "r400": c.get("r400"), "timeouts": c.get("timeouts"), "duplicate_submits": c.get("duplicate_submits"),
        "dlr_sent": c.get("dlr_sent"),
        "otp_latency_ms": {"p50": pct(.5), "p95": pct(.95), "max": round(lat[-1]) if lat else None, "n": len(lat)},
        "final": {t: {s: run.counts[t][s] for s in FINAL} for t in ("shopfast", "acme")},
        "billing": billing, "billing_ok": all(b["ok"] for b in billing),
    }
