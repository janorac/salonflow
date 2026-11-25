/**
 * Booking service layer – the single implementation of the appointment
 * lifecycle for the admin calendar (Server Actions) and the Admin API.
 *
 *  lib/availability  -> decides whether a time is free (pure rules)
 *  lib/booking       -> validates input, pre-checks with lib/availability,
 *                       calls the transactional DB functions, maps errors
 *  PostgreSQL        -> final, atomic guard (exclusion constraint, locks)
 */
import { z } from "zod";
import { checkManualSlot, type AvailabilityData } from "@/lib/availability";
import type { AdminContext } from "@/lib/admin/context";
import { createCustomer } from "@/lib/admin/customers";
import type { CalendarAppointment } from "@/lib/calendar";
import {
  appointmentStatusInput,
  cancelAppointmentInput,
  completeAppointmentInput,
  createAppointmentInput,
  updateAppointmentInput,
} from "@/lib/validation/booking";
import { ERRORS, failure, fromDbError, MESSAGES, parseInput, success, type ServiceResult } from "./result";

const DAY = 24 * 60 * 60_000;

export interface AppointmentDetail extends CalendarAppointment {
  salonId: string;
  customer: CalendarAppointment["customer"] & { email: string | null };
  createdAt: string;
  updatedAt: string;
  cancelledAt: string | null;
  visit: { actualStartAt: string; actualEndAt: string; actualDurationMinutes: number; finalPriceCents: number } | null;
}

export interface CreatedAppointment {
  id: string;
  startAt: string;
  idempotentReplay: boolean;
  customerId: string | null;
}

const isUuid = (v: string) => z.uuid().safeParse(v).success;

/**
 * Pre-check with the shared availability rules. Admin rules: overlaps are
 * always rejected (409); outside working hours needs explicit confirmation (422).
 */
async function precheck(
  ctx: AdminContext,
  args: {
    serviceId: string;
    customerId: string | null;
    startAt: string;
    allowOutsideWorkingHours: boolean;
    excludeAppointmentId?: string;
    block?: { durationMinutes: number; bufferMinutes: number };
  },
): Promise<ServiceResult<null>> {
  const start = Date.parse(args.startAt);
  const { data, error } = await ctx.supabase.rpc("admin_availability_data", {
    p_salon_id: ctx.salonId,
    p_service_id: args.serviceId,
    p_customer_id: args.customerId,
    p_from: new Date(start - DAY).toISOString(),
    p_to: new Date(start + DAY).toISOString(),
    p_exclude_appointment_id: args.excludeAppointmentId ?? null,
  });
  if (error || !data) return failure(fromDbError(error));
  const availability = data as AvailabilityData;
  const check = checkManualSlot(availability, args.startAt, args.block ?? availability);
  if (check.conflict) return failure(ERRORS.conflict());
  if (!check.withinWorkingHours && !args.allowOutsideWorkingHours) return failure(ERRORS.outsideHours());
  return success(null);
}

export async function getAppointment(ctx: AdminContext, id: string): Promise<ServiceResult<AppointmentDetail>> {
  if (!isUuid(id)) return failure(ERRORS.notFound("Termin ne obstaja."));
  const { data, error } = await ctx.supabase.rpc("admin_get_appointment", { p_appointment_id: id });
  if (error) return failure(fromDbError(error));
  const detail = data as AppointmentDetail | null;
  if (!detail || detail.salonId !== ctx.salonId) return failure(ERRORS.notFound("Termin ne obstaja."));
  return success(detail);
}

export async function createAppointment(ctx: AdminContext, input: unknown): Promise<ServiceResult<CreatedAppointment>> {
  const parsed = parseInput(createAppointmentInput, input);
  if (!parsed.ok) return parsed;
  const d = parsed.data;

  // 1. Idempotent replay: return the earlier result before any check
  //    (otherwise the earlier booking would conflict with itself).
  const { data: existing, error: replayError } = await ctx.supabase.rpc("admin_find_by_idempotency_key", {
    p_salon_id: ctx.salonId,
    p_key: d.idempotencyKey,
  });
  if (replayError) return failure(fromDbError(replayError));
  if (existing) {
    const e = existing as { id: string; startAt: string };
    return success({ id: e.id, startAt: e.startAt, idempotentReplay: true, customerId: null }, 200);
  }

  // 2. Same availability rules as everywhere else.
  const startAt = new Date(d.startAt).toISOString(); // normalized UTC
  const pre = await precheck(ctx, {
    serviceId: d.serviceId,
    customerId: d.customerId ?? null,
    startAt,
    allowOutsideWorkingHours: d.allowOutsideWorkingHours,
  });
  if (!pre.ok) return pre;

  // 3. Customer (new customers reuse an existing profile with the same phone).
  let customerId = d.customerId ?? null;
  if (!customerId && d.newCustomer) {
    const created = await createCustomer(ctx, d.newCustomer, { reuseOnDuplicatePhone: true });
    if (!created.ok) {
      const fe = created.error.fieldErrors;
      return failure({
        ...created.error,
        fieldErrors: fe ? Object.fromEntries(Object.entries(fe).map(([k, v]) => [`newCustomer.${k}`, v])) : undefined,
      });
    }
    customerId = created.data.id;
  }

  // 4. Transactional insert; the DB re-checks overlaps atomically (23P01/SF409 -> 409).
  const { data, error } = await ctx.supabase.rpc("admin_create_appointment", {
    p_salon_id: ctx.salonId,
    p_service_id: d.serviceId,
    p_customer_id: customerId,
    p_start_at: startAt,
    p_source: d.source,
    p_note: d.note || null,
    p_idempotency_key: d.idempotencyKey,
    p_notify: d.notify,
  });
  if (error) return failure(fromDbError(error));
  const r = data as { id: string; startAt: string; idempotentReplay?: boolean };
  return success({ id: r.id, startAt: r.startAt, idempotentReplay: Boolean(r.idempotentReplay), customerId },
    r.idempotentReplay ? 200 : 201);
}

