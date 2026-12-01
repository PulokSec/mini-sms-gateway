import asyncio

from tests.conftest import ACME, SHOP, send_one

BODY = {"to": "+8801711000001", "from": "ACME", "text": "Your OTP is 4242", "client_ref": "otp-1"}


async def test_idempotency_same_request_twice_creates_one_message_and_one_charge(client, pool):
    h = {**ACME, "Idempotency-Key": "abc-1"}
    r1 = await client.post("/v1/messages", json=BODY, headers=h)
    r2 = await client.post("/v1/messages", json=BODY, headers=h)
    assert r1.status_code == r2.status_code == 202
    assert r1.json() == r2.json()
    assert r2.headers.get("Idempotent-Replayed") == "true"
    assert await pool.fetchval("SELECT count(*) FROM messages") == 1
    assert await pool.fetchval("SELECT count(*) FROM ledger_entries WHERE kind='CHARGE'") == 1
    bal = (await client.get("/v1/balance", headers=ACME)).json()
    assert bal["balance"] == bal["opening_balance"] - 3_500 and bal["consistent"]


async def test_idempotency_concurrent_duplicates_still_one_message(client, pool):
    h = {**ACME, "Idempotency-Key": "race-1"}
    rs = await asyncio.gather(*(client.post("/v1/messages", json=BODY, headers=h) for _ in range(10)))
    assert {r.status_code for r in rs} == {202}
    assert len({r.json()["id"] for r in rs}) == 1
    assert await pool.fetchval("SELECT count(*) FROM ledger_entries") == 1


async def test_idempotency_same_key_different_body_is_an_error(client, pool):
    h = {**ACME, "Idempotency-Key": "abc-2"}
    assert (await client.post("/v1/messages", json=BODY, headers=h)).status_code == 202
    r = await client.post("/v1/messages", json={**BODY, "text": "different"}, headers=h)
    assert r.status_code == 422 and r.json()["error"]["code"] == "IDEMPOTENCY_KEY_REUSED"
    assert await pool.fetchval("SELECT count(*) FROM messages") == 1


async def test_concurrent_sends_never_overdraw_the_balance(client, pool):
    # Room for exactly 10 messages; fire 40 at once.
    await pool.execute("UPDATE tenants SET opening_balance = 35000, balance = 35000 WHERE id = 'shopfast'")
    body = {"to": "+8801711000002", "from": "ShopFast", "text": "Sale"}
    rs = await asyncio.gather(*(client.post("/v1/messages", json=body, headers=SHOP) for _ in range(40)))
    codes = [r.status_code for r in rs]
    assert codes.count(202) == 10
    assert codes.count(402) == 30
    assert all(r.json()["error"]["code"] == "INSUFFICIENT_BALANCE" for r in rs if r.status_code == 402)
    bal = (await client.get("/v1/balance", headers=SHOP)).json()
    assert bal["balance"] == 0 and bal["consistent"]
    assert await pool.fetchval("SELECT count(*) FROM messages WHERE tenant_id='shopfast'") == 10


async def test_batch_is_all_or_nothing_when_balance_is_short(client, pool):
    await pool.execute("UPDATE tenants SET opening_balance = 10000, balance = 10000 WHERE id = 'shopfast'")
    msgs = [{"to": f"+88017110000{i:02d}", "from": "ShopFast", "text": "hi"} for i in range(5)]
    r = await client.post("/v1/messages/batch", json={"messages": msgs}, headers=SHOP)
    assert r.status_code == 402
    assert await pool.fetchval("SELECT count(*) FROM messages") == 0
    assert await pool.fetchval("SELECT balance FROM tenants WHERE id='shopfast'") == 10000


async def test_batch_accepts_up_to_1000_and_validates_each_item(client, pool):
    msgs = [{"to": f"+8801711{i:06d}", "from": "ShopFast", "text": "Sale"} for i in range(1000)]
    r = await client.post("/v1/messages/batch", json={"messages": msgs}, headers=SHOP)
    assert r.status_code == 202 and r.json()["count"] == 1000
    too_many = await client.post("/v1/messages/batch", json={"messages": msgs + msgs[:1]}, headers=SHOP)
    assert too_many.status_code == 422 and too_many.json()["error"]["code"] == "BATCH_TOO_LARGE"
    bad = await client.post("/v1/messages/batch", headers=SHOP,
                            json={"messages": [msgs[0], {**msgs[1], "to": "01711000000"}]})
    assert bad.status_code == 422 and bad.json()["error"]["index"] == 1


async def test_validation_rejects_bad_numbers_and_unpriced_destinations(client):
    for to in ["8801711000001", "+880 1711 000001", "+0123456789", "+12", "", None]:
        r = await client.post("/v1/messages", headers=ACME, json={**BODY, "to": to})
        assert r.status_code == 422 and r.json()["error"]["code"] == "INVALID_PHONE_NUMBER", to
    r = await client.post("/v1/messages", headers=ACME, json={**BODY, "to": "+33612345678"})
    assert r.status_code == 422 and r.json()["error"]["code"] == "UNSUPPORTED_DESTINATION"


async def test_tenant_cannot_read_another_tenants_message(client):
    acme_id = await send_one(client)
    assert (await client.get(f"/v1/messages/{acme_id}", headers=ACME)).status_code == 200
    r = await client.get(f"/v1/messages/{acme_id}", headers=SHOP)
    assert r.status_code == 404
    listed = (await client.get("/v1/messages", headers=SHOP)).json()
    assert listed["total"] == 0
    assert (await client.get("/v1/messages/not-a-uuid", headers=SHOP)).status_code == 404
    assert (await client.get("/v1/balance")).status_code == 401
    assert (await client.get("/v1/balance", headers={"X-API-Key": "nope"})).status_code == 401


async def test_detail_contains_event_history(client):
    mid = await send_one(client)
    d = (await client.get(f"/v1/messages/{mid}", headers=ACME)).json()
    assert [(e["from_status"], e["to_status"]) for e in d["events"]] == [(None, "ACCEPTED"), ("ACCEPTED", "QUEUED")]
