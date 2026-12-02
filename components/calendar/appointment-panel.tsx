import Link from "next/link";
import { Pencil, Phone, Play, UserX, X } from "lucide-react";
import { setAppointmentStatus } from "@/app/(dashboard)/calendar/actions";
import { Button } from "@/components/ui/button";
import { Badge, LinkButton } from "@/components/ui/controls";
import { localDateOf } from "@/lib/availability";
import type { CalendarAppointment, CalendarView } from "@/lib/calendar";
import { calendarHref } from "@/lib/calendar/params";
import { centsToInput } from "@/lib/validation/money";
import { formatDateTime, formatPhone, formatPrice, formatTime, STATUS_LABELS } from "@/lib/utils/format";
import { notificationState, STATE_LABELS, TEMPLATE_LABELS, type NotificationRow } from "@/lib/admin/notifications";
import { customerName } from "./appointment-card";
import { CancelForm, CompleteForm, EditAppointmentForm, type ServiceOption } from "./appointment-forms";

const SOURCE_LABELS = { online: "Spletno naročanje", manual: "Osebno", phone: "Po telefonu" } as const;

export function PanelShell({ title, closeHref, children }: { title: string; closeHref: string; children: React.ReactNode }) {
  return (
    <aside aria-label={title} className="rounded-card border border-line bg-surface p-5 lg:sticky lg:top-4" data-testid="calendar-panel">
      <div className="mb-4 flex items-start justify-between gap-3">
        <h2 className="text-lg font-semibold">{title}</h2>
        <Link href={closeHref} scroll={false} aria-label="Zapri" className="-m-2 flex size-11 items-center justify-center rounded-control text-ink-muted hover:bg-canvas hover:text-ink">
          <X className="size-5" aria-hidden />
        </Link>
      </div>
      {children}
    </aside>
  );
}

function hhmm(iso: string, tz: string) {
  return formatTime(iso, tz).replace(".", ":");
}

