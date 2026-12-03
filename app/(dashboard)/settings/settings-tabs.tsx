"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils/cn";

const TABS = [
  { href: "/settings", label: "Salon" },
  { href: "/settings/schedule", label: "Delovni čas" },
  { href: "/settings/plan", label: "Urnik po dnevih" },
  { href: "/settings/absences", label: "Odsotnosti" },
  { href: "/settings/appearance", label: "Videz" },
];

export function SettingsTabs() {
  return <SettingsTabsList pathname={usePathname()} />;
}

export function SettingsTabsList({ pathname }: { pathname: string }) {
  return (
    <nav aria-label="Nastavitve" className="mb-6 flex gap-1 overflow-x-auto rounded-control bg-surface p-1 ring-1 ring-line">
      {TABS.map((t) => (
        <Link
          key={t.href}
          href={t.href}
          aria-current={pathname === t.href ? "page" : undefined}
          className={cn(
            "flex h-11 flex-1 items-center justify-center whitespace-nowrap rounded-lg px-4 text-sm font-medium",
            pathname === t.href ? "bg-accent-soft text-accent" : "text-ink-muted hover:text-ink",
          )}
        >
          {t.label}
        </Link>
      ))}
    </nav>
  );
}
