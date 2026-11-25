import "server-only";
import { requireSalon } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import type { AdminContext } from "./context";

/** Admin context for Server Actions / Server Components (redirects to /login or /onboarding). */
export async function getAdminContext(): Promise<AdminContext> {
  const salon = await requireSalon();
  return {
    supabase: await createClient(),
    userId: salon.userId,
    salonId: salon.salonId,
    timezone: salon.timezone,
    role: salon.role,
  };
}
