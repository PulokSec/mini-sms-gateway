"use client";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { STATUS_COLORS, Status } from "@/lib/api";
import { ThemeToggle } from "../components";
import {
  IconArrowRight, IconBolt, IconChart, IconCheck, IconCoins, IconCopy, IconDatabase, IconGauge, IconKey, IconLayers,
  IconMessages, IconRefresh, IconRepeat, IconSend, IconShield, IconText, IconTower, IconWebhook, IconX, Logo,
} from "../ui/icons";

const REPO = "https://github.com/PulokSec/mini-sms-gateway";

/* ------------------------------------------------------------------ hooks */

function useReducedMotion() {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const m = matchMedia("(prefers-reduced-motion: reduce)");
    setReduced(m.matches);
    const on = () => setReduced(m.matches);
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, []);
  return reduced;
}

function useInView<T extends Element>(ref: React.RefObject<T | null>, margin = "0px") {
  const [inView, setInView] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => setInView(e.isIntersecting), { rootMargin: margin });
    io.observe(el);
    return () => io.disconnect();
  }, [ref, margin]);
  return inView;
}

/** Steps 0..len-1 every `ms` while `on`; with reduced motion it rests on the last (complete) step. */
function useTicker(len: number, ms: number, on: boolean) {
  const reduced = useReducedMotion();
  const [i, setI] = useState(0);
  useEffect(() => {
    if (!on || reduced) return;
    const t = setInterval(() => setI((x) => (x + 1) % len), ms);
    return () => clearInterval(t);
  }, [len, ms, on, reduced]);
  return reduced ? len - 1 : i;
}

