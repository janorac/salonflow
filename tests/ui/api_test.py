"""Admin API integration test: real Next.js route handlers (production build)
against the mock Supabase. Checks auth, CSRF, roles, status codes and what
reaches the database layer. Usage: python3 tests/ui/api_test.py <base_url> <mock_url>"""
import base64, json, sys, threading, time, urllib.error, urllib.request
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

base, mock = sys.argv[1], sys.argv[2]
TZ = ZoneInfo("Europe/Ljubljana")
SALON = "11111111-1111-4111-8111-111111111111"
SERVICE = "a0000000-0000-4000-8000-000000000001"   # 30 + 5 min
ANA = "c0000000-0000-4000-8000-000000000001"
COMPLETED = "e0000000-0000-4000-8000-000000000001"

def b64url(obj):
    return base64.urlsafe_b64encode(json.dumps(obj).encode()).decode().rstrip("=")

now = int(time.time())
token = ".".join([b64url({"alg": "HS256", "typ": "JWT"}), b64url({
    "sub": "22222222-2222-4222-8222-222222222222", "email": "marko@example.com", "role": "authenticated",
    "aud": "authenticated", "exp": now + 3600, "iat": now, "session_id": "s1"}), "c2ln"])
session = {"access_token": token, "refresh_token": "r", "expires_in": 3600, "expires_at": now + 3600, "token_type": "bearer",
           "user": {"id": "22222222-2222-4222-8222-222222222222", "email": "marko@example.com", "aud": "authenticated",
                    "app_metadata": {}, "user_metadata": {}, "created_at": "2026-01-01T00:00:00Z"}}
COOKIE = "sb-127-auth-token=base64-" + base64.urlsafe_b64encode(json.dumps(session).encode()).decode().rstrip("=")

failures = []
def check(cond, msg):
    print(("ok - " if cond else "FAIL - ") + msg)
    if not cond: failures.append(msg)

def call(method, path, body=None, auth="cookie", origin=True, headers=None, raw=None, content_type="application/json"):
    h = dict(headers or {})
    if auth == "cookie": h["Cookie"] = COOKIE
    elif auth == "bearer": h["Authorization"] = f"Bearer {token}"
    elif auth and auth.startswith("Bearer"): h["Authorization"] = auth
    if origin is True: h["Origin"] = base
    elif isinstance(origin, str): h["Origin"] = origin
    data = None
    if raw is not None: data = raw.encode()
    elif body is not None: data = json.dumps(body).encode()
    if data is not None and content_type: h["Content-Type"] = content_type
    req = urllib.request.Request(base + path, data=data, method=method, headers=h)
    try:
        with urllib.request.urlopen(req) as r:
            return r.status, json.loads(r.read() or b"null"), {k.lower(): v for k, v in r.headers.items()}
    except urllib.error.HTTPError as e:
        payload = e.read()
        try: payload = json.loads(payload)
        except Exception: payload = payload.decode(errors="replace")[:200]
        return e.code, payload, {k.lower(): v for k, v in e.headers.items()}

def rpc_calls(name):
    return [x for x in json.loads(urllib.request.urlopen(f"{mock}/__writes").read()) if x.get("name") == name]

def set_role(role):
    urllib.request.urlopen(f"{mock}/__role?role={role}").read()

day = (datetime.now(TZ) + timedelta(days=10)).date()
def local(h, m=0):
    return datetime(day.year, day.month, day.day, h, m, tzinfo=TZ).isoformat()

