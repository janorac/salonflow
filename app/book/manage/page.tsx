import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { headers } from "next/headers";
import { connection } from "next/server";
import { CalendarCheck, CalendarPlus, CalendarX, Phone } from "lucide-react";
import { CancelBooking } from "@/components/booking/cancel-booking";
import { checkRateLimits, clientIp } from "@/lib/api/rate-limit";
import { RATE_LIMITED_MESSAGE } from "@/lib/api/public";
import { getBookingByToken } from "@/lib/booking/public";
import { createAdminClient } from "@/lib/supabase/admin";
import { formatDuration, formatPrice, formatTime } from "@/lib/utils/format";

export const metadata: Metadata = { title: "Vaša rezervacija" };

function longDate(iso: string, timeZone: string) {
  return new Intl.DateTimeFormat("sl-SI", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone }).format(new Date(iso));
}

function confirmationText(n: { email: boolean; sms: boolean } | undefined): string {
  if (n?.email && n.sms) return "Potrditev smo poslali na vašo e-pošto in v sporočilu SMS. Pred terminom vas opomnimo.";
  if (n?.email) return "Potrditev smo poslali na vašo e-pošto. Pred terminom vas opomnimo po e-pošti.";
  if (n?.sms) return "Potrditev boste prejeli v sporočilu SMS. Pred terminom vas opomnimo.";
  return "Shranite to stran ali dodajte termin v koledar – potrditve po e-pošti ne boste prejeli.";
}

function Box({ children }: { children: React.ReactNode }) {
  return <main className="mx-auto w-full max-w-xl px-4 pb-16 pt-8 sm:pt-12">{children}</main>;
}

async function ManageContent({ searchParams }: PageProps<"/book/manage">) {
  await connection();
  const sp = await searchParams;
  const token = typeof sp.t === "string" ? sp.t : "";
  const isNew = sp.nova === "1";

  const supabase = createAdminClient();
  const limit = await checkRateLimits(supabase, [{ scope: "public_manage", identifier: clientIp(await headers()) }]);
  if (!limit.allowed) return <Box><p className="rounded-card bg-surface p-6 text-center ring-1 ring-line">{RATE_LIMITED_MESSAGE}</p></Box>;

  const result = await getBookingByToken({ supabase }, token);
  if (!result.ok) {
    return (
      <Box>
        <div className="rounded-card border border-line bg-surface p-8 text-center">
          <h1 className="text-xl font-semibold">Povezava ni veljavna</h1>
          <p className="mt-2 text-ink-muted">{result.error.message} Za pomoč pokličite salon.</p>
        </div>
      </Box>
    );
  }
  const b = result.data;
  const cancelled = b.status === "cancelled";

  return (
    <Box>
      <div className="rounded-card border border-line bg-surface p-6 text-center">
        {cancelled ? (
          <CalendarX className="mx-auto mb-3 size-10 text-ink-muted" aria-hidden />
        ) : (
          <CalendarCheck className="mx-auto mb-3 size-10 text-accent" aria-hidden />
        )}
        <h1 className="text-2xl font-semibold" data-testid="booking-status">
          {cancelled ? "Termin je odpovedan" : isNew ? "Rezervacija je potrjena" : "Vaša rezervacija"}
        </h1>
        {isNew && !cancelled ? (
          <p className="mt-1 text-ink-muted" data-testid="confirmation-channels">{confirmationText(b.notifications)}</p>
        ) : null}

        <dl className="mt-6 space-y-3 text-left">
          <div className="rounded-control bg-canvas px-4 py-3">
            <dt className="text-sm text-ink-muted">Kdaj</dt>
            <dd className="font-medium first-letter:uppercase">{longDate(b.startAt, b.timezone)}</dd>
            <dd className="tabular-nums">ob {formatTime(b.startAt, b.timezone)} (do {formatTime(b.serviceEndAt, b.timezone)})</dd>
          </div>
          <div className="rounded-control bg-canvas px-4 py-3">
            <dt className="text-sm text-ink-muted">Storitev</dt>
            <dd className="font-medium">{b.serviceName}</dd>
            <dd className="text-sm text-ink-muted">{formatDuration(b.durationMinutes)} · {formatPrice(b.priceCents)}</dd>
          </div>
          <div className="rounded-control bg-canvas px-4 py-3">
            <dt className="text-sm text-ink-muted">Kje</dt>
            <dd className="font-medium">{b.salonName}</dd>
            {b.salonAddress ? <dd className="text-sm">{b.salonAddress}</dd> : null}
            {b.salonPhone ? (
              <dd><a href={`tel:${b.salonPhone}`} className="inline-flex items-center gap-1.5 text-sm font-medium text-accent"><Phone className="size-4" aria-hidden />{b.salonPhone}</a></dd>
            ) : null}
          </div>
        </dl>

        {!cancelled ? (
          <a
            href={`/api/public/bookings/ics?t=${token}`}
            download="termin.ics"
            className="mt-6 inline-flex h-12 w-full items-center justify-center gap-2 rounded-control border border-line bg-surface font-medium shadow-card hover:bg-surface-muted"
          >
            <CalendarPlus className="size-5" aria-hidden /> Dodaj v koledar
          </a>
        ) : null}

        {b.canCancel ? (
          <div className="mt-6 space-y-2">
            {isNew ? <p className="text-sm text-ink-muted">Shranite to stran – prek nje lahko termin kadarkoli odpoveste.</p> : null}
            <CancelBooking token={token} />
          </div>
        ) : !cancelled ? (
          <p className="mt-6 text-sm text-ink-muted">Termina prek spleta ni več mogoče odpovedati. Pokličite salon.</p>
        ) : null}
      </div>
      <Link href={`/book/${b.salonSlug}`} className="mt-6 block text-center font-medium text-accent">Nova rezervacija</Link>
    </Box>
  );
}

export default function ManageBookingPage(props: PageProps<"/book/manage">) {
  return (
    <Suspense fallback={<main className="mx-auto max-w-xl px-4 pt-10"><div className="h-60 animate-pulse rounded-card bg-line/60" /></main>}>
      <ManageContent {...props} />
    </Suspense>
  );
}
