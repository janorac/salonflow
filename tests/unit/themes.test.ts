import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DEFAULT_THEME, THEMES, isThemeId, themeBootScript, themesCss } from "@/lib/design/themes";

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}
/** `fg` drawn at `alpha` opacity over `bg`. */
function blend(fg: string, bg: string, alpha: number): string {
  return (
    "#" +
    [1, 3, 5]
      .map((i) => Math.round(parseInt(fg.slice(i, i + 2), 16) * alpha + parseInt(bg.slice(i, i + 2), 16) * (1 - alpha)))
      .map((v) => v.toString(16).padStart(2, "0"))
      .join("")
  );
}
const CANVAS = "#f5f5f7";
const WHITE = "#ffffff";

describe("colour themes", () => {
  it("offers seven themes with unique ids, Bordo first and default", () => {
    expect(THEMES).toHaveLength(7);
    expect(new Set(THEMES.map((t) => t.id)).size).toBe(7);
    expect(THEMES[0].id).toBe(DEFAULT_THEME);
  });

  it("the default theme equals the @theme block in globals.css", () => {
    const css = readFileSync("app/globals.css", "utf8");
    const def = THEMES[0];
    for (const [k, v] of Object.entries(def.scale)) expect(css).toContain(`--color-brand-${k}: ${v};`);
    expect(css).toContain(`--color-sidebar-from: ${def.sidebarFrom};`);
    expect(css).toContain(`--color-sidebar-to: ${def.sidebarTo};`);
  });

  it("globals.css contains exactly the generated theme blocks", () => {
    const css = readFileSync("app/globals.css", "utf8");
    const block = css.split("THEMES:BEGIN")[1]?.split("/* THEMES:END")[0] ?? "";
    expect(block.slice(block.indexOf("\n") + 1).trim()).toBe(themesCss().trim());
  });

  describe.each(THEMES.map((t) => [t.label, t] as const))("%s keeps WCAG AA contrast", (_label, t) => {
    it("white text on buttons (500–700)", () => {
      for (const k of ["500", "600", "700"] as const) expect(contrast(WHITE, t.scale[k])).toBeGreaterThanOrEqual(4.5);
    });
    it("accent text on white, page background and soft accent", () => {
      for (const bg of [WHITE, CANVAS, t.scale["50"]]) expect(contrast(t.scale["600"], bg)).toBeGreaterThanOrEqual(4.5);
    });
    it("muted navigation text on the sidebar", () => {
      for (const bg of [t.sidebarFrom, t.sidebarTo]) expect(contrast(blend(WHITE, bg, 0.7), bg)).toBeGreaterThanOrEqual(4.5);
    });
  });

  it("validates theme ids and keeps the public booking page untouched", () => {
    expect(isThemeId("navy")).toBe(true);
    expect(isThemeId("x;alert(1)")).toBe(false);
    const script = themeBootScript();
    expect(script).toContain('indexOf("/book")!==0');
    expect(script).not.toContain(`"${DEFAULT_THEME}"`);
  });
});
