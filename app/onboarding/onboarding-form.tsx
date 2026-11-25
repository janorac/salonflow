"use client";
import { useActionState, useState } from "react";
import { Field, FormMessage, Input } from "@/components/ui/form";
import { SubmitButton } from "@/components/ui/submit-button";
import { slugify } from "@/lib/validation/common";
import { createSalon, type OnboardingState } from "./actions";

export function OnboardingForm({ bookingHost }: { bookingHost: string }) {
  const [state, action] = useActionState<OnboardingState, FormData>(createSalon, {});
  const [name, setName] = useState(state.values?.name ?? "");
  const [slug, setSlug] = useState(state.values?.slug ?? "");
  const [slugTouched, setSlugTouched] = useState(false);

  return (
    <form action={action} className="space-y-5" noValidate>
      <Field label="Ime salona" htmlFor="name" error={state.fieldErrors?.name}>
        <Input
          id="name"
          name="name"
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            if (!slugTouched) setSlug(slugify(e.target.value));
          }}
          placeholder="npr. Frizerstvo Marko"
          aria-invalid={Boolean(state.fieldErrors?.name)}
          required
        />
      </Field>
      <Field
        label="Povezava za naročanje"
        htmlFor="slug"
        error={state.fieldErrors?.slug}
        hint={`Stranke se bodo naročale na: ${bookingHost}/book/${slug || "vas-salon"}`}
      >
        <Input
          id="slug"
          name="slug"
          value={slug}
          onChange={(e) => {
            setSlugTouched(true);
            setSlug(e.target.value.toLowerCase());
          }}
          autoCapitalize="none"
          autoCorrect="off"
          aria-invalid={Boolean(state.fieldErrors?.slug)}
          required
        />
      </Field>
      <Field label="Vaše ime (prikazano strankam)" htmlFor="staffName" error={state.fieldErrors?.staffName}>
        <Input
          id="staffName"
          name="staffName"
          defaultValue={state.values?.staffName}
          placeholder="npr. Marko"
          aria-invalid={Boolean(state.fieldErrors?.staffName)}
          required
        />
      </Field>
      <FormMessage>{state.error}</FormMessage>
      <SubmitButton size="lg" block pendingText="Ustvarjam salon …">
        Ustvari salon
      </SubmitButton>
    </form>
  );
}
