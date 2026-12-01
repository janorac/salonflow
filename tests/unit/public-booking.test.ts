import { describe, expect, it } from "vitest";
import { zonedTimeToEpoch, type AvailabilityData } from "@/lib/availability";
import {
  cancelPublicBooking,
  createPublicBooking,
  getBookingByToken,
  getPublicAvailability,
  getPublicSalon,
  type PublicContext,
} from "@/lib/booking/public";
import { fakeSupabase } from "./fake-supabase";

const TZ = "Europe/Ljubljana";
const MON = "2026-12-07";
const at = (t: string, d = MON) => new Date(zonedTimeToEpoch(d, t, TZ)).toISOString();
const NOW = new Date(at("08:00", "2026-12-04")); // Friday before
const SERVICE = "a0000000-0000-4000-8000-000000000001";
const TOKEN = "a".repeat(64);

function availability(overrides: Partial<AvailabilityData> = {}): AvailabilityData {
  return {
    timezone: TZ, staffId: "staff-secret", durationMinutes: 30, bufferMinutes: 5, priceCents: 1800,
    settings: { minNoticeMinutes: 60, maxAdvanceDays: 60, slotIntervalMinutes: 15 },
    workingHours: [{ weekday: 1, start: "08:00", end: "16:00" }],
    exceptions: [],
    busy: [{ start: at("10:00"), end: at("10:35") }],
    ...overrides,
  };
}

const ctx = (f: ReturnType<typeof fakeSupabase>): PublicContext => ({ supabase: f.client });

const validInput = {
  serviceId: SERVICE, startAt: at("09:00"), firstName: "Petra", lastName: "Javna", phone: "031 444 555",
  privacyAccepted: true, idempotencyKey: "browser-key-123",
};

function bookingFake(extra: Parameters<typeof fakeSupabase>[0]["rpc"] = {}) {
  return fakeSupabase({
    rpc: {
      public_find_booking_by_key: () => ({ data: null }),
      public_availability_data: () => ({ data: availability() }),
      public_create_booking: (a) => ({
        data: { id: "appt", startAt: a.p_start_at, serviceEndAt: at("09:30"), durationMinutes: 30, priceCents: 1800,
          serviceName: "Moško striženje", salonName: "Salon", idempotentReplay: false, cancelToken: TOKEN },
      }),
      ...extra,
    },
  });
}

describe("getPublicSalon", () => {
  it("returns only allow-listed fields", async () => {
    const f = fakeSupabase({ rpc: { public_salon: () => ({ data: {
      id: "salon-uuid", name: "Salon", slug: "salon-marko", address: null, phone: null, timezone: TZ, privacyNotice: null,
      services: [{ id: SERVICE, name: "Striženje", description: null, priceCents: 1800, durationMinutes: 30, bufferMinutes: 5 }],
    } }) } });
    const r = await getPublicSalon(ctx(f), "salon-marko");
    expect(r.ok).toBe(true);
    const json = JSON.stringify(r.ok && r.data);
    expect(json).not.toMatch(/salon-uuid|bufferMinutes/);
  });

  it("invalid slug -> 404 without DB call", async () => {
    const f = fakeSupabase({});
    expect(await getPublicSalon(ctx(f), "../../etc")).toMatchObject({ ok: false, error: { status: 404 } });
    expect(f.calls).toHaveLength(0);
  });
});

describe("getPublicAvailability", () => {
  it("uses the shared algorithm in public mode and never exposes the buffer or staff id", async () => {
    const f = fakeSupabase({ rpc: { public_availability_data: () => ({ data: availability() }) } });
    const r = await getPublicAvailability(ctx(f), "salon-marko", { serviceId: SERVICE, from: MON, days: 1 }, NOW);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const times = r.data.days[0].slots.map((s) => s.localTime);
    expect(times[0]).toBe("08:00");
    expect(times).not.toContain("09:30"); // 09:30 + 35 overlaps 10:00
    expect(times).toContain("10:45"); // after the busy block (until 10:35) the grid continues at 10:45
    expect(times.at(-1)).toBe("15:15"); // block (30+5) must fit before 16:00
    expect(JSON.stringify(r.data)).not.toMatch(/blockEndAt|staff-secret|bufferMinutes/);
  });

  it("applies minimum notice", async () => {
    const f = fakeSupabase({ rpc: { public_availability_data: () => ({ data: availability() }) } });
    const r = await getPublicAvailability(ctx(f), "salon-marko", { serviceId: SERVICE, from: MON }, new Date(at("09:10")));
    expect(r.ok && r.data.days[0].slots[0].localTime).toBe("10:45"); // 09:10+60 -> 10:15/10:30 overlap busy -> 10:45
  });

  it("caps the range at 14 days and validates input", async () => {
    const f = fakeSupabase({ rpc: { public_availability_data: () => ({ data: availability() }) } });
    const r = await getPublicAvailability(ctx(f), "salon-marko", { serviceId: SERVICE, from: MON, days: 99 }, NOW);
    expect(r.ok && r.data.days).toHaveLength(14);
    expect(await getPublicAvailability(ctx(f), "salon-marko", { serviceId: "x" }, NOW)).toMatchObject({ ok: false, error: { status: 422 } });
    expect(await getPublicAvailability(ctx(f), "salon-marko", { serviceId: SERVICE, from: "7.12.2026" }, NOW)).toMatchObject({ ok: false, error: { status: 422 } });
  });
});

