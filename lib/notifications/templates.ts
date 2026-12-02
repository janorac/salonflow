import { BRAND, FONT_STACK } from "@/lib/design/tokens";
import type { EmailMessage, NotificationPayload, OutboxRow, SmsMessage, TemplateKey } from "./types";

const DEFAULT_TZ = "Europe/Ljubljana";

export interface FormattedTime {
  /** "sreda, 3. december 2026" */
  longDate: string;
  /** "sre. 3. 12." */
  shortDate: string;
  /** "10:00" */
  time: string;
}

export function formatAppointmentTime(startAt: string, timeZone: string | null | undefined): FormattedTime {
  const date = new Date(startAt);
  if (Number.isNaN(date.getTime())) throw new Error("Neveljaven čas termina v obvestilu.");
  const tz = timeZone || DEFAULT_TZ;
  const fmt = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("sl-SI", { timeZone: tz, ...o }).format(date);
  return {
    longDate: fmt({ weekday: "long", day: "numeric", month: "long", year: "numeric" }),
    shortDate: fmt({ weekday: "short", day: "numeric", month: "numeric" }).replace(",", ""),
    time: fmt({ hour: "2-digit", minute: "2-digit", hourCycle: "h23" }),
  };
}

/**
 * č/š/ž are not in the GSM-7 alphabet; one of them switches the whole SMS to UCS-2
 * (70 instead of 160 characters per part), which roughly doubles the price.
 */
export function toGsmAscii(text: string): string {
  const map: Record<string, string> = { č: "c", Č: "C", š: "s", Š: "S", ž: "z", Ž: "Z", ć: "c", Ć: "C", đ: "d", Đ: "D", "–": "-", "—": "-", "…": "...", "„": '"', "“": '"', "”": '"' };
  return text.replace(/[čČšŠžŽćĆđĐ–—…„“”]/g, (c) => map[c] ?? c).normalize("NFD").replace(/[̀-ͯ]/g, "");
}

