import { Mail, MessageSquare } from "lucide-react";
import type { Metadata } from "next";
import { headers } from "next/headers";
import { Card, CardTitle } from "@/components/ui/card";
import { getNotificationUsage } from "@/lib/admin/notifications";
import { channelsConfigured } from "@/lib/notifications/config";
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
      .select("min_notice_minutes, max_advance_days, slot_interval_minutes, reminder_hours_before, booking_page_enabled, privacy_notice, retention_months, sms_enabled, sms_monthly_limit")
      .eq("salon_id", salon.salonId).single(),
  ]);
  const usage = canManage(salon.role) ? await getNotificationUsage(supabase, salon.salonId) : null;
  const sending = channelsConfigured();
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
        <CardTitle className="mb-1">Obvestila strankam</CardTitle>
        <ul className="mt-3 divide-y divide-line">
          <li className="flex items-start gap-3 py-3">
            <Mail className="mt-0.5 size-5 shrink-0 text-accent" aria-hidden />
            <span>
              <span className="block font-medium">
                {sending.email ? "E-pošta – vklopljena" : "E-pošta – pošiljanje še ni nastavljeno"}
              </span>
              {!sending.email ? (
                <span className="block text-sm text-warning-ink" data-testid="email-not-configured">
                  Obvestila se shranjujejo in bodo poslana, ko bo nastavljen ponudnik e-pošte.
                </span>
              ) : null}
              <span className="block text-sm text-ink-muted">
                Potrditev, opomnik pred terminom ({st.reminder_hours_before} h), sprememba in odpoved. Stranka lahko termin doda v svoj koledar.
              </span>
              {usage ? (
                <span className="mt-1 block text-sm text-ink-muted" data-testid="email-usage">
                  Ta mesec: {usage.email.delivered} dostavljenih, {usage.email.sent} poslanih, {usage.email.queued} v čakalni vrsti
                  {usage.email.failed ? `, ${usage.email.failed} ni dostavljenih` : ""}.
                </span>
              ) : null}
            </span>
          </li>
          <li className="flex items-start gap-3 py-3">
            <MessageSquare className="mt-0.5 size-5 shrink-0 text-ink-muted" aria-hidden />
            <span>
              <span className="block font-medium">
                SMS – {st.sms_enabled && st.sms_monthly_limit > 0 ? `vklopljen (največ ${st.sms_monthly_limit} delov na mesec)` : "izklopljen"}
                {st.sms_enabled && !sending.sms ? " · pošiljanje še ni nastavljeno" : ""}
              </span>
              <span className="block text-sm text-ink-muted">
                SMS sporočila so plačljiva in se vklopijo po dogovoru. Ko je mesečna meja dosežena, stranke prejmejo samo e-pošto.
              </span>
              {usage && usage.smsEnabled ? (
                <span className="mt-1 block text-sm text-ink-muted" data-testid="sms-usage">
                  Ta mesec porabljenih {usage.smsUnitsUsed} od {usage.smsLimit} delov SMS ({usage.smsMessagesSent} sporočil).
                </span>
              ) : null}
            </span>
          </li>
        </ul>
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
