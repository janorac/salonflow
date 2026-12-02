import { randomBytes } from "node:crypto";
// Minimal Supabase stand-in for UI smoke tests (no Docker available).
// Serves canned rows for /rest/v1 and a fake user for /auth/v1, and logs
// every write so tests can assert what the Server Actions sent.
// NOT a security test – RLS/permissions are tested in tests/sql.
import http from "node:http";

const PORT = Number(process.env.MOCK_PORT ?? 54399);
let ROLE = process.env.MOCK_ROLE ?? "owner";
const SALON = "11111111-1111-4111-8111-111111111111";
const USER = "22222222-2222-4222-8222-222222222222";
const now = new Date();
const TZ = "Europe/Ljubljana";
const tzOffsetMin = (date) => {
  const local = new Date(date.toLocaleString("en-US", { timeZone: TZ }));
  const utc = new Date(date.toLocaleString("en-US", { timeZone: "UTC" }));
  return Math.round((local - utc) / 60000);
};
const todayLocal = new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(now); // YYYY-MM-DD
// local wall-clock hour h (may exceed 24 for following days) of today -> ISO
const iso = (h, m = 0) => {
  const base = Date.parse(`${todayLocal}T00:00:00Z`) + (h * 60 + m) * 60000;
  return new Date(base - tzOffsetMin(new Date(base)) * 60000).toISOString();
};
const plusMin = (isoStr, min) => new Date(Date.parse(isoStr) + min * 60000).toISOString();
const plusDays = (n) => new Date(now.getTime() + n * 86400000).toISOString().slice(0, 10);

const services = [
  { id: "a0000000-0000-4000-8000-000000000001", name: "Moško striženje", description: "Škarje in strojček", price_cents: 1800, default_duration_minutes: 30, buffer_minutes: 5, is_bookable_online: true, is_active: true },
  { id: "a0000000-0000-4000-8000-000000000002", name: "Žensko striženje", description: null, price_cents: 3000, default_duration_minutes: 45, buffer_minutes: 10, is_bookable_online: true, is_active: true },
  { id: "a0000000-0000-4000-8000-000000000003", name: "Barvanje", description: null, price_cents: 5500, default_duration_minutes: 90, buffer_minutes: 15, is_bookable_online: false, is_active: true },
  { id: "a0000000-0000-4000-8000-000000000004", name: "Trajna", description: null, price_cents: 6000, default_duration_minutes: 120, buffer_minutes: 15, is_bookable_online: true, is_active: false },
];
const customers = [
  { id: "c0000000-0000-4000-8000-000000000001", first_name: "Ana", last_name: "Novak", phone: "041 111 111", email: "ana@example.com", notes: "Barva 7.1, rada ima kratko ob straneh.", created_at: now.toISOString() },
  { id: "c0000000-0000-4000-8000-000000000002", first_name: "Bojan", last_name: "Kranjc", phone: "040 222 222", email: null, notes: null, created_at: now.toISOString() },
  { id: "c0000000-0000-4000-8000-000000000003", first_name: "Žiga", last_name: "Šuštar", phone: "031 333 333", email: null, notes: null, created_at: now.toISOString() },
];
const appointments = [
  { id: "b1", start_at: iso(9), service_end_at: iso(9, 30), status: "completed", price_cents: 1800, customer: { first_name: "Bojan", last_name: "Kranjc" }, service: { name: "Moško striženje" }, visit: [{ actual_duration_minutes: 28, final_price_cents: 1800 }] },
  { id: "b2", start_at: iso(11), service_end_at: iso(11, 45), status: "confirmed", price_cents: 3000, customer: { first_name: "Ana", last_name: "Novak" }, service: { name: "Žensko striženje" }, visit: [] },
  { id: "b3", start_at: iso(14), service_end_at: iso(14, 30), status: "cancelled", price_cents: 1800, customer: { first_name: "Žiga", last_name: "Šuštar" }, service: { name: "Moško striženje" }, visit: [] },
];
const tables = {
  salon_memberships: [{ role: ROLE, salon: { id: SALON, name: "Frizerstvo Marko", slug: "frizerstvo-marko", timezone: "Europe/Ljubljana" } }],
  salons: [{ id: SALON, name: "Frizerstvo Marko", slug: "frizerstvo-marko", address: "Slovenska 1, Ljubljana", phone: "01 234 56 78", email: "info@marko.si" }],
  salon_settings: [{ min_notice_minutes: 60, max_advance_days: 60, slot_interval_minutes: 15, reminder_hours_before: 24, booking_page_enabled: true, privacy_notice: null, retention_months: 24, sms_enabled: true, sms_monthly_limit: 300 }],
  services,
  customers,
  appointments,
  working_hours: [
    { weekday: 1, start_time: "08:00:00", end_time: "16:00:00" }, { weekday: 2, start_time: "08:00:00", end_time: "16:00:00" },
    { weekday: 3, start_time: "08:00:00", end_time: "12:00:00" }, { weekday: 3, start_time: "13:00:00", end_time: "17:00:00" },
    { weekday: 4, start_time: "08:00:00", end_time: "16:00:00" }, { weekday: 5, start_time: "08:00:00", end_time: "14:00:00" },
  ],
  schedule_exceptions: [
    ...[10, 11, 12].map((d) => ({ exception_date: plusDays(d), is_closed: true, start_time: null, end_time: null, reason: "Dopust" })),
    { exception_date: plusDays(20), is_closed: false, start_time: "09:00:00", end_time: "12:00:00", reason: "Sobota pred prazniki" },
  ],
  blocked_times: [{ id: "d0000000-0000-4000-8000-000000000001", start_at: iso(36), end_at: iso(37), reason: "Zobozdravnik" }],
};
const rpc = {
  customer_service_summary: services.filter((s) => s.is_active).map((s, i) => ({
    service_id: s.id, service_name: s.name, default_duration_minutes: s.default_duration_minutes, default_buffer_minutes: s.buffer_minutes,
    custom_duration_minutes: i === 0 ? 20 : null, custom_buffer_minutes: null, preference_notes: null,
    visit_count: i === 1 ? 4 : i === 0 ? 2 : 0, avg_actual_minutes: i === 1 ? 58 : i === 0 ? 22 : null,
  })),
  admin_save_working_hours: 6,
  admin_set_schedule_exception: 3,
  admin_add_blocked_time: { id: "new", overlappingAppointments: 1 },
  admin_move_service: null,
};


