import { getAnalytics, periodRange, todayIn } from "@/lib/admin/analytics";
import { adminRoute, respond } from "@/lib/api/handler";

/**
 * GET /api/admin/analytics?from=YYYY-MM-DD&to=YYYY-MM-DD  (≤ 366 days)  or  ?period=month|last-month|30d|quarter|year
 * Owner / manager only. Totals, daily series, per-service figures, top 10 customers.
 */
export const GET = adminRoute(async (req, ctx) => {
  const q = req.nextUrl.searchParams;
  const range = q.get("from") && q.get("to")
    ? { from: q.get("from")!, to: q.get("to")! }
    : periodRange(q.get("period") ?? undefined, todayIn(ctx.timezone));
  return respond(await getAnalytics(ctx, range.from, range.to));
});
