"use server";
import { refresh } from "next/cache";
import { z } from "zod";
import { canManage, requireSalon } from "@/lib/auth/session";
import { checkbox, formValues, optionalText, zodFieldErrors, type FormState } from "@/lib/actions/form-state";
import { zonedTimeToEpoch } from "@/lib/availability";
import { toDomainError } from "@/lib/booking/errors";
import { type PlanDay } from "@/lib/schedule/plan";
import { type DaySchedule } from "@/lib/schedule/week";
import * as schedule from "@/lib/admin/schedule";
import { getAdminContext } from "@/lib/admin/session";
import { createClient } from "@/lib/supabase/server";
import { normalizePhone, optionalEmailSchema } from "@/lib/validation/common";

const MANAGER_ONLY = "To lahko spremeni lastnik ali vodja salona.";

// --------------------------------------------------------------------------- salon profile (owner)
const profileSchema = z.object({
  name: z.string().trim().min(2, "Vpišite ime salona.").max(120),
  address: optionalText(300),
  phone: z.string().trim().max(40).optional()
    .refine((v) => !v || normalizePhone(v) !== null, "Telefonska številka ni veljavna."),
  email: optionalEmailSchema,
});

export async function saveSalonProfile(_prev: FormState, formData: FormData): Promise<FormState> {
  const salon = await requireSalon();
  if (salon.role !== "owner") return { error: "Podatke salona lahko spremeni lastnik." };
  const values = formValues(formData);
  const parsed = profileSchema.safeParse(values);
  if (!parsed.success) return { values, fieldErrors: zodFieldErrors(parsed.error) };

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("salons")
    .update({ name: parsed.data.name, address: parsed.data.address, phone: parsed.data.phone || null, email: parsed.data.email ?? null })
    .eq("id", salon.salonId)
    .select("id");
  if (error) return { values, error: toDomainError(error).message };
  if (!data?.length) return { values, error: "Podatkov ni bilo mogoče shraniti." };
  refresh();
  return { ok: true, message: "Podatki salona so shranjeni." };
}

// --------------------------------------------------------------------------- booking settings (owner/manager)
const settingsSchema = z.object({
  minNotice: z.coerce.number().int().min(0).max(10080),
  maxAdvance: z.coerce.number({ error: "Vpišite število dni." }).int("Cela števila.").min(1, "Najmanj 1 dan.").max(365, "Največ 365 dni."),
  slotInterval: z.coerce.number().refine((v) => [5, 10, 15, 20, 30, 60].includes(v), "Neveljaven interval."),
  reminderHours: z.coerce.number().int().min(1).max(168),
  privacyNotice: optionalText(2000),
});

export async function saveBookingSettings(_prev: FormState, formData: FormData): Promise<FormState> {
  const salon = await requireSalon();
  if (!canManage(salon.role)) return { error: MANAGER_ONLY };
  const values = formValues(formData);
  const parsed = settingsSchema.safeParse(values);
  if (!parsed.success) return { values, fieldErrors: zodFieldErrors(parsed.error) };

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("salon_settings")
    .update({
      min_notice_minutes: parsed.data.minNotice,
      max_advance_days: parsed.data.maxAdvance,
      slot_interval_minutes: parsed.data.slotInterval,
      reminder_hours_before: parsed.data.reminderHours,
      booking_page_enabled: checkbox(formData, "bookingPageEnabled"),
      privacy_notice: parsed.data.privacyNotice,
    })
    .eq("salon_id", salon.salonId)
    .select("salon_id");
  if (error) return { values, error: toDomainError(error).message };
  if (!data?.length) return { values, error: MANAGER_ONLY };
  refresh();
  return { ok: true, message: "Nastavitve naročanja so shranjene." };
}

// --------------------------------------------------------------------------- data retention (owner/manager)
const retentionSchema = z.object({ retentionMonths: z.coerce.number().int().min(12, "Najmanj 12 mesecev.").max(120, "Največ 120 mesecev.") });

export async function saveRetention(_prev: FormState, formData: FormData): Promise<FormState> {
  const salon = await requireSalon();
  if (!canManage(salon.role)) return { error: MANAGER_ONLY };
  const values = formValues(formData);
  const parsed = retentionSchema.safeParse(values);
  if (!parsed.success) return { values, fieldErrors: zodFieldErrors(parsed.error) };
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("salon_settings")
    .update({ retention_months: parsed.data.retentionMonths })
    .eq("salon_id", salon.salonId)
    .select("salon_id");
  if (error) return { values, error: toDomainError(error).message };
  if (!data?.length) return { values, error: MANAGER_ONLY };
  refresh();
  return { ok: true, message: "Shranjeno." };
}

