/**
 * PUBLIC booking flow (no customer account). Same building blocks as the
 * admin flow – lib/availability for free slots and the transactional DB
 * functions for booking – but with public rules and permissions:
 *
 *  - always the service's default duration (identity is not verified),
 *  - minimum notice, maximum advance and the slot grid apply,
 *  - the whole block must be inside working hours (no override),
 *  - only services marked "spletno naročanje",
 *  - responses never contain buffer time, staff ids or anybody's personal data.
 *
 * Runs with the server-only service-role client; the DB functions it calls
 * are executable by service_role only.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import {
  addDays,
  computeAvailableSlots,
  isLocalDate,
  isSlotAvailable,
  localDateOf,
  type AvailabilityData,
} from "@/lib/availability";
import { normalizePhone, optionalEmailSchema, slugSchema } from "@/lib/validation/common";
import { ERRORS, failure, fromDbError, parseInput, success, type ServiceResult } from "./result";

export interface PublicContext {
  /** service-role client (lib/supabase/admin.ts) – server only */
  supabase: SupabaseClient;
}

export const PUBLIC_KEY_PREFIX = "pub:";
export const MAX_AVAILABILITY_DAYS = 14;
const DAY_MS = 24 * 60 * 60_000;

export const MESSAGES_PUBLIC = {
  unavailable: "Salon ali storitev trenutno ni na voljo za spletno naročanje.",
  slotTaken: "Ta termin žal ni več prost. Izberite drug termin.",
  privacy: "Za rezervacijo potrdite, da ste prebrali obvestilo o obdelavi osebnih podatkov.",
  invalidLink: "Povezava ni veljavna ali je termin že odpovedan.",
} as const;

// --------------------------------------------------------------------------- DTOs
export interface PublicService {
  id: string;
  name: string;
  description: string | null;
  priceCents: number;
  /** service time the customer sees – the internal buffer is never exposed */
  durationMinutes: number;
}

export interface PublicSalon {
  name: string;
  slug: string;
  address: string | null;
  phone: string | null;
  timezone: string;
  privacyNotice: string | null;
  /** the salon sends SMS (operator-enabled, paid); otherwise only e-mail */
  smsNotifications: boolean;
  services: PublicService[];
}

/** which channels a confirmation was queued on (no addresses) */
export interface NotificationChannels {
  email: boolean;
  sms: boolean;
}

export interface PublicSlot {
  startAt: string;
  serviceEndAt: string;
  localTime: string;
}

export interface PublicAvailability {
  timezone: string;
  serviceId: string;
  durationMinutes: number;
  days: { date: string; slots: PublicSlot[] }[];
}

export interface PublicBookingResult {
  startAt: string;
  serviceEndAt: string;
  durationMinutes: number;
  priceCents: number;
  serviceName: string;
  salonName: string;
  /** only on the first (201) response – lets the customer cancel right away */
  cancelToken?: string;
  idempotentReplay: boolean;
}

export interface PublicBookingView {
  salonName: string;
  salonSlug: string;
  salonPhone: string | null;
  salonAddress: string | null;
  serviceName: string;
  startAt: string;
  serviceEndAt: string;
  durationMinutes: number;
  priceCents: number;
  timezone: string;
  status: "confirmed" | "completed" | "cancelled" | "no_show";
  canCancel: boolean;
  notifications?: NotificationChannels;
  /** stable id for the .ics entry (hash, not the appointment id) */
  calendarUid?: string;
}

// --------------------------------------------------------------------------- input schemas
export const publicBookingInput = z.object({
  serviceId: z.uuid({ error: "Izberite storitev." }),
  startAt: z.iso.datetime({ offset: true, error: "Izberite termin." }),
  firstName: z.string({ error: "Vpišite ime." }).trim().min(1, "Vpišite ime.").max(80),
  lastName: z.string({ error: "Vpišite priimek." }).trim().min(1, "Vpišite priimek.").max(80),
  phone: z
    .string({ error: "Vpišite telefonsko številko." })
    .trim()
    .min(1, "Vpišite telefonsko številko.")
    .max(40)
    .refine((v) => normalizePhone(v) !== null, "Telefonska številka ni veljavna."),
  email: optionalEmailSchema,
  note: z.string().trim().max(500, "Največ 500 znakov.").nullish(),
  marketingConsent: z.boolean().default(false),
  privacyAccepted: z.literal(true, { error: MESSAGES_PUBLIC.privacy }),
  idempotencyKey: z.string({ error: "Manjka ključ zahteve." }).trim().min(8).max(100),
  /** honeypot – must stay empty (bots fill every field) */
  website: z.string().max(0, "Neveljavna zahteva.").optional(),
});
export type PublicBookingInput = z.input<typeof publicBookingInput>;