// ---------------------------------------------------------------- calendar state (Faza 4)
const cust = (c) => ({ id: c.id, firstName: c.first_name, lastName: c.last_name, phone: c.phone });
const mkAppt = (id, h, m, s, c, status, source = "manual") => {
  const startAt = iso(h, m);
  return {
    id, startAt, serviceEndAt: plusMin(startAt, s.default_duration_minutes),
    blockEndAt: plusMin(startAt, s.default_duration_minutes + s.buffer_minutes),
    durationMinutes: s.default_duration_minutes, bufferMinutes: s.buffer_minutes, priceCents: s.price_cents,
    status, source, note: null, customer: cust(c), service: { id: s.id, name: s.name },
  };
};
const calAppointments = [
  mkAppt("e0000000-0000-4000-8000-000000000001", 9, 0, services[0], customers[1], "completed"),
  mkAppt("e0000000-0000-4000-8000-000000000002", 11, 0, services[1], customers[0], "confirmed", "phone"),
  mkAppt("e0000000-0000-4000-8000-000000000003", 14, 0, services[0], customers[2], "cancelled"),
];
// a far-future booking used by the "block over an existing appointment" UI test (15 Jan 2027, 12:15 local)
calAppointments.push({ ...mkAppt("e0000000-0000-4000-8000-000000000050", 0, 0, services[0], customers[0], "confirmed"),
  startAt: "2027-01-15T11:15:00.000Z", serviceEndAt: "2027-01-15T11:45:00.000Z", blockEndAt: "2027-01-15T11:50:00.000Z" });
