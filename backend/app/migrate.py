"""Tiny migration runner + idempotent seed.  Usage: python -m app.migrate"""
import asyncio
import hashlib
import os
from pathlib import Path

import asyncpg

from . import config

MIGRATIONS = Path(__file__).resolve().parent.parent / "migrations"

SEED_TENANTS = [
    # id, name, env var for key, default key, opening balance (micro-USD), priority, callback env
    ("acme", "Acme Bank", "ACME_API_KEY", "acme-test-key", 100_000_000, 10, "ACME_CALLBACK_URL"),
    ("shopfast", "ShopFast", "SHOPFAST_API_KEY", "shopfast-test-key", 200_000_000, 0, "SHOPFAST_CALLBACK_URL"),
]
SEED_PRICES = [
    ("+880", "Bangladesh", 3_500),     # $0.0035 per segment
    ("+971", "United Arab Emirates", 25_000),
    ("+44", "United Kingdom", 40_000),
]


def hash_key(raw: str) -> str:
    return hashlib.sha256(raw.encode()).hexdigest()


async def migrate(conn: asyncpg.Connection) -> None:
    await conn.execute("CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ DEFAULT now())")
    # Serialize concurrent runners (e.g. two containers starting at once).
    await conn.execute("SELECT pg_advisory_lock(42)")
    try:
        done = {r["name"] for r in await conn.fetch("SELECT name FROM schema_migrations")}
        for f in sorted(MIGRATIONS.glob("*.sql")):
            if f.name in done:
                continue
            async with conn.transaction():
                await conn.execute(f.read_text())
                await conn.execute("INSERT INTO schema_migrations(name) VALUES ($1)", f.name)
            print(f"applied {f.name}")
    finally:
        await conn.execute("SELECT pg_advisory_unlock(42)")


async def seed(conn: asyncpg.Connection) -> None:
    async with conn.transaction():
        for tid, name, key_env, default_key, opening, prio, cb_env in SEED_TENANTS:
            await conn.execute(
                """INSERT INTO tenants (id, name, api_key_hash, opening_balance, balance, priority, callback_url)
                   VALUES ($1,$2,$3,$4,$4,$5,$6)
                   ON CONFLICT (id) DO UPDATE SET api_key_hash = EXCLUDED.api_key_hash,
                                                  callback_url = EXCLUDED.callback_url""",
                tid, name, hash_key(os.getenv(key_env, default_key)), opening, prio, os.getenv(cb_env) or None)
        for prefix, country, p in SEED_PRICES:
            await conn.execute(
                """INSERT INTO prices (prefix, country, price_per_segment) VALUES ($1,$2,$3)
                   ON CONFLICT (prefix) DO UPDATE SET price_per_segment = EXCLUDED.price_per_segment""",
                prefix, country, p)
    print("seeded tenants and prices")


async def main() -> None:
    for i in range(30):  # wait for postgres in compose
        try:
            conn = await asyncpg.connect(config.DATABASE_URL)
            break
        except (OSError, asyncpg.PostgresError):
            await asyncio.sleep(1)
    else:
        raise SystemExit("database not reachable")
    try:
        await migrate(conn)
        await seed(conn)
    finally:
        await conn.close()


if __name__ == "__main__":
    asyncio.run(main())
