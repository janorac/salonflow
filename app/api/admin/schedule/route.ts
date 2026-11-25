import { adminRoute, readJson, respond } from "@/lib/api/handler";
import { getSchedule, saveWeek } from "@/lib/admin/schedule";

/** GET /api/admin/schedule – weekly hours, upcoming exceptions and blocked times */
export const GET = adminRoute(async (_req, ctx) => respond(await getSchedule(ctx)));

/**
 * PUT /api/admin/schedule (owner/manager) – replaces the weekly schedule atomically.
 * Body: { weekly: [{ weekday: 1..7, open: boolean, intervals: [{ start: "HH:MM", end: "HH:MM" }] } ×7] }
 */
export const PUT = adminRoute(async (req, ctx) => {
  const parsed = await readJson(req);
  if ("response" in parsed) return parsed.response;
  const body = parsed.body as { weekly?: unknown } | null;
  return respond(await saveWeek(ctx, body?.weekly));
}, { roles: ["owner", "manager"] });
