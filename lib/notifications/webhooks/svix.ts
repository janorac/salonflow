import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Svix webhook signature (used by Resend): base64 HMAC-SHA256 over `${svix-id}.${svix-timestamp}.${raw body}`
 * with the base64 part of the `whsec_…` secret. Several space-separated `v1,<sig>` values may be sent
 * (secret rotation) – any match is valid. Timestamps older/newer than 5 minutes are rejected (replay).
 */
export function verifySvixSignature(
  secret: string,
  headers: { id: string | null; timestamp: string | null; signature: string | null },
  rawBody: string,
  nowSeconds = Math.floor(Date.now() / 1000),
  toleranceSeconds = 300,
): boolean {
  const { id, timestamp, signature } = headers;
  if (!secret || !id || !timestamp || !signature) return false;
  const ts = Number(timestamp);
  if (!Number.isInteger(ts) || Math.abs(nowSeconds - ts) > toleranceSeconds) return false;
  let key: Buffer;
  try {
    key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  } catch {
    return false;
  }
  if (key.length === 0) return false;
  const expected = createHmac("sha256", key).update(`${id}.${timestamp}.${rawBody}`).digest();
  return signature
    .split(" ")
    .map((part) => part.split(","))
    .some(([version, sig]) => {
      if (version !== "v1" || !sig) return false;
      const given = Buffer.from(sig, "base64");
      return given.length === expected.length && timingSafeEqual(given, expected);
    });
}

/** Resend event type -> delivery status stored on the outbox row (null = ignored event). */
export function deliveryStatusFor(type: unknown): "delivered" | "delayed" | "bounced" | "complained" | "failed" | null {
  switch (type) {
    case "email.delivered":
      return "delivered";
    case "email.delivery_delayed":
      return "delayed";
    case "email.bounced":
      return "bounced";
    case "email.complained":
      return "complained";
    case "email.failed":
    case "email.suppressed":
      return "failed";
    default:
      return null; // sent, opened, clicked, scheduled, received … are not delivery outcomes
  }
}
