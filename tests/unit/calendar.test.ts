import { describe, expect, it } from "vitest";
import { checkManualSlot, freeIntervalsForDate, zonedTimeToEpoch } from "@/lib/availability";
import {
  dayCells,
  daySummary,
  gridBounds,
  isLocalDate,
  layoutDay,
  localMinutes,
  shiftDate,
  startOfWeek,
  toAvailabilityData,
  viewDays,
  viewRange,
  type CalendarAppointment,
  type CalendarData,
} from "@/lib/calendar";

const TZ = "Europe/Ljubljana";
const MON = "2026-12-07";
const at = (date: string, time: string) => new Date(zonedTimeToEpoch(date, time, TZ)).toISOString();
const plus = (iso: string, min: number) => new Date(Date.parse(iso) + min * 60_000).toISOString();

function appt(id: string, date: string, time: string, duration: number, buffer: number, status: CalendarAppointment["status"] = "confirmed"): CalendarAppointment {
  const startAt = at(date, time);
  return {
    id, startAt, serviceEndAt: plus(startAt, duration), blockEndAt: plus(startAt, duration + buffer),
    durationMinutes: duration, bufferMinutes: buffer, priceCents: 1800, status, source: "manual", note: null,
    customer: { id: "c1", firstName: "Ana", lastName: "Novak", phone: null }, service: { id: "s1", name: "Striženje" },
  };
}

function cal(overrides: Partial<CalendarData> = {}): CalendarData {
  return {
    timezone: TZ,
    staffId: "st",
    settings: { minNoticeMinutes: 60, maxAdvanceDays: 60, slotIntervalMinutes: 15 },
    workingHours: [
      { weekday: 1, start: "08:00", end: "16:00" },
      { weekday: 3, start: "08:00", end: "12:00" },
      { weekday: 3, start: "13:00", end: "17:00" },
    ],
    exceptions: [],
    appointments: [],
    blocked: [],
    ...overrides,
  };
}

describe("dates and ranges", () => {
  it("validates local dates", () => {
    expect(isLocalDate("2026-12-07")).toBe(true);
    expect(isLocalDate("2026-02-30")).toBe(false);
    expect(isLocalDate("07.12.2026")).toBe(false);
    expect(isLocalDate(undefined)).toBe(false);
  });

  it("week starts on Monday and shifts by 7 days", () => {
    expect(startOfWeek("2026-12-10")).toBe(MON);
    expect(startOfWeek("2026-12-13")).toBe(MON); // Sunday
    expect(viewDays("week", "2026-12-10")).toHaveLength(7);
    expect(shiftDate("week", MON, 1)).toBe("2026-12-14");
    expect(shiftDate("day", MON, -1)).toBe("2026-12-06");
  });

  it("range covers whole local days incl. DST week (23h day)", () => {
    const r = viewRange("week", "2027-03-29", TZ); // week of Mon 22 Mar – Sun 28 Mar 2027 contains DST start
    expect(r.days[0]).toBe("2027-03-29");
    const dstWeek = viewRange("week", "2027-03-24", TZ);
    expect(dstWeek.from).toBe("2027-03-21T23:00:00.000Z");
    expect(dstWeek.to).toBe("2027-03-28T22:00:00.000Z");
    expect(Date.parse(dstWeek.to) - Date.parse(dstWeek.from)).toBe((7 * 24 - 1) * 3_600_000);
  });

  it("local minutes are wall-clock minutes", () => {
    expect(localMinutes(Date.parse(at(MON, "09:30")), MON, TZ)).toBe(570);
    expect(localMinutes(Date.parse(at("2026-12-08", "01:00")), MON, TZ)).toBe(1440 + 60);
  });
});

describe("manual (admin) slot check", () => {
  const data = toAvailabilityData(
    cal({ appointments: [appt("a", MON, "10:00", 30, 5), appt("x", MON, "11:00", 30, 5, "cancelled")],
          blocked: [{ id: "b", startAt: at(MON, "12:00"), endAt: at(MON, "13:00"), reason: "Kosilo" }] }),
    { durationMinutes: 30, bufferMinutes: 5 },
  );

  it("rejects overlap with an active appointment incl. its buffer", () => {
    expect(checkManualSlot(data, at(MON, "10:30")).conflict).toBe(true); // 10:30 < 10:35
    expect(checkManualSlot(data, at(MON, "10:35")).conflict).toBe(false);
    expect(checkManualSlot(data, at(MON, "09:30")).conflict).toBe(true); // own buffer reaches 10:05
  });

  it("ignores cancelled appointments", () => {
    expect(checkManualSlot(data, at(MON, "11:00")).conflict).toBe(false);
  });

  it("rejects overlap with blocked time", () => {
    expect(checkManualSlot(data, at(MON, "11:45")).conflict).toBe(true);
  });

  it("outside working hours is only a warning", () => {
    const r = checkManualSlot(data, at(MON, "18:00"));
    expect(r).toMatchObject({ conflict: false, withinWorkingHours: false });
    expect(checkManualSlot(data, at(MON, "15:25")).withinWorkingHours).toBe(true); // ends 16:00
    expect(checkManualSlot(data, at(MON, "15:30")).withinWorkingHours).toBe(false);
  });

  it("moving an appointment ignores itself", () => {
    const moving = toAvailabilityData(cal({ appointments: [appt("a", MON, "10:00", 30, 5)] }),
      { durationMinutes: 30, bufferMinutes: 5 }, { excludeAppointmentId: "a" });
    expect(checkManualSlot(moving, at(MON, "10:15")).conflict).toBe(false);
  });

  it("free intervals subtract busy time from working hours", () => {
    const free = freeIntervalsForDate(data, MON).map((i) => [new Date(i.start).toISOString(), new Date(i.end).toISOString()]);
    expect(free).toEqual([
      [at(MON, "08:00"), at(MON, "10:00")],
      [at(MON, "10:35"), at(MON, "12:00")],
      [at(MON, "13:00"), at(MON, "16:00")],
    ]);
  });
});