export function AppointmentPanel({
  appointment: a,
  timezone,
  services,
  view,
  date,
  edit,
  now,
  notifications = [],
}: {
  appointment: CalendarAppointment;
  timezone: string;
  services: ServiceOption[];
  view: CalendarView;
  date: string;
  edit: boolean;
  now: Date;
  /** owner/manager only; empty for other roles */
  notifications?: NotificationRow[];
}) {
  const closeHref = calendarHref({ view, date });
  const apptDate = localDateOf(Date.parse(a.startAt), timezone);
  const active = a.status === "confirmed" || a.status === "in_progress";
  const started = Date.parse(a.startAt) <= now.getTime();

  if (edit && a.status === "confirmed") {
    const withBooked = services.some((s) => s.id === a.service.id)
      ? services
      : [{ id: a.service.id, name: a.service.name, durationMinutes: a.durationMinutes, bufferMinutes: a.bufferMinutes, priceCents: a.priceCents }, ...services];
    return (
      <PanelShell title="Uredi ali premakni termin" closeHref={calendarHref({ view, date, apptId: a.id })}>
        <p className="mb-4 text-sm text-ink-muted">{customerName(a)}</p>
        <EditAppointmentForm
          id={a.id}
          services={withBooked}
          serviceId={a.service.id}
          date={apptDate}
          time={hhmm(a.startAt, timezone)}
          note={a.note ?? ""}
          view={view}
        />
      </PanelShell>
    );
  }

  return (
    <PanelShell title={customerName(a)} closeHref={closeHref}>
      <dl className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone={a.status === "confirmed" ? "accent" : a.status === "in_progress" ? "warning" : a.status === "completed" ? "neutral" : "danger"}>
            {STATUS_LABELS[a.status]}
          </Badge>
          <span className="text-sm text-ink-muted">{SOURCE_LABELS[a.source]}</span>
        </div>
        <div>
          <dt className="text-sm text-ink-muted">Storitev</dt>
          <dd className="font-medium">{a.service.name} · {formatPrice(a.priceCents)}</dd>
        </div>
        <div>
          <dt className="text-sm text-ink-muted">Čas</dt>
          <dd className="font-medium tabular-nums">
            {formatTime(a.startAt, timezone)}–{formatTime(a.serviceEndAt, timezone)} ({a.durationMinutes} min)
          </dd>
          {a.bufferMinutes > 0 ? (
            <dd className="mt-1 flex items-center gap-2 text-sm text-ink-muted">
              <span className="buffer-hatch inline-block h-3 w-6 rounded-sm border border-line" aria-hidden />
              Varnostni čas {a.bufferMinutes} min (do {formatTime(a.blockEndAt, timezone)}) – stranka ga ne vidi
            </dd>
          ) : null}
        </div>
        {a.customer.phone ? (
          <div>
            <dt className="text-sm text-ink-muted">Telefon</dt>
            <dd><a href={`tel:${a.customer.phone}`} className="inline-flex items-center gap-1.5 font-medium text-accent"><Phone className="size-4" aria-hidden />{formatPhone(a.customer.phone)}</a></dd>
          </div>
        ) : null}
        {a.note ? (
          <div>
            <dt className="text-sm text-ink-muted">Opomba</dt>
            <dd className="whitespace-pre-wrap">{a.note}</dd>
          </div>
        ) : null}
      </dl>
      <Link href={`/customers/${a.customer.id}`} className="mt-3 inline-block text-sm font-medium text-accent">Odpri profil stranke →</Link>

      {notifications.length ? (
        <div className="mt-4 border-t border-line pt-4" data-testid="appointment-notifications">
          <h3 className="mb-2 text-sm font-medium text-ink-muted">Obvestila stranki</h3>
          <ul className="space-y-1.5 text-sm">
            {notifications.map((n, i) => {
              const state = notificationState(n);
              return (
                <li key={i} className="flex items-center justify-between gap-3">
                  <span>{TEMPLATE_LABELS[n.template_key] ?? n.template_key} · {n.channel === "email" ? "e-pošta" : "SMS"}</span>
                  <Badge tone={state === "delivered" || state === "sent" ? "accent" : state === "failed" ? "danger" : "neutral"}>
                    {STATE_LABELS[state]}{state === "queued" && Date.parse(n.scheduled_at) > now.getTime() + 60_000 ? ` (${formatDateTime(n.scheduled_at, timezone)})` : ""}
                  </Badge>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}

      {active ? (
        <div className="mt-5 space-y-3 border-t border-line pt-5">
          {a.status === "confirmed" ? (
            <div className="grid grid-cols-2 gap-2">
              <form action={setAppointmentStatus.bind(null, a.id, "in_progress")}>
                <Button type="submit" variant="secondary" block><Play aria-hidden /> Začni</Button>
              </form>
              <LinkButton href={calendarHref({ view, date, apptId: a.id, edit: true })} scroll={false} variant="secondary" block className="whitespace-nowrap px-3 text-[15px]">
                <Pencil aria-hidden /> Uredi / premakni
              </LinkButton>
            </div>
          ) : null}

          <details className="rounded-control border border-line" open={a.status === "in_progress"}>
            <summary className="flex h-12 cursor-pointer items-center px-4 font-medium">Zaključi obisk</summary>
            <div className="border-t border-line p-4">
              <CompleteForm
                id={a.id}
                date={apptDate}
                startTime={hhmm(a.startAt, timezone)}
                endTime={hhmm(a.serviceEndAt, timezone)}
                price={centsToInput(a.priceCents)}
              />
            </div>
          </details>

          {a.status === "confirmed" && started ? (
            <form action={setAppointmentStatus.bind(null, a.id, "no_show")}>
              <Button type="submit" variant="ghost" block><UserX aria-hidden /> Stranka ni prišla</Button>
            </form>
          ) : null}
          {a.status === "in_progress" ? (
            <form action={setAppointmentStatus.bind(null, a.id, "confirmed")}>
              <Button type="submit" variant="ghost" block>Nazaj na »Potrjen«</Button>
            </form>
          ) : null}
          <CancelForm id={a.id} hasContact={Boolean(a.customer.phone)} />
        </div>
      ) : (
        <p className="mt-5 border-t border-line pt-5 text-sm text-ink-muted">
          {a.status === "completed" ? "Obisk je zaključen. Podatki so shranjeni v zgodovini stranke." : "Termin ni več aktiven, njegov čas je prost."}
        </p>
      )}
    </PanelShell>
  );
}
