import { describe, expect, it } from "vitest";
import { zonedTimeToEpoch, type AvailabilityData } from "@/lib/availability";
import type { AdminContext } from "@/lib/admin/context";
import { createCustomer } from "@/lib/admin/customers";
import {
  cancelAppointment,
  completeAppointment,
  createAppointment,
  setAppointmentStatus,
  updateAppointment,
  type AppointmentDetail,
} from "@/lib/booking/service";
import { fakeSupabase } from "./fake-supabase";

const TZ = "Europe/Ljubljana";
const MON = "2026-12-07";
const at = (t: string) => new Date(zonedTimeToEpoch(MON, t, TZ)).toISOString();
const plus = (iso: string, m: number) => new Date(Date.parse(iso) + m * 60_000).toISOString();

const SALON = "11111111-1111-4111-8111-111111111111";
const SERVICE = "a0000000-0000-4000-8000-000000000001";
const SERVICE2 = "a0000000-0000-4000-8000-000000000002";
const CUSTOMER = "c0000000-0000-4000-8000-000000000001";
const APPT = "e0000000-0000-4000-8000-000000000001";

function availability(overrides: Partial<AvailabilityData> = {}): AvailabilityData {
  return {
    timezone: TZ, staffId: "st", durationMinutes: 30, bufferMinutes: 5, priceCents: 1800,
    settings: { minNoticeMinutes: 60, maxAdvanceDays: 60, slotIntervalMinutes: 15 },
    workingHours: [{ weekday: 1, start: "08:00", end: "16:00" }],
    exceptions: [],
    busy: [{ start: at("11:00"), end: at("11:55") }],
    ...overrides,
  };
}

function ctxWith(fake: ReturnType<typeof fakeSupabase>, role: AdminContext["role"] = "owner"): AdminContext {
  return { supabase: fake.client, userId: "u1", salonId: SALON, timezone: TZ, role };
}

const baseInput = { serviceId: SERVICE, customerId: CUSTOMER, startAt: at("09:00"), idempotencyKey: "key-12345678" };

function bookingFake(extra: Parameters<typeof fakeSupabase>[0]["rpc"] = {}, table?: Parameters<typeof fakeSupabase>[0]["table"]) {
  return fakeSupabase({
    rpc: {
      admin_find_by_idempotency_key: () => ({ data: null }),
      admin_availability_data: () => ({ data: availability() }),
      admin_create_appointment: (a) => ({ data: { id: APPT, startAt: a.p_start_at, idempotentReplay: false } }),
      ...extra,
    },
    table,
  });
}

