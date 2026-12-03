import Image from "next/image";
import { BRAND } from "@/lib/design/tokens";
import { cn } from "@/lib/utils/cn";

/** Salončić app icon (rounded square). */
export function LogoMark({ size = 40, className }: { size?: number; className?: string }) {
  return (
    <Image
      src={size > 96 ? "/brand/saloncic-192.png" : "/brand/saloncic-96.png"}
      alt=""
      width={size}
      height={size}
      priority
      className={cn("shrink-0 drop-shadow-[0_4px_10px_rgb(0_0_0/0.25)]", className)}
    />
  );
}

/**
 * The "S with scissors" alone on a transparent background, used inside the app on the coloured
 * sidebar/header so it blends with every colour theme (Nastavitve → Videz).
 */
export function LogoGlyph({ size = 40, className }: { size?: number; className?: string }) {
  return (
    <Image
      src={size > 48 ? "/brand/saloncic-mark-192.png" : "/brand/saloncic-mark-96.png"}
      alt=""
      width={size}
      height={size}
      priority
      className={cn("shrink-0 drop-shadow-[0_2px_6px_rgb(0_0_0/0.3)]", className)}
    />
  );
}

/** Icon + wordmark. `tone="light"` on the burgundy sidebar, `dark` on light backgrounds. */
export function Logo({ size = 40, tone = "dark", glyph = false, className }: {
  size?: number;
  tone?: "light" | "dark";
  /** transparent mark without the burgundy tile (inside the app) */
  glyph?: boolean;
  className?: string;
}) {
  return (
    <span className={cn("inline-flex items-center gap-3", className)}>
      {glyph ? <LogoGlyph size={size} /> : <LogoMark size={size} />}
      <span className={cn("text-[26px] font-semibold tracking-tight", tone === "light" ? "text-sidebar-ink" : "text-ink")}>
        {BRAND.name}
      </span>
    </span>
  );
}
