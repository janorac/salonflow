/** GDPR: export and anonymization of one customer (owner/manager). Shared by pages and /api/admin/customers/:id/*. */
import { z } from "zod";
import { ERRORS, failure, fromDbError, success, type ServiceResult } from "@/lib/booking/result";
import { canManageRole, type AdminContext } from "./context";

const MANAGER_ONLY = "To lahko naredita lastnik in vodja salona.";

export async function exportCustomer(ctx: AdminContext, customerId: string): Promise<ServiceResult<Record<string, unknown>>> {
  if (!z.uuid().safeParse(customerId).success) return failure(ERRORS.notFound());
  if (!canManageRole(ctx.role)) return failure(ERRORS.forbidden(MANAGER_ONLY));
  const { data, error } = await ctx.supabase.rpc("admin_export_customer", { p_customer_id: customerId });
  if (error || !data) return failure(fromDbError(error));
  return success(data as Record<string, unknown>);
}

export async function anonymizeCustomer(ctx: AdminContext, customerId: string): Promise<ServiceResult<{ anonymized: boolean }>> {
  if (!z.uuid().safeParse(customerId).success) return failure(ERRORS.notFound());
  if (!canManageRole(ctx.role)) return failure(ERRORS.forbidden(MANAGER_ONLY));
  const { data, error } = await ctx.supabase.rpc("admin_anonymize_customer", { p_customer_id: customerId });
  if (error || !data) return failure(fromDbError(error));
  return success(data as { anonymized: boolean });
}

/** File name for the export download: "salon-podatki-ana-novak-2026-12-02.json" (ASCII only). */
export function exportFileName(firstName: string, lastName: string, date: string): string {
  const slug = `${firstName} ${lastName}`
    .normalize("NFD").replace(/[̀-ͯ]/g, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "")
    .slice(0, 40) || "stranka";
  return `podatki-${slug}-${date}.json`;
}
