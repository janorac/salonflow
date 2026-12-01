import { runRetention } from "@/lib/admin/retention";
import { cronRoute } from "@/lib/api/cron";

// Daily: GDPR retention (anonymize inactive customers, clear old notification contents, prune audit/rate-limit rows).
export const maxDuration = 60;

export const GET = cronRoute("maintenance", runRetention, "Vzdrževanje podatkov ni uspelo.");
