/** Customer (CRM) service layer – used by Server Actions and the Admin API. */
import { z } from "zod";
import { ERRORS, failure, fromDbError, parseInput, success, type ServiceResult } from "@/lib/booking/result";
import { customerSearchFilters } from "@/lib/customers/search";
import { normalizePhone, optionalEmailSchema } from "@/lib/validation/common";
import { canManageRole, type AdminContext } from "./context";

export const customerInput = z.object({
  firstName: z.string({ error: "Vpišite ime." }).trim().min(1, "Vpišite ime.").max(80),
  lastName: z.string().trim().max(80).optional().default(""),
  phone: z.string().trim().max(40).nullish()
    .refine((v) => !v || normalizePhone(v) !== null, "Telefonska številka ni veljavna."),
  email: optionalEmailSchema.nullish(),
  notes: z.string().trim().max(4000).nullish(),
});
export type CustomerInput = z.input<typeof customerInput>;

export const customerPatchInput = customerInput.partial();

/** API/DTO shape (camelCase, like every other Admin API response). */
export interface CustomerDto {
  id: string;
  firstName: string;
  lastName: string;
  phone: string | null;
  email: string | null;
}

const toCustomerDto = (r: Record<string, unknown>): CustomerDto => ({
  id: r.id as string,
  firstName: r.first_name as string,
  lastName: r.last_name as string,
  phone: (r.phone as string | null) ?? null,
  email: (r.email as string | null) ?? null,
});

function toRow(v: Partial<z.infer<typeof customerInput>>) {
  const row: Record<string, unknown> = {};
  if (v.firstName !== undefined) row.first_name = v.firstName;
  if (v.lastName !== undefined) row.last_name = v.lastName;
  if (v.phone !== undefined) {
    row.phone = v.phone || null;
    row.phone_normalized = v.phone ? normalizePhone(v.phone) : null;
  }
  if (v.email !== undefined) row.email = v.email || null;
  if (v.notes !== undefined) row.notes = v.notes || null;
  return row;
}

const duplicatePhone = () =>
  failure<never>({ status: 409, code: "duplicate", message: "Stranka s to telefonsko številko že obstaja.",
    fieldErrors: { phone: "Stranka s to telefonsko številko že obstaja." } });

export async function listCustomers(ctx: AdminContext, opts: { q?: string; limit?: number } = {}) {
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  let query = ctx.supabase
    .from("customers")
    .select("id, first_name, last_name, phone, email", { count: "exact" })
    .eq("salon_id", ctx.salonId)
    .order("last_name")
    .order("first_name")
    .limit(limit);
  for (const f of customerSearchFilters(opts.q ?? "")) query = query.or(f);
  const { data, count, error } = await query;
  if (error) return failure(fromDbError(error));
  return success({ customers: (data ?? []).map((r) => toCustomerDto(r as Record<string, unknown>)), total: count ?? 0 });
}

/**
 * Creates a customer. With `reuseOnDuplicatePhone` (booking flow) an existing
 * customer with the same normalized phone is reused instead of failing.
 */
export async function createCustomer(
  ctx: AdminContext,
  input: unknown,
  opts: { reuseOnDuplicatePhone?: boolean } = {},
): Promise<ServiceResult<{ id: string; reused: boolean }>> {
  const parsed = parseInput(customerInput, input);
  if (!parsed.ok) return parsed;
  const row = toRow(parsed.data);
  const { data, error } = await ctx.supabase.from("customers").insert({ ...row, salon_id: ctx.salonId }).select("id");
  if (error) {
    const e = fromDbError(error);
    if (e.code !== "duplicate") return failure(e);
    if (!opts.reuseOnDuplicatePhone || !row.phone_normalized) return duplicatePhone();
    const { data: existing } = await ctx.supabase.from("customers").select("id")
      .eq("salon_id", ctx.salonId).eq("phone_normalized", row.phone_normalized as string).maybeSingle();
    return existing ? success({ id: existing.id as string, reused: true }) : duplicatePhone();
  }
  if (!data?.length) return failure(ERRORS.invalid("Stranke ni bilo mogoče shraniti."));
  return success({ id: data[0].id as string, reused: false }, 201);
}

export async function updateCustomer(ctx: AdminContext, id: string, input: unknown): Promise<ServiceResult<{ id: string }>> {
  if (!z.uuid().safeParse(id).success) return failure(ERRORS.notFound("Stranka ne obstaja."));
  const parsed = parseInput(customerPatchInput, input);
  if (!parsed.ok) return parsed;
  const row = toRow(parsed.data);
  if (Object.keys(row).length === 0) return failure(ERRORS.invalid("Ni sprememb."));
  const { data, error } = await ctx.supabase.from("customers").update(row).eq("id", id).eq("salon_id", ctx.salonId).select("id");
  if (error) {
    const e = fromDbError(error);
    return e.code === "duplicate" ? duplicatePhone() : failure(e);
  }
  if (!data?.length) return failure(ERRORS.notFound("Stranka ne obstaja."));
  return success({ id });
}

