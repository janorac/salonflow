import type { Metadata } from "next";
import Link from "next/link";
import { CalendarCheck, CalendarDays, CalendarPlus, Clock, Euro, Hourglass, Lock, UserPlus, XCircle } from "lucide-react";
import { Card, CardTitle } from "@/components/ui/card";
import { Badge, LinkButton } from "@/components/ui/controls";
import { requireSalon } from "@/lib/auth/session";
import { freeIntervalsForDate, localDateOf } from "@/lib/availability";
import { toAvailabilityData, viewRange } from "@/lib/calendar";
import { loadCalendar } from "@/lib/calendar/load";
import { calendarHref } from "@/lib/calendar/params";
import { createClient } from "@/lib/supabase/server";
import { formatDuration, formatLongDate, formatPrice, formatTime, STATUS_LABELS } from "@/lib/utils/format";

export const metadata: Metadata = { title: "Pregled" };

export default async function DashboardPage() {
  const salon = await requireSalon();
  const supabase = await createClient();
  const now = new Date();
  const today = localDateOf(now.getTime(), salon.timezone);
  const { from, to } = viewRange("day", today, salon.timezone);
  const cal = await loadCalendar(supabase, salon.salonId, from, to);

  const appointments = cal.appointments.filter((a) => localDateOf(Date.parse(a.startAt), salon.timezone) === today);
  const active = appointments.filter((a) => a.status !== "cancelled");
  const cancelled = appointments.length - active.length;
  const next = active.find((a) => a.status === "confirmed" && Date.parse(a.startAt) > now.getTime());
  const revenue = appointments.filter((a) => a.status === "completed").reduce((s, a) => s + a.priceCents, 0);
  // remaining free working time today (same availability rules as booking)
  const freeLeft = freeIntervalsForDate(toAvailabilityData(cal, { durationMinutes: 0, bufferMinutes: 0 }), today)
    .reduce((s, i) => s + Math.max(0, i.end - Math.max(i.start, now.getTime())), 0) / 60_000;

  const stats = [
    { label: "Današnji obiski", value: String(active.length), icon: CalendarCheck },
    { label: "Naslednja stranka", value: next ? formatTime(next.startAt, salon.timezone) : "—", icon: Clock },
    { label: "Še prosto danes", value: freeLeft >= 1 ? formatDuration(freeLeft) : "—", icon: Hourglass },
    { label: "Odpovedi danes", value: String(cancelled), icon: XCircle },
    { label: "Prihodek danes", value: formatPrice(revenue), icon: Euro },
  ];

  return (
    <div className="space-y-8">
      <header>
        <p className="text-ink-muted first-letter:uppercase">{formatLongDate(now, salon.timezone)}</p>
        <h1 className="text-3xl font-semibold tracking-tight">Dober dan</h1>
      </header>

      <section aria-label="Hitre akcije" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <LinkButton href={`${calendarHref({ view: "day", date: today })}&new=now`} size="lg"><CalendarPlus aria-hidden /> Nova rezervacija</LinkButton>
        <LinkButton href="/customers/new" size="lg" variant="secondary"><UserPlus aria-hidden /> Nova stranka</LinkButton>
        <LinkButton href="/settings/absences#blokada" size="lg" variant="secondary"><Lock aria-hidden /> Blokiraj termin</LinkButton>
        <LinkButton href="/calendar" size="lg" variant="secondary"><CalendarDays aria-hidden /> Prikaži koledar</LinkButton>
      </section>

      <section aria-label="Povzetek dneva" className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        {stats.map(({ label, value, icon: Icon }) => (
          <Card key={label} className="p-4 sm:p-5">
            <Icon className="mb-3 size-5 text-accent" aria-hidden />
            <p className="text-2xl font-semibold tabular-nums">{value}</p>
            <p className="text-sm text-ink-muted">{label}</p>
          </Card>
        ))}
      </section>

      <Card>
        <CardTitle className="mb-4">Današnji termini</CardTitle>
        {appointments.length === 0 ? (
          <p className="py-6 text-center text-ink-muted">Danes ni rezervacij.</p>
        ) : (
          <ul className="divide-y divide-line">
            {appointments.map((a) => (
              <li key={a.id}>
                <Link href={calendarHref({ view: "day", date: today, apptId: a.id })} className="flex items-center gap-4 py-3 hover:bg-canvas">
                  <span className="w-24 shrink-0 font-semibold tabular-nums">
                    {formatTime(a.startAt, salon.timezone)}
                    <span className="block text-sm font-normal text-ink-muted">do {formatTime(a.serviceEndAt, salon.timezone)}</span>
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className={`block truncate font-medium ${a.status === "cancelled" ? "line-through text-ink-muted" : ""}`}>
                      {`${a.customer.firstName} ${a.customer.lastName}`.trim()}
                    </span>
                    <span className="block truncate text-sm text-ink-muted">{a.service.name}</span>
                  </span>
                  <Badge tone={a.status === "confirmed" ? "accent" : a.status === "in_progress" ? "warning" : a.status === "completed" ? "neutral" : "danger"}>
                    {STATUS_LABELS[a.status]}
                  </Badge>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
