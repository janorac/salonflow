import { describe, expect, it } from "vitest";
import { computeAvailableSlots, type AvailabilityData } from "@/lib/availability";
import { buildWeekPlan, copyWeek, effectiveIntervals, formatHours, mondayOf, planToPayload, validatePlan, type PlanDay } from "@/lib/schedule/plan";
import { weekFromRows } from "@/lib/schedule/week";

const regular = weekFromRows([
  { weekday: 1, start: "08:00", end: "16:00" },
  { weekday: 3, start: "08:00", end: "12:00" },
  { weekday: 3, start: "13:00", end: "17:00" },
]);

describe("urnik po dnevih – model", () => {
  it("mondayOf finds the ISO week start (also across months / DST)", () => {
    expect(mondayOf("2026-12-03")).toBe("2026-11-30");
    expect(mondayOf("2026-11-30")).toBe("2026-11-30");
    expect(mondayOf("2026-12-06")).toBe("2026-11-30");
    expect(mondayOf("2026-03-29")).toBe("2026-03-23");
  });

  it("buildWeekPlan merges saved days into 7 days", () => {
    const days = buildWeekPlan("2026-11-30", [
      { exception_date: "2026-12-01", is_closed: true, start_time: null, end_time: null, reason: "Dopust" },
      { exception_date: "2026-12-03", is_closed: false, start_time: "13:00:00", end_time: "17:00:00", reason: null },
      { exception_date: "2026-12-03", is_closed: false, start_time: "08:00:00", end_time: "12:00:00", reason: null },
      { exception_date: "2026-12-10", is_closed: true, start_time: null, end_time: null, reason: null },
    ]);
    expect(days.map((d) => d.mode)).toEqual(["regular", "closed", "regular", "custom", "regular", "regular", "regular"]);
    expect(days[1].reason).toBe("Dopust");
    expect(days[3].intervals).toEqual([{ start: "08:00", end: "12:00" }, { start: "13:00", end: "17:00" }]);
    expect(days[6].date).toBe("2026-12-06");
  });

  it("effectiveIntervals: regular week, custom and closed", () => {
    const days = buildWeekPlan("2026-11-30", []);
    expect(effectiveIntervals(days[0], regular)).toEqual([{ start: "08:00", end: "16:00" }]);
    expect(effectiveIntervals(days[1], regular)).toEqual([]); // Tuesday closed in the regular week
    expect(formatHours(effectiveIntervals(days[2], regular))).toBe("8 h");
    expect(effectiveIntervals({ ...days[0], mode: "closed" }, regular)).toEqual([]);
    expect(formatHours([{ start: "08:00", end: "14:30" }])).toBe("6 h 30 min");
  });

  it("validatePlan reports invalid custom days only", () => {
    const days: PlanDay[] = [
      { date: "2026-12-07", mode: "custom", intervals: [{ start: "12:00", end: "08:00" }], reason: null },
      { date: "2026-12-08", mode: "custom", intervals: [{ start: "08:00", end: "12:00" }, { start: "11:00", end: "14:00" }], reason: null },
      { date: "2026-12-09", mode: "custom", intervals: [], reason: null },
      { date: "2026-12-10", mode: "closed", intervals: [], reason: null },
      { date: "2026-12-11", mode: "custom", intervals: [{ start: "09:00", end: "13:00" }], reason: null },
    ];
    expect(Object.keys(validatePlan(days))).toEqual(["2026-12-07", "2026-12-08", "2026-12-09"]);
  });

  it("copyWeek copies modes weekday by weekday; payload skips past days", () => {
    const prev = buildWeekPlan("2026-11-23", [{ exception_date: "2026-11-25", is_closed: false, start_time: "10:00", end_time: "18:00", reason: "Izmena" }]);
    const copied = copyWeek(prev, buildWeekPlan("2026-11-30", []));
    expect(copied[2]).toMatchObject({ date: "2026-12-02", mode: "custom", intervals: [{ start: "10:00", end: "18:00" }], reason: "Izmena" });
    const payload = planToPayload(copied, "2026-12-02");
    expect(payload.map((d) => d.date)).toEqual(["2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06"]);
    expect(payload[1]).toEqual({ date: "2026-12-03", mode: "regular", intervals: [], reason: null });
  });
});

describe("urnik po dnevih – razpoložljivost (isti algoritem za koledar in javno naročanje)", () => {
  const base: AvailabilityData = {
    timezone: "Europe/Ljubljana",
    staffId: "s",
    priceCents: 0,
    durationMinutes: 30,
    bufferMinutes: 0,
    settings: { minNoticeMinutes: 0, maxAdvanceDays: 365, slotIntervalMinutes: 30 },
    workingHours: [{ weekday: 1, start: "08:00", end: "16:00" }],
    exceptions: [],
    busy: [],
  };
  const now = new Date("2026-12-01T00:00:00Z");
  const times = (data: AvailabilityData, date: string) =>
    (computeAvailableSlots(data, date, date, { now, mode: "public" })[date] ?? []).map((s) => s.localTime);

  it("planned intervals replace the regular day", () => {
    const data = { ...base, exceptions: [
      { date: "2026-12-07", isClosed: false, start: "10:00", end: "11:00" },
      { date: "2026-12-07", isClosed: false, start: "15:00", end: "16:00" },
    ] };
    expect(times(data, "2026-12-07")).toEqual(["10:00", "10:30", "15:00", "15:30"]);
  });
  it("a planned day off has no slots; other Mondays keep the regular hours", () => {
    const data = { ...base, exceptions: [{ date: "2026-12-07", isClosed: true, start: null, end: null }] };
    expect(times(data, "2026-12-07")).toEqual([]);
    expect(times(data, "2026-12-14")).toHaveLength(16);
  });
  it("a normally closed day can be opened for one date", () => {
    const data = { ...base, exceptions: [{ date: "2026-12-12", isClosed: false, start: "09:00", end: "10:00" }] };
    expect(times(data, "2026-12-12")).toEqual(["09:00", "09:30"]);
    expect(times(data, "2026-12-19")).toEqual([]);
  });
});