const calBlocked = [{ id: "d0000000-0000-4000-8000-0000000000c1", startAt: iso(12, 30), endAt: iso(13, 0), reason: "Kosilo" }];
const calSettings = { minNoticeMinutes: 60, maxAdvanceDays: 60, slotIntervalMinutes: 15 };
const calHours = [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, start: "08:00", end: "16:00" }));
const ACTIVE = ["confirmed", "in_progress"];
let seq = 100;
const conflict = { status: 409, data: { code: "23P01", message: "conflicting key value violates exclusion constraint \"appointments_no_overlap\"", details: null, hint: null } };

const idempotencyKeys = new Map();
const dynamicRpc = {
  admin_find_by_idempotency_key: (b) => {
    const id = idempotencyKeys.get(b.p_key);
    const a = id && calAppointments.find((x) => x.id === id);
    return { data: a ? { id: a.id, startAt: a.startAt, idempotentReplay: true } : null };
  },
  admin_get_appointment: (b) => {
    if (b.p_appointment_id === "f0000000-0000-4000-8000-00000000f0f0") {
      return { status: 403, data: { code: "SF403", message: "Ni dostopa." } }; // appointment of another salon
    }
    const a = calAppointments.find((x) => x.id === b.p_appointment_id);
    if (!a) return { status: 400, data: { code: "SF404", message: "Termin ne obstaja." } };
    return { data: { ...a, salonId: SALON, customer: { ...a.customer, email: null }, createdAt: a.startAt, updatedAt: a.startAt, cancelledAt: null, visit: null } };
  },
  admin_calendar_data: (b) => ({
    data: {
      timezone: TZ, staffId: "st", settings: calSettings, workingHours: calHours, exceptions: [],
      appointments: calAppointments.filter((a) => a.startAt < b.p_to && a.blockEndAt > b.p_from).sort((x, y) => x.startAt.localeCompare(y.startAt)),
      blocked: calBlocked.filter((x) => x.startAt < b.p_to && x.endAt > b.p_from),
    },
  }),
  admin_availability_data: (b) => {
    const s = services.find((x) => x.id === b.p_service_id);
    if (!s) return { status: 400, data: { code: "SF404", message: "Storitev ne obstaja." } };
    return {
      data: {
        timezone: TZ, staffId: "st", durationMinutes: s.default_duration_minutes, bufferMinutes: s.buffer_minutes, priceCents: s.price_cents,
        settings: calSettings, workingHours: calHours, exceptions: [],
        busy: [
          ...calAppointments.filter((a) => ACTIVE.includes(a.status) && a.id !== b.p_exclude_appointment_id).map((a) => ({ start: a.startAt, end: a.blockEndAt })),
          ...calBlocked.map((x) => ({ start: x.startAt, end: x.endAt })),
        ],
      },
    };
  },
  admin_create_appointment_new_customer: (b) => {
    // emulates ONE transaction: the customer only exists if the booking succeeds
    if (b.p_note === "RACE") return conflict;
    const known = b.p_idempotency_key && idempotencyKeys.get(b.p_idempotency_key);
    if (known) return { data: { id: known, startAt: calAppointments.find((x) => x.id === known).startAt, idempotentReplay: true } };
    const c = { id: `c0000000-0000-4000-8000-0000000008${String(customers.length).padStart(2, "0")}`, first_name: b.p_first_name, last_name: b.p_last_name ?? "", phone: b.p_phone, email: b.p_email };
    customers.push(c);
    const r = dynamicRpc.admin_create_appointment({ ...b, p_customer_id: c.id });
    return { data: { ...r.data, customerId: c.id, customerReused: false } };
  },
  admin_create_appointment: (b) => {
    if (b.p_note === "RACE") return conflict; // simulate a booking that won the race in the DB
    const known = b.p_idempotency_key && idempotencyKeys.get(b.p_idempotency_key);
    if (known) return { data: { id: known, startAt: calAppointments.find((x) => x.id === known).startAt, idempotentReplay: true } };
    const s = services.find((x) => x.id === b.p_service_id);
    const c = customers.find((x) => x.id === b.p_customer_id) ?? { id: b.p_customer_id, first_name: "?", last_name: "", phone: null };
    const id = `e0000000-0000-4000-8000-000000000${seq++}`;
    const a = { ...mkAppt(id, 0, 0, s, c, "confirmed", b.p_source), startAt: b.p_start_at };
    a.serviceEndAt = plusMin(a.startAt, a.durationMinutes);
    a.blockEndAt = plusMin(a.startAt, a.durationMinutes + a.bufferMinutes);
    a.note = b.p_note;
    calAppointments.push(a);
    if (b.p_idempotency_key) idempotencyKeys.set(b.p_idempotency_key, id);
    return { data: { id, startAt: a.startAt, idempotentReplay: false } };
  },
  admin_update_appointment: (b) => {
    const a = calAppointments.find((x) => x.id === b.p_appointment_id);
    if (!a) return { status: 400, data: { code: "SF404", message: "Termin ne obstaja." } };
    if (b.p_note === "RACE") return conflict;
    a.startAt = b.p_start_at ?? a.startAt;
    a.serviceEndAt = plusMin(a.startAt, a.durationMinutes);
    a.blockEndAt = plusMin(a.startAt, a.durationMinutes + a.bufferMinutes);
    if (b.p_update_note) a.note = b.p_note || null;
    return { data: { id: a.id, startAt: a.startAt, changed: true } };
  },
  admin_cancel_appointment: (b) => {
    const a = calAppointments.find((x) => x.id === b.p_appointment_id);
    if (a && !["confirmed", "in_progress", "cancelled"].includes(a.status)) {
      return { status: 400, data: { code: "SF422", message: "Termina ni mogoče odpovedati." } };
    }
    if (a) a.status = "cancelled"; // already cancelled -> no-op (idempotent)
    return { data: null };
  },
  admin_add_blocked_time: (b) => {
    const id = `d0000000-0000-4000-8000-0000000001${String(calBlocked.length).padStart(2, "0")}`;
    calBlocked.push({ id, startAt: b.p_start_at, endAt: b.p_end_at, reason: b.p_reason ?? null });
    const overlapping = calAppointments.filter((a) => ACTIVE.includes(a.status) && a.startAt < b.p_end_at && a.blockEndAt > b.p_start_at).length;
    return { data: { id, overlappingAppointments: overlapping } };
  },
  admin_set_appointment_status: (b) => {
    const a = calAppointments.find((x) => x.id === b.p_appointment_id);
    if (a) a.status = b.p_status;
    return { data: null };
  },
  admin_complete_appointment: (b) => {
    const a = calAppointments.find((x) => x.id === b.p_appointment_id);
    if (a) a.status = "completed";
    return { data: "f0000000-0000-4000-8000-000000000001" };
  },
};

