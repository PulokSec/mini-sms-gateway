"""Gateway HTTP API: public /v1, /carrier/dlr, internal /admin (dashboard), SSE."""
import asyncio
import hashlib
import hmac
import json
import uuid
from contextlib import asynccontextmanager
from datetime import datetime, timedelta

import asyncpg
import httpx
from fastapi import Depends, FastAPI, Header, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, StreamingResponse

from . import config, core, loadtest
from .db import close_pool, get_pool
from .encoding import analyze
from .events import hub
from .migrate import hash_key
from .validation import ValidationFailed, find_price, prepare


@asynccontextmanager
async def lifespan(app: FastAPI):
    pool = await get_pool()
    await hub.start()
    tasks = []
    if config.RUN_WORKERS_IN_API:  # free-tier mode: one process does everything
        from .webhooks import run as run_webhooks
        from .worker import Dispatcher
        tasks = [asyncio.create_task(Dispatcher(pool).run()), asyncio.create_task(run_webhooks(pool))]
    yield
    for t in tasks:
        t.cancel()
    await hub.stop()
    await close_pool()


app = FastAPI(title="Mini SMS Gateway", lifespan=lifespan)
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])


class ApiError(Exception):
    def __init__(self, status: int, code: str, message: str, **extra):
        self.status, self.body = status, {"error": {"code": code, "message": message, **extra}}


@app.exception_handler(ApiError)
async def _api_error(_, exc: ApiError):
    return JSONResponse(exc.body, status_code=exc.status)


@app.exception_handler(ValidationFailed)
async def _validation_error(_, exc: ValidationFailed):
    return JSONResponse({"error": exc.as_dict()}, status_code=422)


# ------------------------------------------------------------------ helpers
async def tenant_from_key(x_api_key: str | None = Header(default=None)) -> asyncpg.Record:
    if not x_api_key:
        raise ApiError(401, "UNAUTHORIZED", "missing X-API-Key header")
    pool = await get_pool()
    t = await pool.fetchrow("SELECT * FROM tenants WHERE api_key_hash = $1", hash_key(x_api_key))
    if t is None:
        raise ApiError(401, "UNAUTHORIZED", "invalid API key")
    return t


def require_admin(x_admin_key: str | None = Header(default=None), key: str | None = Query(default=None)):
    supplied = x_admin_key or key or ""
    if not hmac.compare_digest(supplied, config.ADMIN_KEY):
        raise ApiError(401, "UNAUTHORIZED", "admin key required")


async def load_prices(conn) -> dict[str, int]:
    return {r["prefix"]: r["price_per_segment"] for r in await conn.fetch("SELECT prefix, price_per_segment FROM prices")}


async def read_json(request: Request):
    raw = await request.body()
    try:
        return raw, json.loads(raw or b"null")
    except json.JSONDecodeError:
        raise ApiError(400, "INVALID_JSON", "request body is not valid JSON")


def msg_out(m) -> dict:
    return {"id": str(m["id"]), "tenant_id": m["tenant_id"], "client_ref": m["client_ref"], "to": m["to_number"],
            "from": m["sender"], "text": m["body"], "encoding": m["encoding"], "segments": m["segments"],
            "price": m["price"], "status": m["status"], "attempts": m["attempts"], "carrier_id": m["carrier_id"],
            "last_error": m["last_error"], "created_at": m["created_at"], "submitted_at": m["submitted_at"],
            "final_at": m["final_at"], "updated_at": m["updated_at"]}


def event_out(e) -> dict:
    return {"id": e["id"], "kind": e["kind"], "from_status": e["from_status"], "to_status": e["to_status"],
            "detail": e["detail"], "at": e["created_at"]}


def jsonable(obj):
    return json.loads(json.dumps(obj, default=str))


