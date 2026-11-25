import type { Metadata } from "next";
import { ArrowDown, ArrowUp, Pencil, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Badge, EmptyState, LinkButton, PageHeader } from "@/components/ui/controls";
import { canManage, requireSalon } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { formatPrice } from "@/lib/utils/format";
import { moveService, setServiceActive } from "./actions";

export const metadata: Metadata = { title: "Storitve" };

export default async function ServicesPage() {
  const salon = await requireSalon();
  const manage = canManage(salon.role);
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("services")
    .select("id, name, description, price_cents, default_duration_minutes, buffer_minutes, is_bookable_online, is_active")
    .eq("salon_id", salon.salonId)
    .order("sort_order")
    .order("name");
  if (error) throw new Error("Napaka pri branju storitev.");
  const services = data ?? [];

  return (
    <div>
      <PageHeader
        title="Storitve"
        description="Cene in trajanje. Vrstni red velja tudi za spletno naročanje."
        actions={manage ? <LinkButton href="/services/new" size="lg"><Plus aria-hidden /> Nova storitev</LinkButton> : null}
      />
      <Card className="p-0 sm:p-0">
        {services.length === 0 ? (
          <EmptyState>Še nimate storitev. Dodajte prvo, npr. »Moško striženje«.</EmptyState>
        ) : (
          <ul className="divide-y divide-line">
            {services.map((s, i) => (
              <li key={s.id} className={`flex flex-wrap items-center gap-4 px-5 py-4 sm:px-6 ${s.is_active ? "" : "opacity-60"}`}>
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-2 font-medium">
                    {s.name}
                    {!s.is_active ? <Badge>Neaktivna</Badge> : null}
                    {s.is_active && !s.is_bookable_online ? <Badge tone="warning">Samo v salonu</Badge> : null}
                  </p>
                  <p className="text-sm text-ink-muted">
                    {s.default_duration_minutes} min
                    {s.buffer_minutes > 0 ? ` + ${s.buffer_minutes} min varnostni čas` : ""} · {formatPrice(s.price_cents)}
                  </p>
                </div>
                {manage ? (
                  <div className="flex items-center gap-1">
                    <form action={moveService.bind(null, s.id, -1)}>
                      <Button type="submit" variant="ghost" size="sm" aria-label={`Premakni ${s.name} gor`} disabled={i === 0}>
                        <ArrowUp aria-hidden />
                      </Button>
                    </form>
                    <form action={moveService.bind(null, s.id, 1)}>
                      <Button type="submit" variant="ghost" size="sm" aria-label={`Premakni ${s.name} dol`} disabled={i === services.length - 1}>
                        <ArrowDown aria-hidden />
                      </Button>
                    </form>
                    <form action={setServiceActive.bind(null, s.id, !s.is_active)}>
                      <Button type="submit" variant="ghost" size="sm">{s.is_active ? "Deaktiviraj" : "Aktiviraj"}</Button>
                    </form>
                    <LinkButton href={`/services/${s.id}`} variant="secondary" size="sm">
                      <Pencil aria-hidden /> Uredi
                    </LinkButton>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
