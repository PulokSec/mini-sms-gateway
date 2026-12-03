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
