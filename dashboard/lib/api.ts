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
