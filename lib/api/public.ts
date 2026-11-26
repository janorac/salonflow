import "server-only";
import { unstable_rethrow } from "next/navigation";
import { connection, type NextRequest } from "next/server";
import type { PublicContext } from "@/lib/booking/public";
import { createAdminClient } from "@/lib/supabase/admin";
import { jsonError } from "./handler";
import { checkRateLimits, clientIp, type RateLimitScope } from "./rate-limit";

export const RATE_LIMITED_MESSAGE = "Preveč zahtev. Poskusite znova čez nekaj minut.";

export function tooManyRequests(retryAfterSeconds: number) {
  return jsonError(
    { status: 429, code: "rate_limited", message: RATE_LIMITED_MESSAGE },
    { "Retry-After": String(Math.max(1, Math.ceil(retryAfterSeconds))) },
  );
}

type RouteParams = Record<string, string>;

/**
 * Wraps a PUBLIC route: no authentication, request-time only, per-IP rate
 * limit for `scope`, service-role context for the service_role-only DB
 * functions. Handlers may apply additional limits (e.g. per phone).
 */
export function publicRoute<P extends RouteParams = RouteParams>(
  scope: RateLimitScope,
  handler: (req: NextRequest, ctx: PublicContext, params: P) => Promise<Response>,
) {
  return async (req: NextRequest, segment: { params: Promise<P> }) => {
    await connection();
    try {
      const ctx: PublicContext = { supabase: createAdminClient() };
      const limit = await checkRateLimits(ctx.supabase, [{ scope, identifier: clientIp(req.headers) }]);
      if (!limit.allowed) return tooManyRequests(limit.retryAfterSeconds);
      return await handler(req, ctx, await segment.params);
    } catch (e) {
      unstable_rethrow(e);
      console.error("[api/public]", req.method, req.nextUrl.pathname, e);
      return jsonError({ status: 500, code: "internal", message: "Prišlo je do napake. Poskusite znova." });
    }
  };
}
