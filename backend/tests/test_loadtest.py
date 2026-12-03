"""Dashboard load-test endpoints: auth, parameter validation, one run at a time."""
import asyncio

from app import config, loadtest

ADMIN = {"X-Admin-Key": config.ADMIN_KEY}


async def test_loadtest_requires_admin_key(client):
    assert (await client.get("/admin/loadtest")).status_code == 401
    assert (await client.post("/admin/loadtest", json={})).status_code == 401


async def test_loadtest_rejects_out_of_range_params(client):
    for body in ({"batches": 0}, {"batches": 21}, {"batch_size": 1001}, {"otp_interval": 0.1}, {"batches": "x"}):
        r = await client.post("/admin/loadtest", json=body, headers=ADMIN)
        assert r.status_code == 422, body
        assert r.json()["error"]["code"] == "INVALID_PARAM"


async def test_only_one_loadtest_runs_at_a_time(client, monkeypatch):
    gate = asyncio.Event()

    async def fake_run(run):  # stands in for the real runner: stays "running" until released
        await gate.wait()
        run.phase = "done"

    monkeypatch.setattr(loadtest, "_run", fake_run)
    first = await client.post("/admin/loadtest", json={"batches": 1, "batch_size": 10}, headers=ADMIN)
    assert first.status_code == 202
    assert first.json()["run"]["total"] == 10
    second = await client.post("/admin/loadtest", json={}, headers=ADMIN)
    assert second.status_code == 409
    assert second.json()["error"]["code"] == "LOADTEST_RUNNING"

    stopped = (await client.post("/admin/loadtest/stop", headers=ADMIN)).json()["run"]
    await asyncio.sleep(0)
    assert stopped["id"] == first.json()["run"]["id"]
    gate.set()


async def test_throughput_returns_one_point_per_second(client):
    r = await client.get("/admin/throughput", params={"seconds": 30}, headers=ADMIN)
    assert r.status_code == 200
    assert len(r.json()["points"]) == 30


async def test_analytics_counts_statuses_per_tenant(client):
    from tests.conftest import ACME
    for i in range(3):
        r = await client.post("/v1/messages", headers={**ACME, "Idempotency-Key": f"an-{i}"},
                              json={"to": "+8801711000001", "from": "ACME", "text": f"hi {i}"})
        assert r.status_code == 202
    r = await client.get("/admin/analytics", params={"range": "15m"}, headers=ADMIN)
    assert r.status_code == 200
    a = r.json()
    assert a["bucket_seconds"] == 30
    assert a["totals"]["messages"] == 3
    assert sum(p.get("QUEUED", 0) + p.get("ACCEPTED", 0) for p in a["series"]) == 3
    assert [t["tenant"] for t in a["tenants"]] == ["acme"]
    only_shop = (await client.get("/admin/analytics", params={"range": "1h", "tenant": "shopfast"}, headers=ADMIN)).json()
    assert only_shop["totals"]["messages"] == 0
    bad = await client.get("/admin/analytics", params={"range": "2y"}, headers=ADMIN)
    assert bad.status_code == 422
