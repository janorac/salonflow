import "server-only";
import { canManage, requireSalon, type SalonContext } from "./session";

export class ForbiddenError extends Error {
  constructor() {
    super("Za to dejanje nimate dovoljenja.");
  }
}

/** Owner or manager of the current salon (Server Actions). RLS enforces the same in the DB. */
export async function requireManager(): Promise<SalonContext> {
  const salon = await requireSalon();
  if (!canManage(salon.role)) throw new ForbiddenError();
  return salon;
}

export async function requireOwner(): Promise<SalonContext> {
  const salon = await requireSalon();
  if (salon.role !== "owner") throw new ForbiddenError();
  return salon;
}