describe("createAppointment", () => {
  it("creates a booking (201) and passes server-side values to the DB", async () => {
    const fake = bookingFake();
    const r = await createAppointment(ctxWith(fake), baseInput);
    expect(r).toMatchObject({ ok: true, status: 201, data: { id: APPT, idempotentReplay: false } });
    const create = fake.calls.find((c) => c.name === "admin_create_appointment")!.args as Record<string, unknown>;
    expect(create).toMatchObject({ p_salon_id: SALON, p_service_id: SERVICE, p_customer_id: CUSTOMER, p_source: "manual", p_notify: true });
    expect(create).not.toHaveProperty("p_price_cents"); // price/duration are decided by the DB
  });

  it("rejects invalid input with 422 and field paths, without touching the DB", async () => {
    const fake = bookingFake();
    const r = await createAppointment(ctxWith(fake), { serviceId: "x", startAt: "jutri", idempotencyKey: "k" });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toMatchObject({ status: 422, code: "validation_failed" });
    expect(Object.keys(r.error.fieldErrors!)).toEqual(expect.arrayContaining(["serviceId", "startAt", "idempotencyKey", "customerId"]));
    expect(fake.calls).toHaveLength(0);
  });

  it("requires exactly one of customerId / newCustomer", async () => {
    const r = await createAppointment(ctxWith(bookingFake()), { ...baseInput, newCustomer: { firstName: "Eva" } });
    expect(r.ok || r.error.fieldErrors?.customerId).toBeTruthy();
    expect(r.ok).toBe(false);
  });

  it("returns 409 when the pre-check finds an overlap (incl. buffer) and never inserts", async () => {
    const fake = bookingFake();
    const r = await createAppointment(ctxWith(fake), { ...baseInput, startAt: at("10:30") }); // 10:30+35 > 11:00
    expect(r).toMatchObject({ ok: false, error: { status: 409, code: "slot_taken" } });
    expect(fake.calls.some((c) => c.name === "admin_create_appointment")).toBe(false);
  });

  it("returns 422 outside_working_hours unless explicitly allowed", async () => {
    const denied = await createAppointment(ctxWith(bookingFake()), { ...baseInput, startAt: at("18:00") });
    expect(denied).toMatchObject({ ok: false, error: { status: 422, code: "outside_working_hours" } });
    const allowed = await createAppointment(ctxWith(bookingFake()), { ...baseInput, startAt: at("18:00"), allowOutsideWorkingHours: true });
    expect(allowed).toMatchObject({ ok: true, status: 201 });
  });

  it("maps a DB exclusion violation (race) to 409", async () => {
    const fake = bookingFake({ admin_create_appointment: () => ({ error: { code: "23P01", message: "conflicting key value" } }) });
    const r = await createAppointment(ctxWith(fake), baseInput);
    expect(r).toMatchObject({ ok: false, error: { status: 409, code: "slot_taken" } });
  });

  it("maps a blocked-time conflict (SF409) to 409", async () => {
    const fake = bookingFake({ admin_create_appointment: () => ({ error: { code: "SF409", message: "Termin ni več prost." } }) });
    expect(await createAppointment(ctxWith(fake), baseInput)).toMatchObject({ ok: false, error: { status: 409 } });
  });

  it("idempotent replay returns 200 with the original id before any check", async () => {
    const fake = bookingFake({ admin_find_by_idempotency_key: () => ({ data: { id: APPT, startAt: at("09:00") } }) });
    const r = await createAppointment(ctxWith(fake), { ...baseInput, startAt: at("11:00") }); // would conflict
    expect(r).toMatchObject({ ok: true, status: 200, data: { id: APPT, idempotentReplay: true } });
    expect(fake.calls.map((c) => c.name)).toEqual(["admin_find_by_idempotency_key"]);
  });

  it("creates a new customer with normalized phone, then books", async () => {
    const fake = bookingFake({}, (table, ops) =>
      table === "customers" && ops[0].op === "insert" ? { data: [{ id: "c-new" }] } : { data: [] });
    const r = await createAppointment(ctxWith(fake), {
      ...baseInput, customerId: undefined, newCustomer: { firstName: "Eva", phone: "041 777 888" },
    });
    expect(r).toMatchObject({ ok: true, data: { customerId: "c-new" } });
    const insert = fake.calls.find((c) => c.kind === "table")!.ops![0].args[0] as Record<string, unknown>;
    expect(insert).toMatchObject({ first_name: "Eva", phone_normalized: "+38641777888", salon_id: SALON });
    expect((fake.calls.find((c) => c.name === "admin_create_appointment")!.args as Record<string, unknown>).p_customer_id).toBe("c-new");
  });

  it("reuses an existing customer when the phone already exists", async () => {
    const fake = bookingFake({}, (_t, ops) =>
      ops[0].op === "insert" ? { error: { code: "23505", message: "duplicate" } } : { data: [{ id: "c-existing" }] });
    const r = await createAppointment(ctxWith(fake), { ...baseInput, customerId: undefined, newCustomer: { firstName: "Eva", phone: "041777888" } });
    expect(r).toMatchObject({ ok: true, data: { customerId: "c-existing" } });
  });

  it("reports invalid new-customer phone under newCustomer.phone", async () => {
    const r = await createAppointment(ctxWith(bookingFake()), { ...baseInput, customerId: undefined, newCustomer: { firstName: "Eva", phone: "123" } });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.fieldErrors).toHaveProperty(["newCustomer.phone"]);
  });
});

function detail(overrides: Partial<AppointmentDetail> = {}): AppointmentDetail {
  return {
    id: APPT, salonId: SALON, startAt: at("09:00"), serviceEndAt: at("09:30"), blockEndAt: at("09:35"),
    durationMinutes: 30, bufferMinutes: 5, priceCents: 1800, status: "confirmed", source: "manual", note: null,
    customer: { id: CUSTOMER, firstName: "Ana", lastName: "Novak", phone: null, email: null },
    service: { id: SERVICE, name: "Striženje" }, createdAt: at("08:00"), updatedAt: at("08:00"), cancelledAt: null, visit: null,
    ...overrides,
  };
}

