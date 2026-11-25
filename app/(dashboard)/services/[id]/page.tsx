import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { Card } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/controls";
import { canManage, requireSalon } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { centsToInput } from "@/lib/validation/money";
import { ServiceForm } from "../service-form";

export const metadata: Metadata = { title: "Uredi storitev" };

export default async function EditServicePage({ params }: PageProps<"/services/[id]">) {
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const salon = await requireSalon();
  if (!canManage(salon.role)) redirect("/services");

  const supabase = await createClient();
  const { data: s } = await supabase
    .from("services")
    .select("id, name, description, price_cents, default_duration_minutes, buffer_minutes, is_bookable_online, is_active")
    .eq("id", id)
    .eq("salon_id", salon.salonId)
    .maybeSingle();
  if (!s) notFound();

  return (
    <div className="max-w-2xl">
      <PageHeader
        title={s.name}
        description="Spremembe veljajo za nove rezervacije. Obstoječi termini ohranijo prvotno ceno in trajanje."
        back={{ href: "/services", label: "Storitve" }}
      />
      <Card>
        <ServiceForm
          initial={{
            id: s.id,
            name: s.name,
            description: s.description ?? "",
            price: centsToInput(s.price_cents),
            duration: String(s.default_duration_minutes),
            buffer: String(s.buffer_minutes),
            isBookableOnline: s.is_bookable_online,
            isActive: s.is_active,
          }}
        />
      </Card>
    </div>
  );
}
