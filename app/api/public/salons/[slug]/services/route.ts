import { jsonData, respond } from "@/lib/api/handler";
import { publicRoute } from "@/lib/api/public";
import { getPublicSalon } from "@/lib/booking/public";

/** GET /api/public/salons/:slug/services – services bookable online (duration without the internal buffer). */
export const GET = publicRoute<{ slug: string }>("public_read", async (_req, ctx, { slug }) => {
  const salon = await getPublicSalon(ctx, slug);
  return salon.ok ? jsonData(salon.data.services) : respond(salon);
});
