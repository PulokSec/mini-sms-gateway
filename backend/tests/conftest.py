import hashlib
import hmac
import json
import os

os.environ.setdefault("DATABASE_URL", "postgresql://sms:sms@localhost:5432/sms_test")
os.environ["DLR_SECRET"] = "test-secret"
os.environ["MAX_ATTEMPTS"] = "3"

import asyncpg  # noqa: E402
import httpx  # noqa: E402
import pytest  # noqa: E402

from app import config, db  # noqa: E402
from app.main import app  # noqa: E402
from app.migrate import migrate, seed  # noqa: E402
from app.worker import Dispatcher  # noqa: E402

ACME = {"X-API-Key": "acme-test-key"}
SHOP = {"X-API-Key": "shopfast-test-key"}
_schema_ready = False


@pytest.fixture(autouse=True)
async def clean_db():
    """Fresh schema once per run, empty tables + seed before every test."""
    global _schema_ready
    conn = await asyncpg.connect(config.DATABASE_URL)
    if not _schema_ready:
        await conn.execute("DROP SCHEMA public CASCADE; CREATE SCHEMA public;")
        await migrate(conn)
        _schema_ready = True
    await conn.execute("TRUNCATE webhook_deliveries, dlr_inbox, idempotency_keys, ledger_entries, "
                       "message_events, messages, tenants, prices CASCADE")
    await seed(conn)
    await conn.close()
    yield
    await db.close_pool()  # each test has its own event loop


@pytest.fixture
async def client():
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as c:
        yield c


@pytest.fixture
async def pool():
    return await db.get_pool()


class NoLimit:
    async def acquire(self):
        return None


def make_dispatcher(pool, handler, worker_id="test-worker") -> Dispatcher:
    """Dispatcher wired to a fake carrier (httpx.MockTransport) and no rate limit."""
    http = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    return Dispatcher(pool, http=http, limiter=NoLimit(), worker_id=worker_id)


def signed(body: dict, secret: str = "test-secret") -> tuple[bytes, dict]:
    raw = json.dumps(body).encode()
    sig = hmac.new(secret.encode(), raw, hashlib.sha256).hexdigest()
    return raw, {"X-Signature": sig, "Content-Type": "application/json"}


async def send_one(client, headers=ACME, **over):
    body = {"to": "+8801711000001", "from": "ACME", "text": "Your OTP is 123456", **over}
    r = await client.post("/v1/messages", json=body, headers=headers)
    assert r.status_code == 202, r.text
    return r.json()["id"]
