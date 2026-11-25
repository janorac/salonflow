/**
 * Calendar view model (pure functions, no I/O).
 * Input is the JSON returned by the DB function `admin_calendar_data`.
 * Free time and working hours come from lib/availability (single source).
 */
import { TZDate } from "@date-fns/tz";
import {
  addDays,
  freeIntervalsForDate,
  isoWeekday,
  localDateOf,
  workingIntervalsForDate,
  zonedTimeToEpoch,
  type AvailabilityData,
  type Interval,
  type LocalDate,
} from "@/lib/availability";

export type CalendarView = "day" | "week";
export type AppointmentStatus = "confirmed" | "in_progress" | "completed" | "cancelled" | "no_show";
export const ACTIVE_STATUSES: AppointmentStatus[] = ["confirmed", "in_progress"];

export interface CalendarAppointment {
  id: string;
  startAt: string;
  serviceEndAt: string;
  blockEndAt: string;
  durationMinutes: number;
  bufferMinutes: number;
  priceCents: number;
  status: AppointmentStatus;
  source: "online" | "manual" | "phone";
  note: string | null;
  customer: { id: string; firstName: string; lastName: string; phone: string | null };
  service: { id: string; name: string };
}

export interface CalendarBlocked {
  id: string;
  startAt: string;
  endAt: string;
  reason: string | null;
}

export interface CalendarData {
  timezone: string;
  staffId: string | null;
  settings: AvailabilityData["settings"];
  workingHours: AvailabilityData["workingHours"];
  exceptions: (AvailabilityData["exceptions"][number] & { reason?: string | null })[];
  appointments: CalendarAppointment[];
  blocked: CalendarBlocked[];
}

const MINUTE = 60_000;

// ---------------------------------------------------------------- dates & ranges

