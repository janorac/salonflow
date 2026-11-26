import type { Metadata } from "next";

export const metadata: Metadata = {
  // booking pages may contain tokens in the URL: never leak them via Referer, never index them
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

export default function BookLayout({ children }: { children: React.ReactNode }) {
  return <div className="min-h-dvh bg-canvas">{children}</div>;
}
