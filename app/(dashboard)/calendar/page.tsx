import type { Metadata } from "next";
import { CalendarDays } from "lucide-react";
import { ModulePending } from "@/components/layout/module-pending";

export const metadata: Metadata = { title: "Koledar" };

export default function Page() {
  return <ModulePending title="Koledar" phase={4} icon={CalendarDays} description="Dnevni in tedenski pogled vseh terminov, odmorov in odsotnosti." />;
}