// ---------------------------------------------------------------- public booking (Faza 6)
const PUBLIC_SLUG = "frizerstvo-marko";
const publicKeys = new Map();
const tokens = new Map(); // token -> appointment id
const rateBuckets = new Map();
const publicServices = () => services.filter((x) => x.is_active && x.is_bookable_online);
const overlapsActive = (start, end, excludeId) =>
  calAppointments.some((a) => ACTIVE.includes(a.status) && a.id !== excludeId && a.startAt < end && a.blockEndAt > start)
  || calBlocked.some((b) => b.startAt < end && b.endAt > start);
const replayDto = (a) => ({ startAt: a.startAt, serviceEndAt: a.serviceEndAt, durationMinutes: a.durationMinutes, priceCents: a.priceCents,
  serviceName: a.service.name, salonName: "Frizerstvo Marko", idempotentReplay: true });

Object.assign(dynamicRpc, {
  public_salon: (b) => (b.p_slug !== PUBLIC_SLUG ? { data: null } : {
    data: { id: SALON, name: "Frizerstvo Marko", slug: PUBLIC_SLUG, address: "Slovenska 1, Ljubljana", phone: "01 234 56 78",
      timezone: TZ, privacyNotice: null, smsNotifications: true,
      services: publicServices().map((x) => ({ id: x.id, name: x.name, description: x.description, priceCents: x.price_cents, durationMinutes: x.default_duration_minutes })) },
  }),
  public_availability_data: (b) => {
    const svc = publicServices().find((x) => x.id === b.p_service_id);
    if (b.p_slug !== PUBLIC_SLUG || !svc) return { status: 400, data: { code: "SF404", message: "Salon ali storitev ni na voljo." } };
    return { data: { timezone: TZ, staffId: "st", durationMinutes: svc.default_duration_minutes, bufferMinutes: svc.buffer_minutes, priceCents: svc.price_cents,
      settings: calSettings, workingHours: calHours, exceptions: [],
      busy: [...calAppointments.filter((a) => ACTIVE.includes(a.status)).map((a) => ({ start: a.startAt, end: a.blockEndAt })),
             ...calBlocked.map((x) => ({ start: x.startAt, end: x.endAt }))] } };
  },
  public_find_booking_by_key: (b) => {
    const id = b.p_slug === PUBLIC_SLUG && b.p_key.startsWith("pub:") && publicKeys.get(b.p_key);
    const a = id && calAppointments.find((x) => x.id === id);
    return { data: a ? replayDto(a) : null };
  },
  public_create_booking: (b) => {
    if (b.p_note === "RACE") return conflict;
    const known = publicKeys.get(b.p_idempotency_key);
    if (known) return { data: replayDto(calAppointments.find((x) => x.id === known)) };
    const svc = publicServices().find((x) => x.id === b.p_service_id);
    if (!svc) return { status: 400, data: { code: "SF404", message: "Salon ali storitev ni na voljo." } };
    const end = plusMin(b.p_start_at, svc.default_duration_minutes + svc.buffer_minutes);
    if (overlapsActive(b.p_start_at, end)) return conflict; // emulates the exclusion constraint
    let c = customers.find((x) => normalize(x.phone) === b.p_phone_normalized);
    if (!c) {
      c = { id: `c0000000-0000-4000-8000-0000000007${String(customers.length).padStart(2, "0")}`, first_name: b.p_first_name, last_name: b.p_last_name, phone: b.p_phone, email: b.p_email };
      customers.push(c);
    }
    const id = `e0000000-0000-4000-8000-000000000${seq++}`;
    const a = { ...mkAppt(id, 0, 0, svc, c, "confirmed", "online"), startAt: b.p_start_at };
    a.serviceEndAt = plusMin(a.startAt, a.durationMinutes);
    a.blockEndAt = end;
    calAppointments.push(a);
    publicKeys.set(b.p_idempotency_key, id);
    const token = randomBytes(32).toString("hex");
    tokens.set(token, id);
    enqueue(a, "booking_confirmed", c.phone ? normalize(c.phone) : null, b.p_email || null, token);
    return { data: { id, startAt: a.startAt, serviceEndAt: a.serviceEndAt, durationMinutes: a.durationMinutes, priceCents: a.priceCents,
      idempotentReplay: false, cancelToken: token, serviceName: svc.name, salonName: "Frizerstvo Marko" } };
  },
  public_booking_by_token: (b) => {
    const a = calAppointments.find((x) => x.id === tokens.get(b.p_token));
    if (!a) return { data: null };
    return { data: { salonName: "Frizerstvo Marko", salonSlug: PUBLIC_SLUG, salonPhone: "01 234 56 78", salonAddress: "Slovenska 1, Ljubljana",
      serviceName: a.service.name, startAt: a.startAt, serviceEndAt: a.serviceEndAt, durationMinutes: a.durationMinutes, priceCents: a.priceCents,
      timezone: TZ, status: ACTIVE.includes(a.status) ? "confirmed" : a.status, canCancel: a.status === "confirmed" && a.startAt > new Date().toISOString(),
      notifications: { email: outbox.some((o) => o.appointment_id === a.id && o.channel === "email"), sms: outbox.some((o) => o.appointment_id === a.id && o.channel === "sms") },
      calendarUid: `uid-${a.id}` } };
  },
  public_cancel_booking: (b) => {
    const a = calAppointments.find((x) => x.id === tokens.get(b.p_token));
    if (!a || a.status !== "confirmed" || a.startAt <= new Date().toISOString()) {
      return { status: 400, data: { code: "SF404", message: "Povezava za odpoved ni veljavna." } };
    }
    a.status = "cancelled";
    const cust = customers.find((x) => x.id === a.customer?.id);
    enqueue(a, "booking_cancelled", cust?.phone ? normalize(cust.phone) : null, cust?.email || null, null);
    return { data: { startAt: a.startAt } };
  },
  rate_limit_hit: (b) => {
    const nowMs = Date.now();
    let bucket = rateBuckets.get(b.p_key);
    if (!bucket || bucket.start <= nowMs - b.p_window_seconds * 1000) bucket = { start: nowMs, hits: 0 };
    bucket.hits += 1;
    rateBuckets.set(b.p_key, bucket);
    return { data: { allowed: bucket.hits <= b.p_limit, remaining: Math.max(b.p_limit - bucket.hits, 0),
      retryAfterSeconds: Math.max(1, Math.ceil((bucket.start + b.p_window_seconds * 1000 - nowMs) / 1000)) } };
  },
});
const normalize = (phone) => {
  if (!phone) return null;
  let d = String(phone).replace(/[\s\-()./]/g, "");
  if (d.startsWith("00")) d = `+${d.slice(2)}`;
  if (!d.startsWith("+")) d = `+386${d.slice(1)}`;
  return d;
};

