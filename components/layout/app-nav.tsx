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
            "flex h-12 items-center gap-3.5 rounded-control px-4 text-[17px] font-medium transition-colors",
            isActive(pathname, href)
              ? "bg-white/15 text-sidebar-ink shadow-[inset_0_0_0_1px_rgb(255_255_255/0.12)]"
              : "text-sidebar-ink/85 hover:bg-white/10 hover:text-sidebar-ink",
          )}
        >
          <Icon className="size-[22px]" strokeWidth={1.75} aria-hidden />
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
      className="fixed inset-x-0 bottom-0 z-30 grid border-t border-line bg-surface/90 pb-[env(safe-area-inset-bottom)] backdrop-blur-xl lg:hidden"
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
          <Icon className="size-6" strokeWidth={1.75} aria-hidden />
          {label}
        </Link>
      ))}
    </nav>
  );
}
