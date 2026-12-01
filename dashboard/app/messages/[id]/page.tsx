"use client";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { use } from "react";
import { api, ApiError, MessageDetail, time, usd } from "@/lib/api";
import { ErrorBox, Loading, StatusPill } from "../../components";

export default function MessagePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const q = useQuery({
    queryKey: ["message", id],
    queryFn: () => api<MessageDetail>(`messages/${id}`),
    retry: (n, e) => !(e instanceof ApiError && e.status === 404) && n < 1,
  });

  if (q.isPending) return <Loading what="message" />;
  if (q.isError) {
    if (q.error instanceof ApiError && q.error.status === 404)
      return <div className="state empty">Message not found. <Link href="/">Back to list</Link></div>;
    return <ErrorBox error={q.error} onRetry={() => q.refetch()} />;
  }
  const m = q.data;
  return (
    <>
      <p><Link href="/">← Messages</Link></p>
      <h2>Message <span className="mono">{m.id}</span> <StatusPill status={m.status} /></h2>
      <dl className="grid">
        <dt>Tenant</dt><dd>{m.tenant_id}</dd>
        <dt>To / From</dt><dd className="mono">{m.to} ← {m.from}</dd>
        <dt>Text</dt><dd>{m.text}</dd>
        <dt>Encoding</dt><dd>{m.encoding}, {m.segments} segment(s), {usd(m.price)}</dd>
        <dt>Client ref</dt><dd>{m.client_ref ?? "—"}</dd>
        <dt>Carrier id</dt><dd className="mono">{m.carrier_id ?? "—"}</dd>
        <dt>Attempts</dt><dd>{m.attempts}{m.last_error ? ` (last error: ${m.last_error})` : ""}</dd>
        <dt>Created / Submitted / Final</dt><dd>{time(m.created_at)} / {time(m.submitted_at)} / {time(m.final_at)}</dd>
      </dl>
      <h3>Event history</h3>
      {m.events.length === 0 ? <div className="state empty">No events yet.</div> : (
        <table className="list">
          <thead><tr><th>#</th><th>Time</th><th>Kind</th><th>Change</th><th>Detail</th></tr></thead>
          <tbody>
            {m.events.map((e) => (
              <tr key={e.id}>
                <td>{e.id}</td>
                <td>{time(e.at)}</td>
                <td>{e.kind}</td>
                <td>{e.to_status ? <>{e.from_status ?? "∅"} → <StatusPill status={e.to_status} /></> : ""}</td>
                <td className="mono small">{Object.keys(e.detail).length ? JSON.stringify(e.detail) : ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}
