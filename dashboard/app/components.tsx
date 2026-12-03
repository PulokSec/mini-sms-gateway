"use client";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { api, STATUS_COLORS, STATUSES, Tenant, usd } from "@/lib/api";
import { useLive } from "@/lib/live";
import {
  IconBolt, IconChart, IconCheck, IconMessages, IconMoon, IconOverview, IconSend, IconSpark, IconSun, IconX, Logo,
} from "./ui/icons";

const NAV = [
  { href: "/dashboard", label: "Overview", icon: IconOverview },
  { href: "/dashboard/messages", label: "Messages", icon: IconMessages },
  { href: "/dashboard/analytics", label: "Analytics", icon: IconChart },
  { href: "/dashboard/send", label: "Send message", icon: IconSend },
  { href: "/dashboard/load-test", label: "Load test", icon: IconBolt },
];

function NavLinks() {
  const path = usePathname();
  const active = (href: string) => (href === "/dashboard" ? path === href : path.startsWith(href));
  return (
    <nav className="nav">
      {NAV.map(({ href, label, icon: Icon }) => (
        <Link key={href} href={href} className={active(href) ? "active" : ""}>
          <Icon /><span>{label}</span>
        </Link>
      ))}
    </nav>
  );
}

export function Sidebar() {
  return (
    <>
      <aside className="sidebar">
        <Link href="/dashboard" className="brand">
          <Logo />
          <div><b>Mini SMS Gateway</b><span>Operations console</span></div>
        </Link>
        <div className="nav-label">Console</div>
        <NavLinks />
        <div className="nav-label">Product</div>
        <nav className="nav">
          <Link href="/"><IconSpark /><span>Home</span></Link>
        </nav>
        <div className="sidebar-foot">
          <LiveBadge />
          <ThemeToggle />
        </div>
      </aside>
      <header className="topbar">
        <Link href="/dashboard" className="brand" style={{ padding: 0 }}><Logo size={30} /></Link>
        <NavLinks />
        <div style={{ marginLeft: "auto", display: "flex", gap: 8, alignItems: "center" }}>
          <LiveBadge /><ThemeToggle />
        </div>
      </header>
    </>
  );
}

export function ThemeToggle() {
  const [dark, setDark] = useState<boolean | null>(null);
  useEffect(() => {
    const t = document.documentElement.dataset.theme;
    setDark(t ? t === "dark" : matchMedia("(prefers-color-scheme: dark)").matches);
  }, []);
  const toggle = () => {
    const next = !dark;
    setDark(next);
    document.documentElement.dataset.theme = next ? "dark" : "light";
    try { localStorage.setItem("theme", next ? "dark" : "light"); } catch { /* private mode */ }
  };
  return (
    <button className="icon-btn ghost" onClick={toggle} aria-label="Toggle dark mode" title="Toggle theme">
      {dark ? <IconSun /> : <IconMoon />}
    </button>
  );
}

export function LiveBadge() {
  const s = useLive();
  return (
    <span className={`live live-${s}`} title="Server-sent events from the gateway">
      <span className="dot" />{s === "live" ? "Live" : s === "connecting" ? "Connecting" : "Offline"}
    </span>
  );
}

export function PageHead({ title, sub, children }: { title: string; sub?: React.ReactNode; children?: React.ReactNode }) {
  return (
    <div className="page-head">
      <div><h1>{title}</h1>{sub && <p>{sub}</p>}</div>
      {children && <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>{children}</div>}
    </div>
  );
}

export function Kpi({ icon, tone, label, value, sub }: {
  icon: React.ReactNode; tone: string; label: string; value: React.ReactNode; sub?: React.ReactNode;
}) {
  return (
    <div className="card kpi">
      <div className={`kpi-icon tone-${tone}`}>{icon}</div>
      <div style={{ minWidth: 0 }}>
        <div className="label">{label}</div>
        <div className="value">{value}</div>
        {sub && <div className="sub">{sub}</div>}
      </div>
    </div>
  );
}

export function StatusPill({ status }: { status: string }) {
  return <span className={`pill s-${status}`}>{status}</span>;
}

export function Loading({ what, rows = 3 }: { what: string; rows?: number }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10, padding: 4 }} aria-label={`Loading ${what}`}>
      {Array.from({ length: rows }, (_, i) => <div key={i} className="skeleton" style={{ height: 18, width: `${90 - i * 12}%` }} />)}
    </div>
  );
}

export function ErrorBox({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const msg = error instanceof Error ? error.message : String(error);
  return (
    <div className="state error" role="alert">
      <span><b>Something went wrong:</b> {msg}</span>
      {onRetry && <button onClick={onRetry}>Retry</button>}
    </div>
  );
}

export function useTenants() {
  return useQuery({ queryKey: ["tenants"], queryFn: () => api<{ tenants: Tenant[] }>("tenants") });
}

const AVATAR: Record<string, string> = {
  acme: "linear-gradient(135deg,#0ea5e9,#2563eb)",
  shopfast: "linear-gradient(135deg,#f97316,#db2777)",
};

export function StatusBar({ counts }: { counts: Partial<Record<string, number>> }) {
  const total = STATUSES.reduce((a, s) => a + (counts[s] ?? 0), 0);
  return (
    <>
      <div className="statusbar">
        {total > 0 && STATUSES.map((s) => (counts[s] ?? 0) > 0 && (
          <span key={s} title={`${s}: ${counts[s]}`} style={{ width: `${((counts[s] ?? 0) / total) * 100}%`, background: STATUS_COLORS[s] }} />
        ))}
      </div>
      <div className="legend">
        {STATUSES.map((s) => (
          <span key={s}><i style={{ background: STATUS_COLORS[s] }} />{s.toLowerCase()} <b>{(counts[s] ?? 0).toLocaleString()}</b></span>
        ))}
      </div>
    </>
  );
}

export function TenantCards() {
  const q = useTenants();
  if (q.isPending) return <div className="grid-2"><div className="card"><Loading what="tenants" /></div><div className="card"><Loading what="tenants" /></div></div>;
  if (q.isError) return <ErrorBox error={q.error} onRetry={() => q.refetch()} />;
  return (
    <div className="grid-2">
      {q.data.tenants.map((t) => {
        const total = Object.values(t.counts).reduce((a, b) => a + (b ?? 0), 0);
        return (
          <section key={t.id} className="card fade-in">
            <div className="tenant-top">
              <div className="avatar" style={{ background: AVATAR[t.id] ?? "var(--brand)" }}>{t.name[0]}</div>
              <div style={{ flex: 1, minWidth: 0 }}>
                <h3>{t.name}</h3>
                <div className="muted small">{t.id} · {total.toLocaleString()} messages</div>
              </div>
              <span className={`check ${t.consistent ? "good" : "badc"}`} title="balance = opening − sum(ledger)">
                {t.consistent ? <IconCheck className="" /> : <IconX className="" />}
                {t.consistent ? "Ledger balanced" : "Ledger mismatch"}
              </span>
            </div>
            <div className="balance">{usd(t.balance)}</div>
            <div className="muted small">
              opening {usd(t.opening_balance)} − ledger {usd(t.ledger_sum)}
            </div>
            <StatusBar counts={t.counts} />
          </section>
        );
      })}
    </div>
  );
}
