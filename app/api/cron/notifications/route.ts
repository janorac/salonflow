import { cronRoute } from "@/lib/api/cron";
import { runOutbox } from "@/lib/notifications/run";

// Vercel Cron calls this with `Authorization: Bearer $CRON_SECRET` (GET).
export const maxDuration = 60;

export const GET = cronRoute(
  "notifications",
  () => runOutbox({ batchSize: 25, timeBudgetMs: 40_000, lockSeconds: 300 }),
  "Obdelava obvestil ni uspela.",
);
