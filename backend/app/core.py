"""State transitions, billing and side effects. Every function here runs inside a
transaction that the caller owns (`async with conn.transaction()`)."""
import json
import uuid
from dataclasses import dataclass

import asyncpg

ACCEPTED, QUEUED, SUBMITTED = "ACCEPTED", "QUEUED", "SUBMITTED"
DELIVERED, UNDELIVERED, EXPIRED, FAILED = "DELIVERED", "UNDELIVERED", "EXPIRED", "FAILED"
FINAL = {DELIVERED, UNDELIVERED, EXPIRED, FAILED}
RANK = {ACCEPTED: 0, QUEUED: 1, SUBMITTED: 2, DELIVERED: 3, UNDELIVERED: 3, EXPIRED: 3, FAILED: 3}
DLR_TO_STATUS = {"DELIVRD": DELIVERED, "UNDELIV": UNDELIVERED, "EXPIRED": EXPIRED}
NOTIFY_CHANNEL = "sms_events"


class InsufficientBalance(Exception):
    pass


@dataclass
class NewMessage:
    to: str
    sender: str
    text: str
    client_ref: str | None
    encoding: str
    segments: int
    price: int


async def notify(conn: asyncpg.Connection, payload: dict) -> None:
    # pg_notify inside a transaction is delivered only on COMMIT -> the UI never
    # sees a status that was rolled back.
    await conn.execute("SELECT pg_notify($1, $2)", NOTIFY_CHANNEL, json.dumps(payload, default=str))


async def add_event(conn, message_id, tenant_id, kind, from_status=None, to_status=None, detail=None):
    await conn.execute(
        """INSERT INTO message_events (message_id, tenant_id, kind, from_status, to_status, detail)
           VALUES ($1,$2,$3,$4,$5,$6)""",
        message_id, tenant_id, kind, from_status, to_status, detail or {})


# ---------------------------------------------------------------- accept + charge
async def accept_messages(conn: asyncpg.Connection, tenant_id: str, priority: int,
                          items: list[NewMessage]) -> list[uuid.UUID]:
    """Charge, insert and enqueue in ONE transaction. Either every message is
    charged and queued, or nothing happened."""
    total = sum(m.price for m in items)
    # Conditional debit: the row lock taken by UPDATE serializes concurrent sends of the
    # same tenant, and `balance >= total` is re-checked on the locked row, so two
    # requests can never both spend the last dollar. CHECK (balance >= 0) backs it up.
    row = await conn.fetchrow(
        "UPDATE tenants SET balance = balance - $2 WHERE id = $1 AND balance >= $2 RETURNING balance",
        tenant_id, total)
    if row is None:
        raise InsufficientBalance()

    ids = [uuid.uuid4() for _ in items]
    await conn.execute(
        """INSERT INTO messages (id, tenant_id, client_ref, to_number, sender, body, encoding,
                                 segments, price, status, priority)
           SELECT u.id, $1, u.ref, u.to_n, u.snd, u.body, u.enc, u.seg, u.price, 'QUEUED', $2
           FROM unnest($3::uuid[], $4::text[], $5::text[], $6::text[], $7::text[], $8::text[],
                       $9::int[], $10::bigint[]) AS u(id, ref, to_n, snd, body, enc, seg, price)""",
        tenant_id, priority, ids, [m.client_ref for m in items], [m.to for m in items],
        [m.sender for m in items], [m.text for m in items], [m.encoding for m in items],
        [m.segments for m in items], [m.price for m in items])
    await conn.execute(
        """INSERT INTO ledger_entries (tenant_id, message_id, kind, amount)
           SELECT $1, u.id, 'CHARGE', u.price FROM unnest($2::uuid[], $3::bigint[]) AS u(id, price)""",
        tenant_id, ids, [m.price for m in items])
    # History: ACCEPTED (by the API) then QUEUED (row is now visible to the dispatcher).
    await conn.execute(
        """INSERT INTO message_events (message_id, tenant_id, kind, from_status, to_status, detail)
           SELECT u.id, $1, 'STATUS', NULL, 'ACCEPTED', jsonb_build_object('charged', u.price)
             FROM unnest($2::uuid[], $3::bigint[]) AS u(id, price)
           UNION ALL
           SELECT u.id, $1, 'STATUS', 'ACCEPTED', 'QUEUED', '{}'::jsonb FROM unnest($2::uuid[]) AS u(id)""",
        tenant_id, ids, [m.price for m in items])
    await notify(conn, {"type": "accepted", "tenant_id": tenant_id, "count": len(ids),
                        "id": str(ids[0]) if len(ids) == 1 else None, "status": QUEUED})
    return ids