# ------------------------------------------------------------------ send
async def send(tenant, items_raw: list, idem_key: str | None, request_bytes: bytes, path: str, batch: bool):
    pool = await get_pool()
    async with pool.acquire() as conn:
        prices = await load_prices(conn)
        # Validate everything before touching money. A batch is all-or-nothing.
        items = [prepare(r, prices, i if batch else None) for i, r in enumerate(items_raw)]
        req_hash = hashlib.sha256(path.encode() + b"\n" + request_bytes).hexdigest()
        async with conn.transaction():
            if idem_key:
                # The PK (tenant_id, key) is the lock: a concurrent request with the same key
                # blocks on this INSERT until the first commits, then sees its stored answer.
                inserted = await conn.fetchval(
                    """INSERT INTO idempotency_keys (tenant_id, key, request_hash, status_code, response)
                       VALUES ($1,$2,$3,0,'{}'::jsonb) ON CONFLICT DO NOTHING RETURNING key""",
                    tenant["id"], idem_key, req_hash)
                if inserted is None:
                    prev = await conn.fetchrow(
                        "SELECT request_hash, status_code, response FROM idempotency_keys WHERE tenant_id=$1 AND key=$2",
                        tenant["id"], idem_key)
                    if prev["request_hash"] != req_hash:
                        raise ApiError(422, "IDEMPOTENCY_KEY_REUSED",
                                       "this Idempotency-Key was already used with a different request body")
                    return JSONResponse(prev["response"], status_code=prev["status_code"],
                                        headers={"Idempotent-Replayed": "true"})
            try:
                ids = await core.accept_messages(conn, tenant["id"], tenant["priority"], items)
            except core.InsufficientBalance:
                # Raising rolls back the whole transaction, including the idempotency row,
                # so the client may top up and retry with the same key.
                raise ApiError(402, "INSUFFICIENT_BALANCE", "balance too low for this request",
                               required=sum(m.price for m in items))
            results = [{"id": str(i), "status": "ACCEPTED", "client_ref": m.client_ref, "encoding": m.encoding,
                        "segments": m.segments, "price": m.price} for i, m in zip(ids, items)]
            body = ({"count": len(results), "total_price": sum(m.price for m in items), "messages": results}
                    if batch else results[0])
            if idem_key:
                await conn.execute(
                    "UPDATE idempotency_keys SET status_code = 202, response = $3 WHERE tenant_id=$1 AND key=$2",
                    tenant["id"], idem_key, body)
    return JSONResponse(body, status_code=202)


@app.post("/v1/messages", status_code=202)
async def send_one(request: Request, tenant=Depends(tenant_from_key),
                   idempotency_key: str | None = Header(default=None)):
    raw, data = await read_json(request)
    return await send(tenant, [data], idempotency_key, raw, "/v1/messages", batch=False)


@app.post("/v1/messages/batch", status_code=202)
async def send_batch(request: Request, tenant=Depends(tenant_from_key),
                     idempotency_key: str | None = Header(default=None)):
    raw, data = await read_json(request)
    msgs = data.get("messages") if isinstance(data, dict) else None
    if not isinstance(msgs, list) or not msgs:
        raise ApiError(422, "INVALID_BODY", "expected {\"messages\": [...]} with at least one message")
    if len(msgs) > config.MAX_BATCH:
        raise ApiError(422, "BATCH_TOO_LARGE", f"at most {config.MAX_BATCH} messages per batch")
    return await send(tenant, msgs, idempotency_key, raw, "/v1/messages/batch", batch=True)


# ------------------------------------------------------------------ read (tenant-scoped)
async def query_messages(tenant_id, status, date_from, date_to, client_ref, limit, offset):
    where, args = ["TRUE"], []

    def add(sql, val):
        args.append(val)
        where.append(sql.format(f"${len(args)}"))

    if tenant_id:
        add("tenant_id = {}", tenant_id)
    if status:
        add("status = {}", status.upper())
    if date_from:
        add("created_at >= {}", date_from)
    if date_to:
        add("created_at < {}", date_to)
    if client_ref:
        add("client_ref = {}", client_ref)
    pool = await get_pool()
    w = " AND ".join(where)
    total = await pool.fetchval(f"SELECT count(*) FROM messages WHERE {w}", *args)
    rows = await pool.fetch(
        f"SELECT * FROM messages WHERE {w} ORDER BY created_at DESC, id LIMIT {int(limit)} OFFSET {int(offset)}", *args)
    return {"total": total, "limit": limit, "offset": offset, "messages": [msg_out(r) for r in rows]}


