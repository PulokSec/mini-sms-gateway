"""Load script (Part 2, section 8).

Sends a 10,000-message ShopFast campaign (10 batches x 1,000) and, at the same time,
one Acme Bank OTP every second. Waits until every message is final, then prints the
report the brief asks for.

    python scripts/load_test.py [--api http://localhost:8000] [--carrier http://localhost:9000]
"""
import argparse
import asyncio
import statistics
import time
import uuid
from collections import Counter
from datetime import datetime, timezone

import httpx

ACME = {"X-API-Key": "acme-test-key"}
SHOP = {"X-API-Key": "shopfast-test-key"}
FINAL = ["DELIVERED", "UNDELIVERED", "EXPIRED", "FAILED"]
ALL = ["ACCEPTED", "QUEUED", "SUBMITTED", *FINAL]
TEXTS = [
    "Flash sale! 30% off everything today only at ShopFast. Reply STOP to opt out.",
    "ShopFast: আজই কিনুন, ৩০% ছাড়!",  # Bangla -> UCS-2
    "ShopFast weekend deals: " + "great prices on {electronics}, [fashion] and home goods. " * 3,  # 2+ segments
]


def pct(values, p):
    if not values:
        return float("nan")
    s = sorted(values)
    k = (len(s) - 1) * p
    lo, hi = int(k), min(int(k) + 1, len(s) - 1)
    return s[lo] + (s[hi] - s[lo]) * (k - lo)


async def counts(c: httpx.AsyncClient, headers, since: str) -> Counter:
    out = Counter()
    rs = await asyncio.gather(*(c.get("/v1/messages", headers=headers,
                                      params={"from": since, "status": s, "limit": 1}) for s in ALL))
    for s, r in zip(ALL, rs):
        out[s] = r.json()["total"]
    return out


