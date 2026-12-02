import { connection } from "next/server";
import { logEvent } from "@/lib/notifications/redact";
import { deliveryStatusFor, verifySvixSignature } from "@/lib/notifications/webhooks/svix";
import { createAdminClient } from "@/lib/supabase/admin";

const NO_STORE = { "Cache-Control": "no-store" };
const MAX_BODY = 256 * 1024;

/**
 * POST /api/webhooks/resend – delivery status of e-mails (delivered / delayed / bounced / complained / failed).
 * Signed by Resend (Svix); without RESEND_WEBHOOK_SECRET the endpoint is closed (503).
 * Idempotent: the same event delivered twice sets the same status. Response contains no data.
 */
export async function POST(request: Request) {
  await connection();
  const secret = process.env.RESEND_WEBHOOK_SECRET;
  if (!secret) {
    return Response.json({ error: { code: "not_configured" } }, { status: 503, headers: NO_STORE });
  }
  const raw = await request.text();
  if (raw.length > MAX_BODY) return Response.json({ error: { code: "payload_too_large" } }, { status: 413, headers: NO_STORE });
  const ok = verifySvixSignature(secret, {
    id: request.headers.get("svix-id"),
    timestamp: request.headers.get("svix-timestamp"),
    signature: request.headers.get("svix-signature"),
  }, raw);
  if (!ok) return Response.json({ error: { code: "invalid_signature" } }, { status: 401, headers: NO_STORE });

  let event: { type?: unknown; created_at?: unknown; data?: { email_id?: unknown; bounce?: { message?: unknown; type?: unknown } } };
  try {
    event = JSON.parse(raw);
  } catch {
    return Response.json({ error: { code: "invalid_json" } }, { status: 400, headers: NO_STORE });
  }
  const status = deliveryStatusFor(event.type);
  const emailId = typeof event.data?.email_id === "string" ? event.data.email_id : null;
  if (!status || !emailId) return Response.json({ data: { ignored: true } }, { headers: NO_STORE });

  const at = typeof event.created_at === "string" && !Number.isNaN(Date.parse(event.created_at)) ? event.created_at : null;
  const detail = status === "bounced" && typeof event.data?.bounce?.type === "string" ? `bounce: ${event.data.bounce.type}` : null;
  const { data, error } = await createAdminClient().rpc("record_delivery_event", {
    p_provider_message_id: emailId, p_status: status, p_at: at, p_detail: detail,
  });
  if (error) {
    logEvent("error", "delivery_webhook_failed", { status, error: error.message });
    return Response.json({ error: { code: "internal" } }, { status: 500, headers: NO_STORE }); // Resend retries
  }
  logEvent("info", "delivery_webhook", { status, matched: data === true });
  return Response.json({ data: { recorded: data === true } }, { headers: NO_STORE });
}
