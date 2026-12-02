import type { Metadata } from "next";
import { Suspense } from "react";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getUser } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { LogoMark } from "@/components/brand/logo";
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

  const host = (await headers()).get("host") ?? "saloncic.si";
  return <OnboardingForm bookingHost={host} />;
}

export default function OnboardingPage() {
  return (
    <main className="flex min-h-dvh items-center justify-center px-5 py-12">
      <div className="w-full max-w-md">
        <LogoMark size={56} className="mb-4" />
        <h1 className="text-[28px] font-bold tracking-tight">Dobrodošli v Salončiću</h1>
        <p className="mb-8 mt-1 text-ink-muted">Še en korak: vpišite podatke o salonu. Vse lahko kasneje spremenite.</p>
        <div className="rounded-card border border-line/80 bg-surface p-6 shadow-card">
          <Suspense fallback={<div className="h-72 animate-pulse rounded-control bg-canvas" />}>
            <OnboardingContent />
          </Suspense>
        </div>
      </div>
    </main>
  );
}
