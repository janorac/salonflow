import { anonymizeCustomer } from "@/lib/admin/gdpr";
import { adminRoute, respond } from "@/lib/api/handler";

/**
 * POST /api/admin/customers/:id/anonymize – removes the customer's personal data (owner/manager, irreversible, audited).
 * History stays for statistics. 422 if the customer still has an upcoming booking. Repeated call → { anonymized: false }.
 */
export const POST = adminRoute<{ id: string }>(async (_req, ctx, { id }) => respond(await anonymizeCustomer(ctx, id)));
