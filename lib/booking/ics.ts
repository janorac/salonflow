/**
 * "Dodaj v koledar": one VEVENT as an iCalendar file (RFC 5545), times in UTC (no VTIMEZONE needed;
 * Apple / Google / Outlook show them in the device's time zone). Contains no data about other people.
 */
import { createHash } from "node:crypto";

export interface IcsEvent {
  /** stable per booking (re-import updates the same calendar entry) */
  uidSeed: string;
  startAt: string;
  endAt: string;
  summary: string;
  location?: string | null;
  description?: string | null;
  url?: string | null;
  cancelled?: boolean;
  /** DTSTAMP; defaults to now */
  now?: Date;
}

const utc = (iso: string | Date) => {
  const d = typeof iso === "string" ? new Date(iso) : iso;
  if (Number.isNaN(d.getTime())) throw new Error("Neveljaven čas za koledar.");
  return d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
};

/** TEXT value escaping (RFC 5545 §3.3.11); control characters removed. */
export function escapeIcsText(value: string): string {
  return value
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "")
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\r?\n/g, "\\n");
}

/** Lines longer than 75 octets are folded (CRLF + space), never inside a UTF-8 character. */
export function foldIcsLine(line: string): string {
  const out: string[] = [];
  let current = "";
  let bytes = 0;
  for (const ch of line) {
    const size = Buffer.byteLength(ch, "utf8");
    if (bytes + size > (out.length ? 74 : 75)) {
      out.push(current);
      current = "";
      bytes = 0;
    }
    current += ch;
    bytes += size;
  }
  out.push(current);
  return out.join("\r\n ");
}

export function buildIcs(e: IcsEvent): string {
  const uid = `${createHash("sha256").update(e.uidSeed).digest("hex").slice(0, 32)}@saloncic`;
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Saloncic//Rezervacije//SL",
    "CALSCALE:GREGORIAN",
    `METHOD:${e.cancelled ? "CANCEL" : "PUBLISH"}`,
    "BEGIN:VEVENT",
    `UID:${uid}`,
    `DTSTAMP:${utc(e.now ?? new Date())}`,
    `DTSTART:${utc(e.startAt)}`,
    `DTEND:${utc(e.endAt)}`,
    `SUMMARY:${escapeIcsText(e.summary)}`,
    ...(e.location ? [`LOCATION:${escapeIcsText(e.location)}`] : []),
    ...(e.description ? [`DESCRIPTION:${escapeIcsText(e.description)}`] : []),
    ...(e.url && /^https?:\/\//.test(e.url) ? [`URL:${e.url}`] : []),
    `STATUS:${e.cancelled ? "CANCELLED" : "CONFIRMED"}`,
    ...(e.cancelled
      ? []
      : ["BEGIN:VALARM", "ACTION:DISPLAY", "DESCRIPTION:Opomnik", "TRIGGER:-PT2H", "END:VALARM"]),
    "END:VEVENT",
    "END:VCALENDAR",
  ];
  return lines.map(foldIcsLine).join("\r\n") + "\r\n";
}
