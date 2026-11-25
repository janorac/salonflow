import { z } from "zod";
import { adminRoute, jsonError, respond } from "@/lib/api/handler";
import { localDateOf } from "@/lib/availability";
import { failure, fromDbError, success } from "@/lib/booking/result";
import { isLocalDate, viewRange, type CalendarData } from "@/lib/calendar";

const MAX_RANGE_MS = 43 * 24 * 60 * 60_000;

/**
 * GET /api/admin/calendar?view=day|week&date=YYYY-MM-DD
 * GET /api/admin/calendar?from=<ISO>&to=<ISO>   (max. 43 days)
 */
export const GET = adminRoute(async (req, ctx) => {
  const sp = req.nextUrl.searchParams;
  let from: string;
  let to: string;
  if (sp.has("from") || sp.has("to")) {
    const iso = z.iso.datetime({ offset: true });
    const f = iso.safeParse(sp.get("from"));
    const t = iso.safeParse(sp.get("to"));
    if (!f.success || !t.success || Date.parse(t.data) <= Date.parse(f.data) || Date.parse(t.data) - Date.parse(f.data) > MAX_RANGE_MS) {
      return jsonError({ status: 400, code: "invalid_range", message: "Parametra from/to morata biti ISO čas, obdobje največ 43 dni." });
    }
    from = new Date(f.data).toISOString();
    to = new Date(t.data).toISOString();
  } else {
    const view = sp.get("view") === "week" ? "week" : "day";
    const date = sp.get("date") ?? localDateOf(Date.now(), ctx.timezone);
    if (!isLocalDate(date)) return jsonError({ status: 400, code: "invalid_date", message: "Parameter date mora biti v obliki YYYY-MM-DD." });
    ({ from, to } = viewRange(view, date, ctx.timezone));
  }
  const { data, error } = await ctx.supabase.rpc("admin_calendar_data", { p_salon_id: ctx.salonId, p_from: from, p_to: to });
  return respond(error ? failure(fromDbError(error)) : success({ from, to, ...(data as CalendarData) }));
});
