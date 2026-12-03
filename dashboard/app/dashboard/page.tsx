"use client";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { api, CarrierStats, MessageList, num, STATUSES, ThroughputPoint, usd, ago } from "@/lib/api";
import { ErrorBox, Kpi, Loading, PageHead, StatusPill, TenantCards, useTenants } from "@/app/components";
import { LineChart } from "@/app/ui/chart";
import { IconBolt, IconCheck, IconClock, IconMessages, IconSend, IconTower } from "@/app/ui/icons";

const FINAL = ["DELIVERED", "UNDELIVERED", "EXPIRED", "FAILED"] as const;
const CARRIER_LIMIT = 50;

export default function OverviewPage() {
  const router = useRouter();
  const tenants = useTenants();
  const tp = useQuery({
    queryKey: ["throughput"],
    queryFn: () => api<{ points: ThroughputPoint[] }>("throughput?seconds=120"),
    refetchInterval: 2000,
  });
  const carrier = useQuery({ queryKey: ["carrier"], queryFn: () => api<CarrierStats>("carrier"), refetchInterval: 3000 });
  const recent = useQuery({ queryKey: ["messages", "recent"], queryFn: () => api<MessageList>("messages?limit=8") });

  const totals: Record<string, number> = Object.fromEntries(STATUSES.map((s) => [s, 0]));
  let balance = 0;
  for (const t of tenants.data?.tenants ?? []) {
    balance += t.balance;
    for (const s of STATUSES) totals[s] += t.counts[s] ?? 0;
  }
  const all = STATUSES.reduce((a, s) => a + totals[s], 0);
  const final = FINAL.reduce((a, s) => a + totals[s], 0);
  const inFlight = totals.ACCEPTED + totals.QUEUED + totals.SUBMITTED;
  const deliveredPct = final ? (totals.DELIVERED / final) * 100 : 0;
  const points = (tp.data?.points ?? []).map((p) => ({ ...p, ts: new Date(p.t).getTime() }));
  const last10 = points.slice(-11, -1);
  const rate = last10.length ? last10.reduce((a, p) => a + p.submitted, 0) / last10.length : 0;
  const cs = carrier.data?.stats;

  return (
    <>
      <PageHead title="Overview" sub="Live view of traffic, tenant balances and the carrier link.">
        <Link href="/dashboard/load-test" className="btn"><IconBolt />Run load test</Link>
        <Link href="/dashboard/send" className="btn primary"><IconSend />Send message</Link>
      </PageHead>

      <div className="stack">
        <div className="kpis">
          <Kpi tone="brand" icon={<IconMessages />} label="Messages" value={num(all)} sub={`${usd(balance)} total prepaid balance`} />
          <Kpi tone="ok" icon={<IconCheck />} label="Delivered" value={final ? `${deliveredPct.toFixed(1)}%` : "—"} sub={`${num(totals.DELIVERED)} of ${num(final)} final`} />
          <Kpi tone="warn" icon={<IconClock />} label="In flight" value={num(inFlight)} sub={`${num(totals.QUEUED + totals.ACCEPTED)} queued · ${num(totals.SUBMITTED)} awaiting DLR`} />
          <Kpi tone="info" icon={<IconTower />} label="Submit rate" value={`${rate.toFixed(1)}/s`} sub={`carrier limit ${CARRIER_LIMIT}/s`} />
        </div>

        <div className="grid-3">
          <section className="card">
            <div className="card-head">
              <div><h2>Throughput</h2><p>Messages per second, last 2 minutes</p></div>
              {tp.isFetching && <span className="muted small">live</span>}
            </div>
            {tp.isError ? <ErrorBox error={tp.error} onRetry={() => tp.refetch()} /> : tp.isPending ? <Loading what="throughput" rows={5} /> : (
              <LineChart data={points} x={(d) => d.ts}
                xLabel={(v) => new Date(v).toLocaleTimeString(undefined, { hour12: false })}
                limit={{ value: CARRIER_LIMIT, label: "carrier limit 50/s" }}
                series={[
                  { key: "accepted", label: "Accepted", color: "#8b5cf6" },
                  { key: "submitted", label: "Submitted", color: "#06b6d4", area: true },
                  { key: "final", label: "Final (DLR)", color: "#22c55e" },
                ]} />
            )}
          </section>

          <section className="card">
            <div className="card-head">
              <div><h2>Carrier link</h2><p>Mock carrier counters since last reset</p></div>
              <span className={`check ${carrier.data?.reachable ? "good" : "badc"}`}>{carrier.data?.reachable ? "Reachable" : carrier.isPending ? "…" : "Unreachable"}</span>
            </div>
            {cs ? (
              <>
                <div className="muted small" style={{ display: "flex", justifyContent: "space-between" }}>
                  <span>Peak in any second</span><b style={{ color: "var(--text)" }}>{cs.max_per_second} / {CARRIER_LIMIT}</b>
                </div>
                <div className="gauge" style={{ margin: "8px 0 4px" }}><span style={{ width: `${Math.min(100, (cs.max_per_second / CARRIER_LIMIT) * 100)}%` }} /></div>
                <div className="mini-stats">
                  <div><b>{num(cs.submits)}</b><span>submits</span></div>
                  <div><b>{num(cs.accepted)}</b><span>accepted</span></div>
                  <div><b>{num(cs.dlr_sent)}</b><span>DLRs sent</span></div>
                  <div><b className={cs.r429 ? "bad" : ""}>{num(cs.r429)}</b><span>429 rate-limited</span></div>
                  <div><b>{num(cs.r503)}</b><span>503 retried</span></div>
                  <div><b>{num(cs.r400)}</b><span>400 rejected</span></div>
                  <div><b>{num(cs.timeouts)}</b><span>timeouts</span></div>
                  <div><b>{num(cs.duplicate_submits)}</b><span>deduped</span></div>
                  <div><b>{num(cs.webhooks_ok)}</b><span>webhooks ok</span></div>
                </div>
              </>
            ) : carrier.isPending ? <Loading what="carrier" /> : <div className="state">The gateway could not reach the carrier.</div>}
          </section>
        </div>

        <TenantCards />

        <section className="card flush">
          <div className="card-head" style={{ paddingBottom: 14 }}>
            <div><h2>Recent messages</h2><p>Newest first</p></div>
            <Link href="/dashboard/messages">View all →</Link>
          </div>
          {recent.isPending ? <div style={{ padding: 20 }}><Loading what="messages" /></div>
            : recent.isError ? <div style={{ padding: 20 }}><ErrorBox error={recent.error} /></div>
            : recent.data.messages.length === 0 ? <div className="state">No messages yet. <Link href="/dashboard/send">Send one</Link> or <Link href="/dashboard/load-test">run a load test</Link>.</div>
            : (
              <div className="table-wrap">
                <table className="list">
                  <thead><tr><th>When</th><th>Tenant</th><th>To</th><th>Text</th><th className="num">Price</th><th>Status</th></tr></thead>
                  <tbody>
                    {recent.data.messages.map((m) => (
                      <tr key={m.id} className="click" onClick={() => router.push(`/dashboard/messages/${m.id}`)}>
                        <td className="small muted">{ago(m.created_at)}</td>
                        <td><span className="tag">{m.tenant_id}</span></td>
                        <td className="mono">{m.to}</td>
                        <td className="text" title={m.text}>{m.text}</td>
                        <td className="num">{usd(m.price)}</td>
                        <td><StatusPill status={m.status} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
        </section>
      </div>
    </>
  );
}