export async function getCustomer(ctx: AdminContext, id: string) {
  if (!z.uuid().safeParse(id).success) return failure(ERRORS.notFound("Stranka ne obstaja."));
  const [{ data: customer, error }, { data: summary }, { data: history, count }] = await Promise.all([
    ctx.supabase.from("customers").select("id, first_name, last_name, phone, email, notes, marketing_consent, created_at")
      .eq("id", id).eq("salon_id", ctx.salonId).maybeSingle(),
    ctx.supabase.rpc("customer_service_summary", { p_customer_id: id }),
    ctx.supabase.from("appointments")
      .select("id, start_at, status, price_cents, service:services(name), visit:visits(actual_duration_minutes, final_price_cents)", { count: "exact" })
      .eq("customer_id", id).eq("salon_id", ctx.salonId).order("start_at", { ascending: false }).limit(20),
  ]);
  if (error) return failure(fromDbError(error));
  if (!customer) return failure(ERRORS.notFound("Stranka ne obstaja."));
  type SummaryRow = {
    service_id: string; service_name: string; default_duration_minutes: number; default_buffer_minutes: number;
    custom_duration_minutes: number | null; custom_buffer_minutes: number | null; visit_count: number; avg_actual_minutes: number | null;
  };
  type HistoryRow = {
    id: string; start_at: string; status: string; price_cents: number; service: { name: string } | null;
    visit: { actual_duration_minutes: number; final_price_cents: number }[] | { actual_duration_minutes: number; final_price_cents: number } | null;
  };
  const c = customer as Record<string, unknown>;
  return success({
    customer: { ...toCustomerDto(c), notes: (c.notes as string | null) ?? null, marketingConsent: Boolean(c.marketing_consent), createdAt: c.created_at as string },
    servicePreferences: ((summary ?? []) as SummaryRow[]).map((p) => ({
      serviceId: p.service_id, serviceName: p.service_name,
      defaultDurationMinutes: p.default_duration_minutes, defaultBufferMinutes: p.default_buffer_minutes,
      customDurationMinutes: p.custom_duration_minutes, customBufferMinutes: p.custom_buffer_minutes,
      visitCount: p.visit_count, averageActualMinutes: p.avg_actual_minutes,
    })),
    history: ((history ?? []) as unknown as HistoryRow[]).map((h) => {
      const v = Array.isArray(h.visit) ? h.visit[0] : h.visit;
      return {
        id: h.id, startAt: h.start_at, status: h.status, priceCents: h.price_cents, serviceName: h.service?.name ?? null,
        visit: v ? { actualDurationMinutes: v.actual_duration_minutes, finalPriceCents: v.final_price_cents } : null,
      };
    }),
    totalAppointments: count ?? 0,
  });
}

const preferenceInput = z.object({
  serviceId: z.uuid(),
  durationMinutes: z.number().int().min(5).max(600).nullable(),
  bufferMinutes: z.number().int().min(0).max(120).nullable(),
});

/** "Posebne nastavitve stranke": set or clear (both null) for one service. */
export async function setCustomerPreference(ctx: AdminContext, customerId: string, input: unknown) {
  if (!z.uuid().safeParse(customerId).success) return failure(ERRORS.notFound("Stranka ne obstaja."));
  const parsed = parseInput(preferenceInput, input);
  if (!parsed.ok) return parsed;
  const { serviceId, durationMinutes, bufferMinutes } = parsed.data;
  const { error } =
    durationMinutes === null && bufferMinutes === null
      ? await ctx.supabase.from("customer_service_preferences").delete()
          .eq("customer_id", customerId).eq("service_id", serviceId).eq("salon_id", ctx.salonId)
      : await ctx.supabase.from("customer_service_preferences").upsert(
          { salon_id: ctx.salonId, customer_id: customerId, service_id: serviceId,
            custom_duration_minutes: durationMinutes, custom_buffer_minutes: bufferMinutes },
          { onConflict: "customer_id,service_id" },
        );
  if (error) return failure(fromDbError(error));
  return success({ cleared: durationMinutes === null && bufferMinutes === null });
}

/** Only customers without appointments can be deleted (history stays consistent). */
export async function deleteCustomer(ctx: AdminContext, customerId: string) {
  if (!canManageRole(ctx.role)) return failure(ERRORS.forbidden());
  if (!z.uuid().safeParse(customerId).success) return failure(ERRORS.notFound("Stranka ne obstaja."));
  const { count } = await ctx.supabase.from("appointments").select("id", { count: "exact", head: true }).eq("customer_id", customerId);
  if ((count ?? 0) > 0) return failure(ERRORS.invalid("Stranke z rezervacijami ni mogoče izbrisati."));
  const { error } = await ctx.supabase.from("customers").delete().eq("id", customerId).eq("salon_id", ctx.salonId);
  if (error) return failure(fromDbError(error));
  return success({ deleted: true });
}
