"use client";
import { useActionState, useState } from "react";
import { cancelBookingAction } from "@/app/book/actions";
import { Button } from "@/components/ui/button";
import { FormMessage } from "@/components/ui/form";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/actions/form-state";

/** Two-step cancel (a POST – opening the link alone never cancels anything). */
export function CancelBooking({ token }: { token: string }) {
  const [state, action] = useActionState<FormState, FormData>(cancelBookingAction.bind(null, token), {});
  const [confirming, setConfirming] = useState(false);
  if (state.ok) return <FormMessage tone="info">{state.message}</FormMessage>;
  if (!confirming) {
    return (
      <Button variant="secondary" size="lg" block className="text-danger" onClick={() => setConfirming(true)}>
        Odpovej termin
      </Button>
    );
  }
  return (
    <form action={action} className="space-y-3 rounded-card border border-danger/40 bg-danger-soft/40 p-4">
      <p className="font-medium">Res želite odpovedati ta termin?</p>
      <FormMessage>{state.error}</FormMessage>
      <div className="grid grid-cols-2 gap-2">
        <SubmitButton variant="danger" size="lg" pendingText="Odpovedujem …">Da, odpovej</SubmitButton>
        <Button variant="ghost" size="lg" onClick={() => setConfirming(false)}>Ne</Button>
      </div>
    </form>
  );
}
