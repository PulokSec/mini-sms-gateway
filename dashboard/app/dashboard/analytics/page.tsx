"use client";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Analytics, AnalyticsRange, api, dur, num, STATUS_COLORS, STATUSES, usd } from "@/lib/api";
import { ErrorBox, Kpi, Loading, PageHead, useTenants } from "@/app/components";
import { BarList, Donut, StackedBars } from "@/app/ui/bars";
import { LineChart } from "@/app/ui/chart";
import { IconCheck, IconClock, IconMessages, IconRefresh, IconX } from "@/app/ui/icons";

const RANGES: { key: AnalyticsRange; label: string }[] = [
  { key: "15m", label: "15 min" }, { key: "1h", label: "1 hour" }, { key: "6h", label: "6 hours" },
  { key: "24h", label: "24 hours" }, { key: "7d", label: "7 days" },
];
const FINAL = ["DELIVERED", "UNDELIVERED", "EXPIRED", "FAILED"] as const;
const STATUS_SERIES = STATUSES.map((s) => ({ key: s, label: s.charAt(0) + s.slice(1).toLowerCase(), color: STATUS_COLORS[s] }));
const pct = (a: number, b: number) => (b ? `${((a / b) * 100).toFixed(1)}%` : "—");

export default function AnalyticsPage() {
  const tenants = useTenants();
  const [range, setRange] = useState<AnalyticsRange>("1h");
  const [tenant, setTenant] = useState("");
  const [mode, setMode] = useState<"count" | "percent">("count");

  const params = new URLSearchParams({ range });
  if (tenant) params.set("tenant", tenant);
  const q = useQuery({
    queryKey: ["analytics", params.toString()],
    queryFn: () => api<Analytics>(`analytics?${params}`),
    placeholderData: keepPreviousData,
    refetchInterval: 5000,
  });

  const a = q.data;
  const tickLabel = (iso: string) => {
    const d = new Date(iso);
    return range === "7d" ? d.toLocaleString(undefined, { weekday: "short", hour: "2-digit", hour12: false })
      : range === "24h" ? d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: false })
      : d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: false });
  };

  return (
    <>
      <PageHead title="Analytics" sub="How messages moved through the pipeline, by the time they were accepted.">
        <select value={tenant} onChange={(e) => setTenant(e.target.value)} aria-label="Tenant">
          <option value="">All tenants</option>
          {tenants.data?.tenants.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
        <div className="seg">
          {RANGES.map((r) => <button key={r.key} className={range === r.key ? "on" : ""} onClick={() => setRange(r.key)}>{r.label}</button>)}
        </div>
        <button className="icon-btn" onClick={() => q.refetch()} title="Refresh" aria-label="Refresh">
          <IconRefresh className={q.isFetching ? "spin" : ""} />
        </button>
      </PageHead>

      {q.isError ? <ErrorBox error={q.error} onRetry={() => q.refetch()} /> : !a ? <div className="card"><Loading what="analytics" rows={8} /></div> : (
        <AnalyticsBody a={a} mode={mode} setMode={setMode} tickLabel={tickLabel} />
      )}
    </>
  );
}