/** Fades sections in as they scroll into view. */
function useReveal() {
  useEffect(() => {
    const els = document.querySelectorAll<HTMLElement>("[data-reveal]");
    const io = new IntersectionObserver((entries) => entries.forEach((e) => {
      if (e.isIntersecting) { e.target.classList.add("in"); io.unobserve(e.target); }
    }), { rootMargin: "0px 0px -8% 0px" });
    els.forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, []);
}

function useCountUp(target: number, run: boolean, ms = 1400) {
  const [v, setV] = useState(0);
  // Latched: once the stat has been seen it counts to the end, even if it scrolls away mid-count.
  const [started, setStarted] = useState(false);
  useEffect(() => { if (run) setStarted(true); }, [run]);
  useEffect(() => {
    if (!started) return;
    const t0 = performance.now();
    let raf = 0;
    const tick = (now: number) => {
      const p = Math.min(1, (now - t0) / ms);
      setV(target * (1 - (1 - p) ** 3));
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [started, target, ms]);
  return v;
}

/** A screenshot in both themes; CSS shows the one matching the current theme. */
function Shot({ name, alt, eager }: { name: string; alt: string; eager?: boolean }) {
  const loading = eager ? "eager" : "lazy";
  return (
    <>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img className="lp-light-only" src={`/screenshots/${name}.png`} alt={alt} loading={loading} width={2880} height={1800} />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img className="lp-dark-only" src={`/screenshots/${name}-dark.png`} alt={alt} loading={loading} width={2880} height={1800} />
    </>
  );
}

function Pill({ s, className = "" }: { s: Status; className?: string }) {
  return <span className={`pill s-${s} ${className}`}>{s}</span>;
}

function SectionHead({ kicker, title, sub }: { kicker: string; title: React.ReactNode; sub?: React.ReactNode }) {
  return (
    <div className="lp-head" data-reveal>
      <span className="lp-kicker">{kicker}</span>
      <h2>{title}</h2>
      {sub && <p>{sub}</p>}
    </div>
  );
}

/* ------------------------------------------------------------------ page */

export function Landing() {
  useReveal();
  return (
    <div className="lp">
      <Nav />
      <Hero />
      <Proof />
      <Pipeline />
      <Lifecycle />
      <Dispatch />
      <Reliability />
      <Features />
      <Gallery />
      <LoadTest />
      <Api />
      <Cta />
      <Footer />
    </div>
  );
}

function Nav() {
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const on = () => setScrolled(window.scrollY > 8);
    on();
    window.addEventListener("scroll", on, { passive: true });
    return () => window.removeEventListener("scroll", on);
  }, []);
  return (
    <header className={`lp-nav ${scrolled ? "scrolled" : ""}`}>
      <div className="lp-wrap lp-nav-in">
        <Link href="/" className="lp-brand"><Logo size={32} /><b>Mini SMS Gateway</b></Link>
        <nav className="lp-links">
          <a href="#how">How it works</a>
          <a href="#features">Features</a>
          <a href="#console">Console</a>
          <a href="#api">API</a>
        </nav>
        <div className="lp-nav-cta">
          <ThemeToggle />
          <Link href="/dashboard" className="btn primary">Open console <IconArrowRight /></Link>
        </div>
      </div>
    </header>
  );
}

function Hero() {
  return (
    <section className="lp-hero">
      <div className="lp-glow" aria-hidden="true" />
      <div className="lp-wrap lp-hero-in">
        <div className="lp-hero-copy">
          <span className="lp-chip"><span className="lp-dot" /> Multi-tenant CPaaS gateway</span>
          <h1>Send SMS at carrier speed.<br /><span className="lp-grad">Never charge twice.</span></h1>
          <p>
            Prepaid billing, a Postgres-backed queue, fair dispatch under one global 50&nbsp;msg/s limit,
            signed delivery receipts, tenant webhooks and a live operations console. One <code>docker compose up</code>.
          </p>
          <div className="lp-hero-cta">
            <Link href="/dashboard" className="btn primary lg">Open the console <IconArrowRight /></Link>
            <a href="#how" className="btn lg">See how it works</a>
          </div>
          <ul className="lp-stack">
            {["FastAPI", "asyncpg", "PostgreSQL 16", "Valkey", "Next.js 16", "TanStack Query"].map((s) => <li key={s}>{s}</li>)}
          </ul>
        </div>
        <div className="lp-hero-art" data-reveal>
          <div className="lp-browser">
            <div className="lp-browser-bar"><i /><i /><i /><span>localhost:3000/dashboard</span></div>
            <Shot name="overview" alt="Overview page: throughput, carrier link and tenant balances" eager />
          </div>
          <div className="lp-float f1">
            <Pill s="DELIVERED" />
            <div><b>OTP 482913</b><span>+880 17•• ••• 001 · 1.2 s</span></div>
          </div>
          <div className="lp-float f2">
            <IconGauge />
            <div><b>49 / 50 msg/s</b><span>peak in any second · 0 × 429</span></div>
          </div>
          <div className="lp-float f3">
            <span className="lp-ok"><IconCheck /></span>
            <div><b>Ledger balanced</b><span>balance = opening − ledger</span></div>
          </div>
        </div>
      </div>
    </section>
  );
}

function Proof() {
  const items = [
    ["10,230", "messages in the load test"],
    ["47.5/s", "average submit rate"],
    ["0", "double charges"],
    ["40", "automated tests"],
  ];
  return (
    <div className="lp-wrap lp-proof" data-reveal>
      {items.map(([v, l]) => <div key={l}><b>{v}</b><span>{l}</span></div>)}
    </div>
  );
}

/* ------------------------------------------------------------------ pipeline */

const PW = 1200, PH = 340;
const LOOP = "M130 90 H1070 Q1110 90 1110 130 V210 Q1110 250 1070 250 H100 Q60 250 60 210 V130 Q60 90 100 90 Z";
const NODES: {
  x: number; y: number; title: string; sub: string; icon: React.ReactNode; label: string; color: string; body: string; fact: string;
}[] = [
  { x: 130, y: 90, title: "Your app", sub: "POST /v1/messages", icon: <IconSend />, label: "POST", color: "#64748b",
    body: "A tenant calls the API with its X-API-Key, an optional Idempotency-Key, and up to 1,000 messages per batch.",
    fact: "202 Accepted · {id, status: \"ACCEPTED\", encoding, segments, price}" },
  { x: 350, y: 90, title: "API", sub: "validate · price · charge", icon: <IconShield />, label: "ACCEPTED", color: STATUS_COLORS.ACCEPTED,
    body: "Strict E.164 check, GSM-7 or UCS-2 encoding, segment count and price. The balance is charged in the same transaction, and it can never go below zero.",
    fact: "CHECK (balance >= 0) · ledger CHARGE · integer micro-USD" },
  { x: 570, y: 90, title: "Postgres queue", sub: "row = queue entry", icon: <IconDatabase />, label: "QUEUED", color: STATUS_COLORS.QUEUED,
    body: "The message row is the queue entry. ACCEPTED → QUEUED commits with the charge, and NOTIFY wakes the dispatchers and the live dashboard.",
    fact: "pg_notify → SSE → dashboard refetch (≤ 1/s)" },
  { x: 790, y: 90, title: "Dispatchers ×2", sub: "SKIP LOCKED leases", icon: <IconLayers />, label: "QUEUED", color: STATUS_COLORS.QUEUED,
    body: "Workers claim small batches with FOR UPDATE SKIP LOCKED and a 30 s lease. Small claims keep dispatch fair, so an OTP never waits behind a 10k campaign.",
    fact: "CLAIM_BATCH = 8 · LEASE_SECONDS = 30" },
  { x: 990, y: 90, title: "Token bucket", sub: "48/s + burst 2", icon: <IconGauge />, label: "QUEUED", color: STATUS_COLORS.QUEUED,
    body: "One Redis/Valkey token bucket (a Lua script) is shared by every dispatcher, so the whole fleet stays under the carrier's 50 msg/s.",
    fact: "rate·1s + burst ≤ 50 in any 1-second window" },
  { x: 1110, y: 170, title: "Carrier", sub: "submit · retry", icon: <IconTower />, label: "SUBMITTED", color: STATUS_COLORS.SUBMITTED,
    body: "429, 5xx and timeouts are retried with jittered exponential backoff, always with the same message_id. A 400 is permanent and is never retried.",
    fact: "backoff 0.5 s, 1 s, 2 s … ≤ 30 s · MAX_ATTEMPTS = 6" },
  { x: 950, y: 250, title: "DLR endpoint", sub: "HMAC verified", icon: <IconKey />, label: "DELIVERED", color: STATUS_COLORS.DELIVERED,
    body: "Delivery receipts must carry a valid X-Signature. Anything else gets 401 and changes nothing. Early and duplicate DLRs go through an inbox.",
    fact: "401 on missing / wrong / tampered signature" },
  { x: 680, y: 250, title: "Finalize", sub: "forward-only · refund", icon: <IconCoins />, label: "DELIVERED", color: STATUS_COLORS.DELIVERED,
    body: "Status only moves forward, and every change is an event in the message's history. FAILED messages are refunded exactly once (UNIQUE message_id, kind).",
    fact: "DELIVERED · UNDELIVERED · EXPIRED · FAILED (+refund)" },
  { x: 410, y: 250, title: "Webhook outbox", sub: "signed · retried", icon: <IconWebhook />, label: "WEBHOOK", color: "#06b6d4",
    body: "Final statuses are written to an outbox in the same transaction, then POSTed to the tenant's callback with an HMAC signature and retried on their own.",
    fact: "{message_id, client_ref, status, to, segments, price, final_at}" },
];
const PERIOD = 18000;
const DOT_OFFSETS = [0.2, 0.4, 0.6, 0.8];

function Pipeline() {
  const wrap = useRef<HTMLDivElement>(null);
  const pathRef = useRef<SVGPathElement>(null);
  const leadRef = useRef<SVGGElement>(null);
  const dotRefs = useRef<(SVGCircleElement | null)[]>([]);
  const inView = useInView(wrap, "100px");
  const reduced = useReducedMotion();
  const [fracs, setFracs] = useState<number[] | null>(null);
  const [active, setActive] = useState(0);
  const prog = useRef(0.02);
  const base = useRef(0);
  const activeRef = useRef(0);

  // Where each node sits along the loop (0..1), so the lead packet can light it up on arrival.
  useEffect(() => {
    const p = pathRef.current!;
    const L = p.getTotalLength(), N = 800;
    const pts = Array.from({ length: N }, (_, i) => p.getPointAtLength((i / N) * L));
    setFracs(NODES.map((n) => {
      let best = 0, bd = Infinity;
      pts.forEach((pt, i) => { const d = (pt.x - n.x) ** 2 + (pt.y - n.y) ** 2; if (d < bd) { bd = d; best = i; } });
      return best / N;
    }));
  }, []);

  const draw = useCallback((f: number) => {
    const p = pathRef.current;
    if (!p || !fracs) return;
    const L = p.getTotalLength();
    const at = (x: number) => p.getPointAtLength((((x % 1) + 1) % 1) * L);
    const lp = at(f);
    leadRef.current?.setAttribute("transform", `translate(${lp.x.toFixed(1)} ${lp.y.toFixed(1)})`);
    DOT_OFFSETS.forEach((o, i) => {
      const c = dotRefs.current[i];
      if (!c) return;
      const g = (f + o) % 1, pt = at(g);
      c.setAttribute("cx", pt.x.toFixed(1));
      c.setAttribute("cy", pt.y.toFixed(1));
      const back = g > fracs[5];
      c.setAttribute("fill", !back ? "#8b5cf6" : i === 2 ? "#ef4444" : "#22c55e");
    });
    let idx = 0;
    fracs.forEach((fr, i) => { if (f >= fr) idx = i; });
    if (idx !== activeRef.current) { activeRef.current = idx; setActive(idx); }
  }, [fracs]);

  useEffect(() => {
    if (!fracs) return;
    draw(prog.current);
    if (!inView || reduced) return;
    base.current = performance.now() - prog.current * PERIOD;
    let raf = 0;
    const frame = (now: number) => {
      prog.current = ((now - base.current) / PERIOD) % 1;
      draw(prog.current);
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [fracs, inView, reduced, draw]);

  const jump = (i: number) => {
    if (!fracs) return;
    prog.current = fracs[i] + 0.002;
    base.current = performance.now() - prog.current * PERIOD;
    draw(prog.current);
  };

  const n = NODES[active];
  return (
    <section id="how" className="lp-section">
      <div className="lp-wrap">
        <SectionHead kicker="How it works" title={<>From <code>POST</code> to delivery receipt, in one loop</>}
          sub="Follow a message through the gateway. Click any stage to jump to it." />
        <div className="lp-pipe" ref={wrap} data-reveal>
          <div className="lp-pipe-diagram" style={{ aspectRatio: `${PW} / ${PH}` }}>
            <svg viewBox={`0 0 ${PW} ${PH}`} aria-hidden="true">
              <defs>
                <linearGradient id="lp-loop" x1="0" x2="1">
                  <stop offset="0" stopColor="var(--brand)" /><stop offset="1" stopColor="#06b6d4" />
                </linearGradient>
                <filter id="lp-blur"><feGaussianBlur stdDeviation="4" /></filter>
              </defs>
              <path d={LOOP} fill="none" stroke="var(--border-strong)" strokeWidth="2" />
              <path ref={pathRef} d={LOOP} fill="none" stroke="url(#lp-loop)" strokeWidth="2.5" strokeDasharray="6 10"
                className="lp-flow" opacity=".75" />
              <text x="600" y="174" className="lp-pipe-mid" textAnchor="middle">forward-only status · every change is an event</text>
              {DOT_OFFSETS.map((_, i) => (
                <circle key={i} ref={(el) => { dotRefs.current[i] = el; }} r="5" cx="-20" cy="-20" fill="#8b5cf6" />
              ))}
              <g ref={leadRef} transform="translate(-50 -50)">
                <circle r="16" fill={n.color} opacity=".35" filter="url(#lp-blur)" />
                <circle r="8" fill={n.color} stroke="var(--surface)" strokeWidth="3" />
              </g>
            </svg>
            {NODES.map((nd, i) => (
              <button key={nd.title} type="button" onClick={() => jump(i)}
                className={`lp-node ${i === active ? "on" : ""}`}
                style={{ left: `${(nd.x / PW) * 100}%`, top: `${(nd.y / PH) * 100}%` }}>
                <span className="lp-node-ico">{nd.icon}</span>
                <span><b>{nd.title}</b><small>{nd.sub}</small></span>
              </button>
            ))}
          </div>
          <div className="lp-steps">
            {NODES.map((nd, i) => (
              <button key={nd.title} type="button" className={i === active ? "on" : ""} onClick={() => jump(i)}>
                <span>{i + 1}</span>{nd.title}
              </button>
            ))}
          </div>
          <div className="lp-step-detail" key={active}>
            <div className="lp-step-n" style={{ background: n.color }}>{active + 1}</div>
            <div>
              <h3>{n.title} <span className="pill" style={{ color: n.color, background: "var(--surface-2)" }}>{n.label}</span></h3>
              <p>{n.body}</p>
              <code>{n.fact}</code>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ lifecycle */

type Scenario = { final: Status; title: string; events: { at: number; kind: string; text: string; tone?: string }[] };
const SCENARIOS: Scenario[] = [
  { final: "DELIVERED", title: "Happy path", events: [
    { at: 0, kind: "STATUS", text: "∅ → ACCEPTED · charged $0.0035" },
    { at: 1, kind: "STATUS", text: "ACCEPTED → QUEUED" },
    { at: 2, kind: "ATTEMPT", text: "attempt 1 · 200 accepted · 293 ms" },
    { at: 2, kind: "STATUS", text: "QUEUED → SUBMITTED" },
    { at: 3, kind: "DLR", text: "DELIVRD (signed) → DELIVERED", tone: "ok" },
    { at: 3, kind: "WEBHOOK", text: "POST callback · 200" },
  ] },
  { final: "UNDELIVERED", title: "Handset unreachable", events: [
    { at: 0, kind: "STATUS", text: "∅ → ACCEPTED · charged $0.0035" },
    { at: 1, kind: "STATUS", text: "ACCEPTED → QUEUED" },
    { at: 2, kind: "RETRY", text: "attempt 1 · 503 · backoff 0.5 s", tone: "warn" },
    { at: 2, kind: "STATUS", text: "attempt 2 · 200 → SUBMITTED" },
    { at: 3, kind: "DLR", text: "UNDELIV → UNDELIVERED (no refund)", tone: "orange" },
    { at: 3, kind: "DLR_DUPLICATE", text: "duplicate DLR ignored" },
  ] },
  { final: "EXPIRED", title: "Validity ran out", events: [
    { at: 0, kind: "STATUS", text: "∅ → ACCEPTED · charged $0.0035" },
    { at: 1, kind: "STATUS", text: "ACCEPTED → QUEUED" },
    { at: 2, kind: "STATUS", text: "QUEUED → SUBMITTED" },
    { at: 3, kind: "DLR", text: "EXPIRED → EXPIRED", tone: "orange" },
    { at: 3, kind: "DLR", text: "late DELIVRD can't move it back" },
  ] },
  { final: "FAILED", title: "Permanent rejection", events: [
    { at: 0, kind: "STATUS", text: "∅ → ACCEPTED · charged $0.0035" },
    { at: 1, kind: "STATUS", text: "ACCEPTED → QUEUED" },
    { at: 2, kind: "ATTEMPT", text: "attempt 1 · 400 rejected · not retried", tone: "bad" },
    { at: 3, kind: "STATUS", text: "QUEUED → FAILED", tone: "bad" },
    { at: 3, kind: "REFUND", text: "refund −$0.0035 (exactly once)", tone: "ok" },
  ] },
];
const FINALS: Status[] = ["DELIVERED", "UNDELIVERED", "EXPIRED", "FAILED"];
const HOLD = 3;

function Lifecycle() {
  const ref = useRef<HTMLDivElement>(null);
  const inView = useInView(ref);
  const per = 4 + HOLD;
  const tick = useTicker(SCENARIOS.length * per, 850, inView);
  const [pick, setPick] = useState<number | null>(null);
  const si = pick ?? Math.floor(tick / per);
  const stage = pick != null ? 3 : Math.min(3, tick % per);
  const sc = SCENARIOS[si];
  const failed = sc.final === "FAILED";
  const cls = (i: number) => (failed && i === 2 ? "skip" : stage > i ? "done" : stage === i ? "now" : "todo");

  return (
    <section className="lp-section alt">
      <div className="lp-wrap">
        <SectionHead kicker="Message lifecycle" title="Every status change is recorded, and none can be undone"
          sub="Statuses only move forward. Early, duplicate and late delivery receipts can't move a message back." />
        <div className="lp-life" ref={ref} data-reveal>
          <div className="lp-life-tabs">
            {SCENARIOS.map((s, i) => (
              <button key={s.final} type="button" className={i === si ? "on" : ""}
                onClick={() => setPick(pick === i ? null : i)}>
                <i style={{ background: STATUS_COLORS[s.final] }} />{s.title}
              </button>
            ))}
            {pick != null && <button type="button" className="lp-resume" onClick={() => setPick(null)}><IconRefresh /> Auto-play</button>}
          </div>
          <div className="lp-life-body">
            <div className="lp-machine">
              {(["ACCEPTED", "QUEUED", "SUBMITTED"] as Status[]).map((s, i) => (
                <div key={s} className={`lp-state ${cls(i)}`}>
                  <Pill s={s} />
                  {i < 2 && <span className="lp-arrow" />}
                </div>
              ))}
              <span className={`lp-arrow ${stage >= 3 ? "lit" : ""}`} />
              <div className="lp-finals">
                {FINALS.map((f) => (
                  <div key={f} className={`lp-state ${stage >= 3 && f === sc.final ? "now final" : "todo"}`}>
                    <Pill s={f} />
                    {f === "FAILED" && <small>+ refund</small>}
                  </div>
                ))}
              </div>
            </div>
            <ol className="lp-events">
              {sc.events.filter((e) => e.at <= stage).map((e, i) => (
                <li key={`${si}-${i}`} className="lp-ev">
                  <span className={`node ${e.kind}`} />
                  <b>{e.kind}</b> <span className={e.tone ?? ""}>{e.text}</span>
                </li>
              ))}
            </ol>
          </div>
        </div>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ fair dispatch */

type Job = { id: number; t: "shop" | "otp"; born: number };
const VISIBLE = 11;

function Dispatch() {
  const ref = useRef<HTMLDivElement>(null);
  const inView = useInView(ref);
  const reduced = useReducedMotion();
  const sim = useRef({ id: 0, tick: 0, shop: [] as Job[], otp: [] as Job[], out: [] as Job[], last: "shop" as "shop" | "otp", sent: 0 });
  const [, force] = useState(0);
  const [wait, setWait] = useState<number | null>(null);

  if (sim.current.shop.length === 0) {
    const s = sim.current;
    s.shop = Array.from({ length: VISIBLE }, () => ({ id: s.id++, t: "shop" as const, born: 0 }));
    s.otp = [{ id: s.id++, t: "otp", born: 1 }];
  }

  useEffect(() => {
    if (!inView || reduced) return;
    const t = setInterval(() => {
      const s = sim.current;
      s.tick++;
      if (s.tick % 6 === 0) s.otp.push({ id: s.id++, t: "otp", born: s.tick });
      // Round-robin between tenants that have work: the OTP takes the very next slot.
      const pickOtp = s.otp.length > 0 && (s.last === "shop" || s.shop.length === 0);
      const job = pickOtp ? s.otp.shift()! : s.shop.shift()!;
      if (job.t === "otp") setWait(s.tick - job.born);
      else s.shop.push({ id: s.id++, t: "shop", born: s.tick });
      s.last = job.t;
      s.out = [job, ...s.out].slice(0, 9);
      s.sent++;
      force((x) => x + 1);
    }, 380);
    return () => clearInterval(t);
  }, [inView, reduced]);

  const s = sim.current;
  return (
    <section className="lp-section">
      <div className="lp-wrap lp-split">
        <div data-reveal>
          <SectionHead kicker="Fair, rate-limited dispatch" title="A 10,000-message campaign can't hold up an OTP"
            sub="Dispatchers claim 8 messages at a time and take tenants in turn. One token bucket, shared by every worker, keeps the fleet under the carrier's 50 msg/s." />
          <ul className="lp-bullets">
            <li><IconCheck /><span>In the load test, OTPs reached the carrier in <b>307 ms</b> (p50) during a full 10k campaign</span></li>
            <li><IconCheck /><span>The carrier never saw more than <b>49 submits</b> in any one second, and returned <b>0</b> 429s</span></li>
            <li><IconCheck /><span>Two dispatchers share one limit through an atomic Lua token bucket</span></li>
          </ul>
        </div>
        <div className="lp-sim" ref={ref} data-reveal>
          <div className="lp-lane">
            <div className="lp-lane-h"><span className="lp-sw shop" />ShopFast campaign <small>10,000 queued</small></div>
            <div className="lp-track">
              {s.shop.slice(0, VISIBLE).map((j, i) => (
                <span key={j.id} className="lp-job shop" style={{ right: `${i * 9}%` }} />
              ))}
            </div>
          </div>
          <div className="lp-lane">
            <div className="lp-lane-h"><span className="lp-sw otp" />Acme OTP <small>1 per second</small></div>
            <div className="lp-track">
              {s.otp.map((j, i) => <span key={j.id} className="lp-job otp" style={{ right: `${i * 9}%` }} />)}
            </div>
          </div>
          <div className="lp-gate">
            <IconGauge />
            <div><b>Token bucket</b><small>48 tokens/s + burst 2 · shared by all workers</small></div>
            <div className="lp-tokens">{Array.from({ length: 8 }, (_, i) => <i key={i} className={(s.tick + i) % 8 < 6 ? "full" : ""} />)}</div>
          </div>
          <div className="lp-lane">
            <div className="lp-lane-h"><IconTower /> To carrier <small>≤ 50 / s</small></div>
            <div className="lp-track out">
              {s.out.map((j, i) => <span key={j.id} className={`lp-job ${j.t}`} style={{ left: `${i * 11}%`, opacity: 1 - i * 0.09 }} />)}
            </div>
          </div>
          <div className="lp-sim-foot">
            <span>dispatched <b>{s.sent.toLocaleString()}</b></span>
            <span>last OTP waited <b>{wait == null ? "—" : wait === 0 ? "0 slots, sent at once" : `${wait} slot`}</b></span>
          </div>
        </div>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ reliability */

const RETRY = [
  { k: "attempt 1", v: "503 Service Unavailable", tone: "bad" },
  { k: "backoff", v: "wait 0.5 s (jittered)", tone: "muted" },
  { k: "attempt 2", v: "timeout after 5 s", tone: "warn" },
  { k: "backoff", v: "wait 1 s, same message_id", tone: "muted" },
  { k: "attempt 3", v: "200 accepted → SUBMITTED", tone: "ok" },
  { k: "DLR", v: "DELIVRD → DELIVERED", tone: "ok" },
];

function Reliability() {
  const ref = useRef<HTMLDivElement>(null);
  const inView = useInView(ref);
  const r = useTicker(RETRY.length + 3, 900, inView);
  const idem = useTicker(6, 1100, inView);
  return (
    <section className="lp-section alt">
      <div className="lp-wrap">
        <SectionHead kicker="Built for an unreliable carrier" title="Retries, idempotency and signed receipts"
          sub="The mock carrier fails on purpose: 3% 503s, 1% 400s, 1% timeouts, 10% duplicate DLRs and 5% DLRs that arrive before the submit response." />
        <div className="lp-rel" ref={ref} data-reveal>
          <article className="lp-card">
            <div className="lp-card-ico tone-warn"><IconRefresh /></div>
            <h3>Retry with backoff</h3>
            <p>429, 5xx and timeouts are retried. A 400 is final and gets refunded.</p>
            <ol className="lp-retry">
              {RETRY.map((e, i) => (
                <li key={i} className={i <= r ? "in" : ""}><span>{e.k}</span><b className={e.tone}>{e.v}</b></li>
              ))}
            </ol>
          </article>
          <article className="lp-card">
            <div className="lp-card-ico tone-brand"><IconRepeat /></div>
            <h3>Idempotent sends</h3>
            <p>The same <code>Idempotency-Key</code> and body replays the first response. A different body returns 422.</p>
            <div className="lp-idem">
              <div className={`lp-req ${idem >= 0 ? "in" : ""}`}><span>POST</span> Idempotency-Key: otp-42</div>
              <div className={`lp-res ${idem >= 1 ? "in" : ""}`}>202 · id b0f63c3c…</div>
              <div className={`lp-req ${idem >= 2 ? "in" : ""}`}><span>POST</span> Idempotency-Key: otp-42 <em>retry</em></div>
              <div className={`lp-res ${idem >= 3 ? "in" : ""}`}>202 · id b0f63c3c… <em>replayed</em></div>
              <div className={`lp-ledger ${idem >= 4 ? "in" : ""}`}><IconCoins /> 1 message · 1 CHARGE</div>
            </div>
          </article>
          <article className="lp-card">
            <div className="lp-card-ico tone-ok"><IconShield /></div>
            <h3>Signed delivery receipts</h3>
            <p>DLRs need a valid HMAC-SHA256 <code>X-Signature</code>. DLRs that arrive early wait in an inbox until the carrier id is known.</p>
            <div className="lp-sig">
              <div className="ok"><IconCheck /><span>valid signature</span><b>200 · status updated</b></div>
              <div className="bad"><IconX /><span>missing signature</span><b>401 · nothing changes</b></div>
              <div className="bad"><IconX /><span>tampered body</span><b>401 · nothing changes</b></div>
              <div className="muted"><IconMessages /><span>duplicate DLR</span><b>recorded, no effect</b></div>
            </div>
          </article>
        </div>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ features */

const FEATURES = [
  { icon: <IconKey />, tone: "brand", t: "Multi-tenant API keys", d: "Each tenant only sees its own data. Another tenant's message returns 404, never 403." },
  { icon: <IconRepeat />, tone: "info", t: "Idempotency-Key", d: "Same request twice gives one message and one charge, even when the two requests arrive at the same moment." },
  { icon: <IconCoins />, tone: "ok", t: "Prepaid billing", d: "Integer micro-USD. Charged when accepted, never below zero, and the ledger always matches the balance." },
  { icon: <IconText />, tone: "warn", t: "GSM-7 / UCS-2", d: "Extension characters count as 2. Bangla and emoji switch to UCS-2. Segments and price update as you type." },
  { icon: <IconGauge />, tone: "bad", t: "Global 50/s limit", d: "One Redis token bucket for every dispatcher, so the carrier never has to send a 429." },
  { icon: <IconLayers />, tone: "brand", t: "Fair dispatch", d: "Small claim batches and tenant round-robin give an OTP the next slot, even behind a 10k campaign." },
  { icon: <IconRefresh />, tone: "warn", t: "Retries with backoff", d: "429, 5xx and timeouts are retried with jittered exponential backoff, up to 6 attempts. A 400 is never retried." },
  { icon: <IconDatabase />, tone: "info", t: "Crash-safe leases", d: "Claimed rows carry a 30 s lease. If a dispatcher dies, another one picks its messages up." },
  { icon: <IconShield />, tone: "ok", t: "Signed DLRs", d: "HMAC-verified receipts. Early, duplicate and conflicting DLRs are handled without moving a status back." },
  { icon: <IconWebhook />, tone: "info", t: "Tenant webhooks", d: "Signed final-status callbacks from a transactional outbox, retried without blocking dispatch." },
  { icon: <IconChart />, tone: "brand", t: "Live console & analytics", d: "SSE fed by Postgres NOTIFY. Status over time, latency, delivery attempts and spend per tenant." },
  { icon: <IconBolt />, tone: "bad", t: "In-app load test", d: "Run the 10k campaign and OTP stream from the browser and get a PASS/FAIL billing check at the end." },
];

function Features() {
  return (
    <section id="features" className="lp-section">
      <div className="lp-wrap">
        <SectionHead kicker="Features" title="Everything an SMS gateway needs, in one docker compose"
          sub="Each feature is covered by an automated test or by the load test." />
        <div className="lp-features">
          {FEATURES.map((f, i) => (
            <article key={f.t} className="lp-feature" data-reveal style={{ transitionDelay: `${(i % 3) * 70}ms` }}>
              <div className={`lp-card-ico tone-${f.tone}`}>{f.icon}</div>
              <h3>{f.t}</h3>
              <p>{f.d}</p>
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ gallery */

const SHOTS = [
  { k: "overview", t: "Overview", d: "Live throughput against the 50/s limit, carrier counters, and tenant balances with a ledger check.", href: "/dashboard" },
  { k: "analytics", t: "Analytics", d: "Status over time, delivery vs failure rate, latency, delivery attempts, outcome per tenant and top errors.", href: "/dashboard/analytics" },
  { k: "messages", t: "Messages", d: "Filter by tenant, status and date. The list updates live over server-sent events.", href: "/dashboard/messages" },
  { k: "detail", t: "Message detail", d: "Every attempt, status change, DLR and webhook in order, with its payload.", href: "/dashboard/messages" },
  { k: "send", t: "Send", d: "Encoding, segments and price, computed by the gateway as you type.", href: "/dashboard/send" },
  { k: "load-test", t: "Load test", d: "Start a 10k campaign from the browser and watch the run against the rate limit.", href: "/dashboard/load-test" },
];

function Gallery() {
  const ref = useRef<HTMLDivElement>(null);
  const inView = useInView(ref);
  const [hover, setHover] = useState(false);
  const [pick, setPick] = useState<number | null>(null);
  const tick = useTicker(SHOTS.length, 6000, inView && !hover && pick == null);
  const i = pick ?? tick;
  const s = SHOTS[i];
  return (
    <section id="console" className="lp-section alt">
      <div className="lp-wrap">
        <SectionHead kicker="Operations console" title="See every message, live"
          sub="Screenshots of the console during a load test, shown in your current theme." />
        <div className="lp-gallery" ref={ref} data-reveal onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}>
          <div className="lp-tabs" role="tablist">
            {SHOTS.map((x, j) => (
              <button key={x.k} role="tab" aria-selected={j === i} className={j === i ? "on" : ""} onClick={() => setPick(j)}>
                {x.t}
                {j === i && pick == null && !hover && inView && <span className="lp-tab-bar" key={tick} />}
              </button>
            ))}
          </div>
          <div className="lp-browser big">
            <div className="lp-browser-bar"><i /><i /><i /><span>localhost:3000{s.href}</span></div>
            <div className="lp-shot" key={s.k}><Shot name={s.k} alt={`${s.t}: ${s.d}`} /></div>
          </div>
          <div className="lp-caption">
            <p>{s.d}</p>
            <Link href={s.href} className="btn">Open {s.t.toLowerCase()} <IconArrowRight /></Link>
          </div>
        </div>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ load test */

function Stat({ to, fmt, label, sub, run }: { to: number; fmt: (v: number) => string; label: string; sub: string; run: boolean }) {
  const v = useCountUp(to, run);
  return (
    <div className="lp-stat">
      <b>{fmt(v)}</b>
      <span>{label}</span>
      <small>{sub}</small>
    </div>
  );
}

function LoadTest() {
  const ref = useRef<HTMLDivElement>(null);
  const run = useInView(ref);
  const int = (v: number) => Math.round(v).toLocaleString();
  return (
    <section className="lp-section">
      <div className="lp-wrap">
        <SectionHead kicker="Load tested" title="10k campaign + 1 OTP/s against a flaky carrier"
          sub="Results of one real run: two dispatchers, the carrier's default failure rates, one machine." />
        <div className="lp-stats" ref={ref} data-reveal>
          <Stat run={run} to={10230} fmt={int} label="messages" sub="10,000 ShopFast + 230 Acme OTPs" />
          <Stat run={run} to={47.5} fmt={(v) => `${v.toFixed(1)}/s`} label="average submit rate" sub="10,655 submits including retries" />
          <Stat run={run} to={49} fmt={int} label="peak submits in 1 s" sub="limit 50 · 0 × 429" />
          <Stat run={run} to={307} fmt={(v) => `${Math.round(v)} ms`} label="OTP p50 to SUBMITTED" sub="p95 566 ms during the campaign" />
          <Stat run={run} to={102} fmt={int} label="FAILED, all refunded" sub="each exactly once" />
          <Stat run={run} to={0} fmt={() => "PASS"} label="billing check" sub="balance = opening − ledger" />
        </div>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ API */

const CODE: Record<string, React.ReactNode> = {
  Request: (
    <>
      <span className="c-k">curl</span> -X POST localhost:8000/v1/messages \{"\n"}
      {"  "}-H <span className="c-s">&apos;X-API-Key: acme-test-key&apos;</span> \{"\n"}
      {"  "}-H <span className="c-s">&apos;Idempotency-Key: otp-42&apos;</span> \{"\n"}
      {"  "}-H <span className="c-s">&apos;Content-Type: application/json&apos;</span> \{"\n"}
      {"  "}-d <span className="c-s">&apos;{"{"}&quot;to&quot;:&quot;+8801711000001&quot;,&quot;from&quot;:&quot;ACME&quot;,&quot;text&quot;:&quot;Your OTP is 123456&quot;{"}"}&apos;</span>
    </>
  ),
  Response: (
    <>
      <span className="c-c">HTTP/1.1 202 Accepted</span>{"\n"}
      {"{"}{"\n"}
      {"  "}<span className="c-p">&quot;id&quot;</span>: <span className="c-s">&quot;b0f63c3c-4231-4897-b1e2-28c60d7b981e&quot;</span>,{"\n"}
      {"  "}<span className="c-p">&quot;status&quot;</span>: <span className="c-s">&quot;ACCEPTED&quot;</span>,{"\n"}
      {"  "}<span className="c-p">&quot;encoding&quot;</span>: <span className="c-s">&quot;GSM7&quot;</span>,{"\n"}
      {"  "}<span className="c-p">&quot;segments&quot;</span>: <span className="c-n">1</span>,{"\n"}
      {"  "}<span className="c-p">&quot;price&quot;</span>: <span className="c-n">3500</span>{"  "}<span className="c-c">{"// micro-USD = $0.0035"}</span>{"\n"}
      {"}"}
    </>
  ),
  Webhook: (
    <>
      <span className="c-k">POST</span> https://tenant.example/callback{"\n"}
      <span className="c-c">X-Signature: sha256=…  (HMAC-SHA256 of the body)</span>{"\n"}
      {"{"}{"\n"}
      {"  "}<span className="c-p">&quot;message_id&quot;</span>: <span className="c-s">&quot;b0f63c3c-…&quot;</span>,{"\n"}
      {"  "}<span className="c-p">&quot;status&quot;</span>: <span className="c-s">&quot;DELIVERED&quot;</span>,{"\n"}
      {"  "}<span className="c-p">&quot;to&quot;</span>: <span className="c-s">&quot;+8801711000001&quot;</span>,{"\n"}
      {"  "}<span className="c-p">&quot;segments&quot;</span>: <span className="c-n">1</span>, <span className="c-p">&quot;price&quot;</span>: <span className="c-n">3500</span>,{"\n"}
      {"  "}<span className="c-p">&quot;final_at&quot;</span>: <span className="c-s">&quot;2026-12-03T20:23:41Z&quot;</span>{"\n"}
      {"}"}
    </>
  ),
  Errors: (
    <>
      <span className="c-c">{"// every error has the same shape"}</span>{"\n"}
      {"{"} <span className="c-p">&quot;error&quot;</span>: {"{"} <span className="c-p">&quot;code&quot;</span>: <span className="c-s">&quot;INVALID_PHONE_NUMBER&quot;</span>,{"\n"}
      {"             "}<span className="c-p">&quot;message&quot;</span>: <span className="c-s">&quot;to must be E.164&quot;</span>, <span className="c-p">&quot;field&quot;</span>: <span className="c-s">&quot;to&quot;</span> {"}"} {"}"}{"\n\n"}
      <span className="c-n">401</span> bad key{"   "}<span className="c-n">402</span> INSUFFICIENT_BALANCE{"\n"}
      <span className="c-n">422</span> INVALID_PHONE_NUMBER · UNSUPPORTED_DESTINATION{"\n"}
      {"    "}IDEMPOTENCY_KEY_REUSED · BATCH_TOO_LARGE
    </>
  ),
};
const CURL = `curl -X POST localhost:8000/v1/messages -H 'X-API-Key: acme-test-key' -H 'Idempotency-Key: otp-42' -H 'Content-Type: application/json' -d '{"to":"+8801711000001","from":"ACME","text":"Your OTP is 123456"}'`;

function Api() {
  const [tab, setTab] = useState("Request");
  const [copied, setCopied] = useState(false);
  const copy = () => {
    navigator.clipboard?.writeText(CURL).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }).catch(() => {});
  };
  return (
    <section id="api" className="lp-section alt">
      <div className="lp-wrap lp-split">
        <div data-reveal>
          <SectionHead kicker="API" title="A small, strict REST API"
            sub="Send one message or up to 1,000 in an all-or-nothing batch. Errors are clear and have the same shape everywhere. OpenAPI docs are at /docs." />
          <table className="lp-endpoints">
            <tbody>
              {[
                ["POST", "/v1/messages", "send one"], ["POST", "/v1/messages/batch", "≤ 1,000, all-or-nothing"],
                ["GET", "/v1/messages", "filter by status, date, client_ref"], ["GET", "/v1/messages/{id}", "with full event history"],
                ["GET", "/v1/balance", "balance + consistency check"], ["GET", "/v1/ledger", "every CHARGE and REFUND"],
                ["PUT", "/v1/webhook", "set your signed callback"],
              ].map(([m, p, d]) => (
                <tr key={p + m}><td><span className={`lp-m ${m}`}>{m}</span></td><td className="mono">{p}</td><td className="muted">{d}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="lp-code" data-reveal>
          <div className="lp-code-bar">
            {Object.keys(CODE).map((k) => <button key={k} type="button" className={k === tab ? "on" : ""} onClick={() => setTab(k)}>{k}</button>)}
            {tab === "Request" && (
              <button type="button" className="lp-copy" onClick={copy} aria-label="Copy curl command">
                {copied ? <IconCheck /> : <IconCopy />}{copied ? "Copied" : "Copy"}
              </button>
            )}
          </div>
          <pre key={tab}>{CODE[tab]}</pre>
        </div>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ CTA + footer */

function Cta() {
  return (
    <section className="lp-section">
      <div className="lp-wrap">
        <div className="lp-cta" data-reveal>
          <div>
            <h2>Run it locally in one command</h2>
            <p>Postgres, Valkey, the API, two dispatchers, the webhook sender, a mock carrier and this console.</p>
            <pre className="lp-cmd"><span className="c-c">$</span> docker compose up --build</pre>
          </div>
          <div className="lp-cta-btns">
            <Link href="/dashboard" className="btn primary lg">Open the console <IconArrowRight /></Link>
            <Link href="/dashboard/load-test" className="btn lg"><IconBolt /> Run a load test</Link>
            <a href={REPO} className="btn lg ghost" target="_blank" rel="noreferrer">View on GitHub</a>
          </div>
        </div>
      </div>
    </section>
  );
}

function Footer() {
  return (
    <footer className="lp-foot">
      <div className="lp-wrap lp-foot-in">
        <div className="lp-brand"><Logo size={26} /><b>Mini SMS Gateway</b></div>
        <nav>
          <Link href="/dashboard">Overview</Link><Link href="/dashboard/messages">Messages</Link><Link href="/dashboard/analytics">Analytics</Link>
          <Link href="/dashboard/send">Send</Link><Link href="/dashboard/load-test">Load test</Link>
          <a href={REPO} target="_blank" rel="noreferrer">GitHub</a>
        </nav>
        <span className="muted small">Built by Pulok Chowdhury</span>
      </div>
    </footer>
  );
}
