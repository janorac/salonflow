import { todayIn } from "@/lib/admin/analytics";
import { exportCustomer, exportFileName } from "@/lib/admin/gdpr";
import { adminRoute, jsonError } from "@/lib/api/handler";

/** GET /api/admin/customers/:id/export – all personal data of one customer as a JSON download (owner/manager, audited). */
export const GET = adminRoute<{ id: string }>(async (_req, ctx, { id }) => {
  const result = await exportCustomer(ctx, id);
  if (!result.ok) return jsonError(result.error);
  const customer = (result.data.customer ?? {}) as { firstName?: string; lastName?: string };
  const name = exportFileName(customer.firstName ?? "", customer.lastName ?? "", todayIn(ctx.timezone));
  return new Response(JSON.stringify(result.data, null, 2), {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="${name}"`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
});
