import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { notificationSettings, providersFromEnv } from "@/lib/notifications/config";
import { InfobipSmsProvider } from "@/lib/notifications/providers/infobip";
import { ResendEmailProvider } from "@/lib/notifications/providers/resend";
import { maskRecipient, redact } from "@/lib/notifications/redact";
import { cancelUrl, formatAppointmentTime, renderEmail, renderSms, smsParts, toGsmAscii } from "@/lib/notifications/templates";
import { ProviderError, type NotificationChannel, type OutboxRow, type Providers } from "@/lib/notifications/types";
import { processOutbox, type OutboxStore } from "@/lib/notifications/worker";

const TOKEN = "ab".repeat(32);
const SITE = "https://salonflow.si";
const payload = {
  customerFirstName: "Špela",
  salonName: "Frizerstvo Žan",
  salonPhone: "01 234 56 78",
  salonSlug: "frizerstvo-zan",
  serviceName: "Moško striženje",
  startAt: "2026-12-03T09:00:00+00:00", // 10:00 in Ljubljana (CET)
  durationMinutes: 30,
  timezone: "Europe/Ljubljana",
  cancelToken: TOKEN,
};

// ----------------------------------------------------------------- time formatting
describe("formatAppointmentTime (Europe/Ljubljana)", () => {
  it("winter time: UTC+1", () => {
    expect(formatAppointmentTime("2026-12-03T09:00:00Z", "Europe/Ljubljana")).toEqual({
      longDate: "četrtek, 3. december 2026", shortDate: "čet. 3. 12.", time: "10:00",
    });
  });
  it("summer time: UTC+2", () => {
    expect(formatAppointmentTime("2026-07-01T08:30:00Z", "Europe/Ljubljana").time).toBe("10:30");
  });
  it("day of the switch to summer time (29. 3. 2026)", () => {
    expect(formatAppointmentTime("2026-03-29T00:30:00Z", "Europe/Ljubljana").time).toBe("01:30");
    expect(formatAppointmentTime("2026-03-29T01:30:00Z", "Europe/Ljubljana").time).toBe("03:30");
    expect(formatAppointmentTime("2026-03-29T08:00:00Z", "Europe/Ljubljana")).toMatchObject({ shortDate: "ned. 29. 3.", time: "10:00" });
  });
  it("day of the switch to winter time (25. 10. 2026)", () => {
    expect(formatAppointmentTime("2026-10-25T00:30:00Z", "Europe/Ljubljana").time).toBe("02:30");
    expect(formatAppointmentTime("2026-10-25T01:30:00Z", "Europe/Ljubljana").time).toBe("02:30");
    expect(formatAppointmentTime("2026-10-25T09:00:00Z", "Europe/Ljubljana").time).toBe("10:00");
  });
  it("midnight boundary uses the local date", () => {
    expect(formatAppointmentTime("2026-12-31T23:30:00Z", "Europe/Ljubljana")).toMatchObject({ longDate: "petek, 1. januar 2027", time: "00:30" });
  });
  it("defaults to Europe/Ljubljana; rejects invalid input", () => {
    expect(formatAppointmentTime("2026-12-03T09:00:00Z", null).time).toBe("10:00");
    expect(() => formatAppointmentTime("nope", null)).toThrow();
  });
});

