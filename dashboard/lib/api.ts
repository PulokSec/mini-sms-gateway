export type Status =
  | "ACCEPTED" | "QUEUED" | "SUBMITTED" | "DELIVERED" | "UNDELIVERED" | "EXPIRED" | "FAILED";

export const STATUSES: Status[] = [
  "ACCEPTED", "QUEUED", "SUBMITTED", "DELIVERED", "UNDELIVERED", "EXPIRED", "FAILED",
];

export interface Message {
  id: string; tenant_id: string; client_ref: string | null; to: string; from: string; text: string;
  encoding: "GSM7" | "UCS2"; segments: number; price: number; status: Status; attempts: number;
  carrier_id: string | null; last_error: string | null; created_at: string; submitted_at: string | null;
  final_at: string | null; updated_at: string;
}

export interface MessageEvent {
  id: number; kind: string; from_status: Status | null; to_status: Status | null;
  detail: Record<string, unknown>; at: string;
}

export interface MessageDetail extends Message { events: MessageEvent[] }

export interface MessageList { total: number; limit: number; offset: number; messages: Message[] }

export interface Tenant {
  id: string; name: string; callback_url: string | null; balance: number; opening_balance: number;
  ledger_sum: number; consistent: boolean; counts: Partial<Record<Status, number>>;
}

export interface Estimate {
  encoding: "GSM7" | "UCS2"; units: number; segments: number;
  price_per_segment: number | null; price: number | null;
}

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api/admin/${path}`, { cache: "no-store", ...init });
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    const err = body?.error;
    const msg = err?.message ?? (Array.isArray(body?.detail) ? body.detail[0]?.msg : null) ?? res.statusText;
    throw new ApiError(res.status, err?.code ?? "ERROR", msg);
  }
  return body as T;
}

/** Money is stored in micro-USD (1 USD = 1,000,000). */
export function usd(micros: number | null | undefined): string {
  if (micros == null) return "—";
  return `$${(micros / 1_000_000).toFixed(micros % 10_000 === 0 ? 2 : 4)}`;
}

export function time(s: string | null): string {
  if (!s) return "—";
  const d = new Date(s);
  return `${d.toLocaleDateString()} ${d.toLocaleTimeString(undefined, { hour12: false })}.${String(d.getMilliseconds()).padStart(3, "0")}`;
}

export interface ThroughputPoint { t: string; accepted: number; submitted: number; final: number }

export interface CarrierStats {
  reachable: boolean;
  stats: null | {
    submits: number; accepted: number; r429: number; r503: number; r400: number; timeouts: number;
    duplicate_submits: number; dlr_sent: number; max_per_second: number; webhooks_ok?: number; webhooks_failed?: number;
  };
}

export type LoadPhase = "starting" | "sending" | "dispatching" | "draining" | "reporting" | "done" | "failed" | "stopped";
export type Counts = Record<Status, number>;

export interface LoadSample {
  t: number; queued: number; submitted: number; final: number; acme_final: number; otps: number; rate: number;
}

export interface BillingRow {
  tenant: string; opening: number; ledger_sum: number; balance: number; consistent: boolean;
  charges: number; refunds: number; duplicates: number; ok: boolean;
}

export interface LoadReport {
  total_secs: number; dispatch_secs: number; avg_rate: number | null; carrier_submits: number;
  carrier_max_per_second: number | null; r429: number | null; r503: number | null; r400: number | null;
  timeouts: number | null; duplicate_submits: number | null; dlr_sent: number | null;
  otp_latency_ms: { p50: number | null; p95: number | null; max: number | null; n: number };
  final: Record<"shopfast" | "acme", Record<string, number>>;
  billing: BillingRow[]; billing_ok: boolean;
}

export interface LoadRun {
  id: string; phase: LoadPhase; running: boolean; error: string | null; started_at: string; elapsed: number;
  config: { batches: number; batch_size: number; otp_interval: number };
  total: number; accepted_campaign: number; otps_sent: number;
  campaign_accept_secs: number | null; dispatch_done_secs: number | null;
  counts: { shopfast: Counts; acme: Counts };
  carrier: Partial<NonNullable<CarrierStats["stats"]>>;
  samples: LoadSample[]; report: LoadReport | null;
}

export const STATUS_COLORS: Record<Status, string> = {
  ACCEPTED: "#a5b4fc", QUEUED: "#6366f1", SUBMITTED: "#f59e0b", DELIVERED: "#22c55e",
  UNDELIVERED: "#fb923c", EXPIRED: "#c2410c", FAILED: "#ef4444",
};

export const num = (n: number | null | undefined) => (n == null ? "—" : n.toLocaleString());

export function ago(s: string | null): string {
  if (!s) return "—";
  const d = (Date.now() - new Date(s).getTime()) / 1000;
  if (d < 5) return "just now";
  if (d < 60) return `${Math.floor(d)}s ago`;
  if (d < 3600) return `${Math.floor(d / 60)}m ago`;
  if (d < 86400) return `${Math.floor(d / 3600)}h ago`;
  return new Date(s).toLocaleDateString();
}

export type AnalyticsRange = "15m" | "1h" | "6h" | "24h" | "7d";

export type AnalyticsPoint = { t: string } & Partial<Record<Status, number>> & {
  dispatch_p50: number | null; dispatch_p95: number | null; dlr_p50: number | null; dlr_p95: number | null;
};

export interface Analytics {
  range: AnalyticsRange; bucket_seconds: number;
  series: AnalyticsPoint[];
  totals: {
    messages: number; spend: number; segments: number; ucs2: number; statuses: Partial<Record<Status, number>>;
    dispatch_p50: number | null; dispatch_p95: number | null; dlr_p50: number | null; dlr_p95: number | null;
  };
  tenants: { tenant: string; counts: Partial<Record<Status, number>>; spend: number }[];
  attempts: { attempts: number; n: number }[];
  errors: { error: string; n: number }[];
}

/** 1234 ms -> "1.2 s", 87 -> "87 ms". */
export function dur(ms: number | null | undefined): string {
  if (ms == null) return "—";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  return `${(ms / 60_000).toFixed(1)} min`;
}
