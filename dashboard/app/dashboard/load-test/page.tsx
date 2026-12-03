"use client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { api, LoadPhase, LoadRun, num, STATUS_COLORS, usd } from "@/lib/api";
import { ErrorBox, Kpi, PageHead, StatusBar } from "@/app/components";
import { LineChart } from "@/app/ui/chart";
import { IconBolt, IconCheck, IconClock, IconMessages, IconPlay, IconStop, IconTower, IconX } from "@/app/ui/icons";

const PRESETS = [
  { label: "Smoke", batches: 1, batch_size: 100, otp_interval: 1 },
  { label: "Medium", batches: 3, batch_size: 1000, otp_interval: 1 },
  { label: "Brief (10k)", batches: 10, batch_size: 1000, otp_interval: 1 },
];
const STEPS: { key: LoadPhase[]; label: string }[] = [
  { key: ["starting", "sending"], label: "Accept campaign" },
  { key: ["dispatching"], label: "Dispatch at ≤50/s" },
  { key: ["draining"], label: "Drain OTPs" },
  { key: ["reporting", "done"], label: "Report" },
];
const FINAL = ["DELIVERED", "UNDELIVERED", "EXPIRED", "FAILED"] as const;

function secs(s: number | null | undefined) {
  if (s == null) return "—";
  return s < 60 ? `${s.toFixed(1)}s` : `${Math.floor(s / 60)}m ${Math.round(s % 60)}s`;
}
const ms = (v: number | null | undefined) => (v == null ? "—" : `${v.toLocaleString()} ms`);

export default function LoadTestPage() {
  const qc = useQueryClient();
  const [cfg, setCfg] = useState(PRESETS[0]);
  const q = useQuery({
    queryKey: ["loadtest"],
    queryFn: () => api<{ run: LoadRun | null }>("loadtest"),
    refetchInterval: (query) => (query.state.data?.run?.running ? 1000 : false),
  });
  const start = useMutation({
    mutationFn: () => api<{ run: LoadRun }>("loadtest", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ batches: cfg.batches, batch_size: cfg.batch_size, otp_interval: cfg.otp_interval }),
    }),
    onSuccess: (d) => qc.setQueryData(["loadtest"], d),
  });
  const stop = useMutation({
    mutationFn: () => api<{ run: LoadRun }>("loadtest/stop", { method: "POST" }),
    onSuccess: (d) => qc.setQueryData(["loadtest"], d),
  });

  const run = q.data?.run ?? null;
  const running = !!run?.running;
  const total = cfg.batches * cfg.batch_size;

  return (
    <>
      <PageHead title="Load test"
        sub={<>A ShopFast campaign plus a steady stream of Acme OTPs, run inside the gateway. Same scenario as <span className="mono">scripts/load_test.py</span>.</>}>
        {running
          ? <button className="danger" onClick={() => stop.mutate()} disabled={stop.isPending}><IconStop />Stop</button>
          : <button className="primary" onClick={() => start.mutate()} disabled={start.isPending || q.isPending}><IconPlay />{start.isPending ? "Starting…" : "Start load test"}</button>}
      </PageHead>

      <div className="stack">
        <section className="card">
          <div className="card-head">
            <div><h2>Scenario</h2><p>{num(total)} campaign messages in {cfg.batches} batch(es) of {num(cfg.batch_size)}, plus one OTP every {cfg.otp_interval}s until the campaign is final</p></div>
            <div className="seg">
              {PRESETS.map((p) => (
                <button key={p.label} className={cfg.label === p.label ? "on" : ""} disabled={running}
                  onClick={() => setCfg(p)}>{p.label}</button>
              ))}
            </div>
          </div>
          <div className="form-row" style={{ gridTemplateColumns: "repeat(3, minmax(0, 1fr))" }}>
            <label>Batches <span className="hint">1–20</span>
              <input type="number" min={1} max={20} value={cfg.batches} disabled={running}
                onChange={(e) => setCfg({ ...cfg, label: "Custom", batches: Number(e.target.value) })} />
            </label>
            <label>Batch size <span className="hint">1–1,000</span>
              <input type="number" min={1} max={1000} value={cfg.batch_size} disabled={running}
                onChange={(e) => setCfg({ ...cfg, label: "Custom", batch_size: Number(e.target.value) })} />
            </label>
            <label>OTP interval (s) <span className="hint">0.2–10</span>
              <input type="number" min={0.2} max={10} step={0.1} value={cfg.otp_interval} disabled={running}
                onChange={(e) => setCfg({ ...cfg, label: "Custom", otp_interval: Number(e.target.value) })} />
            </label>
          </div>
          <p className="muted small" style={{ margin: "12px 0 0" }}>
            At 50 submits/s, {num(total)} messages take about {secs(total / 48)} to dispatch. The campaign is charged to ShopFast&apos;s real balance.
          </p>
          {start.isError && <div style={{ marginTop: 12 }}><ErrorBox error={start.error} /></div>}
        </section>

        {q.isError && <ErrorBox error={q.error} onRetry={() => q.refetch()} />}
        {run ? <RunView run={run} /> : !q.isPending && (
          <div className="card state">
            <IconBolt className="" />
            <p>No load test has run since the API started. Pick a preset and press <b>Start load test</b>.</p>
          </div>
        )}
      </div>
    </>
  );
}

