import { adminRoute, readJson, respond } from "@/lib/api/handler";
import { completeAppointment } from "@/lib/booking/service";

/** POST /api/admin/appointments/:id/complete – body: { actualStartAt, actualEndAt, finalPriceCents?, notes? } */
export const POST = adminRoute<{ id: string }>(async (req, ctx, { id }) => {
  const parsed = await readJson(req);
  if ("response" in parsed) return parsed.response;
  return respond(await completeAppointment(ctx, id, parsed.body));
});
