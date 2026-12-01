"use client";
import { useMutation, useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useEffect, useState } from "react";
import { api, Estimate, usd } from "@/lib/api";
import { ErrorBox, useTenants } from "../components";

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return v;
}

export default function SendPage() {
  const tenants = useTenants();
  const [tenant, setTenant] = useState("acme");
  const [to, setTo] = useState("+8801711000001");
  const [from, setFrom] = useState("ACME");
  const [text, setText] = useState("");

  // The server is the single source of truth for encoding/segments/price; the
  // request is debounced so typing stays smooth.
  const dText = useDebounced(text, 150);
  const dTo = useDebounced(to, 150);
  const est = useQuery({
    queryKey: ["estimate", dText, dTo],
    queryFn: () => api<Estimate>(`estimate?${new URLSearchParams({ text: dText, to: dTo })}`),
    placeholderData: (prev) => prev,
  });

  const send = useMutation({
    mutationFn: () =>
      api<{ id: string; status: string }>("send", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() },
        body: JSON.stringify({ tenant_id: tenant, to, from, text }),
      }),
  });

  const e = est.data;
  return (
    <>
      <h2>Send test message</h2>
      <form className="send" onSubmit={(ev) => { ev.preventDefault(); send.mutate(); }}>
        <label>Tenant
          <select value={tenant} onChange={(x) => setTenant(x.target.value)} disabled={tenants.isPending}>
            {tenants.data?.tenants.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
        </label>
        <label>To (E.164) <input value={to} onChange={(x) => setTo(x.target.value)} placeholder="+8801711000001" /></label>
        <label>From (sender ID) <input value={from} onChange={(x) => setFrom(x.target.value)} /></label>
        <label>Text
          <textarea rows={5} value={text} onChange={(x) => setText(x.target.value)}
            placeholder="Try: Hello {world} € — or Bangla: আপনার কোড ১২৩৪ — or an emoji 🎉" />
        </label>
        <div className="estimate" aria-live="polite">
          {est.isError ? <span className="bad">Estimate unavailable</span> : e ? (
            <>
              <span><b>{e.encoding === "GSM7" ? "GSM-7" : "UCS-2"}</b></span>
              <span>{e.units} {e.encoding === "GSM7" ? "septets" : "UTF-16 units"}</span>
              <span><b>{e.segments}</b> segment(s)</span>
              <span>{e.price == null ? <span className="bad">no price for this destination</span> : <>price <b>{usd(e.price)}</b> ({usd(e.price_per_segment)}/segment)</>}</span>
              {est.isFetching && <span className="muted">…</span>}
            </>
          ) : <span className="muted">calculating…</span>}
        </div>
        <button type="submit" disabled={send.isPending || !text}>{send.isPending ? "Sending…" : "Send"}</button>
      </form>
      {send.isError && <ErrorBox error={send.error} />}
      {send.isSuccess && (
        <div className="state ok">Accepted. <Link href={`/messages/${send.data.id}`}>Watch it live →</Link></div>
      )}
    </>
  );
}
