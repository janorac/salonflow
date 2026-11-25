"use server";
import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { canManage, requireSalon } from "@/lib/auth/session";
import { formValues, optionalText, zodFieldErrors, type FormState } from "@/lib/actions/form-state";
import { toDomainError } from "@/lib/booking/errors";
import { createClient } from "@/lib/supabase/server";
import { normalizePhone, optionalEmailSchema } from "@/lib/validation/common";

const customerSchema = z.object({
  firstName: z.string().trim().min(1, "Vpišite ime.").max(80),
  lastName: z.string().trim().max(80).default(""),
  phone: z
    .string()
    .trim()
    .max(40)
    .optional()
    .refine((v) => !v || normalizePhone(v) !== null, "Telefonska številka ni veljavna."),
  email: optionalEmailSchema,
  notes: optionalText(4000),
});

export async function saveCustomer(customerId: string | null, _prev: FormState, formData: FormData): Promise<FormState> {
  const salon = await requireSalon();
  const values = formValues(formData);
  const parsed = customerSchema.safeParse(values);
  if (!parsed.success) return { values, fieldErrors: zodFieldErrors(parsed.error) };

  const phone = parsed.data.phone || null;
  const row = {
    first_name: parsed.data.firstName,
    last_name: parsed.data.lastName,
    phone,
    phone_normalized: phone ? normalizePhone(phone) : null,
    email: parsed.data.email ?? null,
    notes: parsed.data.notes,
  };

  const supabase = await createClient();
  const { data, error } = customerId
    ? await supabase.from("customers").update(row).eq("id", customerId).eq("salon_id", salon.salonId).select("id")
    : await supabase.from("customers").insert({ ...row, salon_id: salon.salonId }).select("id");

  if (error) {
    const d = toDomainError(error);
    if (d.code === "duplicate") return { values, fieldErrors: { phone: "Stranka s to telefonsko številko že obstaja." } };
    return { values, error: d.message };
  }
  if (!data?.length) return { values, error: "Stranke ni bilo mogoče shraniti." };
  redirect(`/customers/${data[0].id}`);
}

const preferenceSchema = z.object({
  customerId: z.uuid(),
  serviceId: z.uuid(),
  duration: z.union([z.literal(""), z.coerce.number().int().min(5).max(600)]),
  buffer: z.union([z.literal(""), z.coerce.number().int().min(0).max(120)]),
});

/** Save or clear "Posebne nastavitve stranke" for one service. Only an explicit click changes it. */
export async function savePreference(_prev: FormState, formData: FormData): Promise<FormState> {
  const salon = await requireSalon();
  const values = formValues(formData);
  const parsed = preferenceSchema.safeParse(values);
  if (!parsed.success) {
    return { values, error: "Trajanje mora biti med 5 in 600 min, varnostni čas med 0 in 120 min." };
  }
  const { customerId, serviceId } = parsed.data;
  const duration = parsed.data.duration === "" ? null : parsed.data.duration;
  const buffer = parsed.data.buffer === "" ? null : parsed.data.buffer;

  const supabase = await createClient();
  const { error } =
    duration === null && buffer === null
      ? await supabase.from("customer_service_preferences").delete()
          .eq("customer_id", customerId).eq("service_id", serviceId).eq("salon_id", salon.salonId)
      : await supabase.from("customer_service_preferences").upsert(
          {
            salon_id: salon.salonId,
            customer_id: customerId,
            service_id: serviceId,
            custom_duration_minutes: duration,
            custom_buffer_minutes: buffer,
          },
          { onConflict: "customer_id,service_id" },
        );
  if (error) return { values, error: toDomainError(error).message };
  refresh();
  return { ok: true, message: duration === null && buffer === null ? "Ponastavljeno na privzeto." : "Shranjeno." };
}

export async function deleteCustomer(customerId: string): Promise<void> {
  const salon = await requireSalon();
  if (!canManage(salon.role) || !z.uuid().safeParse(customerId).success) return;
  const supabase = await createClient();
  const { count } = await supabase
    .from("appointments")
    .select("id", { count: "exact", head: true })
    .eq("customer_id", customerId);
  if ((count ?? 0) > 0) return; // UI hides the button; history must stay consistent
  await supabase.from("customers").delete().eq("id", customerId).eq("salon_id", salon.salonId);
  redirect("/customers");
}
