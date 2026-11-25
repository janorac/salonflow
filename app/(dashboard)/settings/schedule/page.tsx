import type { Metadata } from "next";
import { ReadOnlyNotice } from "@/components/ui/controls";
import { canManage, requireSalon } from "@/lib/auth/session";
import { weekFromRows } from "@/lib/schedule/week";
import { createClient } from "@/lib/supabase/server";
import { ScheduleEditor } from "./schedule-editor";

export const metadata: Metadata = { title: "Delovni čas" };

export default async function SchedulePage() {
  const salon = await requireSalon();
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("working_hours")
    .select("weekday, start_time, end_time")
    .eq("salon_id", salon.salonId)
    .eq("is_open", true);
  if (error) throw new Error("Napaka pri branju delovnega časa.");

  const week = weekFromRows((data ?? []).map((r) => ({ weekday: r.weekday, start: r.start_time, end: r.end_time })));
  const manage = canManage(salon.role);

  return (
    <div>
      <p className="mb-4 text-ink-muted">
        Odkljukajte dneve, ko delate. Odmor sredi dneva (npr. kosilo) naredite z dvema intervaloma.
        Dopust in praznike vpišete pod »Odsotnosti«.
      </p>
      {manage ? null : <ReadOnlyNotice />}
      <ScheduleEditor initial={week} disabled={!manage} />
    </div>
  );
}
