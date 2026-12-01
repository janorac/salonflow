import type { LucideIcon } from "lucide-react";
import { Card } from "@/components/ui/card";

/** Honest empty state for modules scheduled in a later development phase. */
export function ModulePending({ title, phase, description, icon: Icon }: {
  title: string;
  phase: number;
  description: string;
  icon: LucideIcon;
}) {
  return (
    <div className="space-y-6">
      <h1 className="text-3xl font-semibold tracking-tight">{title}</h1>
      <Card className="flex flex-col items-center py-14 text-center">
        <span className="mb-4 flex size-14 items-center justify-center rounded-card bg-accent-soft text-accent">
          <Icon className="size-7" aria-hidden />
        </span>
        <p className="max-w-md text-ink-muted">{description}</p>
        <p className="mt-3 text-sm text-ink-muted">V razvoju – faza {phase}.</p>
      </Card>
    </div>
  );
}
