import type { Metadata, Viewport } from "next";
import { BRAND } from "@/lib/design/tokens";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: BRAND.name, template: `%s · ${BRAND.name}` },
  description: "Preprosto naročanje in urnik za frizerske salone.",
  applicationName: BRAND.name,
  appleWebApp: { title: BRAND.name },
};

export const viewport: Viewport = {
  themeColor: BRAND.canvas,
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="sl" className="h-full antialiased">
      <body className="min-h-full font-sans text-[17px] leading-relaxed">{children}</body>
    </html>
  );
}
