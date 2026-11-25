import { adminRoute, readJson, respond } from "@/lib/api/handler";
import { getCustomer, updateCustomer } from "@/lib/admin/customers";

/** GET /api/admin/customers/:id – profile, service preferences, last 20 appointments */
export const GET = adminRoute<{ id: string }>(async (_req, ctx, { id }) => respond(await getCustomer(ctx, id)));

/** PATCH /api/admin/customers/:id – any of { firstName, lastName, phone, email, notes } */
export const PATCH = adminRoute<{ id: string }>(async (req, ctx, { id }) => {
  const parsed = await readJson(req);
  if ("response" in parsed) return parsed.response;
  return respond(await updateCustomer(ctx, id, parsed.body));
});
