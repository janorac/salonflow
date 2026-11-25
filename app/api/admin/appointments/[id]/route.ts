import { adminRoute, readJson, respond } from "@/lib/api/handler";
import { getAppointment, updateAppointment } from "@/lib/booking/service";

/** GET /api/admin/appointments/:id */
export const GET = adminRoute<{ id: string }>(async (_req, ctx, { id }) => respond(await getAppointment(ctx, id)));

/**
 * PATCH /api/admin/appointments/:id – edit / move.
 * Body: { startAt?, serviceId?, note?, notify?, allowOutsideWorkingHours? }
 * Only confirmed appointments can be edited (422 otherwise); 409 on conflict.
 */
export const PATCH = adminRoute<{ id: string }>(async (req, ctx, { id }) => {
  const parsed = await readJson(req);
  if ("response" in parsed) return parsed.response;
  return respond(await updateAppointment(ctx, id, parsed.body));
});