# ------------------------------------------------------------------ auth & CSRF
s, b, _ = call("GET", "/api/admin/dashboard", auth=None)
check(s == 401 and b["error"]["code"] == "unauthorized", f"no session -> 401 ({s})")
s, b, h = call("GET", "/api/admin/dashboard")
check(s == 200 and "visitCount" in b["data"] and h.get("cache-control") == "no-store", f"dashboard with session -> 200, no-store ({s})")
s, b, _ = call("POST", "/api/admin/customers", {"firstName": "X"}, origin=None)
check(s == 403 and b["error"]["code"] == "csrf", f"cookie write without Origin -> 403 csrf ({s})")
s, b, _ = call("POST", "/api/admin/customers", {"firstName": "X"}, origin="https://evil.example")
check(s == 403 and b["error"]["code"] == "csrf", f"cookie write from foreign origin -> 403 ({s})")
s, b, _ = call("GET", "/api/admin/dashboard", auth="Bearer not-a-jwt", origin=None)
check(s == 401, f"invalid bearer token -> 401 ({s})")
s, b, _ = call("GET", "/api/admin/dashboard", headers={"X-Salon-Id": "99999999-9999-4999-8999-999999999999"})
check(s == 403 and b["error"]["code"] == "no_salon", f"X-Salon-Id of a foreign salon -> 403 ({s})")

# ------------------------------------------------------------------ appointments
s, b, _ = call("POST", "/api/admin/appointments", raw="{not json")
check(s == 400 and b["error"]["code"] == "invalid_json", f"malformed JSON -> 400 ({s})")
s, b, _ = call("POST", "/api/admin/appointments", raw="a=b", content_type="application/x-www-form-urlencoded")
check(s == 415, f"non-JSON body -> 415 ({s})")
s, b, _ = call("POST", "/api/admin/appointments", {"serviceId": "nope", "startAt": "jutri"})
fe = b.get("error", {}).get("fieldErrors", {}) if isinstance(b, dict) else {}
check(s == 422 and {"serviceId", "startAt", "idempotencyKey"} <= set(fe), f"invalid booking -> 422 with field errors ({s}, {sorted(fe)})")

before = len(rpc_calls("admin_create_appointment"))
s, b, h = call("POST", "/api/admin/appointments", {"serviceId": SERVICE, "customerId": ANA, "startAt": local(9), "source": "phone"},
               headers={"Idempotency-Key": "api-test-0001"})
appt = b["data"]["id"] if s == 201 else None
check(s == 201 and h.get("location") == f"/api/admin/appointments/{appt}", f"create -> 201 + Location ({s})")
create = rpc_calls("admin_create_appointment")[-1]["body"]
check(create["p_salon_id"] == SALON and create["p_source"] == "phone" and create["p_idempotency_key"] == "api-test-0001"
      and create["p_start_at"] == datetime.fromisoformat(local(9)).astimezone(ZoneInfo("UTC")).strftime("%Y-%m-%dT%H:%M:%S.000Z"),
      f"create uses salon from session, header idempotency key, UTC start ({create['p_start_at']})")
s, b, _ = call("POST", "/api/admin/appointments", {"serviceId": SERVICE, "customerId": ANA, "startAt": local(9)},
               headers={"Idempotency-Key": "api-test-0001"})
check(s == 200 and b["data"]["id"] == appt and b["data"]["idempotentReplay"] is True
      and len(rpc_calls("admin_create_appointment")) == before + 1, f"same Idempotency-Key -> 200 replay, no second insert ({s})")
s, b, _ = call("POST", "/api/admin/appointments", {"serviceId": SERVICE, "customerId": ANA, "startAt": local(9, 15), "idempotencyKey": "api-test-0002"})
check(s == 409 and b["error"]["code"] == "slot_taken" and len(rpc_calls("admin_create_appointment")) == before + 1,
      f"overlapping booking -> 409 before reaching the DB ({s})")
s, b, _ = call("POST", "/api/admin/appointments", {"serviceId": SERVICE, "customerId": ANA, "startAt": local(20), "idempotencyKey": "api-test-0003"})
check(s == 422 and b["error"]["code"] == "outside_working_hours", f"outside working hours -> 422 outside_working_hours ({s})")
s, b, _ = call("POST", "/api/admin/appointments", {"serviceId": SERVICE, "customerId": ANA, "startAt": local(20),
               "idempotencyKey": "api-test-0003", "allowOutsideWorkingHours": True})
check(s == 201, f"outside working hours with explicit confirmation -> 201 ({s})")
s, b, _ = call("POST", "/api/admin/appointments", {"serviceId": SERVICE, "customerId": ANA, "startAt": local(14), "note": "RACE",
               "idempotencyKey": "api-test-0004"})