const TOKEN_RE = /^[0-9a-f]{64}$/;
const validSlug = (slug: string) => slugSchema.safeParse(slug).success;

// --------------------------------------------------------------------------- salon + services
export async function getPublicSalon(ctx: PublicContext, slug: string): Promise<ServiceResult<PublicSalon>> {
  if (!validSlug(slug)) return failure(ERRORS.notFound(MESSAGES_PUBLIC.unavailable));
  const { data, error } = await ctx.supabase.rpc("public_salon", { p_slug: slug });
  if (error) return failure(fromDbError(error));
  if (!data) return failure(ERRORS.notFound(MESSAGES_PUBLIC.unavailable));
  const d = data as Record<string, unknown> & { services?: Record<string, unknown>[] };
  // explicit allow-list: only these fields ever leave the server
  return success({
    name: d.name as string,
    slug: d.slug as string,
    address: (d.address as string | null) ?? null,
    phone: (d.phone as string | null) ?? null,
    timezone: (d.timezone as string) ?? "Europe/Ljubljana",
    privacyNotice: (d.privacyNotice as string | null) ?? null,
    smsNotifications: d.smsNotifications === true,
    services: (d.services ?? []).map((s) => ({
      id: s.id as string,
      name: s.name as string,
      description: (s.description as string | null) ?? null,
      priceCents: s.priceCents as number,
      durationMinutes: s.durationMinutes as number,
    })),
  });
}

// --------------------------------------------------------------------------- availability
async function loadPublicAvailability(ctx: PublicContext, slug: string, serviceId: string, fromMs: number, toMs: number) {
  const { data, error } = await ctx.supabase.rpc("public_availability_data", {
    p_slug: slug,
    p_service_id: serviceId,
    p_from: new Date(fromMs).toISOString(),
    p_to: new Date(toMs).toISOString(),
  });
  if (error) return { error: fromDbError(error) };
  if (!data) return { error: ERRORS.notFound(MESSAGES_PUBLIC.unavailable) };
  return { data: data as AvailabilityData };
}

/** Free slots for up to 14 days starting at `from` (salon-local dates). */
export async function getPublicAvailability(
  ctx: PublicContext,
  slug: string,
  args: { serviceId: string; from?: string; days?: number },
  now = new Date(),
): Promise<ServiceResult<PublicAvailability>> {
  if (!validSlug(slug)) return failure(ERRORS.notFound(MESSAGES_PUBLIC.unavailable));
  if (!z.uuid().safeParse(args.serviceId).success) return failure(ERRORS.invalid("Izberite storitev."));
  if (args.from !== undefined && !isLocalDate(args.from)) return failure(ERRORS.invalid("Datum mora biti v obliki YYYY-MM-DD."));
  const days = Math.min(Math.max(Math.trunc(args.days ?? 1), 1), MAX_AVAILABILITY_DAYS);

  // ±1 day margin covers any time zone; dates are re-evaluated in the salon's zone below
  const fromDate = args.from ?? new Date(now).toISOString().slice(0, 10);
  const fromMs = Date.parse(`${fromDate}T00:00:00Z`) - DAY_MS;
  const toMs = Date.parse(`${addDays(fromDate, days)}T00:00:00Z`) + DAY_MS;
  const loaded = await loadPublicAvailability(ctx, slug, args.serviceId, fromMs, toMs);
  if ("error" in loaded) return failure(loaded.error!);
  const data = loaded.data;

  const start = args.from ?? localDateOf(now.getTime(), data.timezone);
  const end = addDays(start, days - 1);
  const byDay = computeAvailableSlots(data, start, end, { now, mode: "public" });
  return success({
    timezone: data.timezone,
    serviceId: args.serviceId,
    durationMinutes: data.durationMinutes,
    days: Object.entries(byDay).map(([date, slots]) => ({
      date,
      // blockEndAt (buffer) is deliberately dropped
      slots: slots.map((s) => ({ startAt: s.startAt, serviceEndAt: s.serviceEndAt, localTime: s.localTime })),
    })),
  });
}

// --------------------------------------------------------------------------- booking
async function findPublicReplay(ctx: PublicContext, slug: string, key: string): Promise<ServiceResult<PublicBookingResult> | null> {
  const { data, error } = await ctx.supabase.rpc("public_find_booking_by_key", { p_slug: slug, p_key: key });
  if (error) return failure(fromDbError(error));
  if (!data) return null;
  return success(toBookingResult(data as Record<string, unknown>), 200);
}

