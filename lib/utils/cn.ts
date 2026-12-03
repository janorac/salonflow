import { clsx, type ClassValue } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

// Our typography utilities (app/globals.css) are font sizes, not text colours: without this,
// tailwind-merge would drop `text-section-title` next to `text-ink`.
const twMerge = extendTailwindMerge({
  extend: { classGroups: { "font-size": ["text-page-title", "text-section-title"] } },
});

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
