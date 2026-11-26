import { adminRoute, readJson, respond } from "@/lib/api/handler";
import { createAppointment } from "@/lib/booking/service";
import { kickOutbox } from "@/lib/notifications/run";

/**
 * POST /api/admin/appointments
 * Body: { serviceId, customerId | newCustomer{firstName,lastName?,phone?,email?}, startAt (ISO),
 *         source?: "manual"|"phone", note?, allowOutsideWorkingHours?, notify?, idempotencyKey? }
 * The idempotency key may also be sent as the "Idempotency-Key" header (required one way or the other).
 * 201 created · 200 idempotent replay · 409 slot taken · 422 validation / outside working hours
 */
export const POST = adminRoute(async (req, ctx) => {
  const parsed = await readJson(req);
  if ("response" in parsed) return parsed.response;
  const body = (parsed.body && typeof parsed.body === "object" ? parsed.body : {}) as Record<string, unknown>;
  const headerKey = req.headers.get("idempotency-key");
  const result = await createAppointment(ctx, { ...body, idempotencyKey: body.idempotencyKey ?? headerKey ?? undefined });
  if (result.ok) kickOutbox();
  return respond(result, result.ok ? { Location: `/api/admin/appointments/${result.data.id}` } : {});
});