async def message_detail(message_id: str, tenant_id: str | None):
    try:
        mid = uuid.UUID(message_id)
    except ValueError:
        raise ApiError(404, "NOT_FOUND", "message not found")
    pool = await get_pool()
    # The tenant filter is in the WHERE clause: another tenant's message is simply "not found".
    m = await pool.fetchrow("SELECT * FROM messages WHERE id = $1 AND ($2::text IS NULL OR tenant_id = $2)",
                            mid, tenant_id)
    if m is None:
        raise ApiError(404, "NOT_FOUND", "message not found")
    events = await pool.fetch("SELECT * FROM message_events WHERE message_id = $1 ORDER BY id", mid)
    return {**msg_out(m), "events": [event_out(e) for e in events]}


@app.get("/v1/messages")
async def list_messages(tenant=Depends(tenant_from_key), status: str | None = None,
                        date_from: datetime | None = Query(None, alias="from"),
                        date_to: datetime | None = Query(None, alias="to"),
                        client_ref: str | None = None, limit: int = Query(50, ge=1, le=500),
                        offset: int = Query(0, ge=0)):
    return await query_messages(tenant["id"], status, date_from, date_to, client_ref, limit, offset)


@app.get("/v1/messages/{message_id}")
async def get_message(message_id: str, tenant=Depends(tenant_from_key)):
    return await message_detail(message_id, tenant["id"])


async def balance_of(tenant_id: str) -> dict:
    pool = await get_pool()
    r = await pool.fetchrow(
        """SELECT t.balance, t.opening_balance, COALESCE(SUM(l.amount), 0)::bigint AS ledger_sum
             FROM tenants t LEFT JOIN ledger_entries l ON l.tenant_id = t.id
            WHERE t.id = $1 GROUP BY t.id""", tenant_id)
    return {"tenant_id": tenant_id, "currency": "USD", "unit": "micro (1 USD = 1,000,000)",
            "balance": r["balance"], "opening_balance": r["opening_balance"], "ledger_sum": r["ledger_sum"],
            "consistent": r["balance"] == r["opening_balance"] - r["ledger_sum"]}


@app.get("/v1/balance")
async def get_balance(tenant=Depends(tenant_from_key)):
    return await balance_of(tenant["id"])


@app.get("/v1/ledger")
async def get_ledger(tenant=Depends(tenant_from_key), limit: int = Query(100, ge=1, le=20000),
                     offset: int = Query(0, ge=0)):
    pool = await get_pool()
    rows = await pool.fetch(
        "SELECT * FROM ledger_entries WHERE tenant_id = $1 ORDER BY id LIMIT $2 OFFSET $3", tenant["id"], limit, offset)
    return {"entries": [{"id": r["id"], "message_id": str(r["message_id"]), "kind": r["kind"],
                         "amount": r["amount"], "at": r["created_at"]} for r in rows]}


@app.put("/v1/webhook")
async def set_webhook(request: Request, tenant=Depends(tenant_from_key)):
    _, data = await read_json(request)
    url = data.get("url") if isinstance(data, dict) else None
    if url is not None and (not isinstance(url, str) or not url.startswith(("http://", "https://"))):
        raise ApiError(422, "INVALID_URL", "url must be http(s) or null")
    pool = await get_pool()
    await pool.execute("UPDATE tenants SET callback_url = $2 WHERE id = $1", tenant["id"], url)
    return {"callback_url": url}


# ------------------------------------------------------------------ carrier DLR
@app.post("/carrier/dlr")
async def carrier_dlr(request: Request, x_signature: str | None = Header(default=None)):
    raw = await request.body()  # sign the RAW bytes, never a re-serialized dict
    expected = hmac.new(config.DLR_SECRET.encode(), raw, hashlib.sha256).hexdigest()
    if not x_signature or not hmac.compare_digest(x_signature.lower(), expected):
        raise ApiError(401, "INVALID_SIGNATURE", "missing or wrong X-Signature")
    try:
        d = json.loads(raw)
        carrier_id, status = str(d["carrier_id"]), str(d["status"])
    except (ValueError, KeyError, TypeError):
        raise ApiError(400, "INVALID_DLR", "body must have carrier_id and status")
    if status not in core.DLR_TO_STATUS:
        raise ApiError(400, "INVALID_DLR", f"unknown status {status}")
    pool = await get_pool()
    async with pool.acquire() as conn, conn.transaction():
        await core.lock_carrier_id(conn, carrier_id)
        new = await conn.fetchval(
            """INSERT INTO dlr_inbox (carrier_id, status, carrier_ts) VALUES ($1,$2,$3)
               ON CONFLICT (carrier_id, status) DO NOTHING RETURNING id""",
            carrier_id, status, d.get("timestamp"))
        if new is None:
            return {"ok": True, "duplicate": True}  # a repeated DLR has no effect
        await core.apply_pending_dlrs(conn, carrier_id)
    return {"ok": True}


