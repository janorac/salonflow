import { addDays } from "@/lib/availability";

export interface ExceptionRow {
  exception_date: string;
  is_closed: boolean;
  start_time: string | null;
  end_time: string | null;
  reason: string | null;
}

export interface ExceptionRange {
  from: string;
  to: string;
  isClosed: boolean;
  start: string | null;
  end: string | null;
  reason: string | null;
}

/** Groups consecutive dates with identical settings into ranges (e.g. a vacation week). */
export function groupExceptions(rows: ExceptionRow[]): ExceptionRange[] {
  const sorted = [...rows].sort((a, b) => a.exception_date.localeCompare(b.exception_date));
  const out: ExceptionRange[] = [];
  for (const r of sorted) {
    const start = r.start_time?.slice(0, 5) ?? null;
    const end = r.end_time?.slice(0, 5) ?? null;
    const last = out.at(-1);
    if (
      last &&
      addDays(last.to, 1) === r.exception_date &&
      last.isClosed === r.is_closed && last.start === start && last.end === end && last.reason === r.reason
    ) {
      last.to = r.exception_date;
    } else {
      out.push({ from: r.exception_date, to: r.exception_date, isClosed: r.is_closed, start, end, reason: r.reason });
    }
  }
  return out;
}
