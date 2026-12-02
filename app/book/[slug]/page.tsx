import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { headers } from "next/headers";
import { connection } from "next/server";
import { ChevronLeft, ChevronRight, Clock, MapPin, Phone } from "lucide-react";
import { LogoMark } from "@/components/brand/logo";
import { AvailabilityRefresher } from "@/components/booking/availability-refresher";
import { BookingForm } from "@/components/booking/booking-form";
import { checkRateLimits, clientIp } from "@/lib/api/rate-limit";
import { RATE_LIMITED_MESSAGE } from "@/lib/api/public";
import { addDays, isLocalDate, localDateOf } from "@/lib/availability";
import { getPublicAvailability, getPublicSalon, MAX_AVAILABILITY_DAYS, type PublicSalon } from "@/lib/booking/public";
import { createAdminClient } from "@/lib/supabase/admin";
import { cn } from "@/lib/utils/cn";
import { formatDuration, formatPrice, formatTime } from "@/lib/utils/format";

export const metadata: Metadata = { title: "Spletno naročanje" };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function href(slug: string, p: { service?: string; from?: string; date?: string; time?: string } = {}) {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(p)) if (v) q.set(k, v);
  const s = q.toString();
  return `/book/${slug}${s ? `?${s}` : ""}`;
}

function dateLabel(date: string, opts: Intl.DateTimeFormatOptions) {
  const [y, m, d] = date.split("-").map(Number);
  return new Intl.DateTimeFormat("sl-SI", { ...opts, timeZone: "UTC" }).format(new Date(Date.UTC(y, m - 1, d)));
}

function Shell({ salon, children }: { salon?: PublicSalon; children: React.ReactNode }) {
  return (
    <main className="mx-auto w-full max-w-xl px-4 pb-16 pt-6 sm:pt-10">
      {salon ? (
        <header className="mb-6">
          <p className="text-sm font-medium uppercase tracking-wide text-accent">Spletno naročanje</p>
          <h1 className="mt-1 text-[32px] font-bold leading-tight tracking-tight">{salon.name}</h1>
          <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm text-ink-muted">
            {salon.address ? <span className="inline-flex items-center gap-1.5"><MapPin className="size-4" aria-hidden />{salon.address}</span> : null}
            {salon.phone ? <a href={`tel:${salon.phone}`} className="inline-flex items-center gap-1.5 hover:text-ink"><Phone className="size-4" aria-hidden />{salon.phone}</a> : null}
          </div>
        </header>
      ) : null}
      {children}
      <p className="mt-10 flex items-center justify-center gap-2 text-xs text-ink-muted">
        <LogoMark size={18} className="drop-shadow-none" /> Naročanje omogoča Salončić
      </p>
    </main>
  );
}

function Steps({ step }: { step: 1 | 2 | 3 }) {
  const labels = ["Storitev", "Termin", "Podatki"];
  return (
    <ol className="mb-5 grid grid-cols-3 gap-2" aria-label="Koraki">
      {labels.map((label, i) => (
        <li key={label} aria-current={step === i + 1 ? "step" : undefined}
          className={cn("rounded-full px-3 py-1.5 text-center text-sm font-medium",
            step === i + 1 ? "bg-accent text-white" : step > i + 1 ? "bg-accent-soft text-accent" : "bg-surface text-ink-muted ring-1 ring-line")}>
          {i + 1}. {label}
        </li>
      ))}
    </ol>
  );
}

function Unavailable({ message }: { message: string }) {
  return (
    <Shell>
      <div className="rounded-card border border-line bg-surface p-8 text-center">
        <h1 className="text-xl font-semibold">Naročanje ni na voljo</h1>
        <p className="mt-2 text-ink-muted">{message}</p>
      </div>
    </Shell>
  );
}

