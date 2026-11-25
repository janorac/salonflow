import type { Metadata, Viewport } from "next";
import { GeistSans } from "geist/font/sans";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "SalonFlow", template: "%s · SalonFlow" },
  description: "Preprosto naročanje in urnik za frizerske salone.",
};

export const viewport: Viewport = {
  themeColor: "#f7f6f3",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="sl" className={`${GeistSans.variable} h-full antialiased`}>
      <body className="min-h-full font-sans text-[17px] leading-relaxed">{children}</body>
    </html>
  );
}
