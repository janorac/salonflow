import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Migration 13 re-creates two GDPR functions of migration 12 with one extra column each.
// Guard against the copy drifting from the original (e.g. a lock added to only one of them).
const fn = (src: string, header: string) => {
  const i = src.indexOf(header);
  return src.slice(i, src.indexOf("$$;", i) + 3);
};
const m12 = readFileSync("supabase/migrations/20261202000012_analytics_gdpr.sql", "utf8");
const m13 = readFileSync("supabase/migrations/20261202000013_email_first_notifications.sql", "utf8");

describe("migration 13 copies of migration 12 functions", () => {
  it("_anonymize_customer differs only by notify_email", () => {
    const h = "create or replace function public._anonymize_customer(";
    const a = fn(m12, h);
    const b = fn(m13, h).replace(", notify_email = null", "").replace(" or notify_email is not null", "");
    expect(b).toBe(a);
  });
  it("admin_export_customer differs only by contactEmail", () => {
    const h = "create or replace function public.admin_export_customer(";
    const b = fn(m13, h).replace("'customerNote', a.customer_note, 'contactEmail', a.notify_email,\n               'createdAt'", "'customerNote', a.customer_note, 'createdAt'");
    expect(b).toBe(fn(m12, h));
  });
});
