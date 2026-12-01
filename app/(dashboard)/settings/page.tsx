import type { Metadata } from "next";
import { headers } from "next/headers";
import { Card, CardTitle } from "@/components/ui/card";
import { canManage, requireSalon } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { BookingLink, BookingSettingsForm, RetentionForm, SalonProfileForm } from "./settings-forms";

export const metadata: Metadata = { title: "Nastavitve" };

export default async function SettingsPage() {
  const salon = await requireSalon();
  const supabase = await createClient();
  const [{ data: s }, { data: st }] = await Promise.all([
    supabase.from("salons").select("name, slug, address, phone, email").eq("id", salon.salonId).single(),
    supabase.from("salon_settings")
      .select("min_notice_minutes, max_advance_days, slot_interval_minutes, reminder_hours_before, booking_page_enabled, privacy_notice, retention_months")
      .eq("salon_id", salon.salonId).single(),
  ]);
  if (!s || !st) throw new Error("Napaka pri branju nastavitev.");

  const h = await headers();
  const base = process.env.NEXT_PUBLIC_SITE_URL ?? `${h.get("x-forwarded-proto") ?? "https"}://${h.get("host")}`;

  return (
    <div className="space-y-6">
      <Card>
        <CardTitle>Povezava za naročanje</CardTitle>
        <p className="mb-4 mt-1 text-sm text-ink-muted">
          Pošljite jo strankam ali jo dodajte na Instagram, Facebook in Google.
        </p>
        <BookingLink url={`${base}/book/${s.slug}`} />
      </Card>

      <Card>
        <CardTitle className="mb-4">Podatki salona</CardTitle>
        <SalonProfileForm
          disabled={salon.role !== "owner"}
          initial={{ name: s.name, address: s.address ?? "", phone: s.phone ?? "", email: s.email ?? "" }}
        />
      </Card>

      <Card>
        <CardTitle className="mb-4">Spletno naročanje</CardTitle>
        <BookingSettingsForm
          disabled={!canManage(salon.role)}
          initial={{
            minNotice: st.min_notice_minutes,
            maxAdvance: st.max_advance_days,
            slotInterval: st.slot_interval_minutes,
            reminderHours: st.reminder_hours_before,
            bookingPageEnabled: st.booking_page_enabled,
            privacyNotice: st.privacy_notice ?? "",
          }}
        />
      </Card>

      <Card>
        <CardTitle className="mb-1">Hramba podatkov strank</CardTitle>
        <p className="mb-4 text-sm text-ink-muted">
          Po zakonu o varstvu osebnih podatkov hranite podatke le, dokler jih potrebujete. Posamezni stranki lahko podatke izvozite ali odstranite na njeni strani.
        </p>
        <RetentionForm disabled={!canManage(salon.role)} initial={st.retention_months} />
      </Card>
    </div>
  );
}
