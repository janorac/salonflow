"use client";
import { useActionState, useState } from "react";
import Link from "next/link";
import { CheckCircle2 } from "lucide-react";
import { createBookingAction, type PublicBookingFormState } from "@/app/book/actions";
import { Textarea } from "@/components/ui/controls";
import { Field, FormMessage, Input } from "@/components/ui/form";
import { SubmitButton } from "@/components/ui/submit-button";

export function BookingForm({
  slug,
  serviceId,
  startAt,
  privacyNotice,
  smsNotifications = false,
  changeTimeHref,
}: {
  slug: string;
  serviceId: string;
  startAt: string;
  privacyNotice: string;
  /** the salon sends SMS; otherwise confirmations and reminders go by e-mail only */
  smsNotifications?: boolean;
  changeTimeHref: string;
}) {
  const [state, action] = useActionState<PublicBookingFormState, FormData>(createBookingAction.bind(null, slug), {});
  // one key per opened form: double taps / retries never create two bookings
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  const v = state.values ?? {};
  const fe = state.fieldErrors ?? {};

  if (state.confirmed) {
    return (
      <div className="rounded-card bg-accent-soft p-5 text-center" role="status">
        <CheckCircle2 className="mx-auto mb-2 size-8 text-accent" aria-hidden />
        <p className="text-lg font-semibold">Rezervacija je že potrjena.</p>
        <p className="mt-1 text-sm text-ink-muted">Povezavo za odpoved boste prejeli v potrditvenem sporočilu.</p>
      </div>
    );
  }

  return (
    <form action={action} className="space-y-4" noValidate>
      <input type="hidden" name="serviceId" value={serviceId} />
      <input type="hidden" name="startAt" value={startAt} />
      <input type="hidden" name="idempotencyKey" value={idempotencyKey} />
      {/* honeypot for bots – invisible for people and assistive technology */}
      <div aria-hidden="true" className="absolute -left-[9999px] h-px w-px overflow-hidden">
        <label>
          Spletna stran
          <input type="text" name="website" tabIndex={-1} autoComplete="off" defaultValue="" />
        </label>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <Field label="Ime" htmlFor="firstName" error={fe.firstName}>
          <Input id="firstName" name="firstName" autoComplete="given-name" defaultValue={v.firstName} aria-invalid={!!fe.firstName} required />
        </Field>
        <Field label="Priimek" htmlFor="lastName" error={fe.lastName}>
          <Input id="lastName" name="lastName" autoComplete="family-name" defaultValue={v.lastName} aria-invalid={!!fe.lastName} required />
        </Field>
      </div>
      <Field label="Telefonska številka" htmlFor="phone" error={fe.phone}
        hint={smsNotifications ? "Na to številko prejmete potrditev in opomnik (SMS)." : "Salon vas pokliče, če bi bilo treba termin spremeniti."}>
        <Input id="phone" name="phone" type="tel" inputMode="tel" autoComplete="tel" placeholder="041 123 456"
          defaultValue={v.phone} aria-invalid={!!fe.phone} required />
      </Field>
      <Field label={smsNotifications ? "E-pošta (neobvezno)" : "E-pošta (priporočeno)"} htmlFor="email" error={fe.email}
        hint={smsNotifications ? "Potrditev in opomnik prejmete tudi po e-pošti." : "Na e-pošto prejmete potrditev in opomnik pred terminom."}>
        <Input id="email" name="email" type="email" inputMode="email" autoComplete="email" defaultValue={v.email} aria-invalid={!!fe.email} />
      </Field>
      <Field label="Sporočilo za frizerja (neobvezno)" htmlFor="note" error={fe.note}>
        <Textarea id="note" name="note" rows={2} defaultValue={v.note} />
      </Field>

      <div className="rounded-control bg-canvas p-4 text-sm text-ink-muted">{privacyNotice}</div>
      <label className="flex cursor-pointer items-start gap-3">
        <input type="checkbox" name="privacyAccepted" defaultChecked={v.privacyAccepted === "on"}
          aria-invalid={!!fe.privacyAccepted} className="mt-0.5 size-5 shrink-0 accent-[var(--color-accent)]" />
        <span className="text-sm">Prebral(-a) sem obvestilo o obdelavi osebnih podatkov.</span>
      </label>
      {fe.privacyAccepted ? <p className="-mt-2 text-sm text-danger" role="alert">{fe.privacyAccepted}</p> : null}
      <label className="flex cursor-pointer items-start gap-3">
        <input type="checkbox" name="marketingConsent" defaultChecked={v.marketingConsent === "on"} className="mt-0.5 size-5 shrink-0 accent-[var(--color-accent)]" />
        <span className="text-sm text-ink-muted">Želim prejemati obvestila o akcijah salona (neobvezno).</span>
      </label>

      <FormMessage>{state.error}</FormMessage>
      {state.conflict ? (
        <Link href={changeTimeHref} className="block text-center font-medium text-accent underline">Izberi drug termin</Link>
      ) : null}
      <SubmitButton size="lg" block pendingText="Potrjujem …">Potrdi rezervacijo</SubmitButton>
    </form>
  );
}