// ----------------------------------------------------------------- templates
describe("templates", () => {
  it("SMS confirmation: salon, service, date, time, cancel link; GSM-7 (no č/š/ž)", () => {
    const text = renderSms("booking_confirmed", payload, { siteUrl: SITE });
    expect(text).toBe(`Frizerstvo Zan: termin potrjen - Mosko strizenje, cet. 3. 12. ob 10:00. Odpoved: ${SITE}/book/manage?t=${TOKEN}`);
    expect(/^[\x20-\x7e]*$/.test(text)).toBe(true);
  });
  it("SMS unicode mode keeps diacritics", () => {
    expect(renderSms("booking_confirmed", payload, { siteUrl: SITE, unicode: true })).toContain("Moško striženje, čet. 3. 12.");
  });
  it("SMS reminder, change and cancellation", () => {
    expect(renderSms("reminder", { ...payload, cancelToken: undefined })).toBe(
      "Frizerstvo Zan: opomnik - Mosko strizenje, cet. 3. 12. ob 10:00. Ce ne morete priti, poklicite 01 234 56 78.");
    expect(renderSms("booking_rescheduled", payload, { siteUrl: SITE })).toContain("termin prestavljen na cet. 3. 12. ob 10:00 (Mosko strizenje). Odpoved:");
    const cancelled = renderSms("booking_cancelled", payload, { siteUrl: SITE });
    expect(cancelled).toBe("Frizerstvo Zan: termin Mosko strizenje, cet. 3. 12. ob 10:00, je odpovedan. Info: 01 234 56 78");
    expect(cancelled).not.toContain(TOKEN);
  });
  it("no link without a site URL or with a malformed token (phone instead)", () => {
    expect(renderSms("booking_confirmed", payload)).not.toContain("http");
    expect(renderSms("booking_confirmed", { ...payload, cancelToken: "x" }, { siteUrl: SITE })).toContain("Info: 01 234 56 78");
    expect(cancelUrl(SITE + "/", TOKEN)).toBe(`${SITE}/book/manage?t=${TOKEN}`);
  });
  it("e-mail: Slovenian subject, text and HTML version with link", () => {
    const m = renderEmail("booking_confirmed", payload, { siteUrl: SITE });
    expect(m.subject).toBe("Termin je potrjen – Frizerstvo Žan, čet. 3. 12. ob 10:00");
    expect(m.text).toContain("Pozdravljeni, Špela!");
    expect(m.text).toContain("Datum: četrtek, 3. december 2026");
    expect(m.text).toContain("Ura: 10:00");
    expect(m.text).toContain(`${SITE}/book/manage?t=${TOKEN}`);
    expect(m.html).toContain('<html lang="sl">');
    expect(m.html).toContain(`href="${SITE}/book/manage?t=${TOKEN}"`);
  });
  it("e-mail HTML escapes salon/customer data", () => {
    const m = renderEmail("reminder", { ...payload, salonName: "<script>x</script>", customerFirstName: 'A"&' });
    expect(m.html).not.toContain("<script>");
    expect(m.html).toContain("&lt;script&gt;");
    expect(m.html).toContain("A&quot;&amp;");
  });
  it("cancellation e-mail has no cancel link", () => {
    const m = renderEmail("booking_cancelled", payload, { siteUrl: SITE });
    expect(m.text).not.toContain(TOKEN);
    expect(m.html).not.toContain(TOKEN);
    expect(m.subject).toMatch(/^Termin je odpovedan/);
  });
  it("transliteration", () => {
    expect(toGsmAscii("Čč Šš Žž Ćć Đđ – „x“")).toBe('Cc Ss Zz Cc Dd - "x"');
  });
});

// ----------------------------------------------------------------- redaction
describe("redaction", () => {
  it("removes tokens, e-mails, phone numbers and keys", () => {
    const s = redact(`t=${TOKEN} ana@example.com +386 41 123 456 Authorization: App abcdef1234567890`);
    expect(s).not.toContain(TOKEN);
    expect(s).not.toContain("ana@example.com");
    expect(s).not.toContain("41 123 456");
    expect(s).not.toContain("abcdef1234567890");
  });
  it("masks recipients", () => {
    expect(maskRecipient("+38641123456")).toBe("+386…456");
    expect(maskRecipient("ana@example.com")).toBe("a…@example.com");
  });
});

// ----------------------------------------------------------------- providers
type FetchCall = { url: string; init: RequestInit };
function mockFetch(responder: (call: FetchCall, n: number) => Response | Promise<Response>) {
  const calls: FetchCall[] = [];
  const fn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const call = { url: String(url), init: init ?? {} };
    calls.push(call);
    return responder(call, calls.length);
  });
  vi.stubGlobal("fetch", fn);
  return calls;
}
const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

afterEach(() => vi.unstubAllGlobals());

