import type { Metadata } from "next";
import Link from "next/link";
import { BarChart3, CalendarCheck, CalendarDays, CalendarPlus, Clock, Euro, Hourglass, Lock, Package, UserPlus, XCircle } from "lucide-react";
import { Card, CardTitle } from "@/components/ui/card";
import { Badge, LinkButton } from "@/components/ui/controls";
import { SetupChecklist } from "@/components/dashboard/setup-checklist";
import { getDashboard, getSetupProgress } from "@/lib/admin/dashboard";
import { getAdminContext } from "@/lib/admin/session";
import { calendarHref } from "@/lib/calendar/params";
import { formatDuration, formatLongDate, formatPrice, formatTime, STATUS_LABELS } from "@/lib/utils/format";

export const metadata: Metadata = { title: "Pregled" };

export default async function DashboardPage() {
  const ctx = await getAdminContext();
  const now = new Date();
  const [result, setup] = await Promise.all([getDashboard(ctx, now), getSetupProgress(ctx)]);
  if (!result.ok) throw new Error(result.error.message);
  const { date: today, appointments, visitCount, cancelledCount, nextAppointment: next, freeMinutesLeft: freeLeft, revenueCents: revenue } = result.data;
  const salon = { timezone: ctx.timezone };

  const stats = [
    { label: "Današnji obiski", value: String(visitCount), icon: CalendarCheck },
    { label: "Naslednja stranka", value: next ? formatTime(next.startAt, salon.timezone) : "—", icon: Clock },
    { label: "Še prosto danes", value: freeLeft >= 1 ? formatDuration(freeLeft) : "—", icon: Hourglass },
    { label: "Odpovedi danes", value: String(cancelledCount), icon: XCircle },
    { label: "Prihodek danes", value: formatPrice(revenue), icon: Euro },
  ];

  return (
    <div className="space-y-8">
      <header>
        <p className="text-ink-muted first-letter:uppercase">{formatLongDate(now, salon.timezone)}</p>
        <h1 className="text-page-title">Dober dan</h1>
      </header>

      <section aria-label="Hitre akcije" className="grid grid-cols-2 gap-3 lg:grid-cols-4 [&>a]:h-auto [&>a]:min-h-14 [&>a]:px-3 [&>a]:py-2 [&>a]:text-[15px] [&>a]:leading-tight sm:[&>a]:text-lg">
        <LinkButton href={`${calendarHref({ view: "day", date: today })}&new=now`} size="lg"><CalendarPlus aria-hidden /> Nova rezervacija</LinkButton>
        <LinkButton href="/customers/new" size="lg" variant="secondary"><UserPlus aria-hidden /> Nova stranka</LinkButton>
        <LinkButton href="/settings/absences#blokada" size="lg" variant="secondary"><Lock aria-hidden /> Blokiraj termin</LinkButton>
        <LinkButton href="/calendar" size="lg" variant="secondary"><CalendarDays aria-hidden /> Prikaži koledar</LinkButton>
      </section>

      <SetupChecklist progress={setup} newBookingHref={`${calendarHref({ view: "day", date: today })}&new=now`} />

      <section aria-label="Povzetek dneva" className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        {stats.map(({ label, value, icon: Icon }) => (
          <Card key={label} className="p-4 sm:p-5">
            <Icon className="mb-3 size-7 text-accent" strokeWidth={1.75} aria-hidden />
            <p className="text-[28px] font-bold leading-tight tabular-nums">{value}</p>
            <p className="text-sm text-ink-muted">{label}</p>
          </Card>
        ))}
      </section>

      <Card>
        <CardTitle className="mb-4">Današnji termini</CardTitle>
        {appointments.length === 0 ? (
          <div className="flex flex-col items-center gap-3 py-8 text-ink-muted">
            <CalendarDays className="size-10 text-ink-muted/70" strokeWidth={1.5} aria-hidden />
            <p>Danes ni rezervacij.</p>
          </div>
        ) : (
          <ul className="divide-y divide-line">
            {appointments.map((a) => (
              <li key={a.id}>
                <Link href={calendarHref({ view: "day", date: today, apptId: a.id })} className="-mx-3 flex items-center gap-4 rounded-control px-3 py-3 hover:bg-canvas">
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

      {/* the bottom bar on phones has room for five items: Statistika and Izdelki are reached from here */}
      <nav aria-label="Več" className="grid grid-cols-2 gap-3 lg:hidden">
        <LinkButton href="/analytics" variant="secondary"><BarChart3 aria-hidden /> Statistika</LinkButton>
        <LinkButton href="/products" variant="secondary"><Package aria-hidden /> Izdelki</LinkButton>
      </nav>
    </div>
  );
}