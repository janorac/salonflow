import "server-only";
import { after } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { notificationSettings, providersFromEnv } from "./config";
import { errorMessage, logEvent } from "./redact";
import { processOutbox, supabaseOutboxStore, type WorkerOptions } from "./worker";

export function runOutbox(overrides: Partial<Omit<WorkerOptions, "store" | "providers">> = {}) {
  return processOutbox({
    store: supabaseOutboxStore(createAdminClient()),
    providers: providersFromEnv(),
    ...notificationSettings(),
    ...overrides,
  });
}

/**
 * Send freshly queued notifications right after the response (Next.js `after`), so a
 * confirmation does not wait for the next cron run. Best effort: failures are logged and
 * the cron worker picks the rows up later. Never affects the booking itself.
 */
export function kickOutbox() {
  if (process.env.NOTIFICATIONS_SEND_IMMEDIATELY === "false") return;
  try {
    after(async () => {
      try {
        await runOutbox({ batchSize: 10, timeBudgetMs: 8_000 });
      } catch (err) {
        logEvent("error", "outbox_kick_failed", { error: errorMessage(err) });
      }
    });
  } catch (err) {
    logEvent("warn", "outbox_kick_unavailable", { error: errorMessage(err) });
  }
}
