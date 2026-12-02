import { createHash, timingSafeEqual } from "node:crypto";
import { connection } from "next/server";
import { errorMessage, logEvent } from "@/lib/notifications/redact";

const NO_STORE = { "Cache-Control": "no-store" };

function authorized(header: string | null, secret: string): boolean {
  if (!header?.startsWith("Bearer ")) return false;
  // compare fixed-length digests: constant time and no length leak
  const a = createHash("sha256").update(header.slice(7)).digest();
  const b = createHash("sha256").update(secret).digest();
  return timingSafeEqual(a, b);
}

/**
 * Vercel Cron handler: `Authorization: Bearer $CRON_SECRET` (GET). Fails closed without a secret (503),
 * 401 for a wrong one, 500 without details if the job throws. The response never contains personal data.
 */
export function cronRoute(name: string, job: () => Promise<unknown>, failMessage: string) {
  return async function GET(request: Request) {
    await connection();
    const secret = process.env.CRON_SECRET;
    if (!secret || secret.length < 16) {
      logEvent("error", "cron_not_configured", { job: name });
      return Response.json({ error: { code: "not_configured", message: "CRON_SECRET ni nastavljen." } }, { status: 503, headers: NO_STORE });
    }
    if (!authorized(request.headers.get("authorization"), secret)) {
      return Response.json({ error: { code: "unauthorized", message: "Ni dostopa." } }, { status: 401, headers: NO_STORE });
    }
    try {
      return Response.json({ data: await job() }, { headers: NO_STORE });
    } catch (err) {
      logEvent("error", "cron_failed", { job: name, error: errorMessage(err) });
      return Response.json({ error: { code: "internal", message: failMessage } }, { status: 500, headers: NO_STORE });
    }
  };
}
