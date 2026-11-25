/**
 * Parses a price typed by a person ("18", "18,5", "18,50 €", "1.234,50", "18.50")
 * into integer cents without floating point. Returns null when invalid.
 */
export function parseEuroToCents(input: string): number | null {
  let s = input.replace(/[€\s]/g, "");
  if (!s) return null;
  if (s.includes(",")) s = s.replace(/\./g, "").replace(",", ".");
  const m = /^(\d{1,6})(?:\.(\d{1,2}))?$/.exec(s);
  if (!m) return null;
  const euros = Number(m[1]);
  const cents = Number((m[2] ?? "").padEnd(2, "0"));
  return euros * 100 + cents;
}

/** 1850 -> "18,50" (for form inputs) */
export function centsToInput(cents: number): string {
  const euros = Math.floor(cents / 100);
  const rest = String(cents % 100).padStart(2, "0");
  return `${euros},${rest}`;
}