// --------------------------------------------------------------------------- weekly schedule
// Schedule, exceptions and blocked time are implemented in lib/admin/schedule
// (shared with /api/admin/schedule and /api/admin/blocked-times).

export async function saveWorkingHours(week: DaySchedule[]): Promise<{ ok: boolean; message: string; dayErrors?: Record<number, string> }> {
  const ctx = await getAdminContext();
  const result = await schedule.saveWeek(ctx, week);
  if (!result.ok) return { ok: false, message: result.error.message, dayErrors: result.dayErrors };
  refresh();
  return { ok: true, message: "Delovni čas je shranjen." };
}

export async function saveDayPlan(days: PlanDay[]): Promise<{ ok: boolean; message: string; dayErrors?: Record<string, string> }> {
  const ctx = await getAdminContext();
  const result = await schedule.saveDayPlan(ctx, days);
  if (!result.ok) return { ok: false, message: result.error.message, dayErrors: result.dayErrors };
  refresh();
  const outside = result.data.appointmentsOutside;
  return {
    ok: true,
    message: outside > 0
      ? `Urnik je shranjen. Pozor: ${outside === 1 ? "1 termin je" : `${outside} terminov je`} zdaj izven delovnega časa – ostanejo rezervirani, preverite jih v koledarju.`
      : "Urnik je shranjen.",
  };
}

export async function addScheduleException(_prev: FormState, formData: FormData): Promise<FormState> {
  const ctx = await getAdminContext();
  const values = formValues(formData);
  const isClosed = values.kind !== "special";
  const result = await schedule.setException(ctx, {
    from: values.from ?? "",
    to: values.to || undefined,
    isClosed,
    start: isClosed ? undefined : values.start,
    end: isClosed ? undefined : values.end,
    reason: values.reason || null,
  });
  if (!result.ok) {
    return { values, error: result.error.fieldErrors ? undefined : result.error.message, fieldErrors: result.error.fieldErrors };
  }
  refresh();
  return { ok: true, message: isClosed ? `Zaprto: ${result.data.days} dni.` : "Poseben delovni čas je shranjen." };
}

export async function deleteScheduleExceptions(from: string, to: string): Promise<void> {
  const ctx = await getAdminContext();
  await schedule.deleteExceptions(ctx, from, to);
  refresh();
}

const dateRe = /^\d{4}-\d{2}-\d{2}$/;
const timeRe = /^([01]\d|2[0-3]):[0-5]\d$/;

export async function addBlockedTime(_prev: FormState, formData: FormData): Promise<FormState> {
  const ctx = await getAdminContext();
  const values = formValues(formData);
  const fe: Record<string, string> = {};
  if (!dateRe.test(values.date ?? "")) fe.date = "Izberite datum.";
  if (!timeRe.test(values.start ?? "")) fe.start = "Vpišite začetek.";
  if (!timeRe.test(values.end ?? "")) fe.end = "Vpišite konec.";
  if (Object.keys(fe).length) return { values, fieldErrors: fe };

  const result = await schedule.addBlockedTime(ctx, {
    startAt: new Date(zonedTimeToEpoch(values.date, values.start, ctx.timezone)).toISOString(),
    endAt: new Date(zonedTimeToEpoch(values.date, values.end, ctx.timezone)).toISOString(),
    reason: values.reason || null,
  });
  if (!result.ok) {
    const f = result.error.fieldErrors;
    return { values, error: f ? undefined : result.error.message,
      fieldErrors: f ? { start: f.startAt, end: f.endAt, reason: f.reason } : undefined };
  }
  refresh();
  const overlaps = result.data.overlappingAppointments;
  return {
    ok: true,
    message:
      overlaps > 0
        ? `Čas je blokiran. Pozor: v tem času ${overlaps === 1 ? "je že 1 rezervacija" : `je že ${overlaps} rezervacij`} – preverite koledar.`
        : "Čas je blokiran. Stranke ga ne morejo rezervirati.",
  };
}

export async function deleteBlockedTime(id: string): Promise<void> {
  const ctx = await getAdminContext();
  await schedule.deleteBlockedTime(ctx, id);
  refresh();
}
