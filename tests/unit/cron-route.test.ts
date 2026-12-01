import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const runOutbox = vi.fn(async () => ({ claimed: 0, sent: 0, alreadyAccepted: 0, retry: 0, failed: 0, lost: 0, channels: ["sms"], stoppedBy: "empty" }));
vi.mock("next/server", () => ({ connection: async () => {} }));
vi.mock("@/lib/notifications/run", () => ({ runOutbox }));

const { GET } = await import("@/app/api/cron/notifications/route");
const req = (auth?: string) => new Request("https://salonflow.si/api/cron/notifications", { headers: auth ? { authorization: auth } : {} });

describe("cron endpoint", () => {
  const original = process.env.CRON_SECRET;
  beforeEach(() => { runOutbox.mockClear(); vi.spyOn(console, "error").mockImplementation(() => {}); });
  afterEach(() => { process.env.CRON_SECRET = original; vi.restoreAllMocks(); });

  it("fails closed when CRON_SECRET is missing or too short", async () => {
    delete process.env.CRON_SECRET;
    expect((await GET(req("Bearer "))).status).toBe(503);
    process.env.CRON_SECRET = "short";
    expect((await GET(req("Bearer short"))).status).toBe(503);
    expect(runOutbox).not.toHaveBeenCalled();
  });

  it("rejects missing, wrong and differently sized secrets", async () => {
    process.env.CRON_SECRET = "a-long-enough-cron-secret";
    for (const h of [undefined, "Bearer nope", "Bearer a-long-enough-cron-secretX", "bearer a-long-enough-cron-secret", "a-long-enough-cron-secret"]) {
      expect((await GET(req(h))).status).toBe(401);
    }
    expect(runOutbox).not.toHaveBeenCalled();
  });

  it("runs the worker with the right secret, no-store response", async () => {
    process.env.CRON_SECRET = "a-long-enough-cron-secret";
    const res = await GET(req("Bearer a-long-enough-cron-secret"));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(runOutbox).toHaveBeenCalledOnce();
  });

  it("worker crash -> 500 without details", async () => {
    process.env.CRON_SECRET = "a-long-enough-cron-secret";
    runOutbox.mockRejectedValueOnce(new Error("db password=hunter2"));
    const res = await GET(req("Bearer a-long-enough-cron-secret"));
    expect(res.status).toBe(500);
    expect(await res.text()).not.toContain("hunter2");
  });
});

describe("maintenance cron endpoint", async () => {
  const runRetention = vi.fn(async () => ({ customersAnonymized: 2, notificationsCleared: 5, auditDeleted: 0, rateLimitDeleted: 1 }));
  vi.doMock("@/lib/admin/retention", () => ({ runRetention }));
  const { GET: maintenance } = await import("@/app/api/cron/maintenance/route");
  const original = process.env.CRON_SECRET;
  afterEach(() => { process.env.CRON_SECRET = original; vi.restoreAllMocks(); });

  it("requires the secret and returns counts only", async () => {
    process.env.CRON_SECRET = "a-long-enough-cron-secret";
    expect((await maintenance(req("Bearer wrong"))).status).toBe(401);
    expect(runRetention).not.toHaveBeenCalled();
    const res = await maintenance(req("Bearer a-long-enough-cron-secret"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { customersAnonymized: 2, notificationsCleared: 5, auditDeleted: 0, rateLimitDeleted: 1 } });
  });

  it("job failure -> 500 without details", async () => {
    process.env.CRON_SECRET = "a-long-enough-cron-secret";
    vi.spyOn(console, "error").mockImplementation(() => {});
    runRetention.mockRejectedValueOnce(new Error("secret detail"));
    const res = await maintenance(req("Bearer a-long-enough-cron-secret"));
    expect(res.status).toBe(500);
    expect(await res.text()).not.toContain("secret detail");
  });
});
