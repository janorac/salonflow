import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";

export interface RetentionResult {
  dryRun: boolean;
  customersAnonymized: number;
  notificationsCleared: number;
  auditDeleted: number;
  rateLimitDeleted: number;
}

/**
 * Daily data-retention job (service_role RPC apply_data_retention; counts only, no personal data).
 * DRY-RUN unless RETENTION_MODE=apply is set: it then only reports what it would remove.
 */
export async function runRetention(): Promise<RetentionResult> {
  const apply = process.env.RETENTION_MODE === "apply";
  const { data, error } = await createAdminClient().rpc("apply_data_retention", { p_batch: 500, p_dry_run: !apply });
  if (error) throw new Error(`apply_data_retention: ${error.code ?? ""} ${error.message}`);
  return data as RetentionResult;
}
