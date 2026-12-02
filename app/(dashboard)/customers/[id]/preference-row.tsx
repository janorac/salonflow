"use client";
import { useActionState } from "react";
import { Lightbulb } from "lucide-react";
import { Badge } from "@/components/ui/controls";
import { Input } from "@/components/ui/form";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/actions/form-state";
import { durationSuggestion } from "@/lib/customers/suggestion";
import { savePreference } from "../actions";

export interface PreferenceRowProps {
  customerId: string;
  serviceId: string;
  serviceName: string;
  defaultDuration: number;
  defaultBuffer: number;
  customDuration: number | null;
  customBuffer: number | null;
  visitCount: number;
  avgActual: number | null;
}

export function PreferenceRow(p: PreferenceRowProps) {
  const [state, action] = useActionState<FormState, FormData>(savePreference, {});
  const [resetState, resetAction] = useActionState<FormState, FormData>(savePreference, {});
  const suggestion = durationSuggestion(p);
  const isCustom = p.customDuration !== null || p.customBuffer !== null;
  const message = state.error ?? resetState.error ?? state.message ?? resetState.message;

  return (
    <li className="space-y-3 py-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="flex items-center gap-2 font-medium">{p.serviceName}{isCustom ? <Badge tone="accent">Posebno</Badge> : null}</p>
        <p className="text-sm text-ink-muted">
          Privzeto {p.defaultDuration} min{p.defaultBuffer ? ` + ${p.defaultBuffer} min` : ""}
          {p.visitCount > 0 && p.avgActual !== null ? ` · dejansko povprečno ${p.avgActual} min (${p.visitCount}×)` : ""}
        </p>
      </div>

      <form action={action} className="flex flex-wrap items-end gap-3">
        <input type="hidden" name="customerId" value={p.customerId} />
        <input type="hidden" name="serviceId" value={p.serviceId} />
        <label className="w-36">
          <span className="mb-1 block text-sm text-ink-muted">Trajanje (min)</span>
          <Input name="duration" type="number" inputMode="numeric" min={5} max={600} step={5}
            defaultValue={p.customDuration ?? ""} placeholder={String(p.defaultDuration)} />
        </label>
        <label className="w-36">
          <span className="mb-1 block text-sm text-ink-muted">Varnostni čas</span>
          <Input name="buffer" type="number" inputMode="numeric" min={0} max={120} step={5}
            defaultValue={p.customBuffer ?? ""} placeholder={String(p.defaultBuffer)} />
        </label>
        <SubmitButton variant="secondary" pendingText="…">Shrani</SubmitButton>
      </form>

      <div className="flex flex-wrap items-center gap-3">
        {isCustom ? (
          <form action={resetAction}>
            <input type="hidden" name="customerId" value={p.customerId} />
            <input type="hidden" name="serviceId" value={p.serviceId} />
            <input type="hidden" name="duration" value="" />
            <input type="hidden" name="buffer" value="" />
            <SubmitButton variant="ghost" size="sm" pendingText="…">Ponastavi na privzeto</SubmitButton>
          </form>
        ) : null}
        {suggestion !== null ? (
          <form action={action} className="flex flex-wrap items-center gap-2 rounded-control bg-warning-soft px-3 py-2 text-sm">
            <Lightbulb className="size-4 text-warning-ink" aria-hidden />
            <span>Predlog: {suggestion} min glede na zadnje obiske.</span>
            <input type="hidden" name="customerId" value={p.customerId} />
            <input type="hidden" name="serviceId" value={p.serviceId} />
            <input type="hidden" name="duration" value={suggestion} />
            <input type="hidden" name="buffer" value={p.customBuffer ?? ""} />
            <SubmitButton size="sm" pendingText="…">Uporabi {suggestion} min</SubmitButton>
          </form>
        ) : null}
        {message ? (
          <span role="status" className={`text-sm ${state.error || resetState.error ? "text-danger" : "text-accent"}`}>{message}</span>
        ) : null}
      </div>
    </li>
  );
}
