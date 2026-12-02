"use client";
import { useState } from "react";
import { Check, Copy } from "lucide-react";
import { ActionForm } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";
import { CheckboxRow, Select, Textarea } from "@/components/ui/controls";
import { Field, Input } from "@/components/ui/form";
import { TimeSelect } from "@/components/ui/time-select";
import { addBlockedTime, addScheduleException, saveBookingSettings, saveRetention, saveSalonProfile } from "./actions";

export function BookingLink({ url }: { url: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <code className="min-w-0 flex-1 truncate rounded-control bg-canvas px-4 py-3 text-sm">{url}</code>
      <Button
        variant="secondary"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(url);
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
          } catch {
            setCopied(false);
          }
        }}
      >
        {copied ? <><Check aria-hidden /> Kopirano</> : <><Copy aria-hidden /> Kopiraj</>}
      </Button>
    </div>
  );
}

export function SalonProfileForm({ initial, disabled }: {
  initial: { name: string; address: string; phone: string; email: string };
  disabled: boolean;
}) {
  return (
    <ActionForm action={saveSalonProfile} submitLabel="Shrani podatke" disabled={disabled}>
      {(s) => {
        const v = { ...initial, ...s.values };
        const fe = s.fieldErrors ?? {};
        return (
          <>
            <Field label="Ime salona" htmlFor="name" error={fe.name}>
              <Input id="name" name="name" defaultValue={v.name} aria-invalid={!!fe.name} />
            </Field>
            <Field label="Naslov" htmlFor="address" error={fe.address}>
              <Input id="address" name="address" defaultValue={v.address} autoComplete="street-address" />
            </Field>
            <div className="grid gap-5 sm:grid-cols-2">
              <Field label="Telefon salona" htmlFor="phone" error={fe.phone}>
                <Input id="phone" name="phone" type="tel" defaultValue={v.phone} aria-invalid={!!fe.phone} />
              </Field>
              <Field label="E-pošta salona" htmlFor="email" error={fe.email}>
                <Input id="email" name="email" type="email" defaultValue={v.email} aria-invalid={!!fe.email} />
              </Field>
            </div>
          </>
        );
      }}
    </ActionForm>
  );
}

const NOTICE_OPTIONS = [
  [0, "Takoj"], [30, "30 minut"], [60, "1 ura"], [120, "2 uri"], [240, "4 ure"], [720, "12 ur"], [1440, "1 dan"], [2880, "2 dni"],
] as const;
const INTERVAL_OPTIONS = [5, 10, 15, 20, 30, 60];
const REMINDER_OPTIONS = [[2, "2 uri"], [12, "12 ur"], [24, "24 ur (priporočeno)"], [48, "48 ur"]] as const;

export function BookingSettingsForm({ initial, disabled }: {
  initial: { minNotice: number; maxAdvance: number; slotInterval: number; reminderHours: number; bookingPageEnabled: boolean; privacyNotice: string };
  disabled: boolean;
}) {
  return (
    <ActionForm action={saveBookingSettings} submitLabel="Shrani nastavitve" disabled={disabled}>
      {(s) => {
        const v = s.values;
        const fe = s.fieldErrors ?? {};
        return (
          <>
            <CheckboxRow name="bookingPageEnabled" label="Spletno naročanje vklopljeno"
              description="Ko je izklopljeno, se stranke ne morejo naročiti prek povezave."
              defaultChecked={v ? v.bookingPageEnabled === "on" : initial.bookingPageEnabled} />
            <div className="grid gap-5 sm:grid-cols-2">
              <Field label="Najkasneje koliko prej se stranka lahko naroči" htmlFor="minNotice" error={fe.minNotice}>
                <Select key={`k-${v?.minNotice ?? String(initial.minNotice)}`} id="minNotice" name="minNotice" defaultValue={v?.minNotice ?? String(initial.minNotice)}>
                  {NOTICE_OPTIONS.map(([val, label]) => <option key={val} value={val}>{label}</option>)}
                  {!NOTICE_OPTIONS.some(([val]) => val === initial.minNotice) ? <option value={initial.minNotice}>{initial.minNotice} min</option> : null}
                </Select>
              </Field>
              <Field label="Koliko dni vnaprej" htmlFor="maxAdvance" error={fe.maxAdvance}>
                <Input id="maxAdvance" name="maxAdvance" type="number" inputMode="numeric" min={1} max={365}
                  defaultValue={v?.maxAdvance ?? String(initial.maxAdvance)} aria-invalid={!!fe.maxAdvance} />
              </Field>
              <Field label="Termini se začnejo na vsakih" htmlFor="slotInterval" error={fe.slotInterval}>
                <Select key={`k-${v?.slotInterval ?? String(initial.slotInterval)}`} id="slotInterval" name="slotInterval" defaultValue={v?.slotInterval ?? String(initial.slotInterval)}>
                  {INTERVAL_OPTIONS.map((m) => <option key={m} value={m}>{m} minut</option>)}
                </Select>
              </Field>
              <Field label="Opomnik stranki" htmlFor="reminderHours" error={fe.reminderHours}>
                <Select key={`k-${v?.reminderHours ?? String(initial.reminderHours)}`} id="reminderHours" name="reminderHours" defaultValue={v?.reminderHours ?? String(initial.reminderHours)}>
                  {REMINDER_OPTIONS.map(([h, label]) => <option key={h} value={h}>{label} pred terminom</option>)}
                  {!REMINDER_OPTIONS.some(([h]) => h === initial.reminderHours) ? <option value={initial.reminderHours}>{initial.reminderHours} ur</option> : null}
                </Select>
              </Field>
            </div>
            <Field label="Obvestilo o obdelavi osebnih podatkov" htmlFor="privacyNotice" error={fe.privacyNotice}
              hint="Prikaže se na obrazcu za naročanje. Če je prazno, se uporabi privzeto besedilo.">
              <Textarea id="privacyNotice" name="privacyNotice" rows={3} defaultValue={v?.privacyNotice ?? initial.privacyNotice} />
            </Field>
          </>
        );
      }}
    </ActionForm>
  );
}

