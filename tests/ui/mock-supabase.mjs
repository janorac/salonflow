// Minimal Supabase stand-in for UI smoke tests (no Docker available).
// Serves canned rows for /rest/v1 and a fake user for /auth/v1, and logs
// every write so tests can assert what the Server Actions sent.
// NOT a security test – RLS/permissions are tested in tests/sql.
import http from "node:http";

const PORT = Number(process.env.MOCK_PORT ?? 54399);
const ROLE = process.env.MOCK_ROLE ?? "owner";
const SALON = "11111111-1111-4111-8111-111111111111";
const USER = "22222222-2222-4222-8222-222222222222";
const now = new Date();
const iso = (h, m = 0) => {
  const d = new Date(now);
  d.setUTCHours(h - 1, m, 0, 0); // ~ local CET
  return d.toISOString();
};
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
  salon_settings: [{ min_notice_minutes: 60, max_advance_days: 60, slot_interval_minutes: 15, reminder_hours_before: 24, booking_page_enabled: true, privacy_notice: null }],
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

const b64url = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
export const accessToken = `${b64url({ alg: "HS256", typ: "JWT" })}.${b64url({
  sub: USER, email: "marko@example.com", role: "authenticated", aud: "authenticated",
  exp: Math.floor(Date.now() / 1000) + 3600, iat: Math.floor(Date.now() / 1000), session_id: "s1",
})}.c2ln`;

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
    if (url.pathname === "/__writes") return send(200, writes);
    if (url.pathname === "/auth/v1/user") {
      return send(200, { id: USER, email: "marko@example.com", aud: "authenticated", role: "authenticated", app_metadata: {}, user_metadata: {}, created_at: now.toISOString() });
    }
    if (url.pathname.startsWith("/auth/v1/")) return send(200, {});

    const m = /^\/rest\/v1\/(rpc\/)?([a-z_]+)$/.exec(url.pathname);
    if (!m) return send(404, { message: "not found" });
    const [, isRpc, name] = m;
    if (isRpc) {
      writes.push({ method: "RPC", name, body: body ? JSON.parse(body) : null });
      return send(200, rpc[name] ?? null);
    }
    if (req.method !== "GET" && req.method !== "HEAD") {
      writes.push({ method: req.method, table: name, query: url.search, body: body ? JSON.parse(body) : null });
      const rows = body ? [].concat(JSON.parse(body)) : [{}];
      return send(req.method === "POST" ? 201 : 200, rows.map((r, i) => ({ id: r.id ?? `new-${i}`, salon_id: SALON, ...r })));
    }
    let rows = tables[name] ?? [];
    const idEq = url.searchParams.get("id");
    if (idEq?.startsWith("eq.")) rows = rows.filter((r) => r.id === idEq.slice(3));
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
