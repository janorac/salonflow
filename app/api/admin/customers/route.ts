import { adminRoute, readJson, respond } from "@/lib/api/handler";
import { createCustomer, listCustomers } from "@/lib/admin/customers";

/** GET /api/admin/customers?q=<name or phone>&limit=50 */
export const GET = adminRoute(async (req, ctx) => {
  const sp = req.nextUrl.searchParams;
  return respond(await listCustomers(ctx, { q: (sp.get("q") ?? "").slice(0, 80), limit: Number(sp.get("limit") ?? 50) || 50 }));
});

/** POST /api/admin/customers – body: { firstName, lastName?, phone?, email?, notes? } · 409 duplicate phone */
export const POST = adminRoute(async (req, ctx) => {
  const parsed = await readJson(req);
  if ("response" in parsed) return parsed.response;
  return respond(await createCustomer(ctx, parsed.body));
});
