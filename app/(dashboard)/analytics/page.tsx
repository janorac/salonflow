import type { Metadata } from "next";
import Link from "next/link";
import { BarChart3, CalendarCheck, Clock, Euro, Globe, UserPlus, UserX, XCircle } from "lucide-react";
import { Card, CardTitle } from "@/components/ui/card";
import { EmptyState, PageHeader } from "@/components/ui/controls";
import { chartBuckets, getAnalytics, isWeeklyRange, periodRange, PERIODS, todayIn } from "@/lib/admin/analytics";
import { canManageRole } from "@/lib/admin/context";
import { getAdminContext } from "@/lib/admin/session";
import { cn } from "@/lib/utils/cn";
import { formatPrice, pluralSl } from "@/lib/utils/format";

export const metadata: Metadata = { title: "Statistika" };

const shortDate = (d: string) => {
  const [y, m, day] = d.split("-").map(Number);
  return `${day}. ${m}. ${y}`;
};
const pct = (part: number, whole: number) => (whole > 0 ? `${Math.round((part / whole) * 100)} %` : null);

export default async function AnalyticsPage({ searchParams }: PageProps<"/analytics">) {
  const ctx = await getAdminContext();
  if (!canManageRole(ctx.role)) {
    return (
      <div className="space-y-6">
        <PageHeader title="Statistika" />
        <Card><EmptyState>Statistiko vidita lastnik in vodja salona.</EmptyState></Card>
      </div>
    );
  }

  const sp = await searchParams;
  const range = periodRange(typeof sp.period === "string" ? sp.period : undefined, todayIn(ctx.timezone));
  const result = await getAnalytics(ctx, range.from, range.to);
  if (!result.ok) throw new Error(result.error.message);
  const { totals, days, services, customers } = result.data;
  const buckets = chartBuckets(days, range.from, range.to);
  const maxVisits = Math.max(1, ...buckets.map((b) => b.visits));
  const weekly = isWeeklyRange(range.from, range.to);
  const finished = totals.visits + totals.noShow;

  const tiles = [
    { label: "Obiski", value: String(totals.visits), hint: `${pluralSl(totals.booked, ["rezervacija", "rezervaciji", "rezervacije", "rezervacij"])}`, icon: CalendarCheck },
    { label: "Prihodek", value: formatPrice(totals.revenueCents), hint: totals.visits ? `povprečno ${formatPrice(Math.round(totals.revenueCents / totals.visits))} na obisk` : "zaključeni obiski", icon: Euro },
    { label: "Odpovedi", value: String(totals.cancelled), hint: pct(totals.cancelled, totals.booked + totals.cancelled) ? `${pct(totals.cancelled, totals.booked + totals.cancelled)} vseh rezervacij` : "ni rezervacij", icon: XCircle },
    { label: "Neprihodi", value: String(totals.noShow), hint: pct(totals.noShow, finished) ? `${pct(totals.noShow, finished)} preteklih terminov` : "ni preteklih terminov", icon: UserX },
    { label: "Povprečno trajanje", value: totals.avgActualMinutes ? `${totals.avgActualMinutes} min` : "—", hint: "dejansko, pri zaključenih", icon: Clock },
    { label: "Spletne rezervacije", value: String(totals.online), hint: pct(totals.online, totals.booked) ? `${pct(totals.online, totals.booked)} rezervacij` : "ni rezervacij", icon: Globe },
    { label: "Nove stranke", value: String(totals.newCustomers), hint: "dodane v obdobju", icon: UserPlus },
  ];

  return (
    <div className="space-y-6">
      <PageHeader title="Statistika" description={`${shortDate(range.from)} – ${shortDate(range.to)}`} />

      <nav aria-label="Obdobje" className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1">
        {PERIODS.map((p) => (
          <Link
            key={p.key}
            href={`/analytics?period=${p.key}`}
            aria-current={p.key === range.key ? "page" : undefined}
            className={cn(
              "inline-flex h-11 shrink-0 items-center rounded-full border px-4 text-sm font-medium",
              p.key === range.key ? "border-accent bg-accent text-white" : "border-line bg-surface hover:bg-canvas",
            )}
          >
            {p.label}
          </Link>
        ))}
      </nav>

      <section aria-label="Povzetek" className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {tiles.map(({ label, value, hint, icon: Icon }) => (
          <Card key={label} className="p-4">
            <Icon className="mb-2 size-6 text-accent" strokeWidth={1.75} aria-hidden />
            <p className="text-2xl font-semibold tabular-nums">{value}</p>
            <p className="text-sm font-medium">{label}</p>
            <p className="text-xs text-ink-muted">{hint}</p>
          </Card>
        ))}
      </section>

      <Card>
        <CardTitle>Obiski {weekly ? "po tednih" : "po dnevih"}</CardTitle>
        {totals.visits === 0 ? (
          <EmptyState>V tem obdobju še ni zaključenih obiskov.</EmptyState>
        ) : (
          <>
            <div className="mt-4 flex h-48 items-end gap-[2px] border-b border-line" role="img" aria-label={`Obiski ${weekly ? "po tednih" : "po dnevih"}, največ ${maxVisits}`}>
              {buckets.map((b) => (
                <div key={b.start} className="group relative flex h-full min-w-0 flex-1 items-end">
                  <div
                    className="w-full rounded-t-[4px] bg-accent/85 group-hover:bg-accent"
                    style={{ height: b.visits ? `${Math.max(3, (b.visits / maxVisits) * 100)}%` : 0 }}
                  />
                  <div className="pointer-events-none absolute bottom-full left-1/2 z-10 mb-1 hidden -translate-x-1/2 whitespace-nowrap rounded-lg border border-line bg-surface px-2.5 py-1.5 text-xs shadow-md group-hover:block">
                    <span className="block font-medium">{weekly ? `teden od ${b.label}` : b.label}</span>
                    <span className="tabular-nums">{pluralSl(b.visits, ["obisk", "obiska", "obiski", "obiskov"])} · {formatPrice(b.revenueCents)}</span>
                  </div>
                </div>
              ))}
            </div>
            <div className="mt-1 flex justify-between text-xs text-ink-muted tabular-nums">
              <span>{buckets[0]?.label}</span>
              <span>{buckets[buckets.length - 1]?.label}</span>
            </div>
            <details className="mt-3 text-sm">
              <summary className="cursor-pointer text-ink-muted">Prikaži kot tabelo</summary>
              <table className="mt-2 w-full text-left tabular-nums">
                <thead className="text-ink-muted"><tr><th className="py-1 font-normal">{weekly ? "Teden od" : "Dan"}</th><th className="font-normal">Obiski</th><th className="font-normal">Prihodek</th></tr></thead>
                <tbody>
                  {buckets.filter((b) => b.visits > 0).map((b) => (
                    <tr key={b.start} className="border-t border-line"><td className="py-1">{b.label}</td><td>{b.visits}</td><td>{formatPrice(b.revenueCents)}</td></tr>
                  ))}
                </tbody>
              </table>
            </details>
          </>
        )}
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardTitle>Storitve</CardTitle>
          {services.length === 0 ? (
            <EmptyState>Ni rezervacij v tem obdobju.</EmptyState>
          ) : (
            <ul className="mt-2 divide-y divide-line">
              {services.map((s) => (
                <li key={s.serviceId} className="flex items-center gap-3 py-3">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{s.name}</span>
                    <span className="block text-sm text-ink-muted">
                      {s.avgActualMinutes ? `dejansko ${s.avgActualMinutes} min (nastavljeno ${s.defaultMinutes} min)` : `nastavljeno ${s.defaultMinutes} min`}
                    </span>
                  </span>
                  <span className="text-right tabular-nums">
                    <span className="block font-medium">{pluralSl(s.visits, ["obisk", "obiska", "obiski", "obiskov"])}</span>
                    <span className="block text-sm text-ink-muted">{formatPrice(s.revenueCents)}</span>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card>
          <CardTitle>Najbolj redne stranke</CardTitle>
          {customers.length === 0 ? (
            <EmptyState>Ni zaključenih obiskov v tem obdobju.</EmptyState>
          ) : (
            <ol className="mt-2 divide-y divide-line">
              {customers.map((c, i) => (
                <li key={c.customerId}>
                  <Link href={`/customers/${c.customerId}`} className="flex items-center gap-3 py-3 hover:bg-canvas">
                    <span className="w-6 text-sm text-ink-muted tabular-nums">{i + 1}.</span>
                    <span className="min-w-0 flex-1">
                      <span className={cn("block truncate font-medium", c.anonymized && "italic text-ink-muted")}>{c.name}</span>
                      <span className="block text-sm text-ink-muted">zadnjič {shortDate(c.lastVisit)}</span>
                    </span>
                    <span className="text-right tabular-nums">
                      <span className="block font-medium">{pluralSl(c.visits, ["obisk", "obiska", "obiski", "obiskov"])}</span>
                      <span className="block text-sm text-ink-muted">{formatPrice(c.revenueCents)}</span>
                    </span>
                  </Link>
                </li>
              ))}
            </ol>
          )}
        </Card>
      </div>

      <p className="flex items-center gap-2 text-sm text-ink-muted">
        <BarChart3 className="size-4" aria-hidden />
        Prihodek upošteva končno ceno zaključenih obiskov. Odpovedani termini niso všteti med rezervacije.
      </p>
    </div>
  );
}
