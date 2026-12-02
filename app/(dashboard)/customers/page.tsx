import type { Metadata } from "next";
import Link from "next/link";
import { ChevronRight, Plus, Search } from "lucide-react";
import { Card } from "@/components/ui/card";
import { EmptyState, LinkButton, PageHeader } from "@/components/ui/controls";
import { Input } from "@/components/ui/form";
import { Button } from "@/components/ui/button";
import { requireSalon } from "@/lib/auth/session";
import { customerSearchFilters } from "@/lib/customers/search";
import { createClient } from "@/lib/supabase/server";
import { formatPhone, pluralSl } from "@/lib/utils/format";

export const metadata: Metadata = { title: "Stranke" };

const PAGE_SIZE = 50;

export default async function CustomersPage({ searchParams }: PageProps<"/customers">) {
  const params = await searchParams;
  const q = typeof params.q === "string" ? params.q.slice(0, 80) : "";
  const salon = await requireSalon();
  const supabase = await createClient();

  let query = supabase
    .from("customers")
    .select("id, first_name, last_name, phone, email", { count: "exact" })
    .eq("salon_id", salon.salonId)
    .order("last_name")
    .order("first_name")
    .limit(PAGE_SIZE);
  for (const filter of customerSearchFilters(q)) query = query.or(filter);

  const { data, count, error } = await query;
  if (error) throw new Error("Napaka pri branju strank.");
  const customers = data ?? [];

  return (
    <div>
      <PageHeader
        title="Stranke"
        description={count !== null ? pluralSl(count, ["stranka", "stranki", "stranke", "strank"]) : undefined}
        actions={<LinkButton href="/customers/new" size="lg"><Plus aria-hidden /> Nova stranka</LinkButton>}
      />

      <form role="search" className="mb-4 flex gap-2" action="/customers">
        <label htmlFor="q" className="sr-only">Išči po imenu ali telefonu</label>
        <Input id="q" name="q" type="search" defaultValue={q} placeholder="Išči po imenu ali telefonu" autoComplete="off" />
        <Button type="submit" variant="secondary" aria-label="Išči"><Search aria-hidden /></Button>
      </form>

      <Card className="p-0 sm:p-0">
        {customers.length === 0 ? (
          <EmptyState>{q ? `Ni strank za »${q}«.` : "Še nimate strank."}</EmptyState>
        ) : (
          <ul className="divide-y divide-line">
            {customers.map((c) => (
              <li key={c.id}>
                <Link href={`/customers/${c.id}`} className="flex min-h-16 items-center gap-4 px-5 py-3 hover:bg-canvas sm:px-6">
                  <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-accent-soft font-semibold text-accent">
                    {(c.first_name[0] ?? "?").toUpperCase()}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{`${c.first_name} ${c.last_name}`.trim()}</span>
                    <span className="block truncate text-sm text-ink-muted">{c.phone ? formatPhone(c.phone) : c.email ?? "brez kontakta"}</span>
                  </span>
                  <ChevronRight className="size-5 text-ink-muted" aria-hidden />
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Card>
      {count !== null && count > PAGE_SIZE ? (
        <p className="mt-3 text-sm text-ink-muted">Prikazanih je prvih {PAGE_SIZE}. Za ostale uporabite iskanje.</p>
      ) : null}
    </div>
  );
}
