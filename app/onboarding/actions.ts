"use server";
import { redirect } from "next/navigation";
import { z } from "zod";
import { getUser } from "@/lib/auth/session";
import { toDomainError } from "@/lib/booking/errors";
import { createClient } from "@/lib/supabase/server";
import { slugSchema } from "@/lib/validation/common";

export interface OnboardingState {
  error?: string;
  fieldErrors?: Partial<Record<"name" | "slug" | "staffName", string>>;
  values?: Record<string, string>;
}

const schema = z.object({
  name: z.string().trim().min(2, "Vpišite ime salona.").max(120),
  slug: slugSchema,
  staffName: z.string().trim().min(1, "Vpišite svoje ime.").max(80),
});

export async function createSalon(_prev: OnboardingState, formData: FormData): Promise<OnboardingState> {
  const user = await getUser();
  if (!user) redirect("/login");

  const values = {
    name: String(formData.get("name") ?? ""),
    slug: String(formData.get("slug") ?? ""),
    staffName: String(formData.get("staffName") ?? ""),
  };
  const parsed = schema.safeParse(values);
  if (!parsed.success) {
    const f = z.flattenError(parsed.error).fieldErrors;
    return { values, fieldErrors: { name: f.name?.[0], slug: f.slug?.[0], staffName: f.staffName?.[0] } };
  }

  const supabase = await createClient();
  const { error } = await supabase.rpc("create_salon", {
    p_name: parsed.data.name,
    p_slug: parsed.data.slug,
    p_staff_display_name: parsed.data.staffName,
  });
  if (error) {
    const domain = toDomainError(error);
    if (domain.code === "duplicate") {
      return { values, fieldErrors: { slug: "Ta naslov je že zaseden. Izberite drugega." } };
    }
    return { values, error: domain.message };
  }
  redirect("/dashboard");
}
