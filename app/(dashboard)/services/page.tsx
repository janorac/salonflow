import type { Metadata } from "next";
import { Scissors } from "lucide-react";
import { ModulePending } from "@/components/layout/module-pending";

export const metadata: Metadata = { title: "Storitve" };

export default function Page() {
  return <ModulePending title="Storitve" phase={3} icon={Scissors} description="Cene, trajanje in varnostni čas posameznih storitev." />;
}
