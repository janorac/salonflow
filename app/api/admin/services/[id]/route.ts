import { adminRoute, readJson, respond } from "@/lib/api/handler";
import { updateService } from "@/lib/admin/services";

/** PATCH /api/admin/services/:id (owner/manager) – partial update; existing appointments keep their snapshot. */
export const PATCH = adminRoute<{ id: string }>(async (req, ctx, { id }) => {
  const parsed = await readJson(req);
  if ("response" in parsed) return parsed.response;
  return respond(await updateService(ctx, id, parsed.body));
}, { roles: ["owner", "manager"] });
