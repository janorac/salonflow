import { respond } from "@/lib/api/handler";
import { publicRoute } from "@/lib/api/public";
import { getPublicAvailability } from "@/lib/booking/public";

/**
 * GET /api/public/salons/:slug/availability?serviceId=<uuid>&from=YYYY-MM-DD&days=1..14
 * Free start times only (no names, no busy intervals, no buffer).
 */
export const GET = publicRoute<{ slug: string }>("public_read", async (req, ctx, { slug }) => {
  const sp = req.nextUrl.searchParams;
  return respond(await getPublicAvailability(ctx, slug, {
    serviceId: sp.get("serviceId") ?? "",
    from: sp.get("from") ?? undefined,
    days: sp.has("days") ? Number(sp.get("days")) || 1 : undefined,
  }));
});
