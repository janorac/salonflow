import "server-only";
import { cache } from "react";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";

export type SalonRole = "owner" | "manager" | "employee";

export interface SalonContext {
  userId: string;
  email: string | null;
  salonId: string;
  salonName: string;
  salonSlug: string;
  timezone: string;
  role: SalonRole;
}

/** Verified user id (JWT signature checked via getClaims) or null. */
export const getUser = cache(async () => {
  const supabase = await createClient();
  const { data, error } = await supabase.auth.getClaims();
  if (error || !data?.claims?.sub) return null;
  return { id: data.claims.sub as string, email: (data.claims.email as string | undefined) ?? null };
});

/**
 * Current salon of the signed-in user. Redirects to /login or /onboarding.
 * MVP: one salon per user (first membership).
 */
export const requireSalon = cache(async (): Promise<SalonContext> => {
  const user = await getUser();
  if (!user) redirect("/login");

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("salon_memberships")
    .select("role, salon:salons(id, name, slug, timezone)")
    .eq("user_id", user.id)
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();

  if (error) throw new Error("Napaka pri branju salona.");
  const salon = data?.salon as unknown as { id: string; name: string; slug: string; timezone: string } | null;
  if (!data || !salon) redirect("/onboarding");

  return {
    userId: user.id,
    email: user.email,
    salonId: salon.id,
    salonName: salon.name,
    salonSlug: salon.slug,
    timezone: salon.timezone,
    role: data.role as SalonRole,
  };
});

export function canManage(role: SalonRole) {
  return role === "owner" || role === "manager";
}