const b64url = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
export const accessToken = `${b64url({ alg: "HS256", typ: "JWT" })}.${b64url({
  sub: USER, email: "marko@example.com", role: "authenticated", aud: "authenticated",
  exp: Math.floor(Date.now() / 1000) + 3600, iat: Math.floor(Date.now() / 1000), session_id: "s1",
})}.c2ln`;

// ---------------------------------------------------------------- urnik po dnevih
const dayPlanSaves = [];
Object.assign(dynamicRpc, {
  admin_save_day_plan: (b) => {
    const days = b.p_days ?? [];
    const dates = days.map((d) => d.date);
    if (!days.length || days.length > 31 || new Set(dates).size !== dates.length) {
      return { status: 400, data: { code: "SF422", message: "Neveljaven načrt.", details: null, hint: null } };
    }
    dayPlanSaves.push(days);
    tables.schedule_exceptions = tables.schedule_exceptions.filter((e) => !dates.includes(e.exception_date));
    for (const d of days) {
      if (d.mode === "closed") tables.schedule_exceptions.push({ exception_date: d.date, is_closed: true, start_time: null, end_time: null, reason: d.reason ?? null });
      if (d.mode === "custom") for (const iv of d.intervals) {
        tables.schedule_exceptions.push({ exception_date: d.date, is_closed: false, start_time: iv.start + ":00", end_time: iv.end + ":00", reason: d.reason ?? null });
      }
    }
    return { data: { days: days.length, rows: 0, appointmentsOutside: days.some((d) => d.mode === "closed") ? 1 : 0 } };
  },
});

