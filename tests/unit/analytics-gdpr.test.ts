import { describe, expect, it, vi } from "vitest";
import { chartBuckets, getAnalytics, isWeeklyRange, periodRange } from "@/lib/admin/analytics";
import type { AdminContext } from "@/lib/admin/context";
import { anonymizeCustomer, exportCustomer, exportFileName } from "@/lib/admin/gdpr";

type RpcResult = { data: unknown; error: { code: string; message: string } | null };
type Rpc = ReturnType<typeof vi.fn<(name: string, args: unknown) => Promise<RpcResult>>>;
const ctx = (role: AdminContext["role"], rpc: Rpc = vi.fn(async () => ({ data: { ok: 1 }, error: null }) as RpcResult)) =>
  ({ supabase: { rpc }, userId: "u", salonId: "s", timezone: "Europe/Ljubljana", role }) as unknown as AdminContext & { supabase: { rpc: Rpc } };
const ID = "6f1c1a52-9f3e-4c55-8a7b-2f5b1d0c9e11";

describe("periodRange", () => {
  it("named periods in local dates", () => {
    expect(periodRange("month", "2026-12-14")).toEqual({ key: "month", from: "2026-12-01", to: "2026-12-14" });
    expect(periodRange("last-month", "2026-03-10")).toEqual({ key: "last-month", from: "2026-02-01", to: "2026-02-28" });
    expect(periodRange("last-month", "2026-01-05")).toEqual({ key: "last-month", from: "2025-12-01", to: "2025-12-31" });
    expect(periodRange("30d", "2026-12-14")).toEqual({ key: "30d", from: "2026-11-15", to: "2026-12-14" });
    expect(periodRange("quarter", "2026-12-14").from).toBe("2026-09-16");
    expect(periodRange("year", "2026-12-14")).toEqual({ key: "year", from: "2026-01-01", to: "2026-12-14" });
  });
  it("unknown period falls back to this month", () => {
    expect(periodRange("<script>", "2026-12-14").key).toBe("month");
    expect(periodRange(undefined, "2026-12-14").key).toBe("month");
  });
});

describe("chartBuckets", () => {
  const days = [
    { date: "2026-12-01", visits: 2, revenueCents: 4000, booked: 3 },
    { date: "2026-12-03", visits: 1, revenueCents: 2500, booked: 1 },
  ];
  it("one bar per day, missing days are zero", () => {
    const b = chartBuckets(days, "2026-12-01", "2026-12-04");
    expect(b.map((x) => x.visits)).toEqual([2, 0, 1, 0]);
    expect(b[0].label).toBe("1. 12.");
  });
  it("weekly bars (Monday start) for ranges over 35 days; totals preserved", () => {
    expect(isWeeklyRange("2026-09-16", "2026-12-14")).toBe(true);
    const b = chartBuckets(days, "2026-10-28", "2026-12-14");
    expect(b.reduce((s, x) => s + x.visits, 0)).toBe(3);
    expect(b.reduce((s, x) => s + x.revenueCents, 0)).toBe(6500);
    expect(b[0].start).toBe("2026-10-28"); // partial first week
    expect(b[1].start).toBe("2026-11-02"); // Monday
    expect(b.find((x) => x.start === "2026-11-30")?.visits).toBe(3);
  });
});

describe("getAnalytics", () => {
  it("owner/manager only; employee gets 403 without a DB call", async () => {
    const c = ctx("employee");
    const r = await getAnalytics(c, "2026-12-01", "2026-12-31");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.status).toBe(403);
    expect(c.supabase.rpc).not.toHaveBeenCalled();
  });
  it("rejects invalid and too long ranges", async () => {
    for (const [f, t] of [["2026-12-31", "2026-12-01"], ["2025-01-01", "2026-12-31"], ["x", "2026-12-01"]]) {
      const r = await getAnalytics(ctx("owner"), f, t);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error.status).toBe(400);
    }
  });
  it("calls the RPC with the current salon", async () => {
    const c = ctx("manager");
    expect((await getAnalytics(c, "2026-12-01", "2026-12-31")).ok).toBe(true);
    expect(c.supabase.rpc).toHaveBeenCalledWith("admin_analytics", { p_salon_id: "s", p_from: "2026-12-01", p_to: "2026-12-31" });
  });
  it("maps database errors (SF403 from another salon)", async () => {
    const c = ctx("owner", vi.fn(async () => ({ data: null, error: { code: "SF403", message: "Ni dostopa." } }) as RpcResult));
    const r = await getAnalytics(c, "2026-12-01", "2026-12-31");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.status).toBe(403);
  });
});

describe("GDPR service", () => {
  it("export/anonymize: owner/manager only, valid id only", async () => {
    for (const fn of [exportCustomer, anonymizeCustomer]) {
      const emp = ctx("employee");
      const r1 = await fn(emp, ID);
      expect(!r1.ok && r1.error.status).toBe(403);
      const r2 = await fn(ctx("owner"), "not-a-uuid");
      expect(!r2.ok && r2.error.status).toBe(404);
      expect(emp.supabase.rpc).not.toHaveBeenCalled();
    }
  });
  it("calls the right RPCs", async () => {
    const c = ctx("owner");
    await exportCustomer(c, ID);
    await anonymizeCustomer(c, ID);
    expect(c.supabase.rpc).toHaveBeenNthCalledWith(1, "admin_export_customer", { p_customer_id: ID });
    expect(c.supabase.rpc).toHaveBeenNthCalledWith(2, "admin_anonymize_customer", { p_customer_id: ID });
  });
  it("future booking -> 422 with the database message", async () => {
    const c = ctx("owner", vi.fn(async () => ({ data: null, error: { code: "SF422", message: "Stranka ima prihodnje termine. Najprej jih odpovejte." } }) as RpcResult));
    const r = await anonymizeCustomer(c, ID);
    expect(!r.ok && r.error.status).toBe(422);
  });
  it("export file name is ASCII and safe for Content-Disposition", () => {
    expect(exportFileName("Živa", "Čeh-Šuštar", "2026-12-02")).toBe("podatki-ziva-ceh-sustar-2026-12-02.json");
    expect(exportFileName('"; rm', "", "2026-12-02")).toBe("podatki-rm-2026-12-02.json");
    expect(exportFileName("", "", "2026-12-02")).toBe("podatki-stranka-2026-12-02.json");
  });
});
