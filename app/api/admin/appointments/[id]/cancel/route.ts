import { adminRoute, readJson, respond } from "@/lib/api/handler";
import { cancelAppointment } from "@/lib/booking/service";

/** POST /api/admin/appointments/:id/cancel – body (optional): { notify?: boolean } */
export const POST = adminRoute<{ id: string }>(async (req, ctx, { id }) => {
  let body: unknown = {};
  if (req.headers.get("content-length") !== "0" && req.headers.get("content-type")) {
    const parsed = await readJson(req);
    if ("response" in parsed) return parsed.response;
    body = parsed.body;
  }
  return respond(await cancelAppointment(ctx, id, body));
});
