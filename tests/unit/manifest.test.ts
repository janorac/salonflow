import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import manifest from "@/app/manifest";

describe("web app manifest", () => {
  const m = manifest();
  it("opens the dashboard in its own window", () => {
    expect(m.name).toBe("Salončić");
    expect(m.start_url).toBe("/dashboard");
    expect(m.display).toBe("standalone");
  });
  it("points to icons that exist (192 and 512 px)", () => {
    const sizes = (m.icons ?? []).map((i) => i.sizes);
    expect(sizes).toEqual(expect.arrayContaining(["192x192", "512x512"]));
    for (const i of m.icons ?? []) expect(existsSync(`public${i.src}`)).toBe(true);
  });
});
