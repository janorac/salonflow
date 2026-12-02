import { createHash, timingSafeEqual } from "node:crypto";
import { connection } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";

const NO_STORE = { "Cache-Control": "no-store" };

const authorized = (header: string | null, secret: string | undefined) => {
  if (!secret || secret.length < 16 || !header?.startsWith("Bearer ")) return false;
  const a = createHash("sha256").update(header.slice(7)).digest();
  const b = createHash("sha256").update(secret).digest();
  return timingSafeEqual(a, b);
};

/**
 * GET /api/health – for an uptime monitor. Public answer: only ok/degraded (no data).
 * With `Authorization: Bearer $CRON_SECRET` also the outbox counters (no personal data).
 * 200 = application and database respond; 503 = database unreachable.
 */
export async function GET(request: Request) {
  await connection();
  const started = Date.now();
  try {
    const { data, error } = await createAdminClient().rpc("notification_outbox_stats");
    if (error) throw new Error(error.message);
    const body: Record<string, unknown> = { ok: true, db: "ok", ms: Date.now() - started };
    if (authorized(request.headers.get("authorization"), process.env.CRON_SECRET)) body.outbox = data;
    return Response.json(body, { headers: NO_STORE });
  } catch {
    return Response.json({ ok: false, db: "error" }, { status: 503, headers: NO_STORE });
  }
}