async def refund(conn: asyncpg.Connection, message_id, tenant_id: str, amount: int, reason: str) -> bool:
    """At most one refund per message (UNIQUE (message_id, kind)). Returns True if refunded."""
    if amount <= 0:
        return False
    ins = await conn.fetchrow(
        """INSERT INTO ledger_entries (tenant_id, message_id, kind, amount) VALUES ($1,$2,'REFUND',$3)
           ON CONFLICT (message_id, kind) DO NOTHING RETURNING id""",
        tenant_id, message_id, -amount)
    if ins is None:
        return False
    await conn.execute("UPDATE tenants SET balance = balance + $2 WHERE id = $1", tenant_id, amount)
    await add_event(conn, message_id, tenant_id, "REFUND", detail={"amount": amount, "reason": reason})
    return True


# ---------------------------------------------------------------- status machine
async def transition(conn: asyncpg.Connection, message_id, to: str, *, detail: dict | None = None,
                     carrier_id: str | None = None, allowed_from: list[str] | None = None):
    """Move a message forward. Returns the updated row, or None if the move would go
    backwards / sideways (late or repeated event) - in that case nothing changes."""
    if allowed_from is None:
        allowed_from = [s for s, r in RANK.items() if r < RANK[to]]
    row = await conn.fetchrow(
        """WITH old AS (SELECT id, status FROM messages WHERE id = $1 FOR UPDATE)
           UPDATE messages m
              SET status = $2, updated_at = now(), locked_until = NULL, locked_by = NULL,
                  carrier_id   = COALESCE($4, m.carrier_id),
                  submitted_at = CASE WHEN $2 = 'SUBMITTED' THEN now() ELSE m.submitted_at END,
                  final_at     = CASE WHEN $2 IN ('DELIVERED','UNDELIVERED','EXPIRED','FAILED')
                                      THEN now() ELSE m.final_at END
             FROM old
            WHERE m.id = old.id AND old.status = ANY($3::text[])
        RETURNING m.*, old.status AS old_status""",
        message_id, to, allowed_from, carrier_id)
    if row is None:
        return None
    await add_event(conn, message_id, row["tenant_id"], "STATUS", row["old_status"], to, detail)
    if to in FINAL:
        await on_final(conn, row)
    await notify(conn, {"type": "status", "id": str(message_id), "tenant_id": row["tenant_id"], "status": to})
    return row


async def on_final(conn: asyncpg.Connection, msg) -> None:
    if msg["status"] == FAILED:
        # Failed before the carrier accepted it -> give the money back.
        # UNDELIVERED / EXPIRED are NOT refunded: the carrier already charged us.
        await refund(conn, msg["id"], msg["tenant_id"], msg["price"], "failed before carrier acceptance")
    cb = await conn.fetchval("SELECT callback_url FROM tenants WHERE id = $1", msg["tenant_id"])
    if cb:
        payload = {"message_id": str(msg["id"]), "client_ref": msg["client_ref"], "status": msg["status"],
                   "to": msg["to_number"], "segments": msg["segments"], "price": msg["price"],
                   "final_at": msg["final_at"].isoformat() if msg["final_at"] else None}
        await conn.execute(
            """INSERT INTO webhook_deliveries (tenant_id, message_id, url, payload) VALUES ($1,$2,$3,$4)
               ON CONFLICT (message_id) DO NOTHING""",
            msg["tenant_id"], msg["id"], cb, payload)


# ---------------------------------------------------------------- DLR
async def lock_carrier_id(conn: asyncpg.Connection, carrier_id: str) -> None:
    """Both the DLR handler and the submit-result handler take this lock, so an early
    DLR can never fall between "message not found" and "carrier_id saved"."""
    await conn.execute("SELECT pg_advisory_xact_lock(hashtext($1))", carrier_id)


async def apply_pending_dlrs(conn: asyncpg.Connection, carrier_id: str) -> None:
    msg = await conn.fetchrow("SELECT id, tenant_id, status FROM messages WHERE carrier_id = $1", carrier_id)
    if msg is None:
        return  # still waiting for the submit response; stays in the inbox
    pending = await conn.fetch(
        "SELECT id, status, carrier_ts FROM dlr_inbox WHERE carrier_id = $1 AND applied_at IS NULL ORDER BY id",
        carrier_id)
    for d in pending:
        target = DLR_TO_STATUS[d["status"]]
        moved = await transition(conn, msg["id"], target,
                                 detail={"source": "dlr", "carrier_status": d["status"], "carrier_ts": d["carrier_ts"]},
                                 allowed_from=[ACCEPTED, QUEUED, SUBMITTED])
        if moved is None:
            # Already final (e.g. a second, conflicting DLR). Record it, change nothing.
            await add_event(conn, msg["id"], msg["tenant_id"], "DLR_IGNORED",
                            detail={"carrier_status": d["status"], "current": msg["status"]})
        await conn.execute("UPDATE dlr_inbox SET applied_at = now() WHERE id = $1", d["id"])