async def main(api: str, carrier: str, n_batches: int, batch_size: int) -> None:
    run = uuid.uuid4().hex[:8]
    since = datetime.now(timezone.utc).isoformat()
    async with httpx.AsyncClient(base_url=api, timeout=60) as c, httpx.AsyncClient(base_url=carrier) as cc:
        await cc.post("/stats/reset")
        t0 = time.monotonic()
        otp_ids: list[str] = []
        campaign_done = asyncio.Event()

        async def campaign():
            async def one(i):
                msgs = [{"to": f"+8801{7 + (j % 3)}{(i * batch_size + j):08d}", "from": "ShopFast",
                         "text": TEXTS[j % len(TEXTS)], "client_ref": f"{run}-c{i}-{j}"} for j in range(batch_size)]
                r = await c.post("/v1/messages/batch", json={"messages": msgs},
                                 headers={**SHOP, "Idempotency-Key": f"{run}-batch-{i}"})
                r.raise_for_status()
            await asyncio.gather(*(one(i) for i in range(n_batches)))
            print(f"campaign of {n_batches * batch_size} accepted in {time.monotonic() - t0:.1f}s", flush=True)

        async def otps():
            i = 0
            while not campaign_done.is_set():
                r = await c.post("/v1/messages", headers={**ACME, "Idempotency-Key": f"{run}-otp-{i}"},
                                 json={"to": "+8801711000001", "from": "ACME", "text": f"Your Acme OTP is {100000 + i}",
                                       "client_ref": f"{run}-otp-{i}"})
                r.raise_for_status()
                otp_ids.append(r.json()["id"])
                i += 1
                await asyncio.sleep(1)

        otp_task = asyncio.create_task(otps())
        await campaign()

        dispatch_done_at = None
        while True:
            await asyncio.sleep(2)
            shop = await counts(c, SHOP, since)
            pending = shop["ACCEPTED"] + shop["QUEUED"]
            if pending == 0 and dispatch_done_at is None:
                dispatch_done_at = time.monotonic()
            final = sum(shop[s] for s in FINAL)
            print(f"[{time.monotonic() - t0:6.1f}s] shopfast queued={pending:5d} submitted={shop['SUBMITTED']:5d} "
                  f"final={final:5d}/{n_batches * batch_size}  otps sent={len(otp_ids)}", flush=True)
            if final == n_batches * batch_size:
                break
        campaign_done.set()
        await otp_task
        while True:  # let the last OTPs finish
            acme = await counts(c, ACME, since)
            if sum(acme[s] for s in FINAL) == len(otp_ids):
                break
            await asyncio.sleep(1)
        total_time = time.monotonic() - t0

        # ---- OTP latency: accept -> SUBMITTED, from each message's event history
        lat = []
        for mid in otp_ids:
            d = (await c.get(f"/v1/messages/{mid}", headers=ACME)).json()
            ev = {e["to_status"]: datetime.fromisoformat(e["at"]) for e in d["events"] if e["kind"] == "STATUS"}
            if "SUBMITTED" in ev:
                lat.append((ev["SUBMITTED"] - ev["ACCEPTED"]).total_seconds() * 1000)

        # ---- billing check
        stats = (await cc.get("/stats")).json()
        shop, acme = await counts(c, SHOP, since), await counts(c, ACME, since)
        billing_ok = True
        billing_lines = []
        for name, h in (("acme", ACME), ("shopfast", SHOP)):
            b = (await c.get("/v1/balance", headers=h)).json()
            entries, off = [], 0
            while True:
                page = (await c.get("/v1/ledger", headers=h, params={"limit": 5000, "offset": off})).json()["entries"]
                entries += page
                off += len(page)
                if len(page) < 5000:
                    break
            charges = Counter(e["message_id"] for e in entries if e["kind"] == "CHARGE")
            refunds = Counter(e["message_id"] for e in entries if e["kind"] == "REFUND")
            double_charged = sum(1 for v in charges.values() if v > 1)
            double_refunded = sum(1 for v in refunds.values() if v > 1)
            ok = b["consistent"] and double_charged == 0 and double_refunded == 0
            billing_ok &= ok
            billing_lines.append(
                f"  {name:9s} opening={b['opening_balance']:>11,d}  ledger_sum={b['ledger_sum']:>11,d}  "
                f"balance={b['balance']:>11,d}  balance==opening-ledger: {b['consistent']}  "
                f"charges={sum(charges.values())} double_charged={double_charged} refunds={sum(refunds.values())}  "
                f"{'OK' if ok else 'FAIL'}")

        dispatch_secs = (dispatch_done_at or time.monotonic()) - t0
        carrier_submits = stats["submits"] - stats["r429"]
        print("\n================ LOAD TEST REPORT ================")
        print(f"messages: {n_batches * batch_size} ShopFast + {len(otp_ids)} Acme OTP")
        print(f"total time (start -> every message final): {total_time:.1f} s")
        print(f"dispatch phase (start -> nothing left queued): {dispatch_secs:.1f} s")
        print(f"average submit rate to carrier: {carrier_submits / dispatch_secs:.1f} /s "
              f"({carrier_submits} submits incl. retries); carrier max in any 1-s bucket: {stats['max_per_second']}; "
              f"429s: {stats['r429']}")
        print(f"carrier: 503={stats['r503']} 400={stats['r400']} timeouts={stats['timeouts']} "
              f"deduped resubmits={stats['duplicate_submits']} DLRs sent={stats['dlr_sent']}")
        print(f"OTP accept -> SUBMITTED: p50={pct(lat, .5):.0f} ms  p95={pct(lat, .95):.0f} ms  "
              f"max={max(lat) if lat else float('nan'):.0f} ms  (n={len(lat)})")
        print("final states:")
        for name, cnt in (("shopfast", shop), ("acme", acme)):
            print(f"  {name:9s} " + "  ".join(f"{s}={cnt[s]}" for s in FINAL))
        print("billing (micro-USD):")
        print("\n".join(billing_lines))
        print(f"billing check: {'PASS' if billing_ok else 'FAIL'}")


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--api", default="http://localhost:8000")
    ap.add_argument("--carrier", default="http://localhost:9000")
    ap.add_argument("--batches", type=int, default=10)
    ap.add_argument("--batch-size", type=int, default=1000)
    a = ap.parse_args()
    asyncio.run(main(a.api, a.carrier, a.batches, a.batch_size))
