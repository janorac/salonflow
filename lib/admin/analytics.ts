/** "Statistika" – one RPC (admin_analytics, owner/manager) shared by the page and GET /api/admin/analytics. */
import { localDateOf } from "@/lib/availability";
import { ERRORS, failure, fromDbError, success, type ServiceResult } from "@/lib/booking/result";
import { canManageRole, type AdminContext } from "./context";

export interface AnalyticsTotals {
  booked: number;
  visits: number;
  revenueCents: number;
  cancelled: number;
  noShow: number;
  online: number;
  avgActualMinutes: number | null;
  newCustomers: number;
}

export interface AnalyticsDay {
  date: string;
  visits: number;
  revenueCents: number;
  booked: number;
}

export interface AnalyticsService {
  serviceId: string;
  name: string;
  visits: number;
  booked: number;
  revenueCents: number;
  avgActualMinutes: number | null;
  defaultMinutes: number;
}

export interface AnalyticsCustomer {
  customerId: string;
  name: string;
  visits: number;
  revenueCents: number;
  lastVisit: string;
  anonymized: boolean;
}

export interface AnalyticsDto {
  from: string;
  to: string;
  totals: AnalyticsTotals;
  days: AnalyticsDay[];
  services: AnalyticsService[];
  customers: AnalyticsCustomer[];
}

export const PERIODS = [
  { key: "month", label: "Ta mesec" },
  { key: "last-month", label: "Prejšnji mesec" },
  { key: "30d", label: "Zadnjih 30 dni" },
  { key: "quarter", label: "Zadnje 3 mesece" },
  { key: "year", label: "Letos" },
] as const;
export type PeriodKey = (typeof PERIODS)[number]["key"];

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const iso = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d)).toISOString().slice(0, 10);
const addDays = (date: string, days: number) => {
  const t = new Date(`${date}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + days);
  return t.toISOString().slice(0, 10);
};
export const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

/** Local date range for a named period (in the salon's time zone), ends today at the latest. */
export function periodRange(key: string | undefined, today: string): { key: PeriodKey; from: string; to: string } {
  const [y, m] = today.split("-").map(Number);
  switch (key) {
    case "last-month":
      return { key, from: iso(y, m - 1, 1), to: iso(y, m, 0) };
    case "30d":
      return { key, from: addDays(today, -29), to: today };
    case "quarter":
      return { key, from: addDays(today, -89), to: today };
    case "year":
      return { key, from: iso(y, 1, 1), to: today };
    default:
      return { key: "month", from: iso(y, m, 1), to: today };
  }
}

export const isWeeklyRange = (from: string, to: string) => daysBetween(from, to) > 35;

/** Daily rows -> one bar per day (≤ 35 days) or per ISO week (longer ranges); missing days are zero. */
export function chartBuckets(days: AnalyticsDay[], from: string, to: string): { label: string; start: string; visits: number; revenueCents: number }[] {
  const byDate = new Map(days.map((d) => [d.date, d]));
  const weekly = isWeeklyRange(from, to);
  const buckets: { label: string; start: string; visits: number; revenueCents: number }[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const row = byDate.get(d);
    const dow = (new Date(`${d}T00:00:00Z`).getUTCDay() + 6) % 7; // 0 = Monday
    const [, mm, dd] = d.split("-").map(Number);
    if (!weekly || dow === 0 || buckets.length === 0) {
      buckets.push({ label: `${dd}. ${mm}.`, start: d, visits: 0, revenueCents: 0 });
    }
    const b = buckets[buckets.length - 1];
    b.visits += row?.visits ?? 0;
    b.revenueCents += row?.revenueCents ?? 0;
  }
  return buckets;
}

export async function getAnalytics(ctx: AdminContext, from: string, to: string): Promise<ServiceResult<AnalyticsDto>> {
  if (!canManageRole(ctx.role)) return failure(ERRORS.forbidden("Statistiko vidita lastnik in vodja salona."));
  if (!DATE_RE.test(from) || !DATE_RE.test(to) || to < from || daysBetween(from, to) > 366) {
    return failure({ status: 400, code: "invalid_range", message: "Izberite obdobje do enega leta (od ≤ do)." });
  }
  const { data, error } = await ctx.supabase.rpc("admin_analytics", { p_salon_id: ctx.salonId, p_from: from, p_to: to });
  if (error || !data) return failure(fromDbError(error));
  return success(data as AnalyticsDto);
}

export const todayIn = (timezone: string, now = new Date()) => localDateOf(now.getTime(), timezone);
