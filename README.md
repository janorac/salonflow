# SalonFlow

Preprost sistem za naročanje in urnik frizerskih salonov (SaaS). Next.js 16 + Supabase.

Dokumentacija: [API.md](API.md) · [ARCHITECTURE.md](ARCHITECTURE.md) · [DATABASE_SCHEMA.md](DATABASE_SCHEMA.md) · [SECURITY.md](SECURITY.md) · [IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md)

## Zagon (lokalno)

Potrebujete Node.js 20.9+ in Supabase projekt (oblak ali `supabase start` z Dockerjem).

```bash
npm install
cp .env.example .env.local      # vpišite URL in ključe Supabase projekta
```

### Baza

**Supabase CLI (priporočeno):**
```bash
npx supabase login
npx supabase link --project-ref <project-ref>
npx supabase db push            # uporabi supabase/migrations
```
Ali v Supabase **SQL Editor** zaženite obe datoteki iz `supabase/migrations/` po vrsti, nato po želji `supabase/seed.sql` (demo salon `demo-salon`).

V Supabase → Authentication → URL Configuration nastavite *Site URL* (npr. `http://localhost:3000`) in dodajte `http://localhost:3000/auth/confirm` med *Redirect URLs*.

### Aplikacija
```bash
npm run dev                     # http://localhost:3000
```
Ustvarite račun → potrdite e-pošto → vpišite podatke salona.

## Preverjanje

```bash
npm run check      # typecheck + lint + unit testi
npm run test:db    # migracije + RLS/rezervacijski testi na lokalnem PostgreSQL (psql, createdb)
npm run test:ui    # Admin API (HTTP) + brskalniški testi strani in obrazcev (Python Playwright + Chrome, posnemani Supabase)
npm run build
```

## Struktura

```
app/(auth)/login        prijava in registracija
app/onboarding          ustvarjanje salona
app/(dashboard)/*       Pregled, Koledar, Stranke, Storitve, Izdelki, Statistika, Nastavitve
lib/availability        algoritem prostih terminov (en za vse kanale)
lib/booking             preslikava napak, orkestracija rezervacij
lib/supabase            server / browser / admin (server-only) klienti
supabase/migrations     shema, RLS, funkcije
tests/unit, tests/sql   vitest + SQL testi
```
