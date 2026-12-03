import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SetupChecklist } from "@/components/dashboard/setup-checklist";

const href = "/calendar?view=day&date=2026-12-04&new=now";

describe("SetupChecklist (Pregled → Prvi koraki)", () => {
  it("guides a brand-new salon through four steps", () => {
    const html = renderToStaticMarkup(createElement(SetupChecklist, { progress: { hasServices: false, hasAppointments: false }, newBookingHref: href }));
    for (const t of ["Prvi koraki", "Dodajte svoje storitve", "Preverite delovni čas", "Vpišite prvo rezervacijo", "Delite povezavo za naročanje"])
      expect(html).toContain(t);
    expect(html).toContain('href="/services/new"');
    expect(html).not.toContain("Opravljeno");
  });
  it("ticks off steps that are done", () => {
    const html = renderToStaticMarkup(createElement(SetupChecklist, { progress: { hasServices: true, hasAppointments: false }, newBookingHref: href }));
    expect(html.match(/Opravljeno/g)).toHaveLength(1);
  });
  it("disappears once the salon has a service and a booking", () => {
    expect(renderToStaticMarkup(createElement(SetupChecklist, { progress: { hasServices: true, hasAppointments: true }, newBookingHref: href }))).toBe("");
  });
});
