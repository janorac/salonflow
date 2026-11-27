import { adminRoute, readJson, respond } from "@/lib/api/handler";
import { getWeekPlan, saveDayPlan } from "@/lib/admin/schedule";

/** GET /api/admin/schedule/days?week=YYYY-MM-DD – plan of the week containing that date (and the week before). */
export const GET = adminRoute(async (req, ctx) =>
  respond(await getWeekPlan(ctx, new URL(req.url).searchParams.get("week") ?? undefined)));

/**
 * PUT /api/admin/schedule/days (owner/manager) – plans working hours per date, atomically.
 * Body: { days: [{ date: "YYYY-MM-DD", mode: "regular" | "custom" | "closed", intervals?: [{ start, end }], reason? }] } (1–31 days)
 */
export const PUT = adminRoute(async (req, ctx) => {
  const parsed = await readJson(req);
  if ("response" in parsed) return parsed.response;
  const body = parsed.body as { days?: unknown } | null;
  return respond(await saveDayPlan(ctx, body?.days));
}, { roles: ["owner", "manager"] });
