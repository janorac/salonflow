/** Weekly schedule model shared by the editor (client) and the server action. */

export interface TimeRange {
  start: string; // "HH:MM"
  end: string;
}

export interface DaySchedule {
  weekday: number; // ISO 1 = ponedeljek
  open: boolean;
  intervals: TimeRange[];
}

export const WEEKDAY_NAMES = ["Ponedeljek", "Torek", "Sreda", "Četrtek", "Petek", "Sobota", "Nedelja"] as const;

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

function toMinutes(t: string): number {
  const [h, m] = t.split(":").map(Number);
  return h * 60 + m;
}

/** DB rows -> 7-day model (closed days keep a sensible default interval for convenience). */
export function weekFromRows(rows: { weekday: number; start: string; end: string }[]): DaySchedule[] {
  return Array.from({ length: 7 }, (_, i) => {
    const weekday = i + 1;
    const intervals = rows
      .filter((r) => r.weekday === weekday)
      .map((r) => ({ start: r.start.slice(0, 5), end: r.end.slice(0, 5) }))
      .sort((a, b) => toMinutes(a.start) - toMinutes(b.start));
    return { weekday, open: intervals.length > 0, intervals: intervals.length ? intervals : [{ start: "08:00", end: "16:00" }] };
  });
}

/** Returns an error message per weekday (Slovenian), empty object when valid. */
export function validateWeek(week: DaySchedule[]): Record<number, string> {
  const errors: Record<number, string> = {};
  for (const day of week) {
    if (!day.open) continue;
    if (day.intervals.length === 0) {
      errors[day.weekday] = "Dodajte vsaj en interval ali označite dan kot zaprt.";
      continue;
    }
    if (day.intervals.length > 6) {
      errors[day.weekday] = "Največ 6 intervalov na dan.";
      continue;
    }
    const sorted = [...day.intervals].sort((a, b) => a.start.localeCompare(b.start));
    for (const [i, r] of sorted.entries()) {
      if (!TIME_RE.test(r.start) || !TIME_RE.test(r.end)) {
        errors[day.weekday] = "Vpišite čas v obliki UU:MM.";
        break;
      }
      if (toMinutes(r.end) <= toMinutes(r.start)) {
        errors[day.weekday] = `Konec (${r.end}) mora biti za začetkom (${r.start}).`;
        break;
      }
      const prev = sorted[i - 1];
      if (prev && toMinutes(r.start) < toMinutes(prev.end)) {
        errors[day.weekday] = "Intervali se prekrivajo.";
        break;
      }
    }
  }
  return errors;
}

/** 7-day model -> flat list for admin_save_working_hours. */
export function weekToIntervals(week: DaySchedule[]): { weekday: number; start: string; end: string }[] {
  return week.flatMap((d) => (d.open ? d.intervals.map((r) => ({ weekday: d.weekday, start: r.start, end: r.end })) : []));
}

export function copyDay(week: DaySchedule[], fromWeekday: number, toWeekdays: number[]): DaySchedule[] {
  const source = week.find((d) => d.weekday === fromWeekday);
  if (!source) return week;
  return week.map((d) =>
    toWeekdays.includes(d.weekday) && d.weekday !== fromWeekday
      ? { ...d, open: source.open, intervals: source.intervals.map((r) => ({ ...r })) }
      : d,
  );
}
