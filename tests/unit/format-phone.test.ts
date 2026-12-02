import { describe, expect, it } from "vitest";
import { formatPhone } from "@/lib/utils/format";

describe("formatPhone", () => {
  it.each([
    ["040000301", "040 000 301"],
    ["040 000 301", "040 000 301"],
    ["+386 40 000 301", "040 000 301"],
    ["+38641123456", "041 123 456"],
    ["0038670123456", "070 123 456"],
    ["01 2345678", "01 234 56 78"],
    ["+386 1 234 56 78", "01 234 56 78"],
    ["031-555-666", "031 555 666"],
    ["051555666", "051 555 666"],
    ["064555666", "064 555 666"],
    ["059123456", "059 123 456"],
    ["05 612 34 56", "05 612 34 56"],
  ])("%s -> %s", (input, expected) => expect(formatPhone(input)).toBe(expected));

  it("leaves foreign, short or unusual input unchanged", () => {
    expect(formatPhone("+43 660 1234567")).toBe("+43 660 1234567");
    expect(formatPhone("12345")).toBe("12345");
    expect(formatPhone("040 000 301 int. 5")).toBe("040 000 301 int. 5");
    expect(formatPhone(null)).toBe("");
    expect(formatPhone("  ")).toBe("");
  });
});