describe("Infobip SMS adapter", () => {
  const infobip = new InfobipSmsProvider({ baseUrl: "https://abc.api.infobip.com/", apiKey: "ib-secret-key", sender: "SalonFlow" });

  it("sends with our message id as Infobip messageId", async () => {
    const calls = mockFetch(() => json(200, { bulkId: "b", messages: [{ messageId: "row-1", status: { groupName: "PENDING", name: "PENDING_ACCEPTED" } }] }));
    const r = await infobip.send({ to: "+38641123456", text: "Pozdrav" }, { idempotencyKey: "row-1", attempt: 1 });
    expect(r).toEqual({ providerMessageId: "row-1" });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://abc.api.infobip.com/sms/3/messages");
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBe("App ib-secret-key");
    expect(JSON.parse(String(calls[0].init.body))).toEqual({
      messages: [{ sender: "SalonFlow", destinations: [{ to: "38641123456", messageId: "row-1" }], content: { text: "Pozdrav" } }],
    });
  });
  it("provider down (503) -> retryable with Retry-After", async () => {
    mockFetch(() => json(503, {}, { "retry-after": "120" }));
    await expect(infobip.send({ to: "+38641123456", text: "x" }, { idempotencyKey: "r", attempt: 1 }))
      .rejects.toMatchObject({ retryable: true, retryAfterSeconds: 120 });
  });
  it("invalid request (400) and rejected message -> permanent", async () => {
    mockFetch(() => json(400, { requestError: { serviceException: { messageId: "BAD_REQUEST", text: "+38641123456 invalid" } } }));
    const err = await infobip.send({ to: "+38641123456", text: "x" }, { idempotencyKey: "r", attempt: 1 }).catch((e) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err.retryable).toBe(false);
    expect(err.message).not.toContain("38641123456");
    mockFetch(() => json(200, { messages: [{ messageId: "r", status: { groupName: "REJECTED", name: "REJECTED_DESTINATION" } }] }));
    await expect(infobip.send({ to: "+38641123456", text: "x" }, { idempotencyKey: "r", attempt: 1 })).rejects.toMatchObject({ retryable: false });
    await expect(infobip.send({ to: "abc", text: "x" }, { idempotencyKey: "r", attempt: 1 })).rejects.toMatchObject({ retryable: false });
  });
  it("auth error -> retryable (configuration can be fixed)", async () => {
    mockFetch(() => json(401, {}));
    await expect(infobip.send({ to: "+38641123456", text: "x" }, { idempotencyKey: "r", attempt: 1 })).rejects.toMatchObject({ retryable: true });
  });
  it("timeout -> retryable, outcome unknown", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw Object.assign(new Error("t"), { name: "TimeoutError" }); }));
    const err = await infobip.send({ to: "+38641123456", text: "x" }, { idempotencyKey: "r", attempt: 1 }).catch((e) => e);
    expect(err).toMatchObject({ retryable: true });
    expect(err.message).toContain("izid neznan");
  });
  it("retry after a lost response: finds the accepted message and does NOT send again", async () => {
    const calls = mockFetch((c) =>
      c.url.includes("/sms/3/logs") ? json(200, { results: [{ messageId: "row-9", status: { groupName: "DELIVERED" } }] }) : json(500, {}));
    const r = await infobip.send({ to: "+38641123456", text: "x" }, { idempotencyKey: "row-9", attempt: 2 });
    expect(r).toEqual({ providerMessageId: "row-9", alreadyAccepted: true });
    expect(calls.map((c) => c.url)).toEqual(["https://abc.api.infobip.com/sms/3/logs?messageId=row-9"]);
  });
  it("retry: not found in logs (or lookup fails) -> sends", async () => {
    let calls = mockFetch((c) => (c.url.includes("/logs") ? json(200, { results: [] }) : json(200, { messages: [{ messageId: "row-9" }] })));
    await infobip.send({ to: "+38641123456", text: "x" }, { idempotencyKey: "row-9", attempt: 2 });
    expect(calls.map((c) => c.url.split("/sms/3/")[1].split("?")[0])).toEqual(["logs", "messages"]);
    calls = mockFetch((c) => (c.url.includes("/logs") ? json(500, {}) : json(200, { messages: [{ messageId: "row-9" }] })));
    await expect(infobip.send({ to: "+38641123456", text: "x" }, { idempotencyKey: "row-9", attempt: 2 })).resolves.toEqual({ providerMessageId: "row-9" });
    expect(calls).toHaveLength(2);
  });
});

