import { describe, expect, it } from "vitest";
import { buildIcs, escapeIcsText, foldIcsLine } from "@/lib/booking/ics";
import { calendarUrl, renderEmail } from "@/lib/notifications/templates";

const now = new Date("2026-12-01T20:00:00Z");
const base = {
  uidSeed: "abc", startAt: "2026-12-07T13:00:00.000Z", endAt: "2026-12-07T13:30:00.000Z",
  summary: "Moško striženje – Salon Marko", location: "Salon Marko, Slovenska 1, Ljubljana", now,
};

describe("ics", () => {
  it("valid VCALENDAR with UTC times, CRLF and a reminder", () => {
    const ics = buildIcs({ ...base, description: "Telefon salona: 01 234 56 78", url: "https://saloncic.si/book/manage?t=x" });
    expect(ics.startsWith("BEGIN:VCALENDAR\r\nVERSION:2.0\r\n")).toBe(true);
    expect(ics).toContain("DTSTART:20261207T130000Z\r\n");
    expect(ics).toContain("DTEND:20261207T133000Z\r\n");
    expect(ics).toContain("DTSTAMP:20261201T200000Z\r\n");
    expect(ics).toContain("STATUS:CONFIRMED");
    expect(ics).toContain("BEGIN:VALARM");
    expect(ics.endsWith("END:VCALENDAR\r\n")).toBe(true);
    expect(ics.split("\r\n").every((l) => Buffer.byteLength(l, "utf8") <= 75)).toBe(true);
  });
  it("escapes text (commas, semicolons, newlines) and strips control characters", () => {
    expect(escapeIcsText("a,b;c\\d\ne\u0007")).toBe("a\\,b\\;c\\\\d\\ne");
    expect(buildIcs({ ...base, summary: "X\r\nBEGIN:VEVENT" })).toContain("SUMMARY:X\\nBEGIN:VEVENT");
  });
  it("folds long lines without splitting multi-byte characters", () => {
    const folded = foldIcsLine(`DESCRIPTION:${"čšž".repeat(40)}`);
    const parts = folded.split("\r\n ");
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.join("")).toBe(`DESCRIPTION:${"čšž".repeat(40)}`);
    for (const p of parts) expect(Buffer.byteLength(p, "utf8")).toBeLessThanOrEqual(75);
  });
  it("stable UID per booking; cancelled booking -> CANCEL without alarm", () => {
    const a = buildIcs(base);
    const b = buildIcs({ ...base, startAt: "2026-12-08T13:00:00.000Z", endAt: "2026-12-08T13:30:00.000Z" });
    const uid = (s: string) => s.match(/UID:(.*)\r\n/)?.[1];
    expect(uid(a)).toBe(uid(b));
    expect(uid(a)).not.toContain("abc");
    const c = buildIcs({ ...base, cancelled: true });
    expect(c).toContain("METHOD:CANCEL");
    expect(c).toContain("STATUS:CANCELLED");
    expect(c).not.toContain("VALARM");
  });
  it("only http(s) URLs", () => {
    expect(buildIcs({ ...base, url: "javascript:alert(1)" })).not.toContain("URL:");
  });
});

describe("e-mail: add to calendar", () => {
  const token = "a".repeat(64);
  const payload = { salonName: "Salon Marko", serviceName: "Striženje", startAt: "2026-12-07T13:00:00.000Z", timezone: "Europe/Ljubljana", cancelToken: token };
  it("confirmation links the .ics; cancellation does not", () => {
    const url = calendarUrl("https://saloncic.si/", token);
    expect(url).toBe(`https://saloncic.si/api/public/bookings/ics?t=${token}`);
    const confirmed = renderEmail("booking_confirmed", payload, { siteUrl: "https://saloncic.si" });
    expect(confirmed.html).toContain(url);
    expect(confirmed.text).toContain("Dodaj v koledar");
    const cancelled = renderEmail("booking_cancelled", payload, { siteUrl: "https://saloncic.si" });
    expect(cancelled.html).not.toContain("/ics?");
  });
  it("reminder (no token) has no links", () => {
    const { cancelToken: _t, ...noToken } = payload;
    void _t;
    expect(renderEmail("reminder", noToken, { siteUrl: "https://saloncic.si" }).html).not.toContain("/ics?");
    expect(calendarUrl("https://saloncic.si", "not-a-token")).toBeNull();
  });
});
