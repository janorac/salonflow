import type { Metadata } from "next";
import { Package } from "lucide-react";
import { ModulePending } from "@/components/layout/module-pending";

export const metadata: Metadata = { title: "Izdelki" };

export default function Page() {
  return <ModulePending title="Izdelki" icon={Package} description="Tukaj boste vodili izdelke, ki jih prodajate v salonu – cene, zalogo in prodajo." />;
}
