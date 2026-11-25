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
