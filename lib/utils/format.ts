export function formatPrice(cents: number): string {
  return new Intl.NumberFormat("sl-SI", { style: "currency", currency: "EUR" }).format(cents / 100);
}

export function formatTime(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat("sl-SI", { hour: "2-digit", minute: "2-digit", timeZone }).format(new Date(iso));
}

export function formatLongDate(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("sl-SI", { weekday: "long", day: "numeric", month: "long", timeZone }).format(date);
}

export const STATUS_LABELS = {
  confirmed: "Potrjen",
  in_progress: "V teku",
  completed: "Zaključen",
  cancelled: "Odpovedan",
  no_show: "Ni prišel",
} as const;

export type AppointmentStatus = keyof typeof STATUS_LABELS;

/** Slovenian plural forms: [1, 2, 3–4, 0/5+] by n mod 100. */
export function pluralSl(n: number, forms: [string, string, string, string]): string {
  const m = Math.abs(n) % 100;
  const form = m === 1 ? forms[0] : m === 2 ? forms[1] : m === 3 || m === 4 ? forms[2] : forms[3];
  return `${n} ${form}`;
}

export function formatDateTime(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat("sl-SI", {
    day: "numeric", month: "numeric", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone,
  }).format(new Date(iso));
}

/** 480 -> "8 h", 415 -> "6 h 55 min", 45 -> "45 min" */
export function formatDuration(minutes: number): string {
  const m = Math.max(0, Math.round(minutes));
  const h = Math.floor(m / 60);
  const rest = m % 60;
  if (h === 0) return `${rest} min`;
  return rest === 0 ? `${h} h` : `${h} h ${rest} min`;
}

/**
 * Display form of a phone number as typed by a customer. Slovenian numbers are
 * shown in national grouping ("040 000 301", "01 234 56 78"); anything else is
 * returned trimmed and unchanged. Display only — storage and lookup use the
 * normalized E.164 value.
 */
export function formatPhone(raw: string | null | undefined): string {
  const value = (raw ?? "").trim();
  if (!value) return "";
  if (/[^\d\s+()./-]/.test(value)) return value;
  let digits = value.replace(/\D/g, "");
  if (value.startsWith("+386")) digits = "0" + digits.slice(3);
  else if (digits.startsWith("00386")) digits = "0" + digits.slice(5);
  else if (value.startsWith("+") || digits.startsWith("00")) return value;
  if (!/^0[1-9]\d{7}$/.test(digits)) return value;
  // Single-digit area codes (01–05, 07) are landlines; the rest are mobile/other 3-digit prefixes.
  if (/^0[1-57]/.test(digits) && !/^0(30|31|40|41|51|59|64|65|68|69|70|71)/.test(digits)) {
    return `${digits.slice(0, 2)} ${digits.slice(2, 5)} ${digits.slice(5, 7)} ${digits.slice(7)}`;
  }
  return `${digits.slice(0, 3)} ${digits.slice(3, 6)} ${digits.slice(6)}`;
}
