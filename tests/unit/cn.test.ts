import { describe, expect, it } from "vitest";
import { cn } from "@/lib/utils/cn";

describe("cn", () => {
  it("keeps typography utilities next to a text colour", () => {
    expect(cn("text-section-title text-ink")).toBe("text-section-title text-ink");
    expect(cn("text-page-title", "text-accent")).toBe("text-page-title text-accent");
  });
  it("still lets a later font size win", () => {
    expect(cn("text-section-title", "text-lg")).toBe("text-lg");
  });
});
