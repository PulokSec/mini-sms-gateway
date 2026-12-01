"""Create the sms_test database if it does not exist (used by `docker compose run tests`)."""
import asyncio
import os

import asyncpg


async def main() -> None:
    admin = os.getenv("ADMIN_DATABASE_URL", "postgresql://sms:sms@postgres:5432/sms")
    conn = await asyncpg.connect(admin)
    try:
        if not await conn.fetchval("SELECT 1 FROM pg_database WHERE datname = 'sms_test'"):
            await conn.execute("CREATE DATABASE sms_test")
    finally:
        await conn.close()


if __name__ == "__main__":
    asyncio.run(main())
