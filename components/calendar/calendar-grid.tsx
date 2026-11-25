import Link from "next/link";
import { Plus } from "lucide-react";
import { localDateOf } from "@/lib/availability";
import {
  dayCells,
  daySummary,
  layoutDay,
  localMinutes,
  type CalendarData,
  type CalendarView,
  type GridBounds,
} from "@/lib/calendar";
import { calendarHref } from "@/lib/calendar/params";
import { cn } from "@/lib/utils/cn";
import { AppointmentCard } from "./appointment-card";

const HOUR_PX = 88;

function dayLabel(date: string) {
  const [y, m, d] = date.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return {
    weekday: new Intl.DateTimeFormat("sl-SI", { weekday: "short", timeZone: "UTC" }).format(dt),
    day: new Intl.DateTimeFormat("sl-SI", { day: "numeric", month: "numeric", timeZone: "UTC" }).format(dt),
  };
}

function cardSize(servicePx: number, view: CalendarView): "xs" | "sm" | "md" {
  if (servicePx < 36) return "xs";
  if (servicePx < 60 || view === "week") return "sm";
  return "md";
}

export function CalendarGrid({
  cal,
  days,
  bounds,
  view,
  selectedId,
  now,
}: {
  cal: CalendarData;
  days: string[];
  bounds: GridBounds;
  view: CalendarView;
  selectedId?: string;
  now: Date;
}) {
  const hours = (bounds.endMinute - bounds.startMinute) / 60;
  const height = hours * HOUR_PX;
  const today = localDateOf(now.getTime(), cal.timezone);
  const date = days[0];

  return (
    <div className="overflow-x-auto rounded-[var(--radius-card)] border border-line bg-surface">
      <div
        className="grid min-w-full"
        style={{ gridTemplateColumns: `3.5rem repeat(${days.length}, minmax(${view === "week" ? "7.5rem" : "12rem"}, 1fr))` }}
      >
        {/* header */}
        <div className="sticky top-0 z-20 border-b border-line bg-surface" />
        {days.map((d) => {
          const l = dayLabel(d);
          const s = daySummary(cal, d);
          return (
            <Link
              key={d}
              href={calendarHref({ view: "day", date: d })}
              scroll={false}
              className={cn(
                "sticky top-0 z-20 flex flex-col items-center justify-center gap-0.5 border-b border-l border-line bg-surface px-1 py-2 text-center hover:bg-canvas",
                d === today && "text-accent",
              )}
            >
              <span className="text-xs uppercase tracking-wide text-ink-muted">{l.weekday}</span>
              <span className={cn("text-base font-semibold tabular-nums", d === today && "rounded-full bg-accent px-2 text-white")}>{l.day}</span>
              {s.isClosed ? <span className="text-[11px] text-ink-muted">{s.closedReason ?? "Zaprto"}</span> : null}
            </Link>
          );
        })}

        {/* time gutter */}
        <div className="relative" style={{ height }}>
          {Array.from({ length: hours }, (_, i) => (
            <span key={i} className={cn("absolute right-2 text-xs tabular-nums text-ink-muted", i === 0 ? "translate-y-1" : "-translate-y-1/2")} style={{ top: i * HOUR_PX }}>
              {`${String(bounds.startMinute / 60 + i).padStart(2, "0")}:00`}
            </span>
          ))}
        </div>

        {days.map((d) => {
          const { appointments, blocks } = layoutDay(cal, d, bounds);
          const cells = dayCells(cal, d, bounds);
          const summary = daySummary(cal, d);
          const nowMin = d === today ? localMinutes(now.getTime(), d, cal.timezone) : null;
          return (
            <div
              key={d}
              data-testid={`day-column-${d}`}
              className="relative border-l border-line"
              style={{
                height,
                backgroundImage: `repeating-linear-gradient(to bottom, var(--color-line) 0 1px, transparent 1px ${HOUR_PX}px)`,
              }}
            >
              {cells.map((c) => (
                <Link
                  key={c.startAt}
                  href={calendarHref({ view, date, newAt: c.startAt })}
                  scroll={false}
                  aria-label={`Nova rezervacija ${d} ob ${c.localTime}${c.state === "outside" ? " (izven delovnega časa)" : ""}`}
                  data-slot={c.state}
                  className={cn(
                    "group absolute inset-x-0 flex items-center justify-center",
                    c.state === "outside" ? "bg-[#f1efea]/80 hover:bg-[#e8e5de]" : "hover:bg-accent-soft/70",
                  )}
                  style={{ top: `${c.top}%`, height: `${c.height}%` }}
                >
                  <span className="hidden items-center gap-1 text-xs font-medium text-accent group-hover:flex group-focus-visible:flex">
                    <Plus className="size-3.5" aria-hidden /> {c.localTime}
                  </span>
                </Link>
              ))}

              {summary.isClosed && summary.closedReason ? (
                <div className="pointer-events-none absolute inset-x-2 top-2 rounded-md bg-surface/90 px-2 py-1 text-center text-xs text-ink-muted">
                  {summary.closedReason}
                </div>
              ) : null}

              {blocks.map((b) => (
                <div
                  key={b.block.id}
                  className="blocked-hatch pointer-events-none absolute inset-x-0 z-[5] overflow-hidden border-y border-line px-2 py-1 text-xs text-ink-muted"
                  style={{ top: `${b.top}%`, height: `${b.height}%` }}
                  title={b.block.reason ?? "Blokirano"}
                >
                  <span className="font-medium">{b.block.reason ?? "Blokirano"}</span>
                </div>
              ))}

              {appointments.map((p) => (
                <div
                  key={p.appointment.id}
                  className="absolute z-10 p-0.5"
                  style={{
                    top: `${p.top}%`,
                    height: `${p.serviceHeight + p.bufferHeight}%`,
                    left: `${(p.lane / p.lanes) * 100}%`,
                    width: `${100 / p.lanes}%`,
                  }}
                >
                  <AppointmentCard
                    appointment={p.appointment}
                    href={calendarHref({ view, date, apptId: p.appointment.id })}
                    timezone={cal.timezone}
                    servicePct={p.serviceHeight}
                    bufferPct={p.bufferHeight}
                    size={cardSize((p.serviceHeight / 100) * height, view)}
                    selected={p.appointment.id === selectedId}
                  />
                </div>
              ))}

              {nowMin !== null && nowMin >= bounds.startMinute && nowMin <= bounds.endMinute ? (
                <div
                  className="pointer-events-none absolute inset-x-0 z-20 h-0.5 bg-danger"
                  style={{ top: `${((nowMin - bounds.startMinute) / (bounds.endMinute - bounds.startMinute)) * 100}%` }}
                  aria-hidden
                />
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}
