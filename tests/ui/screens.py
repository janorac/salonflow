"""UI smoke test: renders every dashboard page against the mock Supabase,
saves screenshots and exercises a few forms end-to-end (browser -> Server
Action -> Supabase request). Usage: python3 tests/ui/screens.py <base_url> <mock_url> <out_dir>"""
import base64, json, re, sys, time, urllib.request
from datetime import datetime
from zoneinfo import ZoneInfo
from playwright.sync_api import sync_playwright

base, mock, out = sys.argv[1], sys.argv[2], sys.argv[3]

def b64url(obj):
    return base64.urlsafe_b64encode(json.dumps(obj).encode()).decode().rstrip("=")

now = int(time.time())
token = ".".join([b64url({"alg": "HS256", "typ": "JWT"}), b64url({
    "sub": "22222222-2222-4222-8222-222222222222", "email": "marko@example.com", "role": "authenticated",
    "aud": "authenticated", "exp": now + 3600, "iat": now, "session_id": "s1"}), "c2ln"])
session = {"access_token": token, "refresh_token": "r", "expires_in": 3600, "expires_at": now + 3600, "token_type": "bearer",
           "user": {"id": "22222222-2222-4222-8222-222222222222", "email": "marko@example.com", "aud": "authenticated",
                    "app_metadata": {}, "user_metadata": {}, "created_at": "2026-01-01T00:00:00Z"}}
cookie_value = "base64-" + base64.urlsafe_b64encode(json.dumps(session).encode()).decode().rstrip("=")

def writes():
    return json.loads(urllib.request.urlopen(f"{mock}/__writes").read())

failures = []
def check(cond, msg):
    print(("ok - " if cond else "FAIL - ") + msg)
    if not cond: failures.append(msg)

pages = ["/dashboard", "/services", "/services/new", "/customers", "/customers?q=ana",
         "/customers/c0000000-0000-4000-8000-000000000001", "/customers/new",
         "/settings", "/settings/schedule", "/settings/absences",
         "/calendar", "/calendar?view=week", "/calendar?new=now"]