check(s == 409 and b["error"]["code"] == "slot_taken", f"DB exclusion violation (race) -> 409 ({s})")
s, b, _ = call("POST", "/api/admin/appointments", {"serviceId": SERVICE, "newCustomer": {"firstName": "Api", "phone": "041 000 111"},
               "startAt": local(11), "idempotencyKey": "api-test-0005"}, auth="bearer", origin=None)
check(s == 201, f"Bearer-token client (no cookie, no Origin) can book with a new customer ({s})")

s, b, _ = call("GET", f"/api/admin/appointments/{appt}")
check(s == 200 and b["data"]["bufferMinutes"] == 5 and b["data"]["durationMinutes"] == 30, f"get appointment -> 200 with duration and buffer separately ({s})")
s, b, _ = call("GET", "/api/admin/appointments/not-a-uuid")
check(s == 404, f"invalid id -> 404 ({s})")
s, b, _ = call("PATCH", f"/api/admin/appointments/{appt}", {"startAt": local(11, 15)})
check(s == 409, f"move onto another appointment -> 409 ({s})")
s, b, _ = call("PATCH", f"/api/admin/appointments/{appt}", {"startAt": local(12), "notify": False})
upd = rpc_calls("admin_update_appointment")
check(s == 200 and upd and upd[-1]["body"]["p_notify"] is False and b["data"]["startAt"].startswith(str(day)),
      f"move -> 200, re-checked and saved ({s})")
s, b, _ = call("PATCH", f"/api/admin/appointments/{COMPLETED}", {"note": "x"})
check(s == 422, f"completed appointment cannot be edited -> 422 ({s})")
s, b, _ = call("PATCH", f"/api/admin/appointments/{appt}", {})
check(s == 422, f"empty PATCH -> 422 ({s})")
s, b, _ = call("POST", f"/api/admin/appointments/{appt}/status", {"status": "completed"})
check(s == 422, f"status endpoint rejects 'completed' (use /complete) -> 422 ({s})")
s, b, _ = call("POST", f"/api/admin/appointments/{appt}/complete", {"actualStartAt": local(12), "actualEndAt": local(11)})
check(s == 422 and "actualEndAt" in b["error"].get("fieldErrors", {}), f"complete with end before start -> 422 ({s})")
s, b, _ = call("POST", f"/api/admin/appointments/{appt}/complete", {"actualStartAt": local(12), "actualEndAt": local(12, 28), "finalPriceCents": 2000})
check(s == 200 and b["data"]["visitId"], f"complete -> 200 with visit ({s})")
s, b, _ = call("POST", "/api/admin/appointments", {"serviceId": SERVICE, "customerId": ANA, "startAt": local(9, 45)}, headers={"Idempotency-Key": "api-test-cancel"})
to_cancel = b["data"]["id"]
s, b, _ = call("POST", f"/api/admin/appointments/{to_cancel}/cancel", {"notify": True})
check(s == 200 and b["data"]["status"] == "cancelled", f"cancel -> 200 ({s})")

# ------------------------------------------------------------------ calendar
s, b, _ = call("GET", f"/api/admin/calendar?view=week&date={day}")
check(s == 200 and isinstance(b["data"]["appointments"], list) and b["data"]["timezone"] == "Europe/Ljubljana", f"calendar week -> 200 ({s})")
s, b, _ = call("GET", "/api/admin/calendar?date=2026-13-01")
check(s == 400, f"invalid calendar date -> 400 ({s})")
s, b, _ = call("GET", "/api/admin/calendar?from=2026-01-01T00:00:00Z&to=2026-06-01T00:00:00Z")
check(s == 400, f"calendar range > 43 days -> 400 ({s})")

