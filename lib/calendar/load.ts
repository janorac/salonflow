import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { AvailabilityData } from "@/lib/availability";
import type { CalendarData } from "./index";

/** Calendar data for a salon and range (DB function checks membership). */
export async function loadCalendar(supabase: SupabaseClient, salonId: string, from: string, to: string): Promise<CalendarData> {
  const { data, error } = await supabase.rpc("admin_calendar_data", { p_salon_id: salonId, p_from: from, p_to: to });
  if (error || !data) throw new Error("Napaka pri branju koledarja.");
  return data as CalendarData;
}

/**
 * Availability input for one service/customer (duration resolved in the DB,
 * incl. "Posebne nastavitve stranke"). Optionally ignores the appointment being moved.
 */
export async function loadAvailability(
  supabase: SupabaseClient,
  args: { salonId: string; serviceId: string; customerId: string | null; from: string; to: string; excludeAppointmentId?: string },
): Promise<{ data: AvailabilityData | null; error: { code?: string; message?: string } | null }> {
  const { data, error } = await supabase.rpc("admin_availability_data", {
    p_salon_id: args.salonId,
    p_service_id: args.serviceId,
    p_customer_id: args.customerId,
    p_from: args.from,
    p_to: args.to,
    p_exclude_appointment_id: args.excludeAppointmentId ?? null,
  });
  return { data: (data as AvailabilityData | null) ?? null, error };
}
