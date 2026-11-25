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
