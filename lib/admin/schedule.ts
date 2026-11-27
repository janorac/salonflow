/** Working hours, exceptions and blocked time – used by Server Actions and the Admin API. */
import { z } from "zod";
import { addDays, localDateOf } from "@/lib/availability";
import { ERRORS, failure, fromDbError, parseInput, success, type ServiceResult } from "@/lib/booking/result";
import { groupExceptions, type ExceptionRange, type ExceptionRow } from "@/lib/schedule/exceptions";
import { buildWeekPlan, mondayOf, validatePlan, type PlanDay } from "@/lib/schedule/plan";
import { validateWeek, weekFromRows, weekToIntervals, type DaySchedule } from "@/lib/schedule/week";
import { canManageRole, type AdminContext } from "./context";

const MANAGER_ONLY = "To lahko spremeni lastnik ali vodja salona.";
const dateRe = /^\d{4}-\d{2}-\d{2}$/;
const timeRe = /^([01]\d|2[0-3]):[0-5]\d$/;

export const weekInput = z
  .array(
    z.object({
      weekday: z.number().int().min(1).max(7),
      open: z.boolean(),
      intervals: z.array(z.object({ start: z.string(), end: z.string() })).max(6),
    }),
  )
  .length(7, "Urnik mora vsebovati vseh 7 dni.");

export interface ScheduleDto {
  weekly: DaySchedule[];
  exceptions: ExceptionRange[];
  blocked: { id: string; startAt: string; endAt: string; reason: string | null }[];
}

export async function getSchedule(ctx: AdminContext, now = new Date()): Promise<ServiceResult<ScheduleDto>> {
  const today = localDateOf(now.getTime(), ctx.timezone);
  const [hours, exceptions, blocks] = await Promise.all([
    ctx.supabase.from("working_hours").select("weekday, start_time, end_time").eq("salon_id", ctx.salonId).eq("is_open", true),
    ctx.supabase.from("schedule_exceptions").select("exception_date, is_closed, start_time, end_time, reason")
      .eq("salon_id", ctx.salonId).gte("exception_date", today).order("exception_date").limit(400),
    ctx.supabase.from("blocked_times").select("id, start_at, end_at, reason")
      .eq("salon_id", ctx.salonId).gte("end_at", now.toISOString()).order("start_at").limit(100),
  ]);
  const error = hours.error ?? exceptions.error ?? blocks.error;
  if (error) return failure(fromDbError(error));
  return success({
    weekly: weekFromRows((hours.data ?? []).map((r) => ({ weekday: r.weekday as number, start: r.start_time as string, end: r.end_time as string }))),
    exceptions: groupExceptions((exceptions.data ?? []) as ExceptionRow[]),
    blocked: (blocks.data ?? []).map((b) => ({ id: b.id as string, startAt: b.start_at as string, endAt: b.end_at as string, reason: (b.reason as string | null) ?? null })),
  });
}

/** Replaces the weekly schedule atomically. Day errors are returned per weekday. */
export async function saveWeek(ctx: AdminContext, input: unknown): Promise<ServiceResult<{ intervals: number }> & { dayErrors?: Record<number, string> }> {
  if (!canManageRole(ctx.role)) return failure(ERRORS.forbidden(MANAGER_ONLY));
  const parsed = parseInput(weekInput, input);
  if (!parsed.ok) return parsed;
  const dayErrors = validateWeek(parsed.data);
  if (Object.keys(dayErrors).length) {
    return {
      ...failure({ status: 422, code: "validation_failed", message: "Popravite označene dneve.",
        fieldErrors: Object.fromEntries(Object.entries(dayErrors).map(([d, m]) => [`weekday.${d}`, m])) }),
      dayErrors,
    };
  }
  const { data, error } = await ctx.supabase.rpc("admin_save_working_hours", {
    p_salon_id: ctx.salonId,
    p_intervals: weekToIntervals(parsed.data),
  });
  if (error) return failure(fromDbError(error));
  return success({ intervals: (data as number) ?? 0 });
}

