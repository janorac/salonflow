"""Public booking (Faza 6): HTTP tests of /api/public/* and a full browser flow
on a phone against the mock Supabase. Usage: python3 tests/ui/public_test.py <base> <mock> <shots>"""
import json, re, sys, time, urllib.error, urllib.request
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo
from playwright.sync_api import sync_playwright

base, mock, out = sys.argv[1], sys.argv[2], sys.argv[3]
TZ = ZoneInfo("Europe/Ljubljana")
SLUG = "frizerstvo-marko"
MOSKO = "a0000000-0000-4000-8000-000000000001"   # 30 + 5 min, online
BARVANJE = "a0000000-0000-4000-8000-000000000003"  # not bookable online
failures = []

def check(cond, msg):
    print(("ok - " if cond else "FAIL - ") + msg)
    if not cond: failures.append(msg)

def call(method, path, body=None, ip="10.0.0.1", headers=None):
    h = {"X-Real-IP": ip, **(headers or {})}
    data = None
    if body is not None:
        data = json.dumps(body).encode()
        h["Content-Type"] = "application/json"
    req = urllib.request.Request(base + path, data=data, method=method, headers=h)
    try:
        with urllib.request.urlopen(req) as r:
            raw = r.read()
            return r.status, (json.loads(raw) if raw and r.headers.get_content_type() == "application/json" else raw.decode()), {k.lower(): v for k, v in r.headers.items()}
    except urllib.error.HTTPError as e:
        raw = e.read()
        try: payload = json.loads(raw)
        except Exception: payload = raw.decode(errors="replace")[:300]
        return e.code, payload, {k.lower(): v for k, v in e.headers.items()}

day = (datetime.now(TZ) + timedelta(days=7)).date()
def local(h, m=0):
    return datetime(day.year, day.month, day.day, h, m, tzinfo=TZ).isoformat()
def utc(h, m=0):
    return datetime(day.year, day.month, day.day, h, m, tzinfo=TZ).astimezone(ZoneInfo("UTC")).strftime("%Y-%m-%dT%H:%M:%S.000Z")

PRIVATE = re.compile(r"\bAna\b|Novak|Kranjc|Šuštar|041 111|040 222|bufferMinutes|blockEndAt|staffId|11111111-1111|customer")

# ------------------------------------------------------------------ salon + services
s, b, h = call("GET", f"/api/public/salons/{SLUG}")
check(s == 200 and b["data"]["name"] == "Frizerstvo Marko" and len(b["data"]["services"]) >= 2, f"public salon -> 200 ({s})")
check(not PRIVATE.search(json.dumps(b)), "public salon has no staff/customer data, no internal ids, no buffer")
check("set-cookie" not in h, "public API sets no cookies")
s, b, _ = call("GET", "/api/public/salons/ne-obstaja")
check(s == 404, f"unknown salon -> 404 ({s})")
s, b, _ = call("GET", "/api/public/salons/..%2F..%2Fetc")
check(s in (400, 404), f"malicious slug rejected ({s})")
s, b, _ = call("GET", f"/api/public/salons/{SLUG}/services")
check(s == 200 and all(set(x) == {"id", "name", "description", "priceCents", "durationMinutes"} for x in b["data"])
      and BARVANJE not in json.dumps(b), f"services: only online-bookable, allow-listed fields ({s})")

# ------------------------------------------------------------------ availability
s, b, _ = call("GET", f"/api/public/salons/{SLUG}/availability?serviceId={MOSKO}&from={day}&days=1")
slots = b["data"]["days"][0]["slots"] if s == 200 else []
check(s == 200 and len(slots) > 10 and slots[0]["localTime"] == "08:00" and slots[-1]["localTime"] == "15:15",
      f"availability -> working hours with 30+5 block ({s}, {len(slots)} slots)")
check(not PRIVATE.search(json.dumps(b)), "availability exposes no buffer, busy intervals or personal data")
s, b, _ = call("GET", f"/api/public/salons/{SLUG}/availability?serviceId={BARVANJE}&from={day}")
check(s == 404, f"service not bookable online -> 404 ({s})")
s, b, _ = call("GET", f"/api/public/salons/{SLUG}/availability?serviceId=nope")
check(s == 422, f"invalid serviceId -> 422 ({s})")
s, b, _ = call("GET", f"/api/public/salons/{SLUG}/availability?serviceId={MOSKO}&from=7.12.2026")
check(s == 422, f"invalid date -> 422 ({s})")
s, b, _ = call("GET", f"/api/public/salons/{SLUG}/availability?serviceId={MOSKO}&from={day}&days=99")
check(s == 200 and len(b["data"]["days"]) == 14, "availability capped at 14 days")