function RunView({ run }: { run: LoadRun }) {
  const shop = run.counts.shopfast, acme = run.counts.acme;
  const shopFinal = FINAL.reduce((a, s) => a + shop[s], 0);
  const queued = shop.ACCEPTED + shop.QUEUED;
  const last = run.samples[run.samples.length - 1];
  const stepIndex = STEPS.findIndex((s) => s.key.includes(run.phase));
  const r = run.report;

  return (
    <>
      <section className="card fade-in">
        <div className="card-head">
          <div>
            <h2>Run <span className="mono">{run.id}</span></h2>
            <p>Started {new Date(run.started_at).toLocaleTimeString()} · {run.config.batches} × {num(run.config.batch_size)} · OTP every {run.config.otp_interval}s</p>
          </div>
          <PhaseBadge phase={run.phase} />
        </div>
        <div className="steps">
          {STEPS.map((s, i) => {
            const done = run.phase === "done" || (stepIndex >= 0 && i < stepIndex);
            const now = !done && i === stepIndex;
            return (
              <div key={s.label} style={{ display: "flex", alignItems: "center" }}>
                {i > 0 && <span className="step-sep" />}
                <span className={`step ${done ? "done" : now ? "now" : ""}`}>
                  <span className="n">{done ? "✓" : i + 1}</span>{s.label}
                </span>
              </div>
            );
          })}
        </div>
        {run.error && <div className={`banner ${run.phase === "stopped" ? "info" : "bad"}`} style={{ marginTop: 14 }}>{run.error}</div>}

        <div style={{ marginTop: 18 }}>
          <div className="muted small" style={{ display: "flex", justifyContent: "space-between", marginBottom: 6 }}>
            <span>Campaign progress</span>
            <span>{num(shopFinal)} final · {num(shop.SUBMITTED)} awaiting DLR · {num(queued)} queued / {num(run.total)}</span>
          </div>
          <div className="progress">
            {FINAL.map((s) => <span key={s} style={{ width: `${(shop[s] / run.total) * 100}%`, background: STATUS_COLORS[s] }} />)}
            <span style={{ width: `${(shop.SUBMITTED / run.total) * 100}%`, background: STATUS_COLORS.SUBMITTED }} />
            <span style={{ width: `${(queued / run.total) * 100}%`, background: STATUS_COLORS.QUEUED, opacity: .35 }} />
          </div>
        </div>
      </section>

      <div className="kpis">
        <Kpi tone="brand" icon={<IconClock />} label="Elapsed" value={secs(run.elapsed)}
          sub={run.campaign_accept_secs != null ? `campaign accepted in ${secs(run.campaign_accept_secs)}` : "accepting campaign…"} />
        <Kpi tone="info" icon={<IconTower />} label={r ? "Average submit rate" : "Submit rate"}
          value={`${(r ? r.avg_rate ?? 0 : last?.rate ?? 0).toFixed(1)}/s`}
          sub={`peak ${run.carrier.max_per_second ?? "—"}/s in any second · ${num(run.carrier.r429 ?? 0)} × 429`} />
        <Kpi tone="ok" icon={<IconMessages />} label="Campaign final" value={`${num(shopFinal)}`}
          sub={`${((shopFinal / run.total) * 100).toFixed(0)}% of ${num(run.total)}`} />
        <Kpi tone="warn" icon={<IconBolt />} label="Acme OTPs" value={num(run.otps_sent)}
          sub={`${num(FINAL.reduce((a, s) => a + acme[s], 0))} final · priority lane`} />
      </div>

      <div className="grid-2">
        <section className="card">
          <div className="card-head"><div><h2>Campaign pipeline</h2><p>ShopFast messages by stage</p></div></div>
          <LineChart data={run.samples} x={(d) => d.t} xLabel={(v) => `${Math.round(v)}s`} height={230}
            series={[
              { key: "queued", label: "Queued", color: "#6366f1", area: true },
              { key: "submitted", label: "Awaiting DLR", color: "#f59e0b" },
              { key: "final", label: "Final", color: "#22c55e", area: true },
            ]} />
        </section>
        <section className="card">
          <div className="card-head"><div><h2>Carrier submit rate</h2><p>Accepted submits per second (excludes 429s)</p></div></div>
          <LineChart data={run.samples} x={(d) => d.t} xLabel={(v) => `${Math.round(v)}s`} height={230}
            limit={{ value: 50, label: "limit 50/s" }}
            series={[{ key: "rate", label: "Submits/s", color: "#06b6d4", area: true }]} />
        </section>
      </div>

      <div className="grid-2">
        <section className="card">
          <div className="card-head"><div><h2>ShopFast</h2><p>Campaign, normal priority</p></div></div>
          <StatusBar counts={shop} />
        </section>
        <section className="card">
          <div className="card-head"><div><h2>Acme Bank</h2><p>OTPs, high priority</p></div></div>
          <StatusBar counts={acme} />
        </section>
      </div>

      {r && <Report run={run} />}
    </>
  );
}

