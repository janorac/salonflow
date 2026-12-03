import type { LucideIcon } from "lucide-react";
import { Card } from "@/components/ui/card";

/** Honest empty state for modules scheduled in a later development phase. */
export function ModulePending({ title, description, icon: Icon }: {
  title: string;
  description: string;
  icon: LucideIcon;
}) {
  return (
    <div className="space-y-6">
      <h1 className="text-page-title">{title}</h1>
      <Card className="flex flex-col items-center py-14 text-center">
        <span className="mb-4 flex size-14 items-center justify-center rounded-card bg-accent-soft text-accent">
          <Icon className="size-7" aria-hidden />
        </span>
        <p className="max-w-md text-ink-muted">{description}</p>
        <span className="mt-4 rounded-full bg-canvas px-3 py-1 text-sm font-medium text-ink-muted">Kmalu</span>
      </Card>
    </div>
  );
}
