import type { Metadata } from "next";
import { Users } from "lucide-react";
import { ModulePending } from "@/components/layout/module-pending";

export const metadata: Metadata = { title: "Stranke" };

export default function Page() {
  return <ModulePending title="Stranke" phase={3} icon={Users} description="Seznam strank, zgodovina obiskov in posebne nastavitve trajanja." />;
}
