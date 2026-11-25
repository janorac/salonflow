import { describe, expect, it } from "vitest";
import {
  computeAvailableSlots,
  isSlotAvailable,
  zonedTimeToEpoch,
  type AvailabilityData,
} from "@/lib/availability";

const TZ = "Europe/Ljubljana";

function data(overrides: Partial<AvailabilityData> = {}): AvailabilityData {
  return {
    timezone: TZ,
    staffId: "staff-1",
    durationMinutes: 30,
    bufferMinutes: 5,
    priceCents: 2000,
    settings: { minNoticeMinutes: 60, maxAdvanceDays: 60, slotIntervalMinutes: 15 },
    workingHours: [
      { weekday: 1, start: "08:00", end: "16:00" },
      { weekday: 3, start: "08:00", end: "12:00" },
      { weekday: 3, start: "13:00", end: "17:00" },
    ],
    exceptions: [],
    busy: [],
    ...overrides,
  };
}

// Monday 2026-12-07, "now" is the previous Friday
const MONDAY = "2026-12-07";
const WEDNESDAY = "2026-12-09";
const NOW = new Date("2026-12-04T10:00:00Z");
const opts = { now: NOW, mode: "public" as const };
const at = (date: string, time: string) => new Date(zonedTimeToEpoch(date, time, TZ)).toISOString();

describe("computeAvailableSlots", () => {
  it("generates 15-min slots where the whole block (30 + 5) fits inside working hours", () => {
    const slots = computeAvailableSlots(data(), MONDAY, MONDAY, opts)[MONDAY];
    expect(slots[0].localTime).toBe("08:00");
    // last start: 15:25 would end 16:00, but grid is 15 min -> 15:15 (block ends 15:50)
    expect(slots.at(-1)!.localTime).toBe("15:15");
    expect(slots[0].serviceEndAt).toBe(at(MONDAY, "08:30"));
    expect(slots[0].blockEndAt).toBe(at(MONDAY, "08:35"));
  });

  it("returns nothing on a closed weekday", () => {
    expect(computeAvailableSlots(data(), "2026-12-08", "2026-12-08", opts)["2026-12-08"]).toEqual([]);
  });

  it("respects split working hours (lunch break between intervals)", () => {
    const times = computeAvailableSlots(data(), WEDNESDAY, WEDNESDAY, opts)[WEDNESDAY].map((s) => s.localTime);
    expect(times).toContain("11:15");
    expect(times).not.toContain("11:30"); // 11:30 + 35 = 12:05 > 12:00
    expect(times).not.toContain("12:30");
    expect(times).toContain("13:00");
  });

  it("excludes slots overlapping a blocked time / break (test 2)", () => {
    const d = data({ busy: [{ start: at(MONDAY, "12:00"), end: at(MONDAY, "13:00") }] });
    const times = computeAvailableSlots(d, MONDAY, MONDAY, opts)[MONDAY].map((s) => s.localTime);
    expect(times).toContain("11:15"); // ends 11:50
    expect(times).not.toContain("11:30"); // block 11:30–12:05 overlaps
    expect(times).not.toContain("12:45");
    expect(times).toContain("13:00");
  });

  it("treats busy intervals as half-open: a slot may start exactly when the previous block ends", () => {
    const d = data({ busy: [{ start: at(MONDAY, "08:00"), end: at(MONDAY, "08:45") }] });
    const times = computeAvailableSlots(d, MONDAY, MONDAY, opts)[MONDAY].map((s) => s.localTime);
    expect(times[0]).toBe("08:45");
  });

  it("rejects slots outside working hours (test 3)", () => {
    expect(isSlotAvailable(data(), at(MONDAY, "07:45"), opts)).toBe(false);
    expect(isSlotAvailable(data(), at(MONDAY, "15:30"), opts)).toBe(false);
    expect(isSlotAvailable(data(), at(MONDAY, "15:15"), opts)).toBe(true);
    expect(isSlotAvailable(data(), at(MONDAY, "09:07"), opts)).toBe(false); // off-grid
  });

  it("applies minimum notice and max advance only to public bookings", () => {
    const now = new Date(zonedTimeToEpoch(MONDAY, "09:20", TZ));
    const pub = computeAvailableSlots(data(), MONDAY, MONDAY, { now, mode: "public" })[MONDAY];
    expect(pub[0].localTime).toBe("10:30"); // 09:20 + 60 min -> first grid slot 10:30
    const admin = computeAvailableSlots(data(), MONDAY, MONDAY, { now, mode: "admin" })[MONDAY];
    expect(admin[0].localTime).toBe("08:00");

    const far = "2027-03-01"; // Monday, > 60 days after NOW
    expect(computeAvailableSlots(data(), far, far, opts)[far]).toEqual([]);
    expect(computeAvailableSlots(data(), far, far, { now: NOW, mode: "admin" })[far].length).toBeGreaterThan(0);
  });

  it("uses the (already resolved) individual duration: shorter service yields later last slot (test 4)", () => {
    const short = computeAvailableSlots(data({ durationMinutes: 20, bufferMinutes: 0 }), MONDAY, MONDAY, opts)[MONDAY];
    expect(short.at(-1)!.localTime).toBe("15:30");
    const long = computeAvailableSlots(data({ durationMinutes: 45, bufferMinutes: 5 }), MONDAY, MONDAY, opts)[MONDAY];
    expect(long.at(-1)!.localTime).toBe("15:00");
  });

  it("closed exception (holiday) removes the whole day; special day replaces regular hours", () => {
    const closed = data({ exceptions: [{ date: MONDAY, isClosed: true, start: null, end: null }] });
    expect(computeAvailableSlots(closed, MONDAY, MONDAY, opts)[MONDAY]).toEqual([]);

    const saturday = "2026-12-12";
    const special = data({ exceptions: [{ date: saturday, isClosed: false, start: "09:00", end: "11:00" }] });
    const times = computeAvailableSlots(special, saturday, saturday, opts)[saturday].map((s) => s.localTime);
    expect(times[0]).toBe("09:00");
    expect(times.at(-1)).toBe("10:15");
  });
});

describe("daylight saving time (test 10)", () => {
  // 2027: DST starts Sun 28 Mar, ends Sun 31 Oct. Mondays around both changes.
  const now = new Date("2027-02-15T00:00:00Z");
  const adminOpts = { now, mode: "admin" as const };

  it("08:00 local stays 08:00 local across the spring change", () => {
    const before = computeAvailableSlots(data(), "2027-03-22", "2027-03-22", adminOpts)["2027-03-22"];
    const after = computeAvailableSlots(data(), "2027-03-29", "2027-03-29", adminOpts)["2027-03-29"];
    expect(before[0].localTime).toBe("08:00");
    expect(after[0].localTime).toBe("08:00");
    expect(before[0].startAt).toBe("2027-03-22T07:00:00.000Z"); // CET  (UTC+1)
    expect(after[0].startAt).toBe("2027-03-29T06:00:00.000Z"); //  CEST (UTC+2)
    expect(after.length).toBe(before.length);
  });

  it("08:00 local stays 08:00 local across the autumn change", () => {
    const after = computeAvailableSlots(data(), "2027-11-01", "2027-11-01", adminOpts)["2027-11-01"];
    expect(after[0].localTime).toBe("08:00");
    expect(after[0].startAt).toBe("2027-11-01T07:00:00.000Z");
  });
});
