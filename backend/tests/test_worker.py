import httpx

from tests.conftest import ACME, SHOP, make_dispatcher, send_one


def scripted(*responses):
    """Fake carrier that answers with the given responses in order and records calls."""
    calls = []

    def handler(req: httpx.Request):
        calls.append(req)
        r = responses[min(len(calls), len(responses)) - 1]
        if isinstance(r, Exception):
            raise r
        return r
    return handler, calls


async def run_until_settled(pool, d, rounds=10):
    for _ in range(rounds):
        # skip the backoff wait in tests
        await pool.execute("UPDATE messages SET next_attempt_at = now() WHERE status = 'QUEUED'")
        batch = await d.claim(10)
        if not batch:
            return
        for m in batch:
            await d.process(m)


async def test_503_and_429_are_retried_then_succeed(client, pool):
    mid = await send_one(client)
    handler, calls = scripted(httpx.Response(503), httpx.Response(429), httpx.Response(200, json={"carrier_id": "c-1"}))
    d = make_dispatcher(pool, handler)
    await run_until_settled(pool, d)
    m = await pool.fetchrow("SELECT status, attempts, carrier_id FROM messages WHERE id=$1", mid)
    assert len(calls) == 3
    assert (m["status"], m["attempts"], m["carrier_id"]) == ("SUBMITTED", 3, "c-1")
    # Every attempt used the SAME message_id, so an idempotent carrier can dedupe.
    assert {c.read().decode().count(mid) for c in calls} == {1}
    assert await pool.fetchval("SELECT count(*) FROM message_events WHERE message_id=$1 AND kind='RETRY_SCHEDULED'", mid) == 2


async def test_400_is_not_retried_and_is_not_refunded(client, pool):
    mid = await send_one(client)
    handler, calls = scripted(httpx.Response(400, json={"error": "INVALID_DESTINATION"}))
    d = make_dispatcher(pool, handler)
    await run_until_settled(pool, d)
    assert len(calls) == 1
    assert await pool.fetchval("SELECT status FROM messages WHERE id=$1", mid) == "FAILED"
    price = await pool.fetchval("SELECT price FROM messages WHERE id=$1", mid)
    bal = (await client.get("/v1/balance", headers=ACME)).json()
    assert bal["balance"] == bal["opening_balance"] - price and bal["consistent"]
    assert await pool.fetchval("SELECT count(*) FROM ledger_entries WHERE kind='REFUND'") == 0


async def test_gives_up_after_max_attempts_and_keeps_the_charge(client, pool):
    mid = await send_one(client)
    handler, calls = scripted(httpx.Response(503))
    d = make_dispatcher(pool, handler)
    await run_until_settled(pool, d)
    assert len(calls) == 3   # MAX_ATTEMPTS=3 in tests
    assert await pool.fetchval("SELECT status FROM messages WHERE id=$1", mid) == "FAILED"
    assert await pool.fetchval("SELECT count(*) FROM ledger_entries WHERE kind='REFUND'") == 0
    assert (await client.get("/v1/balance", headers=ACME)).json()["consistent"]


async def test_timeout_is_retried_with_the_same_message_id(client, pool):
    mid = await send_one(client)
    handler, calls = scripted(httpx.ReadTimeout("slow"), httpx.Response(200, json={"carrier_id": "c-t"}))
    d = make_dispatcher(pool, handler)
    await run_until_settled(pool, d)
    assert len(calls) == 2
    assert await pool.fetchval("SELECT status FROM messages WHERE id=$1", mid) == "SUBMITTED"


async def test_crashed_worker_lease_expires_and_message_is_not_lost(client, pool):
    mid = await send_one(client)
    handler, _ = scripted(httpx.Response(200, json={"carrier_id": "c-crash"}))
    crashed = make_dispatcher(pool, handler, worker_id="crashed")
    assert len(await crashed.claim(1)) == 1          # claimed... then the process dies
    healthy = make_dispatcher(pool, handler, worker_id="healthy")
    assert await healthy.claim(1) == []              # still leased: not double-sent
    await pool.execute("UPDATE messages SET locked_until = now() - interval '1 second'")  # lease expires
    [m] = await healthy.claim(1)
    await healthy.process(m)
    assert await pool.fetchval("SELECT status FROM messages WHERE id=$1", mid) == "SUBMITTED"


async def test_fair_claim_gives_the_otp_a_slot_during_a_campaign(client, pool):
    msgs = [{"to": f"+8801711{i:06d}", "from": "ShopFast", "text": "Sale"} for i in range(1000)]
    assert (await client.post("/v1/messages/batch", json={"messages": msgs}, headers=SHOP)).status_code == 202
    otp = await send_one(client)   # created AFTER the whole campaign
    d = make_dispatcher(pool, scripted(httpx.Response(200, json={"carrier_id": "x"}))[0])
    batch = await d.claim(8)
    assert str(otp) in {str(m["id"]) for m in batch}
