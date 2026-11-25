"use client";
import { createBrowserClient } from "@supabase/ssr";

/** Browser client (Realtime for the calendar). RLS applies. */
export function createClient() {
  return createBrowserClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
  );
}
