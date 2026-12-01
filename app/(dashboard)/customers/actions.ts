"use server";
/** Customer Server Actions – thin adapters over lib/admin/customers (shared with /api/admin/customers). */
import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { formValues, type FormState } from "@/lib/actions/form-state";
import { createCustomer, deleteCustomer as deleteCustomerService, setCustomerPreference, updateCustomer } from "@/lib/admin/customers";
import { anonymizeCustomer as anonymizeCustomerService } from "@/lib/admin/gdpr";
import { getAdminContext } from "@/lib/admin/session";

export async function saveCustomer(customerId: string | null, _prev: FormState, formData: FormData): Promise<FormState> {
  const ctx = await getAdminContext();
  const values = formValues(formData);
  const input = {
    firstName: values.firstName ?? "",
    lastName: values.lastName ?? "",
    phone: values.phone || null,
    email: values.email || undefined,
    notes: values.notes || null,
  };
  const result = customerId ? await updateCustomer(ctx, customerId, input) : await createCustomer(ctx, input);
  if (!result.ok) {
    return {
      values,
      error: result.error.fieldErrors ? undefined : result.error.message,
      fieldErrors: result.error.fieldErrors,
    };
  }
  redirect(`/customers/${result.data.id}`);
}

const optionalMinutes = (v: string | undefined) => (v === undefined || v.trim() === "" ? null : Number(v));

/** Save or clear "Posebne nastavitve stranke" for one service. Only an explicit click changes it. */
export async function savePreference(_prev: FormState, formData: FormData): Promise<FormState> {
  const ctx = await getAdminContext();
  const values = formValues(formData);
  const durationMinutes = optionalMinutes(values.duration);
  const bufferMinutes = optionalMinutes(values.buffer);
  const result = await setCustomerPreference(ctx, values.customerId ?? "", {
    serviceId: values.serviceId,
    durationMinutes,
    bufferMinutes,
  });
  if (!result.ok) {
    return { values, error: result.error.fieldErrors
      ? "Trajanje mora biti med 5 in 600 min, varnostni čas med 0 in 120 min."
      : result.error.message };
  }
  refresh();
  return { ok: true, message: result.data.cleared ? "Ponastavljeno na privzeto." : "Shranjeno." };
}

export async function deleteCustomer(customerId: string): Promise<void> {
  const ctx = await getAdminContext();
  const result = await deleteCustomerService(ctx, customerId);
  if (result.ok) redirect("/customers");
}

/** GDPR erasure: removes the customer's personal data, keeps anonymous history (irreversible). */
export async function anonymizeCustomer(customerId: string): Promise<FormState> {
  const ctx = await getAdminContext();
  const result = await anonymizeCustomerService(ctx, customerId);
  if (!result.ok) return { error: result.error.message };
  refresh();
  return { ok: true, message: "Osebni podatki stranke so odstranjeni." };
}