# ------------------------------------------------------------------ customers
s, b, _ = call("GET", "/api/admin/customers?q=ana")
check(s == 200 and "customers" in b["data"] and all("firstName" in c for c in b["data"]["customers"]), f"customer search -> 200, camelCase ({s})")
s, b, _ = call("POST", "/api/admin/customers", {"firstName": "Tina", "phone": "123"})
check(s == 422 and "phone" in b["error"]["fieldErrors"], f"invalid phone -> 422 ({s})")
s, b, _ = call("POST", "/api/admin/customers", {"firstName": "Tina", "lastName": "Kos", "phone": "040 123 456"})
check(s == 201 and b["data"]["id"], f"create customer -> 201 ({s})")
s, b, _ = call("GET", f"/api/admin/customers/{ANA}")
check(s == 200 and b["data"]["customer"]["firstName"] == "Ana" and "servicePreferences" in b["data"]
      and all("first_name" not in json.dumps(x) for x in [b["data"]]), f"customer detail -> 200, camelCase ({s})")
s, b, _ = call("PATCH", f"/api/admin/customers/{ANA}", {"notes": "Barva 7.1"})
check(s == 200, f"update customer -> 200 ({s})")

# ------------------------------------------------------------------ services & roles
s, b, _ = call("GET", "/api/admin/services")
check(s == 200 and len(b["data"]) >= 3 and "bufferMinutes" in b["data"][0], f"services -> 200 ({s})")
s, b, _ = call("POST", "/api/admin/services", {"name": "Brada", "priceCents": 1000, "durationMinutes": 15, "bufferMinutes": 5})
check(s == 201 and b["data"]["priceCents"] == 1000, f"owner creates service -> 201 ({s})")
s, b, _ = call("PATCH", f"/api/admin/services/{SERVICE}", {"durationMinutes": 3})
check(s == 422, f"invalid duration -> 422 ({s})")
set_role("employee")
s, b, _ = call("POST", "/api/admin/services", {"name": "X", "priceCents": 1, "durationMinutes": 15})
check(s == 403 and b["error"]["code"] == "forbidden", f"employee cannot create services -> 403 ({s})")
s, b, _ = call("PUT", "/api/admin/schedule", {"weekly": []})
check(s == 403, f"employee cannot change working hours -> 403 ({s})")
s, b, _ = call("POST", "/api/admin/blocked-times", {"startAt": local(13), "endAt": local(14), "reason": "Zdravnik"})
check(s == 201, f"employee can block time -> 201 ({s})")
s, b, _ = call("DELETE", "/api/admin/blocked-times/d0000000-0000-4000-8000-000000000001")
check(s == 403, f"employee cannot delete blocked time -> 403 ({s})")
set_role("owner")

# ------------------------------------------------------------------ schedule & blocked times
s, b, _ = call("GET", "/api/admin/schedule")
check(s == 200 and len(b["data"]["weekly"]) == 7, f"schedule -> 200 with 7 days ({s})")
week = [{"weekday": d, "open": d <= 5, "intervals": [{"start": "08:00", "end": "16:00"}]} for d in range(1, 8)]
bad = json.loads(json.dumps(week)); bad[0]["intervals"].append({"start": "15:00", "end": "17:00"})
s, b, _ = call("PUT", "/api/admin/schedule", {"weekly": bad})
check(s == 422 and "weekday.1" in b["error"]["fieldErrors"], f"overlapping intervals -> 422 per weekday ({s})")
s, b, _ = call("PUT", "/api/admin/schedule", {"weekly": week})
saved = rpc_calls("admin_save_working_hours")
check(s == 200 and len(saved[-1]["body"]["p_intervals"]) == 5, f"valid schedule saved -> 200 ({s})")
s, b, _ = call("POST", "/api/admin/blocked-times", {"startAt": local(14), "endAt": local(13)})
check(s == 422, f"blocked time end before start -> 422 ({s})")
s, b, _ = call("DELETE", "/api/admin/blocked-times/xyz")
check(s == 404, f"delete blocked time with invalid id -> 404 ({s})")
s, b, _ = call("DELETE", "/api/admin/blocked-times/d0000000-0000-4000-8000-000000000001")
check(s == 200, f"owner deletes blocked time -> 200 ({s})")


# ================================================================== audit (before Faza 6)
s, b, _ = call("GET", "/api/admin/dashboard", headers={"X-Salon-Id": "not-a-uuid"})
check(s == 403 and b["error"]["code"] == "no_salon", f"malformed X-Salon-Id -> 403 ({s})")
s, b, _ = call("GET", "/api/admin/dashboard", headers={"X-Salon-Id": SALON})
check(s == 200, f"own salon in X-Salon-Id -> 200 ({s})")

