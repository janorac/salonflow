/**
 * Builds safe PostgREST filters for the customer search box.
 * Each word must match first name, last name or phone (AND between words).
 * Characters with meaning in PostgREST filter syntax are stripped.
 */
export function customerSearchFilters(query: string): string[] {
  const words = query
    .normalize("NFC")
    .replace(/[^\p{L}\p{N}\s+-]/gu, " ")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 4);

  return words.map((word) => {
    const digits = word.replace(/\D/g, "");
    if (digits.length >= 3 && digits.length === word.replace(/[+\-]/g, "").length) {
      // phone fragment: "041 123" -> stored as +38641123..., so drop a leading 0
      const fragment = digits.replace(/^0+/, "");
      return `phone_normalized.ilike.*${fragment}*`;
    }
    const w = word.replace(/[+\-]/g, "");
    return `first_name.ilike.*${w}*,last_name.ilike.*${w}*`;
  }).filter((f) => !f.endsWith("ilike.**") && !f.includes("ilike.**,"));
}