function PhaseBadge({ phase }: { phase: LoadPhase }) {
  const tone = phase === "done" ? "pass" : phase === "failed" ? "fail" : "";
  const label = { starting: "Starting", sending: "Sending", dispatching: "Dispatching", draining: "Draining",
    reporting: "Building report", done: "Completed", failed: "Failed", stopped: "Stopped" }[phase];
  return <span className={`badge ${tone}`} style={tone ? undefined : { background: "var(--brand-soft)", color: "var(--brand)" }}>{label}</span>;
}

function Report({ run }: { run: LoadRun }) {
  const r = run.report!;
  const peakOk = (r.carrier_max_per_second ?? 0) <= 50;
  const otpOk = r.otp_latency_ms.p95 != null && r.otp_latency_ms.p95 < 5000;
  const checks = [
    { ok: peakOk, title: "Carrier limit respected", detail: `peak ${r.carrier_max_per_second ?? "—"} submits in any 1-second window (limit 50), ${num(r.r429)} × 429` },
    { ok: otpOk, title: "OTPs stay fast during the campaign", detail: `accept → SUBMITTED p50 ${ms(r.otp_latency_ms.p50)}, p95 ${ms(r.otp_latency_ms.p95)}, max ${ms(r.otp_latency_ms.max)} (n=${r.otp_latency_ms.n})` },
    { ok: r.billing_ok, title: "Billing consistent", detail: "balance = opening − ledger for every tenant; no message charged or refunded twice" },
    { ok: FINAL.reduce((a, s) => a + (r.final.shopfast[s] ?? 0), 0) === run.total, title: "Nothing lost", detail: `${num(run.total)} campaign messages all reached a final state` },
  ];
  return (
    <section className="card fade-in">
      <div className="card-head">
        <div><h2>Report</h2><p>Total {secs(r.total_secs)} · dispatch phase {secs(r.dispatch_secs)} · average {r.avg_rate ?? "—"} submits/s</p></div>
        <span className={`badge ${checks.every((c) => c.ok) ? "pass" : "fail"}`}>{checks.every((c) => c.ok) ? "ALL CHECKS PASS" : "CHECK FAILED"}</span>
      </div>
      <div className="grid-2">
        <div className="checks">
          {checks.map((c) => (
            <div key={c.title} className="row">
              <div><b>{c.title}</b><div className="muted small">{c.detail}</div></div>
              <span className={`badge ${c.ok ? "pass" : "fail"}`} style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                {c.ok ? <IconCheck className="" /> : <IconX className="" />}{c.ok ? "PASS" : "FAIL"}
              </span>
            </div>
          ))}
        </div>
        <div className="stack">
          <div className="mini-stats" style={{ marginTop: 0 }}>
            <div><b>{num(r.carrier_submits)}</b><span>carrier submits</span></div>
            <div><b>{num(r.r503)}</b><span>503 retried</span></div>
            <div><b>{num(r.r400)}</b><span>400 failed</span></div>
            <div><b>{num(r.timeouts)}</b><span>timeouts</span></div>
            <div><b>{num(r.duplicate_submits)}</b><span>deduped resubmits</span></div>
            <div><b>{num(r.dlr_sent)}</b><span>DLRs sent</span></div>
          </div>
          <div className="table-wrap">
            <table className="list">
              <thead><tr><th>Tenant</th>{FINAL.map((s) => <th key={s} className="num">{s.toLowerCase()}</th>)}</tr></thead>
              <tbody>
                {(["shopfast", "acme"] as const).map((t) => (
                  <tr key={t}><td><span className="tag">{t}</span></td>{FINAL.map((s) => <td key={s} className="num">{num(r.final[t][s])}</td>)}</tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
      <h3 style={{ margin: "20px 0 10px" }}>Billing</h3>
      <div className="table-wrap">
        <table className="list">
          <thead><tr><th>Tenant</th><th className="num">Opening</th><th className="num">Ledger sum</th><th className="num">Balance</th><th className="num">Charges</th><th className="num">Refunds</th><th className="num">Duplicates</th><th>Check</th></tr></thead>
          <tbody>
            {r.billing.map((b) => (
              <tr key={b.tenant}>
                <td><span className="tag">{b.tenant}</span></td>
                <td className="num">{usd(b.opening)}</td><td className="num">{usd(b.ledger_sum)}</td><td className="num"><b>{usd(b.balance)}</b></td>
                <td className="num">{num(b.charges)}</td><td className="num">{num(b.refunds)}</td><td className="num">{num(b.duplicates)}</td>
                <td><span className={`badge ${b.ok ? "pass" : "fail"}`}>{b.ok ? "OK" : "FAIL"}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="muted small" style={{ marginBottom: 0 }}>
        Look at individual messages on the <Link href="/dashboard/messages">Messages</Link> page (client refs start with <span className="mono">lt-{run.id}-</span>).
      </p>
    </section>
  );
}
