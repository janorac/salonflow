import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Card } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/controls";
import { canManage, requireSalon } from "@/lib/auth/session";
import { ServiceForm } from "../service-form";

export const metadata: Metadata = { title: "Nova storitev" };

export default async function NewServicePage() {
  const salon = await requireSalon();
  if (!canManage(salon.role)) redirect("/services");
  return (
    <div className="max-w-2xl">
      <PageHeader title="Nova storitev" back={{ href: "/services", label: "Storitve" }} />
      <Card>
        <ServiceForm
          initial={{ id: null, name: "", description: "", price: "", duration: "30", buffer: "5", isBookableOnline: true, isActive: true }}
        />
      </Card>
    </div>
  );
}
