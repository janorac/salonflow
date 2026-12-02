import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { CalendarPlus, Download, Mail, Phone, ShieldCheck } from "lucide-react";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { Card, CardTitle } from "@/components/ui/card";
import { Badge, EmptyState, LinkButton, PageHeader } from "@/components/ui/controls";
import { canManage, requireSalon } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { formatDateTime, formatPhone, formatPrice, pluralSl, STATUS_LABELS, type AppointmentStatus } from "@/lib/utils/format";
import { ActionForm } from "@/components/ui/action-form";
import { anonymizeCustomer, deleteCustomer } from "../actions";
import { CustomerForm } from "../customer-form";
import { PreferenceRow } from "./preference-row";

export const metadata: Metadata = { title: "Stranka" };

interface HistoryRow {
  id: string;
  start_at: string;
  status: AppointmentStatus;
  price_cents: number;
  service: { name: string } | null;
  visit: { actual_duration_minutes: number; final_price_cents: number }[] | null;
}

interface SummaryRow {
  service_id: string;
  service_name: string;
  default_duration_minutes: number;
  default_buffer_minutes: number;
  custom_duration_minutes: number | null;
  custom_buffer_minutes: number | null;
  visit_count: number;
  avg_actual_minutes: number | null;
}

export default async function CustomerPage({ params }: PageProps<"/customers/[id]">) {
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const salon = await requireSalon();
  const supabase = await createClient();

  const [{ data: c }, { data: summary }, { data: history, count: totalAppointments }] = await Promise.all([
    supabase.from("customers").select("id, first_name, last_name, phone, email, notes, created_at, anonymized_at")
      .eq("id", id).eq("salon_id", salon.salonId).maybeSingle(),
    supabase.rpc("customer_service_summary", { p_customer_id: id }),
    supabase.from("appointments")
      .select("id, start_at, status, price_cents, service:services(name), visit:visits(actual_duration_minutes, final_price_cents)", { count: "exact" })
      .eq("customer_id", id).eq("salon_id", salon.salonId)
      .order("start_at", { ascending: false }).limit(20),
  ]);
  if (!c) notFound();

  const rows = (history ?? []) as unknown as HistoryRow[];
  const prefs = (summary ?? []) as SummaryRow[];
  const name = `${c.first_name} ${c.last_name}`.trim();
  const completed = rows.filter((r) => r.status === "completed").length;

  return (
    <div className="space-y-6">
      <PageHeader
        title={name}
        back={{ href: "/customers", label: "Stranke" }}
        actions={
          <LinkButton href={`/calendar?new=now&customer=${c.id}`} size="lg">
            <CalendarPlus aria-hidden /> Nova rezervacija
          </LinkButton>
        }
        description={
          <span className="flex flex-wrap gap-x-5 gap-y-1">
            {c.phone ? <a href={`tel:${c.phone}`} className="inline-flex items-center gap-1.5 hover:text-ink"><Phone className="size-4" aria-hidden />{formatPhone(c.phone)}</a> : null}
            {c.email ? <a href={`mailto:${c.email}`} className="inline-flex items-center gap-1.5 hover:text-ink"><Mail className="size-4" aria-hidden />{c.email}</a> : null}
          </span>
        }
      />

      {c.notes ? (
        <Card className="bg-warning-soft/60">
          <p className="mb-1 text-sm font-medium text-ink-muted">Zasebne opombe</p>
          <p className="whitespace-pre-wrap">{c.notes}</p>
        </Card>
      ) : null}

      <Card>
        <CardTitle>Posebne nastavitve stranke</CardTitle>
        <p className="mt-1 text-sm text-ink-muted">
          Če ta stranka običajno potrebuje več ali manj časa, vpišite njeno trajanje. Uporabi se pri rezervacijah, ki jih vnesete vi.
          Prazno polje pomeni privzeto vrednost storitve.
        </p>
        {prefs.length === 0 ? (
          <EmptyState>Najprej dodajte storitve.</EmptyState>
        ) : (
          <ul className="divide-y divide-line">
            {prefs.map((p) => (
              <PreferenceRow
                key={p.service_id}
                customerId={c.id}
                serviceId={p.service_id}
                serviceName={p.service_name}
                defaultDuration={p.default_duration_minutes}
                defaultBuffer={p.default_buffer_minutes}
                customDuration={p.custom_duration_minutes}
                customBuffer={p.custom_buffer_minutes}
                visitCount={p.visit_count}
                avgActual={p.avg_actual_minutes}
              />
            ))}
          </ul>
        )}
      </Card>

      <Card>
        <CardTitle>Zgodovina</CardTitle>
        <p className="mt-1 text-sm text-ink-muted">
          {pluralSl(totalAppointments ?? 0, ["rezervacija", "rezervaciji", "rezervacije", "rezervacij"])} skupaj ·{" "}
          {pluralSl(completed, ["zaključen obisk", "zaključena obiska", "zaključeni obiski", "zaključenih obiskov"])}
          {(totalAppointments ?? 0) > 20 ? " · prikazanih je zadnjih 20" : ""}
        </p>
        {rows.length === 0 ? (
          <EmptyState>Stranka še nima rezervacij.</EmptyState>
        ) : (
          <ul className="mt-2 divide-y divide-line">
            {rows.map((r) => {
              const visit = Array.isArray(r.visit) ? r.visit[0] : null;
              return (
                <li key={r.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-3">
                  <span className="w-40 shrink-0 tabular-nums">{formatDateTime(r.start_at, salon.timezone)}</span>
                  <span className="min-w-0 flex-1">{r.service?.name}</span>
                  {visit ? <span className="text-sm text-ink-muted">{visit.actual_duration_minutes} min</span> : null}
                  <span className="tabular-nums">{formatPrice(visit?.final_price_cents ?? r.price_cents)}</span>
                  <Badge tone={r.status === "cancelled" || r.status === "no_show" ? "danger" : r.status === "completed" ? "accent" : "neutral"}>
                    {STATUS_LABELS[r.status]}
                  </Badge>
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      <details className="group rounded-card border border-line bg-surface">
        <summary className="flex h-14 cursor-pointer items-center px-6 font-medium">Uredi podatke stranke</summary>
        <div className="border-t border-line p-6">
          <CustomerForm
            initial={{ id: c.id, firstName: c.first_name, lastName: c.last_name, phone: c.phone ?? "", email: c.email ?? "", notes: c.notes ?? "" }}
            cancelHref={`/customers/${c.id}`}
          />
        </div>
      </details>

      {c.anonymized_at ? (
        <Card className="flex items-start gap-3">
          <ShieldCheck className="mt-0.5 size-5 shrink-0 text-accent" aria-hidden />
          <p className="text-ink-muted">
            Osebni podatki te stranke so bili odstranjeni ({formatDateTime(c.anonymized_at, salon.timezone)}). Zgodovina terminov ostane samo za statistiko.
          </p>
        </Card>
      ) : null}

      {canManage(salon.role) && !c.anonymized_at ? (
        <details className="rounded-card border border-line bg-surface">
          <summary className="flex h-14 cursor-pointer items-center px-6 font-medium">Varstvo podatkov (GDPR)</summary>
          <div className="space-y-5 border-t border-line p-6">
            <div className="space-y-2">
              <p className="text-ink-muted">Ko stranka zahteva vpogled v svoje podatke, prenesite datoteko in ji jo pošljite.</p>
              <a
                href={`/api/admin/customers/${c.id}/export`}
                download
                className="inline-flex h-11 items-center gap-2 rounded-control border border-line bg-surface px-4 font-medium hover:bg-canvas"
              >
                <Download className="size-4" aria-hidden /> Izvozi podatke stranke
              </a>
            </div>
            <div className="space-y-2 border-t border-line pt-5">
              <p className="font-medium text-danger">Odstrani osebne podatke</p>
              <p className="text-ink-muted">
                Ime, telefon, e-pošta, opombe in posebne nastavitve bodo trajno odstranjeni. Datumi, storitve in cene ostanejo
                brez imena za statistiko. Tega ni mogoče razveljaviti. Prihodnje termine najprej odpovejte.
              </p>
              <ActionForm action={anonymizeCustomer.bind(null, c.id)} submitLabel={`Da, odstrani podatke za ${name}`} submitVariant="danger" pendingLabel="Odstranjujem …" />
            </div>
          </div>
        </details>
      ) : null}

      {canManage(salon.role) && (totalAppointments ?? 0) === 0 ? (
        <details className="rounded-card border border-line bg-surface">
          <summary className="flex h-14 cursor-pointer items-center px-6 font-medium text-danger">Izbriši stranko</summary>
          <form action={deleteCustomer.bind(null, c.id)} className="space-y-3 border-t border-line p-6">
            <p className="text-ink-muted">Stranka nima rezervacij. Brisanja ni mogoče razveljaviti.</p>
            <Button type="submit" variant="danger">Da, izbriši {name}</Button>
          </form>
        </details>
      ) : null}
    </div>
  );
}
