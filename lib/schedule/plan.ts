/** "Načrt po dnevih": per-date working hours planned in advance (client + server). */
import { addDays, isoWeekday } from "@/lib/availability";
import type { ExceptionRow } from "./exceptions";
import { validateWeek, type DaySchedule, type TimeRange } from "./week";

export type PlanMode = "regular" | "custom" | "closed";

export interface PlanDay {
  date: string; // YYYY-MM-DD (salon local date)
  mode: PlanMode;
  intervals: TimeRange[]; // used when mode = custom
  reason: string | null;
}

/** Monday of the ISO week that contains `date`. */
export function mondayOf(date: string): string {
  return addDays(date, 1 - isoWeekday(date));
}

/** 7 days starting at `monday`, merged from the regular week and the saved exceptions. */
export function buildWeekPlan(monday: string, exceptions: ExceptionRow[]): PlanDay[] {
  return Array.from({ length: 7 }, (_, i) => {
    const date = addDays(monday, i);
    const rows = exceptions.filter((e) => e.exception_date === date);
    if (rows.length === 0) return { date, mode: "regular", intervals: [], reason: null };
    if (rows.some((r) => r.is_closed)) {
      return { date, mode: "closed", intervals: [], reason: rows.find((r) => r.is_closed)?.reason ?? null };
    }
    const intervals = rows
      .filter((r) => r.start_time && r.end_time)
      .map((r) => ({ start: (r.start_time as string).slice(0, 5), end: (r.end_time as string).slice(0, 5) }))
      .sort((a, b) => a.start.localeCompare(b.start));
    return { date, mode: "custom", intervals, reason: rows[0]?.reason ?? null };
  });
}

/** Working intervals a day will really have (regular week applies when mode = regular). */
export function effectiveIntervals(day: PlanDay, regular: DaySchedule[]): TimeRange[] {
  if (day.mode === "closed") return [];
  if (day.mode === "custom") return day.intervals;
  const r = regular.find((d) => d.weekday === isoWeekday(day.date));
  return r && r.open ? r.intervals : [];
}

/** Error message per date (Slovenian), empty object when valid. Reuses the weekly validation. */
export function validatePlan(days: PlanDay[]): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const day of days) {
    if (day.mode !== "custom") continue;
    const e = validateWeek([{ weekday: 1, open: true, intervals: day.intervals }]);
    if (e[1]) errors[day.date] = e[1];
  }
  return errors;
}

/** Copies the shape of `source` (7 days) onto `target` (7 days), weekday by weekday. */
export function copyWeek(source: PlanDay[], target: PlanDay[]): PlanDay[] {
  return target.map((t, i) => {
    const s = source[i];
    return s ? { ...t, mode: s.mode, intervals: s.intervals.map((r) => ({ ...r })), reason: s.reason } : t;
  });
}

/** Payload for admin_save_day_plan: only dates that are today or later. */
export function planToPayload(days: PlanDay[], today: string) {
  return days
    .filter((d) => d.date >= today)
    .map((d) => ({
      date: d.date,
      mode: d.mode,
      intervals: d.mode === "custom" ? d.intervals : [],
      reason: d.mode === "regular" ? null : d.reason?.trim() || null,
    }));
}

/** "6 h 30 min" – total planned working time of a day. */
export function formatHours(intervals: TimeRange[]): string {
  const min = intervals.reduce((s, r) => {
    const [sh, sm] = r.start.split(":").map(Number);
    const [eh, em] = r.end.split(":").map(Number);
    return s + Math.max(0, eh * 60 + em - (sh * 60 + sm));
  }, 0);
  if (min === 0) return "0 h";
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}
