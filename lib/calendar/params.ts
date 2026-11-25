import { localDateOf } from "@/lib/availability";
import { isLocalDate, type CalendarView } from "./index";

export interface CalendarParams {
  view: CalendarView;
  date: string;
  /** ISO start of a new appointment being created */
  newAt?: string;
  customerId?: string;
  apptId?: string;
  edit?: boolean;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Rounds an instant up to the next slot boundary (e.g. 10:07 -> 10:15). */
export function nextSlot(now: Date, stepMinutes: number): Date {
  const step = stepMinutes * 60_000;
  return new Date(Math.ceil(now.getTime() / step) * step);
}

/** Parses and sanitises URL search params of /calendar. Unknown/invalid values fall back to defaults. */
export function parseCalendarParams(
  raw: Record<string, string | string[] | undefined>,
  ctx: { now: Date; timezone: string; slotIntervalMinutes?: number },
): CalendarParams {
  const one = (k: string) => (typeof raw[k] === "string" ? (raw[k] as string) : undefined);
  const view: CalendarView = one("view") === "week" ? "week" : "day";
  const today = localDateOf(ctx.now.getTime(), ctx.timezone);
  let date = isLocalDate(one("date")) ? (one("date") as string) : today;

  let newAt: string | undefined;
  const n = one("new");
  if (n === "now") {
    newAt = nextSlot(ctx.now, ctx.slotIntervalMinutes ?? 15).toISOString();
    if (!isLocalDate(one("date"))) date = localDateOf(Date.parse(newAt), ctx.timezone);
  } else if (n && !Number.isNaN(Date.parse(n)) && /^\d{4}-\d{2}-\d{2}T/.test(n)) {
    newAt = new Date(n).toISOString();
  }

  const customerId = one("customer") && UUID_RE.test(one("customer")!) ? one("customer") : undefined;
  const apptId = one("appt") && UUID_RE.test(one("appt")!) ? one("appt") : undefined;
  return { view, date, newAt, customerId, apptId, edit: apptId ? one("edit") === "1" : undefined };
}

export function calendarHref(p: Partial<CalendarParams> & { view: CalendarView; date: string }): string {
  const q = new URLSearchParams({ view: p.view, date: p.date });
  if (p.newAt) q.set("new", p.newAt);
  if (p.customerId) q.set("customer", p.customerId);
  if (p.apptId) q.set("appt", p.apptId);
  if (p.edit) q.set("edit", "1");
  return `/calendar?${q.toString()}`;
}