# ------------------------------------------------------------------ admin (dashboard)
@app.get("/admin/tenants", dependencies=[Depends(require_admin)])
async def admin_tenants():
    pool = await get_pool()
    tenants = await pool.fetch("SELECT id, name, callback_url FROM tenants ORDER BY id")
    counts = await pool.fetch("SELECT tenant_id, status, count(*) AS n FROM messages GROUP BY 1, 2")
    out = []
    for t in tenants:
        bal = await balance_of(t["id"])
        out.append({"id": t["id"], "name": t["name"], "callback_url": t["callback_url"], **bal,
                    "counts": {c["status"]: c["n"] for c in counts if c["tenant_id"] == t["id"]}})
    return {"tenants": out}


@app.get("/admin/messages", dependencies=[Depends(require_admin)])
async def admin_messages(tenant: str | None = None, status: str | None = None,
                         date_from: datetime | None = Query(None, alias="from"),
                         date_to: datetime | None = Query(None, alias="to"),
                         client_ref: str | None = None, limit: int = Query(50, ge=1, le=500),
                         offset: int = Query(0, ge=0)):
    return await query_messages(tenant, status, date_from, date_to, client_ref, limit, offset)


@app.get("/admin/messages/{message_id}", dependencies=[Depends(require_admin)])
async def admin_message(message_id: str):
    return await message_detail(message_id, None)


@app.get("/admin/estimate", dependencies=[Depends(require_admin)])
async def admin_estimate(text: str = "", to: str = ""):
    """Single source of truth for the dashboard's live encoding/segment/price preview."""
    pool = await get_pool()
    async with pool.acquire() as conn:
        prices = await load_prices(conn)
    enc = analyze(text)
    pps = find_price(to, prices) if to else None
    return {"encoding": enc.encoding, "units": enc.units, "segments": enc.segments,
            "price_per_segment": pps, "price": enc.segments * pps if pps is not None else None}


@app.get("/admin/prices", dependencies=[Depends(require_admin)])
async def admin_prices():
    pool = await get_pool()
    return {"prices": [dict(r) for r in await pool.fetch("SELECT * FROM prices ORDER BY prefix")]}


@app.post("/admin/send", dependencies=[Depends(require_admin)])
async def admin_send(request: Request, idempotency_key: str | None = Header(default=None)):
    raw, data = await read_json(request)
    tid = data.get("tenant_id") if isinstance(data, dict) else None
    pool = await get_pool()
    tenant = await pool.fetchrow("SELECT * FROM tenants WHERE id = $1", tid)
    if tenant is None:
        raise ApiError(422, "UNKNOWN_TENANT", "tenant_id is required")
    msg = {k: data.get(k) for k in ("to", "from", "text", "client_ref")}
    return await send(tenant, [msg], idempotency_key, raw, "/admin/send", batch=False)


@app.get("/admin/throughput", dependencies=[Depends(require_admin)])
async def admin_throughput(seconds: int = Query(120, ge=10, le=900)):
    """Per-second submitted / final counts for the overview chart."""
    pool = await get_pool()
    rows = await pool.fetch(
        """WITH b AS (SELECT date_trunc('second', now()) - make_interval(secs => $1 - 1) AS cut),
                s AS (SELECT generate_series((SELECT cut FROM b), date_trunc('second', now()),
                                             interval '1 second') AS sec),
                a AS (SELECT date_trunc('second', created_at) AS sec, count(*) AS n FROM messages
                       WHERE created_at >= (SELECT cut FROM b) GROUP BY 1),
                u AS (SELECT date_trunc('second', submitted_at) AS sec, count(*) AS n FROM messages
                       WHERE submitted_at >= (SELECT cut FROM b) GROUP BY 1),
                f AS (SELECT date_trunc('second', final_at) AS sec, count(*) AS n FROM messages
                       WHERE final_at >= (SELECT cut FROM b) GROUP BY 1)
           SELECT s.sec, COALESCE(a.n, 0) AS accepted, COALESCE(u.n, 0) AS submitted, COALESCE(f.n, 0) AS final
             FROM s LEFT JOIN a USING (sec) LEFT JOIN u USING (sec) LEFT JOIN f USING (sec)
            ORDER BY s.sec""", seconds)
    return {"points": [{"t": r["sec"], "accepted": r["accepted"], "submitted": r["submitted"], "final": r["final"]}
                       for r in rows]}


