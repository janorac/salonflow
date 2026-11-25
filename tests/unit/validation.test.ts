import { describe, expect, it } from "vitest";
import { normalizePhone, slugify } from "@/lib/validation/common";
import { toDomainError } from "@/lib/booking/errors";

describe("normalizePhone", () => {
  it.each([
    ["041 123 456", "+38641123456"],
    ["041-123-456", "+38641123456"],
    ["+386 41 123 456", "+38641123456"],
    ["0038641123456", "+38641123456"],
    ["01 234 56 78", "+38612345678"],
    ["+43 664 1234567", "+436641234567"],
  ])("%s -> %s", (input, expected) => {
    expect(normalizePhone(input)).toBe(expected);
  });

  it.each(["", "abc", "123", "41123456"])("rejects %s", (input) => {
    expect(normalizePhone(input)).toBeNull();
  });
});

describe("slugify", () => {
  it("removes Slovenian diacritics", () => {
    expect(slugify("Frizerstvo Ščuka & Žan")).toBe("frizerstvo-scuka-zan");
  });
});

describe("toDomainError", () => {
  it("maps exclusion violation to 409", () => {
    expect(toDomainError({ code: "23P01", message: "conflicting key value" })).toMatchObject({ status: 409, code: "slot_taken" });
  });
  it("keeps Slovenian message of SF errors", () => {
    expect(toDomainError({ code: "SF422", message: "Termin ni več na voljo." }).message).toBe("Termin ni več na voljo.");
  });
  it("hides unknown errors", () => {
    expect(toDomainError({ code: "XX000", message: "secret internals" })).toMatchObject({ status: 500 });
  });
});
