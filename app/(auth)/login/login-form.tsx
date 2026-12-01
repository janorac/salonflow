"use client";
import { useActionState, useState } from "react";
import { Field, FormMessage, Input } from "@/components/ui/form";
import { SubmitButton } from "@/components/ui/submit-button";
import { signIn, signUp, type AuthState } from "./actions";

export function LoginForm() {
  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [signInState, signInAction] = useActionState<AuthState, FormData>(signIn, {});
  const [signUpState, signUpAction] = useActionState<AuthState, FormData>(signUp, {});
  const state = mode === "signin" ? signInState : signUpState;

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 rounded-control bg-canvas p-1" role="tablist" aria-label="Prijava ali registracija">
        {(["signin", "signup"] as const).map((m) => (
          <button
            key={m}
            type="button"
            role="tab"
            aria-selected={mode === m}
            onClick={() => setMode(m)}
            className={`h-11 rounded-lg text-sm font-medium transition-colors ${
              mode === m ? "bg-surface text-ink shadow-sm" : "text-ink-muted hover:text-ink"
            }`}
          >
            {m === "signin" ? "Prijava" : "Nov račun"}
          </button>
        ))}
      </div>

      <form action={mode === "signin" ? signInAction : signUpAction} className="space-y-5" noValidate>
        <Field label="E-pošta" htmlFor="email" error={state.fieldErrors?.email}>
          <Input
            id="email"
            name="email"
            type="email"
            autoComplete="email"
            inputMode="email"
            defaultValue={state.email}
            aria-invalid={Boolean(state.fieldErrors?.email)}
            required
          />
        </Field>
        <Field
          label="Geslo"
          htmlFor="password"
          error={state.fieldErrors?.password}
          hint={mode === "signup" ? "Vsaj 8 znakov." : undefined}
        >
          <Input
            id="password"
            name="password"
            type="password"
            autoComplete={mode === "signin" ? "current-password" : "new-password"}
            aria-invalid={Boolean(state.fieldErrors?.password)}
            required
          />
        </Field>

        <FormMessage>{state.error}</FormMessage>
        <FormMessage tone="info">{state.info}</FormMessage>

        <SubmitButton size="lg" block pendingText={mode === "signin" ? "Prijavljam …" : "Ustvarjam račun …"}>
          {mode === "signin" ? "Prijava" : "Ustvari račun"}
        </SubmitButton>
      </form>
    </div>
  );
}