export function isLocalDate(value: unknown): value is LocalDate {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

export function startOfWeek(date: LocalDate): LocalDate {
  return addDays(date, 1 - isoWeekday(date));
}

export function viewDays(view: CalendarView, date: LocalDate): LocalDate[] {
  if (view === "day") return [date];
  const monday = startOfWeek(date);
  return Array.from({ length: 7 }, (_, i) => addDays(monday, i));
}

/** UTC instants covering the visible local days (DST-safe). */
export function viewRange(view: CalendarView, date: LocalDate, timezone: string) {
  const days = viewDays(view, date);
  return {
    days,
    from: new Date(zonedTimeToEpoch(days[0], "00:00", timezone)).toISOString(),
    to: new Date(zonedTimeToEpoch(addDays(days.at(-1)!, 1), "00:00", timezone)).toISOString(),
  };
}

export function shiftDate(view: CalendarView, date: LocalDate, direction: -1 | 1): LocalDate {
  return addDays(date, direction * (view === "day" ? 1 : 7));
}

/** Minutes since local midnight of `date` for an instant (can be <0 or >1440 for neighbours). */
export function localMinutes(epochMs: number, date: LocalDate, timezone: string): number {
  const t = new TZDate(epochMs, timezone);
  const instantDate = localDateOf(epochMs, timezone);
  const dayOffset = Math.round((Date.parse(`${instantDate}T00:00:00Z`) - Date.parse(`${date}T00:00:00Z`)) / 86_400_000);
  return dayOffset * 1440 + t.getHours() * 60 + t.getMinutes();
}

// ---------------------------------------------------------------- availability bridge

/** Calendar data -> input for lib/availability (busy = active appointments + blocked time). */
export function toAvailabilityData(
  cal: CalendarData,
  block: { durationMinutes: number; bufferMinutes: number },
  options: { excludeAppointmentId?: string } = {},
): AvailabilityData {
  return {
    timezone: cal.timezone,
    staffId: cal.staffId ?? "",
    durationMinutes: block.durationMinutes,
    bufferMinutes: block.bufferMinutes,
    priceCents: 0,
    settings: cal.settings,
    workingHours: cal.workingHours,
    exceptions: cal.exceptions,
    busy: [
      ...cal.appointments
        .filter((a) => ACTIVE_STATUSES.includes(a.status) && a.id !== options.excludeAppointmentId)
        .map((a) => ({ start: a.startAt, end: a.blockEndAt })),
      ...cal.blocked.map((b) => ({ start: b.startAt, end: b.endAt })),
    ],
  };
}

// ---------------------------------------------------------------- grid layout

export interface GridBounds {
  startMinute: number; // local minutes, whole hour
  endMinute: number;
}

export function gridBounds(cal: CalendarData, days: LocalDate[]): GridBounds {
  const data = toAvailabilityData(cal, { durationMinutes: 0, bufferMinutes: 0 });
  let min = 8 * 60;
  let max = 18 * 60;
  for (const day of days) {
    for (const w of workingIntervalsForDate(data, day)) {
      min = Math.min(min, localMinutes(w.start, day, cal.timezone));
      max = Math.max(max, localMinutes(w.end, day, cal.timezone));
    }
    for (const a of cal.appointments) {
      if (localDateOf(Date.parse(a.startAt), cal.timezone) !== day) continue;
      min = Math.min(min, localMinutes(Date.parse(a.startAt), day, cal.timezone));
      max = Math.max(max, localMinutes(Date.parse(a.blockEndAt), day, cal.timezone));
    }
  }
  return {
    startMinute: Math.max(0, Math.floor(min / 60) * 60),
    endMinute: Math.min(24 * 60, Math.ceil(max / 60) * 60),
  };
}

export interface PositionedAppointment {
  appointment: CalendarAppointment;
  /** percentages of the visible grid height */
  top: number;
  serviceHeight: number;
  bufferHeight: number;
  lane: number;
  lanes: number;
}

export interface PositionedBlock {
  block: CalendarBlocked;
  top: number;
  height: number;
}

function pct(minutes: number, bounds: GridBounds) {
  return ((minutes - bounds.startMinute) / (bounds.endMinute - bounds.startMinute)) * 100;
}

function clampMinutes(m: number, bounds: GridBounds) {
  return Math.min(Math.max(m, bounds.startMinute), bounds.endMinute);
}

/**
 * Positions cards for one local day. Service time and buffer are separate
 * heights so the UI can draw the buffer differently. Overlapping cards
 * (e.g. a cancelled and a new appointment at the same time) get lanes.
 */
export function layoutDay(cal: CalendarData, day: LocalDate, bounds: GridBounds) {
  const tz = cal.timezone;
  const items = cal.appointments
    .filter((a) => localDateOf(Date.parse(a.startAt), tz) === day)
    .map((a) => {
      const s = clampMinutes(localMinutes(Date.parse(a.startAt), day, tz), bounds);
      const se = clampMinutes(localMinutes(Date.parse(a.serviceEndAt), day, tz), bounds);
      // the buffer only occupies time for active appointments
      const be = ACTIVE_STATUSES.includes(a.status) ? clampMinutes(localMinutes(Date.parse(a.blockEndAt), day, tz), bounds) : se;
      return { a, s, se, be };
    })
    .sort((x, y) => x.s - y.s || y.be - x.be);

  // greedy lane assignment within clusters of overlapping cards
  const positioned: PositionedAppointment[] = [];
  let cluster: { item: (typeof items)[number]; lane: number }[] = [];
  let clusterEnd = -Infinity;
  const flush = () => {
    const lanes = Math.max(1, ...cluster.map((c) => c.lane + 1));
    for (const { item, lane } of cluster) {
      positioned.push({
        appointment: item.a,
        top: pct(item.s, bounds),
        serviceHeight: pct(item.se, bounds) - pct(item.s, bounds),
        bufferHeight: pct(item.be, bounds) - pct(item.se, bounds),
        lane,
        lanes,
      });
    }
    cluster = [];
  };
  for (const item of items) {
    if (item.s >= clusterEnd) {
      flush();
      clusterEnd = -Infinity;
    }
    const laneEnds: number[] = [];
    for (const c of cluster) laneEnds[c.lane] = Math.max(laneEnds[c.lane] ?? -Infinity, c.item.be);
    let lane = laneEnds.findIndex((end) => end <= item.s);
    if (lane === -1) lane = laneEnds.length;
    cluster.push({ item, lane });
    clusterEnd = Math.max(clusterEnd, item.be);
  }
  flush();

  const blocks: PositionedBlock[] = cal.blocked
    .filter((b) => Date.parse(b.startAt) < zonedTimeToEpoch(addDays(day, 1), "00:00", tz) && Date.parse(b.endAt) > zonedTimeToEpoch(day, "00:00", tz))
    .map((b) => {
      const s = clampMinutes(localMinutes(Date.parse(b.startAt), day, tz), bounds);
      const e = clampMinutes(localMinutes(Date.parse(b.endAt), day, tz), bounds);
      return { block: b, top: pct(s, bounds), height: pct(e, bounds) - pct(s, bounds) };
    })
    .filter((b) => b.height > 0);

  return { appointments: positioned, blocks };
}

export type CellState = "free" | "outside";

export interface GridCell {
  startAt: string;
  localTime: string;
  state: CellState;
  top: number;
  height: number;
}

/**
 * Clickable empty cells of one day (slot-interval grid). Cells overlapping an
 * appointment or blocked time are omitted (cards are shown there instead).
 * "outside" cells are outside working hours: booking there needs confirmation.
 */
export function dayCells(cal: CalendarData, day: LocalDate, bounds: GridBounds): GridCell[] {
  const step = cal.settings.slotIntervalMinutes;
  const data = toAvailabilityData(cal, { durationMinutes: step, bufferMinutes: 0 });
  const free = freeIntervalsForDate(data, day);
  const busy: Interval[] = data.busy.map((b) => ({ start: Date.parse(b.start), end: Date.parse(b.end) }));
  const cells: GridCell[] = [];
  for (let m = bounds.startMinute; m < bounds.endMinute; m += step) {
    const hh = String(Math.floor(m / 60)).padStart(2, "0");
    const mm = String(m % 60).padStart(2, "0");
    const start = zonedTimeToEpoch(day, `${hh}:${mm}`, cal.timezone);
    // skip non-existent local times (spring DST gap) and duplicates
    if (localMinutes(start, day, cal.timezone) !== m) continue;
    const end = start + step * MINUTE;
    if (busy.some((b) => b.start < end && start < b.end)) continue;
    const inside = free.some((f) => start >= f.start && end <= f.end);
    cells.push({
      startAt: new Date(start).toISOString(),
      localTime: `${hh}:${mm}`,
      state: inside ? "free" : "outside",
      top: pct(m, bounds),
      height: pct(m + step, bounds) - pct(m, bounds),
    });
  }
  return cells;
}

export interface DaySummary {
  date: LocalDate;
  closedReason: string | null;
  isClosed: boolean;
  freeMinutes: number;
  appointments: CalendarAppointment[];
  blocked: CalendarBlocked[];
}

/** Agenda (list) model, used on phones and for day headers. */
export function daySummary(cal: CalendarData, day: LocalDate): DaySummary {
  const data = toAvailabilityData(cal, { durationMinutes: 0, bufferMinutes: 0 });
  const closed = cal.exceptions.find((e) => e.date === day && e.isClosed);
  const dayStart = zonedTimeToEpoch(day, "00:00", cal.timezone);
  const dayEnd = zonedTimeToEpoch(addDays(day, 1), "00:00", cal.timezone);
  return {
    date: day,
    isClosed: workingIntervalsForDate(data, day).length === 0,
    closedReason: closed?.reason ?? null,
    freeMinutes: Math.round(freeIntervalsForDate(data, day).reduce((s, i) => s + (i.end - i.start), 0) / MINUTE),
    appointments: cal.appointments.filter((a) => localDateOf(Date.parse(a.startAt), cal.timezone) === day),
    blocked: cal.blocked.filter((b) => Date.parse(b.startAt) < dayEnd && Date.parse(b.endAt) > dayStart),
  };
}