describe("updateAppointment", () => {
  it("move: re-checks availability with the booked snapshot, excluding itself", async () => {
    const fake = fakeSupabase({
      rpc: {
        admin_get_appointment: () => ({ data: detail() }),
        // service now lasts 60 min, but the booked snapshot (30+5) must be used
        admin_availability_data: () => ({ data: availability({ durationMinutes: 60, bufferMinutes: 10 }) }),
        admin_update_appointment: () => ({ data: { changed: true } }),
      },
    });
    const r = await updateAppointment(ctxWith(fake), APPT, { startAt: at("10:15") }); // 10:15+35 = 10:50 < 11:00
    expect(r.ok).toBe(true);
    const avail = fake.calls.find((c) => c.name === "admin_availability_data")!.args as Record<string, unknown>;
    expect(avail.p_exclude_appointment_id).toBe(APPT);
    const upd = fake.calls.find((c) => c.name === "admin_update_appointment")!.args as Record<string, unknown>;
    expect(upd).toMatchObject({ p_start_at: at("10:15"), p_service_id: SERVICE, p_update_note: false, p_notify: true });
  });

  it("service change is checked with the new service duration", async () => {
    const fake = fakeSupabase({
      rpc: {
        admin_get_appointment: () => ({ data: detail() }),
        admin_availability_data: () => ({ data: availability({ durationMinutes: 60, bufferMinutes: 10 }) }),
        admin_update_appointment: () => ({ data: { changed: true } }),
      },
    });
    const r = await updateAppointment(ctxWith(fake), APPT, { startAt: at("10:15"), serviceId: SERVICE2 }); // 10:15+70 > 11:00
    expect(r).toMatchObject({ ok: false, error: { status: 409 } });
  });

  it("refuses to edit completed/cancelled appointments (history is immutable)", async () => {
    for (const status of ["completed", "cancelled", "no_show"] as const) {
      const fake = fakeSupabase({ rpc: { admin_get_appointment: () => ({ data: detail({ status }) }) } });
      const r = await updateAppointment(ctxWith(fake), APPT, { startAt: at("10:00") });
      expect(r).toMatchObject({ ok: false, error: { status: 422 } });
      expect(fake.calls.some((c) => c.name === "admin_update_appointment")).toBe(false);
    }
  });

  it("note-only update skips the availability check", async () => {
    const fake = fakeSupabase({
      rpc: { admin_get_appointment: () => ({ data: detail() }), admin_update_appointment: () => ({ data: { changed: false } }) },
    });
    expect((await updateAppointment(ctxWith(fake), APPT, { note: "Prinese barvo" })).ok).toBe(true);
    expect(fake.calls.some((c) => c.name === "admin_availability_data")).toBe(false);
    expect((fake.calls.find((c) => c.name === "admin_update_appointment")!.args as Record<string, unknown>).p_update_note).toBe(true);
  });

  it("appointment of another salon is not found", async () => {
    const fake = fakeSupabase({ rpc: { admin_get_appointment: () => ({ data: detail({ salonId: "other" }) }) } });
    expect(await updateAppointment(ctxWith(fake), APPT, { note: "x" })).toMatchObject({ ok: false, error: { status: 404 } });
  });

  it("empty update is rejected", async () => {
    expect(await updateAppointment(ctxWith(fakeSupabase({})), APPT, {})).toMatchObject({ ok: false, error: { status: 422 } });
  });
});

describe("status changes", () => {
  it("cancel passes notify and maps 'already cancelled' (SF422) to 422", async () => {
    const ok = fakeSupabase({ rpc: { admin_cancel_appointment: () => ({ data: null }) } });
    expect(await cancelAppointment(ctxWith(ok), APPT, { notify: false })).toMatchObject({ ok: true, data: { status: "cancelled" } });
    expect(ok.calls[0].args).toMatchObject({ p_notify: false });
    const again = fakeSupabase({ rpc: { admin_cancel_appointment: () => ({ error: { code: "SF422", message: "Termina ni mogoče odpovedati." } }) } });
    expect(await cancelAppointment(ctxWith(again), APPT)).toMatchObject({ ok: false, error: { status: 422, message: "Termina ni mogoče odpovedati." } });
  });

  it("status accepts only allowed values", async () => {
    const fake = fakeSupabase({ rpc: { admin_set_appointment_status: () => ({ data: null }) } });
    expect(await setAppointmentStatus(ctxWith(fake), APPT, { status: "completed" })).toMatchObject({ ok: false, error: { status: 422 } });
    expect(await setAppointmentStatus(ctxWith(fake), APPT, { status: "in_progress" })).toMatchObject({ ok: true });
  });

  it("complete validates times and returns the visit id", async () => {
    const fake = fakeSupabase({ rpc: { admin_complete_appointment: () => ({ data: "visit-1" }) } });
    expect(await completeAppointment(ctxWith(fake), APPT, { actualStartAt: at("10:00"), actualEndAt: at("09:00") }))
      .toMatchObject({ ok: false, error: { fieldErrors: { actualEndAt: "Konec mora biti za začetkom." } } });
    expect(await completeAppointment(ctxWith(fake), APPT, { actualStartAt: at("09:00"), actualEndAt: plus(at("09:00"), 28), finalPriceCents: 2000 }))
      .toMatchObject({ ok: true, data: { visitId: "visit-1" } });
    expect(fake.calls[0].args).toMatchObject({ p_final_price_cents: 2000 });
  });

  it("invalid ids are 404 without DB calls", async () => {
    const fake = fakeSupabase({});
    expect(await cancelAppointment(ctxWith(fake), "1 or 1=1")).toMatchObject({ ok: false, error: { status: 404 } });
    expect(fake.calls).toHaveLength(0);
  });
});

describe("createCustomer (shared CRM service)", () => {
  it("rejects duplicates with 409 unless reuse is requested", async () => {
    const fake = fakeSupabase({ table: () => ({ error: { code: "23505", message: "duplicate" } }) });
    expect(await createCustomer(ctxWith(fake), { firstName: "Ana", phone: "041111111" }))
      .toMatchObject({ ok: false, error: { status: 409, fieldErrors: { phone: expect.any(String) } } });
  });
});