function toBookingResult(r: Record<string, unknown>): PublicBookingResult {
  return {
    startAt: r.startAt as string,
    serviceEndAt: r.serviceEndAt as string,
    durationMinutes: r.durationMinutes as number,
    priceCents: r.priceCents as number,
    serviceName: r.serviceName as string,
    salonName: r.salonName as string,
    ...(typeof r.cancelToken === "string" ? { cancelToken: r.cancelToken } : {}),
    idempotentReplay: Boolean(r.idempotentReplay),
  };
}

export async function createPublicBooking(
  ctx: PublicContext,
  slug: string,
  input: unknown,
  now = new Date(),
): Promise<ServiceResult<PublicBookingResult>> {
  if (!validSlug(slug)) return failure(ERRORS.notFound(MESSAGES_PUBLIC.unavailable));
  const parsed = parseInput(publicBookingInput, input);
  if (!parsed.ok) return parsed;
  const d = parsed.data;
  // public keys live in their own namespace (never collide with admin keys)
  const key = `${PUBLIC_KEY_PREFIX}${d.idempotencyKey}`;
  const startAt = new Date(d.startAt).toISOString();

  // 1. replay of an earlier identical request
  const replay = await findPublicReplay(ctx, slug, key);
  if (replay) return replay;

  // 2. the SAME availability rules that produced the slots the customer saw
  const startMs = Date.parse(startAt);
  const loaded = await loadPublicAvailability(ctx, slug, d.serviceId, startMs - DAY_MS, startMs + DAY_MS);
  if ("error" in loaded) return failure(loaded.error!);
  if (!isSlotAvailable(loaded.data, startAt, { now, mode: "public" })) {
    const twin = await findPublicReplay(ctx, slug, key); // a concurrent twin may have just booked it
    if (twin) return twin;
    return failure({ ...ERRORS.conflict(), message: MESSAGES_PUBLIC.slotTaken });
  }

  // 3. one transaction in the DB: find/create customer, book, queue notifications
  const { data, error } = await ctx.supabase.rpc("public_create_booking", {
    p_slug: slug,
    p_service_id: d.serviceId,
    p_start_at: startAt,
    p_first_name: d.firstName,
    p_last_name: d.lastName,
    p_phone: d.phone,
    p_phone_normalized: normalizePhone(d.phone),
    p_email: d.email ?? null,
    p_note: d.note || null,
    p_marketing_consent: d.marketingConsent,
    p_idempotency_key: key,
    // the schedule snapshot this slot was checked against; the DB refuses (SF409) if it changed since
    p_schedule_version: loaded.data.scheduleVersion ?? null,
  });
  if (error) {
    const e = fromDbError(error);
    // 23P01/SF409 (taken meanwhile) and SF422 (notice/advance window passed meanwhile)
    // ... and SF412 (the schedule changed after the customer saw the slots): fresh slots are shown
    if (e.status === 409 || error.code === "SF422") return failure({ ...ERRORS.conflict(), message: MESSAGES_PUBLIC.slotTaken });
    return failure(e);
  }
  const r = data as Record<string, unknown>;
  return success(toBookingResult(r), r.idempotentReplay ? 200 : 201);
}

// --------------------------------------------------------------------------- manage / cancel (token)
export async function getBookingByToken(ctx: PublicContext, token: string): Promise<ServiceResult<PublicBookingView>> {
  if (!TOKEN_RE.test(token)) return failure(ERRORS.notFound(MESSAGES_PUBLIC.invalidLink));
  const { data, error } = await ctx.supabase.rpc("public_booking_by_token", { p_token: token });
  if (error) return failure(fromDbError(error));
  if (!data) return failure(ERRORS.notFound(MESSAGES_PUBLIC.invalidLink));
  return success(data as PublicBookingView);
}

/** Same answer for unknown, past and already cancelled bookings (no information leak). */
export async function cancelPublicBooking(ctx: PublicContext, token: string): Promise<ServiceResult<{ cancelled: true; startAt: string }>> {
  if (!TOKEN_RE.test(token)) return failure(ERRORS.notFound(MESSAGES_PUBLIC.invalidLink));
  const { data, error } = await ctx.supabase.rpc("public_cancel_booking", { p_token: token });
  if (error) {
    const e = fromDbError(error);
    return failure(e.status === 404 || e.status === 422 ? ERRORS.notFound(MESSAGES_PUBLIC.invalidLink) : e);
  }
  return success({ cancelled: true as const, startAt: (data as { startAt: string }).startAt });
}
