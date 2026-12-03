"use client";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { use } from "react";
import { api, ApiError, MessageDetail, time, usd } from "@/lib/api";
import { ErrorBox, Loading, StatusPill } from "@/app/components";
import { IconArrowLeft } from "@/app/ui/icons";

export default function MessagePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const q = useQuery({
    queryKey: ["message", id],
    queryFn: () => api<MessageDetail>(`messages/${id}`),
    retry: (n, e) => !(e instanceof ApiError && e.status === 404) && n < 1,
  });

  const back = <Link href="/dashboard/messages" className="crumb"><IconArrowLeft className="" /> Messages</Link>;
  if (q.isPending) return <>{back}<div className="card"><Loading what="message" rows={6} /></div></>;
  if (q.isError) {
    if (q.error instanceof ApiError && q.error.status === 404)
      return <>{back}<div className="card state">Message not found. <Link href="/dashboard/messages">Back to list</Link></div></>;
    return <>{back}<ErrorBox error={q.error} onRetry={() => q.refetch()} /></>;
  }
  const m = q.data;
  return (
    <>
      {back}
      <div className="page-head">
        <div>
          <h1 style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>Message <StatusPill status={m.status} /></h1>
          <p className="mono break">{m.id}</p>
        </div>
      </div>

      <div className="grid-3">
        <div className="stack">
          <section className="card">
            <div className="card-head"><h2>Details</h2><span className="tag">{m.tenant_id}</span></div>
            <dl className="dl">
              <dt>To</dt><dd className="mono">{m.to}</dd>
              <dt>From</dt><dd>{m.from}</dd>
              <dt>Encoding</dt><dd>{m.encoding} · {m.segments} segment(s)</dd>
              <dt>Price</dt><dd><b>{usd(m.price)}</b></dd>
              <dt>Client ref</dt><dd className="mono">{m.client_ref ?? "—"}</dd>
              <dt>Carrier id</dt><dd className="mono">{m.carrier_id ?? "—"}</dd>
              <dt>Attempts</dt><dd>{m.attempts}{m.last_error && <span className="bad"> · last error: {m.last_error}</span>}</dd>
              <dt>Created</dt><dd>{time(m.created_at)}</dd>
              <dt>Submitted</dt><dd>{time(m.submitted_at)}</dd>
              <dt>Final</dt><dd>{time(m.final_at)}</dd>
            </dl>
          </section>
          <section className="card">
            <div className="card-head"><h2>Text</h2><span className="muted small">{m.text.length} chars</span></div>
            <div className="bubble">{m.text}</div>
          </section>
        </div>

        <section className="card">
          <div className="card-head"><div><h2>Event history</h2><p>{m.events.length} events, oldest first</p></div></div>
          {m.events.length === 0 ? <div className="state">No events yet.</div> : (
            <ul className="timeline">
              {m.events.map((e) => (
                <li key={e.id} className="fade-in">
                  <span className={`node ${e.kind}`} />
                  <div className="row">
                    <b className="small">{e.kind.replace("_", " ")}</b>
                    {e.to_status && <><span className="muted small">{e.from_status ?? "∅"} →</span><StatusPill status={e.to_status} /></>}
                  </div>
                  <div className="muted small">{time(e.at)}</div>
                  {Object.keys(e.detail).length > 0 && <pre className="mono">{JSON.stringify(e.detail, null, 1)}</pre>}
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </>
  );
}
