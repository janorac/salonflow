import { readJson, respond } from "@/lib/api/handler";
import { publicRoute } from "@/lib/api/public";
import { cancelPublicBooking } from "@/lib/booking/public";
import { kickOutbox } from "@/lib/notifications/run";

/**
 * POST /api/public/bookings/cancel – body: { token }
 * The same 404 for unknown, past and already cancelled bookings (no information leak).
 */
export const POST = publicRoute("public_manage", async (req, ctx) => {
  const parsed = await readJson(req);
  if ("response" in parsed) return parsed.response;
  const token = (parsed.body as { token?: unknown } | null)?.token;
  const result = await cancelPublicBooking(ctx, typeof token === "string" ? token : "");
  if (result.ok) kickOutbox();
  return respond(result);
});
