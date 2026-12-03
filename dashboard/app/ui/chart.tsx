"use client";
import { useEffect, useId, useMemo, useRef, useState } from "react";

export interface Series { key: string; label: string; color: string; area?: boolean }

interface Props<T> {
  data: T[];
  x: (d: T) => number;
  xLabel: (v: number) => string;
  series: Series[];
  height?: number;
  limit?: { value: number; label: string };
  yMin?: number;
}

const PAD = { l: 38, r: 12, t: 12, b: 24 };

/** Top of the y-axis: 4 equal steps of 1, 2, 2.5 or 5 x 10^n, so every tick is a round number. */
function niceMax(v: number) {
  const raw = Math.max(v, 4) / 4;
  const p = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * p).find((s) => s >= raw)!;
  return step * 4;
}

/** Dependency-free line/area chart with a hover cursor and tooltip. */
export function LineChart<T>({ data, x, xLabel, series, height = 240, limit, yMin }: Props<T>) {
  const id = useId().replace(/:/g, "");
  const ref = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<number | null>(null);
  const [W, setW] = useState(800);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(280, Math.round(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const H = height;
  const iw = W - PAD.l - PAD.r, ih = H - PAD.t - PAD.b;

  const { xs, x0, x1, ymax } = useMemo(() => {
    const xs = data.map(x);
    let m = yMin ?? 0;
    for (const d of data) for (const s of series) m = Math.max(m, Number((d as Record<string, unknown>)[s.key]) || 0);
    if (limit) m = Math.max(m, limit.value * 1.15);
    return { xs, x0: xs[0] ?? 0, x1: xs[xs.length - 1] ?? 1, ymax: niceMax(m) };
  }, [data, x, series, limit, yMin]);

  const sx = (v: number) => PAD.l + (x1 === x0 ? iw : ((v - x0) / (x1 - x0)) * iw);
  const sy = (v: number) => PAD.t + ih - (v / ymax) * ih;
  const val = (d: T, k: string) => Number((d as Record<string, unknown>)[k]) || 0;
  const ticks = [0, .25, .5, .75, 1].map((f) => Math.round(ymax * f));
  const xticks = data.length > 1 ? [0, .25, .5, .75, 1].map((f) => x0 + (x1 - x0) * f) : [];

  const onMove = (e: React.MouseEvent) => {
    const r = ref.current?.getBoundingClientRect();
    if (!r || !data.length) return;
    const px = ((e.clientX - r.left) / r.width) * W;
    const target = x0 + ((px - PAD.l) / iw) * (x1 - x0);
    let best = 0;
    for (let i = 1; i < xs.length; i++) if (Math.abs(xs[i] - target) < Math.abs(xs[best] - target)) best = i;
    setHover(best);
  };

  // Same root element in both branches, so the ResizeObserver keeps watching it.
  if (!data.length) return <div className="chart" ref={ref}><div className="state" style={{ height: H }}>No data yet</div></div>;

  const h = hover != null ? data[hover] : null;
  return (
    <div className="chart" ref={ref} onMouseMove={onMove} onMouseLeave={() => setHover(null)}>
      <svg viewBox={`0 0 ${W} ${H}`} style={{ height: H }}>
        <defs>
          {series.map((s) => (
            <linearGradient key={s.key} id={`${id}-${s.key}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor={s.color} stopOpacity=".28" />
              <stop offset="1" stopColor={s.color} stopOpacity="0" />
            </linearGradient>
          ))}
        </defs>
        {ticks.map((t) => (
          <g key={t}>
            <line className="grid-line" x1={PAD.l} x2={W - PAD.r} y1={sy(t)} y2={sy(t)} />
            <text className="axis" x={PAD.l - 8} y={sy(t) + 3.5} textAnchor="end">{t.toLocaleString()}</text>
          </g>
        ))}
        {xticks.map((t, i) => (
          <text key={i} className="axis" x={sx(t)} y={H - 6} textAnchor={i === 0 ? "start" : i === 4 ? "end" : "middle"}>{xLabel(t)}</text>
        ))}
        {limit && (
          <g>
            <line className="limit" x1={PAD.l} x2={W - PAD.r} y1={sy(limit.value)} y2={sy(limit.value)} />
            <text className="limit-label" x={W - PAD.r} y={sy(limit.value) - 5} textAnchor="end">{limit.label}</text>
          </g>
        )}
        {series.map((s) => {
          // A null/undefined value is a gap: the line breaks instead of bridging empty buckets.
          const runs: string[][] = [[]];
          for (const d of data) {
            const raw = (d as Record<string, unknown>)[s.key];
            if (raw == null) { if (runs[runs.length - 1].length) runs.push([]); continue; }
            runs[runs.length - 1].push(`${sx(x(d)).toFixed(1)},${sy(Number(raw) || 0).toFixed(1)}`);
          }
          return (
            <g key={s.key}>
              {runs.filter((r) => r.length).map((r, i) => {
                const line = `M${r.join("L")}`;
                const first = r[0].split(",")[0], last = r[r.length - 1].split(",")[0];
                return (
                  <g key={i}>
                    {s.area && <path d={`${line}L${last},${sy(0)}L${first},${sy(0)}Z`} fill={`url(#${id}-${s.key})`} />}
                    {r.length === 1
                      ? <circle cx={first} cy={r[0].split(",")[1]} r={3} fill={s.color} />
                      : <path d={line} fill="none" stroke={s.color} strokeWidth={2} strokeLinejoin="round" />}
                  </g>
                );
              })}
            </g>
          );
        })}
        {h && <line className="cursor" x1={sx(x(h))} x2={sx(x(h))} y1={PAD.t} y2={PAD.t + ih} />}
      </svg>
      {h && series.filter((s) => (h as Record<string, unknown>)[s.key] != null).map((s) => (
        <span key={s.key} style={{ position: "absolute", left: `${(sx(x(h)) / W) * 100}%`, top: sy(val(h, s.key)),
          width: 9, height: 9, margin: "-4.5px 0 0 -4.5px", borderRadius: "50%", background: s.color,
          border: "2px solid var(--surface)", pointerEvents: "none" }} />
      ))}
      {h && (
        <div className="tip" style={{ left: `${(sx(x(h)) / W) * 100}%`, top: 8 }}>
          <div className="muted" style={{ marginBottom: 4 }}>{xLabel(x(h))}</div>
          {series.map((s) => (
            <div key={s.key}><span><i style={{ background: s.color }} />{s.label}</span><b>{(h as Record<string, unknown>)[s.key] == null ? "—" : val(h, s.key).toLocaleString()}</b></div>
          ))}
        </div>
      )}
      <div className="legend" style={{ marginTop: 8 }}>
        {series.map((s) => <span key={s.key}><i style={{ background: s.color }} />{s.label}</span>)}
      </div>
    </div>
  );
}
