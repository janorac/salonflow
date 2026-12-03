/** "Pregled" (dashboard) figures – computed once, used by the page and GET /api/admin/dashboard. */
import { freeIntervalsForDate, localDateOf } from "@/lib/availability";
import { failure, fromDbError, success, type ServiceResult } from "@/lib/booking/result";
import { toAvailabilityData, viewRange, type CalendarAppointment, type CalendarData } from "@/lib/calendar";
import type { AdminContext } from "./context";

export interface DashboardDto {
  date: string;
  appointments: CalendarAppointment[];
  visitCount: number;
  cancelledCount: number;
  nextAppointment: CalendarAppointment | null;
  freeMinutesLeft: number;
  revenueCents: number;
}

export function summarizeDay(cal: CalendarData, date: string, now: Date): DashboardDto {
  const appointments = cal.appointments.filter((a) => localDateOf(Date.parse(a.startAt), cal.timezone) === date);
  const active = appointments.filter((a) => a.status !== "cancelled");
  const freeMinutesLeft = Math.round(
    freeIntervalsForDate(toAvailabilityData(cal, { durationMinutes: 0, bufferMinutes: 0 }), date)
      .reduce((s, i) => s + Math.max(0, i.end - Math.max(i.start, now.getTime())), 0) / 60_000,
  );
  return {
    date,
    appointments,
    visitCount: active.length,
    cancelledCount: appointments.length - active.length,
    nextAppointment: active.find((a) => a.status === "confirmed" && Date.parse(a.startAt) > now.getTime()) ?? null,
    freeMinutesLeft,
    revenueCents: appointments.filter((a) => a.status === "completed").reduce((s, a) => s + a.priceCents, 0),
  };
}

export async function getDashboard(ctx: AdminContext, now = new Date()): Promise<ServiceResult<DashboardDto>> {
  const today = localDateOf(now.getTime(), ctx.timezone);
  const { from, to } = viewRange("day", today, ctx.timezone);
  const { data, error } = await ctx.supabase.rpc("admin_calendar_data", { p_salon_id: ctx.salonId, p_from: from, p_to: to });
  if (error || !data) return failure(fromDbError(error));
  return success(summarizeDay(data as CalendarData, today, now));
}

/** First-run checklist on "Pregled": hidden once the salon has a service and its first booking. */
export interface SetupProgress {
  hasServices: boolean;
  hasAppointments: boolean;
}

export async function getSetupProgress(ctx: AdminContext): Promise<SetupProgress> {
  const [services, appointments] = await Promise.all([
    ctx.supabase.from("services").select("id", { count: "exact", head: true }).eq("salon_id", ctx.salonId).eq("is_active", true),
    ctx.supabase.from("appointments").select("id", { count: "exact", head: true }).eq("salon_id", ctx.salonId),
  ]);
  // On a read error assume "done": the checklist is a hint and must never block the dashboard.
  return {
    hasServices: services.error ? true : (services.count ?? 0) > 0,
    hasAppointments: appointments.error ? true : (appointments.count ?? 0) > 0,
  };
}
