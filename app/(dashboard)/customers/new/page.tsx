import type { Metadata } from "next";
import { Card } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/controls";
import { CustomerForm } from "../customer-form";

export const metadata: Metadata = { title: "Nova stranka" };

export default function NewCustomerPage() {
  return (
    <div className="max-w-2xl">
      <PageHeader title="Nova stranka" back={{ href: "/customers", label: "Stranke" }} />
      <Card>
        <CustomerForm
          initial={{ id: null, firstName: "", lastName: "", phone: "", email: "", notes: "" }}
          cancelHref="/customers"
        />
      </Card>
    </div>
  );
}