describe("Resend e-mail adapter", () => {
  const resend = new ResendEmailProvider({ apiKey: "re_secret", from: "SalonFlow <obvestila@salonflow.si>", replyTo: "pomoc@salonflow.si", baseUrl: "https://mock.resend" });
  const msg = { to: "ana@example.com", subject: "S", text: "T", html: "<p>H</p>" };

  it("sends HTML + text with a stable Idempotency-Key", async () => {
    const calls = mockFetch(() => json(200, { id: "em_1" }));
    expect(await resend.send(msg, { idempotencyKey: "row-1", attempt: 1 })).toEqual({ providerMessageId: "em_1" });
    await resend.send(msg, { idempotencyKey: "row-1", attempt: 2 });
    const h0 = calls[0].init.headers as Record<string, string>;
    expect(calls[0].url).toBe("https://mock.resend/emails");
    expect(h0.Authorization).toBe("Bearer re_secret");
    expect(h0["Idempotency-Key"]).toBe("salonflow-outbox/row-1");
    expect((calls[1].init.headers as Record<string, string>)["Idempotency-Key"]).toBe("salonflow-outbox/row-1");
    expect(JSON.parse(String(calls[0].init.body))).toEqual({
      from: "SalonFlow <obvestila@salonflow.si>", to: ["ana@example.com"], subject: "S", html: "<p>H</p>", text: "T", reply_to: "pomoc@salonflow.si",
    });
  });
  it("errors: 429/5xx retryable, 422 permanent, 409 (idempotency in progress) retryable", async () => {
    mockFetch(() => json(429, { name: "rate_limit_exceeded" }, { "retry-after": "2" }));
    await expect(resend.send(msg, { idempotencyKey: "r", attempt: 1 })).rejects.toMatchObject({ retryable: true, retryAfterSeconds: 2 });
    mockFetch(() => json(500, {}));
    await expect(resend.send(msg, { idempotencyKey: "r", attempt: 1 })).rejects.toMatchObject({ retryable: true });
    mockFetch(() => json(422, { name: "validation_error", message: "Invalid `to` field: ana@example.com" }));
    const err = await resend.send(msg, { idempotencyKey: "r", attempt: 1 }).catch((e) => e);
    expect(err).toMatchObject({ retryable: false });
    expect(err.message).not.toContain("ana@example.com");
    mockFetch(() => json(409, { name: "concurrent_idempotent_requests" }));
    await expect(resend.send(msg, { idempotencyKey: "r", attempt: 1 })).rejects.toMatchObject({ retryable: true });
  });
});

describe("configuration", () => {
  it("a channel is enabled only with complete server-side configuration", () => {
    expect(providersFromEnv({} as NodeJS.ProcessEnv)).toEqual({});
    expect(providersFromEnv({ INFOBIP_BASE_URL: "x", INFOBIP_API_KEY: "k" } as unknown as NodeJS.ProcessEnv).sms).toBeUndefined();
    const p = providersFromEnv({ INFOBIP_BASE_URL: "https://x", INFOBIP_API_KEY: "k", INFOBIP_SENDER: "S", RESEND_API_KEY: "r", EMAIL_FROM: "a <a@b.si>" } as unknown as NodeJS.ProcessEnv);
    expect(p.sms?.name).toBe("infobip");
    expect(p.email?.name).toBe("resend");
    expect(providersFromEnv({ NOTIFICATIONS_SMS_PROVIDER: "none", INFOBIP_BASE_URL: "https://x", INFOBIP_API_KEY: "k", INFOBIP_SENDER: "S" } as unknown as NodeJS.ProcessEnv).sms).toBeUndefined();
    expect(notificationSettings({ NEXT_PUBLIC_SITE_URL: SITE } as unknown as NodeJS.ProcessEnv)).toEqual({ siteUrl: SITE, smsUnicode: false });
  });
  it("no provider secret is read from a NEXT_PUBLIC_ variable", async () => {
    const fs = await import("node:fs");
    const src = ["config.ts", "providers/infobip.ts", "providers/resend.ts", "run.ts"].map((f) => fs.readFileSync(`lib/notifications/${f}`, "utf8")).join("\n");
    expect(src).not.toMatch(/NEXT_PUBLIC_(INFOBIP|RESEND|CRON|SUPABASE_SECRET)/);
    for (const f of ["config.ts", "providers/infobip.ts", "providers/resend.ts", "run.ts"]) {
      expect(fs.readFileSync(`lib/notifications/${f}`, "utf8")).toMatch(/^import "server-only";/m);
    }
  });
});

