"use server";
import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { canManage, requireSalon } from "@/lib/auth/session";
import { checkbox, formValues, minutesField, optionalText, zodFieldErrors, type FormState } from "@/lib/actions/form-state";
import { toDomainError } from "@/lib/booking/errors";
import { createClient } from "@/lib/supabase/server";
import { parseEuroToCents } from "@/lib/validation/money";

const NO_PERMISSION: FormState = { error: "Storitve lahko ureja lastnik ali vodja salona." };

const serviceSchema = z.object({
  name: z.string().trim().min(1, "Vpišite ime storitve.").max(120),
  description: optionalText(1000),
  price: z
    .string()
    .trim()
    .transform((v, ctx) => {
      const cents = parseEuroToCents(v);
      if (cents === null) {
        ctx.addIssue({ code: "custom", message: "Vpišite ceno, npr. 18,50." });
        return z.NEVER;
      }
      return cents;
    }),
  duration: minutesField("Trajanje", 5, 600),
  buffer: minutesField("Varnostni čas", 0, 120),
});

export async function saveService(serviceId: string | null, _prev: FormState, formData: FormData): Promise<FormState> {
  const salon = await requireSalon();
  if (!canManage(salon.role)) return NO_PERMISSION;

  const values = formValues(formData);
  const parsed = serviceSchema.safeParse(values);
  if (!parsed.success) return { values, fieldErrors: zodFieldErrors(parsed.error) };

  const row = {
    name: parsed.data.name,
    description: parsed.data.description,
    price_cents: parsed.data.price,
    default_duration_minutes: parsed.data.duration,
    buffer_minutes: parsed.data.buffer,
    is_bookable_online: checkbox(formData, "isBookableOnline"),
    is_active: checkbox(formData, "isActive"),
  };

  const supabase = await createClient();
  const { data, error } = serviceId
    ? await supabase.from("services").update(row).eq("id", serviceId).eq("salon_id", salon.salonId).select("id")
    : await supabase.from("services").insert({ ...row, salon_id: salon.salonId }).select("id");

  if (error) return { values, error: toDomainError(error).message };
  if (!data || data.length === 0) return { values, error: "Storitve ni bilo mogoče shraniti." };
  redirect("/services");
}

export async function moveService(serviceId: string, direction: -1 | 1): Promise<void> {
  const salon = await requireSalon();
  if (!canManage(salon.role)) return;
  if (!z.uuid().safeParse(serviceId).success) return;
  const supabase = await createClient();
  await supabase.rpc("admin_move_service", { p_service_id: serviceId, p_direction: direction });
  refresh();
}

export async function setServiceActive(serviceId: string, active: boolean): Promise<void> {
  const salon = await requireSalon();
  if (!canManage(salon.role)) return;
  if (!z.uuid().safeParse(serviceId).success) return;
  const supabase = await createClient();
  await supabase.from("services").update({ is_active: active }).eq("id", serviceId).eq("salon_id", salon.salonId);
  refresh();
}
