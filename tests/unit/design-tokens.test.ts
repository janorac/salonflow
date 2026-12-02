import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BRAND } from "@/lib/design/tokens";

const css = readFileSync("app/globals.css", "utf8");
const token = (name: string) => css.match(new RegExp(`--color-${name}:\\s*(#[0-9a-f]{6})`, "i"))?.[1]?.toLowerCase();

describe("design system", () => {
  it("TS tokens (e-mail, theme-color) match app/globals.css", () => {
    expect(BRAND.accent).toBe(token("brand-600"));
    expect(BRAND.accentStrong).toBe(token("brand-800"));
    expect(BRAND.canvas).toBe(token("canvas"));
    expect(BRAND.surface).toBe(token("surface"));
    expect(BRAND.ink).toBe(token("ink"));
    expect(BRAND.inkMuted).toBe(token("ink-muted"));
    expect(BRAND.line).toBe(token("line"));
    expect(BRAND.sidebarFrom).toBe(token("sidebar-from"));
  });

  it("components use tokens, not raw colours", () => {
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const f of readdirSync(dir)) {
        const p = join(dir, f);
        if (statSync(p).isDirectory()) walk(p);
        else if (p.endsWith(".tsx")) files.push(p);
      }
    };
    walk("app");
    walk("components");
    const offenders = files.filter((f) => /(?:bg|text|border|from|to|ring|fill|stroke)-\[#[0-9a-fA-F]{3,8}\]/.test(readFileSync(f, "utf8")));
    expect(offenders).toEqual([]);
  });

  it("no user-facing old product name", () => {
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const f of readdirSync(dir)) {
        const p = join(dir, f);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.(tsx|ts)$/.test(p)) files.push(p);
      }
    };
    walk("app");
    walk("components");
    walk("lib/notifications");
    const offenders = files.filter((f) => /(["'>`]|\s)SalonFlow\b/.test(readFileSync(f, "utf8")));
    expect(offenders).toEqual([]);
  });
});
