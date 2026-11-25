import Link from "next/link";
import type { CalendarAppointment } from "@/lib/calendar";
import { cn } from "@/lib/utils/cn";
import { formatTime, STATUS_LABELS } from "@/lib/utils/format";

export const STATUS_STYLES: Record<CalendarAppointment["status"], { card: string; dot: string }> = {
  confirmed: { card: "border-accent/40 bg-accent-soft text-ink", dot: "bg-accent" },
  in_progress: { card: "border-[#d9a400] bg-warning-soft text-ink", dot: "bg-[#d9a400]" },
  completed: { card: "border-line bg-surface text-ink-muted", dot: "bg-ink-muted" },
  cancelled: { card: "border-dashed border-line bg-surface text-ink-muted line-through", dot: "bg-line" },
  no_show: { card: "border-danger/40 bg-danger-soft text-danger", dot: "bg-danger" },
};

export function customerName(a: CalendarAppointment) {
  return `${a.customer.firstName} ${a.customer.lastName}`.trim();
}

/**
 * Calendar card. The service part and the buffer ("Varnostni čas") are drawn
 * as two separate areas; the buffer is hatched and never shown to customers.
 */
export function AppointmentCard({
  appointment: a,
  href,
  timezone,
  servicePct,
  bufferPct,
  size,
  selected,
}: {
  appointment: CalendarAppointment;
  href: string;
  timezone: string;
  servicePct: number;
  bufferPct: number;
  /** xs: one line, sm: name + time, md: name + service + time */
  size: "xs" | "sm" | "md";
  selected?: boolean;
}) {
  const total = servicePct + bufferPct || 1;
  const style = STATUS_STYLES[a.status];
  const start = formatTime(a.startAt, timezone);
  const end = formatTime(a.serviceEndAt, timezone);
  return (
    <Link
      href={href}
      scroll={false}
      aria-label={`${start}–${end} ${customerName(a)}, ${a.service.name}, ${STATUS_LABELS[a.status]}`}
      data-testid="appointment-card"
      className={cn(
        "group flex h-full flex-col overflow-hidden rounded-lg border text-left shadow-sm transition-shadow hover:shadow-md",
        style.card,
        selected && "ring-2 ring-accent ring-offset-1",
      )}
    >
      <span
        className={cn("flex min-h-0 flex-col justify-center overflow-hidden px-2", size === "xs" ? "py-0" : "py-1")}
        style={{ flexBasis: `${(servicePct / total) * 100}%`, flexGrow: 0, flexShrink: 0 }}
      >
        {size === "xs" ? (
          <span className="truncate text-xs leading-tight">
            <span className="tabular-nums opacity-80">{start}</span> <span className="font-semibold">{customerName(a)}</span>
          </span>
        ) : (
          <>
            <span className="truncate text-[13px] font-semibold leading-tight">{customerName(a)}</span>
            {size === "md" ? <span className="truncate text-xs leading-tight">{a.service.name}</span> : null}
            <span className="truncate text-xs tabular-nums leading-tight opacity-80">{start}–{end}</span>
          </>
        )}
      </span>
      {bufferPct > 0 ? (
        <span
          className="buffer-hatch min-h-0 flex-1 border-t border-current/20"
          title={`Varnostni čas ${a.bufferMinutes} min`}
          aria-hidden
        />
      ) : null}
    </Link>
  );
}