// ----------------------------------------------------------------- worker
interface FakeRow extends OutboxRow { status: string; sentId?: string; error?: string; smsUnits?: number }

function fakeStore(rows: FakeRow[], smsLimit = Infinity) {
  const store: OutboxStore & { rows: FakeRow[]; claims: number } = {
    rows, claims: 0,
    async reserveSms(id, token, parts) {
      const r = rows.find((x) => x.id === id)!;
      if (r.status !== "processing" || r.claim_token !== token) return false;
      if (r.smsUnits) return true;
      const used = rows.reduce((n, x) => n + (x.smsUnits ?? 0), 0);
      if (used + parts > smsLimit) { r.status = "cancelled"; r.error = "sms_quota"; return false; }
      r.smsUnits = parts;
      return true;
    },
    async claim(limit: number, channels: NotificationChannel[]) {
      store.claims++;
      const due = rows.filter((r) => (r.status === "pending" || r.status === "retry") && channels.includes(r.channel) && r.attempts < r.max_attempts).slice(0, limit);
      for (const r of due) { r.status = "processing"; r.attempts++; r.claim_token = `ct-${r.id}-${r.attempts}`; }
      return due.map((r) => ({ ...r }));
    },
    async markSent(id, token, providerId) {
      const r = rows.find((x) => x.id === id)!;
      if (r.status !== "processing" || r.claim_token !== token) return false;
      r.status = "sent"; r.sentId = providerId; delete r.payload.cancelToken;
      return true;
    },
    async markFailed(id, token, error, retryable) {
      const r = rows.find((x) => x.id === id)!;
      if (r.status !== "processing" || r.claim_token !== token) return "lost";
      r.error = error;
      const final = !retryable || r.attempts >= r.max_attempts;
      r.status = final ? "failed" : "retry";
      if (final) delete r.payload.cancelToken;
      return final ? "failed" : "retry";
    },
  };
  return store;
}

function row(id: string, channel: NotificationChannel, extra: Partial<FakeRow> = {}): FakeRow {
  return {
    id, salon_id: "s", appointment_id: "a", channel, recipient: channel === "sms" ? "+38641123456" : "ana@example.com",
    template_key: "booking_confirmed", payload: { ...payload }, attempts: 0, max_attempts: 5, claim_token: "", status: "pending", ...extra,
  };
}

function providers(sms?: (n: number) => Promise<string>, email?: (n: number) => Promise<string>): Providers & { smsCalls: unknown[]; emailCalls: unknown[] } {
  const smsCalls: unknown[] = []; const emailCalls: unknown[] = [];
  return {
    smsCalls, emailCalls,
    sms: sms && { name: "fake-sms", send: async (m, ctx) => { smsCalls.push({ m, ctx }); return { providerMessageId: await sms(smsCalls.length) }; } },
    email: email && { name: "fake-email", send: async (m, ctx) => { emailCalls.push({ m, ctx }); return { providerMessageId: await email(emailCalls.length) }; } },
  };
}