# ------------------------------------------------------------------ booking
person = {"firstName": "Petra", "lastName": "Javna", "phone": "031 444 555", "email": "petra@example.com"}
s, b, _ = call("POST", f"/api/public/salons/{SLUG}/bookings", {**person, "serviceId": MOSKO, "startAt": local(9), "idempotencyKey": "pub-test-0001"})
check(s == 422 and "privacyAccepted" in b["error"]["fieldErrors"], f"privacy notice must be accepted -> 422 ({s})")
s, b, _ = call("POST", f"/api/public/salons/{SLUG}/bookings", {**person, "serviceId": MOSKO, "startAt": local(9), "privacyAccepted": True,
               "idempotencyKey": "pub-test-0001", "website": "http://spam.example"})
check(s == 422, f"honeypot filled -> 422 ({s})")
before = len([a for a in json.loads(urllib.request.urlopen(f"{mock}/__appointments").read()) if a["source"] == "online"])
s, b, _ = call("POST", f"/api/public/salons/{SLUG}/bookings", {**person, "serviceId": MOSKO, "startAt": local(9), "privacyAccepted": True},
               headers={"Idempotency-Key": "pub-test-0001"})
token = b["data"].get("cancelToken") if s == 201 else None
check(s == 201 and re.fullmatch(r"[0-9a-f]{64}", token or "") and b["data"]["startAt"] == utc(9) and b["data"]["durationMinutes"] == 30,
      f"booking -> 201 with cancel token ({s})")
check("id" not in b.get("data", {}) and not re.search(r"Petra|031 444|petra@", json.dumps(b)), "booking response has no internal id and echoes no personal data")
s2, b2, _ = call("POST", f"/api/public/salons/{SLUG}/bookings", {**person, "serviceId": MOSKO, "startAt": local(9), "privacyAccepted": True},
                 headers={"Idempotency-Key": "pub-test-0001"})
after = len([a for a in json.loads(urllib.request.urlopen(f"{mock}/__appointments").read()) if a["source"] == "online"])
check(s2 == 200 and b2["data"]["idempotentReplay"] is True and "cancelToken" not in b2["data"] and after == before + 1,
      f"same key -> 200 replay, no second booking, no new token ({s2})")
s, b, _ = call("GET", f"/api/public/salons/{SLUG}/availability?serviceId={MOSKO}&from={day}&days=1")
times = [x["localTime"] for x in b["data"]["days"][0]["slots"]]
check("09:00" not in times and "08:30" not in times and "09:30" not in times and "08:15" in times and "09:45" in times,
      "booked slot (incl. 5 min buffer) disappears from the public availability")
s, b, _ = call("POST", f"/api/public/salons/{SLUG}/bookings", {**person, "phone": "031 444 556", "serviceId": MOSKO, "startAt": local(9, 15),
               "privacyAccepted": True, "idempotencyKey": "pub-test-0002"}, ip="10.0.0.2")
check(s == 409 and b["error"]["code"] == "slot_taken", f"overlapping slot -> 409 ({s})")
s, b, _ = call("POST", f"/api/public/salons/{SLUG}/bookings", {**person, "phone": "031 444 557", "serviceId": MOSKO, "startAt": local(11, 5),
               "privacyAccepted": True, "idempotencyKey": "pub-test-0003"}, ip="10.0.0.3")
check(s == 409, f"time off the 15-min grid -> 409 ({s})")
s, b, _ = call("POST", f"/api/public/salons/{SLUG}/bookings", {**person, "phone": "031 444 558", "serviceId": MOSKO, "startAt": local(15, 30),
               "privacyAccepted": True, "idempotencyKey": "pub-test-0004"}, ip="10.0.0.4")
check(s == 409, f"block ending after working hours -> 409 (no override for the public) ({s})")
s, b, _ = call("POST", f"/api/public/salons/{SLUG}/bookings", {**person, "phone": "031 444 559", "serviceId": MOSKO, "startAt": local(12),
               "privacyAccepted": True, "idempotencyKey": "pub-test-0005", "note": "RACE"}, ip="10.0.0.5")
