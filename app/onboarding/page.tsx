import type { Metadata } from "next";
import { Suspense } from "react";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getUser } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { OnboardingForm } from "./onboarding-form";

export const metadata: Metadata = { title: "Nov salon" };

async function OnboardingContent() {
  const user = await getUser();
  if (!user) redirect("/login");

  const supabase = await createClient();
  const { count } = await supabase
    .from("salon_memberships")
    .select("id", { count: "exact", head: true })
    .eq("user_id", user.id);
  if (count && count > 0) redirect("/dashboard");

  const host = (await headers()).get("host") ?? "salonflow.si";
  return <OnboardingForm bookingHost={host} />;
}

export default function OnboardingPage() {
  return (
    <main className="flex min-h-dvh items-center justify-center px-5 py-12">
      <div className="w-full max-w-md">
        <h1 className="text-2xl font-semibold">Dobrodošli v SalonFlow</h1>
        <p className="mb-8 mt-1 text-ink-muted">Še en korak: vpišite podatke o salonu. Vse lahko kasneje spremenite.</p>
        <div className="rounded-[var(--radius-card)] border border-line bg-surface p-6">
          <Suspense fallback={<div className="h-72 animate-pulse rounded-xl bg-canvas" />}>
            <OnboardingContent />
          </Suspense>
        </div>
      </div>
    </main>
  );
}
