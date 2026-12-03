"use client";
import { useActionState, useEffect, useRef, useState, useTransition } from "react";
import { Search, UserPlus, X } from "lucide-react";
import {
  cancelAppointment,
  completeAppointment,
  createAppointment,
  searchCustomers,
  updateAppointment,
  type BookingFormState,
  type CustomerOption,
} from "@/app/(dashboard)/calendar/actions";
import { Button } from "@/components/ui/button";
import { LinkButton, Select, Textarea } from "@/components/ui/controls";
import { Field, FormMessage, Input } from "@/components/ui/form";
import { SubmitButton } from "@/components/ui/submit-button";
import { TimeSelect } from "@/components/ui/time-select";
import type { FormState } from "@/lib/actions/form-state";
import { cn } from "@/lib/utils/cn";
import { formatPhone, formatPrice } from "@/lib/utils/format";

export interface ServiceOption {
  id: string;
  name: string;
  durationMinutes: number;
  bufferMinutes: number;
  priceCents: number;
}

function ServiceSelect({ services, defaultValue, error }: { services: ServiceOption[]; defaultValue?: string; error?: string }) {
  return (
    <Field label="Storitev" htmlFor="serviceId" error={error}>
      <Select id="serviceId" name="serviceId" defaultValue={defaultValue ?? services[0]?.id} aria-invalid={!!error}>
        {services.map((s) => (
          <option key={s.id} value={s.id}>
            {s.name} · {s.durationMinutes} min{s.bufferMinutes ? ` (+${s.bufferMinutes} varnostni čas)` : ""} · {formatPrice(s.priceCents)}
          </option>
        ))}
      </Select>
    </Field>
  );
}

/** Shown when the server says the slot is outside working hours. */
function OutsideHoursConfirm({ state }: { state: BookingFormState }) {
  if (!state.needsConfirm) return null;
  return (
    <label className="flex cursor-pointer items-start gap-3 rounded-control border border-warning bg-warning-soft p-4">
      <input type="checkbox" name="allowOutside" className="mt-0.5 size-5 accent-[var(--color-accent)]" />
      <span className="text-sm font-medium">Da, rezerviraj izven delovnega časa</span>
    </label>
  );
}

// --------------------------------------------------------------------------- customer picker
function CustomerPicker({
  initial,
  error,
  values,
}: {
  initial: CustomerOption | null;
  error?: string;
  values?: Record<string, string>;
}) {
  const [mode, setMode] = useState<"existing" | "new">((values?.customerMode as "existing" | "new") ?? "existing");
  const [selected, setSelected] = useState<CustomerOption | null>(initial);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<CustomerOption[]>([]);
  const [searching, startSearch] = useTransition();
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (timer.current) clearTimeout(timer.current);
    if (query.trim().length < 2) return;
    timer.current = setTimeout(() => {
      startSearch(async () => setResults(await searchCustomers(query)));
    }, 250);
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [query]);

  return (
    <fieldset className="space-y-3">
      <legend className="mb-1.5 text-sm font-medium">Stranka</legend>
      <input type="hidden" name="customerMode" value={mode} />
      <input type="hidden" name="customerId" value={mode === "existing" ? (selected?.id ?? "") : ""} />

      {mode === "existing" ? (
        selected ? (
          <div className="flex items-center justify-between gap-3 rounded-control border border-accent bg-accent-soft/60 px-4 py-3">
            <span>
              <span className="block font-medium">{selected.name}</span>
              {selected.phone ? <span className="block text-sm text-ink-muted">{formatPhone(selected.phone)}</span> : null}
            </span>
            <Button variant="ghost" size="sm" onClick={() => setSelected(null)} aria-label="Zamenjaj stranko"><X aria-hidden /></Button>
          </div>
        ) : (
          <div className="space-y-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3.5 top-1/2 size-5 -translate-y-1/2 text-ink-muted" aria-hidden />
              <Input
                aria-label="Poišči stranko po imenu ali telefonu"
                placeholder="Ime ali telefon"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  if (e.target.value.trim().length < 2) setResults([]);
                }}
                className="pl-11"
                autoComplete="off"
                aria-invalid={!!error}
              />
            </div>
            {query.trim().length >= 2 ? (
              <ul className="max-h-60 divide-y divide-line overflow-y-auto rounded-control border border-line" aria-busy={searching}>
                {results.map((c) => (
                  <li key={c.id}>
                    <button type="button" onClick={() => setSelected(c)} className="flex min-h-12 w-full items-center justify-between gap-3 px-4 py-2 text-left hover:bg-canvas">
                      <span className="font-medium">{c.name}</span>
                      <span className="text-sm text-ink-muted">{formatPhone(c.phone)}</span>
                    </button>
                  </li>
                ))}
                {!searching && results.length === 0 ? <li className="px-4 py-3 text-sm text-ink-muted">Ni zadetkov.</li> : null}
              </ul>
            ) : null}
            {error ? <p className="text-sm text-danger" role="alert">{error}</p> : null}
          </div>
        )
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Ime" htmlFor="firstName">
            <Input id="firstName" name="firstName" defaultValue={values?.firstName} autoComplete="off" />
          </Field>
          <Field label="Priimek" htmlFor="lastName">
            <Input id="lastName" name="lastName" defaultValue={values?.lastName} autoComplete="off" />
          </Field>
          <div className="sm:col-span-2">
            <Field label="Telefon" htmlFor="phone" hint="Za potrditev in opomnik po SMS.">
              <Input id="phone" name="phone" type="tel" inputMode="tel" defaultValue={values?.phone} />
            </Field>
          </div>
        </div>
      )}

      <Button variant="ghost" size="sm" onClick={() => setMode(mode === "existing" ? "new" : "existing")}>
        {mode === "existing" ? <><UserPlus aria-hidden /> Nova stranka</> : "Izberi obstoječo stranko"}
      </Button>
    </fieldset>
  );
}

