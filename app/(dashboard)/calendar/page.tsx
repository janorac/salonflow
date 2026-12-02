import type { Metadata } from "next";
import Link from "next/link";
import { ChevronLeft, ChevronRight, Plus } from "lucide-react";
import { AgendaList } from "@/components/calendar/agenda-list";
import { AppointmentPanel, PanelShell } from "@/components/calendar/appointment-panel";
import { NewAppointmentForm, type ServiceOption } from "@/components/calendar/appointment-forms";
import { CalendarGrid } from "@/components/calendar/calendar-grid";
import { CalendarLive } from "@/components/calendar/calendar-live";
import { LinkButton } from "@/components/ui/controls";
import { listServices } from "@/lib/admin/services";
import { listAppointmentNotifications } from "@/lib/admin/notifications";
import { canManage, requireSalon } from "@/lib/auth/session";
import { localDateOf } from "@/lib/availability";
import { gridBounds, shiftDate, viewRange } from "@/lib/calendar";
import { loadCalendar } from "@/lib/calendar/load";
import { calendarHref, parseCalendarParams } from "@/lib/calendar/params";
import { createClient } from "@/lib/supabase/server";
import { cn } from "@/lib/utils/cn";
import { formatTime } from "@/lib/utils/format";

export const metadata: Metadata = { title: "Koledar" };

function rangeTitle(days: string[]) {
  const fmt = (d: string, opts: Intl.DateTimeFormatOptions) => {
    const [y, m, dd] = d.split("-").map(Number);
    return new Intl.DateTimeFormat("sl-SI", { ...opts, timeZone: "UTC" }).format(new Date(Date.UTC(y, m - 1, dd)));
  };
  if (days.length === 1) return fmt(days[0], { weekday: "long", day: "numeric", month: "long", year: "numeric" });
  return `${fmt(days[0], { day: "numeric", month: "numeric" })} – ${fmt(days[6], { day: "numeric", month: "numeric", year: "numeric" })}`;
}

