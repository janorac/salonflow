"use server";
import { refresh } from "next/cache";
import { z } from "zod";
import { canManage, requireSalon } from "@/lib/auth/session";
import { checkbox, formValues, optionalText, zodFieldErrors, type FormState } from "@/lib/actions/form-state";
import { zonedTimeToEpoch } from "@/lib/availability";
import { toDomainError } from "@/lib/booking/errors";
import { validateWeek, type DaySchedule, weekToIntervals } from "@/lib/schedule/week";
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

// --------------------------------------------------------------------------- weekly schedule
const weekSchema = z
  .array(
    z.object({
      weekday: z.number().int().min(1).max(7),
      open: z.boolean(),
      intervals: z.array(z.object({ start: z.string(), end: z.string() })).max(6),
    }),
  )
  .length(7);

export async function saveWorkingHours(week: DaySchedule[]): Promise<{ ok: boolean; message: string; dayErrors?: Record<number, string> }> {
  const salon = await requireSalon();
  if (!canManage(salon.role)) return { ok: false, message: MANAGER_ONLY };
  const parsed = weekSchema.safeParse(week);
  if (!parsed.success) return { ok: false, message: "Urnik ni veljaven." };
  const dayErrors = validateWeek(parsed.data);
  if (Object.keys(dayErrors).length) return { ok: false, message: "Popravite označene dneve.", dayErrors };

  const supabase = await createClient();
  const { error } = await supabase.rpc("admin_save_working_hours", {
    p_salon_id: salon.salonId,
    p_intervals: weekToIntervals(parsed.data),
  });
  if (error) return { ok: false, message: toDomainError(error).message };
  refresh();
  return { ok: true, message: "Delovni čas je shranjen." };
}

// --------------------------------------------------------------------------- closed days / special days
const dateRe = /^\d{4}-\d{2}-\d{2}$/;
const timeRe = /^([01]\d|2[0-3]):[0-5]\d$/;

const exceptionSchema = z
  .object({
    kind: z.enum(["closed", "special"]),
    from: z.string().regex(dateRe, "Izberite datum."),
    to: z.string().regex(dateRe, "Izberite datum.").or(z.literal("")),
    start: z.string().optional(),
    end: z.string().optional(),
    reason: optionalText(200),
  })
  .superRefine((v, ctx) => {
    if (v.to && v.to < v.from) ctx.addIssue({ code: "custom", path: ["to"], message: "Konec mora biti za začetkom." });
    if (v.kind === "special") {
      if (!v.start || !timeRe.test(v.start)) ctx.addIssue({ code: "custom", path: ["start"], message: "Vpišite začetek." });
      if (!v.end || !timeRe.test(v.end)) ctx.addIssue({ code: "custom", path: ["end"], message: "Vpišite konec." });
      if (v.start && v.end && v.end <= v.start) ctx.addIssue({ code: "custom", path: ["end"], message: "Konec mora biti za začetkom." });
    }
  });

export async function addScheduleException(_prev: FormState, formData: FormData): Promise<FormState> {
  const salon = await requireSalon();
  if (!canManage(salon.role)) return { error: MANAGER_ONLY };
  const values = formValues(formData);
  const parsed = exceptionSchema.safeParse(values);
  if (!parsed.success) return { values, fieldErrors: zodFieldErrors(parsed.error) };
  const d = parsed.data;

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("admin_set_schedule_exception", {
    p_salon_id: salon.salonId,
    p_from: d.from,
    p_to: d.to || d.from,
    p_is_closed: d.kind === "closed",
    p_start: d.kind === "special" ? d.start : undefined,
    p_end: d.kind === "special" ? d.end : undefined,
    p_reason: d.reason ?? undefined,
  });
  if (error) return { values, error: toDomainError(error).message };
  refresh();
  return { ok: true, message: d.kind === "closed" ? `Zaprto: ${data} dni.` : "Poseben delovni čas je shranjen." };
}

export async function deleteScheduleExceptions(from: string, to: string): Promise<void> {
  const salon = await requireSalon();
  if (!canManage(salon.role) || !dateRe.test(from) || !dateRe.test(to)) return;
  const supabase = await createClient();
  await supabase.from("schedule_exceptions").delete()
    .eq("salon_id", salon.salonId).gte("exception_date", from).lte("exception_date", to);
  refresh();
}

// --------------------------------------------------------------------------- blocked time (all members)
const blockSchema = z
  .object({
    date: z.string().regex(dateRe, "Izberite datum."),
    start: z.string().regex(timeRe, "Vpišite začetek."),
    end: z.string().regex(timeRe, "Vpišite konec."),
    reason: optionalText(200),
  })
  .refine((v) => v.end > v.start, { path: ["end"], message: "Konec mora biti za začetkom." });

export async function addBlockedTime(_prev: FormState, formData: FormData): Promise<FormState> {
  const salon = await requireSalon();
  const values = formValues(formData);
  const parsed = blockSchema.safeParse(values);
  if (!parsed.success) return { values, fieldErrors: zodFieldErrors(parsed.error) };
  const { date, start, end, reason } = parsed.data;

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("admin_add_blocked_time", {
    p_salon_id: salon.salonId,
    p_start_at: new Date(zonedTimeToEpoch(date, start, salon.timezone)).toISOString(),
    p_end_at: new Date(zonedTimeToEpoch(date, end, salon.timezone)).toISOString(),
    p_reason: reason ?? undefined,
  });
  if (error) return { values, error: toDomainError(error).message };
  refresh();
  const overlaps = (data as { overlappingAppointments?: number } | null)?.overlappingAppointments ?? 0;
  return {
    ok: true,
    message:
      overlaps > 0
        ? `Čas je blokiran. Pozor: v tem času ${overlaps === 1 ? "je že 1 rezervacija" : `je že ${overlaps} rezervacij`} – preverite koledar.`
        : "Čas je blokiran. Stranke ga ne morejo rezervirati.",
  };
}

export async function deleteBlockedTime(id: string): Promise<void> {
  const salon = await requireSalon();
  if (!canManage(salon.role) || !z.uuid().safeParse(id).success) return;
  const supabase = await createClient();
  await supabase.from("blocked_times").delete().eq("id", id).eq("salon_id", salon.salonId);
  refresh();
}