async function BookingContent({ params, searchParams }: PageProps<"/book/[slug]">) {
  await connection();
  const { slug } = await params;
  const sp = await searchParams;
  const one = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : undefined);

  const supabase = createAdminClient();
  const limit = await checkRateLimits(supabase, [{ scope: "public_read", identifier: clientIp(await headers()) }]);
  if (!limit.allowed) return <Unavailable message={RATE_LIMITED_MESSAGE} />;

  const salonResult = await getPublicSalon({ supabase }, slug);
  if (!salonResult.ok) return <Unavailable message="Ta salon trenutno ne sprejema spletnih rezervacij. Pokličite salon." />;
  const salon = salonResult.data;
  const tz = salon.timezone;
  const now = new Date();
  const today = localDateOf(now.getTime(), tz);

  // ---------------------------------------------------------------- step 1: service
  const service = salon.services.find((s) => s.id === one("service") && UUID_RE.test(one("service")!));
  if (!service) {
    return (
      <Shell salon={salon}>
        <Steps step={1} />
        <h2 className="mb-3 text-lg font-semibold">Izberite storitev</h2>
        {salon.services.length === 0 ? (
          <p className="rounded-card bg-surface p-6 text-center text-ink-muted ring-1 ring-line">Salon trenutno nima storitev za spletno naročanje.</p>
        ) : (
          <ul className="space-y-3">
            {salon.services.map((s) => (
              <li key={s.id}>
                <Link href={href(slug, { service: s.id })} data-testid="service-option"
                  className="flex min-h-20 items-center gap-4 rounded-card border border-line bg-surface px-5 py-4 transition-colors hover:border-accent">
                  <span className="min-w-0 flex-1">
                    <span className="block text-lg font-medium">{s.name}</span>
                    {s.description ? <span className="block text-sm text-ink-muted">{s.description}</span> : null}
                    <span className="mt-1 inline-flex items-center gap-1.5 text-sm text-ink-muted"><Clock className="size-4" aria-hidden />{formatDuration(s.durationMinutes)}</span>
                  </span>
                  <span className="shrink-0 text-lg font-semibold tabular-nums">{formatPrice(s.priceCents)}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Shell>
    );
  }

  const from = isLocalDate(one("from")) && one("from")! >= today ? one("from")! : today;
  const availability = await getPublicAvailability({ supabase }, slug, { serviceId: service.id, from, days: MAX_AVAILABILITY_DAYS }, now);
  if (!availability.ok) return <Unavailable message={availability.error.message} />;
  const days = availability.data.days;
  const requestedDate = one("date");
  const selectedDate =
    (requestedDate && days.find((d) => d.date === requestedDate)?.date) ?? days.find((d) => d.slots.length > 0)?.date ?? days[0]?.date;
  const selectedDay = days.find((d) => d.date === selectedDate);
  const time = one("time");
  const chosenSlot = time ? selectedDay?.slots.find((s) => s.startAt === new Date(time).toISOString()) : undefined;
  const serviceSummary = (
    <div className="mb-5 flex items-center justify-between gap-3 rounded-card bg-surface px-5 py-4 ring-1 ring-line">
      <span>
        <span className="block font-medium">{service.name}</span>
        <span className="text-sm text-ink-muted">{formatDuration(service.durationMinutes)} · {formatPrice(service.priceCents)}</span>
      </span>
      <Link href={href(slug)} className="shrink-0 text-sm font-medium text-accent">Spremeni</Link>
    </div>
  );

  // ---------------------------------------------------------------- step 3: details
  if (chosenSlot && selectedDate) {
    const privacy =
      salon.privacyNotice ??
      `Vaše ime, priimek, telefonsko številko in (neobvezno) e-pošto ${salon.name} uporablja samo za izvedbo rezervacije ter obvestila o terminu (${salon.smsNotifications ? "e-pošta, SMS" : "e-pošta"}). Podatkov ne posredujemo tretjim osebam, razen ponudnikom za pošiljanje sporočil.`;
    return (
      <Shell salon={salon}>
        <Steps step={3} />
        {serviceSummary}
        <div className="mb-5 flex items-center justify-between gap-3 rounded-card bg-accent-soft px-5 py-4">
          <span>
            <span className="block font-semibold first-letter:uppercase">{dateLabel(selectedDate, { weekday: "long", day: "numeric", month: "long" })}</span>
            <span className="tabular-nums">ob {chosenSlot.localTime} (do {formatTime(chosenSlot.serviceEndAt, tz)})</span>
          </span>
          <Link href={href(slug, { service: service.id, from, date: selectedDate })} className="shrink-0 text-sm font-medium text-accent">Spremeni</Link>
        </div>
        <div className="rounded-card border border-line bg-surface p-5">
          <h2 className="mb-4 text-lg font-semibold">Vaši podatki</h2>
          <BookingForm
            slug={slug}
            serviceId={service.id}
            startAt={chosenSlot.startAt}
            privacyNotice={privacy}
            smsNotifications={salon.smsNotifications}
            changeTimeHref={href(slug, { service: service.id, from, date: selectedDate })}
          />
        </div>
      </Shell>
    );
  }

  // ---------------------------------------------------------------- step 2: date + time
  const prevFrom = addDays(from, -MAX_AVAILABILITY_DAYS);
  return (
    <Shell salon={salon}>
      <AvailabilityRefresher />
      <Steps step={2} />
      {serviceSummary}
      {time && !chosenSlot ? (
        <p className="mb-4 rounded-control bg-warning-soft px-4 py-3 text-sm" role="alert">Izbrani termin ni več prost. Izberite drugega.</p>
      ) : null}

      <div className="mb-2 flex items-center justify-between">
        <h2 className="text-lg font-semibold">Izberite dan</h2>
        <div className="flex gap-1">
          {from > today ? (
            <Link href={href(slug, { service: service.id, from: prevFrom < today ? today : prevFrom })} aria-label="Prejšnji dnevi"
              className="flex size-11 items-center justify-center rounded-control bg-surface ring-1 ring-line"><ChevronLeft className="size-5" aria-hidden /></Link>
          ) : null}
          <Link href={href(slug, { service: service.id, from: addDays(from, MAX_AVAILABILITY_DAYS) })} aria-label="Naslednji dnevi"
            className="flex size-11 items-center justify-center rounded-control bg-surface ring-1 ring-line"><ChevronRight className="size-5" aria-hidden /></Link>
        </div>
      </div>
      <ul className="-mx-4 mb-6 flex snap-x gap-2 overflow-x-auto px-4 pb-2" aria-label="Dnevi">
        {days.map((d) => {
          const free = d.slots.length > 0;
          const selected = d.date === selectedDate;
          const content = (
            <>
              <span className="text-xs uppercase">{dateLabel(d.date, { weekday: "short" })}</span>
              <span className="text-lg font-semibold tabular-nums">{dateLabel(d.date, { day: "numeric" })}</span>
              <span className="text-[11px]">{dateLabel(d.date, { month: "short" })}</span>
            </>
          );
          return (
            <li key={d.date} className="snap-start">
              {free ? (
                <Link href={href(slug, { service: service.id, from, date: d.date })} aria-current={selected ? "date" : undefined}
                  aria-label={`${dateLabel(d.date, { weekday: "long", day: "numeric", month: "long" })}, ${d.slots.length} prostih terminov`}
                  className={cn("flex h-20 w-16 flex-col items-center justify-center rounded-card ring-1",
                    selected ? "bg-accent text-white ring-accent" : "bg-surface ring-line hover:ring-accent")}>
                  {content}
                </Link>
              ) : (
                <span aria-label={`${dateLabel(d.date, { weekday: "long", day: "numeric", month: "long" })}, ni prostih terminov`}
                  className="flex h-20 w-16 flex-col items-center justify-center rounded-card bg-canvas text-ink-muted/60 ring-1 ring-line">
                  {content}
                </span>
              )}
            </li>
          );
        })}
      </ul>

      <h2 className="mb-3 text-lg font-semibold first-letter:uppercase">
        {selectedDate ? dateLabel(selectedDate, { weekday: "long", day: "numeric", month: "long" }) : "Prosti termini"}
      </h2>
      {selectedDay && selectedDay.slots.length > 0 ? (
        <ul className="grid grid-cols-3 gap-2 sm:grid-cols-4" aria-label="Prosti termini">
          {selectedDay.slots.map((s) => (
            <li key={s.startAt}>
              <Link href={href(slug, { service: service.id, from, date: selectedDate, time: s.startAt })} data-testid="slot"
                className="flex h-14 items-center justify-center rounded-control bg-surface text-lg font-medium tabular-nums ring-1 ring-line hover:bg-accent-soft hover:ring-accent">
                {s.localTime}
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <p className="rounded-card bg-surface p-6 text-center text-ink-muted ring-1 ring-line">
          V naslednjih {MAX_AVAILABILITY_DAYS} dneh ni prostih terminov. Poglejte naslednje dneve ali pokličite salon.
        </p>
      )}
    </Shell>
  );
}

export default function BookingPage(props: PageProps<"/book/[slug]">) {
  return (
    <Suspense fallback={<main className="mx-auto max-w-xl px-4 pt-10"><div className="h-40 animate-pulse rounded-card bg-line/60" /></main>}>
      <BookingContent {...props} />
    </Suspense>
  );
}
