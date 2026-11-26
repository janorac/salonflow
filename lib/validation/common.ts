import { z } from "zod";

/**
 * Normalizes a phone number to E.164. Numbers without a country prefix are
 * treated as Slovenian (041 123 456 -> +38641123456).
 */
export function normalizePhone(raw: string, defaultCountryCode = "386"): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let digits = trimmed.replace(/[\s\-()./]/g, "");
  if (digits.startsWith("00")) digits = `+${digits.slice(2)}`;
  if (!digits.startsWith("+")) {
    if (!/^0\d{7,9}$/.test(digits)) return null;
    digits = `+${defaultCountryCode}${digits.slice(1)}`;
  }
  return /^\+[1-9]\d{6,14}$/.test(digits) ? digits : null;
}

export const phoneSchema = z
  .string()
  .trim()
  .min(1, "Vpišite telefonsko številko.")
  .max(40)
  .refine((v) => normalizePhone(v) !== null, "Telefonska številka ni veljavna.");

export const optionalEmailSchema = z
  .string()
  .trim()
  .max(254)
  .optional()
  .transform((v) => (v ? v : undefined))
  .pipe(z.email("E-poštni naslov ni veljaven.").optional());

export const RESERVED_SLUGS = ["manage"];

export const slugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(3, "Najmanj 3 znaki.")
  .max(60)
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "Uporabite male črke, številke in vezaje (npr. salon-marko).")
  // "/book/manage" is the booking management page
  .refine((v) => !RESERVED_SLUGS.includes(v), "Ta naslov je rezerviran. Izberite drugega.");

export const uuidSchema = z.uuid();

/** "Salon Ščuka" -> "salon-scuka" */
export function slugify(input: string): string {
  return input
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
}