// ---------------------------------------------------------------- Faza 7: outbox + fake providers
const outbox = [];
const providerCalls = [];
let providerMode = "ok"; // ok | down | reject
function enqueue(a, template, phone, email, token) {
  const payload = { customerFirstName: a.customer?.first_name ?? "Stranka", salonName: "Frizerstvo Marko", salonPhone: "01 234 56 78",
    salonSlug: PUBLIC_SLUG, serviceName: a.service?.name ?? "Storitev", startAt: a.startAt, durationMinutes: a.durationMinutes,
    timezone: TZ, ...(token ? { cancelToken: token } : {}) };
  const base = { appointment_id: a.id, salon_id: SALON, template_key: template, attempts: 0, max_attempts: 5, status: "pending",
    scheduledAt: Date.now(), claim_token: null };
  if (phone) outbox.push({ ...base, id: `f0000000-0000-4000-8000-${String(outbox.length).padStart(12, "0")}`, channel: "sms", recipient: phone, payload: { ...payload } });
  if (email) outbox.push({ ...base, id: `f0000000-0000-4000-8000-${String(outbox.length).padStart(12, "0")}`, channel: "email", recipient: email, payload: { ...payload } });
}
Object.assign(dynamicRpc, {
  claim_notifications: (b) => {
    const nowMs = Date.now();
    const due = outbox.filter((r) => b.p_channels.includes(r.channel) && r.attempts < r.max_attempts && r.scheduledAt <= nowMs
      && (r.status === "pending" || r.status === "failed")).slice(0, b.p_limit);
    for (const r of due) { r.status = "processing"; r.attempts++; r.claim_token = randomBytes(16).toString("hex"); }
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    return { data: due.map(({ scheduledAt, ...r }) => r) };
  },
  reserve_sms_units: (b) => {
    const r = outbox.find((x) => x.id === b.p_id && x.status === "processing" && x.claim_token === b.p_claim_token);
    if (!r) return { data: false };
    r.sms_units = r.sms_units ?? b.p_units;
    return { data: true };
  },
  mark_notification_sent: (b) => {
    const r = outbox.find((x) => x.id === b.p_id && x.status === "processing" && x.claim_token === b.p_claim_token);
    if (!r) return { data: false };
    Object.assign(r, { status: "sent", provider_message_id: b.p_provider_message_id, claim_token: null });
    delete r.payload.cancelToken;
    return { data: true };
  },
  mark_notification_failed: (b) => {
    const r = outbox.find((x) => x.id === b.p_id && x.status === "processing" && x.claim_token === b.p_claim_token);
    if (!r) return { data: "lost" };
    const final = !b.p_retryable || r.attempts >= r.max_attempts;
    Object.assign(r, { status: "failed", error_message: b.p_error, claim_token: null,
      scheduledAt: final ? r.scheduledAt : Date.now() + Math.max((b.p_retry_after_seconds ?? 0) * 1000, 60_000 * 2 ** (r.attempts - 1)) });
    if (final) { r.max_attempts = r.attempts; delete r.payload.cancelToken; }
    return { data: final ? "failed" : "retry" };
  },
});
function fakeProvider(url, method, body, headers, send) {
  const call = { path: url.pathname, method, body: body ? JSON.parse(body) : null,
    auth: headers.authorization ?? null, idempotencyKey: headers["idempotency-key"] ?? null, accepted: false, duplicate: false };
  providerCalls.push(call);
  if (providerMode === "down") return send(503, { error: "unavailable" }, { "retry-after": "1" });
  if (url.pathname === "/infobip/sms/3/logs") {
    const id = url.searchParams.get("messageId");
    const hit = providerCalls.some((c) => c.accepted && c.path === "/infobip/sms/3/messages" && c.body?.messages?.[0]?.destinations?.[0]?.messageId === id);
    return send(200, { results: hit ? [{ messageId: id, status: { groupName: "DELIVERED" } }] : [] });
  }
  if (url.pathname === "/infobip/sms/3/messages") {
    if (headers.authorization !== "App mock-infobip-secret") return send(401, {});
    const m = JSON.parse(body).messages[0];
    const id = m.destinations[0].messageId;
    if (providerMode === "reject") return send(200, { messages: [{ messageId: id, status: { groupName: "REJECTED", name: "REJECTED_DESTINATION" } }] });
    call.accepted = true;
    if (providerMode === "lost") return send(502, { error: "gateway" }); // accepted, but the answer never arrives
    return send(200, { bulkId: "bulk", messages: [{ messageId: id, status: { groupName: "PENDING", name: "PENDING_ACCEPTED" } }] });
  }
  if (url.pathname === "/resend/emails") {
    if (headers.authorization !== "Bearer mock-resend-secret") return send(401, {});
    const key = headers["idempotency-key"];
    call.duplicate = providerCalls.some((c) => c !== call && c.accepted && c.idempotencyKey === key);
    call.accepted = !call.duplicate;
    if (providerMode === "lost" && !call.duplicate) return send(502, { error: "gateway" });
    return send(200, { id: `em_${key}` });
  }
  return send(404, {});
}

