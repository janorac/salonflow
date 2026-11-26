"use server";
/**
 * Calendar Server Actions – thin adapters: FormData -> lib/booking -> form state.
 * All booking rules live in lib/booking (shared with /api/admin/*).
 */
import { kickOutbox } from "@/lib/notifications/run";
import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { formValues, type FormState } from "@/lib/actions/form-state";
import { listCustomers } from "@/lib/admin/customers";
import { getAdminContext } from "@/lib/admin/session";
import { localDateOf, zonedTimeToEpoch } from "@/lib/availability";
import type { ServiceError } from "@/lib/booking/result";
import * as booking from "@/lib/booking/service";
import { calendarHref } from "@/lib/calendar/params";
import { parseEuroToCents } from "@/lib/validation/money";

export interface BookingFormState extends FormState {
  /** slot is outside working hours – the user must confirm */
  needsConfirm?: boolean;
  /** HTTP 409: slot taken */
  conflict?: boolean;
}

const dateRe = /^\d{4}-\d{2}-\d{2}$/;
const timeRe = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Service-layer field paths -> form field names. */
function toFormErrors(error: ServiceError, rename: Record<string, string> = {}): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [path, message] of Object.entries(error.fieldErrors ?? {})) {
    const key = rename[path] ?? path.split(".").at(-1)!;
    out[key] ??= message;
  }
  return out;
}

function toFormState(error: ServiceError, values: Record<string, string>, rename?: Record<string, string>): BookingFormState {
  return {
    values,
    error: error.fieldErrors ? undefined : error.message,
    fieldErrors: error.fieldErrors ? toFormErrors(error, rename) : undefined,
    conflict: error.status === 409,
    needsConfirm: error.code === "outside_working_hours",
  };
}

function localDateTime(values: Record<string, string>, timezone: string, dateKey = "date", timeKey = "time") {
  const fe: Record<string, string> = {};
  if (!dateRe.test(values[dateKey] ?? "")) fe[dateKey] = "Izberite datum.";
  if (!timeRe.test(values[timeKey] ?? "")) fe[timeKey] = "Izberite uro.";
  if (Object.keys(fe).length) return { fieldErrors: fe };
  return { iso: new Date(zonedTimeToEpoch(values[dateKey], values[timeKey], timezone)).toISOString() };
}

const viewOf = (v: string | undefined) => (v === "week" ? "week" : "day");

export async function createAppointment(_prev: BookingFormState, formData: FormData): Promise<BookingFormState> {
  const ctx = await getAdminContext();
  const values = formValues(formData);
  const when = localDateTime(values, ctx.timezone);
  if (!when.iso) return { values, fieldErrors: when.fieldErrors };

  const result = await booking.createAppointment(ctx, {
    serviceId: values.serviceId,
    customerId: values.customerMode === "existing" ? values.customerId || undefined : undefined,
    newCustomer: values.customerMode === "new"
      ? { firstName: values.firstName ?? "", lastName: values.lastName ?? "", phone: values.phone || undefined }
      : undefined,
    startAt: when.iso,
    source: values.source === "phone" ? "phone" : "manual",
    note: values.note || null,
    idempotencyKey: values.idempotencyKey,
    allowOutsideWorkingHours: formData.get("allowOutside") === "on",
    notify: true,
  });
  if (!result.ok) return toFormState(result.error, values, { startAt: "time" });
  kickOutbox();
  redirect(calendarHref({
    view: viewOf(values.view),
    date: localDateOf(Date.parse(result.data.startAt), ctx.timezone),
    apptId: result.data.id,
  }));
}

export async function updateAppointment(_prev: BookingFormState, formData: FormData): Promise<BookingFormState> {
  const ctx = await getAdminContext();
  const values = formValues(formData);
  const when = localDateTime(values, ctx.timezone);
  if (!when.iso) return { values, fieldErrors: when.fieldErrors };

  const result = await booking.updateAppointment(ctx, values.id ?? "", {
    startAt: when.iso,
    serviceId: values.serviceId,
    note: values.note ?? "",
    notify: formData.get("notify") === "on",
    allowOutsideWorkingHours: formData.get("allowOutside") === "on",
  });
  if (!result.ok) return toFormState(result.error, values, { startAt: "time" });
  kickOutbox();
  redirect(calendarHref({
    view: viewOf(values.view),
    date: localDateOf(Date.parse(result.data.startAt), ctx.timezone),
    apptId: result.data.id,
  }));
}

export async function cancelAppointment(_prev: FormState, formData: FormData): Promise<FormState> {
  const ctx = await getAdminContext();
  const result = await booking.cancelAppointment(ctx, String(formData.get("id") ?? ""), { notify: formData.get("notify") === "on" });
  if (!result.ok) return { error: result.error.message };
  kickOutbox();
  refresh();
  return { ok: true, message: "Termin je odpovedan. Čas je spet prost." };
}

export async function setAppointmentStatus(id: string, status: "in_progress" | "no_show" | "confirmed"): Promise<void> {
  const ctx = await getAdminContext();
  await booking.setAppointmentStatus(ctx, id, { status });
  refresh();
}

export async function completeAppointment(_prev: FormState, formData: FormData): Promise<FormState> {
  const ctx = await getAdminContext();
  const values = formValues(formData);
  const start = localDateTime(values, ctx.timezone, "date", "startTime");
  const end = localDateTime(values, ctx.timezone, "date", "endTime");
  if (!start.iso || !end.iso) return { values, fieldErrors: { ...start.fieldErrors, ...end.fieldErrors } };
  const cents = values.price ? parseEuroToCents(values.price) : null;
  if (values.price && cents === null) return { values, fieldErrors: { price: "Vpišite ceno, npr. 18,50." } };

  const result = await booking.completeAppointment(ctx, values.id ?? "", {
    actualStartAt: start.iso,
    actualEndAt: end.iso,
    finalPriceCents: cents,
  });
  if (!result.ok) {
    return { values, error: result.error.fieldErrors ? undefined : result.error.message,
      fieldErrors: toFormErrors(result.error, { actualStartAt: "startTime", actualEndAt: "endTime", finalPriceCents: "price" }) };
  }
  refresh();
  return { ok: true, message: "Obisk je zaključen in zabeležen." };
}

// --------------------------------------------------------------------------- customer picker
export interface CustomerOption {
  id: string;
  name: string;
  phone: string | null;
}

export async function searchCustomers(query: string): Promise<CustomerOption[]> {
  const ctx = await getAdminContext();
  const q = z.string().max(80).safeParse(query);
  if (!q.success || q.data.trim().length < 2) return [];
  const result = await listCustomers(ctx, { q: q.data, limit: 8 });
  if (!result.ok) return [];
  return result.data.customers.map((c) => ({ id: c.id, name: `${c.firstName} ${c.lastName}`.trim(), phone: c.phone }));
}
