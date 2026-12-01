import { jsonError } from "@/lib/api/handler";
import { publicRoute } from "@/lib/api/public";
import { buildIcs } from "@/lib/booking/ics";
import { getBookingByToken } from "@/lib/booking/public";

/**
 * GET /api/public/bookings/ics?t=<token> – "Dodaj v koledar": the customer's own booking as an .ics file.
 * Same token as the manage/cancel link; unknown tokens get the same 404 as there.
 */
export const GET = publicRoute("public_manage", async (req, ctx) => {
  const token = req.nextUrl.searchParams.get("t") ?? "";
  const result = await getBookingByToken(ctx, token);
  if (!result.ok) return jsonError(result.error);
  const b = result.data;
  const site = (process.env.NEXT_PUBLIC_SITE_URL ?? req.nextUrl.origin).replace(/\/+$/, "");
  const body = buildIcs({
    uidSeed: b.calendarUid ?? token,
    startAt: b.startAt,
    endAt: b.serviceEndAt,
    summary: `${b.serviceName} – ${b.salonName}`,
    location: b.salonAddress ? `${b.salonName}, ${b.salonAddress}` : b.salonName,
    description: [b.salonPhone ? `Telefon salona: ${b.salonPhone}` : null, `Ogled ali odpoved: ${site}/book/manage?t=${token}`]
      .filter(Boolean).join("\n"),
    url: `${site}/book/manage?t=${token}`,
    cancelled: b.status === "cancelled",
  });
  return new Response(body, {
    headers: {
      "Content-Type": "text/calendar; charset=utf-8",
      "Content-Disposition": 'attachment; filename="termin.ics"',
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
    },
  });
});
