import type { Metadata } from "next";
import Link from "next/link";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { ReadOnlyNotice } from "@/components/ui/controls";
import { getWeekPlan } from "@/lib/admin/schedule";
import { getAdminContext } from "@/lib/admin/session";
import { addDays } from "@/lib/availability";
import { canManage } from "@/lib/auth/session";
import { mondayOf } from "@/lib/schedule/plan";
import { DayPlanEditor } from "./day-plan-editor";

export const metadata: Metadata = { title: "Urnik po dnevih" };

function fmt(date: string, opts: Intl.DateTimeFormatOptions) {
  const [y, m, d] = date.split("-").map(Number);
  return new Intl.DateTimeFormat("sl-SI", { ...opts, timeZone: "UTC" }).format(new Date(Date.UTC(y, m - 1, d)));
}

export default async function DayPlanPage({ searchParams }: PageProps<"/settings/plan">) {
  const ctx = await getAdminContext();
  const week = (await searchParams).week;
  const result = await getWeekPlan(ctx, typeof week === "string" ? week : undefined);
  if (!result.ok) throw new Error("Napaka pri branju urnika.");
  const plan = result.data;
  const manage = canManage(ctx.role);
  const thisMonday = mondayOf(plan.today);
  const sunday = addDays(plan.monday, 6);

  return (
    <div>
      <p className="mb-4 text-ink-muted">
        Za vsak dan posebej določite, koliko boste delali. Dnevi z »Redni urnik« sledijo nastavitvam pod »Delovni čas«.
        Stranke se lahko naročijo samo v času, ki ga tukaj odprete.
      </p>
      {manage ? null : <ReadOnlyNotice />}

      <nav aria-label="Izbira tedna" className="mb-4 flex items-center justify-between gap-2 rounded-[var(--radius-card)] border border-line bg-surface p-2">
        <Link href={`/settings/plan?week=${addDays(plan.monday, -7)}`} aria-label="Prejšnji teden"
          className="flex size-11 items-center justify-center rounded-lg text-ink-muted hover:bg-canvas hover:text-ink">
          <ChevronLeft aria-hidden />
        </Link>
        <div className="text-center">
          <p className="font-semibold" data-testid="plan-week">
            {fmt(plan.monday, { day: "numeric", month: "numeric" })} – {fmt(sunday, { day: "numeric", month: "numeric", year: "numeric" })}
          </p>
          {plan.monday === thisMonday ? <p className="text-sm text-ink-muted">Ta teden</p> : (
            <Link href="/settings/plan" className="text-sm text-accent hover:underline">Na ta teden</Link>
          )}
        </div>
        <Link href={`/settings/plan?week=${addDays(plan.monday, 7)}`} aria-label="Naslednji teden"
          className="flex size-11 items-center justify-center rounded-lg text-ink-muted hover:bg-canvas hover:text-ink">
          <ChevronRight aria-hidden />
        </Link>
      </nav>

      <DayPlanEditor key={plan.monday} plan={plan} disabled={!manage} />
    </div>
  );
}