function AnalyticsBody({ a, mode, setMode, tickLabel }: {
  a: Analytics; mode: "count" | "percent"; setMode: (m: "count" | "percent") => void; tickLabel: (iso: string) => string;
}) {
  const st = a.totals.statuses;
  const final = FINAL.reduce((x, s) => x + (st[s] ?? 0), 0);
  const failedLike = (st.FAILED ?? 0) + (st.UNDELIVERED ?? 0) + (st.EXPIRED ?? 0);
  const inFlight = (st.ACCEPTED ?? 0) + (st.QUEUED ?? 0) + (st.SUBMITTED ?? 0);

  // Delivery / failure rate per bucket, only over messages that already reached a final state.
  // Every bucket stays on the x-axis; buckets without data are null, which the chart draws as a gap.
  const rates = a.series.map((p) => {
    const f = FINAL.reduce((x, s) => x + (p[s] ?? 0), 0);
    const bad = (p.FAILED ?? 0) + (p.UNDELIVERED ?? 0) + (p.EXPIRED ?? 0);
    return {
      ts: new Date(p.t).getTime(),
      delivered: f ? Math.round(((p.DELIVERED ?? 0) / f) * 1000) / 10 : null,
      failed: f ? Math.round((bad / f) * 1000) / 10 : null,
    };
  });
  const latency = a.series.map((p) => ({
    ts: new Date(p.t).getTime(), dispatch_p50: p.dispatch_p50, dispatch_p95: p.dispatch_p95, dlr_p50: p.dlr_p50,
  }));
  const fmtTs = (v: number) => tickLabel(new Date(v).toISOString());

  return (
    <div className="stack">
      <div className="kpis">
        <Kpi tone="brand" icon={<IconMessages />} label="Messages accepted" value={num(a.totals.messages)}
          sub={`${num(a.totals.segments)} segments · ${pct(a.totals.ucs2, a.totals.messages)} UCS-2`} />
        <Kpi tone="ok" icon={<IconCheck />} label="Delivery rate" value={pct(st.DELIVERED ?? 0, final)}
          sub={`${num(st.DELIVERED ?? 0)} delivered of ${num(final)} final · ${num(inFlight)} in flight`} />
        <Kpi tone="bad" icon={<IconX />} label="Not delivered" value={pct(failedLike, final)}
          sub={`${num(st.FAILED ?? 0)} failed · ${num(st.UNDELIVERED ?? 0)} undelivered · ${num(st.EXPIRED ?? 0)} expired`} />
        <Kpi tone="info" icon={<IconClock />} label="Accept → submitted" value={dur(a.totals.dispatch_p50)}
          sub={`p95 ${dur(a.totals.dispatch_p95)} · DLR p50 ${dur(a.totals.dlr_p50)}`} />
      </div>

      <section className="card">
        <div className="card-head">
          <div><h2>Status over time</h2><p>Messages accepted per {bucketLabel(a.bucket_seconds)}, coloured by their current status</p></div>
          <div className="seg">
            <button className={mode === "count" ? "on" : ""} onClick={() => setMode("count")}>Count</button>
            <button className={mode === "percent" ? "on" : ""} onClick={() => setMode("percent")}>Share %</button>
          </div>
        </div>
        <StackedBars data={a.series} xLabel={(d) => tickLabel(d.t)} series={STATUS_SERIES} percent={mode === "percent"} height={280} />
      </section>

      <div className="grid-3">
        <section className="card">
          <div className="card-head"><div><h2>Delivery vs failure rate</h2><p>Share of final messages per {bucketLabel(a.bucket_seconds)}</p></div></div>
          <LineChart data={rates} x={(d) => d.ts} xLabel={fmtTs} yMin={100} height={230}
            series={[
              { key: "delivered", label: "Delivered %", color: "#22c55e", area: true },
              { key: "failed", label: "Failed / undelivered / expired %", color: "#ef4444" },
            ]} />
        </section>
        <section className="card">
          <div className="card-head"><div><h2>Status mix</h2><p>All messages in the window</p></div></div>
          <Donut label={num(a.totals.messages)} sub="messages"
            slices={STATUSES.map((s) => ({ key: s, label: s.charAt(0) + s.slice(1).toLowerCase(), value: st[s] ?? 0, color: STATUS_COLORS[s] }))} />
        </section>
      </div>

      <div className="grid-3">
        <section className="card">
          <div className="card-head"><div><h2>Latency</h2><p>Accept → submitted (dispatch) and submitted → final (DLR), per bucket</p></div></div>
          <LineChart data={latency} x={(d) => d.ts} xLabel={fmtTs} height={230}
            series={[
              { key: "dispatch_p50", label: "Dispatch p50 (ms)", color: "#06b6d4", area: true },
              { key: "dispatch_p95", label: "Dispatch p95 (ms)", color: "#8b5cf6" },
              { key: "dlr_p50", label: "DLR p50 (ms)", color: "#f59e0b" },
            ]} />
        </section>
        <section className="card">
          <div className="card-head"><div><h2>Delivery attempts</h2><p>Carrier submits per message (retries on 429/503/timeout)</p></div></div>
          <BarList color="linear-gradient(90deg,#6366f1,#8b5cf6)"
            items={a.attempts.map((r) => ({ label: r.attempts === 0 ? "not attempted yet" : `${r.attempts} attempt${r.attempts > 1 ? "s" : ""}`, value: r.n }))} />
        </section>
      </div>

      <div className="grid-2">
        <section className="card flush">
          <div className="card-head" style={{ paddingBottom: 14 }}><div><h2>By tenant</h2><p>Outcome and spend in the window</p></div></div>
          {a.tenants.length === 0 ? <div className="state">No messages in this window.</div> : (
            <div className="table-wrap">
              <table className="list">
                <thead><tr><th>Tenant</th><th className="num">Messages</th><th className="num">Delivered</th><th className="num">Not delivered</th><th className="num">Spend</th></tr></thead>
                <tbody>
                  {a.tenants.map((t) => {
                    const total = Object.values(t.counts).reduce((x, n) => x + (n ?? 0), 0);
                    const f = FINAL.reduce((x, s) => x + (t.counts[s] ?? 0), 0);
                    return (
                      <tr key={t.tenant}>
                        <td><span className="tag">{t.tenant}</span><div style={{ minWidth: 160 }}><StatusBarMini counts={t.counts} /></div></td>
                        <td className="num">{num(total)}</td>
                        <td className="num ok">{pct(t.counts.DELIVERED ?? 0, f)}</td>
                        <td className="num bad">{pct(f - (t.counts.DELIVERED ?? 0), f)}</td>
                        <td className="num"><b>{usd(t.spend)}</b></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
        <section className="card">
          <div className="card-head"><div><h2>Last errors</h2><p>Most common <span className="mono">last_error</span> on messages in the window</p></div></div>
          <BarList color="linear-gradient(90deg,#f97316,#ef4444)" items={a.errors.map((e) => ({ label: <span className="mono">{e.error}</span>, value: e.n }))} />
        </section>
      </div>
    </div>
  );
}

function StatusBarMini({ counts }: { counts: Partial<Record<string, number>> }) {
  const total = STATUSES.reduce((x, s) => x + (counts[s] ?? 0), 0);
  return (
    <div className="statusbar" style={{ margin: "8px 0 0", height: 6 }}>
      {total > 0 && STATUSES.map((s) => (counts[s] ?? 0) > 0 && (
        <span key={s} title={`${s}: ${counts[s]}`} style={{ width: `${((counts[s] ?? 0) / total) * 100}%`, background: STATUS_COLORS[s] }} />
      ))}
    </div>
  );
}

function bucketLabel(s: number) {
  return s < 60 ? `${s} s` : s < 3600 ? `${s / 60} min` : `${s / 3600} h`;
}
