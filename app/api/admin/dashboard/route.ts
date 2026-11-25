import { getDashboard } from "@/lib/admin/dashboard";
import { adminRoute, respond } from "@/lib/api/handler";

/** GET /api/admin/dashboard – today's figures for the current salon. */
export const GET = adminRoute(async (_req, ctx) => respond(await getDashboard(ctx)));