check(s == 409 and "ni več prost" in b["error"]["message"], f"DB conflict (race) -> 409 with friendly message ({s})")

# ------------------------------------------------------------------ manage + cancel
s, html, h = call("GET", f"/book/manage?t={token}")
check(s == 200 and "Vaša rezervacija" in html and 'name="referrer" content="no-referrer"' in html
      and "noindex" in html and "Petra" not in html, f"manage page: details, no-referrer, noindex, no personal data ({s})")
s, b, _ = call("POST", "/api/public/bookings/cancel", {"token": "x" * 64})
check(s == 404, f"unknown token -> 404 ({s})")
s, b, _ = call("POST", "/api/public/bookings/cancel", {"token": token})
check(s == 200 and b["data"]["cancelled"] is True, f"cancel with token -> 200 ({s})")
s2, b2, _ = call("POST", "/api/public/bookings/cancel", {"token": token})
check(s2 == 404 and b2["error"]["message"] == "Povezava ni veljavna ali je termin že odpovedan.", f"repeated cancel -> same generic 404 ({s2})")
s, b, _ = call("GET", f"/api/public/salons/{SLUG}/availability?serviceId={MOSKO}&from={day}&days=1")
check("09:00" in [x["localTime"] for x in b["data"]["days"][0]["slots"]], "cancelled slot is free again")

# ------------------------------------------------------------------ rate limiting
statuses = [call("POST", f"/api/public/salons/{SLUG}/bookings", {}, ip="10.9.9.9")[0] for _ in range(11)]
s, b, h = call("POST", f"/api/public/salons/{SLUG}/bookings", {}, ip="10.9.9.9")
check(statuses[:10] == [422] * 10 and statuses[10] == 429 and s == 429 and int(h.get("retry-after", "0")) > 0
      and b["error"]["code"] == "rate_limited", f"per-IP booking limit -> 429 + Retry-After ({statuses[-2:]}, {s})")
check(call("POST", f"/api/public/salons/{SLUG}/bookings", {}, ip="10.9.9.10")[0] == 422, "other clients are not affected")
phone_statuses = [call("POST", f"/api/public/salons/{SLUG}/bookings", {"phone": "041 999 999"}, ip=f"10.8.0.{i}")[0] for i in range(6)]
check(phone_statuses[:5] == [422] * 5 and phone_statuses[5] == 429, f"per-phone limit across IPs -> 429 ({phone_statuses})")
read_statuses = [call("GET", "/api/public/salons/ne-obstaja", ip="10.7.7.7")[0] for _ in range(3)]
check(read_statuses == [404, 404, 404], "read endpoints are rate limited per IP but allow normal browsing")

