import { describe, expect, it } from "vitest";
import { centsToInput, parseEuroToCents } from "@/lib/validation/money";
import { copyDay, validateWeek, weekFromRows, weekToIntervals } from "@/lib/schedule/week";

describe("parseEuroToCents", () => {
  it.each([
    ["18", 1800],
    ["18,5", 1850],
    ["18,50", 1850],
    ["18.50", 1850],
    ["18,50 €", 1850],
    ["1.234,50", 123450],
    ["0", 0],
  ])("%s -> %i", (input, cents) => expect(parseEuroToCents(input)).toBe(cents));

  it.each(["", "abc", "18,555", "-5", "18,5,5"])("rejects %s", (input) => expect(parseEuroToCents(input)).toBeNull());

  it("round-trips through the input format", () => {
    expect(centsToInput(1850)).toBe("18,50");
    expect(parseEuroToCents(centsToInput(99905))).toBe(99905);
  });
});

describe("weekly schedule", () => {
  const rows = [
    { weekday: 1, start: "08:00:00", end: "16:00:00" },
    { weekday: 3, start: "13:00:00", end: "17:00:00" },
    { weekday: 3, start: "08:00:00", end: "12:00:00" },
  ];

  it("builds a 7-day model with sorted intervals and closed days", () => {
    const week = weekFromRows(rows);
    expect(week).toHaveLength(7);
    expect(week[0]).toMatchObject({ open: true, intervals: [{ start: "08:00", end: "16:00" }] });
    expect(week[1].open).toBe(false);
    expect(week[2].intervals.map((i) => i.start)).toEqual(["08:00", "13:00"]);
  });

  it("round-trips to RPC intervals, skipping closed days", () => {
    const flat = weekToIntervals(weekFromRows(rows));
    expect(flat).toHaveLength(3);
    expect(flat.every((i) => [1, 3].includes(i.weekday))).toBe(true);
  });

  it("detects overlaps, reversed and malformed times", () => {
    const week = weekFromRows(rows);
    week[0].intervals.push({ start: "15:00", end: "18:00" });
    week[2].intervals[0] = { start: "12:00", end: "08:00" };
    week[4] = { weekday: 5, open: true, intervals: [{ start: "8:00", end: "12:00" }] };
    const errors = validateWeek(week);
    expect(errors[1]).toMatch(/prekrivajo/);
    expect(errors[3]).toMatch(/Konec/);
    expect(errors[5]).toMatch(/UU:MM/);
    expect(errors[2]).toBeUndefined(); // closed day is not validated
  });

  it("copies a day to other weekdays without sharing references", () => {
    const week = copyDay(weekFromRows(rows), 3, [1, 2, 4, 5]);
    expect(week[3].intervals).toEqual(week[2].intervals);
    week[3].intervals[0].start = "09:00";
    expect(week[2].intervals[0].start).toBe("08:00");
    expect(week[5].open).toBe(false); // Saturday untouched
  });
});

import { customerSearchFilters } from "@/lib/customers/search";

describe("customerSearchFilters", () => {
  it("matches each word against names", () => {
    expect(customerSearchFilters("Ana Novak")).toEqual([
      "first_name.ilike.*Ana*,last_name.ilike.*Ana*",
      "first_name.ilike.*Novak*,last_name.ilike.*Novak*",
    ]);
  });
  it("treats digit words as phone fragments and drops leading zero", () => {
    expect(customerSearchFilters("041 123")).toEqual(["phone_normalized.ilike.*41*", "phone_normalized.ilike.*123*"]);
  });
  it("keeps Slovenian letters", () => {
    expect(customerSearchFilters("Žiga")).toEqual(["first_name.ilike.*Žiga*,last_name.ilike.*Žiga*"]);
  });
  it("strips PostgREST syntax characters (no filter injection)", () => {
    const f = customerSearchFilters("a,b).or(id.eq.1");
    expect(f.join("|")).not.toMatch(/[().]eq|\),|\(/);
    expect(customerSearchFilters("%%% ,,,")).toEqual([]);
  });
});

import { pluralSl } from "@/lib/utils/format";
describe("pluralSl", () => {
  it.each([[0, "0 strank"], [1, "1 stranka"], [2, "2 stranki"], [3, "3 stranke"], [5, "5 strank"], [101, "101 stranka"], [102, "102 stranki"], [111, "111 strank"]])(
    "%i", (n, out) => expect(pluralSl(n as number, ["stranka", "stranki", "stranke", "strank"])).toBe(out));
});

import { durationSuggestion } from "@/lib/customers/suggestion";
describe("durationSuggestion", () => {
  it("needs at least 3 visits", () => {
    expect(durationSuggestion({ visitCount: 2, avgActual: 45, customDuration: null, defaultDuration: 30 })).toBeNull();
  });
  it("suggests rounded average when it differs by 5+ min", () => {
    expect(durationSuggestion({ visitCount: 4, avgActual: 43, customDuration: null, defaultDuration: 30 })).toBe(45);
    expect(durationSuggestion({ visitCount: 4, avgActual: 22, customDuration: 20, defaultDuration: 30 })).toBeNull();
  });
});

import { groupExceptions } from "@/lib/schedule/exceptions";
describe("groupExceptions", () => {
  it("merges consecutive identical days into ranges", () => {
    const row = (d: string, reason = "Dopust") => ({ exception_date: d, is_closed: true, start_time: null, end_time: null, reason });
    const ranges = groupExceptions([row("2026-12-24"), row("2026-12-22"), row("2026-12-23"), row("2026-12-31", "Silvestrovo"),
      { exception_date: "2027-01-02", is_closed: false, start_time: "09:00:00", end_time: "12:00:00", reason: null }]);
    expect(ranges.map((r) => [r.from, r.to])).toEqual([["2026-12-22", "2026-12-24"], ["2026-12-31", "2026-12-31"], ["2027-01-02", "2027-01-02"]]);
    expect(ranges[2]).toMatchObject({ isClosed: false, start: "09:00", end: "12:00" });
  });
});

import { formatDuration } from "@/lib/utils/format";
describe("formatDuration", () => {
  it.each([[480, "8 h"], [415, "6 h 55 min"], [45, "45 min"], [0, "0 min"]])("%i", (m, out) => expect(formatDuration(m as number)).toBe(out));
});