describe("createPublicBooking", () => {
  it("books a free slot (201), prefixes the key and returns the cancel token", async () => {
    const f = bookingFake();
    const r = await createPublicBooking(ctx(f), "salon-marko", validInput, NOW);
    expect(r).toMatchObject({ ok: true, status: 201, data: { cancelToken: TOKEN, idempotentReplay: false } });
    const call = f.calls.find((c) => c.name === "public_create_booking")!.args as Record<string, unknown>;
    expect(call).toMatchObject({ p_idempotency_key: "pub:browser-key-123", p_phone_normalized: "+38631444555", p_slug: "salon-marko" });
    expect(call).not.toHaveProperty("p_duration_minutes");
    expect(JSON.stringify(r)).not.toMatch(/"id"|appt/); // no internal id in the response
  });

  it("requires the privacy notice to be accepted and a surname + valid phone", async () => {
    const f = bookingFake();
    const r = await createPublicBooking(ctx(f), "salon-marko", { ...validInput, privacyAccepted: false, lastName: "", phone: "123" }, NOW);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(Object.keys(r.error.fieldErrors!)).toEqual(expect.arrayContaining(["privacyAccepted", "lastName", "phone"]));
    expect(f.calls).toHaveLength(0);
  });

  it("honeypot filled -> rejected without DB call", async () => {
    const f = bookingFake();
    expect((await createPublicBooking(ctx(f), "salon-marko", { ...validInput, website: "http://spam" }, NOW)).ok).toBe(false);
    expect(f.calls).toHaveLength(0);
  });

  it.each([
    ["busy slot (incl. buffer)", at("09:30")],
    ["outside working hours (no override for the public)", at("15:30")],
    ["off the 15-minute grid", at("09:05")],
    ["inside minimum notice", at("08:30", "2026-12-04")],
  ])("%s -> 409 without insert", async (_label, startAt) => {
    const f = bookingFake();
    const r = await createPublicBooking(ctx(f), "salon-marko", { ...validInput, startAt }, NOW);
    expect(r).toMatchObject({ ok: false, error: { status: 409, code: "slot_taken" } });
    expect(f.calls.some((c) => c.name === "public_create_booking")).toBe(false);
  });

  it("replay returns 200 without a new token", async () => {
    const f = bookingFake({
      public_find_booking_by_key: () => ({ data: { startAt: at("09:00"), serviceEndAt: at("09:30"), durationMinutes: 30, priceCents: 1800,
        serviceName: "Moško striženje", salonName: "Salon", idempotentReplay: true } }),
    });
    const r = await createPublicBooking(ctx(f), "salon-marko", validInput, NOW);
    expect(r).toMatchObject({ ok: true, status: 200, data: { idempotentReplay: true } });
    expect(r.ok && r.data.cancelToken).toBeUndefined();
    expect(f.calls.map((c) => c.name)).toEqual(["public_find_booking_by_key"]);
  });

  it("concurrent twin: slot taken by the twin -> replay, not 409", async () => {
    let n = 0;
    const f = bookingFake({
      public_find_booking_by_key: () => (++n === 1 ? { data: null } : { data: { startAt: at("10:00"), serviceEndAt: at("10:30"),
        durationMinutes: 30, priceCents: 1800, serviceName: "S", salonName: "Salon", idempotentReplay: true } }),
    });
    const r = await createPublicBooking(ctx(f), "salon-marko", { ...validInput, startAt: at("10:00") }, NOW);
    expect(r).toMatchObject({ ok: true, status: 200 });
  });

  it.each([["23P01"], ["SF409"], ["SF412"], ["SF422"]])("DB %s (race) -> 409 slot_taken", async (code) => {
    const f = bookingFake({ public_create_booking: () => ({ error: { code, message: "x" } }) });
    expect(await createPublicBooking(ctx(f), "salon-marko", validInput, NOW)).toMatchObject({ ok: false, error: { status: 409, code: "slot_taken" } });
  });

  it("sends the schedule version the slot was checked against (DB refuses if it changed)", async () => {
    const f = bookingFake({ public_availability_data: () => ({ data: availability({ scheduleVersion: 42 }) }) });
    await createPublicBooking(ctx(f), "salon-marko", validInput, NOW);
    const call = f.calls.find((c) => c.name === "public_create_booking")!.args as Record<string, unknown>;
    expect(call.p_schedule_version).toBe(42);
  });

  it("unavailable salon/service -> 404", async () => {
    const f = bookingFake({ public_availability_data: () => ({ error: { code: "SF404", message: "Salon ali storitev ni na voljo." } }) });
    expect(await createPublicBooking(ctx(f), "salon-marko", validInput, NOW)).toMatchObject({ ok: false, error: { status: 404 } });
  });
});

describe("manage / cancel by token", () => {
  it("rejects malformed tokens without a DB call", async () => {
    const f = fakeSupabase({});
    expect(await getBookingByToken(ctx(f), "abc")).toMatchObject({ ok: false, error: { status: 404 } });
    expect(await cancelPublicBooking(ctx(f), "'; drop table x; --")).toMatchObject({ ok: false, error: { status: 404 } });
    expect(f.calls).toHaveLength(0);
  });

  it("unknown or already cancelled -> the same generic 404", async () => {
    const f = fakeSupabase({ rpc: { public_cancel_booking: () => ({ error: { code: "SF404", message: "Povezava za odpoved ni veljavna." } }) } });
    const r = await cancelPublicBooking(ctx(f), TOKEN);
    expect(r).toMatchObject({ ok: false, error: { status: 404, message: "Povezava ni veljavna ali je termin že odpovedan." } });
  });

  it("cancels with a valid token", async () => {
    const f = fakeSupabase({ rpc: { public_cancel_booking: () => ({ data: { startAt: at("09:00") } }) } });
    expect(await cancelPublicBooking(ctx(f), TOKEN)).toMatchObject({ ok: true, data: { cancelled: true } });
  });
});
