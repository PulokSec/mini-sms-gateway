"use client";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { api, MessageList, STATUSES, time, usd } from "@/lib/api";
import { ErrorBox, Loading, StatusPill, TenantCards, useTenants } from "./components";

const PAGE = 50;

export default function MessagesPage() {
  const tenants = useTenants();
  const [tenant, setTenant] = useState("");
  const [status, setStatus] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [page, setPage] = useState(0);

  const params = new URLSearchParams({ limit: String(PAGE), offset: String(page * PAGE) });
  if (tenant) params.set("tenant", tenant);
  if (status) params.set("status", status);
  if (from) params.set("from", new Date(from).toISOString());
  if (to) params.set("to", new Date(to).toISOString());

  const q = useQuery({
    queryKey: ["messages", params.toString()],
    queryFn: () => api<MessageList>(`messages?${params}`),
    placeholderData: keepPreviousData, // no flicker while live updates refetch
  });

  const reset = (fn: () => void) => { fn(); setPage(0); };

  return (
    <>
      <TenantCards />
      <h2>Messages</h2>
      <div className="filters">
        <label>Tenant
          <select value={tenant} onChange={(e) => reset(() => setTenant(e.target.value))}>
            <option value="">All</option>
            {tenants.data?.tenants.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
        </label>
        <label>Status
          <select value={status} onChange={(e) => reset(() => setStatus(e.target.value))}>
            <option value="">All</option>
            {STATUSES.map((s) => <option key={s}>{s}</option>)}
          </select>
        </label>
        <label>From <input type="datetime-local" value={from} onChange={(e) => reset(() => setFrom(e.target.value))} /></label>
        <label>To <input type="datetime-local" value={to} onChange={(e) => reset(() => setTo(e.target.value))} /></label>
        {(tenant || status || from || to) && (
          <button onClick={() => reset(() => { setTenant(""); setStatus(""); setFrom(""); setTo(""); })}>Clear</button>
        )}
      </div>

      {q.isPending ? <Loading what="messages" /> : q.isError ? <ErrorBox error={q.error} onRetry={() => q.refetch()} /> : q.data.total === 0 ? (
        <div className="state empty">No messages match these filters. Send one from <Link href="/send">Send test message</Link>.</div>
      ) : (
        <>
          <table className="list">
            <thead>
              <tr><th>Created</th><th>Tenant</th><th>To</th><th>Text</th><th>Enc / seg</th><th>Price</th><th>Tries</th><th>Status</th></tr>
            </thead>
            <tbody>
              {q.data.messages.map((m) => (
                <tr key={m.id}>
                  <td><Link href={`/messages/${m.id}`}>{time(m.created_at)}</Link></td>
                  <td>{m.tenant_id}</td>
                  <td className="mono">{m.to}</td>
                  <td className="text">{m.text}</td>
                  <td>{m.encoding} / {m.segments}</td>
                  <td>{usd(m.price)}</td>
                  <td>{m.attempts}</td>
                  <td><StatusPill status={m.status} /></td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="pager">
            <button disabled={page === 0} onClick={() => setPage(page - 1)}>← Prev</button>
            <span>{page * PAGE + 1}–{Math.min((page + 1) * PAGE, q.data.total)} of {q.data.total}{q.isFetching ? " · updating…" : ""}</span>
            <button disabled={(page + 1) * PAGE >= q.data.total} onClick={() => setPage(page + 1)}>Next →</button>
          </div>
        </>
      )}
    </>
  );
}
