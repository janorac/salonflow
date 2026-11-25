import { adminRoute, readJson, respond } from "@/lib/api/handler";
import { setAppointmentStatus } from "@/lib/booking/service";

/** POST /api/admin/appointments/:id/status – body: { status: "in_progress" | "no_show" | "confirmed" } */
export const POST = adminRoute<{ id: string }>(async (req, ctx, { id }) => {
  const parsed = await readJson(req);
  if ("response" in parsed) return parsed.response;
  return respond(await setAppointmentStatus(ctx, id, parsed.body));
});