ANALYTICS_RANGES = {  # range -> (window seconds, bucket seconds)
    "15m": (900, 30), "1h": (3600, 60), "6h": (21600, 300), "24h": (86400, 900), "7d": (604800, 7200),
}


@app.get("/admin/analytics", dependencies=[Depends(require_admin)])
async def admin_analytics(range: str = "1h", tenant: str | None = None):
    """Status analytics for messages created in the window, bucketed by creation time."""
    if range not in ANALYTICS_RANGES:
        raise ApiError(422, "INVALID_RANGE", f"range must be one of {', '.join(ANALYTICS_RANGES)}")
    window_secs, bucket_secs = ANALYTICS_RANGES[range]
    window, bucket = timedelta(seconds=window_secs), timedelta(seconds=bucket_secs)
    pool = await get_pool()
    # $1 window, $2 tenant (NULL = all), $3 bucket (time-series queries only). Buckets align to the epoch.
    scope = "created_at >= now() - $1::interval AND ($2::text IS NULL OR tenant_id = $2)"
    args, bucketed = (window, tenant), (window, tenant, bucket)
    async with pool.acquire() as conn:
        series = await conn.fetch(
            f"""WITH b AS (SELECT generate_series(date_bin($3::interval, now() - $1::interval, 'epoch'),
                                                  now(), $3::interval) AS t),
                     m AS (SELECT date_bin($3::interval, created_at, 'epoch') AS t, status FROM messages WHERE {scope})
                SELECT b.t, m.status, count(m.status) AS n
                  FROM b LEFT JOIN m USING (t) GROUP BY b.t, m.status ORDER BY b.t""", *bucketed)
        latency = await conn.fetch(
            f"""SELECT date_bin($3::interval, created_at, 'epoch') AS t,
                       percentile_cont(.5) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM submitted_at - created_at) * 1000)
                           FILTER (WHERE submitted_at IS NOT NULL) AS dispatch_p50,
                       percentile_cont(.95) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM submitted_at - created_at) * 1000)
                           FILTER (WHERE submitted_at IS NOT NULL) AS dispatch_p95,
                       percentile_cont(.5) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM final_at - submitted_at) * 1000)
                           FILTER (WHERE final_at IS NOT NULL AND submitted_at IS NOT NULL) AS dlr_p50,
                       percentile_cont(.95) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM final_at - submitted_at) * 1000)
                           FILTER (WHERE final_at IS NOT NULL AND submitted_at IS NOT NULL) AS dlr_p95
                  FROM messages WHERE {scope} GROUP BY 1 ORDER BY 1""", *bucketed)
        overall = await conn.fetchrow(
            f"""SELECT count(*) AS total, COALESCE(sum(price), 0)::bigint AS spend,
                       COALESCE(sum(segments), 0)::bigint AS segments,
                       count(*) FILTER (WHERE encoding = 'UCS2') AS ucs2,
                       percentile_cont(.5) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM submitted_at - created_at) * 1000)
                           FILTER (WHERE submitted_at IS NOT NULL) AS dispatch_p50,
                       percentile_cont(.95) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM submitted_at - created_at) * 1000)
                           FILTER (WHERE submitted_at IS NOT NULL) AS dispatch_p95,
                       percentile_cont(.5) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM final_at - submitted_at) * 1000)
                           FILTER (WHERE final_at IS NOT NULL AND submitted_at IS NOT NULL) AS dlr_p50,
                       percentile_cont(.95) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM final_at - submitted_at) * 1000)
                           FILTER (WHERE final_at IS NOT NULL AND submitted_at IS NOT NULL) AS dlr_p95
                  FROM messages WHERE {scope}""", *args)
        by_tenant = await conn.fetch(
            f"""SELECT tenant_id, status, count(*) AS n, COALESCE(sum(price), 0)::bigint AS spend
                  FROM messages WHERE {scope} GROUP BY 1, 2""", *args)
        attempts = await conn.fetch(
            f"SELECT attempts, count(*) AS n FROM messages WHERE {scope} GROUP BY 1 ORDER BY 1", *args)
        errors = await conn.fetch(
            f"""SELECT COALESCE(last_error, 'unknown') AS error, count(*) AS n FROM messages
                 WHERE {scope} AND last_error IS NOT NULL GROUP BY 1 ORDER BY 2 DESC LIMIT 8""", *args)

    points: dict = {}
    for r in series:
        p = points.setdefault(r["t"], {"t": r["t"]})
        if r["status"]:
            p[r["status"]] = r["n"]
    lat = {r["t"]: r for r in latency}
    rnd = lambda v: round(v) if v is not None else None  # noqa: E731
    tenants: dict = {}
    for r in by_tenant:
        t = tenants.setdefault(r["tenant_id"], {"tenant": r["tenant_id"], "counts": {}, "spend": 0})
        t["counts"][r["status"]] = r["n"]
        t["spend"] += r["spend"]
    statuses: dict = {}
    for t in tenants.values():
        for s, n in t["counts"].items():
            statuses[s] = statuses.get(s, 0) + n
    return {
        "range": range, "bucket_seconds": bucket_secs,
        "series": [{**p, **{k: rnd(lat[t][k]) if t in lat else None
                            for k in ("dispatch_p50", "dispatch_p95", "dlr_p50", "dlr_p95")}}
                   for t, p in points.items()],
        "totals": {"messages": overall["total"], "spend": overall["spend"], "segments": overall["segments"],
                   "ucs2": overall["ucs2"], "statuses": statuses,
                   **{k: rnd(overall[k]) for k in ("dispatch_p50", "dispatch_p95", "dlr_p50", "dlr_p95")}},
        "tenants": sorted(tenants.values(), key=lambda t: t["tenant"]),
        "attempts": [{"attempts": r["attempts"], "n": r["n"]} for r in attempts],
        "errors": [{"error": r["error"], "n": r["n"]} for r in errors],
    }


