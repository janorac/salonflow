/**
 * SalonFlow availability algorithm.
 *
 * Pure function, no I/O. The SAME code computes free slots for the public
 * booking page and for the admin calendar, and re-validates a chosen slot
 * right before booking. The database (exclusion constraint + row lock) is the
 * final guard against races.
 *
 * Durations are NOT computed here: the input already contains
 * `durationMinutes` and `bufferMinutes` resolved by the database function
 * `_resolve_service_duration` (single source of the duration formula).
 */
import { TZDate } from "@date-fns/tz";

export type LocalTime = `${number}:${number}` | string; // "HH:MM"
export type LocalDate = string; // "YYYY-MM-DD"

export interface AvailabilityData {
  timezone: string;
  staffId: string;
  durationMinutes: number;
  bufferMinutes: number;
  priceCents: number;
  /** Bumped by the DB on every working-hours / schedule-exception change (optimistic concurrency) */
  scheduleVersion?: number;
  settings: {
    minNoticeMinutes: number;
    maxAdvanceDays: number;
    slotIntervalMinutes: number;
  };
  /** ISO weekday 1 = Monday … 7 = Sunday, local wall-clock times */
  workingHours: { weekday: number; start: LocalTime; end: LocalTime }[];
  /** Closed days or special working intervals; special intervals REPLACE the regular hours for that date */
  exceptions: { date: LocalDate; isClosed: boolean; start: LocalTime | null; end: LocalTime | null }[];
  /** Busy intervals (appointments incl. buffer, blocked times), ISO instants, half-open [start, end) */
  busy: { start: string; end: string }[];
}

export type AvailabilityMode = "public" | "admin";

export interface Slot {
  startAt: string; // ISO (UTC)
  serviceEndAt: string; // shown to the customer
  blockEndAt: string; // internal: includes buffer
  localTime: string; // "HH:MM" in salon time zone
}

export interface Interval {
  start: number; // epoch ms
  end: number;
}

const MINUTE = 60_000;

function parseHm(value: string): [number, number] {
  const [h, m] = value.split(":").map(Number);
  if (!Number.isInteger(h) || !Number.isInteger(m)) throw new Error(`Invalid time: ${value}`);
  return [h, m];
}

function parseDate(value: LocalDate): [number, number, number] {
  const [y, mo, d] = value.split("-").map(Number);
  return [y, mo, d];
}

/** Local wall-clock time on a date in a time zone -> epoch ms (DST-safe). */
export function zonedTimeToEpoch(date: LocalDate, time: string, timezone: string): number {
  const [y, mo, d] = parseDate(date);
  const [h, m] = parseHm(time);
  return new TZDate(y, mo - 1, d, h, m, timezone).getTime();
}

/** ISO weekday (1 = Monday) of a calendar date (time-zone independent). */
export function isoWeekday(date: LocalDate): number {
  const [y, mo, d] = parseDate(date);
  const day = new Date(Date.UTC(y, mo - 1, d)).getUTCDay();
  return day === 0 ? 7 : day;
}