// --------------------------------------------------------------------------- new appointment
export function NewAppointmentForm({
  services,
  date,
  time,
  view,
  initialCustomer,
}: {
  services: ServiceOption[];
  date: string;
  time: string;
  view: string;
  initialCustomer: CustomerOption | null;
}) {
  const [state, action] = useActionState<BookingFormState, FormData>(createAppointment, {});
  // one key per opened form: a double click or retry can never create two appointments
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  const v = state.values ?? {};
  const fe = state.fieldErrors ?? {};

  if (services.length === 0) {
    return (
      <div className="space-y-4">
        <p className="text-ink-muted">Za rezervacijo potrebujete vsaj eno storitev (npr. Moško striženje, 30 min).</p>
        <LinkButton href="/services/new" size="lg">Dodaj storitev</LinkButton>
      </div>
    );
  }

  return (
    <form action={action} className="space-y-4" noValidate>
      <input type="hidden" name="idempotencyKey" value={idempotencyKey} />
      <input type="hidden" name="view" value={view} />
      <CustomerPicker initial={initialCustomer} error={fe.customerId ?? fe.firstName ?? fe.phone} values={state.values} />
      <ServiceSelect key={`svc-${v.serviceId ?? ""}`} services={services} defaultValue={v.serviceId} error={fe.serviceId} />
      <p className="-mt-2 text-xs text-ink-muted">Če ima stranka posebne nastavitve, se trajanje prilagodi samodejno.</p>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Datum" htmlFor="date" error={fe.date}>
          <Input id="date" name="date" type="date" defaultValue={v.date ?? date} />
        </Field>
        <Field label="Ura" htmlFor="time" error={fe.time}>
          <TimeSelect key={`t-${v.time ?? time}`} id="time" name="time" step={5} className="w-full tabular-nums" defaultValue={v.time ?? time} />
        </Field>
      </div>
      <fieldset>
        <legend className="mb-1.5 text-sm font-medium">Kako se je naročila</legend>
        <div className="grid grid-cols-2 gap-2">
          {([["manual", "Osebno"], ["phone", "Po telefonu"]] as const).map(([val, label]) => (
            <label key={val} className="flex min-h-12 cursor-pointer items-center gap-3 rounded-control border border-line px-4 has-[:checked]:border-accent has-[:checked]:bg-accent-soft/50">
              <input type="radio" name="source" value={val} defaultChecked={(v.source ?? "manual") === val} className="size-5 accent-[var(--color-accent)]" />
              <span className="text-sm font-medium">{label}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <Field label="Opomba (neobvezno)" htmlFor="note">
        <Textarea id="note" name="note" rows={2} defaultValue={v.note} />
      </Field>
      <OutsideHoursConfirm state={state} />
      <FormMessage>{state.error}</FormMessage>
      <SubmitButton size="lg" block pendingText="Shranjujem …">Shrani rezervacijo</SubmitButton>
    </form>
  );
}

// --------------------------------------------------------------------------- edit / move
export function EditAppointmentForm({
  id,
  services,
  serviceId,
  date,
  time,
  note,
  view,
}: {
  id: string;
  services: ServiceOption[];
  serviceId: string;
  date: string;
  time: string;
  note: string;
  view: string;
}) {
  const [state, action] = useActionState<BookingFormState, FormData>(updateAppointment, {});
  const v = state.values ?? {};
  const fe = state.fieldErrors ?? {};
  return (
    <form action={action} className="space-y-4" noValidate>
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="view" value={view} />
      <div className="grid grid-cols-2 gap-3">
        <Field label="Datum" htmlFor="edit-date" error={fe.date}>
          <Input id="edit-date" name="date" type="date" defaultValue={v.date ?? date} />
        </Field>
        <Field label="Ura" htmlFor="edit-time" error={fe.time}>
          <TimeSelect key={`t-${v.time ?? time}`} id="edit-time" name="time" step={5} className="w-full tabular-nums" defaultValue={v.time ?? time} />
        </Field>
      </div>
      <ServiceSelect key={`svc-${v.serviceId ?? serviceId}`} services={services} defaultValue={v.serviceId ?? serviceId} error={fe.serviceId} />
      <p className="-mt-2 text-xs text-ink-muted">Pri isti storitvi ostanejo trajanje in cena, kot sta bila ob rezervaciji.</p>
      <Field label="Opomba" htmlFor="edit-note">
        <Textarea id="edit-note" name="note" rows={2} defaultValue={v.note ?? note} />
      </Field>
      <label className="flex cursor-pointer items-center gap-3">
        <input type="checkbox" name="notify" defaultChecked={state.values ? state.values.notify === "on" : true} className="size-5 accent-[var(--color-accent)]" />
        <span className="text-sm">Obvesti stranko o spremembi (SMS / e-pošta)</span>
      </label>
      <OutsideHoursConfirm state={state} />
      <FormMessage>{state.error}</FormMessage>
      <SubmitButton size="lg" block pendingText="Shranjujem …">Shrani spremembe</SubmitButton>
    </form>
  );
}

// --------------------------------------------------------------------------- complete
export function CompleteForm({ id, date, startTime, endTime, price }: { id: string; date: string; startTime: string; endTime: string; price: string }) {
  const [state, action] = useActionState<FormState, FormData>(completeAppointment, {});
  const fe = state.fieldErrors ?? {};
  if (state.ok) return <FormMessage tone="info">{state.message}</FormMessage>;
  return (
    <form action={action} className="space-y-3" noValidate>
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="date" value={date} />
      <div className="grid grid-cols-3 gap-3">
        <Field label="Začetek" htmlFor="c-start" error={fe.startTime}>
          <TimeSelect key={`s-${state.values?.startTime ?? startTime}`} id="c-start" name="startTime" step={5} className="w-full tabular-nums" defaultValue={state.values?.startTime ?? startTime} />
        </Field>
        <Field label="Konec" htmlFor="c-end" error={fe.endTime}>
          <TimeSelect key={`e-${state.values?.endTime ?? endTime}`} id="c-end" name="endTime" step={5} className="w-full tabular-nums" defaultValue={state.values?.endTime ?? endTime} />
        </Field>
        <Field label="Cena (€)" htmlFor="c-price" error={fe.price}>
          <Input id="c-price" name="price" inputMode="decimal" defaultValue={state.values?.price ?? price} />
        </Field>
      </div>
      <FormMessage>{state.error}</FormMessage>
      <SubmitButton block pendingText="Shranjujem …">Zaključi obisk</SubmitButton>
    </form>
  );
}

// --------------------------------------------------------------------------- cancel (two steps)
export function CancelForm({ id, hasContact }: { id: string; hasContact: boolean }) {
  const [state, action] = useActionState<FormState, FormData>(cancelAppointment, {});
  const [confirming, setConfirming] = useState(false);
  if (state.ok) return <FormMessage tone="info">{state.message}</FormMessage>;
  if (!confirming) {
    return (
      <Button variant="secondary" block className="text-danger" onClick={() => setConfirming(true)}>
        Odpovej termin
      </Button>
    );
  }
  return (
    <form action={action} className={cn("space-y-3 rounded-control border border-danger/40 bg-danger-soft/40 p-4")}>
      <input type="hidden" name="id" value={id} />
      <p className="font-medium">Res odpovem ta termin?</p>
      {hasContact ? (
        <label className="flex cursor-pointer items-center gap-3">
          <input type="checkbox" name="notify" defaultChecked className="size-5 accent-[var(--color-accent)]" />
          <span className="text-sm">Obvesti stranko o odpovedi</span>
        </label>
      ) : null}
      <FormMessage>{state.error}</FormMessage>
      <div className="flex gap-2">
        <SubmitButton variant="danger" pendingText="Odpovedujem …">Da, odpovej</SubmitButton>
        <Button variant="ghost" onClick={() => setConfirming(false)}>Ne</Button>
      </div>
    </form>
  );
}
