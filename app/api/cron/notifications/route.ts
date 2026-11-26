import { timingSafeEqual, createHash } from "node:crypto";
import { connection } from "next/server";
import { runOutbox } from "@/lib/notifications/run";
import { errorMessage, logEvent } from "@/lib/notifications/redact";

// Vercel Cron calls this with `Authorization: Bearer $CRON_SECRET` (GET).
export const maxDuration = 60;

const NO_STORE = { "Cache-Control": "no-store" };

function authorized(header: string | null, secret: string): boolean {
  if (!header?.startsWith("Bearer ")) return false;
  // compare fixed-length digests: constant time and no length leak
  const a = createHash("sha256").update(header.slice(7)).digest();
  const b = createHash("sha256").update(secret).digest();
  return timingSafeEqual(a, b);
}

export async function GET(request: Request) {
  await connection();
  const secret = process.env.CRON_SECRET;
  if (!secret || secret.length < 16) {
    logEvent("error", "cron_not_configured", {});
    return Response.json({ error: { code: "not_configured", message: "CRON_SECRET ni nastavljen." } }, { status: 503, headers: NO_STORE });
  }
  if (!authorized(request.headers.get("authorization"), secret)) {
    return Response.json({ error: { code: "unauthorized", message: "Ni dostopa." } }, { status: 401, headers: NO_STORE });
  }
  try {
    const summary = await runOutbox({ batchSize: 25, timeBudgetMs: 40_000, lockSeconds: 300 });
    return Response.json({ data: summary }, { headers: NO_STORE });
  } catch (err) {
    logEvent("error", "cron_failed", { error: errorMessage(err) });
    return Response.json({ error: { code: "internal", message: "Obdelava obvestil ni uspela." } }, { status: 500, headers: NO_STORE });
  }
}