describe("outbox worker", () => {
  let logs: string[];
  beforeEach(() => {
    logs = [];
    for (const level of ["info", "warn", "error"] as const) vi.spyOn(console, level).mockImplementation((...args: unknown[]) => { logs.push(String(args[0])); });
  });
  afterEach(() => vi.restoreAllMocks());

  it("successful SMS and e-mail sending", async () => {
    const store = fakeStore([row("1", "sms"), row("2", "email")]);
    const p = providers(async () => "sms-id", async () => "email-id");
    const s = await processOutbox({ store, providers: p, siteUrl: SITE });
    expect(s).toMatchObject({ claimed: 2, sent: 2, failed: 0, retry: 0 });
    expect(store.rows.map((r) => [r.status, r.sentId])).toEqual([["sent", "sms-id"], ["sent", "email-id"]]);
    expect((p.smsCalls[0] as { m: { text: string } }).m.text).toContain(`/book/manage?t=${TOKEN}`);
    expect((p.emailCalls[0] as { ctx: { idempotencyKey: string } }).ctx.idempotencyKey).toBe("2");
    expect(store.rows.every((r) => !("cancelToken" in r.payload))).toBe(true);
  });

  it("provider down -> retry later, booking untouched; next run succeeds", async () => {
    const store = fakeStore([row("1", "sms")]);
    let up = false;
    const p = providers(async () => { if (!up) throw new ProviderError("infobip: napaka ponudnika (503)", true); return "ok"; });
    expect(await processOutbox({ store, providers: p })).toMatchObject({ retry: 1, sent: 0 });
    expect(store.rows[0]).toMatchObject({ status: "retry", attempts: 1 });
    expect(store.rows[0].payload.cancelToken).toBe(TOKEN); // still needed for the retry
    up = true;
    expect(await processOutbox({ store, providers: p })).toMatchObject({ sent: 1 });
    expect(store.rows[0]).toMatchObject({ status: "sent", attempts: 2 });
  });

  it("attempts limit -> final failure, token removed", async () => {
    const store = fakeStore([row("1", "sms", { max_attempts: 3 })]);
    const p = providers(async () => { throw new ProviderError("timeout", true); });
    for (let i = 0; i < 5; i++) await processOutbox({ store, providers: p });
    expect(store.rows[0]).toMatchObject({ status: "failed", attempts: 3 });
    expect(p.smsCalls).toHaveLength(3);
    expect(store.rows[0].payload.cancelToken).toBeUndefined();
  });

  it("permanent error -> no retry", async () => {
    const store = fakeStore([row("1", "sms")]);
    const p = providers(async () => { throw new ProviderError("infobip: neveljavna telefonska številka", false); });
    await processOutbox({ store, providers: p });
    await processOutbox({ store, providers: p });
    expect(store.rows[0]).toMatchObject({ status: "failed", attempts: 1 });
    expect(p.smsCalls).toHaveLength(1);
  });

  it("unexpected exception counts as retryable", async () => {
    const store = fakeStore([row("1", "email")]);
    await processOutbox({ store, providers: providers(undefined, async () => { throw new TypeError("boom"); }) });
    expect(store.rows[0].status).toBe("retry");
  });

  it("channel without a configured provider is not touched", async () => {
    const store = fakeStore([row("1", "sms"), row("2", "email")]);
    const s = await processOutbox({ store, providers: providers(undefined, async () => "e") });
    expect(s.channels).toEqual(["email"]);
    expect(store.rows[0]).toMatchObject({ status: "pending", attempts: 0 });
    expect(await processOutbox({ store, providers: {} })).toMatchObject({ stoppedBy: "no_providers", claimed: 0 });
  });

  it("broken payload -> final failure without calling the provider", async () => {
    const store = fakeStore([row("1", "sms", { payload: { salonName: "X" } })]);
    const p = providers(async () => "x");
    await processOutbox({ store, providers: p });
    expect(store.rows[0].status).toBe("failed");
    expect(p.smsCalls).toHaveLength(0);
  });

  it("worker dies after the provider accepted the message: retry carries the same idempotency key", async () => {
    const store = fakeStore([row("1", "email")]);
    const keys: string[] = [];
    const accepted = new Set<string>();
    const email = { name: "dedup", send: async (_m: unknown, ctx: { idempotencyKey: string }) => {
      keys.push(ctx.idempotencyKey);
      const dup = accepted.has(ctx.idempotencyKey);
      accepted.add(ctx.idempotencyKey);
      return { providerMessageId: "em-1", alreadyAccepted: dup };
    } };
    // 1st run: provider accepts, then the worker "dies" before recording success
    // (both DB writes fail, as when the function is killed) -> the row stays 'processing'
    const dead: OutboxStore = { ...store, markSent: async () => { throw new Error("killed"); }, markFailed: async () => { throw new Error("killed"); } };
    expect(await processOutbox({ store: dead, providers: { email } })).toMatchObject({ sent: 0, lost: 1 });
    expect(store.rows[0].status).toBe("processing");
    store.rows[0].status = "pending"; // what claim_notifications does once the lock expires
    // 2nd run: same idempotency key -> provider reports a duplicate, row is marked sent, nothing new delivered
    const s = await processOutbox({ store, providers: { email } });
    expect(keys).toEqual(["1", "1"]);
    expect(accepted.size).toBe(1);
    expect(s).toMatchObject({ sent: 1, alreadyAccepted: 1 });
    expect(store.rows[0].status).toBe("sent");
  });

  it("DB error when recording success -> retry with the same key (no silent loss)", async () => {
    const store = fakeStore([row("1", "sms")]);
    const flaky: OutboxStore = { ...store, markSent: async () => { throw new Error("db timeout"); } };
    expect(await processOutbox({ store: flaky, providers: providers(async () => "x") })).toMatchObject({ retry: 1 });
    expect(store.rows[0].status).toBe("retry");
  });

  it("claim lost after sending (lock expired, another worker took over) is reported, not double-marked", async () => {
    const store = fakeStore([row("1", "sms")]);
    const p = providers(async () => { store.rows[0].claim_token = "someone-else"; return "x"; });
    expect(await processOutbox({ store, providers: p })).toMatchObject({ lost: 1, sent: 0 });
  });

  it("logs contain no tokens, full phone numbers, e-mails or message text", async () => {
    const store = fakeStore([row("1", "sms"), row("2", "email", { template_key: "reminder" })]);
    await processOutbox({ store, providers: providers(async () => { throw new ProviderError(`fail for +38641123456 t=${TOKEN}`, true); }, async () => "e") });
    const all = logs.join("\n");
    expect(all).toContain("outbox_retry");
    expect(all).not.toContain(TOKEN);
    expect(all).not.toContain("41123456");
    expect(all).not.toContain("ana@example.com");
    expect(all).not.toContain("Špela");
    expect(all).not.toContain("Moško");
    expect(store.rows[0].error).not.toContain(TOKEN);
  });

  it("stops claiming when the time budget is used up", async () => {
    const store = fakeStore(Array.from({ length: 30 }, (_, i) => row(String(i), "email")));
    let t = 0;
    const s = await processOutbox({ store, providers: providers(undefined, async () => { t += 1000; return "e"; }), batchSize: 5, timeBudgetMs: 4_500, now: () => t });
    expect(s.stoppedBy).toBe("time_budget");
    expect(s.sent).toBe(5);
    expect(store.rows.filter((r) => r.status === "pending")).toHaveLength(25);
  });

  it("SMS monthly limit in billing parts: over-limit SMS is never handed to the provider", async () => {
    const rows = [row("q1", "sms"), row("q2", "sms"), row("q3", "sms")];
    const store = fakeStore(rows, 4); // confirmation with link = 2 parts
    const p = providers(async (n) => `sms-${n}`);
    const s = await processOutbox({ store, providers: p, siteUrl: SITE });
    expect(p.smsCalls).toHaveLength(2);
    expect(s.sent).toBe(2);
    expect(s.quota).toBe(1);
    expect(rows.filter((r) => r.status === "cancelled")).toHaveLength(1);
    expect(rows.reduce((n, r) => n + (r.smsUnits ?? 0), 0)).toBeLessThanOrEqual(4);
  });

  it("a retried SMS does not reserve its parts twice", async () => {
    const rows = [row("r1", "sms")];
    const store = fakeStore(rows, 2);
    let first = true;
    const p = providers(async () => { if (first) { first = false; throw new ProviderError("timeout", true); } return "ok"; });
    await processOutbox({ store, providers: p, siteUrl: SITE });
    rows[0].status = "pending"; // retry becomes due
    await processOutbox({ store, providers: p, siteUrl: SITE });
    expect(rows[0].status).toBe("sent");
    expect(rows[0].smsUnits).toBe(2);
  });
});

describe("smsParts", () => {
  it("GSM-7 vs UCS-2 part counting", () => {
    expect(smsParts("a".repeat(160))).toBe(1);
    expect(smsParts("a".repeat(161))).toBe(2);
    expect(smsParts("a".repeat(306))).toBe(2);
    expect(smsParts("a".repeat(307))).toBe(3);
    expect(smsParts("€".repeat(80))).toBe(1); // extension chars count twice: 160
    expect(smsParts("€".repeat(81))).toBe(2);
    expect(smsParts("č".repeat(70))).toBe(1);
    expect(smsParts("č".repeat(71))).toBe(2);
    expect(smsParts("č".repeat(134))).toBe(2);
    expect(smsParts("č".repeat(135))).toBe(3);
  });
  it("a real confirmation with a link is 2 parts (matches the planning estimate)", () => {
    const text = renderSms("booking_confirmed", payload, { siteUrl: SITE });
    expect(smsParts(text)).toBeLessThanOrEqual(2);
  });
});