const GSM7 = /^[@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&'()*+,\-./0-9:;<=>?¡A-ZÄÖÑÜ§¿a-zäöñüà^{}\\[~\]|€]*$/;
const GSM7_EXTENDED = /[\^{}\\[~\]|€]/g;

/**
 * Billing parts of an SMS (what the provider charges): GSM-7 160 chars (153 per part when split,
 * extension characters count twice), otherwise UCS-2 70 (67 per part).
 */
export function smsParts(text: string): number {
  if (GSM7.test(text)) {
    const len = text.length + (text.match(GSM7_EXTENDED)?.length ?? 0);
    return len <= 160 ? 1 : Math.ceil(len / 153);
  }
  const len = [...text].reduce((n, ch) => n + (ch.codePointAt(0)! > 0xffff ? 2 : 1), 0);
  return len <= 70 ? 1 : Math.ceil(len / 67);
}

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

export function cancelUrl(siteUrl: string | undefined, token: string | null | undefined): string | null {
  if (!siteUrl || !token || !/^[0-9a-f]{64}$/.test(token)) return null;
  return `${siteUrl.replace(/\/+$/, "")}/book/manage?t=${token}`;
}

/** "Dodaj v koledar" (.ics) – same token as the manage link. */
export function calendarUrl(siteUrl: string | undefined, token: string | null | undefined): string | null {
  if (!siteUrl || !token || !/^[0-9a-f]{64}$/.test(token)) return null;
  return `${siteUrl.replace(/\/+$/, "")}/api/public/bookings/ics?t=${token}`;
}

interface Parts {
  salon: string;
  service: string;
  phone: string | null;
  firstName: string | null;
  t: FormattedTime;
  link: string | null;
  calendar: string | null;
  durationMinutes: number | null;
}

function parts(payload: NotificationPayload, siteUrl: string | undefined): Parts {
  if (!payload.startAt) throw new Error("Obvestilu manjka čas termina.");
  return {
    salon: (payload.salonName || "Salon").trim(),
    service: (payload.serviceName || "storitev").trim(),
    phone: payload.salonPhone?.trim() || null,
    firstName: payload.customerFirstName?.trim() || null,
    t: formatAppointmentTime(payload.startAt, payload.timezone),
    link: cancelUrl(siteUrl, payload.cancelToken),
    calendar: calendarUrl(siteUrl, payload.cancelToken),
    durationMinutes: payload.durationMinutes ?? null,
  };
}

const SUBJECT: Record<TemplateKey, string> = {
  booking_confirmed: "Termin je potrjen",
  booking_rescheduled: "Termin je prestavljen",
  booking_cancelled: "Termin je odpovedan",
  reminder: "Opomnik na termin",
};

export function renderSms(template: TemplateKey, payload: NotificationPayload, opts: { siteUrl?: string; unicode?: boolean } = {}): string {
  const p = parts(payload, opts.siteUrl);
  const when = `${p.t.shortDate} ob ${p.t.time}`;
  const call = p.phone ? ` Info: ${p.phone}` : "";
  let text: string;
  switch (template) {
    case "booking_confirmed":
      text = `${p.salon}: termin potrjen - ${p.service}, ${when}.` + (p.link ? ` Odpoved: ${p.link}` : call);
      break;
    case "booking_rescheduled":
      text = `${p.salon}: termin prestavljen na ${when} (${p.service}).` + (p.link ? ` Odpoved: ${p.link}` : call);
      break;
    case "booking_cancelled":
      text = `${p.salon}: termin ${p.service}, ${when}, je odpovedan.${call}`;
      break;
    case "reminder":
      text = `${p.salon}: opomnik - ${p.service}, ${when}.` + (p.phone ? ` Če ne morete priti, pokličite ${p.phone}.` : "");
      break;
  }
  return opts.unicode ? text : toGsmAscii(text);
}

export function renderEmail(template: TemplateKey, payload: NotificationPayload, opts: { siteUrl?: string } = {}): Omit<EmailMessage, "to"> {
  const p = parts(payload, opts.siteUrl);
  const greeting = p.firstName ? `Pozdravljeni, ${p.firstName}!` : "Pozdravljeni!";
  const intro: Record<TemplateKey, string> = {
    booking_confirmed: `vaš termin v salonu ${p.salon} je potrjen.`,
    booking_rescheduled: `vaš termin v salonu ${p.salon} je prestavljen. Novi termin:`,
    booking_cancelled: `vaš termin v salonu ${p.salon} je odpovedan.`,
    reminder: `opominjamo vas na termin v salonu ${p.salon}.`,
  };
  const rows: [string, string][] = [
    ["Storitev", p.service],
    ["Datum", p.t.longDate],
    ["Ura", p.t.time],
  ];
  if (p.durationMinutes && template !== "booking_cancelled") rows.push(["Trajanje", `${p.durationMinutes} min`]);
  if (p.phone) rows.push(["Telefon salona", p.phone]);

  const footerText =
    template === "booking_cancelled"
      ? "Za nov termin nas pokličite ali se naročite prek spletne strani salona."
      : p.link
        ? "Če ne morete priti, termin odpovejte prek povezave:"
        : p.phone
          ? `Če ne morete priti, nas pokličite na ${p.phone}.`
          : "";

  const subject = `${SUBJECT[template]} – ${p.salon}, ${p.t.shortDate} ob ${p.t.time}`;
  const text = [
    greeting,
    "",
    intro[template],
    "",
    ...rows.map(([k, v]) => `${k}: ${v}`),
    "",
    footerText,
    ...(p.link && template !== "booking_cancelled" ? [p.link] : []),
    ...(p.calendar && template !== "booking_cancelled" ? ["", "Dodaj v koledar:", p.calendar] : []),
    "",
    p.salon,
  ].join("\n").replace(/\n{3,}/g, "\n\n").trim() + "\n";

  const e = escapeHtml;
  const html = `<!doctype html>
<html lang="sl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${e(subject)}</title></head>
<body style="margin:0;padding:24px;background:${BRAND.canvas};font-family:${FONT_STACK.replace(/"/g, "'")};color:${BRAND.ink}">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;margin:0 auto;background:${BRAND.surface};border-radius:16px;border:1px solid ${BRAND.line};padding:24px">
<tr><td>
<p style="margin:0 0 12px;font-size:16px">${e(greeting)}</p>
<p style="margin:0 0 16px;font-size:16px">${e(intro[template])}</p>
<table role="presentation" cellpadding="0" cellspacing="0" style="font-size:15px;margin:0 0 16px">
${rows.map(([k, v]) => `<tr><td style="padding:4px 16px 4px 0;color:${BRAND.inkMuted}">${e(k)}</td><td style="padding:4px 0;font-weight:600">${e(v)}</td></tr>`).join("\n")}
</table>
${footerText ? `<p style="margin:0 0 12px;font-size:15px">${e(footerText)}</p>` : ""}
${p.link && template !== "booking_cancelled" ? `<p style="margin:0 0 16px"><a href="${e(p.link)}" style="display:inline-block;background:${BRAND.accent};color:#ffffff;text-decoration:none;padding:12px 18px;border-radius:8px;font-weight:600">Ogled ali odpoved termina</a></p>` : ""}
${p.calendar && template !== "booking_cancelled" ? `<p style="margin:0 0 16px"><a href="${e(p.calendar)}" style="color:${BRAND.accent};font-weight:600;text-decoration:none">Dodaj v koledar (.ics)</a></p>` : ""}
<p style="margin:16px 0 0;font-size:14px;color:${BRAND.inkMuted}">${e(p.salon)}</p>
</td></tr></table>
</body></html>`;
  return { subject, text, html };
}

export function renderForRow(row: Pick<OutboxRow, "channel" | "recipient" | "template_key" | "payload">, opts: { siteUrl?: string; smsUnicode?: boolean }): SmsMessage | EmailMessage {
  if (row.channel === "sms") {
    return { to: row.recipient, text: renderSms(row.template_key, row.payload, { siteUrl: opts.siteUrl, unicode: opts.smsUnicode }) };
  }
  return { to: row.recipient, ...renderEmail(row.template_key, row.payload, { siteUrl: opts.siteUrl }) };
}
