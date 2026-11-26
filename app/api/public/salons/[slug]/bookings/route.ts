import { readJson, respond } from "@/lib/api/handler";
import { publicRoute, tooManyRequests } from "@/lib/api/public";
import { checkRateLimits } from "@/lib/api/rate-limit";
import { createPublicBooking } from "@/lib/booking/public";
import { kickOutbox } from "@/lib/notifications/run";
import { normalizePhone } from "@/lib/validation/common";

/**
 * POST /api/public/salons/:slug/bookings
 * Body: { serviceId, startAt, firstName, lastName, phone, email?, note?, marketingConsent?, privacyAccepted: true,
 *         idempotencyKey? }  (or header Idempotency-Key)
 * 201 booked (+ cancelToken) · 200 replay · 409 slot taken (fetch availability again) · 422 invalid · 429 rate limited
 */
export const POST = publicRoute<{ slug: string }>("public_booking", async (req, ctx, { slug }) => {
  const parsed = await readJson(req);
  if ("response" in parsed) return parsed.response;
  const body = (parsed.body && typeof parsed.body === "object" ? parsed.body : {}) as Record<string, unknown>;

  // second limit: per phone number (stops one person flooding a salon from many IPs)
  const phone = typeof body.phone === "string" ? normalizePhone(body.phone) : null;
  if (phone) {
    const limit = await checkRateLimits(ctx.supabase, [{ scope: "public_booking_phone", identifier: `${slug}:${phone}` }]);
    if (!limit.allowed) return tooManyRequests(limit.retryAfterSeconds);
  }
  const result = await createPublicBooking(ctx, slug, {
    ...body,
    idempotencyKey: body.idempotencyKey ?? req.headers.get("idempotency-key") ?? undefined,
  });
  if (result.ok) kickOutbox();
  return respond(result);
});
