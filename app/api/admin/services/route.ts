import { adminRoute, readJson, respond } from "@/lib/api/handler";
import { createService, listServices } from "@/lib/admin/services";

/** GET /api/admin/services?active=1 */
export const GET = adminRoute(async (req, ctx) =>
  respond(await listServices(ctx, { activeOnly: req.nextUrl.searchParams.get("active") === "1" })));

/**
 * POST /api/admin/services (owner/manager)
 * Body: { name, description?, priceCents, durationMinutes, bufferMinutes?, isBookableOnline?, isActive? }
 */
export const POST = adminRoute(async (req, ctx) => {
  const parsed = await readJson(req);
  if ("response" in parsed) return parsed.response;
  return respond(await createService(ctx, parsed.body));
}, { roles: ["owner", "manager"] });
