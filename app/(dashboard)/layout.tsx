import { Suspense } from "react";
import { LogOut } from "lucide-react";
import { Logo, LogoGlyph } from "@/components/brand/logo";
import { BottomNav, BottomNavList, SideNav, SideNavList } from "@/components/layout/app-nav";
import { requireSalon } from "@/lib/auth/session";
import { signOut } from "../(auth)/login/actions";

/** Requires a signed-in member; redirects to /login or /onboarding otherwise. */
async function SalonName() {
  const salon = await requireSalon();
  return <>{salon.salonName}</>;
}

async function Gate({ children }: { children: React.ReactNode }) {
  await requireSalon();
  return <>{children}</>;
}

function PageSkeleton() {
  return (
    <div className="animate-pulse space-y-6" aria-busy="true" aria-label="Nalagam">
      <div className="h-9 w-48 rounded-control bg-line" />
      <div className="h-40 rounded-card bg-line/60" />
    </div>
  );
}

export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-dvh lg:grid lg:grid-cols-[280px_1fr] lg:bg-[linear-gradient(to_right,var(--color-sidebar-to)_280px,transparent_280px)]">
      <aside className="hidden bg-sidebar text-sidebar-ink lg:sticky lg:top-0 lg:flex lg:h-dvh lg:flex-col lg:px-4 lg:pb-5 lg:pt-7">
        <div className="mb-8 px-2">
          <Logo size={56} tone="light" glyph />
          <p className="mt-3 truncate pl-1 text-sm text-sidebar-ink/70">
            <Suspense fallback={<span className="inline-block h-4 w-28 rounded bg-white/15" />}>
              <SalonName />
            </Suspense>
          </p>
        </div>
        <Suspense fallback={<SideNavList pathname="" />}>
          <SideNav />
        </Suspense>
        <form action={signOut} className="mt-auto border-t border-white/15 pt-4">
          <button
            type="submit"
            className="flex h-12 w-full items-center gap-3 rounded-control px-4 text-[17px] font-medium text-sidebar-ink/90 transition-colors hover:bg-white/10 hover:text-sidebar-ink"
          >
            <LogOut className="size-5" aria-hidden /> Odjava
          </button>
        </form>
      </aside>

      <div className="min-w-0">
        <header className="sticky top-0 z-20 flex h-16 items-center justify-between gap-3 bg-sidebar px-4 text-sidebar-ink lg:hidden">
          <span className="flex min-w-0 items-center gap-3">
            <LogoGlyph size={34} />
            <span className="min-w-0">
              <span className="block text-[15px] font-semibold leading-tight">Salončić</span>
              <span className="block truncate text-xs text-sidebar-ink/75">
                <Suspense fallback={<span className="inline-block h-3 w-24 rounded bg-white/15" />}>
                  <SalonName />
                </Suspense>
              </span>
            </span>
          </span>
          <form action={signOut}>
            <button type="submit" aria-label="Odjava" className="flex size-11 items-center justify-center rounded-control text-sidebar-ink/90 hover:bg-white/10">
              <LogOut className="size-5" aria-hidden />
            </button>
          </form>
        </header>
        <main className="mx-auto w-full max-w-6xl px-5 pb-28 pt-6 sm:px-8 lg:pb-12 lg:pt-10">
          <Suspense fallback={<PageSkeleton />}>
            <Gate>{children}</Gate>
          </Suspense>
        </main>
      </div>
      <Suspense fallback={<BottomNavList pathname="" />}>
        <BottomNav />
      </Suspense>
    </div>
  );
}