const RETENTION_OPTIONS = [[12, "1 leto"], [24, "2 leti (priporočeno)"], [36, "3 leta"], [60, "5 let"], [120, "10 let"]] as const;

export function RetentionForm({ initial, disabled }: { initial: number; disabled: boolean }) {
  return (
    <ActionForm action={saveRetention} submitLabel="Shrani" disabled={disabled}>
      {(s) => {
        const v = s.values?.retentionMonths ?? String(initial);
        return (
          <Field label="Podatke stranke, ki ne pride več, odstrani po" htmlFor="retentionMonths" error={s.fieldErrors?.retentionMonths}
            hint="Šteje se od zadnjega termina. Ime, telefon, e-pošta in opombe se samodejno odstranijo; datumi, storitve in cene ostanejo za statistiko.">
            <Select key={`k-${v}`} id="retentionMonths" name="retentionMonths" defaultValue={v}>
              {RETENTION_OPTIONS.map(([m, label]) => <option key={m} value={m}>{label}</option>)}
              {!RETENTION_OPTIONS.some(([m]) => m === initial) ? <option value={initial}>{initial} mesecev</option> : null}
            </Select>
          </Field>
        );
      }}
    </ActionForm>
  );
}

export function ExceptionForm({ today }: { today: string }) {
  const [kind, setKind] = useState<"closed" | "special">("closed");
  return (
    <ActionForm action={addScheduleException} submitLabel="Dodaj" resetOnSuccess>
      {(s) => {
        const fe = s.fieldErrors ?? {};
        const v = s.values ?? {};
        return (
          <>
            <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Vrsta">
              {([["closed", "Zaprto (dopust, praznik)"], ["special", "Poseben delovni čas"]] as const).map(([k, label]) => (
                <label key={k} className="flex min-h-12 cursor-pointer items-center gap-3 rounded-control border border-line px-4 has-[:checked]:border-accent has-[:checked]:bg-accent-soft/50">
                  <input type="radio" name="kind" value={k} checked={kind === k} onChange={() => setKind(k)} className="size-5 accent-[var(--color-accent)]" />
                  <span className="text-sm font-medium">{label}</span>
                </label>
              ))}
            </div>
            <div className="grid gap-5 sm:grid-cols-2">
              <Field label={kind === "closed" ? "Od" : "Datum"} htmlFor="from" error={fe.from}>
                <Input id="from" name="from" type="date" min={today} defaultValue={v.from} aria-invalid={!!fe.from} />
              </Field>
              <Field label={kind === "closed" ? "Do (vključno)" : "Do datuma (neobvezno)"} htmlFor="to" error={fe.to}>
                <Input id="to" name="to" type="date" min={today} defaultValue={v.to} aria-invalid={!!fe.to} />
              </Field>
              {kind === "special" ? (
                <>
                  <Field label="Začetek" htmlFor="ex-start" error={fe.start}>
                    <TimeSelect key={`k-${v.start ?? "09:00"}`} id="ex-start" name="start" step={5} className="w-full tabular-nums" defaultValue={v.start ?? "09:00"} />
                  </Field>
                  <Field label="Konec" htmlFor="ex-end" error={fe.end}>
                    <TimeSelect key={`k-${v.end ?? "13:00"}`} id="ex-end" name="end" step={5} className="w-full tabular-nums" defaultValue={v.end ?? "13:00"} />
                  </Field>
                </>
              ) : null}
            </div>
            <Field label="Opomba (neobvezno)" htmlFor="ex-reason" error={fe.reason}>
              <Input id="ex-reason" name="reason" defaultValue={v.reason} placeholder={kind === "closed" ? "npr. Dopust" : "npr. Sobota pred prazniki"} />
            </Field>
          </>
        );
      }}
    </ActionForm>
  );
}

export function BlockedTimeForm({ today }: { today: string }) {
  return (
    <ActionForm action={addBlockedTime} submitLabel="Blokiraj čas" pendingLabel="Blokiram …" resetOnSuccess>
      {(s) => {
        const fe = s.fieldErrors ?? {};
        const v = s.values ?? {};
        return (
          <>
            <div className="grid gap-5 sm:grid-cols-3">
              <Field label="Datum" htmlFor="bl-date" error={fe.date}>
                <Input id="bl-date" name="date" type="date" min={today} defaultValue={v.date ?? today} aria-invalid={!!fe.date} />
              </Field>
              <Field label="Od" htmlFor="bl-start" error={fe.start}>
                <TimeSelect key={`k-${v.start ?? "12:00"}`} id="bl-start" name="start" step={5} className="w-full tabular-nums" defaultValue={v.start ?? "12:00"} aria-invalid={!!fe.start} />
              </Field>
              <Field label="Do" htmlFor="bl-end" error={fe.end}>
                <TimeSelect key={`k-${v.end ?? "13:00"}`} id="bl-end" name="end" step={5} className="w-full tabular-nums" defaultValue={v.end ?? "13:00"} aria-invalid={!!fe.end} />
              </Field>
            </div>
            <Field label="Razlog (neobvezno)" htmlFor="bl-reason" error={fe.reason}>
              <Input id="bl-reason" name="reason" defaultValue={v.reason} placeholder="npr. Kosilo, zdravnik" />
            </Field>
          </>
        );
      }}
    </ActionForm>
  );
}