@app.get("/admin/carrier", dependencies=[Depends(require_admin)])
async def admin_carrier():
    try:
        async with httpx.AsyncClient(base_url=config.CARRIER_URL, timeout=3) as c:
            return {"reachable": True, "stats": (await c.get("/stats")).json()}
    except (httpx.HTTPError, ValueError):
        return {"reachable": False, "stats": None}


@app.get("/admin/loadtest", dependencies=[Depends(require_admin)])
async def admin_loadtest_status():
    return {"run": loadtest.status()}


@app.post("/admin/loadtest", dependencies=[Depends(require_admin)])
async def admin_loadtest_start(request: Request):
    _, data = await read_json(request)
    try:
        return JSONResponse({"run": loadtest.start(data if isinstance(data, dict) else {})}, status_code=202)
    except loadtest.LoadTestError as e:
        raise ApiError(e.status, e.code, e.message)


@app.post("/admin/loadtest/stop", dependencies=[Depends(require_admin)])
async def admin_loadtest_stop():
    return {"run": loadtest.stop()}


@app.get("/admin/stream")
async def admin_stream(request: Request, _=Depends(require_admin)):
    q = hub.subscribe()

    async def gen():
        try:
            yield "retry: 2000\n\n"
            while True:
                if await request.is_disconnected():
                    break
                try:
                    payload = await asyncio.wait_for(q.get(), timeout=15)
                    yield f"data: {payload}\n\n"
                except asyncio.TimeoutError:
                    yield ": keep-alive\n\n"
        finally:
            hub.unsubscribe(q)

    return StreamingResponse(gen(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


@app.get("/healthz")
async def healthz():
    pool = await get_pool()
    await pool.fetchval("SELECT 1")
    return {"ok": True}
