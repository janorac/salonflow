"use server";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";

export interface AuthState {
  error?: string;
  info?: string;
  fieldErrors?: Partial<Record<"email" | "password", string>>;
  email?: string;
}

const credentialsSchema = z.object({
  email: z.email("Vpišite veljaven e-poštni naslov.").trim().toLowerCase(),
  password: z.string().min(8, "Geslo mora imeti vsaj 8 znakov.").max(72),
});

function parse(formData: FormData) {
  return credentialsSchema.safeParse({
    email: formData.get("email"),
    password: formData.get("password"),
  });
}

function fieldErrors(error: z.ZodError<z.infer<typeof credentialsSchema>>): AuthState["fieldErrors"] {
  const flat = z.flattenError(error).fieldErrors;
  return { email: flat.email?.[0], password: flat.password?.[0] };
}

export async function signIn(_prev: AuthState, formData: FormData): Promise<AuthState> {
  const parsed = parse(formData);
  const email = String(formData.get("email") ?? "");
  if (!parsed.success) return { fieldErrors: fieldErrors(parsed.error), email };

  const supabase = await createClient();
  const { error } = await supabase.auth.signInWithPassword(parsed.data);
  if (error) {
    return {
      email,
      error:
        error.code === "email_not_confirmed"
          ? "E-poštni naslov še ni potrjen. Preverite nabiralnik."
          : "E-pošta ali geslo ni pravilno.",
    };
  }
  redirect("/dashboard");
}

export async function signUp(_prev: AuthState, formData: FormData): Promise<AuthState> {
  const parsed = parse(formData);
  const email = String(formData.get("email") ?? "");
  if (!parsed.success) return { fieldErrors: fieldErrors(parsed.error), email };

  const origin = (await headers()).get("origin") ?? process.env.NEXT_PUBLIC_SITE_URL ?? "";
  const supabase = await createClient();
  const { data, error } = await supabase.auth.signUp({
    ...parsed.data,
    options: { emailRedirectTo: `${origin}/auth/confirm?next=/onboarding` },
  });
  if (error) {
    return { email, error: "Računa ni bilo mogoče ustvariti. Poskusite z drugim e-poštnim naslovom." };
  }
  if (data.session) redirect("/onboarding");
  return { email, info: "Poslali smo vam e-pošto. Kliknite povezavo v njej in se nato prijavite." };
}

export async function signOut() {
  const supabase = await createClient();
  await supabase.auth.signOut();
  redirect("/login");
}
