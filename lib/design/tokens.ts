/**
 * Design tokens for places that cannot read CSS variables (e-mail HTML, <meta name="theme-color">).
 * Source of truth is app/globals.css; tests/unit/design-tokens.test.ts fails if these drift apart.
 */
export const BRAND = {
  name: "Salončić",
  accent: "#941b44", // --color-brand-600
  accentStrong: "#650e2d", // --color-brand-800
  canvas: "#f5f5f7",
  surface: "#ffffff",
  ink: "#1d1d1f",
  inkMuted: "#6e6e73",
  line: "#e5e5ea",
  sidebarFrom: "#560d23",
} as const;

export const FONT_STACK =
  '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';