with sync_playwright() as p:
    browser = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])
    for label, viewport in [("desktop", {"width": 1280, "height": 900}), ("mobile", {"width": 390, "height": 844})]:
        ctx = browser.new_context(viewport=viewport, locale="sl-SI")
        ctx.add_cookies([{"name": "sb-127-auth-token", "value": cookie_value, "url": base}])
        page = ctx.new_page()
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        for path in pages:
            resp = page.goto(base + path, wait_until="networkidle")
            check(resp.status == 200 and "/login" not in page.url, f"[{label}] {path} renders ({resp.status})")
            name = path.strip("/").replace("/", "_").replace("?", "_") or "root"
            page.screenshot(path=f"{out}/{label}_{name}.png", full_page=True)
        check(not errors, f"[{label}] no client JS errors {errors[:2]}")
        ctx.close()

    # ---- functional checks (desktop)
    ctx = browser.new_context(viewport={"width": 1280, "height": 900}, locale="sl-SI")
    ctx.add_cookies([{"name": "sb-127-auth-token", "value": cookie_value, "url": base}])
    page = ctx.new_page()

    # 1. invalid service -> inline errors, nothing written
    page.goto(base + "/services/new", wait_until="networkidle")
    before = len(writes())
    page.fill("#name", "")
    page.fill("#price", "abc")
    page.click("main button[type=submit]")
    page.wait_for_selector("text=Vpišite ime storitve.")
    check(page.is_visible("text=Vpišite ceno, npr. 18,50."), "service form shows validation errors")
    check(len(writes()) == before, "invalid service is not sent to the database")
    page.screenshot(path=f"{out}/desktop_services_new_errors.png", full_page=True)

    # 2. valid service -> correct row (price in cents)
    page.fill("#name", "Brada")
    page.fill("#price", "12,50")
    page.fill("#duration", "20")
    page.fill("#buffer", "5")
    page.click("main button[type=submit]")
    page.wait_for_url("**/services")
    w = [x for x in writes() if x.get("table") == "services" and x["method"] == "POST"]
    check(bool(w) and w[-1]["body"]["price_cents"] == 1250 and w[-1]["body"]["default_duration_minutes"] == 20
          and w[-1]["body"]["salon_id"] == "11111111-1111-4111-8111-111111111111",
          f"service saved with price_cents=1250 and server-side salon_id ({w[-1]['body'] if w else None})")

    # 3. new customer -> normalized phone
    page.goto(base + "/customers/new", wait_until="networkidle")
    page.fill("#firstName", "Eva")
    page.fill("#lastName", "Zupan")
    page.fill("#phone", "041 555 666")
    page.click("main button[type=submit]")
    page.wait_for_url(re.compile(r".*/customers/c0000000-0000-4000-8000-0000000009\d\d$"))
    w = [x for x in writes() if x.get("table") == "customers" and x["method"] == "POST"]
    check(bool(w) and w[-1]["body"]["phone_normalized"] == "+38641555666", "customer phone normalized to +38641555666")

    # 4. weekly schedule: copy Monday to Mon–Fri and save
    page.goto(base + "/settings/schedule", wait_until="networkidle")
    page.get_by_role("region", name="Ponedeljek").get_by_role("button", name="Na pon–pet").click()
    page.get_by_role("button", name="Shrani delovni čas").click()
    page.wait_for_selector("text=Delovni čas je shranjen.")
    w = [x for x in writes() if x.get("name") == "admin_save_working_hours"]
    check(bool(w) and len(w[-1]["body"]["p_intervals"]) == 5 and all(i["start"] == "08:00" for i in w[-1]["body"]["p_intervals"]),
          "schedule copy to Mon–Fri saved as 5 intervals")

    # 5. invalid schedule blocked client-side
    page.get_by_label("Torek, konec 1").select_option("07:00")
    page.get_by_role("button", name="Shrani delovni čas").click()
    check(page.is_visible("text=mora biti za začetkom"), "reversed interval is rejected before saving")

    # 6. block time -> converted to UTC with Ljubljana offset
    page.goto(base + "/settings/absences", wait_until="networkidle")
    page.fill("#bl-date", "2027-01-15")
    page.select_option("#bl-start", "12:00")
    page.select_option("#bl-end", "13:00")
    page.get_by_role("button", name="Blokiraj čas").click()
    page.wait_for_selector("text=Čas je blokiran.")
    w = [x for x in writes() if x.get("name") == "admin_add_blocked_time"]
    check(bool(w) and w[-1]["body"]["p_start_at"] == "2027-01-15T11:00:00.000Z", f"blocked time stored as UTC ({w[-1]['body'] if w else None})")
    check(page.is_visible("text=preverite koledar"), "overlap warning shown")

    # 7. apply duration suggestion (customer detail)
    page.goto(base + "/customers/c0000000-0000-4000-8000-000000000001", wait_until="networkidle")
    page.get_by_role("button", name="Uporabi 60 min").click()
    page.wait_for_selector("text=Shranjeno.")
    w = [x for x in writes() if x.get("table") == "customer_service_preferences"]
    check(bool(w) and w[-1]["body"]["custom_duration_minutes"] == 60, "suggestion applied only after click (60 min)")


    # ================================================================ Faza 4: calendar
    def rpc_calls(name):
        return [x for x in writes() if x.get("name") == name]

    page.goto(base + "/calendar", wait_until="networkidle")
    cards = page.locator("[data-testid=appointment-card]")
    check(cards.count() == 3, f"day view shows 3 appointment cards ({cards.count()})")
    ana = page.get_by_role("link", name=re.compile(r"Ana Novak, Žensko striženje"))
    check(ana.locator(".buffer-hatch").count() == 1, "buffer (Varnostni čas) drawn as a separate area on the card")
    check(page.locator("[data-slot=free]").count() > 10 and page.locator("[data-slot=outside]").count() > 0,
          "free and outside-working-hours cells are clickable")
    check(page.is_visible("text=Kosilo"), "blocked time (lunch) is shown")
    check(page.locator("[data-live]").count() == 1, "realtime status indicator present")
    page.screenshot(path=f"{out}/desktop_calendar_day.png", full_page=True)

    # 1. click a free cell -> new booking with prefilled time; pick existing customer; save
    page.get_by_role("link", name=re.compile(r"Nova rezervacija .* ob 09:30$")).click()
    page.wait_for_selector("[data-testid=calendar-panel] >> text=Nova rezervacija")
    check(page.locator("#time").input_value() == "09:30", "clicked cell pre-fills the time (09:30)")
    page.get_by_label("Poišči stranko po imenu ali telefonu").fill("ana")
    page.get_by_role("button", name=re.compile("Ana Novak")).click()
    page.select_option("#serviceId", "a0000000-0000-4000-8000-000000000001")
    page.screenshot(path=f"{out}/desktop_calendar_new.png", full_page=True)
    page.get_by_role("button", name="Shrani rezervacijo").click()
    page.wait_for_url(re.compile(r".*appt=e0000000-0000-4000-8000-000000000\d{3}"))
    c = rpc_calls("admin_create_appointment")
    check(bool(c) and c[-1]["body"]["p_customer_id"] == "c0000000-0000-4000-8000-000000000001"
          and c[-1]["body"]["p_source"] == "manual" and len(c[-1]["body"]["p_idempotency_key"]) >= 30
          and c[-1]["body"]["p_start_at"].endswith(":30:00.000Z"),
          f"create sends customer, source, idempotency key and UTC start ({c[-1]['body'] if c else None})")
    check(page.locator("[data-testid=appointment-card]").count() == 4, "new appointment appears in the calendar")

    # 2. overlap -> 409 message from the shared availability pre-check, nothing sent to the DB
    before = len(rpc_calls("admin_create_appointment"))
    page.goto(base + "/calendar?new=now", wait_until="networkidle")
    page.get_by_label("Poišči stranko po imenu ali telefonu").fill("bojan")
    page.get_by_role("button", name=re.compile("Bojan Kranjc")).click()
    page.select_option("#time", "11:30")
    page.get_by_role("button", name="Shrani rezervacijo").click()
    page.wait_for_selector("text=Ta čas je že zaseden")
    check(len(rpc_calls("admin_create_appointment")) == before, "overlapping booking is rejected before reaching the DB")
    page.screenshot(path=f"{out}/desktop_calendar_conflict.png", full_page=True)

    # 3. outside working hours -> explicit confirmation required
    page.select_option("#time", "19:00")
    page.get_by_role("button", name="Shrani rezervacijo").click()
    page.wait_for_selector("text=izven delovnega časa")
    check(len(rpc_calls("admin_create_appointment")) == before, "outside hours is not saved without confirmation")
    page.get_by_label("Da, rezerviraj izven delovnega časa").check()
    page.get_by_role("button", name="Shrani rezervacijo").click()
    page.wait_for_url(re.compile(r".*appt="))
    check(len(rpc_calls("admin_create_appointment")) == before + 1, "outside hours saved after confirmation")

    # 4. DB race: pre-check passes, exclusion constraint answers 409
    page.goto(base + "/calendar?new=now", wait_until="networkidle")
    customer_posts_before = len([x for x in writes() if x.get("table") == "customers" and x["method"] == "POST"])
    page.get_by_role("button", name="Nova stranka").click()
    page.fill("#firstName", "Eva")
    page.fill("#phone", "041 777 888")
    page.select_option("#time", "15:00")
    page.fill("#note", "RACE")
    page.get_by_role("button", name="Shrani rezervacijo").click()
    page.wait_for_selector("text=Ta čas je že zaseden")
    nc = rpc_calls("admin_create_appointment_new_customer")
    check(bool(nc) and nc[-1]["body"]["p_phone_normalized"] == "+38641777888" and nc[-1]["body"]["p_first_name"] == "Eva",
          "new customer from booking form sent with normalized phone (customer + booking in one transaction)")
    check(nc[-1]["body"]["p_note"] == "RACE"
          and len([x for x in writes() if x.get("table") == "customers" and x["method"] == "POST"]) == customer_posts_before,
          "DB 409 (exclusion constraint) shown as friendly conflict message, no separate customer insert")

    # 5. details, move, conflict on move, cancel
    page.goto(base + "/calendar", wait_until="networkidle")
    page.get_by_role("link", name=re.compile(r"Ana Novak, Žensko striženje")).click()
    page.wait_for_selector("[data-testid=calendar-panel] >> text=Varnostni čas 10 min")
    check(page.is_visible("text=stranka ga ne vidi"), "detail panel shows service time and buffer separately")
    page.screenshot(path=f"{out}/desktop_calendar_detail.png", full_page=True)
    page.get_by_role("link", name="Uredi / premakni").click()
    page.wait_for_selector("text=Uredi ali premakni termin")
    updates_before = len(rpc_calls("admin_update_appointment"))
    page.select_option("#edit-time", "09:00")  # overlaps completed? no – completed is not active; overlaps new 09:30 booking
    page.get_by_role("button", name="Shrani spremembe").click()
    page.wait_for_selector("text=Ta čas je že zaseden")
    check(len(rpc_calls("admin_update_appointment")) == updates_before, "move onto another booking is rejected by the pre-check")
    page.select_option("#edit-time", "10:15")
    page.get_by_role("button", name="Shrani spremembe").click()
    page.wait_for_url(re.compile(r".*appt=e0000000-0000-4000-8000-000000000002$"))
    u = rpc_calls("admin_update_appointment")
    check(bool(u) and u[-1]["body"]["p_notify"] is True and u[-1]["body"]["p_start_at"].endswith(":15:00.000Z"),
          f"move sends new start and notify flag ({u[-1]['body'] if u else None})")
    page.get_by_role("button", name="Odpovej termin").click()
    page.get_by_role("button", name="Da, odpovej").click()
    page.wait_for_selector("text=njegov čas je prost")
    cc = rpc_calls("admin_cancel_appointment")
    check(bool(cc) and cc[-1]["body"]["p_notify"] is True, "cancel requires confirmation and notifies the customer")

    # 5b. Realtime outage: the indicator shows the fallback and the calendar still
    #     picks up changes made elsewhere (refresh when the tab becomes visible again)
    page.goto(base + "/calendar", wait_until="networkidle")
    page.wait_for_selector("[data-live=offline]", timeout=15000)
    check(page.is_visible("text=Samodejno osveževanje"), "realtime outage is shown as automatic refresh")
    before_cards = page.locator("[data-testid=appointment-card]").count()
    now_lj = datetime.now(ZoneInfo("Europe/Ljubljana"))
    start_1515 = now_lj.replace(hour=15, minute=15, second=0, microsecond=0).isoformat()
    req = urllib.request.Request(base + "/api/admin/appointments", method="POST",
        data=json.dumps({"serviceId": "a0000000-0000-4000-8000-000000000001", "customerId": "c0000000-0000-4000-8000-000000000003",
                         "startAt": start_1515, "idempotencyKey": "ui-outage-1", "allowOutsideWorkingHours": True}).encode(),
        headers={"Content-Type": "application/json", "Cookie": f"sb-127-auth-token={cookie_value}", "Origin": base})
    created_status = urllib.request.urlopen(req).status
    page.evaluate("() => document.dispatchEvent(new Event('visibilitychange'))")
    page.wait_for_function(f"() => document.querySelectorAll('[data-testid=appointment-card]').length > {before_cards}", timeout=15000)
    check(created_status == 201, "change made by another client appears without reload while realtime is down")

    # 6. week view
    page.goto(base + "/calendar?view=week", wait_until="networkidle")
    check(page.locator("[data-testid^=day-column-]").count() == 7, "week view has 7 day columns on desktop")
    page.screenshot(path=f"{out}/desktop_calendar_week.png", full_page=True)
    ctx.close()

    # 7. phones: week as agenda list, day grid usable
    ctx = browser.new_context(viewport={"width": 390, "height": 844}, locale="sl-SI")
    ctx.add_cookies([{"name": "sb-127-auth-token", "value": cookie_value, "url": base}])
    page = ctx.new_page()
    page.goto(base + "/calendar?view=week", wait_until="networkidle")
    check(page.locator("section[aria-label]").filter(has_text="Nova rezervacija ob").count() >= 1, "phone week view is an agenda list with quick booking")
    page.screenshot(path=f"{out}/mobile_calendar_week.png", full_page=True)
    page.goto(base + "/calendar", wait_until="networkidle")
    page.screenshot(path=f"{out}/mobile_calendar_day.png", full_page=True)
    page.goto(base + "/calendar?view=day&new=now", wait_until="networkidle")
    page.screenshot(path=f"{out}/mobile_calendar_new.png", full_page=True)
    # tablet
    page.set_viewport_size({"width": 820, "height": 1180})
    page.goto(base + "/calendar?view=week", wait_until="networkidle")
    page.screenshot(path=f"{out}/tablet_calendar_week.png", full_page=False)
    ctx.close()
    browser.close()

print(f"\n{len(failures)} failure(s)")
sys.exit(1 if failures else 0)
