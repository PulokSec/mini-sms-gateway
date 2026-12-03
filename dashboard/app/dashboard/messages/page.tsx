"use client";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { api, MessageList, STATUSES, time, usd } from "@/lib/api";
import { ErrorBox, Loading, PageHead, StatusPill, useTenants } from "@/app/components";
import { IconInbox, IconRefresh, IconSend } from "@/app/ui/icons";

const PAGE = 50;

export default function MessagesPage() {
  const router = useRouter();
  const tenants = useTenants();
  const [tenant, setTenant] = useState("");
  const [status, setStatus] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [ref, setRef] = useState("");
  const [page, setPage] = useState(0);

  const params = new URLSearchParams({ limit: String(PAGE), offset: String(page * PAGE) });
  if (tenant) params.set("tenant", tenant);
  if (status) params.set("status", status);
  if (from) params.set("from", new Date(from).toISOString());
  if (to) params.set("to", new Date(to).toISOString());
  if (ref.trim()) params.set("client_ref", ref.trim());

  const q = useQuery({
    queryKey: ["messages", params.toString()],
    queryFn: () => api<MessageList>(`messages?${params}`),
    placeholderData: keepPreviousData, // no flicker while live updates refetch
  });

  const reset = (fn: () => void) => { fn(); setPage(0); };
  const filtered = tenant || status || from || to || ref;

  return (
    <>
      <PageHead title="Messages" sub="Every message across tenants. Updates live as the dispatcher and DLRs move them.">
        <button onClick={() => q.refetch()} disabled={q.isFetching}><IconRefresh className={q.isFetching ? "spin" : ""} />Refresh</button>
        <Link href="/dashboard/send" className="btn primary"><IconSend />Send message</Link>
      </PageHead>

      <div className="card flush">
        <div className="filters">
          <label>Tenant
            <select value={tenant} onChange={(e) => reset(() => setTenant(e.target.value))}>
              <option value="">All tenants</option>
              {tenants.data?.tenants.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </label>
          <label>Status
            <select value={status} onChange={(e) => reset(() => setStatus(e.target.value))}>
              <option value="">All statuses</option>
              {STATUSES.map((s) => <option key={s}>{s}</option>)}
            </select>
          </label>
          <label>From <input type="datetime-local" value={from} onChange={(e) => reset(() => setFrom(e.target.value))} /></label>
          <label>To <input type="datetime-local" value={to} onChange={(e) => reset(() => setTo(e.target.value))} /></label>
          <label>Client ref <input value={ref} placeholder="exact match" onChange={(e) => reset(() => setRef(e.target.value))} /></label>
          {filtered && (
            <button className="ghost" onClick={() => reset(() => { setTenant(""); setStatus(""); setFrom(""); setTo(""); setRef(""); })}>Clear filters</button>
          )}
        </div>

        {q.isPending ? <div style={{ padding: 20 }}><Loading what="messages" rows={6} /></div>
          : q.isError ? <div style={{ padding: 20 }}><ErrorBox error={q.error} onRetry={() => q.refetch()} /></div>
          : q.data.total === 0 ? (
            <div className="state">
              <IconInbox className="" />
              <p>No messages match these filters.</p>
              <Link href="/dashboard/send">Send a test message →</Link>
            </div>
          ) : (
            <>
              <div className="table-wrap">
                <table className="list">
                  <thead>
                    <tr><th>Created</th><th>Tenant</th><th>To</th><th>Text</th><th>Encoding</th><th className="num">Price</th><th className="num">Tries</th><th>Status</th></tr>
                  </thead>
                  <tbody>
                    {q.data.messages.map((m) => (
                      <tr key={m.id} className="click" onClick={() => router.push(`/dashboard/messages/${m.id}`)}>
                        <td className="small"><Link href={`/dashboard/messages/${m.id}`} onClick={(e) => e.stopPropagation()}>{time(m.created_at)}</Link></td>
                        <td><span className="tag">{m.tenant_id}</span></td>
                        <td className="mono">{m.to}</td>
                        <td className="text" title={m.text}>{m.text}</td>
                        <td className="small">{m.encoding} · {m.segments} seg</td>
                        <td className="num">{usd(m.price)}</td>
                        <td className="num">{m.attempts}</td>
                        <td><StatusPill status={m.status} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="pager">
                <span>{(page * PAGE + 1).toLocaleString()}–{Math.min((page + 1) * PAGE, q.data.total).toLocaleString()} of {q.data.total.toLocaleString()}{q.isFetching ? " · updating…" : ""}</span>
                <div>
                  <button disabled={page === 0} onClick={() => setPage(page - 1)}>← Prev</button>
                  <button disabled={(page + 1) * PAGE >= q.data.total} onClick={() => setPage(page + 1)}>Next →</button>
                </div>
              </div>
            </>
          )}
      </div>
    </>
  );
}
