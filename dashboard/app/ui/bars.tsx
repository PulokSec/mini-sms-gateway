"use client";
import { useEffect, useRef, useState } from "react";
import type { Series } from "./chart";

const PAD = { l: 38, r: 12, t: 12, b: 24 };

function niceMax(v: number) {
  const raw = Math.max(v, 4) / 4;
  const p = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 2.5, 5, 10].map((m) => m * p).find((s) => s >= raw)! * 4;
}

interface Props<T> {
  data: T[];
  xLabel: (d: T) => string;
  series: Series[];
  height?: number;
  /** Show each bar as a share of its total (0–100%) instead of counts. */
  percent?: boolean;
}

/** Stacked bar chart (one bar per bucket) with a hover tooltip. */
export function StackedBars<T>({ data, xLabel, series, height = 260, percent = false }: Props<T>) {
  const ref = useRef<HTMLDivElement>(null);
  const [W, setW] = useState(800);
  const [hover, setHover] = useState<number | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(280, Math.round(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const H = height, iw = W - PAD.l - PAD.r, ih = H - PAD.t - PAD.b;
  const val = (d: T, k: string) => Number((d as Record<string, unknown>)[k]) || 0;
  const totals = data.map((d) => series.reduce((a, s) => a + val(d, s.key), 0));
  const ymax = percent ? 100 : niceMax(Math.max(0, ...totals));
  const slot = data.length ? iw / data.length : iw;
  const bw = Math.max(2, Math.min(28, slot * 0.72));
  const sy = (v: number) => PAD.t + ih - (v / ymax) * ih;
  const ticks = [0, .25, .5, .75, 1].map((f) => Math.round(ymax * f));
  const labelEvery = Math.max(1, Math.ceil(data.length / Math.max(2, Math.floor(iw / 70))));
  const h = hover != null ? data[hover] : null;

  return (
    <div className="chart" ref={ref} onMouseLeave={() => setHover(null)}>
      {!data.length ? <div className="state" style={{ height: H }}>No data yet</div> : (
        <>
          <svg viewBox={`0 0 ${W} ${H}`} style={{ height: H }}>
            {ticks.map((t) => (
              <g key={t}>
                <line className="grid-line" x1={PAD.l} x2={W - PAD.r} y1={sy(t)} y2={sy(t)} />
                <text className="axis" x={PAD.l - 8} y={sy(t) + 3.5} textAnchor="end">{percent ? `${t}%` : t.toLocaleString()}</text>
              </g>
            ))}
            {data.map((d, i) => {
              const x = PAD.l + slot * i + (slot - bw) / 2;
              let acc = 0;
              return (
                <g key={i} onMouseEnter={() => setHover(i)} opacity={hover == null || hover === i ? 1 : 0.55}>
                  <rect x={PAD.l + slot * i} y={PAD.t} width={slot} height={ih} fill="transparent" />
                  {series.map((s) => {
                    const v = val(d, s.key);
                    if (!v) return null;
                    const share = percent ? (totals[i] ? (v / totals[i]) * 100 : 0) : v;
                    const y0 = sy(acc), y1 = sy(acc + share);
                    acc += share;
                    return <rect key={s.key} x={x} y={y1} width={bw} height={Math.max(0, y0 - y1)} fill={s.color} rx={bw > 6 ? 2 : 0} />;
                  })}
                  {i % labelEvery === 0 && <text className="axis" x={x + bw / 2} y={H - 6} textAnchor="middle">{xLabel(d)}</text>}
                </g>
              );
            })}
          </svg>
          {h && hover != null && (
            <div className="tip" style={{ left: `${((PAD.l + slot * (hover + 0.5)) / W) * 100}%`, top: 8 }}>
              <div className="muted" style={{ marginBottom: 4 }}>{xLabel(h)} · {totals[hover].toLocaleString()} total</div>
              {series.filter((s) => val(h, s.key)).map((s) => (
                <div key={s.key}>
                  <span><i style={{ background: s.color }} />{s.label}</span>
                  <b>{val(h, s.key).toLocaleString()}{percent && totals[hover] ? ` (${((val(h, s.key) / totals[hover]) * 100).toFixed(0)}%)` : ""}</b>
                </div>
              ))}
            </div>
          )}
        </>
      )}
      <div className="legend" style={{ marginTop: 8 }}>
        {series.map((s) => <span key={s.key}><i style={{ background: s.color }} />{s.label}</span>)}
      </div>
    </div>
  );
}

/** Donut with a centre label; slices are hoverable. */
export function Donut({ slices, size = 190, label, sub }: {
  slices: { key: string; label: string; value: number; color: string }[];
  size?: number; label: React.ReactNode; sub?: React.ReactNode;
}) {
  const [hover, setHover] = useState<string | null>(null);
  const total = slices.reduce((a, s) => a + s.value, 0);
  const r = 42, c = 2 * Math.PI * r;
  let off = 0;
  const hs = slices.find((s) => s.key === hover);
  return (
    <div style={{ display: "flex", gap: 22, alignItems: "center", flexWrap: "wrap" }}>
      <div style={{ position: "relative", width: size, height: size, flex: "none" }}>
        <svg viewBox="0 0 100 100" width={size} height={size} style={{ transform: "rotate(-90deg)" }}>
          <circle cx="50" cy="50" r={r} fill="none" stroke="var(--surface-2)" strokeWidth="11" />
          {total > 0 && slices.filter((s) => s.value > 0).map((s) => {
            const len = (s.value / total) * c;
            const el = (
              <circle key={s.key} cx="50" cy="50" r={r} fill="none" stroke={s.color}
                strokeWidth={hover === s.key ? 14 : 11} strokeDasharray={`${len} ${c - len}`} strokeDashoffset={-off}
                style={{ transition: "stroke-width .15s", cursor: "pointer" }}
                onMouseEnter={() => setHover(s.key)} onMouseLeave={() => setHover(null)} />
            );
            off += len;
            return el;
          })}
        </svg>
        <div style={{ position: "absolute", inset: 0, display: "grid", placeItems: "center", textAlign: "center", pointerEvents: "none" }}>
          <div>
            <div style={{ fontSize: 22, fontWeight: 700 }}>{hs ? `${((hs.value / total) * 100).toFixed(1)}%` : label}</div>
            <div className="muted small">{hs ? hs.label : sub}</div>
          </div>
        </div>
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 7, minWidth: 160, flex: 1 }}>
        {slices.map((s) => (
          <div key={s.key} className="small" onMouseEnter={() => setHover(s.key)} onMouseLeave={() => setHover(null)}
            style={{ display: "flex", justifyContent: "space-between", gap: 12, opacity: hover && hover !== s.key ? .5 : 1 }}>
            <span><i style={{ display: "inline-block", width: 9, height: 9, borderRadius: 3, background: s.color, marginRight: 8 }} />{s.label}</span>
            <span><b>{s.value.toLocaleString()}</b> <span className="muted">{total ? `${((s.value / total) * 100).toFixed(1)}%` : ""}</span></span>
          </div>
        ))}
      </div>
    </div>
  );
}

/** Horizontal bar list, e.g. error reasons or attempts. */
export function BarList({ items, color = "var(--brand)" }: { items: { label: React.ReactNode; value: number }[]; color?: string }) {
  const max = Math.max(1, ...items.map((i) => i.value));
  if (!items.length) return <div className="state">Nothing in this window.</div>;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      {items.map((it, i) => (
        <div key={i}>
          <div className="small" style={{ display: "flex", justifyContent: "space-between", gap: 12, marginBottom: 4 }}>
            <span className="text" style={{ maxWidth: "80%" }}>{it.label}</span><b>{it.value.toLocaleString()}</b>
          </div>
          <div className="gauge"><span style={{ width: `${(it.value / max) * 100}%`, background: color }} /></div>
        </div>
      ))}
    </div>
  );
}