const writes = [];
const server = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    const url = new URL(req.url, "http://x");
    const send = (status, data, headers = {}) => {
      res.writeHead(status, { "content-type": "application/json", ...headers });
      res.end(data === undefined ? "" : JSON.stringify(data));
    };
    if (url.pathname.startsWith("/infobip/") || url.pathname.startsWith("/resend/")) return fakeProvider(url, req.method, body, req.headers, send);
    if (url.pathname === "/__providers") {
      if (url.searchParams.get("mode")) providerMode = url.searchParams.get("mode");
      if (url.searchParams.get("reset")) providerCalls.length = 0;
      return send(200, { mode: providerMode, calls: providerCalls });
    }
    if (url.pathname === "/__outbox") {
      if (url.searchParams.get("due")) outbox.forEach((r) => { r.scheduledAt = 0; });
      return send(200, outbox.map(({ payload, ...r }) => ({ ...r, hasToken: Boolean(payload.cancelToken) })));
    }
    if (url.pathname === "/__day_plan") return send(200, dayPlanSaves);
    if (url.pathname === "/__writes") return send(200, writes);
    if (url.pathname === "/__customers") return send(200, customers.map((c) => c.first_name));
    if (url.pathname === "/__appointments") return send(200, calAppointments.map((a) => ({ id: a.id, status: a.status, source: a.source, startAt: a.startAt })));
    if (url.pathname === "/__role") {
      ROLE = url.searchParams.get("role") ?? "owner";
      tables.salon_memberships[0].role = ROLE;
      return send(200, { role: ROLE });
    }
    if (url.pathname === "/auth/v1/user") {
      return send(200, { id: USER, email: "marko@example.com", aud: "authenticated", role: "authenticated", app_metadata: {}, user_metadata: {}, created_at: now.toISOString() });
    }
    if (url.pathname.startsWith("/auth/v1/")) return send(200, {});

    const m = /^\/rest\/v1\/(rpc\/)?([a-z_]+)$/.exec(url.pathname);
    if (!m) return send(404, { message: "not found" });
    const [, isRpc, name] = m;
    if (isRpc) {
      const parsedBody = body ? JSON.parse(body) : {};
      writes.push({ method: "RPC", name, body: parsedBody });
      if (dynamicRpc[name]) {
        const r = dynamicRpc[name](parsedBody);
        return send(r.status ?? 200, r.data);
      }
      return send(200, rpc[name] ?? null);
    }
    if (req.method !== "GET" && req.method !== "HEAD") {
      writes.push({ method: req.method, table: name, query: url.search, body: body ? JSON.parse(body) : null });
      const rows = body ? [].concat(JSON.parse(body)) : [{}];
      if (name === "customers" && req.method === "POST") {
        rows.forEach((r, i) => customers.push({ ...r, id: `c0000000-0000-4000-8000-0000000009${String(customers.length + i).padStart(2, "0")}` }));
        return send(201, rows.map((r, i) => ({ ...r, id: customers[customers.length - rows.length + i].id })));
      }
      return send(req.method === "POST" ? 201 : 200, rows.map((r, i) => ({ id: r.id ?? `new-${i}`, salon_id: SALON, ...r })));
    }
    let rows = tables[name] ?? [];
    const idEq = url.searchParams.get("id");
    if (idEq?.startsWith("eq.")) rows = rows.filter((r) => r.id === idEq.slice(3));
    if (name === "appointments" && idEq?.startsWith("eq.") && rows.length === 0) {
      rows = calAppointments.filter((a) => a.id === idEq.slice(3)).map((a) => ({
        id: a.id, customer_id: a.customer.id, service_id: a.service.id, start_at: a.startAt,
        duration_minutes: a.durationMinutes, buffer_minutes: a.bufferMinutes, status: a.status,
      }));
    }
    const total = rows.length;
    const headers = { "content-range": `0-${Math.max(total - 1, 0)}/${total}` };
    if (req.method === "HEAD") return send(200, undefined, headers);
    if ((req.headers.accept ?? "").includes("vnd.pgrst.object")) {
      return rows.length ? send(200, rows[0], headers) : send(406, { code: "PGRST116", message: "no rows" });
    }
    return send(200, rows, headers);
  });
});
server.listen(PORT, () => console.log(`mock supabase on ${PORT} (role ${ROLE})`));
