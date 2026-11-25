function required(name: string, value: string | undefined): string {
  if (!value) {
    throw new Error(`Manjka okoljska spremenljivka ${name}. Glej .env.example.`);
  }
  return value;
}

// NEXT_PUBLIC_* must be referenced literally so Next.js can inline them.
export const supabaseUrl = () => required("NEXT_PUBLIC_SUPABASE_URL", process.env.NEXT_PUBLIC_SUPABASE_URL);
export const supabasePublishableKey = () =>
  required("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY);