# ================================================================== browser flow (phone)
with sync_playwright() as p:
    browser = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])
    ctx = browser.new_context(viewport={"width": 390, "height": 844}, locale="sl-SI")
    page = ctx.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))

    page.goto(f"{base}/book/{SLUG}", wait_until="networkidle")
    check(page.locator("[data-testid=service-option]").count() >= 2 and not page.is_visible("text=Barvanje"),
          "step 1: online services listed (not 'Barvanje')")
    page.screenshot(path=f"{out}/public_1_services.png", full_page=True)
    page.locator("[data-testid=service-option]", has_text="Moško striženje").click()
    page.wait_for_selector("[data-testid=slot]")
    check(page.is_visible("text=2. Termin") and page.locator("[data-testid=slot]").count() > 0, "step 2: days and free times")
    page.screenshot(path=f"{out}/public_2_times.png", full_page=True)

    # pick a day one week ahead (deterministic, far from minimum notice)
    page.locator(f"a[href*='date={day}']").first.click()
    page.wait_for_url(re.compile(f".*date={day}.*"))
    page.locator("[data-testid=slot]", has_text="10:00").click()
    page.wait_for_selector("text=Vaši podatki")
    page.screenshot(path=f"{out}/public_3_form.png", full_page=True)

    # validation
    page.get_by_role("button", name="Potrdi rezervacijo").click()
    page.wait_for_selector("text=Vpišite ime.")
    check(page.is_visible("text=Vpišite priimek.") and page.is_visible("text=Za rezervacijo potrdite"), "form shows field errors incl. privacy notice")
    page.screenshot(path=f"{out}/public_3_form_errors.png", full_page=True)

    page.fill("#firstName", "Nika")
    page.fill("#lastName", "Telefon")
    page.fill("#phone", "070 123 456")
    page.get_by_label("Prebral(-a) sem obvestilo o obdelavi osebnih podatkov.").check()
    page.get_by_role("button", name="Potrdi rezervacijo").click()
    page.wait_for_url(re.compile(r".*/book/manage\?t=[0-9a-f]{64}&nova=1"))
    check(page.locator("[data-testid=booking-status]").inner_text() == "Rezervacija je potrjena" and page.is_visible("text=ob 10:00"),
          "confirmation page after booking")
    check("Nika" not in page.content() and "070 123" not in page.content(), "confirmation page shows no personal data")
    check("SMS" in page.locator("[data-testid=confirmation-channels]").inner_text(), "confirmation text names the channels actually used")
    ics_href = page.get_by_role("link", name="Dodaj v koledar").get_attribute("href")
    ics = page.request.get(base + ics_href)
    body = ics.text()
    check(ics.status == 200 and ics.headers.get("content-type", "").startswith("text/calendar") and "BEGIN:VEVENT" in body
          and "DTSTART:" in body and "Nika" not in body and "070" not in body, "'Dodaj v koledar' returns an .ics without personal data")
    bad = page.request.get(base + "/api/public/bookings/ics?t=" + "0" * 64)
    check(bad.status == 404, "unknown token -> 404 for the .ics")
    page.screenshot(path=f"{out}/public_4_confirmed.png", full_page=True)
    page.get_by_role("button", name="Odpovej termin").click()
    page.get_by_role("button", name="Da, odpovej").click()
    page.wait_for_selector("text=Termin je odpovedan")
    page.screenshot(path=f"{out}/public_5_cancelled.png", full_page=True)
    check(True, "customer cancelled via the link (two-step)")

    # conflict: someone else books the chosen time while the form is open
    page.goto(f"{base}/book/{SLUG}?service={MOSKO}&date={day}&time={utc(13)}", wait_until="networkidle")
    page.wait_for_selector("text=Vaši podatki")
    call("POST", f"/api/public/salons/{SLUG}/bookings", {"firstName": "Druga", "lastName": "Stranka", "phone": "070 999 111", "serviceId": MOSKO,
         "startAt": local(13), "privacyAccepted": True, "idempotencyKey": "pub-race-001"}, ip="10.1.1.1")
    page.fill("#firstName", "Prva")
    page.fill("#lastName", "Stranka")
    page.fill("#phone", "070 999 222")
    page.get_by_label("Prebral(-a) sem obvestilo o obdelavi osebnih podatkov.").check()
    page.get_by_role("button", name="Potrdi rezervacijo").click()
    page.wait_for_selector("text=Izbrani termin ni več prost")
    page.wait_for_selector("[data-testid=slot]")
    page.screenshot(path=f"{out}/public_6_conflict.png", full_page=True)
    check(page.locator("[data-testid=slot]", has_text="13:00").count() == 0 and page.locator("[data-testid=slot]").count() > 5,
          "conflict -> fresh list of free times shown immediately, taken time gone")
    check(page.evaluate("() => { const el = document.querySelector('[aria-current=date]'); if (!el) return false; const r = el.getBoundingClientRect(); return r.left >= 0 && r.right <= window.innerWidth; }"),
          "selected day is scrolled into view")

    page.goto(f"{base}/book/ne-obstaja", wait_until="networkidle")
    check(page.is_visible("text=Naročanje ni na voljo"), "unknown salon shows a friendly page")
    page.goto(f"{base}/book/manage?t=abc", wait_until="networkidle")
    check(page.is_visible("text=Povezava ni veljavna"), "invalid manage link shows a friendly page")

    # desktop look
    page.set_viewport_size({"width": 1280, "height": 900})
    page.goto(f"{base}/book/{SLUG}?service={MOSKO}&date={day}", wait_until="networkidle")
    page.screenshot(path=f"{out}/public_desktop_times.png", full_page=True)
    check(not errors, f"no client JS errors {errors[:2]}")
    browser.close()

print(f"\n{len(failures)} failure(s)")
sys.exit(1 if failures else 0)
