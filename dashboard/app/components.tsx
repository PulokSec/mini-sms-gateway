"use client";
import { useQuery } from "@tanstack/react-query";
import { api, STATUSES, Tenant, usd } from "@/lib/api";
import { useLive } from "@/lib/live";

export function LiveBadge() {
  const s = useLive();
  return <span className={`live live-${s}`}>{s === "live" ? "● live" : s === "connecting" ? "○ connecting" : "○ offline (retrying)"}</span>;
}

export function StatusPill({ status }: { status: string }) {
  return <span className={`pill s-${status}`}>{status}</span>;
}

export function Loading({ what }: { what: string }) {
  return <div className="state">Loading {what}…</div>;
}

export function ErrorBox({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const msg = error instanceof Error ? error.message : String(error);
  return (
    <div className="state error" role="alert">
      <b>Something went wrong:</b> {msg}
      {onRetry && <button onClick={onRetry}>Retry</button>}
    </div>
  );
}

export function useTenants() {
  return useQuery({ queryKey: ["tenants"], queryFn: () => api<{ tenants: Tenant[] }>("tenants") });
}

export function TenantCards() {
  const q = useTenants();
  if (q.isPending) return <Loading what="tenants" />;
  if (q.isError) return <ErrorBox error={q.error} onRetry={() => q.refetch()} />;
  return (
    <div className="cards">
      {q.data.tenants.map((t) => (
        <section key={t.id} className="card">
          <h3>{t.name} <small>({t.id})</small></h3>
          <div className="balance">{usd(t.balance)}</div>
          <div className={t.consistent ? "ok" : "bad"}>
            {t.consistent ? "✓" : "✗"} balance = opening {usd(t.opening_balance)} − ledger {usd(t.ledger_sum)}
          </div>
          <table className="counts">
            <tbody>
              <tr>{STATUSES.map((s) => <th key={s}>{s}</th>)}</tr>
              <tr>{STATUSES.map((s) => <td key={s}>{t.counts[s] ?? 0}</td>)}</tr>
            </tbody>
          </table>
        </section>
      ))}
    </div>
  );
}
