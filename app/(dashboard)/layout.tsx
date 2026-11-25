import { Suspense } from "react";
import { LogOut, Scissors } from "lucide-react";
import { BottomNav, BottomNavList, SideNav, SideNavList } from "@/components/layout/app-nav";
import { Button } from "@/components/ui/button";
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
      <div className="h-9 w-48 rounded-lg bg-line" />
      <div className="h-40 rounded-2xl bg-line/60" />
    </div>
  );
}

export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-dvh lg:grid lg:grid-cols-[260px_1fr]">
      <aside className="hidden border-r border-line bg-surface lg:sticky lg:top-0 lg:flex lg:h-dvh lg:flex-col lg:p-4">
        <div className="mb-6 flex items-center gap-3 px-2 pt-2">
          <span className="flex size-10 items-center justify-center rounded-xl bg-accent text-white">
            <Scissors className="size-5" aria-hidden />
          </span>
          <div className="min-w-0">
            <p className="truncate font-semibold leading-tight">
              <Suspense fallback={<span className="inline-block h-4 w-28 rounded bg-line" />}>
                <SalonName />
              </Suspense>
            </p>
            <p className="text-sm text-ink-muted">SalonFlow</p>
          </div>
        </div>
        <Suspense fallback={<SideNavList pathname="" />}>
          <SideNav />
        </Suspense>
        <form action={signOut} className="mt-auto">
          <Button type="submit" variant="ghost" block className="justify-start">
            <LogOut aria-hidden /> Odjava
          </Button>
        </form>
      </aside>

      <div className="min-w-0">
        <header className="flex h-16 items-center justify-between border-b border-line bg-surface px-5 lg:hidden">
          <p className="truncate font-semibold">
            <Suspense fallback={<span className="inline-block h-4 w-28 rounded bg-line" />}>
              <SalonName />
            </Suspense>
          </p>
          <form action={signOut}>
            <Button type="submit" variant="ghost" size="sm" aria-label="Odjava">
              <LogOut aria-hidden />
            </Button>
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
