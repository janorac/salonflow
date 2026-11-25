import "server-only";
import { createClient } from "@supabase/supabase-js";
import { supabaseUrl } from "./env";

/**
 * Privileged client (bypasses RLS). ONLY for:
 *  - public booking endpoints (calls service_role-only RPCs)
 *  - the notification outbox worker
 * Never import this from a Client Component.
 */
export function createAdminClient() {
  const key = process.env.SUPABASE_SECRET_KEY;
  if (!key) throw new Error("Manjka SUPABASE_SECRET_KEY (samo strežnik).");
  return createClient(supabaseUrl(), key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}
