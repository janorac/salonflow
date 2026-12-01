import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";

export interface RetentionResult {
  customersAnonymized: number;
  notificationsCleared: number;
  auditDeleted: number;
  rateLimitDeleted: number;
}

/** Daily data-retention job (service_role RPC apply_data_retention; counts only, no personal data). */
export async function runRetention(): Promise<RetentionResult> {
  const { data, error } = await createAdminClient().rpc("apply_data_retention", { p_batch: 500 });
  if (error) throw new Error(`apply_data_retention: ${error.code ?? ""} ${error.message}`);
  return data as RetentionResult;
}
