import type { Metadata } from "next";
import { BarChart3 } from "lucide-react";
import { ModulePending } from "@/components/layout/module-pending";

export const metadata: Metadata = { title: "Statistika" };

export default function Page() {
  return <ModulePending title="Statistika" phase={8} icon={BarChart3} description="Obiski, prihodek, odpovedi in najbolj redne stranke." />;
}
