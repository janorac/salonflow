/** Services ("Storitve") service layer – used by Server Actions and the Admin API. */
import { z } from "zod";
import { ERRORS, failure, fromDbError, parseInput, success, type ServiceResult } from "@/lib/booking/result";
import { canManageRole, type AdminContext } from "./context";

const minutes = (label: string, min: number, max: number) =>
  z.number({ error: `${label}: vpišite število minut.` }).int(`${label}: cele minute.`)
    .min(min, `${label}: najmanj ${min} min.`).max(max, `${label}: največ ${max} min.`);

export const serviceInput = z.object({
  name: z.string({ error: "Vpišite ime storitve." }).trim().min(1, "Vpišite ime storitve.").max(120),
  description: z.string().trim().max(1000).nullish(),
  priceCents: z.number({ error: "Vpišite ceno, npr. 18,50." }).int().min(0, "Cena ne more biti negativna.").max(10_000_000),
  durationMinutes: minutes("Trajanje", 5, 600),
  bufferMinutes: minutes("Varnostni čas", 0, 120).default(0),
  isBookableOnline: z.boolean().default(true),
  isActive: z.boolean().default(true),
});
export type ServiceInput = z.input<typeof serviceInput>;
const servicePatch = serviceInput.partial();

export interface ServiceDto {
  id: string;
  name: string;
  description: string | null;
  priceCents: number;
  durationMinutes: number;
  bufferMinutes: number;
  isBookableOnline: boolean;
  isActive: boolean;
  sortOrder: number;
}

const COLUMNS = "id, name, description, price_cents, default_duration_minutes, buffer_minutes, is_bookable_online, is_active, sort_order";

function toDto(r: Record<string, unknown>): ServiceDto {
  return {
    id: r.id as string,
    name: r.name as string,
    description: (r.description as string | null) ?? null,
    priceCents: r.price_cents as number,
    durationMinutes: r.default_duration_minutes as number,
    bufferMinutes: r.buffer_minutes as number,
    isBookableOnline: r.is_bookable_online as boolean,
    isActive: r.is_active as boolean,
    sortOrder: r.sort_order as number,
  };
}

function toRow(v: Partial<z.infer<typeof serviceInput>>) {
  const row: Record<string, unknown> = {};
  if (v.name !== undefined) row.name = v.name;
  if (v.description !== undefined) row.description = v.description || null;
  if (v.priceCents !== undefined) row.price_cents = v.priceCents;
  if (v.durationMinutes !== undefined) row.default_duration_minutes = v.durationMinutes;
  if (v.bufferMinutes !== undefined) row.buffer_minutes = v.bufferMinutes;
  if (v.isBookableOnline !== undefined) row.is_bookable_online = v.isBookableOnline;
  if (v.isActive !== undefined) row.is_active = v.isActive;
  return row;
}

const MANAGER_ONLY = "Storitve lahko ureja lastnik ali vodja salona.";

export async function listServices(ctx: AdminContext, opts: { activeOnly?: boolean } = {}): Promise<ServiceResult<ServiceDto[]>> {
  let q = ctx.supabase.from("services").select(COLUMNS).eq("salon_id", ctx.salonId);
  if (opts.activeOnly) q = q.eq("is_active", true);
  const { data, error } = await q.order("sort_order").order("name");
  if (error) return failure(fromDbError(error));
  return success((data ?? []).map((r) => toDto(r as Record<string, unknown>)));
}

export async function createService(ctx: AdminContext, input: unknown): Promise<ServiceResult<ServiceDto>> {
  if (!canManageRole(ctx.role)) return failure(ERRORS.forbidden(MANAGER_ONLY));
  const parsed = parseInput(serviceInput, input);
  if (!parsed.ok) return parsed;
  const { data, error } = await ctx.supabase.from("services").insert({ ...toRow(parsed.data), salon_id: ctx.salonId }).select(COLUMNS);
  if (error) return failure(fromDbError(error));
  if (!data?.length) return failure(ERRORS.forbidden(MANAGER_ONLY));
  return success(toDto(data[0] as Record<string, unknown>), 201);
}

/** Changes apply to new bookings only – existing appointments keep their snapshot. */
export async function updateService(ctx: AdminContext, id: string, input: unknown): Promise<ServiceResult<ServiceDto>> {
  if (!canManageRole(ctx.role)) return failure(ERRORS.forbidden(MANAGER_ONLY));
  if (!z.uuid().safeParse(id).success) return failure(ERRORS.notFound("Storitev ne obstaja."));
  const parsed = parseInput(servicePatch, input);
  if (!parsed.ok) return parsed;
  const row = toRow(parsed.data);
  if (Object.keys(row).length === 0) return failure(ERRORS.invalid("Ni sprememb."));
  const { data, error } = await ctx.supabase.from("services").update(row).eq("id", id).eq("salon_id", ctx.salonId).select(COLUMNS);
  if (error) return failure(fromDbError(error));
  if (!data?.length) return failure(ERRORS.notFound("Storitev ne obstaja."));
  return success(toDto(data[0] as Record<string, unknown>));
}

export async function moveService(ctx: AdminContext, id: string, direction: -1 | 1): Promise<ServiceResult<null>> {
  if (!canManageRole(ctx.role)) return failure(ERRORS.forbidden(MANAGER_ONLY));
  if (!z.uuid().safeParse(id).success) return failure(ERRORS.notFound("Storitev ne obstaja."));
  const { error } = await ctx.supabase.rpc("admin_move_service", { p_service_id: id, p_direction: direction });
  if (error) return failure(fromDbError(error));
  return success(null);
}
