"use client";
import { useEffect } from "react";
import { useRouter } from "next/navigation";

/**
 * Keeps the public list of free times fresh without Realtime (anonymous
 * visitors must not subscribe to salon data): refresh every 60 s while the
 * tab is visible and whenever the visitor returns to the tab.
 */
export function AvailabilityRefresher({ intervalMs = 60_000 }: { intervalMs?: number }) {
  const router = useRouter();
  useEffect(() => {
    // keep the selected day visible in the horizontal day strip
    document.querySelector("[aria-current=date]")?.scrollIntoView({ block: "nearest", inline: "center" });
  });
  useEffect(() => {
    const tick = setInterval(() => {
      if (document.visibilityState === "visible") router.refresh();
    }, intervalMs);
    const onVisible = () => {
      if (document.visibilityState === "visible") router.refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(tick);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [router, intervalMs]);
  return null;
}
