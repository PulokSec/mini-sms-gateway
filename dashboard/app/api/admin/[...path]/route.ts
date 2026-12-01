// Server-side proxy to the gateway's /admin API. The admin key lives only in the
// Next.js server environment and is never shipped to the browser.
export const dynamic = "force-dynamic";

const API_URL = process.env.API_URL ?? "http://localhost:8000";
const ADMIN_KEY = process.env.ADMIN_KEY ?? "dev-admin-key";

async function forward(req: Request, path: string[]): Promise<Response> {
  const src = new URL(req.url);
  const target = `${API_URL}/admin/${path.map(encodeURIComponent).join("/")}${src.search}`;
  const headers: Record<string, string> = { "X-Admin-Key": ADMIN_KEY };
  const ct = req.headers.get("content-type");
  if (ct) headers["Content-Type"] = ct;
  const idem = req.headers.get("idempotency-key");
  if (idem) headers["Idempotency-Key"] = idem;
  try {
    const upstream = await fetch(target, {
      method: req.method,
      headers,
      body: req.method === "GET" ? undefined : await req.text(),
      cache: "no-store",
      signal: req.signal,
    });
    // Pass the body through as a stream (needed for Server-Sent Events).
    return new Response(upstream.body, {
      status: upstream.status,
      headers: {
        "Content-Type": upstream.headers.get("content-type") ?? "application/json",
        "Cache-Control": "no-cache",
      },
    });
  } catch {
    return Response.json(
      { error: { code: "GATEWAY_UNREACHABLE", message: `Cannot reach the gateway API at ${API_URL}` } },
      { status: 502 },
    );
  }
}

type Ctx = { params: Promise<{ path: string[] }> };
export async function GET(req: Request, ctx: Ctx) {
  return forward(req, (await ctx.params).path);
}
export async function POST(req: Request, ctx: Ctx) {
  return forward(req, (await ctx.params).path);
}
