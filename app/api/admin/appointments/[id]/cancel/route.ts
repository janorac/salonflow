import { adminRoute, readJson, respond } from "@/lib/api/handler";
import { cancelAppointment } from "@/lib/booking/service";
import { kickOutbox } from "@/lib/notifications/run";

/** POST /api/admin/appointments/:id/cancel – body (optional): { notify?: boolean } */
export const POST = adminRoute<{ id: string }>(async (req, ctx, { id }) => {
  let body: unknown = {};
  if (req.headers.get("content-length") !== "0" && req.headers.get("content-type")) {
    const parsed = await readJson(req);
    if ("response" in parsed) return parsed.response;
    body = parsed.body;
  }
  const result = await cancelAppointment(ctx, id, body);
  if (result.ok) kickOutbox();
  return respond(result);
});