# cross-salon: appointment that belongs to another salon
s, b, _ = call("GET", "/api/admin/appointments/f0000000-0000-4000-8000-00000000f0f0")
check(s in (403, 404) and "customer" not in json.dumps(b), f"appointment of another salon -> {s}, no data")

# failed booking with a new customer must not leave a customer behind
cust_posts = len([x for x in json.loads(urllib.request.urlopen(f"{mock}/__writes").read()) if x.get("table") == "customers"])
s, b, _ = call("POST", "/api/admin/appointments", {"serviceId": SERVICE, "newCustomer": {"firstName": "Sirota", "phone": "041 999 000"},
               "startAt": local(15), "note": "RACE", "idempotencyKey": "audit-orphan-1"})
writes_now = json.loads(urllib.request.urlopen(f"{mock}/__writes").read())
check(s == 409 and len([x for x in writes_now if x.get("table") == "customers"]) == cust_posts
      and rpc_calls("admin_create_appointment_new_customer")[-1]["body"]["p_phone_normalized"] == "+38641999000",
      f"failed new-customer booking -> 409, customer only inside the DB transaction (no separate insert) ({s})")
names = json.loads(urllib.request.urlopen(f"{mock}/__customers").read())
check("Sirota" not in names, "no orphaned customer after the failed booking")

# two concurrent requests with the same idempotency key
results = []
def post_same_key():
    results.append(call("POST", "/api/admin/appointments", {"serviceId": SERVICE, "customerId": ANA, "startAt": local(14, 30)},
                        headers={"Idempotency-Key": "audit-parallel-1"}))
threads = [threading.Thread(target=post_same_key) for _ in range(2)]
[t.start() for t in threads]; [t.join() for t in threads]
ids = {r[1].get("data", {}).get("id") for r in results if isinstance(r[1], dict)}
check(sorted(r[0] for r in results) in ([200, 201], [201, 201], [200, 200]) and len(ids) == 1 and None not in ids,
      f"two concurrent requests with the same key -> same appointment, no error ({[r[0] for r in results]})")

# repeated cancel is idempotent; cancelling a completed appointment is not allowed
s, b, _ = call("POST", "/api/admin/appointments", {"serviceId": SERVICE, "customerId": ANA, "startAt": local(10)}, headers={"Idempotency-Key": "audit-cancel-1"})
cid = b["data"]["id"]
s1, _, _ = call("POST", f"/api/admin/appointments/{cid}/cancel", {"notify": True})
s2, b2, _ = call("POST", f"/api/admin/appointments/{cid}/cancel", {"notify": True})
check(s1 == 200 and s2 == 200 and b2["data"]["status"] == "cancelled", f"repeated cancel -> 200 both times ({s1}, {s2})")
s, b, _ = call("POST", f"/api/admin/appointments/{COMPLETED}/cancel", {})
check(s == 422, f"cancel completed appointment -> 422 ({s})")

# move across a blocked time
s, b, _ = call("POST", "/api/admin/appointments", {"serviceId": SERVICE, "customerId": ANA, "startAt": local(8)}, headers={"Idempotency-Key": "audit-move-1"})
mid, mstart = b["data"]["id"], b["data"]["startAt"]
s, _, _ = call("POST", "/api/admin/blocked-times", {"startAt": local(16, 30), "endAt": local(17, 30), "reason": "Sestanek"})
check(s == 201, f"block created ({s})")
s, b, _ = call("PATCH", f"/api/admin/appointments/{mid}", {"startAt": local(16), "allowOutsideWorkingHours": True})  # 16:00+35 > 16:30
check(s == 409 and b["error"]["code"] == "slot_taken", f"move across a blocked time -> 409 ({s})")
s, b, _ = call("GET", f"/api/admin/appointments/{mid}")
check(s == 200 and b["data"]["startAt"] == mstart, "rejected move leaves the appointment where it was")

print(f"\n{len(failures)} failure(s)")
sys.exit(1 if failures else 0)
