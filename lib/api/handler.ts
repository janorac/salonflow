import "server-only";
import { createClient as createJsClient, type SupabaseClient } from "@supabase/supabase-js";
import { unstable_rethrow } from "next/navigation";
import { connection, NextResponse, type NextRequest } from "next/server";
import type { AdminContext } from "@/lib/admin/context";
import type { SalonRole } from "@/lib/auth/session";
import type { ServiceError, ServiceResult } from "@/lib/booking/result";
import { createClient as createCookieClient } from "@/lib/supabase/server";
import { supabasePublishableKey, supabaseUrl } from "@/lib/supabase/env";

const NO_STORE = { "Cache-Control": "no-store" };
const MAX_BODY_BYTES = 64 * 1024;
const SALON_HEADER = "x-salon-id";

export function jsonError(error: ServiceError, extraHeaders: Record<string, string> = {}) {
  return NextResponse.json(
    { error: { code: error.code, message: error.message, ...(error.fieldErrors ? { fieldErrors: error.fieldErrors } : {}) } },
    { status: error.status, headers: { ...NO_STORE, ...extraHeaders } },
  );
}

export function jsonData(data: unknown, status = 200, extraHeaders: Record<string, string> = {}) {
  return NextResponse.json({ data }, { status, headers: { ...NO_STORE, ...extraHeaders } });
}

/** ServiceResult -> HTTP response (status codes come from the service layer). */
export function respond<T>(result: ServiceResult<T>, extraHeaders: Record<string, string> = {}) {
  return result.ok ? jsonData(result.data, result.status, extraHeaders) : jsonError(result.error);
}

const err = (status: number, code: string, message: string): ServiceError => ({ status, code, message });

/** Reads a JSON body (≤ 64 KB). Returns an error response for anything else. */
export async function readJson(req: NextRequest): Promise<{ body: unknown } | { response: NextResponse }> {
  const length = Number(req.headers.get("content-length") ?? "0");
  if (length > MAX_BODY_BYTES) return { response: jsonError(err(413, "payload_too_large", "Zahteva je prevelika.")) };
  if (!(req.headers.get("content-type") ?? "").toLowerCase().includes("application/json")) {
    return { response: jsonError(err(415, "unsupported_media_type", "Pošljite JSON (Content-Type: application/json).")) };
  }
  const text = await req.text();
  if (text.length > MAX_BODY_BYTES) return { response: jsonError(err(413, "payload_too_large", "Zahteva je prevelika.")) };
  try {
    return { body: text ? JSON.parse(text) : {} };
  } catch {
    return { response: jsonError(err(400, "invalid_json", "Telo zahteve ni veljaven JSON.")) };
  }
}

function allowedOrigins(req: NextRequest): Set<string> {
  const origins = new Set<string>([req.nextUrl.origin]);
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  if (host) {
    const proto = req.headers.get("x-forwarded-proto") ?? req.nextUrl.protocol.replace(":", "");
    origins.add(`${proto}://${host}`);
  }
  if (process.env.NEXT_PUBLIC_SITE_URL) {
    try {
      origins.add(new URL(process.env.NEXT_PUBLIC_SITE_URL).origin);
    } catch {
      // ignore malformed config
    }
  }
  return origins;
}

/** Cookie-authenticated writes must come from our own origin (CSRF protection). */
function isSameOrigin(req: NextRequest): boolean {
  const origin = req.headers.get("origin");
  if (origin) return allowedOrigins(req).has(origin);
  return req.headers.get("sec-fetch-site") === "same-origin";
}

type Auth = { ok: true; ctx: AdminContext } | { ok: false; response: NextResponse };

async function authenticate(req: NextRequest, roles: SalonRole[]): Promise<Auth> {
  const bearer = /^Bearer\s+(.+)$/i.exec(req.headers.get("authorization") ?? "")?.[1]?.trim();
  let supabase: SupabaseClient;
  let userId: string | undefined;

  if (bearer) {
    // API clients: the user's access token; RLS applies exactly as in the app.
    supabase = createJsClient(supabaseUrl(), supabasePublishableKey(), {
      global: { headers: { Authorization: `Bearer ${bearer}` } },
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data } = await supabase.auth.getClaims(bearer);
    userId = data?.claims?.sub as string | undefined;
  } else {
    if (!["GET", "HEAD", "OPTIONS"].includes(req.method) && !isSameOrigin(req)) {
      return { ok: false, response: jsonError(err(403, "csrf", "Zahteva ni prišla z iste domene.")) };
    }
    supabase = await createCookieClient();
    const { data } = await supabase.auth.getClaims();
    userId = data?.claims?.sub as string | undefined;
  }
  if (!userId) return { ok: false, response: jsonError(err(401, "unauthorized", "Prijava je obvezna.")) };

  const { data: memberships, error } = await supabase
    .from("salon_memberships")
    .select("role, salon:salons(id, timezone)")
    .eq("user_id", userId)
    .order("created_at", { ascending: true });
  if (error) return { ok: false, response: jsonError(err(500, "internal", "Prišlo je do napake. Poskusite znova.")) };

  const wanted = req.headers.get(SALON_HEADER);
  const rows = (memberships ?? []) as unknown as { role: SalonRole; salon: { id: string; timezone: string } | null }[];
  const membership = rows.find((m) => m.salon && (!wanted || m.salon.id === wanted));
  if (!membership?.salon) {
    return { ok: false, response: jsonError(err(403, "no_salon", wanted ? "Niste član tega salona." : "Uporabnik ni član nobenega salona.")) };
  }
  if (roles.length && !roles.includes(membership.role)) {
    return { ok: false, response: jsonError(err(403, "forbidden", "Za to dejanje nimate dovoljenja.")) };
  }
  return {
    ok: true,
    ctx: { supabase, userId, salonId: membership.salon.id, timezone: membership.salon.timezone, role: membership.role },
  };
}

type RouteParams = Record<string, string>;

/**
 * Wraps an Admin API route: authentication (session cookie or Bearer token),
 * CSRF check for cookie writes, salon membership (optional X-Salon-Id) and role.
 * Authorization is enforced again by RLS and the PostgreSQL functions.
 */
export function adminRoute<P extends RouteParams = RouteParams>(
  handler: (req: NextRequest, ctx: AdminContext, params: P) => Promise<Response>,
  options: { roles?: SalonRole[] } = {},
) {
  return async (req: NextRequest, segment: { params: Promise<P> }) => {
    // always request-time: authenticated, per-user data must never be prerendered or cached
    await connection();
    try {
      const auth = await authenticate(req, options.roles ?? []);
      if (!auth.ok) return auth.response;
      return await handler(req, auth.ctx, await segment.params);
    } catch (e) {
      unstable_rethrow(e); // let Next.js internal control-flow errors through
      console.error("[api/admin]", req.method, req.nextUrl.pathname, e);
      return jsonError(err(500, "internal", "Prišlo je do napake. Poskusite znova."));
    }
  };
}
