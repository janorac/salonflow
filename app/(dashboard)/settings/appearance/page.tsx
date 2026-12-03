import type { Metadata } from "next";
import { Card, CardTitle } from "@/components/ui/card";
import { ThemePicker } from "./theme-picker";

export const metadata: Metadata = { title: "Videz" };

export default function AppearancePage() {
  return (
    <Card>
      <CardTitle className="mb-1">Barva aplikacije</CardTitle>
      <p className="mb-5 text-ink-muted">
        Izberite barvo, ki vam je najbolj všeč. Velja na tej napravi; spletna stran za naročanje in e-pošta strankam ostaneta
        nespremenjeni.
      </p>
      <ThemePicker />
    </Card>
  );
}
