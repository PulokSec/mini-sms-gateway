"""Global carrier rate limit: one token bucket in Redis shared by every worker process.

The Lua script runs atomically inside Redis, so N workers on M machines can never take
more tokens than the bucket holds. Time comes from Redis (TIME), not from worker clocks.
With rate r and burst b, any 1-second window sees at most r + b submits: 48 + 2 = 50.
"""
import asyncio

import redis.asyncio as redis

LUA = """
local key   = KEYS[1]
local rate  = tonumber(ARGV[1])
local burst = tonumber(ARGV[2])
local t = redis.call('TIME')
local now = tonumber(t[1]) + tonumber(t[2]) / 1000000
local s = redis.call('HMGET', key, 'tokens', 'ts')
local tokens = tonumber(s[1])
local ts = tonumber(s[2])
if tokens == nil then tokens = burst; ts = now end
tokens = math.min(burst, tokens + (now - ts) * rate)
local wait_ms = 0
if tokens >= 1 then
  tokens = tokens - 1
else
  wait_ms = math.ceil((1 - tokens) / rate * 1000)
end
redis.call('HSET', key, 'tokens', tostring(tokens), 'ts', tostring(now))
redis.call('PEXPIRE', key, 60000)
return wait_ms
"""


class TokenBucket:
    def __init__(self, r: redis.Redis, key: str, rate: float, burst: float):
        self.r, self.key, self.rate, self.burst = r, key, rate, burst
        self.script = r.register_script(LUA)

    async def try_acquire(self) -> int:
        """0 = token granted, else milliseconds to wait before trying again."""
        return int(await self.script(keys=[self.key], args=[self.rate, self.burst]))

    async def acquire(self) -> None:
        while True:
            wait_ms = await self.try_acquire()
            if wait_ms == 0:
                return
            await asyncio.sleep(wait_ms / 1000)
