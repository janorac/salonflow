"use server";
import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { requireSalon } from "@/lib/auth/session";
import { formValues, type FormState } from "@/lib/actions/form-state";
import { checkManualSlot, localDateOf, zonedTimeToEpoch } from "@/lib/availability";
import { toDomainError } from "@/lib/booking/errors";
import { calendarHref } from "@/lib/calendar/params";
import { loadAvailability } from "@/lib/calendar/load";
import { customerSearchFilters } from "@/lib/customers/search";
import { createClient } from "@/lib/supabase/server";
import { normalizePhone } from "@/lib/validation/common";
import { parseEuroToCents } from "@/lib/validation/money";

export interface BookingFormState extends FormState {
  /** slot is outside working hours – the user must confirm */
  needsConfirm?: boolean;
  /** HTTP-409-equivalent: slot taken */
  conflict?: boolean;
}

const MINUTE = 60_000;
const dateRe = /^\d{4}-\d{2}-\d{2}$/;
const timeRe = /^([01]\d|2[0-3]):[0-5]\d$/;
const CONFLICT_MESSAGE = "Ta čas je že zaseden (druga rezervacija ali blokada). Izberite drug čas.";

function outsideMessage(): string {
  return "Izbrani čas je izven delovnega časa. Če ga res želite, potrdite spodaj.";
}

/** Pre-check with the shared availability rules; the DB re-checks atomically. */
async function precheck(args: {
  salonId: string; serviceId: string; customerId: string | null; startAt: string; timezone: string;
  excludeAppointmentId?: string; block?: { durationMinutes: number; bufferMinutes: number };
}) {
  const supabase = await createClient();
  const start = Date.parse(args.startAt);
  const { data, error } = await loadAvailability(supabase, {
    salonId: args.salonId, serviceId: args.serviceId, customerId: args.customerId,
    from: new Date(start - 24 * 60 * MINUTE).toISOString(), to: new Date(start + 24 * 60 * MINUTE).toISOString(),
    excludeAppointmentId: args.excludeAppointmentId,
  });
  if (error || !data) return { error: toDomainError(error).message };
  return { check: checkManualSlot(data, args.startAt, args.block ?? data) };
}

// --------------------------------------------------------------------------- create
const createSchema = z
  .object({
    date: z.string().regex(dateRe, "Izberite datum."),
    time: z.string().regex(timeRe, "Izberite uro."),
    serviceId: z.uuid("Izberite storitev."),
    customerMode: z.enum(["existing", "new"]),
    customerId: z.string().optional(),
    firstName: z.string().trim().max(80).optional(),
    lastName: z.string().trim().max(80).optional(),
    phone: z.string().trim().max(40).optional(),
    source: z.enum(["manual", "phone"]),
    note: z.string().trim().max(500).optional(),
    idempotencyKey: z.string().min(8).max(100),
    view: z.enum(["day", "week"]).default("day"),
  })
  .superRefine((v, ctx) => {
    if (v.customerMode === "existing" && !z.uuid().safeParse(v.customerId).success) {
      ctx.addIssue({ code: "custom", path: ["customerId"], message: "Izberite stranko ali dodajte novo." });
    }
    if (v.customerMode === "new") {
      if (!v.firstName) ctx.addIssue({ code: "custom", path: ["firstName"], message: "Vpišite ime." });
      if (v.phone && !normalizePhone(v.phone)) ctx.addIssue({ code: "custom", path: ["phone"], message: "Telefonska številka ni veljavna." });
    }
  });

