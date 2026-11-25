"use client";
import { useActionState } from "react";
import { Field, FormMessage, Input } from "@/components/ui/form";
import { CheckboxRow, LinkButton, Textarea } from "@/components/ui/controls";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/actions/form-state";
import { saveService } from "./actions";

export interface ServiceFormValues {
  id: string | null;
  name: string;
  description: string;
  price: string;
  duration: string;
  buffer: string;
  isBookableOnline: boolean;
  isActive: boolean;
}

export function ServiceForm({ initial }: { initial: ServiceFormValues }) {
  const [state, action] = useActionState<FormState, FormData>(saveService.bind(null, initial.id), {});
  const v = { ...initial, ...state.values };
  const fe = state.fieldErrors ?? {};
  // after a failed submit React resets the form to defaults -> keep what the user entered
  const checked = (name: "isBookableOnline" | "isActive") => (state.values ? state.values[name] === "on" : initial[name]);

  return (
    <form action={action} className="space-y-5" noValidate>
      <Field label="Ime storitve" htmlFor="name" error={fe.name}>
        <Input id="name" name="name" defaultValue={v.name} placeholder="npr. Moško striženje" aria-invalid={!!fe.name} required />
      </Field>
      <Field label="Opis (neobvezno)" htmlFor="description" error={fe.description} hint="Stranke ga vidijo pri naročanju.">
        <Textarea id="description" name="description" defaultValue={v.description} rows={3} />
      </Field>

      <div className="grid gap-5 sm:grid-cols-3">
        <Field label="Cena (€)" htmlFor="price" error={fe.price}>
          <Input id="price" name="price" inputMode="decimal" defaultValue={v.price} placeholder="18,00" aria-invalid={!!fe.price} />
        </Field>
        <Field label="Trajanje (min)" htmlFor="duration" error={fe.duration}>
          <Input id="duration" name="duration" type="number" inputMode="numeric" min={5} max={600} step={5}
            defaultValue={v.duration} aria-invalid={!!fe.duration} />
        </Field>
        <Field label="Varnostni čas (min)" htmlFor="buffer" error={fe.buffer} hint="Dodatni čas za pospravljanje. Stranka ga ne vidi.">
          <Input id="buffer" name="buffer" type="number" inputMode="numeric" min={0} max={120} step={5}
            defaultValue={v.buffer} aria-invalid={!!fe.buffer} />
        </Field>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <CheckboxRow name="isBookableOnline" label="Spletno naročanje" description="Stranke lahko to storitev izberejo same."
          defaultChecked={checked("isBookableOnline")} />
        <CheckboxRow name="isActive" label="Aktivna" description="Neaktivne storitve se ne prikazujejo nikjer."
          defaultChecked={checked("isActive")} />
      </div>

      <FormMessage>{state.error}</FormMessage>
      <div className="flex flex-wrap gap-3">
        <SubmitButton size="lg" pendingText="Shranjujem …">Shrani storitev</SubmitButton>
        <LinkButton href="/services" variant="secondary" size="lg">Prekliči</LinkButton>
      </div>
    </form>
  );
}
