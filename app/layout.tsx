import type { Metadata, Viewport } from "next";
import { themeBootScript } from "@/lib/design/themes";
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
    // data-theme is set before paint by the boot script (per-device colour theme), hence the warning suppression.
    <html lang="sl" className="h-full antialiased" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeBootScript() }} />
      </head>
      <body className="min-h-full font-sans text-[17px] leading-relaxed">{children}</body>
    </html>
  );
}
