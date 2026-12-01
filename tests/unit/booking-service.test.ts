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

  it("books a new customer in ONE transactional call (no separate customer insert)", async () => {
    const fake = bookingFake({
      admin_create_appointment_new_customer: (a) => ({ data: { id: APPT, startAt: a.p_start_at, idempotentReplay: false, customerId: "c-new" } }),
    });
    const r = await createAppointment(ctxWith(fake), {
      ...baseInput, customerId: undefined, newCustomer: { firstName: "Eva", phone: "041 777 888" },
    });
    expect(r).toMatchObject({ ok: true, status: 201, data: { customerId: "c-new" } });
    const call = fake.calls.find((c) => c.name === "admin_create_appointment_new_customer")!.args as Record<string, unknown>;
    expect(call).toMatchObject({ p_first_name: "Eva", p_phone_normalized: "+38641777888", p_salon_id: SALON });
    expect(fake.calls.some((c) => c.kind === "table")).toBe(false);
    expect(fake.calls.some((c) => c.name === "admin_create_appointment")).toBe(false);
  });

  it("a failed booking with a new customer creates no customer (409 from the DB)", async () => {
    const fake = bookingFake({
      admin_create_appointment_new_customer: () => ({ error: { code: "23P01", message: "conflict" } }),
    });
    const r = await createAppointment(ctxWith(fake), { ...baseInput, customerId: undefined, newCustomer: { firstName: "Eva" } });
    expect(r).toMatchObject({ ok: false, error: { status: 409 } });
    expect(fake.calls.some((c) => c.kind === "table")).toBe(false); // the DB rolled back the customer insert
  });

  it("a failed pre-check with a new customer never reaches the DB", async () => {
    const fake = bookingFake();
    const r = await createAppointment(ctxWith(fake), { ...baseInput, startAt: at("11:00"), customerId: undefined, newCustomer: { firstName: "Eva" } });
    expect(r).toMatchObject({ ok: false, error: { status: 409 } });
    expect(fake.calls.some((c) => c.kind === "table" || c.name.startsWith("admin_create"))).toBe(false);
  });

  it("concurrent duplicate: pre-check conflicts because the twin request already committed -> replay, not 409", async () => {
    let lookups = 0;
    const fake = bookingFake({
      // first lookup: nothing yet; the twin commits; second lookup finds it
      admin_find_by_idempotency_key: () => (++lookups === 1 ? { data: null } : { data: { id: APPT, startAt: at("11:00") } }),
    });
    const r = await createAppointment(ctxWith(fake), { ...baseInput, startAt: at("11:00") }); // slot now busy (twin)
    expect(r).toMatchObject({ ok: true, status: 200, data: { id: APPT, idempotentReplay: true } });
    expect(fake.calls.some((c) => c.name === "admin_create_appointment")).toBe(false);
  });

  it("DB-level replay (twin won inside the transaction) is returned as 200", async () => {
    const fake = bookingFake({ admin_create_appointment: (a) => ({ data: { id: APPT, startAt: a.p_start_at, idempotentReplay: true } }) });
    expect(await createAppointment(ctxWith(fake), baseInput)).toMatchObject({ ok: true, status: 200, data: { idempotentReplay: true } });
  });

  it("passes the schedule version for an 'inside working hours' booking, none when outside hours was confirmed", async () => {
    const fake = bookingFake({ admin_availability_data: () => ({ data: availability({ scheduleVersion: 7 }) }) });
    await createAppointment(ctxWith(fake), baseInput);
    expect((fake.calls.find((c) => c.name === "admin_create_appointment")!.args as Record<string, unknown>).p_schedule_version).toBe(7);
    const fake2 = bookingFake({ admin_availability_data: () => ({ data: availability({ scheduleVersion: 7 }) }) });
    await createAppointment(ctxWith(fake2), { ...baseInput, startAt: at("18:00"), allowOutsideWorkingHours: true });
    expect((fake2.calls.find((c) => c.name === "admin_create_appointment")!.args as Record<string, unknown>).p_schedule_version).toBeNull();
  });

  it("schedule changed meanwhile (SF412): checks again with the new schedule -> now outside hours -> 422, nothing booked", async () => {
    let n = 0;
    const fake = bookingFake({
      // 1st load: open 08–16 (v1); 2nd load: the day was closed (v2)
      admin_availability_data: () => ({ data: ++n === 1 ? availability({ scheduleVersion: 1 })
        : availability({ scheduleVersion: 2, exceptions: [{ date: MON, isClosed: true, start: null, end: null }] }) }),
      admin_create_appointment: () => ({ error: { code: "SF412", message: "Urnik se je vmes spremenil." } }),
    });
    const r = await createAppointment(ctxWith(fake), baseInput);
    expect(r).toMatchObject({ ok: false, error: { status: 422, code: "outside_working_hours" } });
    expect(fake.calls.filter((c) => c.name === "admin_create_appointment")).toHaveLength(1);
  });

  it("schedule changed meanwhile but the slot is still fine: second attempt books with the new version", async () => {
    let n = 0;
    const fake = bookingFake({
      admin_availability_data: () => ({ data: availability({ scheduleVersion: ++n }) }),
      admin_create_appointment: (a) => (a.p_schedule_version === 1
        ? { error: { code: "SF412", message: "x" } } : { data: { id: APPT, startAt: a.p_start_at, idempotentReplay: false } }),
    });
    expect(await createAppointment(ctxWith(fake), baseInput)).toMatchObject({ ok: true, status: 201 });
  });

  it("schedule keeps changing: gives up after 2 attempts with 409 schedule_changed", async () => {
    const fake = bookingFake({ admin_create_appointment: () => ({ error: { code: "SF412", message: "Urnik se je vmes spremenil." } }) });
    expect(await createAppointment(ctxWith(fake), baseInput)).toMatchObject({ ok: false, error: { status: 409, code: "schedule_changed" } });
    expect(fake.calls.filter((c) => c.name === "admin_create_appointment")).toHaveLength(2);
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

  it("move: stale schedule (SF412) is re-checked once with the current schedule", async () => {
    let n = 0;
    const fake = fakeSupabase({
      rpc: {
        admin_get_appointment: () => ({ data: detail() }),
        admin_availability_data: () => ({ data: availability({ scheduleVersion: ++n }) }),
        admin_update_appointment: (a) => (a.p_schedule_version === 1 ? { error: { code: "SF412", message: "x" } } : { data: { changed: true } }),
      },
    });
    expect((await updateAppointment(ctxWith(fake), APPT, { startAt: at("10:15") })).ok).toBe(true);
    expect(fake.calls.filter((c) => c.name === "admin_update_appointment").map((c) => (c.args as Record<string, unknown>).p_schedule_version)).toEqual([1, 2]);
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
  it("cancel passes notify and maps 'cannot cancel' (SF422, e.g. completed) to 422", async () => {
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

import { toDomainError } from "@/lib/booking/errors";
describe("PostgreSQL error -> HTTP mapping", () => {
  it.each([
    ["23P01", 409, "slot_taken"], ["SF409", 409, "slot_taken"], ["23505", 409, "duplicate"],
    ["40P01", 409, "retry"], ["40001", 409, "retry"],
    ["SF403", 403, "forbidden"], ["42501", 403, "forbidden"],
    ["SF404", 404, "not_found"], ["PGRST116", 404, "not_found"],
    ["SF422", 422, "invalid"], ["23503", 422, "invalid_reference"], ["23514", 422, "invalid"], ["22P02", 422, "invalid"], ["22007", 422, "invalid"],
    ["XX000", 500, "internal"],
  ])("%s -> %i %s", (code, status, c) => {
    expect(toDomainError({ code, message: "x" })).toMatchObject({ status, code: c });
  });
  it("never leaks internal messages for unknown errors", () => {
    expect(toDomainError({ code: "XX000", message: "relation secret does not exist" }).message).not.toContain("secret");
  });
});