export const exceptionInput = z
  .object({
    from: z.string().regex(dateRe, "Izberite datum."),
    to: z.string().regex(dateRe, "Izberite datum.").optional(),
    isClosed: z.boolean(),
    start: z.string().optional(),
    end: z.string().optional(),
    reason: z.string().trim().max(200).nullish(),
  })
  .superRefine((v, ctx) => {
    if (v.to && v.to < v.from) ctx.addIssue({ code: "custom", path: ["to"], message: "Konec mora biti za začetkom." });
    if (!v.isClosed) {
      if (!v.start || !timeRe.test(v.start)) ctx.addIssue({ code: "custom", path: ["start"], message: "Vpišite začetek." });
      if (!v.end || !timeRe.test(v.end)) ctx.addIssue({ code: "custom", path: ["end"], message: "Vpišite konec." });
      if (v.start && v.end && v.end <= v.start) ctx.addIssue({ code: "custom", path: ["end"], message: "Konec mora biti za začetkom." });
    }
  });

export async function setException(ctx: AdminContext, input: unknown): Promise<ServiceResult<{ days: number }>> {
  if (!canManageRole(ctx.role)) return failure(ERRORS.forbidden(MANAGER_ONLY));
  const parsed = parseInput(exceptionInput, input);
  if (!parsed.ok) return parsed;
  const d = parsed.data;
  const { data, error } = await ctx.supabase.rpc("admin_set_schedule_exception", {
    p_salon_id: ctx.salonId,
    p_from: d.from,
    p_to: d.to || d.from,
    p_is_closed: d.isClosed,
    p_start: d.isClosed ? undefined : d.start,
    p_end: d.isClosed ? undefined : d.end,
    p_reason: d.reason ?? undefined,
  });
  if (error) return failure(fromDbError(error));
  return success({ days: (data as number) ?? 0 }, 201);
}

export async function deleteExceptions(ctx: AdminContext, from: string, to: string): Promise<ServiceResult<null>> {
  if (!canManageRole(ctx.role)) return failure(ERRORS.forbidden(MANAGER_ONLY));
  if (!dateRe.test(from) || !dateRe.test(to)) return failure(ERRORS.invalid("Neveljaven datum."));
  const { error } = await ctx.supabase.from("schedule_exceptions").delete()
    .eq("salon_id", ctx.salonId).gte("exception_date", from).lte("exception_date", to);
  if (error) return failure(fromDbError(error));
  return success(null);
}

export const blockedTimeInput = z
  .object({
    startAt: z.iso.datetime({ offset: true, error: "Vpišite začetek." }),
    endAt: z.iso.datetime({ offset: true, error: "Vpišite konec." }),
    reason: z.string().trim().max(200).nullish(),
  })
  .refine((v) => Date.parse(v.endAt) > Date.parse(v.startAt), { path: ["endAt"], message: "Konec mora biti za začetkom." });

/** Any salon member may block time. Returns how many active appointments overlap (warning only). */
export async function addBlockedTime(ctx: AdminContext, input: unknown): Promise<ServiceResult<{ id: string; overlappingAppointments: number }>> {
  const parsed = parseInput(blockedTimeInput, input);
  if (!parsed.ok) return parsed;
  const { data, error } = await ctx.supabase.rpc("admin_add_blocked_time", {
    p_salon_id: ctx.salonId,
    p_start_at: new Date(parsed.data.startAt).toISOString(),
    p_end_at: new Date(parsed.data.endAt).toISOString(),
    p_reason: parsed.data.reason ?? undefined,
  });
  if (error) return failure(fromDbError(error));
  const r = (data ?? {}) as { id?: string; overlappingAppointments?: number };
  return success({ id: r.id ?? "", overlappingAppointments: r.overlappingAppointments ?? 0 }, 201);
}

