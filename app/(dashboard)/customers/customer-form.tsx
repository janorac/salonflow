"use client";
import { useActionState } from "react";
import { Field, FormMessage, Input } from "@/components/ui/form";
import { LinkButton, Textarea } from "@/components/ui/controls";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/actions/form-state";
import { saveCustomer } from "./actions";

export interface CustomerFormValues {
  id: string | null;
  firstName: string;
  lastName: string;
  phone: string;
  email: string;
  notes: string;
}

export function CustomerForm({ initial, cancelHref }: { initial: CustomerFormValues; cancelHref: string }) {
  const [state, action] = useActionState<FormState, FormData>(saveCustomer.bind(null, initial.id), {});
  const v = { ...initial, ...state.values };
  const fe = state.fieldErrors ?? {};

  return (
    <form action={action} className="space-y-5" noValidate>
      <div className="grid gap-5 sm:grid-cols-2">
        <Field label="Ime" htmlFor="firstName" error={fe.firstName}>
          <Input id="firstName" name="firstName" defaultValue={v.firstName} autoComplete="off" aria-invalid={!!fe.firstName} required />
        </Field>
        <Field label="Priimek" htmlFor="lastName" error={fe.lastName}>
          <Input id="lastName" name="lastName" defaultValue={v.lastName} autoComplete="off" />
        </Field>
        <Field label="Telefon" htmlFor="phone" error={fe.phone} hint="npr. 041 123 456">
          <Input id="phone" name="phone" type="tel" inputMode="tel" defaultValue={v.phone} aria-invalid={!!fe.phone} />
        </Field>
        <Field label="E-pošta (neobvezno)" htmlFor="email" error={fe.email}>
          <Input id="email" name="email" type="email" inputMode="email" defaultValue={v.email} aria-invalid={!!fe.email} />
        </Field>
      </div>
      <Field label="Zasebne opombe" htmlFor="notes" error={fe.notes} hint="Vidite jih samo vi, stranka nikoli.">
        <Textarea id="notes" name="notes" defaultValue={v.notes} rows={4} placeholder="npr. številka barve, želje, posebnosti" />
      </Field>
      <FormMessage>{state.error}</FormMessage>
      <div className="flex flex-wrap gap-3">
        <SubmitButton size="lg" pendingText="Shranjujem …">Shrani stranko</SubmitButton>
        <LinkButton href={cancelHref} variant="secondary" size="lg">Prekliči</LinkButton>
      </div>
    </form>
  );
}
