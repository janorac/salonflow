import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { CalendarData } from "./index";

/** Calendar data for a salon and range (DB function checks membership). */
export async function loadCalendar(supabase: SupabaseClient, salonId: string, from: string, to: string): Promise<CalendarData> {
  const { data, error } = await supabase.rpc("admin_calendar_data", { p_salon_id: salonId, p_from: from, p_to: to });
  if (error || !data) throw new Error("Napaka pri branju koledarja.");
  return data as CalendarData;
}