export async function deleteBlockedTime(ctx: AdminContext, id: string): Promise<ServiceResult<null>> {
  if (!canManageRole(ctx.role)) return failure(ERRORS.forbidden("Blokado lahko odstrani lastnik ali vodja salona."));
  if (!z.uuid().safeParse(id).success) return failure(ERRORS.notFound("Blokada ne obstaja."));
  const { data, error } = await ctx.supabase.from("blocked_times").delete().eq("id", id).eq("salon_id", ctx.salonId).select("id");
  if (error) return failure(fromDbError(error));
  if (!data?.length) return failure(ERRORS.notFound("Blokada ne obstaja."));
  return success(null);
}

// --------------------------------------------------------------------------- "Načrt po dnevih"
export const dayPlanInput = z
  .array(
    z.object({
      date: z.string().regex(dateRe, "Neveljaven datum."),
      mode: z.enum(["regular", "custom", "closed"]),
      intervals: z.array(z.object({ start: z.string().regex(timeRe, "Vpišite čas."), end: z.string().regex(timeRe, "Vpišite čas.") })).max(6).default([]),
      reason: z.string().trim().max(200).nullish(),
    }),
  )
  .min(1, "Ni dni za shranjevanje.")
  .max(31, "Shranite lahko največ 31 dni naenkrat.");

export interface WeekPlanDto {
  monday: string;
  today: string;
  regular: DaySchedule[];
  days: PlanDay[];
  previous: PlanDay[];
}

/** One week of the plan (and the week before it, for "Kopiraj prejšnji teden"). */
export async function getWeekPlan(ctx: AdminContext, week: string | undefined, now = new Date()): Promise<ServiceResult<WeekPlanDto>> {
  const today = localDateOf(now.getTime(), ctx.timezone);
  const monday = mondayOf(week && dateRe.test(week) ? week : today);
  const prevMonday = addDays(monday, -7);
  const [hours, exceptions] = await Promise.all([
    ctx.supabase.from("working_hours").select("weekday, start_time, end_time").eq("salon_id", ctx.salonId).eq("is_open", true),
    ctx.supabase.from("schedule_exceptions").select("exception_date, is_closed, start_time, end_time, reason")
      .eq("salon_id", ctx.salonId).gte("exception_date", prevMonday).lte("exception_date", addDays(monday, 6)),
  ]);
  const error = hours.error ?? exceptions.error;
  if (error) return failure(fromDbError(error));
  const rows = (exceptions.data ?? []) as ExceptionRow[];
  return success({
    monday,
    today,
    regular: weekFromRows((hours.data ?? []).map((r) => ({ weekday: r.weekday as number, start: r.start_time as string, end: r.end_time as string }))),
    days: buildWeekPlan(monday, rows),
    previous: buildWeekPlan(prevMonday, rows),
  });
}

/** Saves the plan for up to 31 dates atomically. Returns how many appointments no longer fit (warning). */
export async function saveDayPlan(
  ctx: AdminContext,
  input: unknown,
): Promise<ServiceResult<{ days: number; appointmentsOutside: number }> & { dayErrors?: Record<string, string> }> {
  if (!canManageRole(ctx.role)) return failure(ERRORS.forbidden(MANAGER_ONLY));
  const parsed = parseInput(dayPlanInput, input);
  if (!parsed.ok) return parsed;
  const days = parsed.data.map((d) => ({ ...d, reason: d.reason ?? null }));
  const dayErrors = validatePlan(days);
  if (Object.keys(dayErrors).length) {
    return {
      ...failure({ status: 422, code: "validation_failed", message: "Popravite označene dneve.",
        fieldErrors: Object.fromEntries(Object.entries(dayErrors).map(([d, m]) => [`date.${d}`, m])) }),
      dayErrors,
    };
  }
  const { data, error } = await ctx.supabase.rpc("admin_save_day_plan", { p_salon_id: ctx.salonId, p_days: days });
  if (error) return failure(fromDbError(error));
  const r = (data ?? {}) as { days?: number; appointmentsOutside?: number };
  return success({ days: r.days ?? days.length, appointmentsOutside: r.appointmentsOutside ?? 0 });
}
