"use client";
import { useActionState, type ReactNode } from "react";
import { FormMessage } from "./form";
import { SubmitButton } from "./submit-button";
import type { FormState } from "@/lib/actions/form-state";
import type { ButtonProps } from "./button";

type Action = (prev: FormState, formData: FormData) => Promise<FormState>;

/**
 * Generic form wrapper: renders children with the current state so fields can
 * show errors and keep entered values after a failed submit.
 */
export function ActionForm({
  action,
  submitLabel,
  pendingLabel = "Shranjujem …",
  disabled,
  resetOnSuccess,
  submitVariant,
  children,
}: {
  action: Action;
  submitLabel: string;
  pendingLabel?: string;
  disabled?: boolean;
  resetOnSuccess?: boolean;
  submitVariant?: ButtonProps["variant"];
  children?: (state: FormState) => ReactNode;
}) {
  const [state, formAction] = useActionState<FormState, FormData>(action, {});
  // keep values after errors; after success either keep (settings) or clear (add forms)
  const view: FormState = state.ok && resetOnSuccess ? { ...state, values: undefined } : state;
  return (
    <form action={formAction} className="space-y-5" noValidate>
      <fieldset disabled={disabled} className="space-y-5 disabled:opacity-60">
        {children?.(view)}
      </fieldset>
      <FormMessage>{state.error}</FormMessage>
      <FormMessage tone="info">{state.ok ? state.message : undefined}</FormMessage>
      {disabled ? null : <SubmitButton pendingText={pendingLabel} variant={submitVariant}>{submitLabel}</SubmitButton>}
    </form>
  );
}
