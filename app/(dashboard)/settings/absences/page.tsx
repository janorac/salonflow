import type { Metadata } from "next";
import { Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardTitle } from "@/components/ui/card";
import { Badge, EmptyState } from "@/components/ui/controls";
import { canManage, requireSalon } from "@/lib/auth/session";
import { localDateOf } from "@/lib/availability";
import { groupExceptions, type ExceptionRow } from "@/lib/schedule/exceptions";
import { createClient } from "@/lib/supabase/server";
import { formatTime } from "@/lib/utils/format";
import { deleteBlockedTime, deleteScheduleExceptions } from "../actions";
import { BlockedTimeForm, ExceptionForm } from "../settings-forms";

export const metadata: Metadata = { title: "Odsotnosti" };

function formatDate(date: string) {
  const [y, m, d] = date.split("-").map(Number);
  return new Intl.DateTimeFormat("sl-SI", { weekday: "short", day: "numeric", month: "numeric", year: "numeric", timeZone: "UTC" })
    .format(new Date(Date.UTC(y, m - 1, d)));
}

export default async function AbsencesPage() {
  const salon = await requireSalon();
  const manage = canManage(salon.role);
  const now = new Date();
  const today = localDateOf(now.getTime(), salon.timezone);
  const supabase = await createClient();

  const [{ data: exceptions }, { data: blocks }] = await Promise.all([
    supabase.from("schedule_exceptions").select("exception_date, is_closed, start_time, end_time, reason")
      .eq("salon_id", salon.salonId).gte("exception_date", today).order("exception_date").limit(400),
    supabase.from("blocked_times").select("id, start_at, end_at, reason")
      .eq("salon_id", salon.salonId).gte("end_at", now.toISOString()).order("start_at").limit(100),
  ]);
  const ranges = groupExceptions((exceptions ?? []) as ExceptionRow[]);

  return (
    <div className="space-y-6">
      <Card id="blokada">
        <CardTitle>Blokiraj čas</CardTitle>
        <p className="mb-4 mt-1 text-sm text-ink-muted">Za kosilo, zdravnika ali drugo obveznost. V tem času se stranke ne morejo naročiti.</p>
        <BlockedTimeForm today={today} />
        {(blocks ?? []).length > 0 ? (
          <ul className="mt-6 divide-y divide-line border-t border-line">
            {(blocks ?? []).map((b) => (
              <li key={b.id} className="flex flex-wrap items-center gap-3 py-3">
                <span className="min-w-0 flex-1">
                  <span className="font-medium">{formatDate(localDateOf(Date.parse(b.start_at), salon.timezone))}</span>{" "}
                  <span className="tabular-nums">{formatTime(b.start_at, salon.timezone)}–{formatTime(b.end_at, salon.timezone)}</span>
                  {b.reason ? <span className="text-ink-muted"> · {b.reason}</span> : null}
                </span>
                {manage ? (
                  <form action={deleteBlockedTime.bind(null, b.id)}>
                    <Button type="submit" variant="ghost" size="sm" aria-label="Odstrani blokado"><Trash2 aria-hidden /> Odstrani</Button>
                  </form>
                ) : null}
              </li>
            ))}
          </ul>
        ) : null}
      </Card>

      <Card>
        <CardTitle>Dopust, prazniki in posebni dnevi</CardTitle>
        <p className="mb-4 mt-1 text-sm text-ink-muted">
          Zaprti dnevi so za stranke nedostopni. Poseben delovni čas za izbrani dan zamenja običajni urnik.
        </p>
        {manage ? <ExceptionForm today={today} /> : <p className="text-sm text-ink-muted">Dodaja jih lahko lastnik ali vodja salona.</p>}
        {ranges.length === 0 ? (
          <EmptyState>Ni načrtovanih odsotnosti.</EmptyState>
        ) : (
          <ul className="mt-6 divide-y divide-line border-t border-line">
            {ranges.map((r) => (
              <li key={r.from} className="flex flex-wrap items-center gap-3 py-3">
                <span className="min-w-0 flex-1">
                  <span className="font-medium">{formatDate(r.from)}{r.to !== r.from ? ` – ${formatDate(r.to)}` : ""}</span>
                  {r.reason ? <span className="text-ink-muted"> · {r.reason}</span> : null}
                </span>
                {r.isClosed ? <Badge tone="danger">Zaprto</Badge> : <Badge tone="accent">{r.start}–{r.end}</Badge>}
                {manage ? (
                  <form action={deleteScheduleExceptions.bind(null, r.from, r.to)}>
                    <Button type="submit" variant="ghost" size="sm" aria-label="Odstrani"><Trash2 aria-hidden /> Odstrani</Button>
                  </form>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
