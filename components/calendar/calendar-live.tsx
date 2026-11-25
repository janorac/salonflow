"use client";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { cn } from "@/lib/utils/cn";

type LiveState = "connecting" | "live" | "offline";

export const FALLBACK_REFRESH_MS = 60_000;

/**
 * Subscribes to the private broadcast topic "salon:<id>:calendar".
 * Messages carry only {table, op, id}; on any message the server-rendered
 * calendar is refreshed (data is re-read through RLS-checked functions).
 *
 * Fallbacks when Realtime is unavailable or was interrupted:
 *  - refresh every 60 s while the tab is visible,
 *  - refresh when the tab becomes visible again or the device comes back online,
 *  - refresh after a (re)subscription, so changes missed while offline appear.
 */
export function CalendarLive({ salonId }: { salonId: string }) {
  const router = useRouter();
  const [state, setState] = useState<LiveState>("connecting");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    let cancelled = false;
    let wasDisconnected = false;
    const refreshSoon = () => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => router.refresh(), 300);
    };
    let supabase: ReturnType<typeof createClient> | null = null;
    let channel: ReturnType<ReturnType<typeof createClient>["channel"]> | null = null;
    try {
      supabase = createClient();
      const client = supabase;
      void client.realtime.setAuth().then(() => {
        if (cancelled) return;
        channel = client
          .channel(`salon:${salonId}:calendar`, { config: { private: true } })
          .on("broadcast", { event: "calendar_changed" }, refreshSoon)
          .subscribe((status) => {
            if (cancelled) return;
            if (status === "SUBSCRIBED") {
              setState("live");
              if (wasDisconnected) refreshSoon(); // catch up on changes missed while offline
              wasDisconnected = false;
            } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
              wasDisconnected = true;
              setState("offline");
            }
          });
      }).catch(() => setState("offline"));
    } catch {
      queueMicrotask(() => !cancelled && setState("offline"));
    }

    const poll = setInterval(() => {
      if (document.visibilityState === "visible") router.refresh();
    }, FALLBACK_REFRESH_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") refreshSoon();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", refreshSoon);

    return () => {
      cancelled = true;
      clearInterval(poll);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", refreshSoon);
      if (timer.current) clearTimeout(timer.current);
      if (channel && supabase) void supabase.removeChannel(channel);
    };
  }, [router, salonId]);

  return (
    <span className="inline-flex items-center gap-2 whitespace-nowrap text-sm text-ink-muted" role="status" data-live={state}>
      <span className={cn("size-2 rounded-full", state === "live" ? "bg-accent" : state === "connecting" ? "bg-line" : "bg-[#d9a400]")} aria-hidden />
      {state === "live" ? "V živo" : state === "connecting" ? "Povezujem …" : "Samodejno osveževanje"}
    </span>
  );
}
