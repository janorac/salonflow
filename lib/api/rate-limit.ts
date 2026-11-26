import "server-only";
import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Fixed-window rate limiting backed by PostgreSQL (`rate_limit_hit`), so the
 * limit holds across all serverless instances. Identifiers (IP, phone) are
 * stored only as SHA-256 hashes.
 *
 * Fails OPEN when the limiter itself is unavailable: bookings stay protected
 * by the database constraints, and a broken limiter must not take the booking
 * page down. Failures are logged.
 */
export type RateLimitScope = "public_read" | "public_booking" | "public_booking_phone" | "public_manage";

const DEFAULTS: Record<RateLimitScope, { limit: number; windowSeconds: number; env: string }> = {
  public_read: { limit: 300, windowSeconds: 300, env: "RATE_LIMIT_PUBLIC_READ" },
  public_booking: { limit: 10, windowSeconds: 3600, env: "RATE_LIMIT_PUBLIC_BOOKING" },
  public_booking_phone: { limit: 5, windowSeconds: 3600, env: "RATE_LIMIT_PUBLIC_BOOKING_PHONE" },
  public_manage: { limit: 30, windowSeconds: 3600, env: "RATE_LIMIT_PUBLIC_MANAGE" },
};

export function limitFor(scope: RateLimitScope) {
  const d = DEFAULTS[scope];
  const override = Number(process.env[d.env]);
  return { limit: Number.isInteger(override) && override > 0 ? override : d.limit, windowSeconds: d.windowSeconds };
}

export function hashIdentifier(value: string): string {
  return createHash("sha256").update(`${process.env.RATE_LIMIT_SALT ?? "salonflow"}:${value}`).digest("hex").slice(0, 40);
}

/**
 * Client IP as seen by the hosting platform. On Vercel `x-forwarded-for` /
 * `x-real-ip` are set by the platform edge and cannot be spoofed by clients.
 */
export function clientIp(headers: Headers): string {
  return headers.get("x-real-ip")?.trim() || headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
}

export interface RateLimitResult {
  allowed: boolean;
  retryAfterSeconds: number;
}

export async function hitRateLimit(supabase: SupabaseClient, scope: RateLimitScope, identifier: string): Promise<RateLimitResult> {
  const { limit, windowSeconds } = limitFor(scope);
  const { data, error } = await supabase.rpc("rate_limit_hit", {
    p_key: `${scope}:${hashIdentifier(identifier)}`,
    p_limit: limit,
    p_window_seconds: windowSeconds,
  });
  if (error || !data) {
    console.error("[rate-limit] limiter unavailable, allowing request", scope, error?.message);
    return { allowed: true, retryAfterSeconds: 0 };
  }
  const r = data as { allowed: boolean; retryAfterSeconds: number };
  return { allowed: Boolean(r.allowed), retryAfterSeconds: Number(r.retryAfterSeconds) || windowSeconds };
}

/** Checks several (scope, identifier) pairs; the first exceeded one wins. */
export async function checkRateLimits(
  supabase: SupabaseClient,
  checks: { scope: RateLimitScope; identifier: string }[],
): Promise<RateLimitResult> {
  for (const c of checks) {
    const r = await hitRateLimit(supabase, c.scope, c.identifier);
    if (!r.allowed) return r;
  }
  return { allowed: true, retryAfterSeconds: 0 };
}
