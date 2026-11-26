"""Faza 7 end-to-end over HTTP: booking -> outbox -> worker (immediate + cron) -> fake Infobip/Resend.
Usage: python3 tests/ui/notifications_test.py <base> <mock>"""
import json, re, sys, time, urllib.error, urllib.request
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

base, mock = sys.argv[1], sys.argv[2]
TZ = ZoneInfo("Europe/Ljubljana")
SLUG = "frizerstvo-marko"
MOSKO = "a0000000-0000-4000-8000-000000000001"
CRON = "mock-cron-secret-0123456789"
failures = []
ipn = [100]

def check(cond, msg):
    print(("ok - " if cond else "FAIL - ") + msg)
    if not cond: failures.append(msg)

def call(method, path, body=None, headers=None):
    ipn[0] += 1
    h = {"X-Real-IP": f"10.70.0.{ipn[0]}", **(headers or {})}
    data = json.dumps(body).encode() if body is not None else None
    if data: h["Content-Type"] = "application/json"
    req = urllib.request.Request(base + path, data=data, method=method, headers=h)
    try:
        with urllib.request.urlopen(req) as r:
            return r.status, json.loads(r.read() or b"null")
    except urllib.error.HTTPError as e:
        raw = e.read()
        try: return e.code, json.loads(raw)
        except Exception: return e.code, raw.decode(errors="replace")[:200]

def mockget(path):
    return json.loads(urllib.request.urlopen(mock + path).read())

def cron(auth=f"Bearer {CRON}"):
    return call("GET", "/api/cron/notifications", headers={"Authorization": auth} if auth else {})

def wait_for(pred, timeout=8):
    end = time.time() + timeout
    while time.time() < end:
        v = pred()
        if v: return v
        time.sleep(0.25)
    return pred()

day = (datetime.now(TZ) + timedelta(days=9)).date()
def local(h, m=0): return datetime(day.year, day.month, day.day, h, m, tzinfo=TZ).isoformat()
def book(h, phone, email=None, key=None):
    body = {"serviceId": MOSKO, "startAt": local(h), "firstName": "Obvestilo", "lastName": "Test", "phone": phone,
            "privacyAccepted": True, "idempotencyKey": key or f"notif-{h}-{phone[-3:]}"}
    if email: body["email"] = email
    return call("POST", f"/api/public/salons/{SLUG}/bookings", body)
def rows_for(appt_id): return [r for r in mockget("/__outbox") if r["appointment_id"] == appt_id]
def calls(path): return [c for c in mockget("/__providers")["calls"] if c["path"] == path]

# ------------------------------------------------------------------ cron endpoint protection
check(cron(None)[0] == 401, "cron without Authorization -> 401")
check(cron("Bearer wrong-secret-xxxxxxxx")[0] == 401, "cron with wrong secret -> 401")
check(cron(f"Basic {CRON}")[0] == 401, "cron with another scheme -> 401")
s, b = call("POST", "/api/cron/notifications", {}, headers={"Authorization": f"Bearer {CRON}"})
check(s == 405, f"cron accepts only GET ({s})")
s, b = cron()
check(s == 200 and set(b["data"]) >= {"claimed", "sent", "retry", "failed"}, f"cron with the secret -> 200 summary ({s})")

# ------------------------------------------------------------------ immediate sending after booking
mockget("/__providers?mode=ok&reset=1")
s, b = book(9, "041 700 001", "obvestilo@example.com")
token = b["data"]["cancelToken"]
check(s == 201, f"booking with e-mail -> 201 ({s})")
sent = wait_for(lambda: len(calls("/infobip/sms/3/messages")) >= 1 and len(calls("/resend/emails")) >= 1)
check(sent, "confirmation SMS and e-mail sent immediately after the booking (no cron needed)")
sms = calls("/infobip/sms/3/messages")[0]
msg = sms["body"]["messages"][0]
check(sms["auth"] == "App mock-infobip-secret" and msg["destinations"][0]["to"] == "38641700001" and msg["sender"] == "SalonFlow",
      "SMS: server-side API key, E.164 number without +, configured sender")
check(f"/book/manage?t={token}" in msg["content"]["text"] and re.fullmatch(r"[\x20-\x7e]+", msg["content"]["text"])
      and "ob 09:00" in msg["content"]["text"] and "Frizerstvo Marko" in msg["content"]["text"],
      "SMS text: salon, local time (Europe/Ljubljana), cancel link, GSM-7")
mail = calls("/resend/emails")[0]
check(mail["body"]["to"] == ["obvestilo@example.com"] and mail["body"]["from"] == "SalonFlow <obvestila@salonflow.si>"
      and "<html" in mail["body"]["html"] and "Ura: 09:00" in mail["body"]["text"]
      and mail["idempotencyKey"].startswith("salonflow-outbox/") and token in mail["body"]["text"],
      "e-mail: sender, HTML + text, local time, cancel link, idempotency key")
my = [r for r in mockget("/__outbox") if r["recipient"] in ("+38641700001", "obvestilo@example.com")]
check(len(my) == 2 and all(r["status"] == "sent" and not r["hasToken"] for r in my), "outbox rows marked sent, cancel token removed")
s, b = cron()
check(s == 200 and b["data"]["claimed"] == 0, "cron afterwards finds nothing to resend (no duplicates)")
check(len(calls("/infobip/sms/3/messages")) == 1 and len(calls("/resend/emails")) == 1, "each message sent exactly once")

