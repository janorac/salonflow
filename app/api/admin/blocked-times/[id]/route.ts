import { adminRoute, respond } from "@/lib/api/handler";
import { deleteBlockedTime } from "@/lib/admin/schedule";

/** DELETE /api/admin/blocked-times/:id (owner/manager) */
export const DELETE = adminRoute<{ id: string }>(async (_req, ctx, { id }) => respond(await deleteBlockedTime(ctx, id)),
  { roles: ["owner", "manager"] });
