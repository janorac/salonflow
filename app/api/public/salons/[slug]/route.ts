import { publicRoute } from "@/lib/api/public";
import { respond } from "@/lib/api/handler";
import { getPublicSalon } from "@/lib/booking/public";

/** GET /api/public/salons/:slug – public salon profile with bookable services (no staff/customer data). */
export const GET = publicRoute<{ slug: string }>("public_read", async (_req, ctx, { slug }) => respond(await getPublicSalon(ctx, slug)));
