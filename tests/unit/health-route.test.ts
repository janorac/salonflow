import { afterEach, describe, expect, it, vi } from "vitest";

const rpc = vi.fn();
vi.mock("next/server", () => ({ connection: async () => {} }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ rpc }) }));
const { GET } = await import("@/app/api/health/route");
const req = (auth?: string) => new Request("http://x/api/health", { headers: auth ? { authorization: auth } : {} });

describe("health endpoint", () => {
  const original = process.env.CRON_SECRET;
  afterEach(() => { process.env.CRON_SECRET = original; rpc.mockReset(); });

  it("public: ok without any data", async () => {
    rpc.mockResolvedValue({ data: { due: 3, failed: 1 }, error: null });
    const res = await GET(req());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.outbox).toBeUndefined();
  });
  it("with the cron secret: outbox counters", async () => {
    process.env.CRON_SECRET = "a-long-enough-cron-secret";
    rpc.mockResolvedValue({ data: { due: 3, failed: 1 }, error: null });
    expect((await (await GET(req("Bearer a-long-enough-cron-secret"))).json()).outbox).toEqual({ due: 3, failed: 1 });
    expect((await (await GET(req("Bearer wrong"))).json()).outbox).toBeUndefined();
  });
  it("database down -> 503 without details", async () => {
    rpc.mockResolvedValue({ data: null, error: { message: "connection refused to db.secret.host" } });
    const res = await GET(req());
    expect(res.status).toBe(503);
    expect(await res.text()).not.toContain("secret");
  });
});
