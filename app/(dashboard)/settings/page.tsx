import type { Metadata } from "next";
import { Settings } from "lucide-react";
import { ModulePending } from "@/components/layout/module-pending";

export const metadata: Metadata = { title: "Nastavitve" };

export default function Page() {
  return <ModulePending title="Nastavitve" phase={3} icon={Settings} description="Podatki salona, delovni čas in nastavitve spletnega naročanja." />;
}
