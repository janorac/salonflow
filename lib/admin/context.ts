import type { SupabaseClient } from "@supabase/supabase-js";
import type { SalonRole } from "@/lib/auth/session";

/**
 * Everything a service-layer call needs. The Supabase client acts as the
 * signed-in user, so RLS and the role checks inside PostgreSQL functions
 * always apply; `role` is used for early, friendly checks only.
 */
export interface AdminContext {
  supabase: SupabaseClient;
  userId: string;
  salonId: string;
  timezone: string;
  role: SalonRole;
}

export const canManageRole = (role: SalonRole) => role === "owner" || role === "manager";
