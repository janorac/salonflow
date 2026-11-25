import { adminRoute, readJson, respond } from "@/lib/api/handler";
import { addBlockedTime } from "@/lib/admin/schedule";

/** POST /api/admin/blocked-times – body: { startAt, endAt, reason? } · returns overlappingAppointments (warning) */
export const POST = adminRoute(async (req, ctx) => {
  const parsed = await readJson(req);
  if ("response" in parsed) return parsed.response;
  return respond(await addBlockedTime(ctx, parsed.body));
});
