"use client";
import { useEffect } from "react";
import { AlertTriangle, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";

/** Friendly error screen for the salon app (no technical details shown). */
export default function DashboardError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);
  return (
    <Card className="mx-auto mt-10 flex max-w-lg flex-col items-center py-12 text-center">
      <span className="mb-4 flex size-14 items-center justify-center rounded-card bg-warning-soft text-warning-ink">
        <AlertTriangle className="size-7" aria-hidden />
      </span>
      <h1 className="text-xl font-semibold">Nekaj je šlo narobe</h1>
      <p className="mt-2 text-ink-muted">Podatkov trenutno ni bilo mogoče naložiti. Vaši podatki so varni – poskusite znova.</p>
      {error.digest ? <p className="mt-2 text-xs text-ink-muted">Koda napake: {error.digest}</p> : null}
      <Button className="mt-6" onClick={reset}><RotateCcw aria-hidden /> Poskusi znova</Button>
    </Card>
  );
}