# ------------------------------------------------------------------ no e-mail address -> no e-mail
mockget("/__providers?reset=1")
s, b = book(10, "041 700 002")
wait_for(lambda: len(calls("/infobip/sms/3/messages")) >= 1)
mine = [r for r in mockget("/__outbox") if r["recipient"] == "+38641700002"]
check(s == 201 and len(mine) == 1 and not any(r["channel"] == "email" and r["template_key"] == "booking_confirmed" and r["recipient"] == "" for r in mockget("/__outbox"))
      and len(calls("/resend/emails")) == 0, "booking without e-mail: SMS only, no e-mail queued or sent")

# ------------------------------------------------------------------ provider down -> booking kept, retried later
mockget("/__providers?mode=down&reset=1")
s, b = book(11, "041 700 003", "down@example.com")
check(s == 201, f"booking succeeds while the providers are down ({s})")
mine = wait_for(lambda: [r for r in mockget("/__outbox") if r["recipient"] in ("+38641700003", "down@example.com") and r["status"] == "failed"] if
                len([r for r in mockget("/__outbox") if r["recipient"] in ("+38641700003", "down@example.com") and r["status"] == "failed"]) == 2 else None)
check(bool(mine) and all(r["attempts"] == 1 and r["max_attempts"] == 5 and r["hasToken"] for r in mine) and "503" in mine[0]["error_message"],
      "failed attempt recorded (attempt 1 of 5), token kept for the retry")
check(any(a["status"] == "confirmed" and a["startAt"].startswith(str(day)) for a in mockget("/__appointments")), "booking stays confirmed")
s, b = cron()
check(b["data"]["claimed"] == 0, "retry waits for the backoff")
mockget("/__providers?mode=ok&reset=1")
mockget("/__outbox?due=1")
s, b = cron()
mine = [r for r in mockget("/__outbox") if r["recipient"] in ("+38641700003", "down@example.com")]
check(s == 200 and b["data"]["sent"] >= 2 and all(r["status"] == "sent" and r["attempts"] == 2 and not r["hasToken"] for r in mine),
      "cron retries after recovery: sent on attempt 2")

# ------------------------------------------------------------------ provider accepted, answer lost -> no duplicate
mockget("/__providers?mode=lost&reset=1")
s, b = book(12, "041 700 004", "lost@example.com")
wait_for(lambda: len([r for r in mockget("/__outbox") if r["recipient"] in ("+38641700004", "lost@example.com") and r["status"] == "failed"]) == 2)
check(len([c for c in calls("/infobip/sms/3/messages") if c["accepted"]]) == 1 and len([c for c in calls("/resend/emails") if c["accepted"]]) == 1,
      "provider accepted both messages but the worker got no answer")
mockget("/__providers?mode=ok")
mockget("/__outbox?due=1")
s, b = cron()
sms_sends = [c for c in calls("/infobip/sms/3/messages") if c["accepted"]]
mail_sends = [c for c in calls("/resend/emails") if c["accepted"]]
check(len(calls("/infobip/sms/3/logs")) == 1 and len(sms_sends) == 1,
      "SMS retry: lookup by message id finds the accepted message, nothing is sent again")
check(len(mail_sends) == 1 and any(c["duplicate"] for c in calls("/resend/emails")),
      "e-mail retry: same idempotency key, provider de-duplicates")
mine = [r for r in mockget("/__outbox") if r["recipient"] in ("+38641700004", "lost@example.com")]
check(all(r["status"] == "sent" for r in mine) and b["data"]["alreadyAccepted"] >= 1, "rows marked sent after the retry")

# ------------------------------------------------------------------ permanent rejection -> no retries
mockget("/__providers?mode=reject&reset=1")
s, b = book(13, "041 700 005")
wait_for(lambda: any(r["recipient"] == "+38641700005" and r["status"] == "failed" for r in mockget("/__outbox")))
mockget("/__outbox?due=1")
cron()
r = next(r for r in mockget("/__outbox") if r["recipient"] == "+38641700005")
check(r["status"] == "failed" and r["attempts"] == 1 and r["max_attempts"] == 1 and not r["hasToken"] and len(calls("/infobip/sms/3/messages")) == 1,
      "rejected number: final failure after one attempt, token removed")

# ------------------------------------------------------------------ cancellation notice
mockget("/__providers?mode=ok&reset=1")
s, b = call("POST", "/api/public/bookings/cancel", {"token": token})
check(s == 200, f"customer cancels with the link ({s})")
wait_for(lambda: len(calls("/infobip/sms/3/messages")) >= 1)
texts = [c["body"]["messages"][0]["content"]["text"] for c in calls("/infobip/sms/3/messages")]
check(any("je odpovedan" in t and token not in t and "manage" not in t for t in texts), "cancellation SMS sent, without a cancel link")

# ------------------------------------------------------------------ nothing personal in the cron answer
s, b = cron()
check(not re.search(r"@|\+386|041|[0-9a-f]{64}", json.dumps(b)), "cron response contains no personal data or tokens")

print(f"\n{len(failures)} failure(s)")
sys.exit(1 if failures else 0)
