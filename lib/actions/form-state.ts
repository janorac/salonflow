import { z } from "zod";

/** Uniform result of a form Server Action. */
export interface FormState {
  ok?: boolean;
  message?: string;
  error?: string;
  fieldErrors?: Record<string, string | undefined>;
  values?: Record<string, string>;
}

export function formValues(formData: FormData): Record<string, string> {
  const out: Record<string, string> = {};
  formData.forEach((v, k) => {
    if (typeof v === "string" && !k.startsWith("$")) out[k] = v;
  });
  return out;
}

export function zodFieldErrors(error: z.ZodError): Record<string, string> {
  const out: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = String(issue.path[0] ?? "_");
    if (!out[key]) out[key] = issue.message;
  }
  return out;
}

export const checkbox = (formData: FormData, name: string) => formData.get(name) === "on";

/** Empty string -> undefined, so optional fields validate cleanly. */
export const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `Največ ${max} znakov.`)
    .optional()
    .transform((v) => (v ? v : null));

export const minutesField = (label: string, min: number, max: number) =>
  z.coerce
    .number({ error: `${label}: vpišite število minut.` })
    .int(`${label}: cele minute.`)
    .min(min, `${label}: najmanj ${min} min.`)
    .max(max, `${label}: največ ${max} min.`);
