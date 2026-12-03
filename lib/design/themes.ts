/**
 * Colour themes for the hairdresser's app (Nastavitve → Videz). Burgundy is the default and lives in
 * app/globals.css @theme; the others override the brand scale and sidebar on <html data-theme="…">.
 * The CSS blocks are generated from this list; tests/unit/themes.test.ts checks that they match and
 * that every theme keeps WCAG AA contrast. The choice is stored per device (cookie), not per salon,
 * and never changes the public booking page or e-mails.
 */
export const THEME_COOKIE = "saloncic-theme";
export const DEFAULT_THEME = "burgundy";

export type ThemeScale = Record<"50" | "100" | "200" | "300" | "400" | "500" | "600" | "700" | "800" | "900" | "950", string>;

export interface Theme {
  id: string;
  label: string;
  scale: ThemeScale;
  sidebarFrom: string;
  sidebarTo: string;
}

export const THEMES: readonly Theme[] = [
  { id: "burgundy", label: "Bordo", scale: { "50": "#fbf1f4", "100": "#f6e0e7", "200": "#ecbfcd", "300": "#dc8ea7", "400": "#c4587b", "500": "#a92c55", "600": "#941b44", "700": "#7d1238", "800": "#650e2d", "900": "#4e0b23", "950": "#2f0614" }, sidebarFrom: "#560d23", sidebarTo: "#8a2446" },
  { id: "graphite", label: "Grafit", scale: { "50": "#ebebec", "100": "#dddedf", "200": "#cbcdd0", "300": "#a5a9ae", "400": "#7d828a", "500": "#5e636c", "600": "#4f535b", "700": "#41454c", "800": "#34373c", "900": "#272a2e", "950": "#16181b" }, sidebarFrom: "#2b2e33", sidebarTo: "#4d5057" },
  { id: "navy", label: "Polnočna modra", scale: { "50": "#f1f4fa", "100": "#e0e7f5", "200": "#bfceea", "300": "#90a9da", "400": "#5f80c4", "500": "#3d5fab", "600": "#2f4f96", "700": "#25417f", "800": "#1d3466", "900": "#15274f", "950": "#0b1730" }, sidebarFrom: "#182c57", sidebarTo: "#314d8b" },
  { id: "teal", label: "Petrolej", scale: { "50": "#f0f5f7", "100": "#dce9ec", "200": "#b8d3d9", "300": "#81b2be", "400": "#428e9e", "500": "#006f81", "600": "#055e6d", "700": "#024e5b", "800": "#023e49", "900": "#023038", "950": "#011c22" }, sidebarFrom: "#02343e", sidebarTo: "#055a69" },
  { id: "forest", label: "Gozdna zelena", scale: { "50": "#f1f5f3", "100": "#e0e9e3", "200": "#c0d3c7", "300": "#90b29d", "400": "#5e8e72", "500": "#387052", "600": "#296043", "700": "#205037", "800": "#19402b", "900": "#123120", "950": "#091c12" }, sidebarFrom: "#153624", sidebarTo: "#2d5b42" },
  { id: "mocha", label: "Kava", scale: { "50": "#f7f3f1", "100": "#ede5e0", "200": "#d9cac1", "300": "#bea292", "400": "#9e7862", "500": "#815840", "600": "#6f4932", "700": "#5d3c28", "800": "#4a2f1f", "900": "#392417", "950": "#22140c" }, sidebarFrom: "#3f281a", sidebarTo: "#694833" },
  { id: "plum", label: "Slivova", scale: { "50": "#f7f2f7", "100": "#ede3ee", "200": "#dac5dd", "300": "#be9ac4", "400": "#9e6ca6", "500": "#814a8a", "600": "#6f3b78", "700": "#5d2f64", "800": "#4b2551", "900": "#3a1c3e", "950": "#220f25" }, sidebarFrom: "#3f1f44", sidebarTo: "#693c71" },
] as const;

export type ThemeId = (typeof THEMES)[number]["id"];

export function isThemeId(value: unknown): value is ThemeId {
  return typeof value === "string" && THEMES.some((t) => t.id === value);
}

/** CSS for every non-default theme (kept in app/globals.css; regenerate with `npx tsx scripts/themes-css.ts`). */
export function themesCss(): string {
  return THEMES.filter((t) => t.id !== DEFAULT_THEME)
    .map((t) => {
      const vars = Object.entries(t.scale).map(([k, v]) => `  --color-brand-${k}: ${v};`);
      vars.push(`  --color-sidebar-from: ${t.sidebarFrom};`, `  --color-sidebar-to: ${t.sidebarTo};`);
      return `html[data-theme="${t.id}"] {\n${vars.join("\n")}\n}`;
    })
    .join("\n");
}

/**
 * Runs in <head> before first paint: applies the saved theme to the app (never to /book/…, which
 * is the salon's public page). Kept tiny and dependency-free.
 */
export function themeBootScript(): string {
  const ids = JSON.stringify(THEMES.map((t) => t.id).filter((id) => id !== DEFAULT_THEME));
  return `(function(){try{var m=document.cookie.match(/(?:^|; )${THEME_COOKIE}=([a-z]+)/);var t=m&&m[1];if(t&&${ids}.indexOf(t)>-1&&location.pathname.indexOf("/book")!==0){document.documentElement.setAttribute("data-theme",t)}}catch(e){}})();`;
}
