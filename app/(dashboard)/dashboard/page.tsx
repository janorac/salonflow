import type { Metadata } from "next";
import { CalendarCheck, Clock, Euro, Lock, UserPlus, XCircle } from "lucide-react";
import { LinkButton } from "@/components/ui/controls";
import { Card, CardTitle } from "@/components/ui/card";
import { requireSalon } from "@/lib/auth/session";
import { addDays, localDateOf, zonedTimeToEpoch } from "@/lib/availability";
import { createClient } from "@/lib/supabase/server";
import { formatLongDate, formatPrice, formatTime, STATUS_LABELS, type AppointmentStatus } from "@/lib/utils/format";

export const metadata: Metadata = { title: "Pregled" };

interface TodayAppointment {
  id: string;
  start_at: string;
  service_end_at: string;
  status: AppointmentStatus;
  price_cents: number;
  customer: { first_name: string; last_name: string } | null;
  service: { name: string } | null;
}

export default async function DashboardPage() {
  const salon = await requireSalon();
  const supabase = await createClient();

  const now = new Date();
  const today = localDateOf(now.getTime(), salon.timezone);
  const dayStart = new Date(zonedTimeToEpoch(today, "00:00", salon.timezone)).toISOString();
  const dayEnd = new Date(zonedTimeToEpoch(addDays(today, 1), "00:00", salon.timezone)).toISOString();

  const { data, error } = await supabase
    .from("appointments")
    .select("id, start_at, service_end_at, status, price_cents, customer:customers(first_name, last_name), service:services(name)")
    .eq("salon_id", salon.salonId)
    .gte("start_at", dayStart)
    .lt("start_at", dayEnd)
    .order("start_at");
  if (error) throw new Error("Napaka pri branju terminov.");

  const appointments = (data ?? []) as unknown as TodayAppointment[];
  const active = appointments.filter((a) => a.status !== "cancelled");
  const cancelled = appointments.length - active.length;
  const next = active.find((a) => a.status === "confirmed" && new Date(a.start_at) > now);
  const revenue = appointments.filter((a) => a.status === "completed").reduce((s, a) => s + a.price_cents, 0);

  const stats = [
    { label: "Današnji obiski", value: String(active.length), icon: CalendarCheck },
    { label: "Naslednja stranka", value: next ? formatTime(next.start_at, salon.timezone) : "—", icon: Clock },
    { label: "Odpovedi danes", value: String(cancelled), icon: XCircle },
    { label: "Prihodek danes", value: formatPrice(revenue), icon: Euro },
  ];

  return (
    <div className="space-y-8">
      <header>
        <p className="text-ink-muted first-letter:uppercase">{formatLongDate(now, salon.timezone)}</p>
        <h1 className="text-3xl font-semibold tracking-tight">Dober dan</h1>
      </header>

      <section aria-label="Hitre akcije" className="grid gap-3 sm:grid-cols-2 lg:flex">
        <LinkButton href="/customers/new" size="lg" variant="secondary"><UserPlus aria-hidden /> Nova stranka</LinkButton>
        <LinkButton href="/settings/absences#blokada" size="lg" variant="secondary"><Lock aria-hidden /> Blokiraj termin</LinkButton>
      </section>

      <section aria-label="Povzetek dneva" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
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
              <li key={a.id} className="flex items-center gap-4 py-3">
                <span className="w-24 shrink-0 font-semibold tabular-nums">
                  {formatTime(a.start_at, salon.timezone)}
                  <span className="block text-sm font-normal text-ink-muted">
                    do {formatTime(a.service_end_at, salon.timezone)}
                  </span>
                </span>
                <span className="min-w-0 flex-1">
                  <span className={`block truncate font-medium ${a.status === "cancelled" ? "line-through text-ink-muted" : ""}`}>
                    {a.customer ? `${a.customer.first_name} ${a.customer.last_name}`.trim() : "—"}
                  </span>
                  <span className="block truncate text-sm text-ink-muted">{a.service?.name}</span>
                </span>
                <span className="rounded-full bg-canvas px-3 py-1 text-sm text-ink-muted">{STATUS_LABELS[a.status]}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
