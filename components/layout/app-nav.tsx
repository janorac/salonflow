"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils/cn";
import { NAV_ITEMS } from "./nav-items";

function isActive(pathname: string, href: string) {
  return pathname === href || pathname.startsWith(`${href}/`);
}

export function SideNav() {
  return <SideNavList pathname={usePathname()} />;
}

/** Pure list (also used as the Suspense fallback while the URL is resolved). */
export function SideNavList({ pathname }: { pathname: string }) {
  return (
    <nav aria-label="Glavni meni" className="space-y-1">
      {NAV_ITEMS.map(({ href, label, icon: Icon }) => (
        <Link
          key={href}
          href={href}
          aria-current={isActive(pathname, href) ? "page" : undefined}
          className={cn(
            "flex h-12 items-center gap-3 rounded-xl px-4 text-[15px] font-medium transition-colors",
            isActive(pathname, href) ? "bg-accent-soft text-accent" : "text-ink-muted hover:bg-canvas hover:text-ink",
          )}
        >
          <Icon className="size-5" aria-hidden />
          {label}
        </Link>
      ))}
    </nav>
  );
}

export function BottomNav() {
  return <BottomNavList pathname={usePathname()} />;
}

export function BottomNavList({ pathname }: { pathname: string }) {
  const items = NAV_ITEMS.filter((i) => i.primary);
  return (
    <nav
      aria-label="Glavni meni"
      className="fixed inset-x-0 bottom-0 z-30 grid border-t border-line bg-surface pb-[env(safe-area-inset-bottom)] lg:hidden"
      style={{ gridTemplateColumns: `repeat(${items.length}, minmax(0, 1fr))` }}
    >
      {items.map(({ href, label, icon: Icon }) => (
        <Link
          key={href}
          href={href}
          aria-current={isActive(pathname, href) ? "page" : undefined}
          className={cn(
            "flex h-16 flex-col items-center justify-center gap-1 text-xs font-medium",
            isActive(pathname, href) ? "text-accent" : "text-ink-muted",
          )}
        >
          <Icon className="size-6" aria-hidden />
          {label}
        </Link>
      ))}
    </nav>
  );
}
