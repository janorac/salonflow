import Link from "next/link";
import { Check, ChevronRight } from "lucide-react";
import { Card, CardTitle } from "@/components/ui/card";
import type { SetupProgress } from "@/lib/admin/dashboard";
import { cn } from "@/lib/utils/cn";

export function SetupChecklist({ progress, newBookingHref }: { progress: SetupProgress; newBookingHref: string }) {
  if (progress.hasServices && progress.hasAppointments) return null;
  const steps = [
    { done: progress.hasServices, title: "Dodajte svoje storitve", hint: "Ime, cena in trajanje – npr. Moško striženje, 30 min.", href: "/services/new" },
    {
      done: false,
      title: "Preverite delovni čas",
      hint: "Nastavljen je pon.–pet. 8.00–16.00. Spremenite ga in dodajte odmor ali dopust.",
      href: "/settings/schedule",
    },
    { done: progress.hasAppointments, title: "Vpišite prvo rezervacijo", hint: "Kliknite prost termin v koledarju.", href: newBookingHref },
    { done: false, title: "Delite povezavo za naročanje", hint: "Stranke se naročijo same – brez registracije.", href: "/settings" },
  ];
  return (
    <Card aria-labelledby="setup-title">
      <CardTitle id="setup-title" className="mb-1">Prvi koraki</CardTitle>
      <p className="mb-4 text-ink-muted">Štirje kratki koraki in Salončić je pripravljen za vaše stranke.</p>
      <ol className="divide-y divide-line">
        {steps.map((s, i) => (
          <li key={s.title}>
            <Link href={s.href} className="-mx-3 flex items-center gap-4 rounded-control px-3 py-3 hover:bg-canvas">
              <span
                className={cn(
                  "flex size-9 shrink-0 items-center justify-center rounded-full font-semibold",
                  s.done ? "bg-success-soft text-success" : "bg-accent-soft text-accent",
                )}
              >
                {s.done ? <Check className="size-5" strokeWidth={3} aria-label="Opravljeno" /> : i + 1}
              </span>
              <span className="min-w-0 flex-1">
                <span className={cn("block font-medium", s.done && "text-ink-muted line-through")}>{s.title}</span>
                <span className="block text-sm text-ink-muted">{s.hint}</span>
              </span>
              <ChevronRight className="size-5 shrink-0 text-ink-muted" aria-hidden />
            </Link>
          </li>
        ))}
      </ol>
    </Card>
  );
}