export function isLocalDate(value: unknown): value is LocalDate {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

export function addDays(date: LocalDate, days: number): LocalDate {
  const [y, mo, d] = parseDate(date);
  return new Date(Date.UTC(y, mo - 1, d + days)).toISOString().slice(0, 10);
}

/** Calendar date of an instant in a time zone. */
export function localDateOf(epochMs: number, timezone: string): LocalDate {
  const t = new TZDate(epochMs, timezone);
  const mm = String(t.getMonth() + 1).padStart(2, "0");
  const dd = String(t.getDate()).padStart(2, "0");
  return `${t.getFullYear()}-${mm}-${dd}`;
}

function localTimeOf(epochMs: number, timezone: string): string {
  const t = new TZDate(epochMs, timezone);
  return `${String(t.getHours()).padStart(2, "0")}:${String(t.getMinutes()).padStart(2, "0")}`;
}

/** Working intervals of one local date as absolute instants. */
export function workingIntervalsForDate(data: AvailabilityData, date: LocalDate): Interval[] {
  const exceptions = data.exceptions.filter((e) => e.date === date);
  if (exceptions.some((e) => e.isClosed)) return [];

  const special = exceptions.filter((e) => !e.isClosed && e.start && e.end);
  const source =
    special.length > 0
      ? special.map((e) => ({ start: e.start as string, end: e.end as string }))
      : data.workingHours.filter((w) => w.weekday === isoWeekday(date));

  return source
    .map((w) => ({
      start: zonedTimeToEpoch(date, w.start, data.timezone),
      end: zonedTimeToEpoch(date, w.end, data.timezone),
    }))
    .filter((i) => i.end > i.start)
    .sort((a, b) => a.start - b.start);
}

function overlaps(a: Interval, b: Interval): boolean {
  return a.start < b.end && b.start < a.end;
}

/**
 * Free slots for each local date in [fromDate, toDate] (inclusive).
 */
export function computeAvailableSlots(
  data: AvailabilityData,
  fromDate: LocalDate,
  toDate: LocalDate,
  options: { now: Date; mode: AvailabilityMode },
): Record<LocalDate, Slot[]> {
  const { durationMinutes, bufferMinutes, settings, timezone } = data;
  const blockMs = (durationMinutes + bufferMinutes) * MINUTE;
  const stepMs = settings.slotIntervalMinutes * MINUTE;
  const now = options.now.getTime();

  const earliest = options.mode === "public" ? now + settings.minNoticeMinutes * MINUTE : -Infinity;
  const latest = options.mode === "public" ? now + settings.maxAdvanceDays * 24 * 60 * MINUTE : Infinity;

  const busy: Interval[] = data.busy
    .map((b) => ({ start: Date.parse(b.start), end: Date.parse(b.end) }))
    .sort((a, b) => a.start - b.start);

  const result: Record<LocalDate, Slot[]> = {};
  if (blockMs <= 0 || stepMs <= 0) return result;

  for (let date = fromDate, guard = 0; date <= toDate && guard < 400; date = addDays(date, 1), guard++) {
    const slots: Slot[] = [];
    for (const work of workingIntervalsForDate(data, date)) {
      for (let start = work.start; start + blockMs <= work.end; start += stepMs) {
        if (start < earliest || start > latest) continue;
        const candidate = { start, end: start + blockMs };
        if (busy.some((b) => overlaps(candidate, b))) continue;
        slots.push({
          startAt: new Date(start).toISOString(),
          serviceEndAt: new Date(start + durationMinutes * MINUTE).toISOString(),
          blockEndAt: new Date(candidate.end).toISOString(),
          localTime: localTimeOf(start, timezone),
        });
      }
    }
    result[date] = slots;
  }
  return result;
}

/** Re-validates one concrete start time with exactly the same rules. */
export function isSlotAvailable(
  data: AvailabilityData,
  startAt: string | Date,
  options: { now: Date; mode: AvailabilityMode },
): boolean {
  const start = typeof startAt === "string" ? Date.parse(startAt) : startAt.getTime();
  if (Number.isNaN(start)) return false;
  const date = localDateOf(start, data.timezone);
  const slots = computeAvailableSlots(data, date, date, options)[date] ?? [];
  return slots.some((s) => Date.parse(s.startAt) === start);
}

/** Working intervals of a date minus busy intervals (for showing free time in the calendar). */
export function freeIntervalsForDate(data: AvailabilityData, date: LocalDate): Interval[] {
  const busy = data.busy.map((b) => ({ start: Date.parse(b.start), end: Date.parse(b.end) })).sort((a, b) => a.start - b.start);
  const out: Interval[] = [];
  for (const work of workingIntervalsForDate(data, date)) {
    let cursor = work.start;
    for (const b of busy) {
      if (b.end <= cursor || b.start >= work.end) continue;
      if (b.start > cursor) out.push({ start: cursor, end: b.start });
      cursor = Math.max(cursor, b.end);
      if (cursor >= work.end) break;
    }
    if (cursor < work.end) out.push({ start: cursor, end: work.end });
  }
  return out;
}

export interface ManualSlotCheck {
  /** whole block lies inside working hours of that day */
  withinWorkingHours: boolean;
  /** overlaps another active appointment or blocked time -> must be rejected (HTTP 409) */
  conflict: boolean;
  blockEndAt: string;
}

/**
 * Rules for bookings entered by the salon (admin): the same busy/working-hour
 * data as online booking, but working hours are only a warning – overlaps are
 * always rejected. No minimum notice / grid alignment is enforced.
 */
export function checkManualSlot(
  data: AvailabilityData,
  startAt: string | Date,
  block: { durationMinutes: number; bufferMinutes: number } = data,
): ManualSlotCheck {
  const start = typeof startAt === "string" ? Date.parse(startAt) : startAt.getTime();
  const end = start + (block.durationMinutes + block.bufferMinutes) * MINUTE;
  const candidate = { start, end };
  const conflict = data.busy.some((b) => overlaps(candidate, { start: Date.parse(b.start), end: Date.parse(b.end) }));
  const date = localDateOf(start, data.timezone);
  const withinWorkingHours = workingIntervalsForDate(data, date).some((w) => start >= w.start && end <= w.end);
  return { withinWorkingHours, conflict, blockEndAt: new Date(end).toISOString() };
}
