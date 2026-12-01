"""Postgres LISTEN -> in-process fan-out to Server-Sent Events subscribers."""
import asyncio

import asyncpg

from . import config
from .core import NOTIFY_CHANNEL


class Hub:
    def __init__(self) -> None:
        self.subscribers: set[asyncio.Queue] = set()
        self.conn: asyncpg.Connection | None = None

    def _on_notify(self, _conn, _pid, _channel, payload: str) -> None:
        for q in list(self.subscribers):
            if q.full():  # a slow browser must not grow memory without bound; it will refetch
                continue
            q.put_nowait(payload)

    async def start(self) -> None:
        self.conn = await asyncpg.connect(config.DATABASE_URL)
        await self.conn.add_listener(NOTIFY_CHANNEL, self._on_notify)

    async def stop(self) -> None:
        if self.conn is not None:
            await self.conn.close()
            self.conn = None

    def subscribe(self) -> asyncio.Queue:
        q: asyncio.Queue = asyncio.Queue(maxsize=1000)
        self.subscribers.add(q)
        return q

    def unsubscribe(self, q: asyncio.Queue) -> None:
        self.subscribers.discard(q)


hub = Hub()