/** Edit / move. Time changes keep the booked snapshot; a service change re-resolves duration. */
export async function updateAppointment(ctx: AdminContext, id: string, input: unknown): Promise<ServiceResult<AppointmentDetail>> {
  const parsed = parseInput(updateAppointmentInput, input);
  if (!parsed.ok) return parsed;
  const d = parsed.data;

  const current = await getAppointment(ctx, id);
  if (!current.ok) return current;
  const a = current.data;
  if (a.status !== "confirmed") return failure(ERRORS.invalid(MESSAGES.notEditable));

  const startAt = d.startAt ? new Date(d.startAt).toISOString() : a.startAt;
  const serviceId = d.serviceId ?? a.service.id;
  const serviceChanged = serviceId !== a.service.id;
  const timeChanged = Date.parse(startAt) !== Date.parse(a.startAt);

  if (serviceChanged || timeChanged) {
    const pre = await precheck(ctx, {
      serviceId,
      customerId: a.customer.id,
      startAt,
      allowOutsideWorkingHours: d.allowOutsideWorkingHours,
      excludeAppointmentId: a.id,
      block: serviceChanged ? undefined : { durationMinutes: a.durationMinutes, bufferMinutes: a.bufferMinutes },
    });
    if (!pre.ok) return pre;
  }

  const { error } = await ctx.supabase.rpc("admin_update_appointment", {
    p_appointment_id: a.id,
    p_start_at: startAt,
    p_service_id: serviceId,
    p_note: d.note ?? "",
    p_update_note: d.note !== undefined,
    p_notify: d.notify,
  });
  if (error) return failure(fromDbError(error));
  return getAppointment(ctx, a.id);
}

export async function cancelAppointment(ctx: AdminContext, id: string, input: unknown = {}) {
  if (!isUuid(id)) return failure<{ id: string; status: "cancelled" }>(ERRORS.notFound("Termin ne obstaja."));
  const parsed = parseInput(cancelAppointmentInput, input ?? {});
  if (!parsed.ok) return parsed;
  const { error } = await ctx.supabase.rpc("admin_cancel_appointment", { p_appointment_id: id, p_notify: parsed.data.notify });
  if (error) return failure<{ id: string; status: "cancelled" }>(fromDbError(error));
  return success({ id, status: "cancelled" as const });
}

export async function setAppointmentStatus(ctx: AdminContext, id: string, input: unknown) {
  if (!isUuid(id)) return failure<{ id: string; status: string }>(ERRORS.notFound("Termin ne obstaja."));
  const parsed = parseInput(appointmentStatusInput, input);
  if (!parsed.ok) return parsed;
  const { error } = await ctx.supabase.rpc("admin_set_appointment_status", { p_appointment_id: id, p_status: parsed.data.status });
  if (error) return failure<{ id: string; status: string }>(fromDbError(error));
  return success({ id, status: parsed.data.status as string });
}

export async function completeAppointment(ctx: AdminContext, id: string, input: unknown) {
  if (!isUuid(id)) return failure<{ id: string; visitId: string }>(ERRORS.notFound("Termin ne obstaja."));
  const parsed = parseInput(completeAppointmentInput, input);
  if (!parsed.ok) return parsed;
  const d = parsed.data;
  const { data, error } = await ctx.supabase.rpc("admin_complete_appointment", {
    p_appointment_id: id,
    p_actual_start_at: d.actualStartAt,
    p_actual_end_at: d.actualEndAt,
    p_final_price_cents: d.finalPriceCents ?? null,
    p_notes: d.notes ?? null,
  });
  if (error) return failure<{ id: string; visitId: string }>(fromDbError(error));
  return success({ id, visitId: data as string });
}
