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
         "/settings", "/settings/schedule", "/settings/plan", "/settings/absences", "/settings/appearance",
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

    # 6b. urnik po dnevih: plan individual days of a future week
    from datetime import date, timedelta
    def monday_of(d):
        return d - timedelta(days=d.weekday())
    def day_plans():
        return json.loads(urllib.request.urlopen(mock + "/__day_plan").read())
    today_utc = datetime.now(ZoneInfo('UTC')).date()
    vac_week = monday_of(today_utc + timedelta(days=10))
    page.goto(f"{base}/settings/plan?week={vac_week}", wait_until="networkidle")
    check(page.locator("[data-testid=plan-day]").count() == 7, "plan shows 7 days of the selected week")
    vac_day = today_utc + timedelta(days=10)
    vac_section = page.locator("[data-testid=plan-day]").nth(vac_day.weekday())
    check(vac_section.get_by_role("radio", name="Ne delam").get_attribute("aria-checked") == "true",
          "saved day off (from Odsotnosti) shows as 'Ne delam'")

    plan_week = monday_of(today_utc + timedelta(days=35))
    page.goto(f"{base}/settings/plan?week={plan_week}", wait_until="networkidle")
    days = page.locator("[data-testid=plan-day]")
    check(days.nth(0).get_by_role("radio", name="Redni urnik").get_attribute("aria-checked") == "true", "untouched days follow the regular schedule")
    check("38 h" in page.locator("[data-testid=plan-total]").inner_text(), f"week total from regular hours ({page.locator('[data-testid=plan-total]').inner_text()})")
    mon = days.nth(0)
    mon.get_by_role("radio", name="Po meri").click()
    check(mon.get_by_label("Ponedeljek, začetek 1").input_value() == "08:00" and mon.get_by_label("Ponedeljek, konec 1").input_value() == "16:00",
          "'Po meri' starts from the regular hours of that day")
    mon.get_by_label("Ponedeljek, konec 1").select_option("12:00")
    mon.get_by_role("button", name="Dodaj interval").click()
    mon.get_by_label("Ponedeljek, začetek 2").select_option("14:00")
    mon.get_by_label("Ponedeljek, konec 2").select_option("19:00")
    tue = days.nth(1)
    tue.get_by_role("radio", name="Ne delam").click()
    tue.get_by_label("Torek: opomba").fill("Dopust")
    tue.get_by_role("button", name="Enako tudi naslednji dan").click()
    check(days.nth(2).get_by_role("radio", name="Ne delam").get_attribute("aria-checked") == "true", "copy a day to the next day")
    page.screenshot(path=f"{out}/plan_edit_desktop.png", full_page=True)
    page.get_by_role("button", name="Shrani urnik tedna").click()
    page.wait_for_selector("text=Urnik je shranjen.")
    last = day_plans()[-1]
    by_date = {d["date"]: d for d in last}
    mon_s, tue_s, wed_s = str(plan_week), str(plan_week + timedelta(days=1)), str(plan_week + timedelta(days=2))
    check(len(last) == 7 and by_date[mon_s]["mode"] == "custom"
          and by_date[mon_s]["intervals"] == [{"start": "08:00", "end": "12:00"}, {"start": "14:00", "end": "19:00"}]
          and by_date[tue_s] == {"date": tue_s, "mode": "closed", "intervals": [], "reason": "Dopust"}
          and by_date[wed_s]["mode"] == "closed"
          and by_date[str(plan_week + timedelta(days=3))]["mode"] == "regular",
          f"whole week saved in one request ({last[:3]})")
    check(page.is_visible("text=izven delovnega časa"), "warning about appointments outside the new hours")

    page.reload(wait_until="networkidle")
    days = page.locator("[data-testid=plan-day]")
    check(days.nth(0).get_by_role("radio", name="Po meri").get_attribute("aria-checked") == "true"
          and days.nth(0).get_by_label("Ponedeljek, začetek 2").input_value() == "14:00", "saved plan is shown after reload")

    # invalid day is blocked client-side
    thu = days.nth(3)
    thu.get_by_role("radio", name="Po meri").click()
    thu.get_by_label("Četrtek, konec 1").select_option("06:00")
    n_before = len(day_plans())
    page.get_by_role("button", name="Shrani urnik tedna").click()
    check(thu.locator("[role=alert]").is_visible() and len(day_plans()) == n_before, "reversed interval is rejected before saving")

    # next week: copy the previous week
    check(page.get_by_role("link", name="Naslednji teden").get_attribute("href") == f"/settings/plan?week={plan_week + timedelta(days=7)}",
          "week navigation links to the next week")
    page.goto(f"{base}/settings/plan?week={plan_week + timedelta(days=7)}", wait_until="networkidle")
    page.get_by_role("button", name="Kopiraj prejšnji teden").click()
    page.get_by_role("button", name="Shrani urnik tedna").click()
    page.wait_for_selector("text=Urnik je shranjen.")
    nxt = {d["date"]: d for d in day_plans()[-1]}
    check(nxt[str(plan_week + timedelta(days=7))]["mode"] == "custom" and nxt[str(plan_week + timedelta(days=8))]["mode"] == "closed",
          "'Kopiraj prejšnji teden' copies the plan weekday by weekday")
    page.set_viewport_size({"width": 390, "height": 844})
    page.screenshot(path=f"{out}/plan_mobile.png", full_page=True)
    page.set_viewport_size({"width": 1280, "height": 900})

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
    check(page.locator("#time").input_value() == "11:30", "chosen time is kept after a conflict error")
    page.screenshot(path=f"{out}/desktop_calendar_conflict.png", full_page=True)

    # 3. outside working hours -> explicit confirmation required
    page.select_option("#time", "19:00")
    page.get_by_role("button", name="Shrani rezervacijo").click()
    page.wait_for_selector("text=izven delovnega časa")
    check(len(rpc_calls("admin_create_appointment")) == before, "outside hours is not saved without confirmation")
    check(page.locator("#time").input_value() == "19:00", "chosen time is kept while asking for confirmation")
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

    # 6b. colour theme: per device, applied before paint, never on the public booking page
    page.goto(base + "/settings/appearance", wait_until="networkidle")
    check(page.locator("input[name=theme]").count() == 7, "appearance offers 7 colour themes")
    page.get_by_text("Polnočna modra", exact=True).click()
    check(page.evaluate("() => document.documentElement.dataset.theme") == "navy" and page.is_visible("text=Shranjeno na tej napravi."),
          "theme applied immediately and confirmed")
    page.goto(base + "/dashboard", wait_until="networkidle")
    sidebar = page.evaluate("() => getComputedStyle(document.querySelector('.bg-sidebar')).backgroundImage")
    check(page.evaluate("() => document.documentElement.dataset.theme") == "navy" and "rgb(24, 44, 87)" in sidebar,
          f"theme kept after reload, sidebar recoloured ({sidebar[:60]})")
    page.goto(base + "/book/frizerstvo-marko", wait_until="networkidle")
    check(page.evaluate("() => document.documentElement.dataset.theme") is None, "public booking page ignores the hairdresser's theme")
    page.goto(base + "/settings/appearance", wait_until="networkidle")
    page.screenshot(path=f"{out}/desktop_settings_appearance.png", full_page=True)
    page.get_by_text("Bordo", exact=True).click()
    check(page.evaluate("() => document.documentElement.dataset.theme") is None, "back to the default theme")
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