export async function createAppointment(_prev: BookingFormState, formData: FormData): Promise<BookingFormState> {
  const salon = await requireSalon();
  const values = formValues(formData);
  const parsed = createSchema.safeParse(values);
  if (!parsed.success) {
    const fe: Record<string, string> = {};
    for (const i of parsed.error.issues) fe[String(i.path[0])] ??= i.message;
    return { values, fieldErrors: fe };
  }
  const d = parsed.data;
  const startAt = new Date(zonedTimeToEpoch(d.date, d.time, salon.timezone)).toISOString();
  const customerId = d.customerMode === "existing" ? d.customerId! : null;

  const pre = await precheck({ salonId: salon.salonId, serviceId: d.serviceId, customerId, startAt, timezone: salon.timezone });
  if (pre.error) return { values, error: pre.error };
  if (pre.check!.conflict) return { values, conflict: true, error: CONFLICT_MESSAGE };
  if (!pre.check!.withinWorkingHours && formData.get("allowOutside") !== "on") {
    return { values, needsConfirm: true, error: outsideMessage() };
  }

  const supabase = await createClient();
  let finalCustomerId = customerId;
  if (!finalCustomerId) {
    const phoneNormalized = d.phone ? normalizePhone(d.phone) : null;
    const { data: created, error } = await supabase
      .from("customers")
      .insert({
        salon_id: salon.salonId, first_name: d.firstName!, last_name: d.lastName ?? "",
        phone: d.phone || null, phone_normalized: phoneNormalized,
      })
      .select("id");
    if (error && toDomainError(error).code === "duplicate" && phoneNormalized) {
      const { data: existing } = await supabase.from("customers").select("id")
        .eq("salon_id", salon.salonId).eq("phone_normalized", phoneNormalized).maybeSingle();
      finalCustomerId = existing?.id ?? null;
    } else if (error || !created?.length) {
      return { values, error: toDomainError(error).message };
    } else {
      finalCustomerId = created[0].id;
    }
    if (!finalCustomerId) return { values, error: "Stranke ni bilo mogoče shraniti." };
  }

  const { data, error } = await supabase.rpc("admin_create_appointment", {
    p_salon_id: salon.salonId,
    p_service_id: d.serviceId,
    p_customer_id: finalCustomerId,
    p_start_at: startAt,
    p_source: d.source,
    p_note: d.note || null,
    p_idempotency_key: d.idempotencyKey,
    p_notify: true,
  });
  if (error) {
    const de = toDomainError(error);
    return { values, conflict: de.status === 409, error: de.status === 409 ? CONFLICT_MESSAGE : de.message };
  }
  const id = (data as { id: string }).id;
  redirect(calendarHref({ view: d.view, date: localDateOf(Date.parse(startAt), salon.timezone), apptId: id }));
}

// --------------------------------------------------------------------------- update / move
const updateSchema = z.object({
  id: z.uuid(),
  date: z.string().regex(dateRe, "Izberite datum."),
  time: z.string().regex(timeRe, "Izberite uro."),
  serviceId: z.uuid("Izberite storitev."),
  note: z.string().trim().max(500).optional(),
  view: z.enum(["day", "week"]).default("day"),
});

export async function updateAppointment(_prev: BookingFormState, formData: FormData): Promise<BookingFormState> {
  const salon = await requireSalon();
  const values = formValues(formData);
  const parsed = updateSchema.safeParse(values);
  if (!parsed.success) {
    const fe: Record<string, string> = {};
    for (const i of parsed.error.issues) fe[String(i.path[0])] ??= i.message;
    return { values, fieldErrors: fe };
  }
  const d = parsed.data;
  const supabase = await createClient();
  const { data: current } = await supabase
    .from("appointments")
    .select("id, customer_id, service_id, start_at, duration_minutes, buffer_minutes, status")
    .eq("id", d.id).eq("salon_id", salon.salonId).maybeSingle();
  if (!current) return { values, error: "Termin ne obstaja." };
  if (current.status !== "confirmed") return { values, error: "Urediti je mogoče samo potrjen termin." };

  const startAt = new Date(zonedTimeToEpoch(d.date, d.time, salon.timezone)).toISOString();
  const serviceChanged = d.serviceId !== current.service_id;
  const timeChanged = Date.parse(startAt) !== Date.parse(current.start_at);

  if (serviceChanged || timeChanged) {
    const pre = await precheck({
      salonId: salon.salonId, serviceId: d.serviceId, customerId: current.customer_id, startAt, timezone: salon.timezone,
      excludeAppointmentId: d.id,
      // same service -> the booked snapshot is kept, so check with it
      block: serviceChanged ? undefined : { durationMinutes: current.duration_minutes, bufferMinutes: current.buffer_minutes },
    });
    if (pre.error) return { values, error: pre.error };
    if (pre.check!.conflict) return { values, conflict: true, error: CONFLICT_MESSAGE };
    if (!pre.check!.withinWorkingHours && formData.get("allowOutside") !== "on") {
      return { values, needsConfirm: true, error: outsideMessage() };
    }
  }

  const { error } = await supabase.rpc("admin_update_appointment", {
    p_appointment_id: d.id,
    p_start_at: startAt,
    p_service_id: d.serviceId,
    p_note: d.note ?? "",
    p_update_note: true,
    p_notify: formData.get("notify") === "on",
  });
  if (error) {
    const de = toDomainError(error);
    return { values, conflict: de.status === 409, error: de.status === 409 ? CONFLICT_MESSAGE : de.message };
  }
  redirect(calendarHref({ view: d.view, date: localDateOf(Date.parse(startAt), salon.timezone), apptId: d.id }));
}

