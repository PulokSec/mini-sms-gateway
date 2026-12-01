import httpx

from tests.conftest import ACME, make_dispatcher, send_one, signed


def carrier_ok(carrier_id: str):
    return lambda req: httpx.Response(200, json={"carrier_id": carrier_id})


async def submit(pool, carrier_id: str):
    d = make_dispatcher(pool, carrier_ok(carrier_id))
    [msg] = await d.claim(1)
    await d.process(msg)


async def statuses(client, mid):
    d = (await client.get(f"/v1/messages/{mid}", headers=ACME)).json()
    return d["status"], [e["to_status"] for e in d["events"] if e["kind"] == "STATUS"]


async def test_dlr_before_submit_response_is_kept_and_applied(client, pool):
    mid = await send_one(client)
    # The DLR arrives first: nobody knows carrier id c-early yet.
    raw, h = signed({"carrier_id": "c-early", "status": "DELIVRD", "timestamp": "t"})
    r = await client.post("/carrier/dlr", content=raw, headers=h)
    assert r.status_code == 200
    assert await pool.fetchval("SELECT count(*) FROM dlr_inbox WHERE applied_at IS NULL") == 1
    # Now the submit response arrives.
    await submit(pool, "c-early")
    status, history = await statuses(client, mid)
    assert status == "DELIVERED"
    assert history == ["ACCEPTED", "QUEUED", "SUBMITTED", "DELIVERED"]   # not lost, not overwritten
    assert await pool.fetchval("SELECT count(*) FROM dlr_inbox WHERE applied_at IS NULL") == 0


async def test_duplicate_dlr_has_no_effect(client, pool):
    mid = await send_one(client)
    await submit(pool, "c-dup")
    raw, h = signed({"carrier_id": "c-dup", "status": "DELIVRD", "timestamp": "t"})
    assert (await client.post("/carrier/dlr", content=raw, headers=h)).status_code == 200
    events_before = await pool.fetchval("SELECT count(*) FROM message_events WHERE message_id=$1", mid)
    r = await client.post("/carrier/dlr", content=raw, headers=h)
    assert r.status_code == 200 and r.json()["duplicate"] is True
    assert await pool.fetchval("SELECT count(*) FROM message_events WHERE message_id=$1", mid) == events_before
    assert await pool.fetchval("SELECT count(*) FROM webhook_deliveries") <= 1


async def test_late_conflicting_dlr_never_moves_status_back(client, pool):
    mid = await send_one(client)
    await submit(pool, "c-late")
    for st in ("DELIVRD", "UNDELIV"):
        raw, h = signed({"carrier_id": "c-late", "status": st, "timestamp": "t"})
        assert (await client.post("/carrier/dlr", content=raw, headers=h)).status_code == 200
    status, history = await statuses(client, mid)
    assert status == "DELIVERED" and history.count("UNDELIVERED") == 0
    # UNDELIVERED/EXPIRED are not refunded, and neither is DELIVERED
    assert await pool.fetchval("SELECT count(*) FROM ledger_entries WHERE kind='REFUND'") == 0


async def test_dlr_with_missing_or_wrong_signature_is_rejected_and_changes_nothing(client, pool):
    mid = await send_one(client)
    await submit(pool, "c-sig")
    raw, good = signed({"carrier_id": "c-sig", "status": "UNDELIV", "timestamp": "t"})
    _, wrong = signed({"carrier_id": "c-sig", "status": "UNDELIV", "timestamp": "t"}, secret="not-the-secret")
    tampered = raw.replace(b"UNDELIV", b"DELIVRD")
    cases = [
        (raw, {"Content-Type": "application/json"}),     # missing header
        (raw, wrong),                                     # wrong key
        (tampered, good),                                 # body changed after signing
        (raw, {**good, "X-Signature": ""}),               # empty
    ]
    for body, headers in cases:
        r = await client.post("/carrier/dlr", content=body, headers=headers)
        assert r.status_code == 401
    assert await pool.fetchval("SELECT count(*) FROM dlr_inbox") == 0
    assert (await statuses(client, mid))[0] == "SUBMITTED"
