"use client";
import { useMutation, useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useEffect, useState } from "react";
import { api, Estimate, usd } from "@/lib/api";
import { ErrorBox, PageHead, useTenants } from "@/app/components";
import { IconCheck, IconSend } from "@/app/ui/icons";

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return v;
}

const SAMPLES = [
  { label: "OTP", text: "Your Acme OTP is 482913. It expires in 5 minutes." },
  { label: "GSM extension", text: "Hello {world} — price is 5€ [today] only ~ ^_^" },
  { label: "Bangla (UCS-2)", text: "আপনার কোড ১২৩৪" },
  { label: "Emoji", text: "Your order shipped 🎉📦" },
  { label: "Long (multi-part)", text: "ShopFast weekend deals: great prices on electronics, fashion and home goods. ".repeat(3).trim() },
];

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
  const perSeg = e ? (e.encoding === "GSM7" ? (e.segments > 1 ? 153 : 160) : (e.segments > 1 ? 67 : 70)) : 160;
  return (
    <>
      <PageHead title="Send message" sub="Goes through the same validation, billing and dispatch path as the public API." />
      <div className="send-grid">
        <form className="card form" onSubmit={(ev) => { ev.preventDefault(); send.mutate(); }}>
          <div className="form-row">
            <label>Tenant
              <select value={tenant} onChange={(x) => { setTenant(x.target.value); setFrom(x.target.value === "acme" ? "ACME" : "ShopFast"); }} disabled={tenants.isPending}>
                {tenants.data?.tenants.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select>
            </label>
            <label>Sender ID <input value={from} onChange={(x) => setFrom(x.target.value)} /></label>
          </div>
          <label>Recipient <span className="hint">E.164, e.g. +8801711000001</span>
            <input className="mono" value={to} onChange={(x) => setTo(x.target.value)} placeholder="+8801711000001" />
          </label>
          <label>Message
            <textarea rows={6} value={text} onChange={(x) => setText(x.target.value)}
              placeholder="Type a message, or pick a sample below" />
          </label>
          <div className="presets">
            {SAMPLES.map((s) => <button type="button" key={s.label} className="small" onClick={() => setText(s.text)}>{s.label}</button>)}
          </div>
          <div style={{ display: "flex", gap: 12, alignItems: "center", justifyContent: "flex-end" }}>
            {e?.price != null && <span className="muted">Charge on accept: <b style={{ color: "var(--text)" }}>{usd(e.price)}</b></span>}
            <button type="submit" className="primary" disabled={send.isPending || !text || e?.price == null}>
              <IconSend />{send.isPending ? "Sending…" : "Send message"}
            </button>
          </div>
          {send.isError && <ErrorBox error={send.error} />}
          {send.isSuccess && (
            <div className="banner ok fade-in">
              <IconCheck className="" />
              <span>Accepted and charged. <Link href={`/dashboard/messages/${send.data.id}`}>Watch it live →</Link></span>
            </div>
          )}
        </form>

        <aside className="card" aria-live="polite">
          <div className="card-head">
            <div><h2>Live estimate</h2><p>Computed by the gateway as you type</p></div>
            {est.isFetching && <span className="muted small">updating…</span>}
          </div>
          {est.isError ? <div className="banner bad">Estimate unavailable</div> : (
            <>
              <div className="stat-list">
                <div className="stat"><div className="label">Encoding</div><div className="value">{e ? (e.encoding === "GSM7" ? "GSM-7" : "UCS-2") : "—"}</div></div>
                <div className="stat"><div className="label">{e?.encoding === "UCS2" ? "UTF-16 units" : "Septets"}</div><div className="value">{e?.units ?? 0}</div></div>
                <div className="stat"><div className="label">Segments</div><div className="value">{e?.segments ?? 0}</div></div>
                <div className="stat"><div className="label">Price</div>
                  <div className="value">{e?.price == null ? <span className="bad" style={{ fontSize: 14 }}>no route</span> : usd(e.price)}</div>
                </div>
              </div>
              <div className="segs">{Array.from({ length: Math.min(e?.segments ?? 0, 12) }, (_, i) => <span key={i} />)}</div>
              <p className="muted small" style={{ marginBottom: 0 }}>
                {e?.price_per_segment != null && <>{usd(e.price_per_segment)} per segment · </>}
                up to {perSeg} {e?.encoding === "UCS2" ? "units" : "septets"} per segment
              </p>
              <div className="phone">
                <div className="from">{from || "Sender"} · now</div>
                <div className="bubble">{text || <span className="muted">Your message preview</span>}</div>
              </div>
            </>
          )}
        </aside>
      </div>
    </>
  );
}