// --------------------------------------------------------------------------- status changes
export async function cancelAppointment(_prev: FormState, formData: FormData): Promise<FormState> {
  await requireSalon();
  const id = String(formData.get("id") ?? "");
  if (!z.uuid().safeParse(id).success) return { error: "Neveljaven termin." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("admin_cancel_appointment", {
    p_appointment_id: id,
    p_notify: formData.get("notify") === "on",
  });
  if (error) return { error: toDomainError(error).message };
  refresh();
  return { ok: true, message: "Termin je odpovedan. Čas je spet prost." };
}

export async function setAppointmentStatus(id: string, status: "in_progress" | "no_show" | "confirmed"): Promise<void> {
  await requireSalon();
  if (!z.uuid().safeParse(id).success) return;
  const supabase = await createClient();
  await supabase.rpc("admin_set_appointment_status", { p_appointment_id: id, p_status: status });
  refresh();
}

const completeSchema = z
  .object({
    id: z.uuid(),
    date: z.string().regex(dateRe),
    startTime: z.string().regex(timeRe, "Izberite uro."),
    endTime: z.string().regex(timeRe, "Izberite uro."),
    price: z.string().trim(),
  })
  .refine((v) => v.endTime > v.startTime, { path: ["endTime"], message: "Konec mora biti za začetkom." });

export async function completeAppointment(_prev: FormState, formData: FormData): Promise<FormState> {
  const salon = await requireSalon();
  const values = formValues(formData);
  const parsed = completeSchema.safeParse(values);
  if (!parsed.success) {
    const fe: Record<string, string> = {};
    for (const i of parsed.error.issues) fe[String(i.path[0])] ??= i.message;
    return { values, fieldErrors: fe };
  }
  const cents = parsed.data.price ? parseEuroToCents(parsed.data.price) : null;
  if (parsed.data.price && cents === null) return { values, fieldErrors: { price: "Vpišite ceno, npr. 18,50." } };

  const supabase = await createClient();
  const { error } = await supabase.rpc("admin_complete_appointment", {
    p_appointment_id: parsed.data.id,
    p_actual_start_at: new Date(zonedTimeToEpoch(parsed.data.date, parsed.data.startTime, salon.timezone)).toISOString(),
    p_actual_end_at: new Date(zonedTimeToEpoch(parsed.data.date, parsed.data.endTime, salon.timezone)).toISOString(),
    p_final_price_cents: cents,
    p_notes: null,
  });
  if (error) return { values, error: toDomainError(error).message };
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
  const salon = await requireSalon();
  const filters = customerSearchFilters(String(query).slice(0, 80));
  if (filters.length === 0) return [];
  const supabase = await createClient();
  let q = supabase.from("customers").select("id, first_name, last_name, phone")
    .eq("salon_id", salon.salonId).order("last_name").limit(8);
  for (const f of filters) q = q.or(f);
  const { data } = await q;
  return (data ?? []).map((c) => ({ id: c.id, name: `${c.first_name} ${c.last_name}`.trim(), phone: c.phone }));
}
