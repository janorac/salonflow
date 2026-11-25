"use server";
/** Services Server Actions – thin adapters over lib/admin/services (shared with /api/admin/services). */
import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { checkbox, formValues, type FormState } from "@/lib/actions/form-state";
import { getAdminContext } from "@/lib/admin/session";
import * as services from "@/lib/admin/services";
import { parseEuroToCents } from "@/lib/validation/money";

const FIELD_NAMES: Record<string, string> = { priceCents: "price", durationMinutes: "duration", bufferMinutes: "buffer" };
const num = (v: string | undefined) => (v === undefined || v.trim() === "" ? undefined : Number(v));

export async function saveService(serviceId: string | null, _prev: FormState, formData: FormData): Promise<FormState> {
  const ctx = await getAdminContext();
  const values = formValues(formData);
  const input = {
    name: values.name ?? "",
    description: values.description || null,
    priceCents: parseEuroToCents(values.price ?? "") ?? undefined,
    durationMinutes: num(values.duration),
    bufferMinutes: num(values.buffer) ?? 0,
    isBookableOnline: checkbox(formData, "isBookableOnline"),
    isActive: checkbox(formData, "isActive"),
  };
  const result = serviceId ? await services.updateService(ctx, serviceId, input) : await services.createService(ctx, input);
  if (!result.ok) {
    const fieldErrors = result.error.fieldErrors
      ? Object.fromEntries(Object.entries(result.error.fieldErrors).map(([k, v]) => [FIELD_NAMES[k] ?? k, v]))
      : undefined;
    return { values, error: fieldErrors ? undefined : result.error.message, fieldErrors };
  }
  redirect("/services");
}

export async function moveService(serviceId: string, direction: -1 | 1): Promise<void> {
  const ctx = await getAdminContext();
  await services.moveService(ctx, serviceId, direction);
  refresh();
}

export async function setServiceActive(serviceId: string, active: boolean): Promise<void> {
  const ctx = await getAdminContext();
  await services.updateService(ctx, serviceId, { isActive: active });
  refresh();
}