export default async function CalendarPage({ searchParams }: PageProps<"/calendar">) {
  const salon = await requireSalon();
  const supabase = await createClient();
  const now = new Date();
  const p = parseCalendarParams(await searchParams, { now, timezone: salon.timezone });
  const { days, from, to } = viewRange(p.view, p.date, salon.timezone);

  const [cal, serviceRows] = await Promise.all([
    loadCalendar(supabase, salon.salonId, from, to),
    listServices({ supabase, salonId: salon.salonId, userId: salon.userId, timezone: salon.timezone, role: salon.role }, { activeOnly: true }),
  ]);
  const services: ServiceOption[] = (serviceRows.ok ? serviceRows.data : []).map((s) => ({
    id: s.id, name: s.name, durationMinutes: s.durationMinutes, bufferMinutes: s.bufferMinutes, priceCents: s.priceCents,
  }));

  let initialCustomer: { id: string; name: string; phone: string | null } | null = null;
  if (p.newAt && p.customerId) {
    const { data: c } = await supabase.from("customers").select("id, first_name, last_name, phone")
      .eq("id", p.customerId).eq("salon_id", salon.salonId).maybeSingle();
    if (c) initialCustomer = { id: c.id, name: `${c.first_name} ${c.last_name}`.trim(), phone: c.phone };
  }

  const bounds = gridBounds(cal, days);
  const selected = p.apptId ? cal.appointments.find((a) => a.id === p.apptId) : undefined;
  const notifications = selected && canManage(salon.role) ? await listAppointmentNotifications(supabase, selected.id) : [];
  const today = localDateOf(now.getTime(), salon.timezone);
  const panelOpen = Boolean(p.newAt || p.apptId);

  const panel = p.newAt ? (
    <PanelShell title="Nova rezervacija" closeHref={calendarHref({ view: p.view, date: p.date })}>
      <NewAppointmentForm
        key={p.newAt}
        services={services}
        date={localDateOf(Date.parse(p.newAt), salon.timezone)}
        time={formatTime(p.newAt, salon.timezone)}
        view={p.view}
        initialCustomer={initialCustomer}
      />
    </PanelShell>
  ) : p.apptId ? (
    selected ? (
      <AppointmentPanel
        key={`${selected.id}-${p.edit ? "edit" : "view"}`}
        appointment={selected}
        timezone={salon.timezone}
        services={services}
        view={p.view}
        date={p.date}
        edit={Boolean(p.edit)}
        now={now}
        notifications={notifications}
      />
    ) : (
      <PanelShell title="Termin ni najden" closeHref={calendarHref({ view: p.view, date: p.date })}>
        <p className="text-ink-muted">Termin ni v izbranem obdobju ali ne obstaja.</p>
      </PanelShell>
    )
  ) : null;

  return (
    <div className="space-y-4">
      {/* Phone: title + "Nova" on the first row, navigation and view switch on the second. */}
      <header className="flex flex-wrap items-center gap-x-2 gap-y-3">
          <h1 className="order-1 mr-2 text-page-title">Koledar</h1>
          <div className="order-3 flex items-center rounded-control border border-line bg-surface sm:order-2">
            <Link href={calendarHref({ view: p.view, date: shiftDate(p.view, p.date, -1) })} scroll={false}
              aria-label={p.view === "day" ? "Prejšnji dan" : "Prejšnji teden"} className="flex size-12 items-center justify-center rounded-l-control hover:bg-canvas">
              <ChevronLeft className="size-5" aria-hidden />
            </Link>
            <Link href={calendarHref({ view: p.view, date: today })} scroll={false} className="flex h-12 items-center border-x border-line px-4 text-sm font-medium hover:bg-canvas">
              Danes
            </Link>
            <Link href={calendarHref({ view: p.view, date: shiftDate(p.view, p.date, 1) })} scroll={false}
              aria-label={p.view === "day" ? "Naslednji dan" : "Naslednji teden"} className="flex size-12 items-center justify-center rounded-r-control hover:bg-canvas">
              <ChevronRight className="size-5" aria-hidden />
            </Link>
          </div>
          <div className="order-3 flex rounded-control border border-line bg-surface p-1 sm:order-2" role="group" aria-label="Pogled">
            {(["day", "week"] as const).map((v) => (
              <Link key={v} href={calendarHref({ view: v, date: p.date })} scroll={false} aria-current={p.view === v ? "page" : undefined}
                className={cn("flex h-10 items-center rounded-lg px-4 text-sm font-medium", p.view === v ? "bg-accent-soft text-accent" : "text-ink-muted hover:text-ink")}>
                {v === "day" ? "Dan" : "Teden"}
              </Link>
            ))}
          </div>
          <LinkButton href={`${calendarHref({ view: p.view, date: p.date })}&new=now`} scroll={false} size="lg" className="order-2 ml-auto whitespace-nowrap sm:order-3">
            <Plus aria-hidden /> Nova<span className="hidden sm:inline"> rezervacija</span>
          </LinkButton>
      </header>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <p className="text-ink-muted first-letter:uppercase">{rangeTitle(days)}</p>
        <CalendarLive salonId={salon.salonId} />
      </div>

      <div className={cn("grid gap-4", panelOpen && "lg:grid-cols-[minmax(0,1fr)_24rem]")}>
        {panel ? <div className="lg:order-2">{panel}</div> : null}
        <div className="min-w-0 lg:order-1">
          {p.view === "week" ? (
            <>
              <div className="hidden md:block">
                <CalendarGrid cal={cal} days={days} bounds={bounds} view={p.view} selectedId={p.apptId} now={now} />
              </div>
              <div className="md:hidden">
                <AgendaList cal={cal} days={days} view={p.view} date={p.date} now={now} />
              </div>
            </>
          ) : (
            <CalendarGrid cal={cal} days={days} bounds={bounds} view={p.view} selectedId={p.apptId} now={now} />
          )}
          <Legend />
        </div>
      </div>
    </div>
  );
}

function Legend() {
  return (
    <ul className="mt-3 flex flex-wrap gap-x-5 gap-y-2 text-sm text-ink-muted" aria-label="Legenda">
      <li className="flex items-center gap-2"><span className="inline-block h-3 w-5 rounded-sm border border-accent/40 bg-accent-soft" aria-hidden />Storitev</li>
      <li className="flex items-center gap-2"><span className="buffer-hatch inline-block h-3 w-5 rounded-sm border border-line text-accent" aria-hidden />Varnostni čas</li>
      <li className="flex items-center gap-2"><span className="blocked-hatch inline-block h-3 w-5 rounded-sm border border-line" aria-hidden />Blokirano / odsotnost</li>
      <li className="flex items-center gap-2"><span className="inline-block h-3 w-5 rounded-sm bg-outside" aria-hidden />Izven delovnega časa</li>
    </ul>
  );
}
