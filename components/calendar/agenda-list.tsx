import Link from "next/link";
import { Lock, Plus } from "lucide-react";
import { freeIntervalsForDate, localDateOf } from "@/lib/availability";
import { ACTIVE_STATUSES, daySummary, toAvailabilityData, type CalendarData, type CalendarView } from "@/lib/calendar";
import { calendarHref, nextSlot } from "@/lib/calendar/params";
import { cn } from "@/lib/utils/cn";
import { formatDuration, formatTime, STATUS_LABELS } from "@/lib/utils/format";
import { customerName, STATUS_STYLES } from "./appointment-card";

function dayTitle(date: string) {
  const [y, m, d] = date.split("-").map(Number);
  return new Intl.DateTimeFormat("sl-SI", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" })
    .format(new Date(Date.UTC(y, m - 1, d)));
}

/** Week as a list per day – used on phones where a 7-column grid is unreadable. */
export function AgendaList({ cal, days, view, date, now }: { cal: CalendarData; days: string[]; view: CalendarView; date: string; now: Date }) {
  const today = localDateOf(now.getTime(), cal.timezone);
  const data = toAvailabilityData(cal, { durationMinutes: 0, bufferMinutes: 0 });
  const earliest = nextSlot(now, cal.settings.slotIntervalMinutes).getTime();
  return (
    <div className="space-y-4">
      {days.map((d) => {
        const s = daySummary(cal, d);
        // first free moment that is not in the past
        const free = freeIntervalsForDate(data, d)
          .map((i) => ({ start: Math.max(i.start, earliest), end: i.end }))
          .find((i) => i.end - i.start >= cal.settings.slotIntervalMinutes * 60_000);
        const freeLeft = freeIntervalsForDate(data, d).reduce((sum, i) => sum + Math.max(0, i.end - Math.max(i.start, now.getTime())), 0) / 60_000;
        const rows = [
          ...s.appointments.map((a) => ({ kind: "appt" as const, at: a.startAt, a })),
          ...s.blocked.map((b) => ({ kind: "block" as const, at: b.startAt, b })),
        ].sort((x, y) => x.at.localeCompare(y.at));
        return (
          <section key={d} aria-label={dayTitle(d)} className="rounded-[var(--radius-card)] border border-line bg-surface">
            <header className="flex items-center justify-between gap-3 border-b border-line px-4 py-3">
              <Link href={calendarHref({ view: "day", date: d })} className="font-semibold first-letter:uppercase">{dayTitle(d)}</Link>
              <span className="whitespace-nowrap text-sm text-ink-muted">
                {d < today ? "" : s.isClosed ? (s.closedReason ?? "Zaprto") : freeLeft >= 1 ? `prosto ${formatDuration(freeLeft)}` : "ni prostega časa"}
              </span>
            </header>
            <ul className="divide-y divide-line">
              {rows.map((r) =>
                r.kind === "appt" ? (
                  <li key={r.a.id}>
                    <Link href={calendarHref({ view, date, apptId: r.a.id })} scroll={false} className="flex min-h-14 items-center gap-3 px-4 py-2 hover:bg-canvas">
                      <span className={cn("size-2.5 shrink-0 rounded-full", STATUS_STYLES[r.a.status].dot)} aria-hidden />
                      <span className="w-[6.5rem] shrink-0 whitespace-nowrap text-sm tabular-nums">
                        {formatTime(r.a.startAt, cal.timezone)}–{formatTime(r.a.serviceEndAt, cal.timezone)}
                        {r.a.bufferMinutes > 0 && ACTIVE_STATUSES.includes(r.a.status) ? (
                          <span className="block text-xs text-ink-muted">+{r.a.bufferMinutes} min var. čas</span>
                        ) : null}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className={cn("block truncate font-medium", r.a.status === "cancelled" && "line-through text-ink-muted")}>{customerName(r.a)}</span>
                        <span className="block truncate text-sm text-ink-muted">{r.a.service.name} · {STATUS_LABELS[r.a.status]}</span>
                      </span>
                    </Link>
                  </li>
                ) : (
                  <li key={r.b.id} className="flex min-h-12 items-center gap-3 px-4 py-2 text-ink-muted">
                    <Lock className="size-4 shrink-0" aria-hidden />
                    <span className="w-[6.5rem] shrink-0 whitespace-nowrap text-sm tabular-nums">{formatTime(r.b.startAt, cal.timezone)}–{formatTime(r.b.endAt, cal.timezone)}</span>
                    <span className="truncate">{r.b.reason ?? "Blokirano"}</span>
                  </li>
                ),
              )}
              {rows.length === 0 ? <li className="px-4 py-3 text-sm text-ink-muted">Ni rezervacij.</li> : null}
            </ul>
            {free ? (
              <Link
                href={calendarHref({ view, date, newAt: new Date(free.start).toISOString() })}
                scroll={false}
                className="flex h-12 items-center gap-2 border-t border-line px-4 text-sm font-medium text-accent hover:bg-accent-soft/50"
              >
                <Plus className="size-4" aria-hidden /> Nova rezervacija ob {formatTime(new Date(free.start).toISOString(), cal.timezone)}
              </Link>
            ) : null}
          </section>
        );
      })}
    </div>
  );
}
