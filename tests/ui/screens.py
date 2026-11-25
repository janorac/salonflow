"""UI smoke test: renders every dashboard page against the mock Supabase,
saves screenshots and exercises a few forms end-to-end (browser -> Server
Action -> Supabase request). Usage: python3 tests/ui/screens.py <base_url> <mock_url> <out_dir>"""
import base64, json, sys, time, urllib.request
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
         "/settings", "/settings/schedule", "/settings/absences"]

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
    page.wait_for_url("**/customers/new-0")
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

    ctx.close()
    browser.close()

print(f"\n{len(failures)} failure(s)")
sys.exit(1 if failures else 0)
