import type { Metadata } from "next";
import { Package } from "lucide-react";
import { ModulePending } from "@/components/layout/module-pending";

export const metadata: Metadata = { title: "Izdelki" };

export default function Page() {
  return <ModulePending title="Izdelki" phase={8} icon={Package} description="Izdelki, ki jih prodajate v salonu." />;
}