describe("layout", () => {
  it("separates service time and buffer heights", () => {
    const c = cal({ appointments: [appt("a", MON, "10:00", 30, 15)] });
    const bounds = { startMinute: 8 * 60, endMinute: 18 * 60 }; // 600 min
    const [p] = layoutDay(c, MON, bounds).appointments;
    expect(p.top).toBeCloseTo((120 / 600) * 100);
    expect(p.serviceHeight).toBeCloseTo((30 / 600) * 100);
    expect(p.bufferHeight).toBeCloseTo((15 / 600) * 100);
  });

  it("puts overlapping cards into lanes", () => {
    const c = cal({ appointments: [appt("a", MON, "10:00", 60, 0, "cancelled"), appt("b", MON, "10:30", 30, 0), appt("c", MON, "12:00", 30, 0)] });
    const ps = layoutDay(c, MON, { startMinute: 480, endMinute: 1080 }).appointments;
    const byId = Object.fromEntries(ps.map((p) => [p.appointment.id, p]));
    expect(byId.a.lanes).toBe(2);
    expect(byId.b.lane).toBe(1);
    expect(byId.c).toMatchObject({ lane: 0, lanes: 1 });
  });

  it("grid bounds include working hours and late appointments", () => {
    const c = cal({ appointments: [appt("late", MON, "19:10", 30, 5)] });
    expect(gridBounds(c, [MON])).toEqual({ startMinute: 480, endMinute: 20 * 60 });
    expect(gridBounds(cal(), ["2026-12-08"])).toEqual({ startMinute: 480, endMinute: 1080 }); // closed day default
  });

  it("cells: free inside working hours, outside otherwise, none under cards", () => {
    const c = cal({ appointments: [appt("a", MON, "10:00", 30, 5)] });
    const cells = dayCells(c, MON, { startMinute: 480, endMinute: 1080 });
    const t = Object.fromEntries(cells.map((x) => [x.localTime, x.state]));
    expect(t["08:00"]).toBe("free");
    expect(t["10:00"]).toBeUndefined();
    expect(t["10:30"]).toBeUndefined(); // buffer until 10:35
    expect(t["10:45"]).toBe("free");
    expect(t["16:00"]).toBe("outside");
  });

  it("day summary reports closed days and free minutes", () => {
    const c = cal({ exceptions: [{ date: MON, isClosed: true, start: null, end: null, reason: "Dopust" }] });
    expect(daySummary(c, MON)).toMatchObject({ isClosed: true, closedReason: "Dopust", freeMinutes: 0 });
    expect(daySummary(cal(), "2026-12-09").freeMinutes).toBe(8 * 60);
  });

  it("cells skip the non-existent hour on DST start day", () => {
    const sunday = "2027-03-28";
    const c = cal({ workingHours: [{ weekday: 7, start: "00:00", end: "05:00" }] });
    const cells = dayCells(c, sunday, { startMinute: 0, endMinute: 300 });
    expect(cells.some((x) => x.localTime === "02:15")).toBe(false);
    expect(cells.some((x) => x.localTime === "03:00")).toBe(true);
  });
});

import { calendarHref, nextSlot, parseCalendarParams } from "@/lib/calendar/params";

describe("calendar URL params", () => {
  const ctx = { now: new Date("2026-12-07T09:07:00Z"), timezone: TZ, slotIntervalMinutes: 15 };

  it("defaults to today's day view", () => {
    expect(parseCalendarParams({}, ctx)).toMatchObject({ view: "day", date: "2026-12-07" });
  });

  it("rejects malformed values", () => {
    const p = parseCalendarParams({ view: "month", date: "2026-13-01", appt: "1; drop table", new: "tomorrow", customer: "x" }, ctx);
    expect(p).toMatchObject({ view: "day", date: "2026-12-07" });
    expect(p.apptId).toBeUndefined();
    expect(p.newAt).toBeUndefined();
    expect(p.customerId).toBeUndefined();
  });

  it("new=now picks the next slot", () => {
    expect(nextSlot(new Date("2026-12-07T09:07:00Z"), 15).toISOString()).toBe("2026-12-07T09:15:00.000Z");
    expect(parseCalendarParams({ new: "now" }, ctx).newAt).toBe("2026-12-07T09:15:00.000Z");
  });

  it("builds stable links", () => {
    expect(calendarHref({ view: "week", date: MON, apptId: "a" })).toBe("/calendar?view=week&date=2026-12-07&appt=a");
  });
});

describe("inactive appointments", () => {
  it("do not reserve their buffer in the layout", () => {
    const c = cal({ appointments: [appt("done", MON, "09:00", 30, 5, "completed"), appt("next", MON, "09:30", 30, 5)] });
    const ps = layoutDay(c, MON, { startMinute: 480, endMinute: 1080 }).appointments;
    expect(ps.every((p) => p.lanes === 1)).toBe(true);
    expect(ps.find((p) => p.appointment.id === "done")!.bufferHeight).toBe(0);
  });
});
