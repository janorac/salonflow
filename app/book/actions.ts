"use server";
/** Public booking Server Actions – thin adapters over lib/booking/public (shared with /api/public/*). */
import { refresh } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { formValues, type FormState } from "@/lib/actions/form-state";
import { RATE_LIMITED_MESSAGE } from "@/lib/api/public";
import { checkRateLimits, clientIp } from "@/lib/api/rate-limit";
import { cancelPublicBooking, createPublicBooking, type PublicBookingResult } from "@/lib/booking/public";
import { kickOutbox } from "@/lib/notifications/run";
import { createAdminClient } from "@/lib/supabase/admin";
import { normalizePhone, slugSchema } from "@/lib/validation/common";

export interface PublicBookingFormState extends FormState {
  conflict?: boolean;
  /** replay of an already confirmed booking (no new cancel link) */
  confirmed?: PublicBookingResult;
}

export async function createBookingAction(slug: string, _prev: PublicBookingFormState, formData: FormData): Promise<PublicBookingFormState> {
  const values = formValues(formData);
  if (!slugSchema.safeParse(slug).success) return { values, error: "Salon ne obstaja." };
  const supabase = createAdminClient();

  const ip = clientIp(await headers());
  const phone = normalizePhone(values.phone ?? "");
  const limit = await checkRateLimits(supabase, [
    { scope: "public_booking", identifier: ip },
    ...(phone ? [{ scope: "public_booking_phone" as const, identifier: `${slug}:${phone}` }] : []),
  ]);
  if (!limit.allowed) return { values, error: RATE_LIMITED_MESSAGE };

  const result = await createPublicBooking({ supabase }, slug, {
    serviceId: values.serviceId,
    startAt: values.startAt,
    firstName: values.firstName ?? "",
    lastName: values.lastName ?? "",
    phone: values.phone ?? "",
    email: values.email || undefined,
    note: values.note || null,
    marketingConsent: values.marketingConsent === "on",
    privacyAccepted: values.privacyAccepted === "on",
    idempotencyKey: values.idempotencyKey ?? "",
    website: values.website ?? "",
  });

  if (!result.ok) {
    if (result.error.status === 409) refresh(); // show fresh availability right away
    return {
      values,
      conflict: result.error.status === 409,
      error: result.error.fieldErrors ? undefined : result.error.message,
      fieldErrors: result.error.fieldErrors,
    };
  }
  kickOutbox();
  if (result.data.cancelToken) {
    redirect(`/book/manage?t=${result.data.cancelToken}&nova=1`);
  }
  return { ok: true, confirmed: result.data };
}

// eslint-disable-next-line @typescript-eslint/no-unused-vars -- signature required by useActionState
export async function cancelBookingAction(token: string, _prev: FormState, _formData: FormData): Promise<FormState> {
  const supabase = createAdminClient();
  const limit = await checkRateLimits(supabase, [{ scope: "public_manage", identifier: clientIp(await headers()) }]);
  if (!limit.allowed) return { error: RATE_LIMITED_MESSAGE };
  const result = await cancelPublicBooking({ supabase }, token);
  if (!result.ok) return { error: result.error.message };
  kickOutbox();
  refresh();
  return { ok: true, message: "Termin je odpovedan." };
}
