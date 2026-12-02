/** Notification status as the hairdresser sees it (appointment panel, settings). */
import type { SupabaseClient } from "@supabase/supabase-js";

export type NotificationState = "queued" | "sent" | "delivered" | "failed" | "cancelled";

export interface NotificationRow {
  channel: "sms" | "email";
  template_key: string;
  status: "pending" | "processing" | "sent" | "failed" | "cancelled";
  delivery_status: "delivered" | "delayed" | "bounced" | "complained" | "failed" | null;
  scheduled_at: string;
  sent_at: string | null;
  error_message: string | null;
}

/** queued (waiting / being sent / retry pending) → sent (accepted by the provider) → delivered | failed; cancelled. */
export function notificationState(r: Pick<NotificationRow, "status" | "delivery_status">): NotificationState {
  if (r.delivery_status === "delivered") return "delivered";
  if (r.delivery_status === "bounced" || r.delivery_status === "complained" || r.delivery_status === "failed") return "failed";
  if (r.status === "sent") return "sent";
  if (r.status === "failed") return "failed";
  if (r.status === "cancelled") return "cancelled";
  return "queued";
}

export const STATE_LABELS: Record<NotificationState, string> = {
  queued: "V čakalni vrsti",
  sent: "Poslano",
  delivered: "Dostavljeno",
  failed: "Ni dostavljeno",
  cancelled: "Preklicano",
};

export const TEMPLATE_LABELS: Record<string, string> = {
  booking_confirmed: "Potrditev",
  booking_rescheduled: "Sprememba termina",
  booking_cancelled: "Odpoved",
  reminder: "Opomnik",
};

/** Owner/manager only (RLS); other roles get an empty list. The payload column is never selected. */
export async function listAppointmentNotifications(supabase: SupabaseClient, appointmentId: string): Promise<NotificationRow[]> {
  const { data } = await supabase
    .from("notification_outbox")
    .select("channel, template_key, status, delivery_status, scheduled_at, sent_at, error_message")
    .eq("appointment_id", appointmentId)
    .order("scheduled_at", { ascending: true })
    .limit(20);
  return (data ?? []) as NotificationRow[];
}

export interface NotificationUsage {
  month: string;
  smsEnabled: boolean;
  smsLimit: number;
  smsUnitsUsed: number;
  smsMessagesSent: number;
  email: { queued: number; sent: number; delivered: number; failed: number };
}

export async function getNotificationUsage(supabase: SupabaseClient, salonId: string): Promise<NotificationUsage | null> {
  const { data, error } = await supabase.rpc("admin_notification_usage", { p_salon_id: salonId });
  return error ? null : (data as NotificationUsage);
}
