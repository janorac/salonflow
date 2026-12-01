import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Supabase loads pg-safeupdate for API (PostgREST) sessions: a DELETE or UPDATE without a
// WHERE clause fails there with "DELETE requires a WHERE clause" (21000), although it works in
// the SQL editor and in the local test database. Catch such statements before they ship.
const DIR = join(__dirname, "../../supabase/migrations");
const FIXED_BY_LATER_MIGRATION = new Set([
  // replaced in 20261201000011_safeupdate_fix.sql (migrations are immutable once applied)
  "20261125000003_salon_management.sql:delete from pg_temp.sf_hours",
  "20261127000009_day_plan.sql:delete from pg_temp.sf_plan",
]);

function bareStatements(sql: string): string[] {
  const noComments = sql.replace(/--[^\n]*/g, "");
  const found: string[] = [];
  for (const m of noComments.matchAll(/\b(delete\s+from|update)\s+[\s\S]*?;/gi)) {
    const stmt = m[0].replace(/\s+/g, " ").trim();
    if (/^update/i.test(stmt) && !/\sset\s/i.test(stmt)) continue; // e.g. "for update;"
    if (/on conflict[^;]*do update/i.test(noComments.slice(Math.max(0, m.index! - 400), m.index! + stmt.length))) continue;
    if (!/\bwhere\b/i.test(stmt)) found.push(stmt.replace(/;$/, ""));
  }
  return found;
}

describe("migrations work with Supabase pg-safeupdate", () => {
  it("contain no DELETE / UPDATE without WHERE (except ones fixed by a later migration)", () => {
    const offenders = readdirSync(DIR)
      .filter((f) => f.endsWith(".sql"))
      .flatMap((f) => bareStatements(readFileSync(join(DIR, f), "utf8")).map((s) => `${f}:${s}`))
      .filter((s) => !FIXED_BY_LATER_MIGRATION.has(s));
    expect(offenders).toEqual([]);
  });

  it("detects a bare delete", () => {
    expect(bareStatements("begin; delete from pg_temp.x; end;")).toEqual(["delete from pg_temp.x"]);
    expect(bareStatements("delete from t where id = 1;")).toEqual([]);
  });
});
