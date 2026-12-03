import type { MetadataRoute } from "next";
import { BRAND } from "@/lib/design/tokens";

/** Lets the hairdresser install Salončić as a desktop/tablet app (Chrome/Edge "Install"). */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: BRAND.name,
    short_name: BRAND.name,
    description: "Naročanje in koledar za frizerski salon",
    lang: "sl",
    start_url: "/dashboard",
    scope: "/",
    display: "standalone",
    background_color: BRAND.canvas,
    theme_color: BRAND.accent,
    icons: [
      { src: "/brand/saloncic-192.png", sizes: "192x192", type: "image/png" },
      { src: "/brand/saloncic-512.png", sizes: "512x512", type: "image/png" },
    ],
  };
}
