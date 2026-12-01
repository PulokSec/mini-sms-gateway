import os
import socket


def _f(name: str, default: float) -> float:
    return float(os.getenv(name, default))


DATABASE_URL = os.getenv("DATABASE_URL", "postgresql://sms:sms@localhost:5432/sms")
REDIS_URL = os.getenv("REDIS_URL", "redis://localhost:6379/0")
CARRIER_URL = os.getenv("CARRIER_URL", "http://localhost:9000")
DLR_SECRET = os.getenv("DLR_SECRET", "dev-dlr-secret")
WEBHOOK_SECRET = os.getenv("WEBHOOK_SECRET", "dev-webhook-secret")
ADMIN_KEY = os.getenv("ADMIN_KEY", "dev-admin-key")

# Dispatcher
CARRIER_RATE = _f("CARRIER_RATE", 48)          # tokens/second, a little under the carrier's 50
CARRIER_BURST = _f("CARRIER_BURST", 2)         # rate*1s + burst <= 50 in any 1-second window
CARRIER_TIMEOUT = _f("CARRIER_TIMEOUT", 3.0)   # our client timeout (carrier hangs 5 s)
MAX_ATTEMPTS = int(_f("MAX_ATTEMPTS", 6))
BACKOFF_BASE = _f("BACKOFF_BASE", 0.5)         # seconds; 0.5, 1, 2, 4, 8 ... capped
BACKOFF_CAP = _f("BACKOFF_CAP", 30)
CLAIM_BATCH = int(_f("CLAIM_BATCH", 8))        # small: a claimed message waits for a token
LEASE_SECONDS = _f("LEASE_SECONDS", 30)
MAX_INFLIGHT = int(_f("MAX_INFLIGHT", 64))
WORKER_ID = os.getenv("WORKER_ID", f"{socket.gethostname()}-{os.getpid()}")

# Webhooks
WEBHOOK_TIMEOUT = _f("WEBHOOK_TIMEOUT", 3)
WEBHOOK_MAX_ATTEMPTS = int(_f("WEBHOOK_MAX_ATTEMPTS", 8))

# Run the dispatcher + webhook loop inside the API process (single free-tier web service).
RUN_WORKERS_IN_API = os.getenv("RUN_WORKERS_IN_API", "0") == "1"

MAX_BATCH = 1000
